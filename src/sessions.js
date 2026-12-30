import { writeFile } from 'node:fs/promises';
import { relative, resolve } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { normalize, safeBase } from './completions.js';
import { withApp } from './proxy.js';
import { credentials, forward, options, original, playback, usage } from './traffic.js';
import { sessionHtml } from './session-html.js';
import { fingerprint } from './run.js';

import { load, prepare, report } from './history.js';
import { grid, reason, verdictLines } from './grid.js';

const folder = '.promptparity/runs';
const code = { passed: 0, failed: 1, incomplete: 2 };
const sum = items => items.reduce((total, n) => total + n, 0);
const tokenText = s => s.tokens + ' reported tokens' + (s.unknownUsage ? ` · usage unknown for ${s.unknownUsage} calls` : '');


function positive(value, flag) {
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new Error('--' + flag + ' needs a positive integer');
  }
  return Number(value);
}

function warning(live, repeat, parallel) {
  if (parallel > 1) console.error(`Running ${parallel} at a time. Runs that share a database, port or file can break each other.`);
  console.error(live
    ? `LIVE · Up to ${repeat} app executions. Model calls may cost money. Each run can repeat real refunds and writes. Use test tools and data.`
    : 'OFFLINE · Recorded model replies only. Your app still executes its tools and can write to real services. Use a test environment.');
}

function providerIssues(run) {
  return run.steps.filter(step => step.interrupted || step.status >= 400 || step.finish === 'length')
    .map(step => {
      const reason = step.interrupted ? 'connection interrupted' : 'HTTP ' + step.status;
      return `  Call ${step.number} · ${reason}` + (step.finish === 'length' ? ' · output token limit reached' : '');
    });
}

function stop(event, message) {
  event.res.writeHead(409, { 'content-type': 'application/json' });
  event.res.end(JSON.stringify({ error: { message } }));
}

// Show the model's suggested tools, without their arguments or message text.
// Parsing is best effort. An unusual response still belongs in the recording.
function describe(call) {
  if (call.response?.status !== 200 || call.response.interrupted) return {};
  const { api, request } = call.original;
  try {
    const raw = request.stream ? { events: call.response.body } : JSON.parse(call.response.body);
    const { finish, tools, model } = normalize(raw, api, request.stream);
    return { finish, returned: model, tools: tools.map(t => t.name).filter(Boolean) };
  } catch { return {}; }
}

function privateLine(line, sensitive) {
  return sensitive(line) || /(?:\b|_)(?:authorization|cookie|api[-_]?key|auth[-_]?token|access[-_]?token)['"]?\s*[:=]|\bBearer\s+\S+/i.test(line);
}

async function capture(opts, state, id) {
  const calls = [];
  const { observe, sensitive } = credentials();
  let problem;
  const fail = reason => { problem ??= reason; };
  const started = Date.now();
  const { output, ...app } = await withApp(opts.command, async event => {
    observe(event.req.headers);
    const source = original(event);
    if (!source) fail('Unsupported model request. Use Chat Completions, Responses or Anthropic Messages with a model ID.');
    if (state.used >= state.limit) fail('Call limit reached. No further requests were forwarded.');
    if (problem) return stop(event, problem);
    const forwarded = state.transform(source.request);
    const origin = new URL(state.bases[event.provider]).origin;
    const call = { number: calls.length + 1, origin, original: source, forwarded };
    if (sensitive(JSON.stringify(call)) || [...new URLSearchParams(event.query).keys()].some(k => /key|auth|token|secret/i.test(k))) {
      fail('Request may contain credentials. Remove them from request data and query parameters.');
      return stop(event, problem);
    }
    state.used++;
    calls.push(call);
    const start = Date.now();
    const response = await forward(event, state.bases, forwarded);
    call.ms = Date.now() - start;
    if (sensitive(response.body) || sensitive(JSON.stringify(response.headers))) {
      fail('Provider response may contain credentials. Response omitted.');
      return;
    }
    call.response = response;
    call.tokens = usage(response.body);
  }, { json: opts.json, quiet: opts.quiet, onError: fail });
  // Check complete lines after all requests, before saving logs or grouping failures.
  if (output) {
    for (const name of ['stdout', 'stderr']) {
      output[name] = stripVTControlCharacters(output[name]).split('\n')
        .map(line => privateLine(line, sensitive) ? '[redacted]' : line).join('\n');
    }
  }
  if (opts.command.some(arg => privateLine(arg, sensitive) || /^--(?:api-key|auth-token|access-token)$/i.test(arg))) {
    state.hideCommand = true;
  }
  if (!calls.length) fail('No captured calls. Mocked model responses and hard-coded URLs bypass the proxy. Check the SDK base URL.');
  if (opts.from && !calls.some(c => c.original.request.model === opts.from)) fail('No calls matched --from. Check the original model ID.');
  const verdict = problem ? 'incomplete' : app.exit === 0 ? 'passed' : 'failed';
  const steps = calls.map(c => ({
    number: c.number, origin: c.origin, appModel: c.original.request.model, model: c.forwarded.model,
    api: c.original.api, ms: c.ms,
    ...describe(c), status: c.response?.status, interrupted: c.response?.interrupted, tokens: c.tokens ?? null
  }));
  const run = {
    id, startedAt: new Date(started).toISOString(), simulation: opts.simulation, verdict, app, calls: calls.length, ms: Date.now() - started,
    tokens: sum(calls.map(c => c.tokens ?? 0)), unknownUsage: calls.filter(c => c.tokens == null).length,
    steps, problem
  };
  return { run, calls, output };
}

function summary(runs, state, exhausted) {
  const count = label => runs.filter(r => r.verdict === label).length;
  const passed = count('passed'), failed = count('failed'), incomplete = count('incomplete');
  return {
    verdict: incomplete || exhausted ? 'incomplete' : failed ? 'failed' : 'passed',
    passed, failed, incomplete, calls: state.used,
    tokens: sum(runs.map(r => r.tokens)), unknownUsage: sum(runs.map(r => r.unknownUsage))
  };
}

export async function runApp(opts) {
  const repeat = positive(opts.repeat ?? '1', 'repeat');
  const parallel = Math.min(positive(opts.parallel ?? '1', 'parallel'), repeat);
  if (parallel > 50) throw new Error('--parallel allows up to 50');
  const state = {
    used: 0, limit: positive(opts['max-calls'] ?? String(Number.MAX_SAFE_INTEGER), 'max-calls'),
    transform: options(opts),
    bases: {
      openai: safeBase(process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1'),
      anthropic: safeBase(process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com')
    }
  };
  const reserve = await prepare();
  if (!opts.simulation) warning(true, repeat, parallel);
  // Many runs of app output drown the result. Save it and show the pattern.
  const quiet = !opts.simulation && (parallel > 1 || (repeat > 1 && !opts.json));
  const board = quiet && !opts.json ? grid(repeat) : null;
  const slots = [], reasons = [];
  let exhausted = false, stopped = false, next = 0;
  const interrupt = () => { stopped = true; };
  process.on('SIGINT', interrupt);
  process.setMaxListeners(Math.max(process.getMaxListeners(), parallel + 10));
  async function worker() {
    while (!stopped && next < repeat) {
      if (state.used >= state.limit) { exhausted = true; return; }
      const index = next++;
      const { id, handle } = await reserve();
      try {
        board?.set(index, 'running');
        const { run, calls, output } = await capture({ ...opts, quiet }, state, id);
        const recording = { format: 'promptparity-run-v1', run, calls };
        await handle.writeFile(JSON.stringify({ ...recording, digest: fingerprint(recording) }) + '\n');
        slots[index] = run;
        if (output) {
          await writeFile(resolve(folder, id + '-output.log'), output.stdout + output.stderr, { flag: 'wx', mode: 0o600 });
          if (run.verdict === 'failed') reasons.push({ id, text: reason(output) ?? 'exit ' + run.app.exit });
        }
        board?.set(index, run.verdict);
        if (!opts.json && !board?.live) console.error(`${id}  ${run.verdict}  ·  ${run.calls} calls  ·  ${tokenText(run)}`);
        if (run.problem || run.app.signal || (opts['stop-on-failure'] && run.verdict === 'failed')) stopped = true;
      } finally { await handle.close(); }
    }
  }
  try {
    const results = await Promise.allSettled(Array.from({ length: parallel }, worker));
    const crash = results.find(r => r.status === 'rejected');
    if (crash) throw crash.reason;
  } finally { process.off('SIGINT', interrupt); }
  const runs = slots.filter(Boolean);
  reasons.sort((x, y) => Number(x.id.slice(4)) - Number(y.id.slice(4)));
  const stats = summary(runs, state, exhausted);
  const html = resolve(folder, runs[0].id + '-report.html');
  await writeFile(html, sessionHtml(runs, stats, { exhausted, simulation: opts.simulation }), { flag: 'wx', mode: 0o600 });
  const lines = quiet ? ['', ...verdictLines(stats, reasons), '', `${stats.calls} calls · ${tokenText(stats)}`] : [
    `${stats.passed} passed · ${stats.failed} failed · ${stats.incomplete} incomplete`,
    `${stats.calls} calls · ${tokenText(stats)}`
  ];
  if (!opts.simulation) {
    const routes = new Set(runs.flatMap(run => run.steps.map(step => {
      const model = step.model.replace(/[\x00-\x1f\x7f-\x9f]/g, '');
      return `Requested ${model} via ${step.origin}`;
    })));
    // The usual endpoints need no explanation. A gateway might.
    const usual = runs.every(run => run.steps.every(s => /^https:\/\/api\.(openai|anthropic)\.com$/.test(s.origin)));
    if (routes.size && !(quiet && usual)) lines.push(...routes, 'Gateways can remap model IDs. Check routing before attributing results.');
  }
  if (exhausted) lines.push('Call limit reached before the next run.');
  let shown = false;
  for (const run of runs) {
    if (run.problem) lines.push(run.id + ' · ' + run.problem);
    if (run.verdict === 'failed' && !(quiet && shown)) {
      shown = true;
      lines.push(quiet ? '\nReplay it offline' : `${run.id} · ${run.app.signal || 'exit ' + run.app.exit}`);
      lines.push(...providerIssues(run));
      const args = opts.command.map(s => /^[\w./:@-]+$/.test(s) ? s : "'" + s.replaceAll("'", "'\\''") + "'").join(' ');
      lines.push(`  npx promptparity replay ${run.id} -- ${state.hideCommand ? 'COMMAND' : args}`);
    }
  }
  lines.push(quiet ? '\nReport (private)  ' + relative(process.cwd(), html) : 'Private report  ' + html);
  return {
    exitCode: code[stats.verdict], message: lines.join('\n'),
    data: { command: 'run', summary: stats, runs, exhausted, requested: repeat, files: { html } }
  };
}

function advice(mismatch) {
  switch (mismatch.kind) {
    case 'tool-result': return 'A tool result changed. Restore the fixture or capture a new run to test the next model reply.';
    case 'tool-definition': return 'Tool definitions changed. Restore the original schema or capture a new run.';
    case 'conversation': return 'The conversation changed. Check prompts and tool data. Changed prompts need a new run.';
    case 'missing': return 'The app stopped before using every reply. Check for earlier exits or skipped retries.';
    case 'extra': return 'The app requested another reply. Check retries and new branches.';
    case 'unsupported': return 'The app sent an unsupported request. Check the client and endpoint.';
    default: return 'Check settings, timestamps, generated IDs and changing tool results.';
  }
}

export async function replayApp(opts) {
  const { run, calls } = await load(opts.id);
  const { id } = run;
  if (run.verdict === 'incomplete' || !calls.length || calls.some(c => !c.response)) {
    throw new Error('Incomplete recording. ' + (run.problem || 'Capture a new live run.'));
  }
  if (!opts.simulation) warning(false);
  const tape = playback(calls, opts);
  let problem;
  const app = await withApp(opts.command, tape.serve, {
    offline: true, json: opts.json, onError: message => { problem ??= message; }
  });
  const { matched, mismatch, order } = tape.result();
  const verdict = mismatch || problem ? 'incomplete' : app.exit === 0 ? 'passed' : 'failed';
  const outcome = problem ? 'incomplete' : mismatch ? 'diverged' :
    verdict !== run.verdict ? (verdict === 'passed' ? 'now-passing' : 'now-failing') :
    verdict === 'passed' ? 'still-passing' : 'still-failing';
  const lines = [`${id} · ${matched}/${calls.length} calls matched · 0 provider requests`];
  const hint = problem || (mismatch ? advice(mismatch) : undefined);
  if (problem) lines.push(problem);
  else if (mismatch) {
    lines.push(`Diverged at call ${mismatch.expected ?? mismatch.received} · ${mismatch.field.replace(/[\x00-\x1f\x7f]/g, ' ')}`,
      hint, 'Only matching calls replayed. The fix is unverified.');
  } else {
    lines.push(`Recorded ${run.verdict} → now ${verdict} (${app.signal ?? 'exit ' + app.exit})`);
    if (verdict === 'failed') lines.push(...providerIssues(run));
  }
  const data = { command: 'replay', id, summary: { verdict, matched, calls: calls.length, providerCalls: 0 },
    recorded: run.verdict, originalApp: run.app, app, outcome, order, mismatch, problem, hint };
  const files = await report(run, opts.reveal ? calls : undefined, data);
  lines.push('Private replay report  ' + files.html);
  return { exitCode: code[verdict], message: lines.join('\n'), data: { ...data, files } };
}

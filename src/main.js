import { access, appendFile, copyFile, lstat, readFile, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import { endpoint } from './completions.js';
import { history } from './history.js';
import { installSkill } from './install.js';
import { demo } from './demo.js';
import { runAudit } from './audit-cli.js';
import { runApp, replayApp } from './sessions.js';
import { review, decisions, defaultDecisions } from './review.js';
import { plan, run, readSuite, parseSuite } from './run.js';
import { checkOutput, markdown, summary, writeReport } from './report.js';

async function init(suite) {
  const file = resolve(suite);
  try {
    await copyFile(new URL('../examples/pass.json', import.meta.url), file, constants.COPYFILE_EXCL);
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error('Suite already exists. Run it or choose a new file.');
    throw error;
  }
  return {
    message: `Created ${file}\nRun the starter offline, then replace the recordings and checks with your own.`,
    data: { command: 'init', suite: file }
  };
}

function preflight(source, options) {
  const preview = plan(source, options);
  const count = (n, noun) => `${n} ${noun}${n === 1 ? '' : 's'}`;
  const lines = [`Validated ${count(preview.cases, 'case')}. Maximum live requests: ${preview.maxRequests}.`];
  for (const [name, target] of Object.entries(preview.targets)) {
    lines.push(`${name}: ` + (target.mode === 'recorded' ? 'recorded'
      : `${target.models.join(', ')} at ${target.origin} (up to ${count(target.maxRequests, 'call')})`));
  }
  if (preview.maxRetriesPerRequest) {
    lines.push(`A rate-limited or failing server gets up to ${preview.maxRetriesPerRequest} retries per request.`);
  }
  lines.push('Dry run only. No requests sent, credentials checked or reports written.');
  return { message: lines.join('\n'), data: { command: 'plan', ...preview } };
}

function runResult(report, out, digest) {
  const issues = report.results.filter(result => ['regression', 'existing', 'error', 'review'].includes(result.status));
  return {
    command: 'run', modes: report.modes, summary: report.summary, patterns: report.patterns,
    issues: issues.slice(0, 20).map(({ id, trial, status, checks, baseline, candidate }) => ({
      id, trial, status, checks: checks.filter(check => !check.candidate),
      ...(baseline.error && { baselineError: baseline.error }),
      ...(candidate?.error && { candidateError: candidate.error })
    })),
    issuesTruncated: issues.length > 20, reportSha256: digest,
    files: { html: resolve(out, 'index.html'), json: resolve(out, 'report.json'),
      junit: resolve(out, 'junit.xml'), checksums: resolve(out, 'SHA256SUMS') }
  };
}

async function main(opts, action) {
  if (opts.help) return { message: opts.help, data: { command: 'help', usage: opts.help } };
  if (opts.version) return { message: opts.version, data: { command: 'version', version: opts.version } };
  if (opts.demo) return demo();
  if (opts.history) return history(opts);
  if (opts.skill) return installSkill(opts.target);
  if (opts.audit) return runAudit(opts);
  if (opts.init) return init(opts.suite);
  if (opts.liveApp) return runApp(opts);
  if (opts.replayApp) return replayApp(opts);
  if (opts.review) return review(opts);
  const out = resolve(opts.out ?? 'migration-report');
  const capture = opts['save-replay'];
  if (!opts.suite || opts.out === '') throw new Error('Provide a suite and nonempty output directory');
  if (capture !== undefined) {
    if (!capture || resolve(capture) === out || resolve(capture).startsWith(out + sep)) {
      throw new Error('Save private replays outside the evidence directory');
    }
    // Catch bad destinations before any billable calls. Exclusive creation
    // below still protects against a file appearing during the run.
    await access(dirname(capture), constants.W_OK);
    const existing = await lstat(capture).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (existing) throw new Error('Replay destination already exists');
  }
  let source = await readFile(opts.suite, 'utf8');
  const all = readSuite(source);
  let items = all;
  if (opts.from) items = items.filter(item => item?.request?.model === opts.from);
  if (!items.length) throw new Error('No calls match --from');
  for (const override of opts.set ?? []) {
    const split = override.indexOf('=');
    const key = override.slice(0, split);
    if (split < 1 || !/^[a-z][a-z_0-9]*$/.test(key) || ['model','input','system','instructions'].includes(key)) {
      throw new Error('Use --set KEY=JSON for candidate settings');
    }
    let value;
    try { value = JSON.parse(override.slice(split + 1)); }
    catch { throw new Error('Expected a JSON value for --set'); }
    for (const item of items) item.candidateParams = { ...item.candidateParams, [key]: value };
  }
  if (opts.from || opts.set) source = JSON.stringify(items);
  // Keep other routes frozen in the exported comparison.
  const frozen = opts.from && capture ? all.filter(item => item.request.model !== opts.from) : [];
  const controls = frozen.map(item => {
    const { candidateParams, ...entry } = item;
    return { ...entry, candidate: entry.baseline };
  });
  if (frozen.length) {
    parseSuite(JSON.stringify(controls), {});
    if (Number(opts.repeat) > 1 && frozen.some(c => c.id.length > 119)) throw new Error('Repeated replay IDs need room for a trial prefix.');
  }
  const apis = new Set(items.map(item => item?.api ?? 'chat'));
  if (apis.size > 1 && (opts.candidate || opts.baseline)) throw new Error('Mixed APIs. Select a model with --from.');
  const dryRun = opts['dry-run'];
  const route = { dryRun, api: items[0]?.api, recorded: !!items[0]?.origin };
  const options = {
    diff: opts.diff, decisions: await decisions(opts.decisions ?? defaultDecisions, !opts.decisions),
    baseline: endpoint('baseline', opts.baseline, process.env, route),
    candidate: endpoint('candidate', opts.candidate, process.env, route),
    repeat: Number(opts.repeat ?? 1), capture, includeOutputs: opts['include-outputs'],
    commit: process.env.GITHUB_SHA
  };
  if (dryRun) return preflight(source, options);
  await checkOutput(out);
  const { report, replay, errorDetails } = await run(source, options);
  // Save paid answers first, in case writing the report fails.
  const captured = capture && replay.some(item =>
    (options.baseline && item.baseline) || (options.candidate && item.candidate) || !report.summary.errors);
  if (captured) {
    const pairs = [...replay];
    for (const item of controls) {
      for (let i = 1; i <= options.repeat; i++) {
        pairs.push({ ...item, id: options.repeat === 1 ? item.id : `trial-${i}-${item.id}` });
      }
    }
    await writeFile(capture, JSON.stringify(pairs, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  }
  const digest = await writeReport(out, report);
  const { verdict, regressions } = report.summary;
  if (action) {
    await appendFile(process.env.GITHUB_OUTPUT, `verdict=${verdict}\nregressions=${regressions}\nreport-sha256=${digest}\n`);
    await appendFile(process.env.GITHUB_STEP_SUMMARY, markdown(report, digest));
  }
  const lines = [summary(report)];
  // Action logs can be public, and a provider error can quote the prompt.
  if (!action) lines.push(...errorDetails.slice(0, 5).map(detail => `  ${detail}`));
  lines.push(`Evidence: ${resolve(out, 'index.html')}`);
  if (captured) {
    lines.push(`Replay: ${resolve(capture)}` + (report.summary.errors
      ? ` (${report.summary.errors} incomplete. Add the missing recordings or remove those cases before replaying.)` : ''));
  }
  return {
    exitCode: { passed: 0, blocked: 1, incomplete: 2 }[verdict],
    message: lines.join('\n'),
    data: {
      ...runResult(report, out, digest),
      ...(!action && errorDetails.length && { errorDetails: errorDetails.slice(0, 5) }),
      ...(captured && { replay: resolve(capture) })
    }
  };
}

export async function execute(options, { action = false, json = false } = {}) {
  try {
    const { message, data, exitCode = 0 } = await main(options(), action);
    process.exitCode = exitCode;
    console.log(json ? JSON.stringify({ schemaVersion: 1, exitCode, ...data }) : message);
  } catch (error) {
    const message = error.message.replace(/[\r\n]/g, ' ');
    if (json) console.log(JSON.stringify({ schemaVersion: 1, exitCode: 2, error: message }));
    else console.error('promptparity:', message);
    process.exitCode = 2;
  }
}

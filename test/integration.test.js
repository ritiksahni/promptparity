import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { run, sha256 } from '../src/run.js';

const execute = promisify(execFile);
const example = resolve('test/fixtures/code-review.json');
const cli = resolve('src/cli.js');
const action = resolve('src/action.js');
const prompt = 'sensitive input not for export';
const answer = 'private response text';
const item = {
  id: 'routing', request: { model: 'shop-router', messages: [{ role: 'user', content: prompt }] },
  baseline: { model: 'ft:test:old', content: answer },
  candidate: { model: 'ft:test:new', content: 'different private response' },
  checks: [{ type: 'exact', value: answer, label: 'Preserve wording' }]
};

async function setup(t) {
  // macOS reports /var as /private/var from inside the child process.
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 'migration-test-')));
  t.after(() => rm(cwd, { force: true, recursive: true }));
  await writeFile(join(cwd, 'cases.jsonl'), JSON.stringify(item) + '\n');
  const read = path => readFile(join(cwd, path), 'utf8');
  const report = async () => JSON.parse(await read('migration-report/report.json'));
  async function invoke(args, env = {}) {
    try {
      const { stdout } = await execute(process.execPath, args, { cwd, env });
      return { code: 0, stdout };
    } catch (error) {
      return { code: error.code, stdout: error.stdout, stderr: error.stderr };
    }
  }
  return { cwd, read, report, invoke };
}

async function serve(t, respond) {
  const server = createServer(async (req, res) => {
    const body = [];
    for await (const chunk of req) body.push(chunk);
    respond(req, res, JSON.parse(Buffer.concat(body).toString()));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}/v1`;
}

test('live comparison detects an intermittent HTTP 200 regression and saves a reproducible replay', async t => {
  const { cwd, invoke, read, report } = await setup(t);
  const requests = [];
  const url = await serve(t, (req, res, body) => {
    requests.push([req.url, body.model, req.headers.authorization, body.messages[0].content]);
    const model = requests.length === 1 ? 'ft:deployed:101' : 'ft:canary:102';
    const content = requests.length === 3 ? 'intermittent difference' : answer;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ model, choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }] }));
  });
  const { code, stdout } = await invoke([cli, 'cases.jsonl', '--baseline', '@request', '--candidate', 'canary',
    '--repeat', '3', '--save-replay', 'private.replay.json'], {
    BASELINE_BASE_URL: url, BASELINE_API_KEY: 'old-key',
    CANDIDATE_BASE_URL: url, CANDIDATE_API_KEY: 'new-key'
  });
  assert.equal(code, 1);
  assert.deepEqual(requests, ['shop-router', 'canary', 'canary', 'canary'].map((id, i) =>
    ['/v1/chat/completions', id, i === 0 ? 'Bearer old-key' : 'Bearer new-key', prompt]));
  const live = await report();
  assert.equal(live.summary.regressions, 1);
  assert.equal(live.summary.passed, 2);
  assert.equal(live.results[1].candidate.httpStatus, 200);
  assert.equal(live.results[1].candidate.returned, 'ft:canary:102');
  assert.equal(live.results[1].baseline.requested, 'shop-router');
  assert.equal(live.results[1].status, 'regression');
  assert.equal(live.results[1].trial, 2);
  const artifacts = [stdout, JSON.stringify(live), await read('migration-report/index.html'), await read('migration-report/junit.xml')];
  for (const text of artifacts) {
    for (const secret of [prompt, answer, 'intermittent difference', 'old-key', 'new-key', url]) {
      assert.equal(text.includes(secret), false);
    }
  }
  if (process.platform !== 'win32') assert.equal((await stat(join(cwd, 'private.replay.json'))).mode & 0o777, 0o600);
  const offline = await invoke([cli, 'private.replay.json']);
  assert.equal(offline.code, 1);
  const replay = await report();
  assert.deepEqual(replay.summary, live.summary);
  for (const side of ['baseline', 'candidate']) {
    assert.equal(replay.results[1][side].requestSha256, live.results[1][side].requestSha256);
    assert.equal(replay.results[1][side].outputSha256, live.results[1][side].outputSha256);
  }
  assert.equal(requests.length, 4);
});

test('provider errors are incomplete and do not leak bodies, follow redirects or call a candidate after a failed baseline', async t => {
  const { invoke, report } = await setup(t);
  let calls = 0;
  const url = await serve(t, (req, res) => {
    calls++;
    if (calls === 1) res.writeHead(401);
    if (calls === 2) res.writeHead(307, { Location: '/sensitive' });
    res.end('provider-private');
  });
  const env = { BASELINE_BASE_URL: url, CANDIDATE_BASE_URL: url };
  const first = await invoke([cli, 'cases.jsonl', '--baseline', 'old', '--candidate', 'new'], env);
  assert.equal(first.code, 2);
  assert.equal(calls, 1);
  assert.equal((await report()).results[0].candidate, null);
  assert.match(first.stdout, /HTTP 401/);
  for (const error of ['Request failed', 'Invalid completion']) {
    const second = await invoke([cli, 'cases.jsonl', '--candidate', 'new'], env);
    assert.equal(second.code, 2);
    const evidence = await report();
    assert.equal(evidence.summary.verdict, 'incomplete');
    assert.equal(evidence.summary.regressions, 0);
    assert.equal(evidence.results[0].candidate.error, error);
    assert.doesNotMatch(second.stdout + JSON.stringify(evidence), /provider-private/);
  }
  assert.equal(calls, 3);
});

test('timeouts do not masquerade as behavior changes', async () => {
  const { report } = await run(JSON.stringify(item), {
    candidate: { model: 'router' }, fetchImpl: async (_, { signal }) => {
      assert.equal(signal instanceof AbortSignal, true);
      throw new DOMException('test timeout', 'TimeoutError');
    }
  });
  assert.equal(report.results[0].candidate.error, 'Timeout');
  assert.equal(report.summary.errors, 1);
  assert.equal(report.summary.changed, 0);
});

test('the guide walkthrough reproduces the simulated billing failure offline', async t => {
  const { invoke, read } = await setup(t);
  const { code, stdout } = await invoke([resolve('examples/billing/demo.js')], { PATH: process.env.PATH });
  assert.equal(code, 0);
  const readme = await readFile('docs/guide.md', 'utf8');
  const sample = readme.replaceAll('\r\n', '\n').split('```text\n')[1]?.split('\n```')[0];
  assert.ok(sample && stdout.includes(sample), 'Update the guide transcript to match the walkthrough');
  assert.match(stdout, /8\/8 calls matched · 0 provider requests/);
  const html = await read('.promptparity/runs/run-1-report.html');
  assert.match(html, /SIMULATION/);
  assert.match(html, /issue_refund/);
});

test('the legacy support bot example still reads previously saved comparisons', async t => {
  const { invoke, read } = await setup(t);
  const { code } = await invoke([resolve('examples/quickstart.js')]);
  assert.equal(code, 0);
  const report = JSON.parse(await read('migration-report/quickstart/report.json'));
  assert.deepEqual(report.modes, { baseline: 'recorded', candidate: 'recorded' });
  assert.equal(report.summary.verdict, 'blocked');
  assert.equal(report.summary.comparisons, 24);
  assert.equal(report.patterns[0].kind, 'broken');
  assert.equal(report.patterns[0].count, 4);
  assert.deepEqual(report.verification.failedTrials, [1]);
  assert.deepEqual(report.verification.runs[0].isolation.calls, ['refund-final-sale-damaged']);
  assert.ok(report.verification.runs.every(r => r.after.outcome === 'passed'));
  const trials = async file => (await run(await readFile('examples/results/' + file, 'utf8'))).report.summary;
  const before = await trials('2-without-temperature.json');
  assert.deepEqual([before.comparisons, before.blocked], [24, 4]);
  const after = await trials('3-with-higher-limit.json');
  assert.deepEqual([after.comparisons, after.passed], [24, 24]);
});

test('Action and CLI agree on the failing demo and publish independently checkable evidence', async t => {
  const { cwd, read, invoke, report } = await setup(t);
  const demo = await invoke([cli, example]);
  const local = await report();
  assert.equal(demo.code, 1);
  const result = await invoke([action], {
    GITHUB_OUTPUT: join(cwd, 'outputs'), GITHUB_STEP_SUMMARY: join(cwd, 'summary'),
    GITHUB_SHA: 'd'.repeat(40), INPUT_SUITE: example
  });
  assert.equal(result.code, 1);
  const ci = await report();
  assert.deepEqual(ci.results, local.results);
  assert.equal(ci.commit, 'd'.repeat(40));
  assert.equal(ci.suiteSha256, sha256(await readFile(example)));
  assert.deepEqual(ci.summary, { verdict: 'blocked', comparisons: 4, passed: 2, blocked: 2,
    errors: 0, changed: 3, regressions: 2, existing: 0, fixes: 0 });
  const digest = sha256(await read('migration-report/report.json'));
  assert.equal(await read('outputs'), `verdict=blocked\nregressions=2\nreport-sha256=${digest}\n`);
  assert.match(await read('summary'), /removed-api-field/);
  assert.match(await read('migration-report/junit.xml'), /tests="4" failures="2" errors="0"/);
  const sums = (await read('migration-report/SHA256SUMS')).trim().split('\n');
  assert.equal(sums.length, 3);
  for (const entry of sums) {
    const [expected, file] = entry.split('  ');
    assert.equal(sha256(await read('migration-report/' + file)), expected);
  }
});

test('passing exit, invalid suite exit, explicit output disclosure and HTML escaping', async t => {
  const { cwd, invoke, read } = await setup(t);
  assert.equal((await invoke([cli, resolve('examples/pass.json')])).code, 0);
  assert.equal((await invoke([cli, 'cases.jsonl', '--save-replay', 'migration-report/raw.json'])).code, 2);
  const duplicate = await invoke([cli, 'cases.jsonl', '--save-replay', 'cases.jsonl', '--candidate', 'model']);
  assert.match(duplicate.stderr, /already exists/);
  await writeFile(join(cwd, 'bad.json'), 'invalid-' + prompt);
  const invalid = await invoke([cli, 'bad.json']);
  assert.equal(invalid.code, 2);
  assert.ok(!invalid.stderr.includes(prompt));
  const evil = '</pre><script>attack()</script>';
  await writeFile(join(cwd, 'out.json'), JSON.stringify([{ ...item, candidate: { model: 'model', content: evil } }]));
  const result = await invoke([cli, 'out.json', '--include-outputs']);
  assert.equal(result.code, 1);
  const html = await read('migration-report/index.html');
  assert.ok(html.includes('&lt;script&gt;attack()'));
  assert.ok(!html.includes(evil));
  assert.ok(!html.includes(prompt));
});

test('migration settings change independently of the conversation and per-case routes are honored', async () => {
  const source = await readFile('test/fixtures/openai.json', 'utf8');
  const requests = [];
  const target = { model: '@request' };
  const { report } = await run(source, { baseline: target, candidate: target, fetchImpl: async (_, opts) => {
    const request = JSON.parse(opts.body);
    requests.push(request);
    const { tool_calls } = JSON.parse(source)[0].baseline;
    return Response.json({ model: request.model, choices: [{ message: { tool_calls }, finish_reason: 'tool_calls' }] });
  } });
  assert.equal(report.summary.verdict, 'passed');
  assert.equal(requests[0].model, 'gpt-4o');
  assert.equal(requests[1].model, 'gpt-6-luna');
  assert.equal(requests[0].temperature, 0);
  assert.equal(requests[1].temperature, undefined);
  assert.equal(requests[1].reasoning_effort, 'none');
  assert.deepEqual(requests[0].messages, requests[1].messages);
  assert.deepEqual(requests[0].tools, requests[1].tools);
  for (const candidateParams of [{ messages: [] }, { stream: true }, null, { n: 5 }]) {
    await assert.rejects(run(JSON.stringify({ ...item, candidateParams })));
  }
});

async function agent(invoke, args, env) {
  const { code, stdout, stderr } = await invoke([cli, ...args, '--json'], env);
  assert.equal(stderr || '', '');
  assert.equal(stdout.trim().split('\n').length, 1);
  const result = JSON.parse(stdout);
  assert.equal(result.schemaVersion, 1);
  assert.equal(result.exitCode, code);
  return result;
}

test('an agent can initialize and run a suite from a separate app without overwriting existing cases', async t => {
  const { cwd, invoke, read } = await setup(t);
  const created = await agent(invoke, ['init']);
  assert.equal(created.suite, join(cwd, 'promptparity.json'));
  const passed = await agent(invoke, [created.suite, '--out', 'review folder']);
  assert.equal(passed.summary.verdict, 'passed');
  assert.equal(passed.exitCode, 0);
  assert.equal(passed.files.html, join(cwd, 'review folder', 'index.html'));
  assert.equal(sha256(await readFile(passed.files.json)), passed.reportSha256);
  await writeFile(created.suite, JSON.stringify([item]));
  const duplicate = await agent(invoke, ['init']);
  assert.equal(duplicate.exitCode, 2);
  assert.deepEqual(JSON.parse(await read('promptparity.json')), [item]);
  const blocked = await agent(invoke, [created.suite]);
  assert.equal(blocked.exitCode, 1);
  assert.equal(blocked.summary.verdict, 'blocked');
  assert.equal(blocked.issues[0].id, 'routing');
  assert.equal(blocked.issues[0].checks[0].status, 'regression');
  assert.ok(!JSON.stringify(blocked).includes(answer));
  assert.ok(!JSON.stringify(blocked).includes(prompt));
});

test('preflight resolves live routes and call limits without keys, network traffic or files', async t => {
  const { invoke, read } = await setup(t);
  let calls = 0;
  const url = await serve(t, (req, res) => { calls++; res.end('{}'); });
  const plan = await agent(invoke, [resolve('test/fixtures/openai.json'), '--dry-run',
    '--baseline', '@request', '--candidate', '@request', '--repeat', '3'], {
    CANDIDATE_BASE_URL: url + '/private-path', CANDIDATE_API_KEY: 'private-key'
  });
  assert.equal(plan.exitCode, 0);
  assert.equal(plan.command, 'plan');
  assert.equal(plan.maxRequests, 4);
  assert.deepEqual(plan.targets.baseline.models, ['gpt-4o']);
  assert.deepEqual(plan.targets.candidate.models, ['gpt-6-luna']);
  assert.equal(plan.targets.candidate.maxRequests, 3);
  assert.equal(plan.targets.candidate.origin, new URL(url).origin);
  assert.doesNotMatch(JSON.stringify(plan), /private-/);
  const offline = await agent(invoke, [example, '--dry-run']);
  assert.equal(offline.maxRequests, 0);
  assert.equal(calls, 0);
  await assert.rejects(read('migration-report/report.json'), { code: 'ENOENT' });
});

test('machine-readable errors distinguish rejected inputs from incomplete model calls', async t => {
  const { invoke } = await setup(t);
  for (const args of [['--unknown'], ['missing.json'], ['cases.jsonl', '--dry-run', '--repeat', '2'],
    ['init', '--candidate', 'model'], ['cases.jsonl', '--candidate', 'model']]) {
    const result = await agent(invoke, args);
    assert.equal(result.exitCode, 2);
    assert.ok(result.error);
    assert.equal(result.files, undefined);
  }
  const url = await serve(t, (req, res) => { res.writeHead(503, { 'Retry-After': '0' }); res.end('private text'); });
  const result = await agent(invoke, ['cases.jsonl', '--candidate', 'new'], { CANDIDATE_BASE_URL: url });
  assert.equal(result.exitCode, 2);
  assert.equal(result.summary.verdict, 'incomplete');
  assert.equal(result.issues[0].candidateError, 'HTTP 503');
  assert.ok(result.files.json);
  assert.doesNotMatch(JSON.stringify(result), /private text/);
});

const completion = content => JSON.stringify({ model: 'new', choices: [{ message: { content }, finish_reason: 'stop' }] });

test('rate limits are retried a limited number of times and long waits are not', async t => {
  const { invoke, report } = await setup(t);
  let calls = 0;
  let failures = 2;
  let after = '0';
  const url = await serve(t, (req, res) => {
    if (++calls <= failures) { res.writeHead(429, { 'Retry-After': after }); return res.end('{}'); }
    res.end(completion(answer));
  });
  const live = () => invoke([cli, 'cases.jsonl', '--candidate', 'new'], { CANDIDATE_BASE_URL: url });
  assert.equal((await live()).code, 0);
  assert.equal(calls, 3);
  calls = 0; failures = 10;
  assert.equal((await live()).code, 2);
  assert.equal(calls, 3);
  assert.equal((await report()).results[0].candidate.error, 'HTTP 429');
  calls = 0; after = '3600';
  assert.equal((await live()).code, 2);
  assert.equal(calls, 1);
});

test('a provider explanation reaches the terminal but not the report or Action log', async t => {
  const { cwd, invoke, read } = await setup(t);
  const url = await serve(t, (req, res) => {
    res.writeHead(400);
    res.end(JSON.stringify({ error: { message: 'temperature is not supported\n\u001b[31m for key-123' } }));
  });
  const env = { CANDIDATE_BASE_URL: url, CANDIDATE_API_KEY: 'key-123' };
  const local = await invoke([cli, 'cases.jsonl', '--candidate', 'new'], env);
  assert.equal(local.code, 2);
  assert.match(local.stdout, /Candidate HTTP 400: temperature is not supported/);
  assert.doesNotMatch(local.stdout, /key-123|\u001b/);
  const ci = await invoke([action], { ...env, INPUT_SUITE: 'cases.jsonl', INPUT_CANDIDATE: 'new',
    GITHUB_OUTPUT: join(cwd, 'outputs'), GITHUB_STEP_SUMMARY: join(cwd, 'summary') });
  assert.equal(ci.code, 2);
  for (const text of [ci.stdout, await read('summary'), await read('migration-report/report.json'),
    await read('migration-report/index.html')]) assert.doesNotMatch(text, /temperature is not/);
});

test('an incomplete run keeps the answers it received and cannot be replayed as a pass', async t => {
  const { cwd, invoke, read } = await setup(t);
  await writeFile(join(cwd, 'two.json'), JSON.stringify([item, { ...item, id: 'second' }]));
  let calls = 0;
  const url = await serve(t, (req, res) => {
    if (++calls === 2) { res.writeHead(400); return res.end('{}'); }
    res.end(completion(answer));
  });
  const result = await invoke([cli, 'two.json', '--candidate', 'new', '--save-replay', 'kept.json'], { CANDIDATE_BASE_URL: url });
  assert.equal(result.code, 2);
  assert.match(result.stdout, /1 incomplete/);
  const [first, second] = JSON.parse(await read('kept.json'));
  assert.equal(first.candidate.choices[0].message.content, answer);
  assert.ok(second.baseline);
  assert.equal(second.candidate, undefined);
  const replay = await invoke([cli, 'kept.json']);
  assert.equal(replay.code, 2);
  assert.match(replay.stderr, /second: missing or invalid candidate recording/);
});

test('a report never replaces files that PromptParity did not write', async t => {
  const { cwd, invoke, read } = await setup(t);
  await mkdir(join(cwd, 'site'));
  await writeFile(join(cwd, 'site/index.html'), 'my site');
  let calls = 0;
  const url = await serve(t, (req, res) => { calls++; res.end(completion(answer)); });
  const env = { CANDIDATE_BASE_URL: url };
  const refused = await invoke([cli, 'cases.jsonl', '--candidate', 'new', '--out', 'site'], env);
  assert.equal(refused.code, 2);
  assert.match(refused.stderr, /index\.html/);
  assert.equal(calls, 0);
  assert.equal(await read('site/index.html'), 'my site');
  for (let i = 0; i < 2; i++) {
    assert.equal((await invoke([cli, 'cases.jsonl', '--candidate', 'new', '--out', 'reports'], env)).code, 0);
  }
});

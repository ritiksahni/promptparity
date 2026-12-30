import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { once } from 'node:events';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'node:http';
import { fakeBillingProvider } from '../examples/billing/provider.js';

const exec = promisify(execFile);
const cli = resolve('src/cli.js');
const billing = resolve('examples/billing/agent.js');
const send = `
import assert from 'node:assert/strict';
const call = (content = 'hello', extra = {}) => fetch(process.env.OPENAI_BASE_URL + '/chat/completions', {
  method:'POST', headers:{'content-type':'application/json', authorization:'Bearer ' + process.env.OPENAI_API_KEY},
  body:JSON.stringify({model:'old',messages:[{role:'user',content}],...extra})
});
`;

async function setup(t, respond) {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 'pp-test-')));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const requests = [];
  const env = { OPENAI_API_KEY: 'dummy-private-key', PATH: process.env.PATH };
  if (respond) {
    const api = createServer(async (req, res) => {
      const parts = [];
      for await (const part of req) parts.push(part);
      const body = JSON.parse(Buffer.concat(parts));
      requests.push(body);
      respond(res, body, requests.length, req);
    });
    api.listen(0, '127.0.0.1');
    await once(api, 'listening');
    env.OPENAI_BASE_URL = 'http://127.0.0.1:' + api.address().port + '/v1';
    env.ANTHROPIC_BASE_URL = env.OPENAI_BASE_URL;
    t.after(() => api.close());
  }
  const app = code => writeFile(join(cwd, 'app.mjs'), send + code);
  const read = file => readFile(join(cwd, '.promptparity/runs', file), 'utf8');
  const invoke = async (args, expect = 0, script = 'app.mjs') => {
    const result = await exec(process.execPath, [cli, ...args, '--json', '--', process.execPath, script],
      { cwd, env, timeout: 15000 }).catch(error => error);
    assert.equal(result.code ?? 0, expect, result.stdout + result.stderr);
    const data = JSON.parse(result.stdout);
    assert.equal(data.exitCode, expect);
    return { ...data, stderr: result.stderr };
  };
  const replay = (exit = 0, id = 'run-1') => invoke(['replay', id], exit);
  return { env, app, invoke, requests, read, replay, cwd };
}

test('billing agent reproduces the exact wrong refund ten times after the provider shuts down', async t => {
  const { env, invoke, read } = await setup(t);
  const fake = await fakeBillingProvider();
  env.OPENAI_BASE_URL = fake.base;
  try {
    const result = await invoke(['run','--model','replacement','--repeat','3','--max-calls','24'], 1, billing);
    assert.deepEqual(result.runs.map(r => r.verdict), ['passed','failed','passed']);
    assert.equal(result.summary.calls, 22);
    assert.equal(result.runs[0].steps[0].origin, new URL(fake.base).origin);
    assert.equal(result.runs[0].steps[0].appModel, 'claude-haiku-4-5-20251001');
    assert.equal(result.runs[0].steps[0].model, 'replacement');
    assert.equal(result.runs[0].steps[0].returned, 'replacement');
    assert.equal(result.summary.tokens, 2200);
    assert.ok(fake.requests.every(req => req.model === 'replacement'));
    const firstTurns = [0, 7, 15].map(i => fake.requests[i + 1].messages[2]);
    assert.equal(new Set(firstTurns.map(m => m.content)).size, 3);
    assert.equal(new Set(firstTurns.map(m => m.tool_calls[0].id)).size, 3);
    const tape = JSON.parse(await read('run-2.json'));
    assert.equal(tape.calls.length, 8);
    for (const [i, call] of tape.calls.entries()) {
      assert.deepEqual(call.forwarded, fake.requests[7 + i]);
      assert.equal(call.original.request.model, 'claude-haiku-4-5-20251001');
    }
    const html = await readFile(result.files.html, 'utf8');
    assert.match(html, /1 of 3 failed/);
    assert.match(html, /Requested replacement · Reported replacement/);
    assert.match(html, /Gateways can remap/);
    assert.match(html, /promptparity replay run-2/);
    assert.doesNotMatch(html, /example.test|Simulated reply|dummy-private-key/);
  } finally { fake.close(); }
  for (let i = 0; i < 10; i++) {
    const proof = await invoke(['replay','run-2'], 1, billing);
    assert.equal(proof.summary.matched, 8);
    assert.equal(proof.summary.providerCalls, 0);
    assert.equal(proof.recorded, 'failed');
    assert.match(proof.stderr, /Refunded inv_1, inv_2/);
  }
});

test('the refund example detects double payments and only authorizes the later charge once', async t => {
  const agent = resolve('examples/refunds/agent.js');
  let attempts;
  const receipts = {};
  const { cwd, env } = await setup(t, (res, { messages }) => {
    const customer = messages[1].content.includes('ana@example.com') ? 'ana' : 'ben';
    const results = messages.filter(m => m.role === 'tool');
    if (results.length) receipts[customer] = results.map(m => JSON.parse(m.content));
    const message = { role: 'assistant', content: 'Done' };
    if (messages.length === 2 && attempts[customer].length) {
      message.tool_calls = attempts[customer].map((invoice_id, i) => ({
        id: 'call_' + i, type: 'function',
        function: { name: 'issue_refund', arguments: JSON.stringify({ invoice_id }) }
      }));
    }
    res.end(JSON.stringify({ choices: [{ message }] }));
  });
  attempts = { ana: ['in_302'], ben: [] };
  await exec(process.execPath, [agent], { cwd, env });
  attempts.ana.push('in_302');
  await assert.rejects(exec(process.execPath, [agent], { cwd, env }), error => {
    assert.equal(error.code, 1);
    assert.match(error.stderr, /Refunded ana@example.com .* against policy/);
    return true;
  });
  attempts = { ana: ['in_301', 'in_302', 'in_302'], ben: ['in_402'] };
  await exec(process.execPath, [agent, '--check-in-code'], { cwd, env });
  assert.deepEqual(receipts.ana.map(r => r.ok ?? r.error), [
    'Refused. Not a duplicate charge.', true, 'Refused. Already refunded.'
  ]);
  assert.equal(receipts.ben[0].error, 'Refused. Not a duplicate charge.');
});

test('a cutoff on HTTP 200 explains a failed run and replay without overriding the app verdict', async t => {
  const { cwd, env, app, requests, invoke } = await setup(t, res => res.end(JSON.stringify({
    model: 'old', choices: [{ message: { role: 'assistant', content: null }, finish_reason: 'length' }]
  })));
  await app(`const result = await (await call()).json();
    if (result.choices[0].finish_reason === 'length') process.exitCode = 1;`);
  for (const args of [['run'], ['replay', 'run-1']]) {
    await assert.rejects(exec(process.execPath, [cli, ...args, '--', process.execPath, 'app.mjs'], { cwd, env }), error => {
      assert.equal(error.code, 1);
      assert.match(error.stdout, /Call 1 · HTTP 200 · output token limit reached/);
      return true;
    });
  }
  assert.equal(requests.length, 1);
  await app('await call();');
  const passed = await invoke(['run']);
  assert.match(await readFile(passed.files.html, 'utf8'), /Output token limit reached/);
});

test('different parallel requests can reverse order without swapping answers', async t => {
  const { env, app, invoke, replay, requests } = await setup(t, (res, body) => {
    const value = body.messages[0].content;
    setTimeout(() => res.end(value), value === 'A' ? 50 : 0);
  });
  await app(`
    const inputs = process.env.REVERSE ? ['B','A'] : ['A','B'];
    const out = await Promise.all(inputs.map(async v => (await call(v)).text()));
    assert.deepEqual(out, inputs);
  `);
  await invoke(['run']);
  env.REVERSE = 'true';
  await replay();
  assert.equal(requests.length, 2);
});

test('400, 429, retry headers and repeated requests replay in order without a fallback', async t => {
  const { app, invoke, read, replay, requests } = await setup(t, (res, body, n) => {
    res.writeHead([400,429,200][n-1], { 'retry-after': '1', 'set-cookie':'secret-session', 'x-api-key':'hidden-key' });
    res.end('attempt-' + n);
  });
  await app(`
    for (const [i, status] of [400,429,200].entries()) {
      const r = await call();
      assert.equal(r.status, status);
      assert.equal(r.headers.get('retry-after'), '1');
      assert.equal(await r.text(), 'attempt-' + (i+1));
    }
  `);
  const result = await invoke(['run']);
  assert.equal(result.summary.unknownUsage, 3);
  assert.doesNotMatch(await read('run-1.json'), /hidden-key|dummy-private-key|secret-session|authorization/);
  await replay();
  assert.equal(requests.length, 3);
});

test('a provider rejection that exits the app is a replayable failure', async t => {
  const { app, invoke, replay } = await setup(t, res => res.writeHead(400).end('temperature unsupported'));
  await app("const r = await call(); if (r.status === 400 && await r.text() === 'temperature unsupported') process.exitCode = 7;");
  const result = await invoke(['run','--stop-on-failure','--repeat','30'], 1);
  assert.equal(result.runs.length, 1);
  assert.equal(result.runs[0].steps[0].status, 400);
  assert.equal((await replay(1)).app.exit, 7);
});

test('SSE bytes and split token usage on native Anthropic survive replay', async t => {
  const events = 'data: {"type":"message_start","message":{"usage":{"input_tokens":50}}}\n\n' +
    'data: {"type":"message_delta","usage":{"output_tokens":4}}\n\ndata: {"type":"message_stop"}\n\n';
  const { app, invoke, replay, requests } = await setup(t, (res, body, n, req) => {
    assert.equal(req.url, '/v1/messages');
    res.writeHead(200, { 'content-type':'text/event-stream' });
    res.write(events.slice(0, 37));
    setTimeout(() => res.end(events.slice(37)), 10);
  });
  await app(`
    const response = await fetch(process.env.ANTHROPIC_BASE_URL + '/v1/messages', {
      method:'POST', headers: { 'x-api-key': 'private-key', 'anthropic-version':'2023-06-01' },
      body:JSON.stringify({model:'model', messages:[{role:'user',content:'a'}], stream:true}) });
    assert.equal(await response.text(), ${JSON.stringify(events)});
  `);
  const result = await invoke(['run']);
  assert.equal(result.summary.tokens, 54);
  await replay();
  assert.equal(requests.length, 1);
});

test('broken streams preserve partial data and abort instead of completing successfully', async t => {
  const { app, invoke, replay, read } = await setup(t, res => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('data: partial\n\n');
    setTimeout(() => res.destroy(), 90);
  });
  await app(`
    const stream = (await call('hi', {stream:true})).body.getReader();
    const part = await stream.read();
    assert.match(new TextDecoder().decode(part.value), /partial/);
    await assert.rejects(stream.read());
    process.exitCode = 8;
  `);
  const result = await invoke(['run'], 1);
  assert.equal(result.runs[0].app.exit, 8);
  assert.equal(JSON.parse(await read('run-1.json')).calls[0].response.interrupted, true);
  assert.equal((await replay(1)).app.exit, 8);
});

test('missing, extra and changed calls never pass even if the command swallows a mismatch', async t => {
  const { app, invoke, replay, requests } = await setup(t, res => res.end('recorded'));
  const source = (stamp, id, value) => `
    await (await call('first')).text();
    const r = await call('next', { metadata: { stamp:${stamp}, id:'${id}' }, messages:[
      { role:'tool', content:'${value}' }
    ] });
    if (r.status === 409) console.error('mismatch');
  `;
  await app(source(1,'uuid','old'));
  await invoke(['run']);
  for (const [body, field] of [
    [source(2,'uuid','old'), 'metadata.stamp'],
    [source(1,'random','old'), 'metadata.id'],
    [source(1,'uuid','fresh'), 'messages[0].content'],
    ["await call('first')", 'request never made'],
    [source(1,'uuid','old') + 'await call()', 'extra request']
  ]) {
    await app(body);
    const result = await replay(2);
    assert.equal(result.mismatch.field, field);
    if (!field.includes(' ')) {
      assert.equal(result.mismatch.expected, 2);
      assert.match(result.stderr, /mismatch/);
    }
  }
  assert.equal(requests.length, 2);
});

test('failure halfway through an agent is captured and a handler-only fix can pass', async t => {
  const { app, invoke, replay, requests } = await setup(t, res => res.end('bad input'));
  await app("JSON.parse(await (await call('step 1')).text()); await call('step 2');");
  await invoke(['run'], 1);
  const proof = await replay(1);
  assert.match(proof.stderr, /SyntaxError/);
  assert.equal(proof.summary.matched, 1);
  await app("const value = await (await call('step 1')).text(); assert.equal(value, 'bad input');");
  assert.equal((await replay()).recorded, 'failed');
  assert.equal(requests.length, 1);
});

test('budget shared across runs and concurrent calls, no capture and unused overrides block passes', async t => {
  const { app, invoke, requests } = await setup(t, res => res.end('{}'));
  await app("await Promise.all([call('A'),call('B')]);");
  const result = await invoke(['run','--max-calls','3','--repeat','30'], 2);
  assert.equal(result.summary.calls, 3);
  assert.equal(result.summary.incomplete, 1);
  assert.equal(requests.length, 3);
  await app('await call()');
  assert.equal((await invoke(['run','--max-calls','1','--repeat','2'], 2)).exhausted, true);
  await invoke(['run','--from','other','--model','new'], 2);
  await app('');
  const empty = await invoke(['run'], 2);
  assert.match(empty.runs[0].problem, /Mocked/);
  assert.equal(requests.length, 5);
});

test('secrets in requests and reflected credentials in errors are never saved', async t => {
  const { app, invoke, read, requests, replay } = await setup(t, res => res.writeHead(400).end('Invalid dummy-private-key'));
  await app('await call()');
  await invoke(['run'], 2);
  assert.doesNotMatch(await read('run-1.json'), /dummy-private-key/);
  await replay(2);
  await app("await call('hello', {api_key:'hidden-value'})");
  await invoke(['run'], 2);
  assert.equal(requests.length, 1);
  assert.doesNotMatch(await read('run-2.json'), /hidden-value/);
});

test('batch logs and failure summaries omit environment and request credentials', async t => {
  const { app, cwd, env, read, invoke } = await setup(t, res => res.end('ok'));
  env.ANTHROPIC_AUTH_TOKEN = 'token+with/slashes';
  await app(`
    await fetch(process.env.OPENAI_BASE_URL + '/chat/completions', {
      method:'POST', headers:{ authorization:'Bearer local-provider-secret' },
      body:JSON.stringify({model:'old',messages:[]})
    });
    console.log('Error: local-provider-secret');
    console.log(encodeURIComponent(process.env.ANTHROPIC_AUTH_TOKEN));
    console.log('X-API-Key: another-secret');
    process.stderr.write('Error: ' + process.env.OPENAI_API_KEY.slice(0, 6));
    await new Promise(done => setTimeout(done, 5));
    console.error(process.env.OPENAI_API_KEY.slice(6));
    console.error('Error: wrong invoice');
    process.exitCode = 1;
  `);
  const secrets = /dummy-private-key|local-provider-secret|token%2Bwith|another-secret/;
  for (const parallel of ['1', '2']) {
    const result = await exec(process.execPath, [cli, 'run', '--repeat', '2', '--parallel', parallel,
      '--', process.execPath, 'app.mjs', env.OPENAI_API_KEY], { cwd, env }).catch(e => e);
    assert.equal(result.code, 1);
    assert.doesNotMatch(result.stdout + result.stderr, secrets);
    assert.match(result.stdout, /2×  Error: wrong invoice/);
  }
  const batch = await invoke(['run', '--repeat', '2', '--parallel', '2'], 1);
  assert.doesNotMatch(JSON.stringify(batch), secrets);
  for (let i = 1; i <= 6; i++) {
    const log = await read('run-' + i + '-output.log');
    assert.doesNotMatch(log, secrets);
    assert.match(log, /\[redacted\]/);
    assert.match(log, /Error: wrong invoice/);
  }
});

test('a captured output tail never starts in the middle of a credential', async t => {
  const { app, read, invoke } = await setup(t, res => res.end('ok'));
  await app(`
    await call();
    console.log(process.env.OPENAI_API_KEY);
    console.log('x'.repeat(65520));
    console.log('done');
  `);
  await invoke(['run', '--repeat', '2', '--parallel', '2']);
  const log = await read('run-1-output.log');
  assert.doesNotMatch(log, /private-key|ate-key/);
  assert.match(log, /^x+\ndone/);
});

test('a changed prompt or tool schema needs a new run, and damage prevents launching the child', async t => {
  const { app, invoke, requests, replay, read, cwd } = await setup(t, res => res.end('ok'));
  const script = (prompt, tool) => `await call('${prompt}', {tools:[{type:'function',function:{name:'${tool}'}}]})`;
  await app(script('look up ticket','lookup'));
  await invoke(['run']);
  await app(script('read ticket','lookup'));
  assert.equal((await replay(2)).mismatch.field, 'messages[0].content');
  await app(script('look up ticket','fetch'));
  assert.equal((await replay(2)).mismatch.field, 'tools[0].function.name');
  assert.equal(requests.length, 1);
  await app("console.error('child was launched')");
  const raw = await read('run-1.json');
  await writeFile(join(cwd, '.promptparity/runs/run-1.json'), raw.replace('look up ticket','tampered'));
  const result = await replay(2);
  assert.match(result.error, /damaged/);
  assert.doesNotMatch(result.stderr, /child was launched/);
});

test('30 fresh app processes share one budget and retain a distinct replay for each outcome', async t => {
  const { app, invoke, requests, replay } = await setup(t, (res, body, n) => {
    res.end(JSON.stringify({ result: n === 17 ? 'incorrect' : 'ok', usage: { total_tokens: n } }));
  });
  await app("const data = await (await call()).json(); if (data.result !== 'ok') process.exitCode = 10;");
  const batch = await invoke(['run','--repeat','30','--max-calls','30'], 1);
  assert.equal(batch.runs.length, 30);
  assert.equal(batch.summary.tokens, 465);
  assert.equal(batch.summary.passed, 29);
  assert.equal(batch.runs[16].id, 'run-17');
  assert.equal((await replay(1, 'run-17')).app.exit, 10);
  assert.equal((await replay(0, 'run-18')).app.exit, 0);
  assert.equal(requests.length, 30);
});

async function command(cwd, args, status = 0) {
  const result = await exec(process.execPath, [cli, '--json', ...args],
    { cwd, env: { PATH: process.env.PATH }, timeout: 20000 }).catch(error => error);
  assert.equal(result.code ?? 0, status, result.stdout + result.stderr);
  const data = JSON.parse(result.stdout);
  assert.equal(data.exitCode, status);
  return data;
}

test('demo, history and inspection verify a handler fix while keeping bodies private by default', async t => {
  const { cwd } = await setup(t);
  assert.deepEqual((await command(cwd, ['list'])).runs, []);
  const demo = await command(cwd, ['demo']);
  assert.equal(demo.id, 'run-2');
  assert.equal(demo.replay.outcome, 'still-failing');
  assert.equal(demo.fixed.outcome, 'now-passing');
  assert.equal(demo.fixed.summary.matched, 8);
  assert.equal(demo.fixed.summary.providerCalls, 0);
  assert.equal(demo.fixed.originalApp.exit, 1);
  assert.equal(demo.fixed.app.exit, 0);
  assert.match(await readFile(demo.fixed.files.html, 'utf8'), /Now passing/);
  const list = await command(cwd, ['list','--status','failed','--limit','1']);
  assert.deepEqual(list.runs.map(r=>r.id), ['run-2']);
  const safe = await command(cwd, ['inspect','last-failed']);
  assert.equal(safe.run.id,'run-2');
  assert.doesNotMatch(JSON.stringify(safe) + await readFile(safe.files.html, 'utf8'), /example.test|Simulated reply/);
  const privateView = await command(cwd, ['inspect','last-failed','--reveal']);
  assert.equal(privateView.details.length,8);
  const html = await readFile(privateView.files.html, 'utf8');
  assert.match(html,/Requested tools/);
  assert.match(html,/Tool results in this request/);
  assert.match(html,/lee@example.test/);
  assert.doesNotMatch(html,/billing-example-only/);
  assert.equal((await command(cwd,['inspect','last'])).run.id,'run-3');
  await command(cwd,['delete','run-2'],2);
  await command(cwd,['delete','last-failed','--yes'],2);
  await command(cwd,['delete','run-2','--yes']);
  await assert.rejects(readFile(privateView.files.html), {code:'ENOENT'});
  await assert.rejects(readFile(demo.fixed.files.html), {code:'ENOENT'});
  await command(cwd,['inspect','last-failed'],2);
  assert.equal((await command(cwd,['list'])).runs.length,2);
});

test('history sorts numeric IDs, filters incomplete captures and never reuses deleted IDs', async t => {
  const { cwd, app, invoke } = await setup(t, res=>res.end('ok'));
  await app('await call()');
  await invoke(['run','--repeat','10']);
  const latest = await command(cwd,['list','--limit','2']);
  assert.deepEqual(latest.runs.map(r=>r.id), ['run-10','run-9']);
  await command(cwd,['delete','run-10','--yes']);
  await app('');
  await invoke(['run'],2);
  const incomplete = await command(cwd,['list','--status','incomplete']);
  assert.equal(incomplete.runs[0].id,'run-11');
  assert.match((await command(cwd,['inspect','last'])).run.problem,/No captured calls/);
  await command(cwd,['delete','../file','--yes'],2);
  await command(cwd,['inspect','../file'],2);
  await command(cwd,['list','--limit','0'],2);
  await command(cwd,['list','--status','invalid'],2);
});

test('changed tool data gets a private before/after diff only on request', async t => {
  const { cwd, app, invoke, requests } = await setup(t, res=>res.end('ok'));
  const script = value => `await call(); await call('next',{messages:[{role:'tool',content:${JSON.stringify(value)}}]}); process.exitCode=1;`;
  await app(script('original-private'));
  await invoke(['run'],1);
  await app(script('current-private</pre><script>alert(1)</script>'));
  const basic = await invoke(['replay','last-failed'],2);
  assert.equal(basic.outcome,'diverged');
  assert.deepEqual(basic.order,[1]);
  assert.equal(basic.mismatch.kind,'tool-result');
  assert.match(basic.hint,/tool result/);
  assert.doesNotMatch(JSON.stringify(basic)+await readFile(basic.files.html,'utf8'),/original-private|current-private/);
  const diff = await invoke(['replay','last','--reveal'],2);
  assert.equal(diff.mismatch.values.recorded,'original-private');
  const report = await readFile(diff.files.html,'utf8');
  assert.match(report,/current-private&lt;\/pre&gt;/);
  assert.doesNotMatch(report,/<script>alert/);
  assert.match(report,/Replay diverged/);
  assert.equal(requests.length,2);
  await app(script('sk-ant-'+'x'.repeat(25)));
  const protectedResult = await invoke(['replay','last','--reveal'],2);
  assert.equal(protectedResult.mismatch.values,undefined);
  assert.doesNotMatch(await readFile(protectedResult.files.html,'utf8'),/sk-ant-/);
  assert.equal((await command(cwd,['inspect','last'])).run.verdict,'failed');
});

test('install self-contained project skills without overwriting existing instructions', async t => {
  const {cwd} = await setup(t);
  for (const target of ['codex','claude']) {
    const installed = await command(cwd,['skill',target]);
    assert.equal(installed.file,join(cwd,target==='codex'?'.agents':'.claude','skills/promptparity/SKILL.md'));
    const body = await readFile(installed.file,'utf8');
    assert.match(body,/promptparity replay/);
    assert.doesNotMatch(body,/\.\.\/AGENTS/);
    await command(cwd,['skill',target],2);
    assert.equal(await readFile(installed.file,'utf8'),body);
  }
  await command(cwd,['skill','other'],2);
  assert.equal((await command(cwd,['--version'])).version, JSON.parse(await readFile('package.json')).version);
  assert.match((await command(cwd,['inspect','--help'])).usage,/--reveal/);
});

test('the offline inspector prioritizes the first changed call and embeds its type and navigation assets', async t => {
  const { app, invoke, replay } = await setup(t, res=>res.end('ok'));
  await app("await call('one'); await call('two'); await call('three');");
  await invoke(['run']);
  await app("await call('one'); await call('changed');");
  const result = await replay(2);
  const html = await readFile(result.files.html, 'utf8');
  assert.match(html, /data-step="2" aria-pressed="true"/);
  assert.match(html, /aria-label="Find a call"/);
  assert.match(html, /aria-label="Call inspector"/);
  assert.match(html, /First difference/);
  assert.match(html, /messages\[0\].content/);
  assert.match(html, /font-family:InstrumentSans/);
  assert.match(html, /font-family:PlexMono/);
  assert.match(html, /font-family:Inter/);
  assert.doesNotMatch(html, /<script src|<link rel="stylesheet"|url\(https?:/);
});

const reply = content => JSON.stringify({ model: 'new', choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }] });

test('parallel runs keep separate recordings, honor one call budget and explain failures', async t => {
  let active = 0, peak = 0;
  const { app, invoke, requests, read, replay, env, cwd } = await setup(t, (res, body, n) => {
    peak = Math.max(peak, ++active);
    setTimeout(() => { active--; res.end(reply(n === 3 ? 'bad' : 'ok')); }, 150);
  });
  await app(`const text = (await (await call()).json()).choices[0].message.content;
    if (text === 'bad') { console.error('Refunded the wrong invoice'); process.exitCode = 1; }`);
  const batch = await invoke(['run', '--repeat', '6', '--parallel', '3'], 1);
  assert.deepEqual([batch.summary.passed, batch.summary.failed, requests.length], [5, 1, 6]);
  assert.ok(peak > 1 && peak <= 3);
  assert.deepEqual(batch.runs.map(r => r.id), [1, 2, 3, 4, 5, 6].map(n => 'run-' + n));
  const failed = batch.runs.find(r => r.verdict === 'failed').id;
  assert.match(await read(failed + '-output.log'), /wrong invoice/);
  assert.ok(!(await read(failed + '.json')).includes('Refunded the wrong'));
  await replay(1, failed);
  const text = await exec(process.execPath, [cli, 'run', '--repeat', '2', '--', process.execPath, '-e',
    "fetch(process.env.OPENAI_BASE_URL + '/chat/completions', { method: 'POST', body: JSON.stringify({ model: 'm', messages: [] }) }).then(() => { throw new Error('policy broken') })"],
  { cwd, env }).catch(e => e);
  assert.match(text.stdout, /Failed 2 of 2 runs\.\n {2}2× {2}Error: policy broken {2}\(run-7, run-8\)/);
  assert.doesNotMatch(text.stdout, /\x1b/);
  const capped = await invoke(['run', '--repeat', '10', '--parallel', '5', '--max-calls', '4'], 2);
  assert.equal(capped.summary.calls, 4);
  assert.equal(requests.length, 12);
});

test('a mismatch is compared with its own conversation when agents run in parallel', async t => {
  const { app, invoke, replay } = await setup(t, res => res.end(reply('ok')));
  const code = result => `for (const name of ['ana', 'ben']) {
    const messages = [{ role: 'user', content: name }];
    await call('', { messages });
  }
  for (const name of ['ana', 'ben']) await call('', { messages: [{ role: 'user', content: name },
    { role: 'tool', tool_call_id: 'x', content: name === 'ben' ? '${result}' : 'same' }].slice(0) });`;
  await app(code('refunded'));
  await invoke(['run']);
  await app(code('refused').replace("for (const name of ['ana', 'ben']) await call", "for (const name of ['ben', 'ana']) await call"));
  const { mismatch } = await replay(2);
  assert.equal(mismatch.field, 'messages[1].content');
  assert.equal(mismatch.kind, 'tool-result');
  assert.equal(mismatch.expected, 4);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { run } from '../src/run.js';
import { normalize } from '../src/completions.js';

const execute = promisify(execFile);
const cli = resolve('src/cli.js');
const request = { model: 'old', messages: [{ role: 'user', content: 'private request' }] };
const answer = (content, model = 'new') => ({ model, content });
const entry = (id, a, b) => ({ id, request, baseline: answer(a, 'old'), candidate: answer(b) });
const fn = (name, args) => ({ model: 'old', tool_calls: [{ function: { name, arguments: JSON.stringify(args) } }] });

async function setup(t) {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 'pp-flow-')));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const env = {};
  const read = file => readFile(join(cwd, file), 'utf8');
  const write = (name, data) => writeFile(join(cwd, name), data);
  const invoke = async (args, exit = 0) => {
    const { code = 0, stdout, stderr } = await execute(process.execPath, [cli, '--json', ...args],
      { cwd, env, timeout: 20000 }).catch(e => e);
    assert.equal(code, exit, stdout + stderr);
    const result = JSON.parse(stdout);
    assert.equal(result.exitCode, code);
    return result;
  };
  return { env, read, write, invoke, cwd };
}

async function server(t, respond) {
  const calls = [];
  const api = createServer(async (req, res) => {
    const parts = [];
    for await (const part of req) parts.push(part);
    const data = JSON.parse(Buffer.concat(parts));
    calls.push({ data, headers: req.headers, url: req.url });
    res.setHeader('content-type', 'application/json');
    respond(req, res, data);
  });
  api.listen(0, '127.0.0.1');
  await once(api, 'listening');
  t.after(() => api.close());
  return { calls, base: 'http://127.0.0.1:' + api.address().port };
}

test('record parallel SDK traffic, replay one route, and reproduce the exact failing reply with no upstream', async t => {
  const { env, invoke, read, write, cwd } = await setup(t);
  const { base, calls } = await server(t, (req, res, input) => {
    res.end(JSON.stringify(answer(input.model === 'candidate' ? '{"type":"unexpected"}' : '{"type":"ok"}', input.model)));
  });
  env.OPENAI_BASE_URL = base + '/v1';
  await write('app.mjs', `
    console.log('app stdout');
    const inputs = ['router', 'writer'];
    await Promise.all(inputs.map(async model => {
      const res = await fetch(process.env.OPENAI_BASE_URL + '/chat/completions', {
        method: 'POST', headers:{'authorization':'Bearer dummy-secret','content-type':'application/json'},
        body: JSON.stringify({model, temperature:0, messages:[{role:'user',content:'private request'}]})
      });
      const reply = await res.json();
      if (JSON.parse(reply.content).type !== 'ok') process.exitCode = 1;
    }));
  `);
  const cmd = ['--', process.execPath, 'app.mjs'];
  const captured = await invoke(['run', '--model', 'candidate', '--from', 'writer',
    '--set', 'temperature=null', '--set', 'max_tokens=2000', ...cmd], 1);
  assert.equal(captured.summary.calls, 2);
  assert.equal(calls[0].headers.authorization, 'Bearer dummy-secret');
  const file = '.promptparity/runs/run-1.json';
  const text = await read(file);
  assert.ok(!text.includes('dummy-secret'));
  if (process.platform !== 'win32') assert.equal((await stat(join(cwd, file))).mode & 0o777, 0o600);
  const { calls: saved } = JSON.parse(text);
  const writer = saved.find(c => c.original.request.model === 'writer');
  assert.equal(writer.original.request.temperature, 0);
  assert.equal(writer.forwarded.model, 'candidate');
  assert.equal(writer.forwarded.max_tokens, 2000);
  assert.equal(writer.forwarded.temperature, undefined);
  assert.deepEqual(saved.find(c => c !== writer).forwarded, { ...request, model:'router', temperature:0 });
  const proof = await invoke(['replay', 'run-1', ...cmd], 1);
  assert.equal(proof.summary.matched, 2);
  assert.equal(calls.length, 2);
  assert.equal((await invoke(['replay', 'run-1', '--', process.execPath, '-e', 'process.exit(0)'], 2)).summary.verdict, 'incomplete');
  assert.equal(captured.files.html, join(cwd, '.promptparity/runs/run-1-report.html'));
  await invoke(['record', ...cmd], 2);
  await invoke(['verify', 'pairs.json', ...cmd], 2);
  await invoke(['replay', '--candidate', 'other'], 2);
  assert.equal(calls.length, 2);
});

test('legacy independent requests can still be compared without running the app', async t => {
  const { env, write, read, invoke } = await setup(t);
  const { base, calls } = await server(t, (req, res, input) => {
    res.end(JSON.stringify(answer('{"type":"unexpected"}', input.model)));
  });
  env.OPENAI_BASE_URL = base + '/v1';
  await write('old.jsonl', ['router','writer'].map(model => JSON.stringify({
    id: model, request: { ...request, model, temperature: 0 }, origin: base,
    baseline: answer('{"type":"ok"}', model)
  })).join('\n'));
  const compare = ['compare','old.jsonl','--candidate','candidate','--from','writer',
    '--set','temperature=null','--set','max_tokens=2000'];
  assert.equal((await invoke([...compare,'--dry-run'])).maxRequests, 1);
  assert.equal(calls.length, 0);
  const diff = await invoke([...compare, '--save-replay', 'pairs.json'], 1);
  assert.equal(diff.patterns[0].kind, 'value');
  assert.equal(calls[0].data.temperature, undefined);
  assert.equal(calls[0].data.max_tokens, 2000);
  assert.equal(JSON.parse(await read('pairs.json')).length, 2);
  assert.ok(!(await read('migration-report/report.json')).includes('private request'));
});

test('decisions survive case reordering and apply to the CLI and CI without waiving broken output', async t => {
  const { cwd, write, read, invoke } = await setup(t);
  const cases = [entry('text','old wording','new wording'),entry('a','{"n":1}','{"n":2}'),entry('b','{"n":3}','{"n":4}')];
  await write('pairs.json', JSON.stringify(cases));
  const { patterns } = await invoke(['compare','pairs.json'], 1);
  assert.deepEqual(patterns.map(p => [p.kind,p.count]), [['value',2],['wording',1]]);
  const [value, words] = patterns;
  await invoke(['review','--fine',value.id]);
  await write('pairs.json', JSON.stringify(cases.reverse()));
  const passed = await invoke(['compare','pairs.json']);
  assert.equal(passed.patterns[0].decision,'fine');
  await execute(process.execPath, [resolve('src/action.js')], { cwd, env: {
    INPUT_SUITE:'pairs.json', INPUT_DECISIONS:'promptparity.decisions.json',
    GITHUB_OUTPUT:join(cwd,'outputs'), GITHUB_STEP_SUMMARY:join(cwd,'step')
  } });
  assert.match(await read('outputs'), /verdict=passed/);
  await invoke(['review','--problem',words.id]);
  assert.equal((await invoke(['compare','pairs.json'],1)).summary.blocked,1);
  await invoke(['review','--reset',words.id]);
  await write('pairs.json', JSON.stringify([entry('bad','{"n":1}','not JSON')]));
  const [broken] = (await invoke(['pairs.json'],1)).patterns;
  assert.equal(broken.kind,'broken');
  await invoke(['review','--fine',broken.id]);
  await invoke(['pairs.json'],1);
  const saved = await read('promptparity.decisions.json');
  assert.ok(!saved.includes('wording'));
  await invoke(['review','--problem','unknown'],2);
  assert.equal(await read('promptparity.decisions.json'),saved);
});

test('groups semantic changes by severity and field, ignores unchanged data and preserves optional checks', async () => {
  const source = JSON.stringify([
    entry('equal','{"a":1,"b":2}','{"b":2,"a":1}'),
    entry('words','hello','hi'),
    entry('field','{"user":{"id":7}}','{"user":{"id":9}}'),
    { id:'tool', request, baseline:fn('find',{id:1}),candidate:fn('find',{id:2}) },
    { id:'count',request,baseline:answer('hi'),candidate:fn('save',{}) },
    { id:'name',request,baseline:fn('find',{}),candidate:fn('save',{}) },
    { ...entry('short','full','half'),candidate:{...answer('half'),finish_reason:'length'} },
    { ...entry('rule','yes','no'),checks:[{type:'exact',value:'yes'}] }
  ]);
  const {report} = await run(source,{includeOutputs:true});
  assert.deepEqual(report.patterns.map(p => p.kind), ['broken','broken','action','action','action','value','wording']);
  assert.match(report.patterns.find(p => p.kind === 'value').label,/user\/id/);
  assert.deepEqual(report.results[0].patternIds,[]);
  assert.equal(report.results.at(-1).status,'regression');
  assert.equal(report.summary.blocked,6);
});

test('rejected parameters surface without leaking provider bodies or confusing a refusal with a rewrite', async () => {
  const c = entry('example','ok','no');
  c.request = {...request,temperature:0};
  const { report } = await run(JSON.stringify([c]), { candidate:{model:'new'},
    fetchImpl:async () => Response.json({error:{message:'temperature is unsupported. private request'}},{status:400}) });
  assert.equal(report.summary.verdict,'incomplete');
  assert.equal(report.patterns[0].label,'Candidate rejected temperature (HTTP 400)');
  assert.ok(!JSON.stringify(report).includes('private request'));
  c.candidate = { model:'new', refusal:'I cannot' };
  assert.equal((await run(JSON.stringify([c]))).report.patterns[0].kind,'broken');
});

test('reassembles streamed tool arguments and detects cutoffs on the native APIs', () => {
  const events = data => ({ events: data.map(event=>'data: '+JSON.stringify(event)+'\r\n\r\n').join('') });
  const chunk = (fn,finish_reason) => ({model:'old',choices:[{delta:{tool_calls:[{index:0,function:fn}]},finish_reason}]});
  const chat = events([chunk({name:'diff',arguments:'{"pr":'}),chunk({arguments:'2}'},'tool_calls')]);
  assert.deepEqual(normalize(chat,'chat',true).tools,[{name:'diff',arguments:{pr:2}}]);
  const messages = events([{type:'message_start',message:{model:'model'}},
    {type:'content_block_start',index:0,content_block:{type:'text',text:''}},
    {type:'content_block_delta',index:0,delta:{type:'text_delta',text:'partial'}},
    {type:'message_delta',delta:{stop_reason:'max_tokens'}},{type:'message_stop'}]);
  assert.equal(normalize(messages,'messages',true).finish,'length');
  assert.equal(normalize({model:'a',output:[],status:'incomplete',incomplete_details:{reason:'max_output_tokens'}},'responses').finish,'length');
});

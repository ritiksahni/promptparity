import test from 'node:test';
import assert from 'node:assert/strict';
import { normalize, endpoint } from '../src/completions.js';
import { compare, validateCheck } from '../src/checks.js';
import { run } from '../src/run.js';

const message = (content, extra = {}) => normalize({ model: 'test', content, ...extra });
const tool = (args, id = 'call') => ({
  tool_calls: [{ id, type: 'function', function: { name: 'get_diff', arguments: args } }]
});
const json = (path, equals) => ({ type: 'json', path, equals });
const request = { messages: [{ role: 'user', content: 'Test' }] };
const recording = { model: 'recorded', content: 'OK' };
const item = { id: 'one', request, baseline: recording, candidate: recording };

test('JSON Pointer handles escapes, arrays, null, falsy values and missing properties', () => {
  const output = message('{"a/b":[0,{"~":[null,false]}]}');
  for (const [path, value] of [['/a~1b/0', 0], ['/a~1b/1/~0/0', null], ['/a~1b/1/~0/1', false]]) {
    assert.equal(compare([json(path, value)], output, output).status, 'passed');
  }
  for (const [path, value] of [['/missing', null], ['/a~1b/length', 2], ['/a~1b/0', '0']]) {
    assert.equal(compare([json(path, value)], output, output).status, 'existing');
  }
  assert.equal(compare([json('', { a: 1 })], message('{"a":1}'), message('{"a":')).status, 'regression');
});

test('default equality ignores key order, token usage and generated tool IDs', async () => {
  const before = { model: 'old', content: '{"a":1,"b":2}', ...tool('{"id":1}', 'a') };
  const after = { model: 'new', content: '{ "b": 2, "a": 1 }', usage: { total_tokens: 42 }, ...tool('{"id": 1}', 'b') };
  const { report } = await run(JSON.stringify([{ ...item, baseline: before, candidate: after }]));
  const [result] = report.results;
  assert.equal(result.changed, false);
  assert.equal(result.baseline.outputSha256, result.candidate.outputSha256);
  assert.equal(result.candidate.tokens, 42);
  assert.equal(result.status, 'passed');
  assert.equal(compare([{ type: 'same' }], message('one'), message('two')).status, 'regression');
});

test('tools must have valid JSON arguments and match exactly, including call count', () => {
  const check = { type: 'tool', name: 'get_diff', arguments: { pr: 184 } };
  const before = message(null, tool('{"pr":184}'));
  assert.equal(compare([check], before, before).status, 'passed');
  for (const value of ['{"pr":185}', '{"pr":184,"extra":true}', 'null', '{']) {
    const after = message(null, tool(value));
    assert.equal(compare([check], before, after).status, 'regression');
  }
  const twice = message(null, { tool_calls: Array(2).fill(tool('{}').tool_calls[0]) });
  assert.equal(compare([{ type: 'tool', name: 'get_diff' }], before, twice).status, 'regression');
  assert.equal(compare([{ type: 'no-tools' }], message('OK'), before).status, 'regression');
});

test('separates new, existing, and fixed failures even in the same result', () => {
  const checks = [
    { type: 'contains', value: '30 days' }, { type: 'exact', value: 'absent' },
    { type: 'not-contains', value: '30' }, { type: 'model', oneOf: ['test'] }
  ];
  const result = compare(checks, message('30 days'), message('14 days'));
  assert.deepEqual(result.checks.map(c => c.status), ['passed', 'regression', 'existing', 'fixed', 'passed']);
  assert.equal(result.status, 'regression');
  assert.equal(compare([{ type: 'refusal' }], message('ok'), message(null, { refusal: 'no' })).status, 'fixed');
});

test('truncation, empty content and broken tool JSON block even permissive checks', () => {
  for (const after of [message('ok', { finish_reason: 'length' }), message(' '), message(null, tool('{'))]) {
    assert.equal(compare([{ type: 'model', oneOf: ['test'] }], message('ok'), after).status, 'regression');
  }
  assert.throws(() => normalize({ model: 'test', choices: [] }));
});

test('rejects invalid or ambiguous test definitions before the first live request', async () => {
  for (const check of [{ type: 'same', value: 'ignored' }, { type: 'contains', value: '' },
    { type: 'json', path: '/foo' }, json('/~2', 1), { type: 'tool', name: 'x', arguments: [] },
    { type: 'model', oneOf: [] }, { type: ['same'] }, { type: 'unknown' }]) {
    assert.equal(validateCheck(check), false);
  }
  let calls = 0;
  const live = { ...item, checks: [{ type: 'same' }] };
  const opts = { candidate: { model: 'x' }, fetchImpl() { calls++; } };
  for (const bad of [live, { checks: [] }, { checks: [{ type: 'typo' }] }, { baseline: null },
    { request: { ...request, stream: 1 } }, { request: { ...request, n: 2 } }, { check: [] }]) {
    await assert.rejects(run(JSON.stringify([live, { ...live, id: 'two', ...bad }]), opts));
  }
  for (const bad of ['', '[]', 'not JSON']) await assert.rejects(run(bad, opts));
  await assert.rejects(run(JSON.stringify(live), { ...opts, candidate: { model: '@request' } }));
  await assert.rejects(run(JSON.stringify(item), { repeat: 2 }));
  assert.equal(calls, 0);
});

test('endpoints isolate credentials and require secure transport off loopback', () => {
  const env = { OPENAI_API_KEY: 'only-openai', CANDIDATE_BASE_URL: 'https://router.example/v1/' };
  assert.equal(endpoint('baseline', 'old', env).key, 'only-openai');
  assert.equal(endpoint('candidate', 'new', env).key, undefined);
  assert.equal(endpoint('candidate', 'new', { ...env, CANDIDATE_API_KEY: 'router' }).key, 'router');
  assert.throws(() => endpoint('baseline', 'old', {}));
  for (const url of ['http://router.example', 'https://user@router.example', 'https://router.example?key=abc']) {
    assert.throws(() => endpoint('candidate', 'new', { CANDIDATE_BASE_URL: url }));
  }
});

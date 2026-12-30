import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { audit } from '../src/audit.js';
import { processQueue } from '../examples/tickets/worker.js';

const intent = { action: 'ticket', key: 'esc-1' };
const receipt = { ...intent, id: 't-1' };
const compare = { compare: { queue: 'team' } };
const demo = resolve('examples/tickets');
const read = file => readFile(file, 'utf8');

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), 'audit-'));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const invoke = (...args) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [resolve('src/cli.js'), 'audit', ...args, '--json'],
      { cwd: dir, encoding: 'utf8' });
    assert.equal(stderr, '');
    const data = JSON.parse(stdout);
    assert.equal(status, data.exitCode);
    return data;
  };
  const put = (name, text) => writeFile(join(dir, name), text);
  return { dir, invoke, put };
}

test('one outcome per logical action even with repeated observations and retries', () => {
  const result = audit([intent, intent], [receipt, receipt, { ...receipt, id: 't-2' }]);
  assert.equal(result.summary.actions, 1);
  assert.equal(result.summary.duplicate, 1);
  assert.deepEqual(result.results[0].intentRows, [1, 2]);
  assert.deepEqual(result.results[0].receipts.map(r => r.rows), [[1, 2], [3]]);
  assert.equal(result.sources.receipts.distinct, 2);
  assert.equal(audit([intent, intent], [receipt, receipt]).summary.verdict, 'passed');
});

test('keys and receipt IDs are scoped by action, with no delimiter collisions', () => {
  const intents = [{ action: 'a:b', key: 'c' }, { action: 'a', key: 'b:c' }, { action: 'send', key: 0 }];
  const receipts = intents.map(x => ({ ...x, key: String(x.key), id: 1 })).reverse();
  assert.equal(audit(intents, receipts).summary.matched, 3);
  assert.equal(audit([], [receipt]).summary.unexpected, 1);
  assert.equal(audit([intent], []).summary.missing, 1);
  assert.equal(audit([intent], [{ ...receipt, key: 'esc-2' }]).summary.issues, 2);
});

test('conflicting observations and reused receipt IDs cannot pass', () => {
  const second = { ...intent, key: 'esc-2' };
  assert.equal(audit([intent, second], [receipt, { ...second, id: receipt.id }]).summary.ambiguous, 2);
  const a = { ...intent, queue: 'a' }, b = { ...receipt, team: 'a' };
  assert.equal(audit([a, { ...a, queue: 'b' }], [b], compare).summary.ambiguous, 1);
  assert.equal(audit([a], [b, { ...b, team: 'b' }], compare).summary.ambiguous, 1);
});

test('nested mappings select final writes, compare strictly, and suppress raw data', () => {
  const config = {
    action: 'dispatch',
    intents: { key: 'meta.job', where: { 'task.name': 'page' } },
    receipts: { key: 'job', id: 'meta.ticket', where: { committed: true } },
    compare: { critical: 'urgent', 'task.group': 'assigned' }
  };
  const result = audit([{ task: { name: 'skip' } }, {
    task: { name: 'page', group: 'private' }, meta: { job: 'job-1' }, critical: false
  }], [{ committed: false }, {
    committed: true, job: 'job-1', meta: { ticket: 22 }, urgent: 0, assigned: 'private'
  }], config);
  assert.equal(result.summary.mismatch, 1);
  assert.deepEqual(result.compare, config.compare);
  assert.deepEqual(result.results[0].receipts, [{ id: '22', rows: [2], differences: ['critical'] }]);
  assert.doesNotMatch(JSON.stringify(result), /private/);
  assert.deepEqual(result.sources.intents, { rows: 2, selected: 1 });
});

test('invalid or empty evidence fails closed', () => {
  for (const invalid of [null, { typo: 'x' }, { receipts: { key: '' } }, { compare: [] },
    { action: 'constant', intents: { action: 'oops' } }, { receipts: { where: { state: 'wrong' } } },
    { intents: { key: 'constructor.name' } }, compare]) {
    assert.throws(() => audit([intent], [receipt], invalid));
  }
  for (const id of [null, {}, '', '  ', false, 'x\x1b[0m', Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => audit([intent], [{ ...receipt, id }]));
  }
  assert.throws(() => audit([], []));
  assert.throws(() => audit([null], []));
  assert.throws(() => audit([intent], [intent]));
});

test('demo records reflect actual worker behavior before and after the fix', async t => {
  const { dir, invoke } = await setup(t);
  const file = name => join(demo, name);
  const intents = (await read(file('requests.jsonl'))).trim().split('\n').map(x => JSON.parse(x));
  const recorded = JSON.parse(await read(file('tickets.json')));
  assert.deepEqual(processQueue(intents, false), recorded);
  const args = [file('requests.jsonl'), file('tickets.json'), '--map', file('map.json'), '--out', 'report'];
  const result = invoke(...args);
  assert.equal(result.exitCode, 1);
  assert.equal(result.summary.matched, 5);
  assert.deepEqual(result.results.slice(0, 3).map(x => x.status), ['duplicate', 'missing', 'mismatch']);
  const html = await read(result.files.html);
  assert.match(html, /3 actions need review/);
  assert.match(html, /T-403/);
  assert.match(html, /queue → team/);
  assert.equal(JSON.parse(await read(result.files.json)).summary.issues, 3);
  assert.equal(invoke(...args).exitCode, 1);
  const quickstart = spawnSync(process.execPath, [file('demo.js')], { cwd: dir, encoding: 'utf8' });
  assert.equal(quickstart.status, 0);
  assert.match(quickstart.stdout, /Fixed worker · 8 of 8 matched/);
});

test('CLI escapes untrusted identifiers, runs offline, and protects unrelated files', async t => {
  const { dir, invoke, put } = await setup(t);
  const key = '</script><script>alert(1)</script>';
  await put('a', JSON.stringify({ ...intent, key, prompt: 'SECRET' }));
  await put('b', JSON.stringify([{ ...receipt, key }]));
  const result = invoke('a', 'b', '--out', 'ok');
  assert.equal(result.exitCode, 0);
  assert.equal(result.command, 'audit');
  const html = await read(result.files.html);
  assert.doesNotMatch(html, /<script>alert|SECRET/);
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(JSON.stringify(result), /SECRET/);
  await mkdir(join(dir, 'site'));
  await put('site/index.html', 'existing');
  assert.equal(invoke('a', 'b', '--out', 'site').exitCode, 2);
  assert.equal(await read(join(dir, 'site/index.html')), 'existing');
  await put('b', '[]');
  assert.equal(invoke('a', 'b').summary.missing, 1);
  for (const bad of ['', '{"secret":"SECRET"', '[{}]']) {
    await put('b', bad);
    const error = invoke('a', 'b');
    assert.equal(error.exitCode, 2);
    assert.doesNotMatch(error.error, /SECRET/);
  }
  assert.equal(invoke('a', 'b', '--candidate', 'model').exitCode, 2);
  assert.equal(invoke('a').exitCode, 2);
});

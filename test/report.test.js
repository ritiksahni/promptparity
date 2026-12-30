import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../src/run.js';
import { writeReport } from '../src/report.js';

async function render(t, suite, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'promptparity-report-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { report } = await run(JSON.stringify(suite), options);
  await writeReport(dir, report);
  const read = file => readFile(join(dir, file), 'utf8');
  const html = await read('index.html');
  const downloads = [...html.matchAll(/<a download="([^"]+)" href="data:[^,]+;base64,([^"]+)"/g)];
  assert.deepEqual(downloads.map(m => m[1]), ['report.json', 'junit.xml']);
  for (const [, file, data] of downloads) {
    assert.equal(Buffer.from(data, 'base64').toString(), await read(file));
  }
  return html;
}

const suite = JSON.parse(await readFile('test/fixtures/code-review.json', 'utf8'));

test('the offline report opens on a regression and distinguishes a changed answer from a failed check', async t => {
  const html = await render(t, [...suite].reverse(), { includeOutputs: true });
  assert.match(html, /Migration blocked/);
  assert.ok(html.indexOf('draft-only') < html.indexOf('cite-file'));
  assert.match(html, /data-issue="true" data-changed="true" data-passed="false" open/);
  assert.match(html, /data-issue="false" data-changed="true" data-passed="true"/);
  assert.match(html, /<mark>request_changes<\/mark>/);
  assert.match(html, /<mark>approve<\/mark>/);
  assert.match(html, /Recorded · Tool call/);
  assert.doesNotMatch(html, /(?:src|href)="https?:/);
});

test('redacted reports show the checks without revealing prompts or answers', async t => {
  const html = await render(t, [suite[2]]);
  assert.match(html, /Migration passed/);
  assert.match(html, /class="checks" open/);
  assert.match(html, /Cite the changed file/);
  assert.doesNotMatch(html, /src\/users\.ts|Copy candidate output|<pre>/);
});

test('an incomplete baseline shows the error and skipped trial without inventing a comparison', async t => {
  const target = { model: '@request', url: 'https://unused.invalid' };
  const html = await render(t, [suite[0]], {
    baseline: target, candidate: target, repeat: 2, fetchImpl: async () => new Response(null, { status: 503, headers: { 'Retry-After': '0' } })
  });
  assert.match(html, /Migration incomplete/);
  assert.match(html, /trial 2/);
  assert.match(html, /HTTP 503/);
  assert.match(html, /Skipped because the baseline failed/);
  assert.doesNotMatch(html, /class="checks"|class="outcome"|Output matched/);
});

test('diff highlights preserve unicode and escape markup in labels, model names and content', async t => {
  const malicious = '<img src=x onerror=attack()>';
  const html = await render(t, [{
    ...suite[0], checks: [{ type: 'same', label: malicious }],
    baseline: { model: 'old', content: '😀 <i>hello</i>' },
    candidate: { model: malicious, content: '😃 <i>hello</i>' }
  }], { includeOutputs: true });
  assert.ok(!html.includes(malicious));
  assert.match(html, /&lt;img src=x onerror=attack\(\)&gt;/);
  assert.match(html, /<mark>😃<\/mark> &lt;i&gt;hello&lt;\/i&gt;/);
});

test('a truncated answer is shown as text and named as cut off, even without outputs', async t => {
  const cut = [{ ...suite[0], candidate: { model: 'new', content: '{"decision": "app', finish_reason: 'length' } }];
  const html = await render(t, cut, { includeOutputs: true });
  assert.match(html, /Cut off at the token limit/);
  assert.doesNotMatch(html, /&quot;finish&quot;/);
  assert.match(await render(t, cut), /Candidate answer was cut off at the token limit/);
});

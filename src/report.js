import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sha256 } from './run.js';
import { html, escape } from './report-html.js';

const bad = r => ['error', 'existing', 'regression', 'review'].includes(r.status);
const caseName = (r, report) => r.id + (report.repeat > 1 ? ` · trial ${r.trial}` : '');

function reason(result) {
  if (result.baseline.error) return `Baseline: ${result.baseline.error}`;
  if (result.candidate.error) return `Candidate: ${result.candidate.error}`;
  return result.checks.filter(c => !c.candidate).map(c => `${c.status}: ${c.label}`).join(', ');
}

export function summary(report) {
  const s = report.summary;
  if (report.patterns) {
    return [
      `Model migration ${s.verdict.toUpperCase()} · ${s.comparisons} comparisons · ${report.patterns.length} patterns`,
      ...report.patterns.map(p => `${p.category}  ${p.label.replace(/[\x00-\x1f\x7f-\x9f]/g, ' ')}  ×${p.count}  ${p.id}  ${p.decision ?? 'unreviewed'}`),
      !report.patterns.length && 'No behavioral changes detected.',
      report.patterns.length && 'Run npx promptparity review to classify patterns.'
    ].filter(Boolean).join('\n');
  }
  return [
    `Model migration ${s.verdict.toUpperCase()} · ${s.passed}/${s.comparisons} passed · ${s.blocked} blocked · ${s.errors} errors`,
    `Checks: ${s.regressions} new regressions, ${s.existing} existing failures, ${s.fixes} fixes`,
    ...report.results.filter(bad).slice(0, 20).map(r => `  ${caseName(r, report)} — ${reason(r)}`)
  ].join('\n');
}

export function markdown(report, digest) {
  return `## Model migration · ${report.summary.verdict}\n\nBaseline ${report.modes.baseline} → candidate ${report.modes.candidate}\n\n<pre>${escape(summary(report))}</pre>\n\nReport SHA-256 \`${digest}\`\n\n`;
}

function junit(report) {
  const s = report.summary;
  const cases = report.results.map(r => {
    const tag = r.status === 'error' ? 'error' : 'failure';
    const detail = bad(r) ? `<${tag} message="${escape(reason(r))}" />` : '';
    return `  <testcase classname="migration" name="${escape(caseName(r, report))}">${detail}</testcase>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>
<testsuite name="Model migration" tests="${s.comparisons}" failures="${s.blocked}" errors="${s.errors}">
${cases.join('\n')}
</testsuite>
`;
}

// Refuse to replace files that PromptParity did not write, such as a site's
// own index.html. Runs before any billable call.
export async function checkOutput(dir) {
  const existing = [];
  for (const name of ['index.html', 'report.json', 'junit.xml', 'SHA256SUMS']) {
    await access(join(dir, name)).then(() => existing.push(name), () => {});
  }
  if (!existing.length) return;
  const previous = await readFile(join(dir, 'report.json'), 'utf8').then(JSON.parse).catch(() => null);
  if (!previous?.toolVersion || !previous.suiteSha256) {
    throw new Error(`Output directory already has ${existing.join(', ')} from something else. Choose another --out directory.`);
  }
}

export async function writeReport(dir, report) {
  await mkdir(dir, { recursive: true });
  const json = JSON.stringify(report, null, 2) + '\n';
  const digest = sha256(json);
  const files = { 'report.json': json, 'junit.xml': junit(report) };
  files['index.html'] = html(report, digest, files);
  const manifest = Object.entries(files).map(([name, data]) => `${sha256(data)}  ${name}\n`).join('');
  for (const [name, data] of Object.entries({ ...files, SHA256SUMS: manifest })) {
    await writeFile(join(dir, name), data);
  }
  return digest;
}

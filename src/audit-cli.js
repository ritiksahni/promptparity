import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { audit, guidance } from './audit.js';
import { auditHtml } from './audit-html.js';

function parse(text, label) {
  try { return JSON.parse(text); }
  catch { throw new Error(`Invalid JSON in ${label}`); }
}

async function load(file, side) {
  const text = (await readFile(file, 'utf8')).trim();
  if (text.startsWith('[')) return parse(text, side);
  if (!text) throw new Error(`Empty ${side} file. Use [] for an intentionally empty export.`);
  return text.split(/\r?\n/).filter(line => line.trim()).map((line, i) => parse(line, `${side} row ${i + 1}`));
}

function isAudit(text) {
  try {
    const data = JSON.parse(text);
    return data?.command === 'audit' && data.schemaVersion === 1 && Array.isArray(data.results);
  } catch { return false; }
}

async function save(dir, report, inputs) {
  const files = { json: resolve(dir, 'audit.json'), html: resolve(dir, 'index.html') };
  if (Object.values(files).some(f => inputs.includes(f))) throw new Error('Choose an output directory separate from the inputs');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const outputs = [
    [files.json, JSON.stringify(report, null, 2) + '\n'],
    [files.html, auditHtml(report)]
  ];
  for (const [file] of outputs) {
    const existing = await lstat(file).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (!existing) continue;
    const old = existing.isFile() && await readFile(file, 'utf8');
    const ours = old && (file === files.html ? old.includes('<!-- PromptParity action audit -->') : isAudit(old));
    if (!ours) {
      throw new Error('Choose a new --out directory. Existing files are not an audit.');
    }
  }
  for (const [file, content] of outputs) {
    const temp = file + '.' + randomUUID();
    try {
      await writeFile(temp, content, { flag: 'wx', mode: 0o600 });
      await rename(temp, file);
    } finally { await rm(temp, { force: true }); }
  }
  return files;
}

export async function runAudit(opts) {
  const config = opts.map ? parse(await readFile(opts.map, 'utf8'), 'mapping') : {};
  const intents = await load(opts.intents, 'intents');
  const receipts = await load(opts.receipts, 'receipts');
  const result = audit(intents, receipts, config);
  const s = result.summary;
  const exitCode = s.issues ? 1 : 0;
  const data = { command: 'audit', ...result };
  if (opts.out) {
    const inputs = [opts.intents, opts.receipts, opts.map].filter(Boolean).map(f => resolve(f));
    data.files = await save(opts.out, { schemaVersion: 1, exitCode, ...data }, inputs);
  }
  const lines = [`${s.actions} actions · ${s.matched} matched · ${s.issues} for review`];
  for (const issue of result.results.slice(0, Math.min(s.issues, 20))) {
    const evidence = issue.receipts.map(r => r.id + (r.differences.length ? ' (' + r.differences.join(', ') + ')' : ''));
    lines.push(`  ${issue.status.padEnd(11)} ${issue.action} / ${issue.key}  →  ${evidence.join(', ') || 'no receipt'}`,
      '              ' + (issue.conflicts.join('. ') || guidance[issue.status]));
  }
  if (s.issues > 20) lines.push('Showing 20 issues. Use --json for all results.');
  if (data.files) lines.push('Report  ' + data.files.html);
  return { exitCode, data, message: lines.join('\n') };
}

import { readFile, writeFile, rename, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline/promises';

export const defaultDecisions = 'promptparity.decisions.json';
const isId = key => typeof key === 'string' && /^[a-f0-9]{16}$/.test(key);
const clean = text => String(text).replace(/[\x00-\x1f\x7f-\x9f]/g, ' ').slice(0, 160);

export async function decisions(file, optional = false) {
  let raw;
  try { raw = await readFile(file, 'utf8'); }
  catch (error) {
    if (optional && error.code === 'ENOENT') return {};
    throw error;
  }
  const data = JSON.parse(raw);
  if (data?.version !== 1 || !data.decisions || typeof data.decisions !== 'object' || Array.isArray(data.decisions)
    || Object.entries(data.decisions).some(([key, v]) => !isId(key) || !['fine', 'problem'].includes(v))) {
    throw new Error('Invalid PromptParity decision file');
  }
  return data.decisions;
}

export async function review(opts) {
  const report = JSON.parse(await readFile(opts.suite, 'utf8'));
  if (!Array.isArray(report.patterns) || !report.patterns.every(p => isId(p.id))) {
    throw new Error('Expected a behavior diff. Run npx promptparity compare first.');
  }
  const file = resolve(opts.decisions ?? defaultDecisions);
  const saved = await decisions(file, true);
  const byId = new Map(report.patterns.map(p => [p.id, p]));
  const edits = new Map();
  if (opts.import) {
    for (const [id, value] of Object.entries(await decisions(opts.import))) edits.set(id, value);
  }
  for (const key of ['fine', 'problem', 'reset']) {
    for (const id of opts[key] ?? []) {
      if (edits.has(id)) throw new Error('Provide one decision per pattern');
      edits.set(id, key);
    }
  }
  if (!edits.size && !opts.json && process.stdin.isTTY) {
    const ui = createInterface({ input: process.stdin, output: process.stderr });
    try {
      for (const p of byId.values()) {
        if (saved[p.id]) continue;
        const examples = report.results.filter(r => r.patternIds.includes(p.id)).slice(0, 3).map(r => clean(r.id));
        const choice = await ui.question(`${clean(p.category)} · ${clean(p.label)} (${p.count})\n${examples.join(', ')}\n[f]ine / [p]roblem / [s]kip / [q]uit  `);
        if (choice === 'q') break;
        if (choice === 'f' || choice === 'p') edits.set(p.id, choice === 'f' ? 'fine' : 'problem');
      }
    } finally { ui.close(); }
  }
  for (const [id, value] of edits) {
    if (!byId.has(id)) throw new Error('Pattern ID is absent from this report');
    if (value === 'reset') delete saved[id];
    else saved[id] = value;
  }
  if (edits.size) {
    const tmp = file + '.' + randomUUID();
    try {
      await writeFile(tmp, JSON.stringify({ version: 1, decisions: saved }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
      await rename(tmp, file);
    } finally { await rm(tmp, { force: true }); }
  }
  const patterns = report.patterns.map(p => ({ ...p, decision: saved[p.id] ?? null }));
  return {
    message: [...patterns.map(p => `${p.id}  ${p.decision ?? 'unreviewed'}  ${clean(p.label)}  ×${p.count}`),
      edits.size ? `Saved to ${file}. Applies on the next run. Failed checks and API errors still block.` : 'No decisions changed.'].join('\n'),
    data: { command: 'review', patterns, decisions: file, updated: edits.size }
  };
}

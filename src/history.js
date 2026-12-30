import { mkdir, open, readdir, readFile, writeFile, lstat, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fingerprint } from './run.js';
import { sessionHtml } from './session-html.js';

const folder = '.promptparity/runs';
const path = name => resolve(folder, name);
const idPattern = /^run-[1-9]\d*$/;
const fileFor = id => path(id + '.json');

async function files() {
  for (const dir of ['.promptparity', folder]) {
    const info = await lstat(dir).catch(e => { if (e.code !== 'ENOENT') throw e; });
    if (!info) return [];
    if (!info.isDirectory()) throw new Error('Expected a local directory at ' + dir);
  }
  return readdir(folder);
}

export async function prepare() {
  await files();
  await mkdir(folder, { recursive: true, mode: 0o700 });
  for (const dir of ['.promptparity', folder]) {
    await writeFile(resolve(dir, '.gitignore'), '*\n', { flag: 'wx', mode: 0o600 })
      .catch(e => { if (e.code !== 'EEXIST') throw e; });
  }
  let last = 0;
  for (const file of await files()) {
    const match = /^run-(\d+)\.(?:json|removed)$/.exec(file);
    if (match) last = Math.max(last, Number(match[1]));
  }
  return async function reserve() {
    while (last < Number.MAX_SAFE_INTEGER) {
      const id = 'run-' + (++last);
      try { return { id, handle: await open(fileFor(id), 'wx', 0o600) }; }
      catch (e) { if (e.code !== 'EEXIST') throw e; }
    }
    throw new Error('No available run IDs');
  };
}

async function read(id) {
  if (!idPattern.test(id)) throw new Error('Use an ID such as run-3');
  const info = await lstat(fileFor(id)).catch(e => {
    if (e.code === 'ENOENT') throw new Error('No recording for ' + id + '. Try npx promptparity list.');
    throw e;
  });
  if (!info.isFile()) throw new Error('Expected a local recording file.');
  const bytes = await readFile(fileFor(id), 'utf8');
  try {
    const { digest, ...data } = JSON.parse(bytes);
    const { run, calls } = data;
    if (data.format !== 'promptparity-run-v1' || digest !== fingerprint(data) ||
        run.id !== id || run.calls !== calls.length || run.steps.length !== calls.length ||
        !['failed','passed','incomplete'].includes(run.verdict)) throw new Error();
    run.startedAt ??= info.mtime.toISOString();
    return data;
  } catch { throw new Error('Incomplete or damaged recording. Capture a new live run.'); }
}

async function* runs(names) {
  const ids = names.filter(n => /^run-[1-9]\d*\.json$/.test(n)).map(n => n.slice(0,-5));
  for (const id of ids.sort((a,b) => Number(b.slice(4)) - Number(a.slice(4)))) {
    try { yield (await read(id)).run; }
    catch (e) { yield { id, verdict: 'incomplete', problem: e.message }; }
  }
}

export async function load(selector) {
  const names = await files();
  if (selector === 'last' || selector === 'last-failed') {
    for await (const run of runs(names)) {
      if (selector === 'last' || run.verdict === 'failed') return read(run.id);
    }
    throw new Error(selector === 'last' ? 'No recordings here.' : 'No failed recordings here.');
  }
  return read(selector);
}

// A separate report per inspection/replay keeps the original evidence immutable.
export async function report(run, calls, replay) {
  const html = path(run.id + (replay ? '-replay-' : '-inspect-') + randomUUID() + '.html');
  const stats = { ...run, failed: Number(run.verdict === 'failed') };
  await writeFile(html, sessionHtml([run], stats, { replay, calls, simulation: run.simulation }), { flag: 'wx', mode: 0o600 });
  return { html };
}

export async function history(opts) {
  if (opts.history === 'list') {
    const limit = opts.limit ?? '20';
    if (!/^[1-9]\d*$/.test(limit) || !Number.isSafeInteger(Number(limit))) throw new Error('Use a positive --limit');
    if (opts.status !== undefined && !['failed','passed','incomplete'].includes(opts.status)) throw new Error('Use --status passed, failed or incomplete');
    const rows = [];
    for await (const { steps, ...run } of runs(await files())) {
      if (opts.status && run.verdict !== opts.status) continue;
      rows.push({ ...run, models: [...new Set(steps?.map(s => s.model))] });
      if (rows.length === Number(limit)) break;
    }
    const lines = rows.map(r => [r.id, r.verdict, r.startedAt, r.calls == null ? r.problem : r.calls + ' calls', r.models.join(', ')].join('  '));
    return { message: lines.join('\n') || 'No matching recordings in this directory.', data: { command: 'list', runs: rows } };
  }
  if (opts.history === 'delete') {
    const id = opts.id;
    if (!idPattern.test(id) || !opts.yes) throw new Error('Delete one recording with delete run-N --yes. Aliases are disabled.');
    const names = await files();
    if (!names.includes(id + '.json')) throw new Error('No recording for ' + id);
    if (!(await lstat(fileFor(id))).size) throw new Error('Empty recording. A capture may still be running.');
    // Keep an empty marker so a deleted ID can never point at a later run.
    await writeFile(path(id + '.removed'), '', { mode: 0o600, flag: 'wx' }).catch(e => { if (e.code !== 'EEXIST') throw e; });
    const related = names.filter(n => n === id + '-report.html' || n === id + '-output.log' ||
      (n.startsWith(id + '-') && /^run-\d+-(inspect|replay)-[0-9a-f-]+\.html$/.test(n)));
    for (const name of related) await unlink(path(name));
    await unlink(fileFor(id));
    return { message: 'Deleted ' + id + ' and ' + related.length + ' reports. Other batch summaries may retain metadata.',
      data: { command: 'delete', id, reports: related.length } };
  }
  const { run, calls } = await load(opts.id);
  const details = opts.reveal ? calls : undefined;
  const filesOut = await report(run, details);
  let openWarning;
  if (opts.open) {
    const opener = process.platform === 'darwin' ? 'open' : 'xdg-open';
    await promisify(execFile)(opener, [filesOut.html]).catch(() => {
      openWarning = 'No desktop opener available. Open the report path below manually.';
    });
  }
  const lines = [run.id + ' · ' + run.verdict + ' · ' + run.calls + ' calls', run.problem,
    ...run.steps.map(s => [s.number, s.model, s.interrupted ? 'Interrupted' : 'HTTP ' + (s.status ?? '—'),
      s.tools?.join(', ') || s.finish, (s.tokens ?? '?') + ' tokens'].join('  ')),
    opts.reveal && 'Private contents included. Do not share this report.', openWarning, 'Private report  ' + filesOut.html];
  return { message: lines.filter(Boolean).join('\n'), data: { command: 'inspect', run, details, openWarning, files: filesOut } };
}

import { readFile } from 'node:fs/promises';
import { withApp } from './proxy.js';
import { fingerprint, parseSuite, sha256 } from './run.js';

// Re-run the consumer itself. A mismatched request must never get a plausible
// response belonging to another call, or silently fall through to a provider.
const key = (api = 'chat', request) => fingerprint([api, request]);
async function exercise(command, cases, side, swap) {
  const replies = new Map();
  for (const item of cases) {
    const hash = key(item.api, item.request);
    const selected = !swap || swap.has(item.name) ? side : 'baseline';
    const reply = item[selected];
    if (!replies.has(hash)) replies.set(hash, []);
    replies.get(hash).push({ item, reply });
  }
  const matched = [];
  let unmatched = 0;
  const app = await withApp(command, async ({ res, request, api }) => {
    const match = api && request && replies.get(key(api, request))?.shift();
    if (!match) {
      unmatched++;
      res.writeHead(409, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'No matching PromptParity recording' } }));
      return;
    }
    const { item, reply } = match;
    matched.push(item.name);
    res.writeHead(200, { 'content-type': request.stream ? 'text/event-stream' : 'application/json' });
    res.end(request.stream ? reply.events : JSON.stringify(reply));
  }, { offline: true, json: true });
  // A candidate can crash before the next request. A successful exit still
  // requires full coverage, and an early crash must have consumed a reply.
  const complete = !unmatched && app.exit !== null &&
    (matched.length === cases.length || (app.exit !== 0 && matched.length > 0));
  return { ...app, matched, unmatched, outcome: !complete ? 'inconclusive' : app.exit === 0 ? 'passed' : 'failed' };
}

// Look for a *sufficient* substitution. A failing group is not proof that
// any single member was responsible. Stop when neither half reproduces it.
async function isolate(command, cases) {
  let suspects = cases.filter(c => fingerprint(c.baseline) !== fingerprint(c.candidate)).map(c => c.name);
  let attempts = 0;
  async function probe(ids) {
    attempts++;
    return (await exercise(command, cases, 'candidate', new Set(ids))).outcome;
  }
  while (suspects.length > 1) {
    const mid = Math.ceil(suspects.length / 2);
    const left = suspects.slice(0, mid), right = suspects.slice(mid);
    if (await probe(left) === 'failed') suspects = left;
    else if (await probe(right) === 'failed') suspects = right;
    else break;
  }
  if (!suspects.length || await probe(suspects) !== 'failed' || await probe([]) !== 'passed') {
    return { outcome: 'inconclusive', attempts };
  }
  return { outcome: 'reproduced', calls: suspects, attempts };
}

async function load(file) {
  const source = await readFile(file, 'utf8');
  const trials = new Map();
  for (const item of parseSuite(source, {})) {
    const parts = item.id.match(/^trial-(\d+)-(.+)$/);
    const trial = Number(parts?.[1] ?? 1);
    item.name = parts?.[2] ?? item.id;
    if (!trials.has(trial)) trials.set(trial, []);
    trials.get(trial).push(item);
  }
  return { trials, sha256: sha256(source) };
}

export async function verify(opts) {
  if (opts.isolate && opts.swap) throw new Error('Choose --isolate or --swap');
  const selection = opts.swap ? new Set([opts.swap]) : null;
  const original = await load(opts.suite);
  const after = opts.after && await load(opts.after);
  const trials = [...original.trials.keys()].filter(t => !opts.trial || t === Number(opts.trial)).sort((a,b) => a-b);
  if (!trials.length) throw new Error('Trial not found');
  for (const n of trials) {
    const items = original.trials.get(n);
    if (opts.swap && !items.some(c => c.name === opts.swap)) throw new Error('Unknown --swap call');
    if (after) {
      const control = cases => cases?.map(c => [c.name, c.api, c.request, c.baseline]);
      const other = after.trials.get(n);
      if (!other || fingerprint(control(items)) !== fingerprint(control(other))) {
        throw new Error('The two recordings must have the same requests, order and baseline replies');
      }
    }
  }
  const runs = [];
  for (const trial of trials) {
    const cases = original.trials.get(trial);
    const baseline = await exercise(opts.command, cases, 'baseline');
    const result = { trial, calls: cases.length, baseline };
    runs.push(result);
    // A broken control cannot establish a migration regression.
    if (baseline.outcome !== 'passed') break;
    result.candidate = await exercise(opts.command, cases, 'candidate', selection);
    if (opts.isolate && result.candidate.outcome === 'failed') result.isolation = await isolate(opts.command, cases);
    if (after) result.after = await exercise(opts.command, after.trials.get(trial), 'candidate', selection);
    if (result.candidate.outcome === 'inconclusive' || result.after?.outcome === 'inconclusive') break;
  }
  const incomplete = runs.some(r => r.baseline.outcome !== 'passed' || [r.candidate, r.after, r.isolation].some(s => s?.outcome === 'inconclusive'));
  const failures = key => runs.filter(r => r[key]?.outcome === 'failed').map(r => r.trial);
  const blocked = failures(after ? 'after' : 'candidate').length > 0;
  const verdict = incomplete ? 'inconclusive' : blocked ? 'blocked' : 'passed';
  const calls = runs.flatMap(r => original.trials.get(r.trial).map(({ name, ...item }) => {
    if (selection && !selection.has(name)) {
      const { candidateParams, ...control } = item;
      return { ...control, candidate: control.baseline };
    }
    return item;
  }));
  const lines = runs.map(r => `Trial ${r.trial}   baseline ${r.baseline.outcome}   candidate ${r.candidate?.outcome ?? 'skipped'}` +
    (after ? `   after ${r.after?.outcome ?? 'skipped'}` : '') +
    (r.isolation?.calls ? `\n  Reproduced with ${r.isolation.calls.join(', ')}. Restoring the baseline passed.` : ''));
  if (incomplete) lines.push('Check the baseline, request coverage and whether the failure reproduces.');
  return { calls, exitCode: incomplete ? 2 : blocked ? 1 : 0,
    message: [...lines, `App command ${verdict} on ${after ? 'the revised recording' : 'the candidate'}.`].join('\n'),
    data: { command: 'verify', verdict, swap: opts.swap, recordingSha256: original.sha256,
      afterSha256: after?.sha256, failedTrials: failures('candidate'), runs } };
}

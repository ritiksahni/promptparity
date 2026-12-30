import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { validRequest } from './protocols.js';
import { collectChanges, sortedPatterns } from './patterns.js';
import { behavior, compare, validateCheck } from './checks.js';
import { complete, maxRetries, normalize, requestFor } from './completions.js';

const { version } = createRequire(import.meta.url)('../package.json');
export const sha256 = value => createHash('sha256').update(value).digest('hex');
// JSON object key order has no effect on our checks or fingerprints.
export const fingerprint = value => sha256(JSON.stringify(value, (_, v) => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return v;
  return Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]]));
}));
const sides = ['baseline', 'candidate'];

export function readSuite(source) {
  let suite;
  try {
    suite = source.trim().startsWith('[') ? JSON.parse(source)
      : source.split(/\r?\n/).filter(line => line.trim()).map(line => JSON.parse(line));
  } catch {
    throw new Error('Invalid suite. Supply a JSON array or one JSON object per line.');
  }
  if (!suite.length) throw new Error('Suite has no cases');
  return suite;
}

export function parseSuite(source, targets) {
  const suite = readSuite(source);
  const seen = new Set();
  for (const [index, item] of suite.entries()) {
    if (typeof item?.id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(item.id) || seen.has(item.id)) {
      throw new Error(`Case ${index + 1} needs a unique ID using letters, digits, dots, underscores or hyphens`);
    }
    seen.add(item.id);
    if (Object.keys(item).some(k => !['id', 'request', 'candidateParams', 'checks', 'api', 'origin', 'version', ...sides].includes(k))) {
      throw new Error(`${item.id}: unknown case field`);
    }
    const req = item.request;
    if (!validRequest(req, item.api ?? 'chat') || (item.version !== undefined &&
        (typeof item.version !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(item.version)))) {
      throw new Error(`${item.id}: invalid or unsupported request`);
    }
    if (item.checks !== undefined && (!Array.isArray(item.checks) || !item.checks.length || !item.checks.every(validateCheck))) {
      throw new Error(`${item.id}: invalid checks. See the check reference in docs/guide.md.`);
    }
    for (const side of sides) {
      const target = targets[side];
      const effective = requestFor(item, side, target);
      if (!validRequest(effective, item.api ?? 'chat') || (effective.tools && !Array.isArray(effective.tools))) {
        throw new Error(`${item.id}: unsupported ${side} request options`);
      }
      const builtIn = effective.tools?.some(tool => tool?.type && !['function', 'custom'].includes(tool.type));
      if (target && (builtIn || effective.mcp_servers)) throw new Error(`${item.id}: replay cannot run provider-hosted tools`);
      if (item.origin && target && !target.explicit && new URL(target.url).origin !== item.origin) {
        throw new Error(`${item.id}: recorded on another origin. Set ${side.toUpperCase()}_BASE_URL explicitly.`);
      }
      if (!target) {
        try { normalize(item[side], item.api, req.stream); }
        catch { throw new Error(`${item.id}: missing or invalid ${side} recording. Supply a recording or --${side} MODEL.`); }
      }
    }
  }
  return suite;
}

function evidence(result, target, includeOutputs) {
  const { request, output, ms, status, error } = result;
  const details = {
    mode: target ? 'live' : 'recorded', requested: target ? request.model : null,
    requestSha256: fingerprint(request), httpStatus: status, latencyMs: ms
  };
  if (error) return { ...details, error };
  return {
    ...details, returned: output.model, tokens: output.tokens,
    outputSha256: fingerprint(behavior(output)),
    ...(includeOutputs && { output: behavior(output) })
  };
}

export function summarize(results) {
  const count = status => results.filter(r => r.status === status).length;
  const checks = results.flatMap(r => r.checks);
  const errors = count('error');
  const blocked = count('regression') + count('existing') + count('review');
  return {
    verdict: errors ? 'incomplete' : blocked ? 'blocked' : 'passed',
    comparisons: results.length, passed: count('passed') + count('fixed'), blocked, errors,
    changed: results.filter(r => r.changed).length,
    regressions: checks.filter(c => c.status === 'regression').length,
    existing: checks.filter(c => c.status === 'existing').length,
    fixes: checks.filter(c => c.status === 'fixed').length
  };
}

function prepare(source, { baseline, candidate, repeat = 1, capture }) {
  if (!Number.isInteger(repeat) || repeat < 1 || repeat > 20 || (repeat > 1 && !candidate)) {
    throw new Error('Repeat must be 1–20. Repeats require a live candidate.');
  }
  const suite = parseSuite(source, { baseline, candidate });
  if (capture && repeat > 1 && suite.some(item => item.id.length > 119)) {
    throw new Error('Repeated replay IDs need room for a trial prefix. Use IDs up to 119 characters.');
  }
  return suite;
}

// Resolve the same routes and validate the same cases as a run, without
// invoking a provider or exposing request bodies, credentials or URL paths.
export function plan(source, options = {}) {
  const { baseline, candidate } = options;
  const suite = prepare(source, options);
  const repeat = options.repeat ?? 1;
  const targets = {};
  for (const side of sides) {
    const target = options[side];
    targets[side] = target ? {
      mode: 'live', origin: new URL(target.url).origin,
      models: [...new Set(suite.map(item => requestFor(item, side, target).model))],
      maxRequests: suite.length * (side === 'baseline' ? 1 : repeat)
    } : { mode: 'recorded', maxRequests: 0 };
  }
  return {
    cases: suite.length, repeat, targets,
    maxRequests: targets.baseline.maxRequests + targets.candidate.maxRequests,
    maxRetriesPerRequest: baseline || candidate ? maxRetries : 0
  };
}

export async function run(source, options = {}) {
  const { baseline, candidate, repeat = 1, includeOutputs = false, capture = false, commit, fetchImpl } = options;
  const suite = prepare(source, options);
  const startedAt = new Date().toISOString();
  const results = [];
  const replay = [];
  const groups = new Map();
  const diff = options.diff || suite.some(item => !item.checks);
  const errorDetails = new Set();
  for (const item of suite) {
    // Take the baseline once so repeated candidates face the same reference.
    const before = await complete(item, 'baseline', baseline, fetchImpl);
    if (before.detail) errorDetails.add(`Baseline ${before.error}: ${before.detail}`);
    for (let trial = 1; trial <= repeat; trial++) {
      const after = before.error ? null : await complete(item, 'candidate', candidate, fetchImpl);
      if (after?.detail) errorDetails.add(`Candidate ${after.error}: ${after.detail}`);
      const comparison = before.error || after.error
        ? { status: 'error', changed: null, checks: [] }
        : compare(item.checks ?? [], before.output, after.output);
      results.push({
        id: item.id, trial, checksSha256: fingerprint(item.checks ?? []),
        baseline: evidence(before, baseline, includeOutputs),
        candidate: after && evidence(after, candidate, includeOutputs),
        ...comparison
      });
      if (diff) collectChanges(groups, results.at(-1), item, before, after, options);
      if (capture) {
        // Keep every answer already paid for. A failed side has no recording,
        // so replaying an incomplete case is an error, never a false pass.
        const candidateRequest = after?.request ?? requestFor(item, 'candidate', candidate);
        // Preserve the effective routes even when a CLI override replaced a
        // per-case alias. Replay must reproduce both request fingerprints.
        const candidateParams = { ...item.candidateParams };
        if (before.request.model !== candidateRequest.model) candidateParams.model = candidateRequest.model ?? null;
        else delete candidateParams.model;
        const { baseline: _, candidate: __, ...rest } = item;
        replay.push({
          ...rest, id: repeat === 1 ? item.id : `trial-${trial}-${item.id}`,
          request: before.request, candidateParams,
          ...(!before.error && { baseline: before.raw }),
          ...(after && !after.error && { candidate: after.raw })
        });
      }
    }
  }

  const report = {
    schemaVersion: 1, toolVersion: version, startedAt, finishedAt: new Date().toISOString(),
    commit: /^[a-f0-9]{40,64}$/i.test(commit) ? commit : null,
    suiteSha256: sha256(source), cases: suite.length, repeat, includeOutputs,
    modes: { baseline: baseline ? 'live' : 'recorded', candidate: candidate ? 'live' : 'recorded' },
    summary: summarize(results), ...(diff && { patterns: sortedPatterns(groups) }), results
  };
  return { report, replay, errorDetails: [...errorDetails] };
}

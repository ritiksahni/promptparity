import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { hop, limit } from './proxy.js';
import { validModel } from './completions.js';
import { fingerprint } from './run.js';

// Only these non-credential headers affect the matching contract.
export function original({ req, api, query, request }) {
  if (!api || !validModel(request?.model) || Array.isArray(request)) return null;
  const version = req.headers['anthropic-version'] ?? null;
  const beta = req.headers['anthropic-beta'] ?? req.headers['openai-beta'] ?? null;
  return { api, query, version, beta, request };
}

export function options(opts) {
  for (const model of [opts.from, opts.model]) {
    if (model !== undefined && !validModel(model)) throw new Error('Invalid model ID');
  }
  const changes = new Map();
  for (const pair of opts.set ?? []) {
    const at = pair.indexOf('=');
    const key = pair.slice(0, at);
    if (at < 1 || !/^[a-z][a-z_0-9]*$/.test(key) ||
        ['model', 'messages', 'system', 'input', 'instructions', 'tools', 'stream'].includes(key)) {
      throw new Error('Use --set KEY=JSON for model settings. Use --model for the model ID.');
    }
    try { changes.set(key, JSON.parse(pair.slice(at + 1))); }
    catch { throw new Error('Expected a JSON value for --set'); }
  }
  if (opts.from && !opts.model && !changes.size) throw new Error('--from needs --model or --set');
  return request => {
    if (opts.from && request.model !== opts.from) return request;
    const body = { ...request, model: opts.model ?? request.model };
    for (const [key, value] of changes) {
      if (value === null) delete body[key];
      else body[key] = value;
    }
    return body;
  };
}

// Refuse an unsafe recording instead of editing a request and replaying a lie.
// Never serialize inbound headers, process environment or child arguments.
export function credentials() {
  const secrets = new Set();
  for (const [name, value] of Object.entries(process.env)) {
    if (/(?:API_KEY|AUTH_TOKEN)$/.test(name) && value?.length >= 6) secrets.add(value);
  }
  function observe(headers) {
    for (const [name, value] of Object.entries(headers)) {
      if (/authorization|api[-_]key|auth[-_]token|cookie/i.test(name)) {
        const key = String(value).replace(/^(Bearer|Basic)\s+/i, '');
        if (key) secrets.add(key);
      }
    }
  }
  const sensitive = text => /"(?:x[-_])?(?:api[-_]?key|authorization|auth[-_]?token|access[-_]?token)"\s*:\s*"[^"]+"|\bsk-(?:ant-|proj-)?[\w-]{20,}/i.test(text) ||
    [...secrets].some(key => text.includes(key) || text.includes(encodeURIComponent(key)));
  return { observe, sensitive };
}

export function usage(body) {
  let input, output, total;
  function collect(json) {
    const usage = json?.usage ?? json?.message?.usage ?? json?.response?.usage;
    if (!usage) return;
    total = usage.total_tokens ?? total;
    if (usage.input_tokens !== undefined) {
      input = usage.input_tokens + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0);
    } else input = usage.prompt_tokens ?? input;
    output = usage.output_tokens ?? usage.completion_tokens ?? output;
  }
  try { collect(JSON.parse(body)); }
  catch {
    for (const line of body.split('\n')) {
      if (!line.startsWith('data:')) continue;
      try { collect(JSON.parse(line.slice(5))); } catch { /* partial stream or [DONE] */ }
    }
  }
  const tokens = total ?? (input + output);
  return Number.isSafeInteger(tokens) && tokens >= 0 ? tokens : null;
}

async function finish(res, interrupted) {
  if (!interrupted) return res.end();
  // Let the client observe the partial body before the transport error.
  if (res.headersSent) await delay(15);
  res.destroy();
}

export async function forward({ req, res, provider, path, query }, bases, forwarded) {
  const headers = Object.fromEntries(Object.entries(req.headers).filter(([name]) => !hop.has(name)));
  headers['accept-encoding'] = 'identity';
  const controller = new AbortController();
  const cancel = () => controller.abort();
  res.once('close', cancel);
  const chunks = [];
  const response = { status: null, headers: {}, interrupted: false };
  let length = 0;
  try {
    const base = provider === 'anthropic' && bases.anthropic.endsWith('/v1')
      ? bases.anthropic.slice(0, -3) : bases[provider];
    const upstream = await fetch(base + path + query, {
      method: 'POST', headers, body: JSON.stringify(forwarded), redirect: 'manual',
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(120_000)])
    });
    response.status = upstream.status;
    for (const key of ['content-type', 'retry-after', 'retry-after-ms', 'request-id', 'x-request-id']) {
      if (upstream.headers.has(key)) response.headers[key] = upstream.headers.get(key);
    }
    res.writeHead(response.status, response.headers);
    for await (const chunk of upstream.body ?? []) {
      length += chunk.length;
      if (length > limit) break;
      chunks.push(chunk);
      if (!res.write(chunk)) await once(res, 'drain', { signal: controller.signal });
    }
  } catch {
    response.interrupted = true;
  } finally {
    res.off('close', cancel);
  }
  if (length > limit) {
    res.destroy();
    throw new Error('Response exceeds 32 MiB');
  }
  await finish(res, response.interrupted);
  const bytes = Buffer.concat(chunks);
  response.body = bytes.toString('utf8');
  if (!Buffer.from(response.body).equals(bytes)) throw new Error('Unsupported response encoding');
  return response;
}

function firstChange(a, b, at = '') {
  if (a === b) return null;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return { path: at, before: a, after: b };
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const path = Array.isArray(a) ? `${at}[${k}]` : at ? at + '.' + k : k;
    if (!Object.hasOwn(a, k) || !Object.hasOwn(b, k)) return { path, before: a[k], after: b[k] };
    const diff = firstChange(a[k], b[k], path);
    if (diff) return diff;
  }
  return null;
}

function difference(expected, incoming, reveal) {
  if (!expected) return { field: 'extra request', kind: 'extra' };
  if (!incoming) return { field: 'unsupported request', kind: 'unsupported' };
  const diff = firstChange(expected.original, incoming);
  if (!diff) return { field: 'request', kind: 'changed' };
  const field = diff.path.replace(/^request\./, '');
  const index = /^(?:messages|input)\[(\d+)\]/.exec(field)?.[1];
  const req = expected.original.request;
  const message = (req.messages ?? req.input)?.[index];
  const tool = message?.role === 'tool' || message?.type === 'function_call_output' ||
    (Array.isArray(message?.content) && message.content.some(b => b?.type === 'tool_result'));
  const kind = tool ? 'tool-result' : /^tools\[/.test(field) ? 'tool-definition'
    : /^(input|messages|system|instructions)/.test(field) ? 'conversation' : 'changed';
  const change = diff.before === undefined ? 'added' : diff.after === undefined ? 'removed' : 'changed';
  return { field, kind, change, ...(reveal ? { values: { recorded: diff.before, current: diff.after } } : {}) };
}

// Parallel conversations share a model and settings. Compare against the one
// with the most messages in common, not whichever happens to be next.
function closest(pending, incoming) {
  const turns = request => { const list = request.messages ?? request.input; return Array.isArray(list) ? list : [list]; };
  let best, most = -1;
  for (const call of pending) {
    if (call.original.api !== incoming?.api || call.original.request.model !== incoming.request.model) continue;
    const a = turns(call.original.request), b = turns(incoming.request);
    let same = 0;
    while (same < Math.min(a.length, b.length) && !firstChange(a[same], b[same])) same++;
    if (same > most) { best = call; most = same; }
  }
  return best;
}

export function playback(calls, { reveal = false } = {}) {
  const { observe, sensitive } = credentials();
  // One queue per original request. Distinct parallel requests may arrive
  // in either order. A retry consumes the next occurrence, never a reused one.
  const pending = new Set(calls);
  const byKey = new Map();
  for (const call of calls) {
    const key = fingerprint(call.original);
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push(call);
  }
  let mismatch, seen = 0;
  const order = [];
  return {
    async serve(event) {
      observe(event.req.headers);
      const incoming = original(event);
      const call = incoming && byKey.get(fingerprint(incoming))?.shift();
      const { res } = event;
      seen++;
      if (!call || mismatch) {
        const expected = closest(pending, incoming) ?? pending.values().next().value;
        if (!mismatch) {
          const show = reveal && incoming && !sensitive(JSON.stringify(incoming)) &&
            ![...new URLSearchParams(event.query).keys()].some(k => /key|auth|token|secret/i.test(k));
          mismatch = { received: seen, expected: expected?.number ?? null, ...difference(expected, incoming, show) };
        }
        res.writeHead(409, { 'content-type': 'application/json' });
        res.end('{"error":{"message":"No matching PromptParity recording"}}');
        return;
      }
      pending.delete(call);
      order.push(call.number);
      const { status, headers, body, interrupted } = call.response;
      if (status !== null) {
        res.writeHead(status, headers);
        if (body) res.write(body);
      }
      await finish(res, interrupted);
    },
    result() {
      const next = pending.values().next().value;
      return { matched: order.length, order, mismatch: mismatch ??
        (next ? { expected: next.number, field: 'request never made', kind: 'missing' } : null) };
    }
  };
}

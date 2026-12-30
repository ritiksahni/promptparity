import { decodeReply, paths } from './protocols.js';

const anthropic = 'https://api.anthropic.com';
const openai = 'https://api.openai.com/v1';
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
export const validModel = value => typeof value === 'string' && value.trim() !== '' &&
  value.length <= 255 && !/[\x00-\x1f\x7f]/.test(value);

export function safeBase(value) {
  let base;
  try { base = new URL(value); }
  catch { throw new Error('Invalid upstream base URL'); }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname);
  if (base.username || base.password || base.search || base.hash ||
      !(base.protocol === 'https:' || (local && base.protocol === 'http:'))) {
    throw new Error('Use HTTPS or loopback HTTP without credentials, query or fragment');
  }
  return base.href.replace(/\/+$/, '');
}

export function endpoint(side, model, env, { dryRun = false, api = 'chat', recorded = false } = {}) {
  if (model === undefined) return null;
  if (!validModel(model)) throw new Error(`Invalid ${side} model`);
  const prefix = side.toUpperCase();
  const native = api === 'messages';
  const provider = native ? 'ANTHROPIC' : 'OPENAI';
  const defaults = native ? anthropic : openai;
  const explicit = env[`${prefix}_BASE_URL`];
  const base = safeBase(explicit || (recorded && env[provider + '_BASE_URL']) || defaults);
  const url = base + (native && !base.endsWith('/v1') ? '/v1' : '') + paths[api];
  const target = { model, url, explicit: !!explicit };
  if (dryRun) return target;
  const standard = new URL(base).origin === new URL(defaults).origin;
  const key = env[`${prefix}_API_KEY`] || (standard ? env[provider + '_API_KEY'] : undefined);
  if (standard && !key) throw new Error(`Set ${prefix}_API_KEY or ${provider}_API_KEY to run live`);
  return { ...target, key };
}

function toolCall(call) {
  const fn = call?.function;
  if (!fn?.name || typeof fn.name !== 'string') return { invalid: true };
  let args = fn.arguments;
  if (typeof args === 'string') {
    try { args = JSON.parse(args); }
    catch { return { name: fn.name, invalid: true, arguments: args }; }
  }
  if (!object(args)) return { name: fn.name, invalid: true, arguments: args };
  return { name: fn.name, arguments: args };
}

// Accept a full Chat Completion or its assistant message plus the returned model.
export function normalize(raw, api, stream) {
  raw = decodeReply(raw, api, stream);
  if (!object(raw) || raw.error || !validModel(raw.model)) throw new Error('Missing model or invalid response');
  const full = 'choices' in raw;
  if (full && (!Array.isArray(raw.choices) || raw.choices.length !== 1)) throw new Error('Expected one choice');
  const choice = full ? raw.choices[0] : raw;
  const message = full ? choice?.message : raw;
  if (!object(message) || (message.role && message.role !== 'assistant')) throw new Error('Invalid message');
  const content = message.content ?? null;
  const refusal = message.refusal ?? null;
  const calls = message.tool_calls ?? (message.function_call ? [{ function: message.function_call }] : []);
  const finish = choice.finish_reason === undefined ? (calls.length ? 'tool_calls' : 'stop') : choice.finish_reason;
  if ((content !== null && typeof content !== 'string') || (refusal !== null && typeof refusal !== 'string')
      || !Array.isArray(calls) || typeof finish !== 'string'
      || (content === null && !refusal && !calls.length && finish === 'stop')) {
    throw new Error('Unsupported response shape');
  }
  const tokens = raw.usage?.total_tokens;
  return {
    model: raw.model, tokens: Number.isSafeInteger(tokens) && tokens >= 0 ? tokens : null,
    content, refusal, tools: calls.map(toolCall), finish
  };
}

export function requestFor(item, side, target) {
  const request = { ...item.request };
  if (side === 'candidate' && item.candidateParams !== undefined) {
    if (!object(item.candidateParams)) throw new Error(`${item.id}: expected a candidateParams object`);
    for (const [key, value] of Object.entries(item.candidateParams)) {
      if (['messages', 'system', 'input', 'instructions', 'stream', 'n', '__proto__'].includes(key)) {
        throw new Error(`${item.id}: unsupported candidate override`);
      }
      if (value === null) delete request[key];
      else request[key] = value;
    }
  }
  if (target) {
    if (target.model !== '@request') request.model = target.model;
    if (!validModel(request.model)) throw new Error(`${item.id} needs a model for @request`);
  }
  return request;
}

// Rate limits and temporary server failures. Timeouts are not retried because
// the provider may already have generated, and billed for, an answer.
const retryable = new Set([429, 500, 502, 503, 504, 529]);
export const maxRetries = 2;
const maxWait = 30_000;

// How long to wait before the next attempt, or null to stop trying.
function retryDelay(response, attempt) {
  if (!retryable.has(response.status) || attempt > maxRetries) return null;
  const header = response.headers.get('retry-after');
  const seconds = header?.trim() ? Number(header) : NaN;
  const wait = Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : 1000 * 2 ** (attempt - 1);
  return wait <= maxWait ? wait : null;
}

// The provider's own explanation, for the local terminal only. It can quote
// the request, so callers must keep it out of reports and CI logs.
async function errorDetail(response, key) {
  try {
    const { error } = await response.json();
    let message = typeof error === 'string' ? error : error?.message;
    if (typeof message !== 'string') return undefined;
    if (key) message = message.replaceAll(key, '[key]');
    return message.replace(/[\x00-\x1f\x7f-\x9f]+/g, ' ').trim().slice(0, 300) || undefined;
  } catch { return undefined; }
}

export async function complete(item, side, target, fetchImpl = fetch) {
  const request = requestFor(item, side, target);
  if (!target) return { raw: item[side], output: normalize(item[side], item.api, request.stream), request };
  const headers = { 'content-type': 'application/json' };
  if (item.api === 'messages') {
    headers['anthropic-version'] = item.version ?? '2023-06-01';
    if (target.key) headers['x-api-key'] = target.key;
  } else if (target.key) headers.authorization = `Bearer ${target.key}`;
  let status;
  try {
    for (let attempt = 1; ; attempt++) {
      status = undefined;
      const start = performance.now();
      const response = await fetchImpl(target.url, {
        method: 'POST', headers, redirect: 'error', body: JSON.stringify(request),
        signal: AbortSignal.timeout(60_000)
      });
      status = response.status;
      if (response.ok) {
        const raw = request.stream ? { events: await response.text() } : await response.json();
        return { raw, output: normalize(raw, item.api, request.stream), request, status, ms: Math.round(performance.now() - start) };
      }
      const wait = retryDelay(response, attempt);
      if (wait === null) {
        return { request, status, error: `HTTP ${status}`, detail: await errorDetail(response, target.key) };
      }
      await response.body?.cancel();
      await new Promise(done => setTimeout(done, wait));
    }
  } catch (error) {
    // Never log provider bodies, endpoint URLs or user input on failure.
    const reason = error.name === 'TimeoutError' ? 'Timeout' : status ? 'Invalid completion' : 'Request failed';
    return { request, status, error: reason };
  }
}

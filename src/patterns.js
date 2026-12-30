import { createHash } from 'node:crypto';
import { isDeepStrictEqual as equal } from 'node:util';
import { behavior } from './checks.js';

export const categories = {
  broken: 'Broke', action: 'Acted differently', value: 'Changed a value', wording: 'Worded differently'
};
const order = Object.keys(categories);
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16);
const type = v => Array.isArray(v) ? 'array' : v === null ? 'null' : typeof v;

// Group array changes by field across items. Keep added, removed and edited
// fields distinct. Never use the content of a prose response as a label.
function fields(left, right, visit, path = '') {
  if (equal(left, right)) return;
  const kind = type(left);
  if (kind === type(right) && ['object', 'array'].includes(kind)) {
    const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
    for (const key of keys) {
      const segment = kind === 'array' ? '*' : key.replaceAll('~', '~0').replaceAll('/', '~1');
      fields(Object.hasOwn(left, key) ? left[key] : undefined,
        Object.hasOwn(right, key) ? right[key] : undefined, visit, path + '/' + segment);
    }
    return;
  }
  visit(path || '/', left === undefined ? 'added' : right === undefined ? 'removed' : 'changed', kind, type(right));
}

function classify(before, after, result, add) {
  const error = before.error ? before : after;
  if (error?.error) {
    const side = before.error ? 'Baseline' : 'Candidate';
    // A provider message may quote a private prompt. Only surface a known
    // setting name from a rejected request, never the message itself.
    const param = [400, 422].includes(error.status) && ['temperature', 'max_tokens', 'max_completion_tokens',
      'top_p', 'response_format', 'reasoning_effort', 'tools'].find(key =>
      Object.hasOwn(error.request, key) && new RegExp('\\b' + key + '\\b', 'i').test(error.detail ?? ''));
    const label = param ? `${side} rejected ${param} (HTTP ${error.status})` : `${side} · ${error.error}`;
    return add('broken', label);
  }
  const a = behavior(before.output), b = behavior(after.output);
  const complete = result.checks[0];
  if (!complete.candidate) {
    const reason = b.finish === 'length' ? 'Answer cut off at the token limit'
      : b.tools.some(t => t.invalid) ? 'Invalid tool arguments' : 'Empty or incomplete answer';
    return add('broken', reason);
  }
  const rules = result.checks.slice(1).filter(c => !c.candidate);
  for (const rule of rules) add('broken', `Failed check · ${rule.label}`, [rule.type, rule.label]);
  if (a.refusal !== b.refusal && (!a.refusal || !b.refusal)) {
    return add(b.refusal ? 'broken' : 'action', b.refusal ? 'Candidate refused the request' : 'Candidate stopped refusing');
  }
  if (a.tools.length !== b.tools.length) {
    add('action', `Tool count changed from ${a.tools.length} to ${b.tools.length}`,
      [a.tools.map(t => t.name), b.tools.map(t => t.name)]);
  }
  for (let i = 0; i < Math.min(a.tools.length, b.tools.length); i++) {
    const x = a.tools[i], y = b.tools[i];
    if (x.name !== y.name) {
      add('action', 'Different tool requested', [x.name, y.name], `${x.name} → ${y.name}`);
    } else {
      fields(x.arguments, y.arguments, (path, change, from, to) =>
        add('action', `Tool argument ${change}`, [x.name, path, from, to], `${x.name} ${path}`));
    }
  }
  if (a.tools.length !== b.tools.length && (!a.content || !b.content)) return;
  const aJSON = a.content && Object.hasOwn(a.content, 'json');
  const bJSON = b.content && Object.hasOwn(b.content, 'json');
  if (!bJSON && !b.tools.length && (aJSON || ['json_object', 'json_schema'].includes(after.request.response_format?.type))) {
    add('broken', 'Expected JSON, received invalid JSON');
  } else if (bJSON && aJSON) {
    fields(a.content.json, b.content.json, (path, change, from, to) =>
      add('value', `JSON value ${change}`, [path, from, to], path));
  } else if (bJSON) {
    add('value', 'Answer changed to JSON');
  } else if (!equal(a.content, b.content) || a.refusal !== b.refusal) {
    add('wording', 'Prose changed');
  } else if (a.finish !== b.finish && !a.tools.length && !b.tools.length) {
    add('value', 'Finish reason changed');
  }
}

export function collectChanges(groups, result, item, before, after, options) {
  const ids = new Set();
  const route = [item.api ?? 'chat', before.request.model ?? before.output?.model,
    after?.request.model ?? after?.output?.model];
  classify(before, after, result, (kind, label, scope = [], detail) => {
    const id = hash([route, kind, label, scope]);
    if (ids.has(id)) return;
    ids.add(id);
    if (!groups.has(id)) groups.set(id, {
      id, kind, category: categories[kind], label: detail && options.includeOutputs ? `${label} · ${detail}` : label,
      count: 0, decision: options.decisions?.[id] ?? null
    });
    groups.get(id).count++;
  });
  result.patternIds = [...ids];
  if (result.status === 'error') return;
  const changes = result.patternIds.map(id => groups.get(id));
  // A review can accept a behavioral change, never waive a failed check.
  if (!result.checks.every(c => c.candidate)) return;
  const blocking = changes.find(p => p.kind === 'broken' || p.decision === 'problem') ??
    changes.find(p => p.kind !== 'wording' && p.decision !== 'fine');
  if (!blocking) return;
  const pending = blocking.kind !== 'broken' && !blocking.decision;
  result.status = pending ? 'review' : 'regression';
  result.checks.push({ type: 'diff', label: blocking.label, status: result.status, baseline: true, candidate: false });
}

export function sortedPatterns(groups) {
  return [...groups.values()].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || b.count - a.count);
}

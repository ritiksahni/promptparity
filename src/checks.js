import { isDeepStrictEqual as equal } from 'node:util';

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = value => typeof value === 'string' && value.length > 0;
const fields = {
  same: [], exact: ['value'], contains: ['value'], 'not-contains': ['value'],
  json: ['path', 'equals'], tool: ['name', 'arguments'], 'no-tools': [],
  refusal: [], model: ['oneOf']
};

// Reject misspelled or ignored fields before making any paid calls.
export function validateCheck(check) {
  if (!isObject(check) || typeof check.type !== 'string' || !Object.hasOwn(fields, check.type)) return false;
  const allowed = ['type', 'label', ...fields[check.type]];
  if (Object.keys(check).some(k => !allowed.includes(k))) return false;
  if ('label' in check && (!text(check.label) || check.label.length > 120 || /[\x00-\x1f]/.test(check.label))) return false;
  switch (check.type) {
    case 'json':
      return Object.hasOwn(check, 'equals') && (check.path === undefined ||
        (typeof check.path === 'string' && /^(?:\/(?:[^~/]|~[01])*)*$/.test(check.path)));
    case 'tool':
      return text(check.name) && (check.arguments === undefined || isObject(check.arguments));
    case 'model':
      return Array.isArray(check.oneOf) && check.oneOf.length > 0 && check.oneOf.every(text);
    case 'exact':
    case 'contains':
    case 'not-contains':
      return text(check.value);
    default:
      return true;
  }
}

function parseContent(content) {
  try { return { json: JSON.parse(content) }; }
  catch { return { text: content }; }
}

// Compare what the application receives, ignoring completion IDs, usage,
// JSON whitespace, key order, and provider-generated tool call IDs.
export function behavior(output) {
  return {
    content: output.content === null ? null : parseContent(output.content),
    refusal: output.refusal, tools: output.tools, finish: output.finish
  };
}

function atPointer(content, path = '') {
  if (typeof content !== 'string') return undefined;
  let value = parseContent(content).json;
  for (const segment of path.split('/').slice(1)) {
    const key = segment.replaceAll('~1', '/').replaceAll('~0', '~');
    if (value === null || typeof value !== 'object' || !Object.hasOwn(value, key)) return undefined;
    if (Array.isArray(value) && !/^(0|[1-9]\d*)$/.test(key)) return undefined;
    value = value[key];
  }
  return value;
}

function passes(check, output, same) {
  const { content, tools, refusal, model, finish } = output;
  switch (check.type) {
    case 'complete':
      if (tools.some(t => t.invalid)) return false;
      if (finish === 'stop') return !!(content?.trim() || refusal?.trim() || tools.length);
      return ['tool_calls', 'function_call'].includes(finish) && tools.length > 0;
    case 'same': return same;
    case 'exact': return content === check.value;
    case 'contains': return content?.includes(check.value) ?? false;
    case 'not-contains': return !!content && !content.includes(check.value);
    case 'json': return equal(atPointer(content, check.path), check.equals);
    case 'tool':
      return tools.length === 1 && tools[0].name === check.name && !tools[0].invalid
        && (!check.arguments || equal(tools[0].arguments, check.arguments));
    case 'no-tools': return tools.length === 0;
    case 'refusal': return !!refusal;
    case 'model': return check.oneOf.includes(model);
    default: throw new Error('Unknown check');
  }
}

export function compare(checks, before, after) {
  const same = equal(behavior(before), behavior(after));
  // Name the most common cause, so a report without outputs still explains it.
  const complete = after.finish === 'length' ? 'Candidate answer was cut off at the token limit'
    : 'Complete response and valid tool arguments';
  const results = [{ type: 'complete', label: complete }, ...checks].map(check => {
    const baseline = passes(check, before, true);
    const candidate = passes(check, after, same);
    const status = baseline
      ? (candidate ? 'passed' : 'regression')
      : (candidate ? 'fixed' : 'existing');
    const label = check.label ?? (check.type === 'same' ? 'Match normalized baseline output' : check.type);
    return { type: check.type, label, baseline, candidate, status };
  });
  const status = results.some(r => r.status === 'regression') ? 'regression'
    : results.some(r => r.status === 'existing') ? 'existing'
    : results.some(r => r.status === 'fixed') ? 'fixed' : 'passed';
  return { status, changed: !same, checks: results };
}

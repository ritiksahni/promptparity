// An operation key survives retries. A receipt ID identifies a durable record.
// Keep the two namespaces separate, even when one receipt is observed repeatedly.
const object = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const scalar = x => ['boolean', 'string'].includes(typeof x) || Number.isFinite(x);
const token = x => typeof x === 'string' && x.trim().length > 0 && !/[\x00-\x1f\x7f-\x9f]/.test(x);
const path = x => token(x) && x.split('.').every(token);

function validate(obj, keys, name) {
  if (!object(obj) || Object.keys(obj).some(k => !keys.includes(k))) {
    throw new Error(`Invalid ${name}. Allowed fields: ${keys.join(', ')}`);
  }
}

function read(row, field) {
  for (const part of field.split('.')) {
    if (!object(row) || !Object.hasOwn(row, part)) return undefined;
    row = row[part];
  }
  return row;
}

function identifier(value, at) {
  if (Number.isSafeInteger(value)) return String(value);
  if (!token(value)) throw new Error(`${at} needs a nonempty string or safe integer`);
  return value;
}

function mapping(config) {
  validate(config, ['action', 'intents', 'receipts', 'compare'], 'mapping');
  if (config.action !== undefined && !token(config.action)) throw new Error('Invalid constant action');
  const fields = config.compare === undefined ? {} : config.compare;
  if (!object(fields) || !Object.entries(fields).every(([a, b]) => path(a) && path(b))) {
    throw new Error('compare must map intent field paths to receipt field paths');
  }
  function side(name) {
    const receipt = name === 'receipts';
    const spec = config[name] === undefined ? {} : config[name];
    const names = ['key', ...(config.action ? [] : ['action']), ...(receipt ? ['id'] : [])];
    validate(spec, [...names, 'where'], name);
    const where = spec.where === undefined ? {} : spec.where;
    if (!object(where) || !Object.entries(where).every(([k, v]) => path(k) && scalar(v))) {
      throw new Error(`Invalid ${name}.where filter`);
    }
    for (const k of names) {
      if (Object.hasOwn(spec, k) && !path(spec[k])) throw new Error(`Invalid ${name}.${k} path`);
    }
    const filters = Object.entries(where);
    const paths = receipt ? Object.values(fields) : Object.keys(fields);
    return (row, index) => {
      const at = `${name} row ${index + 1}`;
      if (!object(row)) throw new Error(`${at} must be an object`);
      if (!filters.every(([k, v]) => read(row, k) === v)) return null;
      const get = k => identifier(read(row, spec[k] ?? k), `${at} field ${spec[k] ?? k}`);
      const values = paths.map(p => {
        const value = read(row, p);
        if (!scalar(value)) throw new Error(`${at} needs a string, number or boolean at ${p}`);
        return value;
      });
      return { action: config.action ?? get('action'), key: get('key'), id: receipt ? get('id') : null, values };
    };
  }
  return {
    intents: side('intents'), receipts: side('receipts'),
    fields: Object.keys(fields), comparison: { ...fields }
  };
}

export const guidance = Object.freeze({
  ambiguous: 'Resolve conflicting records or reused IDs before acting.',
  duplicate: 'Inspect the distinct records and reconcile extra writes.',
  missing: 'Check pending work and the destination before retrying.',
  mismatch: 'Check the named fields against the original request.',
  unexpected: 'Check the export window and trace the source of the write.',
  matched: 'One distinct record matches the requested action.'
});

function addObservation(bucket, row, values) {
  bucket.rows.push(row);
  if (values.some((v, i) => v !== bucket.values[i])) bucket.conflict = true;
}

/** Compare settled, equally scoped exports. Does no I/O and never retries a write. */
export function audit(intents, receipts, config = {}) {
  const map = mapping(config);
  const groups = new Map();
  const owners = new Map();
  const counts = { intents: 0, receipts: 0 };
  for (const [side, rows] of Object.entries({ intents, receipts })) {
    if (!Array.isArray(rows)) throw new Error(`${side} must be an array`);
    for (const [index, raw] of rows.entries()) {
      const event = map[side](raw, index);
      if (!event) continue;
      counts[side]++;
      const { action, key, id, values } = event;
      const identity = JSON.stringify([action, key]);
      if (!groups.has(identity)) groups.set(identity, { action, key, records: new Map() });
      const group = groups.get(identity);
      if (id === null) {
        group.intent ??= { rows: [], values };
        addObservation(group.intent, index + 1, values);
      } else {
        const record = JSON.stringify([action, id]);
        const previous = owners.get(record);
        if (previous && previous !== group) previous.shared = group.shared = true;
        owners.set(record, group);
        if (!group.records.has(id)) group.records.set(id, { id, rows: [], values });
        addObservation(group.records.get(id), index + 1, values);
      }
    }
    if (rows.length && !counts[side]) throw new Error(`No ${side} matched the filter. Check the mapping or supply an empty array.`);
  }
  if (!groups.size) throw new Error('No actions to audit');
  const totals = Object.fromEntries(Object.keys(guidance).map(k => [k, 0]));
  const results = [];
  for (const { action, key, intent, records, shared } of groups.values()) {
    const entries = [...records.values()];
    const conflicts = [];
    if (shared) conflicts.push('Receipt ID belongs to multiple keys');
    if (intent?.conflict) conflicts.push('Intents disagree');
    if (entries.some(r => r.conflict)) conflicts.push('Observations of one receipt disagree');
    const evidence = entries.map(({ id, rows, values }) => ({
      id, rows, differences: intent ? map.fields.filter((_, i) => values[i] !== intent.values[i]) : []
    }));
    const status = conflicts.length ? 'ambiguous'
      : entries.length > 1 ? 'duplicate'
      : !intent ? 'unexpected'
      : !entries.length ? 'missing'
      : evidence[0].differences.length ? 'mismatch' : 'matched';
    totals[status]++;
    results.push({ action, key, status, intentRows: intent?.rows ?? [], receipts: evidence, conflicts });
  }
  const priority = Object.keys(guidance);
  results.sort((a, b) => priority.indexOf(a.status) - priority.indexOf(b.status));
  const issues = results.length - totals.matched;
  return {
    summary: { verdict: issues ? 'review' : 'passed', actions: results.length, issues, ...totals },
    compare: map.comparison,
    sources: {
      intents: { rows: intents.length, selected: counts.intents },
      receipts: { rows: receipts.length, selected: counts.receipts, distinct: owners.size }
    },
    results
  };
}

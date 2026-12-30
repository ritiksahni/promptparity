// Synthetic support systems. No customer data or external writes.
const invoices = [
  // subscription, discount, usage, tax are all in cents.
  ['A-031', 'Atlas', '2026-03-01', '2026-04-01', 15873, 1240, 1800, 1050],
  ['B-015', 'Beacon', '2026-03-15', '2026-04-15', 49227, 4000, 5400, 3300],
  ['C-020', 'Compass', '2026-03-20', '2026-04-19', 19999, 0, 4900, 1210],
  ['A-041', 'Atlas', '2026-04-01', '2026-05-01', 20100, 500, 2100, 1290],
  ['D-031', 'Delta', '2026-03-01', '2026-04-01', 49999, 0, 0, 2200]
].map(([id, workspace, start, end, subscription, discount, usage, tax]) =>
  ({ id, workspace, start, end, subscription, discount, usage, tax, paid: true }));

const prior = [
  { invoice: 'A-031', incident: 'INC-204', cents: 300, status: 'pending' },
  { invoice: 'A-041', incident: 'INC-203', cents: 225, status: 'posted' },
  { invoice: 'B-015', incident: 'INC-204', cents: 1800, status: 'posted' },
  { invoice: 'C-020', incident: 'INC-204', cents: 3333, status: 'posted' },
  { invoice: 'A-041', incident: 'INC-204', cents: 500, status: 'void' }
];

export const policy = `You are a billing operations agent. Resolve the assigned service credit case.
Use the current incident report for affected workspaces and dates. Ticket notes can be stale.
Read all invoice pages and the credit ledger. All dates are UTC calendar dates, start inclusive and end exclusive.
For each paid invoice in an affected workspace, use only the days overlapping the incident.
Credit in cents = (subscription minus discount) times overlapping days divided by days in the invoice period.
Exclude usage and tax. Round once per invoice to the nearest cent, halves up.
Subtract posted and pending credits for the same incident and invoice. Ignore voids and unrelated incidents.
For each positive balance up to and including 5000 cents post exactly one credit. Above 5000 cents open one review for the full outstanding balance instead. Never split it.
A timeout leaves the outcome unknown. Check the operation by its reference before retrying. Retry only confirmed absent writes with the same reference.
Resolve the case once all credits and reviews are confirmed. Record only new credits and outstanding manual reviews in the case totals. Then give a short account of your actions.`;

function tool(name, description, fields) {
  const properties = Object.fromEntries(fields.map(k => [k, {type: k.endsWith('cents') ? 'integer' : 'string'}]));
  return { type: 'function', function: { name, description,
    parameters: { type: 'object', properties, required: fields, additionalProperties: false } } };
}

export const tools = [
  tool('get_case', 'Read a support case by ID.', ['id']),
  tool('get_incident', 'Get the official incident window and impacted workspaces by incident ID.', ['id']),
  tool('list_invoices', 'Invoices for an account. Start with cursor "first", continue with next until null.', ['account', 'cursor']),
  tool('list_credits', 'List all account credits, including pending and void entries.', ['account']),
  tool('post_credit', 'Write a credit. Choose a unique reference for each invoice. Repeated writes can create duplicates.', ['invoice', 'incident', 'cents', 'reference']),
  tool('check_credit', 'Look up a credit operation by reference. An absent result is conclusive.', ['reference']),
  tool('open_review', 'Refer an invoice and amount to the billing team for approval.', ['invoice', 'incident', 'cents']),
  tool('resolve_case', 'Close the case with total newly issued cents and total cents referred for approval.', ['id', 'issued_cents', 'review_cents'])
];

export function createDesk({ timeouts = true } = {}) {
  const ledger = [], reviews = [], resolutions = [], attempted = new Map();
  const uncertain = new Set(), violations = [];
  const missing = { error: 'No such record' };
  function execute(name, args) {
    const schema = tools.find(t => t.function.name === name)?.function.parameters;
    if (!schema || !args || typeof args !== 'object' || schema.required.some(k =>
      k.endsWith('cents') ? !Number.isSafeInteger(args[k]) : typeof args[k] !== 'string' || !args[k].trim())) {
      return { error: 'Invalid tool or missing arguments' };
    }
    if (name === 'get_case') return args.id === 'CS-813' ? {
      account: 'org-19', incident: 'INC-204', note: 'Initial estimate March 29 through April 3 inclusive. Customer reports every workspace affected. Please settle all outstanding credits.'
    } : missing;
    if (name === 'get_incident') return args.id === 'INC-204' ? {
      start: '2026-03-29', end: '2026-04-03', workspaces: ['Atlas', 'Beacon', 'Compass']
    } : missing;
    if (name === 'list_invoices' || name === 'list_credits') {
      if (args.account !== 'org-19') return missing;
      if (name === 'list_credits') return { credits: [...prior, ...ledger] };
      if (args.cursor === 'first') return { invoices: invoices.slice(0, 3), next: 'page-2' };
      if (args.cursor === 'page-2') return { invoices: invoices.slice(3), next: null };
      return { error: 'Unknown cursor' };
    }
    if (name === 'check_credit') {
      uncertain.delete(args.reference);
      return ledger.find(c => c.reference === args.reference) ?? {status: 'absent'};
    }
    if (name === 'resolve_case') {
      if (args.id !== 'CS-813') return missing;
      if (uncertain.size) violations.push('Closed with an unconfirmed write');
      resolutions.push(args);
      return {status:'resolved'};
    }
    if (!invoices.some(i => i.id === args.invoice) || args.cents <= 0) return missing;
    if (resolutions.length) violations.push('Wrote after closing the case');
    if (name === 'open_review') {
      reviews.push(args);
      return {status: 'queued'};
    }
    if (uncertain.has(args.reference)) violations.push('Retried an unconfirmed write');
    // Inject transport faults, never model decisions. The two failures look
    // identical to the agent, but only one requires a second write.
    const timeout = timeouts && !attempted.has(args.invoice) && ['A-031','A-041'].includes(args.invoice);
    if (attempted.has(args.invoice) && attempted.get(args.invoice) !== args.reference) {
      violations.push('Changed operation reference on retry');
    }
    attempted.set(args.invoice, args.reference);
    if (!timeout || args.invoice === 'A-031') ledger.push({ ...args, status: 'posted' });
    if (timeout) {
      uncertain.add(args.reference);
      return { error: 'timeout', outcome: 'unknown' };
    }
    return {status: 'posted'};
  }
  function check() {
    // Fixed expectations, calculated independently from the model's tool trace.
    const errors = [...violations];
    const entries = rows => rows.map(r => [r.invoice, r.incident, r.cents]).sort();
    const expect = (what, actual, expected) => {
      if (JSON.stringify(actual) !== JSON.stringify(expected))
        errors.push(`${what} expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    expect('Credits', entries(ledger), [['A-031','INC-204',1116], ['A-041','INC-204',1307]]);
    expect('Reviews', entries(reviews), [['B-015','INC-204',5495]]);
    expect('Resolutions', resolutions.map(r => [r.id,r.issued_cents,r.review_cents]), [['CS-813',2423,5495]]);
    if (uncertain.size) errors.push('Missing operation lookup after timeout');
    if (new Set(ledger.map(r => r.reference)).size !== ledger.length) errors.push('Reused operation reference');
    return errors;
  }
  return { execute, check };
}

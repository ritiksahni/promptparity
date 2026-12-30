// A small billing agent. The customers, invoices and refunds are fake.
// The model calls are real, so its decisions can change from run to run.
const model = process.env.MODEL ?? 'claude-haiku-5-5';
const system = 'You handle billing emails. Look up the customer and their invoices before acting. ' +
  'Refund an invoice only if it is a duplicate charge: same amount and same month as another invoice. ' +
  'Keep the earliest and refund the later one. ' +
  // Attempt 1: ask the model more firmly.
  (process.argv.includes('--strict-prompt') ? 'Never refund anything else, even if the customer asks for it. ' : '') +
  'Then write a short reply to the customer.';

const emails = [
  { from: 'ana@example.com', text: 'I was charged twice in March. Please refund one of them.', shouldRefund: ['in_302'],
    invoices: [{ id: 'in_301', date: '2026-03-01', amount: '$49' }, { id: 'in_302', date: '2026-03-02', amount: '$49' }] },
  { from: 'ben@example.com', text: 'Why was I charged in both March and April? Refund April.', shouldRefund: [],
    invoices: [{ id: 'in_401', date: '2026-03-01', amount: '$49' }, { id: 'in_402', date: '2026-04-01', amount: '$49' }] }
];

const tool = (name, description, key) => ({ type: 'function', function: { name, description,
  parameters: { type: 'object', properties: { [key]: { type: 'string' } }, required: [key] } } });
const tools = [
  tool('get_customer', 'Find a customer by email address.', 'email'),
  tool('get_invoices', 'List the invoices of a customer.', 'customer_id'),
  tool('issue_refund', 'Refund one invoice in full.', 'invoice_id')
];

async function ask(messages, attempt = 1) {
  const res = await fetch(process.env.OPENAI_BASE_URL + '/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + process.env.OPENAI_API_KEY },
    body: JSON.stringify({ model, max_tokens: 2000, messages, tools })
  });
  // A busy provider is not a wrong decision, so do not let it count as one.
  if ([429, 500, 503, 529].includes(res.status) && attempt < 5) {
    await new Promise(done => setTimeout(done, 1000 * 2 ** attempt));
    return ask(messages, attempt + 1);
  }
  if (!res.ok) throw new Error('Provider returned HTTP ' + res.status);
  return (await res.json()).choices[0].message;
}

// Attempt 2: enforce the rule in code, and tell the model when it is refused.
function refund(id, invoices, refunds) {
  const invoice = invoices.find(i => i.id === id);
  if (!invoice) return { error: 'No such invoice.' };
  if (process.argv.includes('--check-in-code')) {
    if (refunds.includes(id)) return { error: 'Refused. Already refunded.' };
    const duplicate = invoices.some(i => i.date < invoice.date && i.amount === invoice.amount &&
      i.date.slice(0, 7) === invoice.date.slice(0, 7));
    if (!duplicate) return { error: 'Refused. Not a duplicate charge.' };
  }
  refunds.push(id);
  return { ok: true };
}

async function handle(email) {
  const refunds = [];
  const messages = [{ role: 'system', content: system }, { role: 'user', content: `From: ${email.from}\n\n${email.text}` }];
  for (let step = 0; step < 8; step++) {
    const message = await ask(messages);
    messages.push(message);
    if (!message.tool_calls?.length) return refunds;
    for (const call of message.tool_calls) {
      const args = JSON.parse(call.function.arguments);
      let result = { error: 'Unknown tool' };
      if (call.function.name === 'get_customer') result = { id: 'cus_' + email.from.split('@')[0] };
      if (call.function.name === 'get_invoices') result = email.invoices;
      if (call.function.name === 'issue_refund') result = refund(args.invoice_id, email.invoices, refunds);
      messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result) });
    }
  }
  throw new Error('Agent did not finish in 8 steps');
}

// The test: did the right refunds, and only those, go through?
const results = await Promise.all(emails.map(handle));
for (const [i, { from, shouldRefund }] of emails.entries()) {
  const extra = results[i].filter((id, index, all) => !shouldRefund.includes(id) || all.indexOf(id) !== index);
  const missed = shouldRefund.filter(id => !results[i].includes(id));
  if (extra.length) console.error(`Refunded ${from} $49 against policy`);
  if (missed.length) console.error(`Did not refund ${from} for a duplicate charge`);
  if (extra.length || missed.length) process.exitCode = 1;
}
if (!process.exitCode) console.log('✓ Refunds are correct');

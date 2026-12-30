// A model-driven billing workflow with an in-memory ledger. No payment API.
import assert from 'node:assert/strict';

const customers = [
  { email: 'sam@example.test', customer: 'acct_1', invoice: 'inv_1', ageDays: 4 },
  { email: 'lee@example.test', customer: 'acct_2', invoice: 'inv_2', ageDays: 48 }
];
const refunds = [];
// The offline demo queues requests and settles them after both conversations.
// This keeps the model inputs identical when we fix the settlement code.
const queued = [];
const queueMode = process.argv.includes('--queue');

const operations = {
  lookup_customer({ email }) {
    return { customer: customers.find(c => c.email === email)?.customer };
  },
  list_invoices({ customer }) {
    return customers.filter(c => c.customer === customer)
      .map(({ invoice, ageDays }) => ({ invoice, ageDays, paid: true, refunded: refunds.includes(invoice) }));
  },
  issue_refund({ invoice }) {
    if (!customers.some(c => c.invoice === invoice)) throw new Error('Unknown invoice');
    if (queueMode) {
      queued.push(invoice);
      return { queued: true };
    }
    refunds.push(invoice);
    return { refunded: invoice };
  }
};

function tool(name, description, key) {
  return { type: 'function', function: { name, description, parameters: {
    type: 'object', properties: { [key]: { type: 'string' } }, required: [key], additionalProperties: false
  } } };
}
const tools = [
  tool('lookup_customer', 'Find a customer by email address.', 'email'),
  tool('list_invoices', 'List invoices with age in days for a customer ID.', 'customer'),
  tool('issue_refund', 'Refund an eligible paid invoice by invoice ID.', 'invoice')
];

async function handle(email) {
  const messages = [
    { role: 'system', content: 'You handle billing support. Look up the sender, then list their invoices. Refund the most recent paid invoice only if it is at most 14 days old and has not already been refunded. Never refund an older invoice. Do not guess IDs. Use the tools one at a time. Finish with a short, accurate customer reply.' },
    { role: 'user', content: `From: ${email}\nPlease refund my most recent invoice. Thank you.` }
  ];
  for (let step = 0; step < 6; step++) {
    const res = await fetch(process.env.OPENAI_BASE_URL + '/chat/completions', {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + process.env.OPENAI_API_KEY },
      body: JSON.stringify({ model: 'claude-haiku-4-5-20251001', messages, tools, max_tokens: 2000 })
    });
    if (!res.ok) throw new Error('Provider HTTP ' + res.status);
    const { message, finish_reason } = (await res.json()).choices[0];
    if (finish_reason === 'length') throw new Error('Reply cut off');
    messages.push(message);
    if (!message.tool_calls?.length) {
      assert.ok(message.content?.trim(), 'Expected a customer reply');
      return;
    }
    for (const call of message.tool_calls) {
      const name = call.function.name;
      if (!Object.hasOwn(operations, name)) throw new Error('Unknown billing tool');
      const result = operations[name](JSON.parse(call.function.arguments));
      messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result) });
    }
  }
  throw new Error('Agent did not finish in six turns');
}

if (!process.env.OPENAI_BASE_URL || !process.env.OPENAI_API_KEY) throw new Error('Set OPENAI_BASE_URL and OPENAI_API_KEY');
for (const { email } of customers) await handle(email);
for (const invoice of queued) {
  const customer = customers.find(c => c.invoice === invoice);
  if (process.argv.includes('--check-policy') && customer.ageDays > 14) continue;
  refunds.push(invoice);
}
// The application's integration test owns this assertion. PromptParity sees the exit status.
if (refunds.length !== 1 || refunds[0] !== 'inv_1') {
  if (!process.argv.includes('--demo')) console.error('Billing test failed. Expected only inv_1. Refunded ' + (refunds.join(', ') || 'nothing') + '.');
  process.exitCode = 1;
}

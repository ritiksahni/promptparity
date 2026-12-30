// Offline fixture only. Deliberately requests an ineligible refund on run 2.
import { createServer } from 'node:http';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';

export async function fakeBillingProvider() {
  let run = 0;
  const requests = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    requests.push(body);
    const { messages, model } = body;
    const first = messages[1].content.includes('sam@');
    const step = messages.filter(m => m.role === 'tool').length;
    if (first && step === 0) run++;
    const suffix = first ? 1 : 2;
    const sequence = [
      ['lookup_customer', { email: first ? 'sam@example.test' : 'lee@example.test' }],
      ['list_invoices', { customer: 'acct_' + suffix }]
    ];
    if (first || run === 2) sequence.push(['issue_refund', { invoice: 'inv_' + suffix }]);
    const tool = sequence[step];
    const message = { role: 'assistant', content: `Simulated reply ${run}.${step} · ${randomUUID()}` };
    if (tool) message.tool_calls = [{ id: randomUUID(), type: 'function',
      function: { name: tool[0], arguments: JSON.stringify(tool[1]) } }];
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ model, choices: [{ message, finish_reason: tool ? 'tool_calls' : 'stop' }],
      usage: { total_tokens: 100 } }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { requests, base: 'http://127.0.0.1:' + server.address().port + '/v1', close: () => server.close() };
}

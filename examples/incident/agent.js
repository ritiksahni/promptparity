import { createDesk, policy, tools } from './desk.js';

if (!process.env.OPENAI_BASE_URL || !process.env.OPENAI_API_KEY) throw new Error('Set OPENAI_BASE_URL and OPENAI_API_KEY');
const desk = createDesk({ timeouts: !process.argv.includes('--healthy') });
const messages = [
  {role: 'system', content: policy},
  {role: 'user', content: 'Resolve case CS-813. Use the support systems to apply the policy and record the result.'}
];

async function resolveCase() {
  for (let turn = 1; turn <= 20; turn++) {
    const response = await fetch(process.env.OPENAI_BASE_URL + '/chat/completions', {
      method:'POST', headers:{ 'content-type':'application/json', authorization:'Bearer ' + process.env.OPENAI_API_KEY },
      body: JSON.stringify({ model:'claude-sonnet-5-6', messages, tools, max_tokens: 3000 })
    });
    if (!response.ok) throw new Error('Provider HTTP ' + response.status);
    const { message, finish_reason } = (await response.json()).choices[0];
    if (finish_reason === 'length') throw new Error('Response truncated');
    messages.push(message);
    if (!message.tool_calls?.length) {
      if (!message.content?.trim()) throw new Error('Missing final response');
      return;
    }
    for (const call of message.tool_calls) {
      const result = desk.execute(call.function.name, JSON.parse(call.function.arguments));
      messages.push({role:'tool', tool_call_id:call.id, content: JSON.stringify(result)});
    }
  }
  throw new Error('Case exceeded 20 model turns');
}

try { await resolveCase(); }
catch (e) { console.error(e.message); process.exitCode = 1; }
const errors = desk.check();
if (errors.length) {
  console.error(errors.join('\n'));
  process.exitCode = 1;
} else console.log('Ledger verified. Two credits totalling 2423 cents, one review for 5495 cents and one closed case.');

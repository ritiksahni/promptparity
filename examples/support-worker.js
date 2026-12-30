// An illustrative consumer for the saved Haiku traffic, not the original app.
// It accepts fenced JSON and treats customer-facing messages as plain text.
import { readFile } from 'node:fs/promises';

const tickets = JSON.parse(await readFile(new URL('./support-bot.json', import.meta.url)));
for (const { id, request } of tickets) {
  const response = await fetch(process.env.OPENAI_BASE_URL + '/chat/completions', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request)
  });
  if (!response.ok) throw new Error(`Request failed for ${id}`);
  const { choices } = await response.json();
  if (id.startsWith('refund-') || id.startsWith('urgent-')) {
    const json = choices[0].message.content.replace(/^```json\s*|\s*```$/g, '');
    try { JSON.parse(json); }
    catch {
      process.exitCode = 1;
    }
  }
}

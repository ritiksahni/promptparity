import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { runAudit } from '../../src/audit-cli.js';
import { audit } from '../../src/audit.js';
import { processQueue } from './worker.js';

const file = name => fileURLToPath(new URL(name, import.meta.url));
const read = name => readFile(file(name), 'utf8');
const requests = (await read('requests.jsonl')).trim().split('\n').map(line => JSON.parse(line));
const mapping = JSON.parse(await read('map.json'));
const before = await runAudit({
  intents: file('requests.jsonl'), receipts: file('tickets.json'), map: file('map.json'),
  out: '.promptparity/demo'
});
console.log(before.message);

// Run the corrected worker against a fresh in-memory destination.
const after = audit(requests, processQueue(requests, true), mapping);
console.log(`Fixed worker · ${after.summary.matched} of ${after.summary.actions} matched`);
process.exitCode = after.summary.issues ? 1 : 0;

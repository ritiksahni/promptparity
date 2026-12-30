import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { run } from '../src/run.js';
import { verify } from '../src/verify.js';
import { writeReport } from '../src/report.js';

const example = file => fileURLToPath(new URL(file, import.meta.url));
const suite = example('./results/2-without-temperature.json');
const source = JSON.parse(await readFile(suite, 'utf8')).map(({ checks, ...call }) => call);
const { report } = await run(JSON.stringify(source), { includeOutputs: true });
const proof = await verify({
  suite, after: example('./results/3-with-higher-limit.json'), isolate: true,
  command: [process.execPath, example('./support-worker.js')]
});
report.verification = { ...proof.data, label: 'Example support worker' };
const out = resolve('migration-report/quickstart');
await writeReport(out, report);
const cutoffs = report.results.filter(r => r.candidate.output?.finish === 'length');
console.log(`${cutoffs.length} of ${report.results.length} candidate answers were cut off. No handwritten checks.`);
console.log(proof.message);
console.log(`Full report  ${resolve(out, 'index.html')}`);
process.exitCode = proof.exitCode;

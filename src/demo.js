import { fileURLToPath } from 'node:url';
import { relative } from 'node:path';
import { fakeBillingProvider } from '../examples/billing/provider.js';
import { runApp, replayApp } from './sessions.js';

export async function demo() {
  const agent = fileURLToPath(new URL('../examples/billing/agent.js', import.meta.url));
  const command = ['node', relative(process.cwd(), agent), '--queue', '--demo'];
  const fake = await fakeBillingProvider();
  process.env.OPENAI_BASE_URL = fake.base;
  process.env.ANTHROPIC_BASE_URL = fake.base;
  process.env.OPENAI_API_KEY = 'billing-example-only';
  const intro = 'Simulation · fake customers, tools and provider. Run 2 deliberately queues an ineligible refund.';
  let captured;
  try {
    captured = await runApp({ simulation: true, command, json: true, model: 'simulated-model', repeat: '3', 'max-calls': '24' });
  } finally { fake.close(); }
  const failed = captured.data.runs.filter(run => run.verdict === 'failed');
  if (failed.length !== 1 || captured.data.summary.passed !== 2) throw new Error('Unexpected demo result');
  const id = failed[0].id;
  const replay = await replayApp({ simulation: true, id, command, json: true });
  const fixed = await replayApp({ simulation: true, id, command: [...command, '--check-policy'], json: true });
  if (replay.exitCode !== 1 || fixed.exitCode !== 0) throw new Error('Expected a reproduced failure followed by a passing replay.');
  const describe = proof => {
    const { app, summary } = proof.data;
    return `${id} · ${summary.matched}/${summary.calls} calls matched · ${summary.providerCalls} provider requests\nRecorded failed → now ${summary.verdict} (exit ${app.exit})`;
  };
  const message = [intro,
    '\n1  Record three billing runs',
    ...captured.data.runs.map(r => `   ${r.id} · ${r.verdict} · ${r.calls} calls`),
    'The app refunded a 48-day-old invoice. The policy allows 14 days.',
    '\n2  Shut down the provider and replay the failure', describe(replay),
    '\n3  Check invoice age before settling refunds and replay again', describe(fixed),
    '\nOnly the eligible refund went through.',
    'Open the replay report  ' + relative(process.cwd(), fixed.data.files.html)].join('\n');
  return { message, data: { command: 'demo', id, capture: captured.data, replay: replay.data, fixed: fixed.data } };
}

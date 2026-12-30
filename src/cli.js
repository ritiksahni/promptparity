#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { readFileSync } from 'node:fs';
import { execute } from './main.js';

const usage = {
  demo: 'demo                         Simulate a failure and verify a fix offline',
  run: 'run [options] -- COMMAND     Record model requests and replies',
  replay: 'replay ID [--reveal] -- COMMAND    Replay recorded replies offline',
  list: 'list [--status passed|failed|incomplete] [--limit 20]',
  inspect: 'inspect ID [--open] [--reveal]     Inspect a recording without running the app',
  delete: 'delete run-N --yes           Remove a recording and its reports',
  skill: 'skill codex|claude           Install a project skill without overwriting files'
};
const notes = `ID accepts run-N, last or last-failed. Use --json for machine-readable output.
--reveal includes private request and response bodies in HTML and JSON.
Replay never forwards a mismatch. Your command still executes real tools.`;
const guidance = {
  demo: 'No key required. The demo runs fake tools and verifies a fix against the saved replies.',
  list: 'Show the newest recordings in this directory first. Filters apply before the limit.',
  inspect: 'Use --open to launch the HTML report. No app command is executed.',
  delete: 'Requires an exact ID. Deletes the capture and associated reports. Other batch summaries may retain metadata.',
  replay: 'Exit 0 passed, 1 app failed, 2 unverified. A changed prompt or tool definition requires a new recording.',
  skill: 'Writes SKILL.md in .agents or .claude in this project. Existing skills are preserved.'
};
const help = `Find out how often your AI agent fails. Replay the failures offline.

  npx promptparity run --repeat 30 --max-calls 300 -- npm test
  npx promptparity replay last-failed -- npm test

  npx promptparity demo
  npx promptparity list [--status failed]
  npx promptparity inspect last-failed [--open] [--reveal]

  npx promptparity run [options] -- node agent.js
  npx promptparity delete run-N --yes
  npx promptparity skill codex|claude

${notes}

  --repeat N          Start the app N times, saving each run (default 1)
  --parallel N        Run N at a time (default 1). Runs must not share state
  --stop-on-failure   Stop after the first failed run
  --max-calls N       Cap provider calls across all runs, including retries
  --model MODEL       Override the app's model on the same endpoint
  --from MODEL        Apply changes only to this original model
  --set KEY=JSON      Change a setting, e.g. temperature=null removes it
  --json              Write one machine-readable result to stdout

Use a test environment. Both commands execute real app tools, including
payments and writes. Each live run may incur model charges. Replay serves
only recorded model calls. SDKs must honor OPENAI_BASE_URL or ANTHROPIC_BASE_URL.
Mocked models bypass capture. Private runs live in .promptparity/runs/.

Other workflows
  npx promptparity audit INTENTS RECEIPTS [--map FILE] [--out DIRECTORY]
  npx promptparity compare FILE [--candidate MODEL] [--dry-run]
  npx promptparity review [REPORT.json] [--fine ID | --problem ID | --reset ID]
  npx promptparity init [FILE]
  npx promptparity SUITE.json [--baseline MODEL] [--candidate MODEL]

Exit 0 passed, 1 app failed or review needed, 2 incomplete or invalid.`;

const argv = process.argv.slice(2);
const split = argv.indexOf('--');
const args = split === -1 ? argv : argv.slice(0, split);
const command = split === -1 ? [] : argv.slice(split + 1);
const flag = { type: 'boolean' }, str = { type: 'string' }, many = { ...str, multiple: true };

function cliOptions() {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    version: { ...flag, short: 'v' }, open: flag, reveal: flag, yes: flag, limit: str, status: str,
    map: str, baseline: str, candidate: str, out: str, repeat: str, from: str, decisions: str, set: many,
    'include-outputs': flag, 'save-replay': str, 'dry-run': flag, json: flag, help: { ...flag, short: 'h' },
    model: str, parallel: str, 'max-calls': str, 'stop-on-failure': flag, fine: many, problem: many, reset: many, import: str
  } });
  const [name, file] = positionals;
  if (values.help || !args.length && split === -1) {
    if (name === 'run') return { help: 'npx promptparity ' + usage.run + '\n\n' + help.slice(help.indexOf('  --repeat'), help.indexOf('Other workflows')).trimEnd() };
    if (Object.hasOwn(guidance, name)) {
      const extra = ['inspect','replay'].includes(name) ? notes : 'Add --json for machine-readable output.';
      return { help: 'npx promptparity ' + usage[name] + '\n\n' + guidance[name] + '\n' + extra };
    }
    return { help };
  }
  if (values.version) return { version: JSON.parse(readFileSync(new URL('../package.json', import.meta.url))).version };
  const allow = (...keys) => {
    if (positionals.length > 2 || Object.keys(values).some(k => k !== 'json' && !keys.includes(k))) throw new Error(help);
  };
  if (name === 'record' || name === 'verify') {
    throw new Error('Use run -- COMMAND to capture a complete run, then replay RUN_ID -- COMMAND. Old pairs work with compare FILE.');
  }
  if (name === 'run') {
    allow('repeat', 'parallel', 'model', 'from', 'set', 'max-calls', 'stop-on-failure');
    if (file !== undefined || !command.length) throw new Error('Usage: npx promptparity run [options] -- COMMAND');
    return { ...values, liveApp: true, command };
  }
  if (name === 'replay') {
    if (!command.length || !file || !/^(run-[1-9]\d*|last|last-failed)$/.test(file) ||
        Object.keys(values).some(k => !['json','reveal'].includes(k)) || positionals.length !== 2) {
      throw new Error('Replay is offline. Use replay RUN_ID -- COMMAND. For individual requests use compare FILE [--candidate MODEL].');
    }
    return { ...values, replayApp: true, id: file, command };
  }
  if (split !== -1) throw new Error(help);
  if (name === 'demo' || name === 'skill') {
    allow();
    if (name === 'skill') return { skill: true, target: file };
    if (file !== undefined) throw new Error(usage.demo);
    return { ...values, demo: true };
  }
  if (['list','inspect','delete'].includes(name)) {
    allow(...({ list: ['limit','status'], inspect: ['open','reveal'], delete: ['yes'] })[name]);
    if (name === 'list' ? file !== undefined : !file) throw new Error(usage[name]);
    return { ...values, history: name, id: file };
  }
  if (name === 'audit') {
    if (positionals.length !== 3 || !file || !positionals[2] || values.out === '' || values.map === '' ||
        Object.keys(values).some(k => !['out', 'map', 'json'].includes(k))) {
      throw new Error('Usage: npx promptparity audit INTENTS RECEIPTS [--map FILE] [--out DIRECTORY] [--json]');
    }
    return { ...values, audit: true, intents: file, receipts: positionals[2] };
  }
  if (name === 'init') {
    allow();
    return { init: true, suite: file ?? 'promptparity.json' };
  }
  if (name === 'review') {
    allow('decisions', 'fine', 'problem', 'reset', 'import');
    return { ...values, review: true, suite: file ?? 'migration-report/report.json' };
  }
  allow('candidate', 'baseline', 'from', 'repeat', 'decisions', 'set', 'out', 'save-replay', 'include-outputs', 'dry-run');
  if (!name || (name !== 'compare' && file) || (name === 'compare' && (!file || values.baseline))) throw new Error(help);
  if (values.set && !values.candidate) throw new Error('--set requires a live candidate');
  if (values['dry-run'] && (values['save-replay'] !== undefined || values['include-outputs'])) {
    throw new Error('--dry-run does not produce replays or outputs. Remove the export flags.');
  }
  return { ...values, diff: name === 'compare', suite: name === 'compare' ? file : name };
}

await execute(cliOptions, { json: args.includes('--json') });

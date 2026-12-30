import { readFileSync } from 'node:fs';
import { escape as e, fonts, logo } from './report-html.js';
import { normalize } from './completions.js';
const css = readFileSync(new URL('./session.css', import.meta.url), 'utf8');
const time = ms => ms == null ? '—' : ms < 1000 ? ms + ' ms' : (ms / 1000).toFixed(1) + ' s';
const label = s => s[0].toUpperCase() + s.slice(1);
const status = step => step.interrupted ? 'Interrupted' : step.status ? 'HTTP ' + step.status : 'Unavailable';
const issue = step => ['length', 'incomplete', 'content_filter'].includes(step.finish) || step.interrupted || !(step.status >= 200 && step.status < 300);
const tokens = n => n == null ? 'Unknown' : n.toLocaleString('en-US') + ' tokens';
const exit = app => app.signal ?? 'exit ' + app.exit;
const json = value => '<pre>' + e(typeof value === 'string' ? value : JSON.stringify(value, null, 2)) + '</pre>';

function route(step) {
  const parts = [];
  if (step.appModel && step.appModel !== step.model) parts.push('App ' + step.appModel);
  parts.push('Requested ' + step.model);
  if (step.returned) parts.push('Reported ' + step.returned);
  if (step.origin) parts.push(step.origin);
  return parts.map(e).join(' · ');
}

function payload(call) {
  const request = call.original.request;
  const response = call.response;
  let body = response?.body;
  let tools;
  try {
    if (!request.stream) body = JSON.parse(body);
    tools = normalize(request.stream ? { events: body } : body, call.original.api, request.stream).tools;
  } catch { /* Show raw provider errors and partial streams. */ }
  const history = request.messages ?? request.input;
  const results = Array.isArray(history) ? history.flatMap(m =>
    m?.role === 'tool' || m?.type === 'function_call_output' ? [m] :
    Array.isArray(m?.content) ? m.content.filter(b => b?.type === 'tool_result') : []) : [];
  const pane = (name, value, open = false) =>
    `<details class="payload" ${open ? 'open' : ''}><summary>${name}</summary>${json(value)}</details>`;
  return (tools?.length ? pane('Requested tools', tools, true) : '') +
    (results.length ? pane('Tool results in this request', results) : '') +
    pane('Original request', request) +
    (JSON.stringify(request) !== JSON.stringify(call.forwarded) ? pane('Forwarded request', call.forwarded) : '') +
    pane('Provider response', body ?? 'No response saved');
}

const script = readFileSync(new URL('./session-ui.js', import.meta.url), 'utf8');
const glyph = {
  terminal:'m4 6 6 6-6 6m9 0h7', down:'m6 9 6 6 6-6', up:'m6 15 6-6 6 6',
  check:'m5 12 4 4 10-10', failed:'m7 7 10 10M17 7 7 17', incomplete:'M12 6v7m0 4v.2',
  copy:'M9 9h11v12H9zM5 15H3V3h11v2',
  tool:'M14 5a5 5 0 0 0-1 6L4 18a2 2 0 0 0 3 3l7-9a5 5 0 0 0 7-6l-4 4-3-3 4-4a5 5 0 0 0-4 2Z',
  reply:'M6 4h12a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3H9l-5 3v-4a3 3 0 0 1-1-2V7a3 3 0 0 1 3-3ZM8 9h8m-8 4h5',
  search:'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Zm-2 5 6 6',
  lock:'M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3m-4 5v2',
  box:'m12 2 9 5v10l-9 5-9-5V7l9-5Zm0 20V12m-9-5 9 5 9-5',
  clock:'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM12 6v6l4 2',
  hash:'M10 3 6 21m12-18-4 18M4 8h17M3 16h17',
  pulse:'M2 12h5l3-9 4 18 3-9h5',
  globe:'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM2 12h20M12 2q-9 10 0 20 9-10 0-20',
  beaker:'M8 3h8m-6 0v6L4 19q-1 2 1 2h14q2 0 1-2L14 9V3m-6 11h8',
  arrow:'M4 12h16m-6-6 6 6-6 6', layers:'m2 8 10-5 10 5-10 5L2 8Zm0 5 10 5 10-5m-20 5 10 5 10-5'
};
const icon = name => `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${glyph[name]}"/></svg>`;
const mark = verdict => `<i class="mark ${verdict}">${icon(verdict === 'passed' ? 'check' : verdict)}</i>`;
const pad = n => String(n).padStart(2,'0');
const api = { chat:'Chat Completions', responses:'Responses', messages:'Messages' };
const nameOf = s => s.finish === 'length' ? 'Output token limit reached' :
  s.tools?.join(', ') || (s.finish === 'stop' ? 'Reply' : s.finish || api[s.api] || s.api);
const pair = (symbol, key, value) => `<dt>${icon(symbol)}${key}</dt><dd>${value}</dd>`;

function comparison(run, replay) {
  const orders = new Set(replay.order);
  const track = (title, verdict, app, current) => {
    const segments = run.steps.map(s => {
      const state = !current ? 'recorded' : orders.has(s.number) ? 'matched' :
        replay.mismatch?.expected === s.number ? 'miss' : 'unused';
      const tip = 'Call ' + s.number + ' · ' + nameOf(s) + ' · ' + state;
      return `<button type="button" tabindex="-1" title="${e(tip)}" aria-label="${e(tip)}" class="${state}" data-jump="${s.number}"></button>`;
    });
    return `<div class="track"><span>${title}</span><div class="segments">${segments.join('')}</div>
      <strong title="${e(exit(app))}">${mark(verdict)}${label(verdict)} <small>${e(exit(app))}</small></strong></div>`;
  };
  return `<div class="comparison">${track('Recorded', replay.recorded, replay.originalApp, false)}
    ${track('Replay', replay.summary.verdict, replay.app, true)}</div>`;
}

function difference(replay) {
  const diff = replay?.mismatch;
  if (!diff) return '';
  const values = diff.values;
  return `<div class="diff"><strong>First difference</strong><code>${e(diff.field)}</code>
    ${values ? `<small>Recorded</small>${json(diff.change === 'added' ? '(absent)' : values.recorded)}
      <small>Current</small>${json(diff.change === 'removed' ? '(absent)' : values.current)}` : ''}</div>`;
}

function inspector(run, step, order, changed, replay, call) {
  const inspect = 'npx promptparity inspect ' + run.id + ' --reveal --open';
  const s = step;
  const result = changed ? 'Diverged' : order ? 'Matched call ' + pad(order) : 'Unused';
  return `<section class="inspection" data-step="${s.number}" hidden>
    <div class="step-id">Call ${pad(s.number)} <span>/ ${pad(run.calls)}</span></div>
    <h3>${e(nameOf(s))}</h3>
    ${changed ? difference(replay) : ''}
    <dl>
      ${replay ? pair('layers','Replay',`<span class="${changed ? 'incomplete' : order ? 'passed' : ''}">${order ? icon('check') : ''}${result}</span>`) : ''}
      ${pair('box','Model',e(s.model))}
      ${s.appModel && s.appModel !== s.model ? pair('arrow','App model',e(s.appModel)) : ''}
      ${s.returned && s.returned !== s.model ? pair('arrow','Reported',e(s.returned)) : ''}
      ${pair('globe','Endpoint',e(api[s.api] || s.api))}
      ${pair('pulse','Response',`<span class="${issue(s) ? 'failed' : ''}">${status(s)}</span>`)}
      ${pair('hash','Usage',tokens(s.tokens))}
      ${pair('clock','Duration',time(s.ms))}
    </dl>
    <details class="route"><summary>Model route ${icon('down')}</summary>${route(s)}<p>Gateways can remap model IDs.</p></details>
    ${call ? payload(call) : `<div class="privacy">${icon('lock')}<div><strong>Private by default</strong>
      <p>Requests and replies are excluded from this file.</p>
      <button data-copy="${e(inspect)}">${icon('copy')}<span>Copy inspect command</span></button></div></div>`}
  </section>`;
}

function workspace(run, replay, calls, active) {
  const order = new Map(replay?.order.map((n,i) => [n,i+1]));
  const mismatch = replay?.mismatch;
  const selected = mismatch?.expected ?? run.steps.find(issue)?.number ??
    run.steps.findLast(s => s.tools?.length)?.number ?? run.steps.at(-1)?.number;
  const rows = [], panes = [];
  for (const [i,s] of run.steps.entries()) {
    const changed = mismatch?.expected === s.number;
    const matched = order.get(s.number);
    const name = nameOf(s);
    const alert = changed || issue(s);
    rows.push(`<button class="call ${alert ? 'alert' : ''}" data-step="${s.number}" aria-pressed="${s.number === selected}"
      title="${e(name)} · ${status(s)} · ${tokens(s.tokens)}">
      <span class="number">${pad(s.number)}</span><span class="node">${icon(s.tools?.length ? 'tool' : 'reply')}</span>
      <span class="name">${e(name)}</span>
      <span class="latency">${time(s.ms)}</span>
      ${alert ? mark(changed ? 'incomplete' : 'failed') : matched ? '<span class="passed">' + icon('check') + '</span>' : '<span></span>'}
    </button>`);
    panes.push(inspector(run,s,matched,changed,replay,calls?.[i]));
  }
  return `<article id="${e(run.id)}" ${active ? '' : 'hidden'}>
    ${run.problem ? `<div class="notice">${e(run.problem)}</div>` : ''}
    ${mismatch && !mismatch.expected ? difference(replay) : ''}
    ${run.steps.length ? `<div class="workspace">
      <section class="rail">
        <div class="rail-head"><h2>Model calls <span>${run.calls}</span></h2>
          <label class="find">${icon('search')}<input type="search" placeholder="Find a call" aria-label="Find a call" autocomplete="off"><kbd>/</kbd></label>
        </div>
        <div class="calls">${rows.join('')}<p hidden>No matching calls</p></div>
        <div class="totals">${replay ? '' : `<span class="${run.verdict}">${label(run.verdict)} · ${e(exit(run.app))}</span>`}<span>${time(run.ms)} total</span><span>${tokens(run.tokens)}${run.unknownUsage ? ' · partial' : ''}</span></div>
      </section>
      <section class="inspector" aria-label="Call inspector">
        <div class="arrows"><button aria-label="Previous call" title="Previous call">${icon('up')}</button>
          <button aria-label="Next call" title="Next call">${icon('down')}</button></div>
        ${panes.join('')}
      </section>
    </div>` : ''}
  </article>`;
}

function picker(runs, active) {
  if (runs.length === 1) return `<code>${e(active.id)}</code>`;
  return `<details class="picker pop"><summary><code>${e(active.id)}</code>${icon('down')}</summary>
    <div class="sheet"><label><input type="checkbox"> Hide passed</label>
    <div class="options">${runs.map(r => `<button data-run="${e(r.id)}" class="${r.verdict}" aria-pressed="${r === active}">
      ${mark(r.verdict)}<code>${e(r.id)}</code>${label(r.verdict)}<small>${r.calls} calls</small></button>`).join('')}
    <p hidden>No failed or incomplete runs</p></div></div></details>`;
}

export function sessionHtml(runs, stats, { exhausted, simulation, replay, calls }) {
  const active = runs.find(r=>r.verdict === 'failed') ?? runs.find(r=>r.verdict === 'incomplete') ?? runs[0];
  const verdict = replay?.summary.verdict ?? stats.verdict;
  const title = replay ? ({ 'now-passing':'Now passing', 'now-failing':'Now failing', 'still-passing':'Still passing',
    'still-failing':'Still failing', diverged:'Replay diverged', incomplete:'Replay incomplete' })[replay.outcome] :
    stats.verdict === 'incomplete' ? 'Capture incomplete' : runs.length === 1 ? 'Run ' + stats.verdict :
    stats.failed ? `${stats.failed} of ${runs.length} failed` : `All ${runs.length} passed`;
  const subtitle = replay ? `${replay.summary.matched} of ${replay.summary.calls} calls matched <i></i> 0 provider requests` :
    `${stats.calls} calls <i></i> ${tokens(stats.tokens)}${stats.unknownUsage ? ' · partial' : ''} <i></i> ${time(runs.reduce((n,r)=>n+r.ms,0))}`;
  const mode = replay ? 'Replay' : runs.length > 1 ? 'Runs' : 'Recording';
  const prefix = 'npx promptparity replay ' + active.id + ' -- ';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; font-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>${title} · PromptParity</title><style>${fonts}${css}</style></head>
<body><header><div class="wrap">
  <strong>${logo}PromptParity</strong><span class="crumb">${mode}</span>
  ${picker(runs,active)}
  <span class="context">${icon(simulation ? 'beaker' : 'lock')}<span>${simulation ? 'SIMULATION' : 'Local file'}</span></span>
  <details class="pop command"><summary>${icon('terminal')}Replay command ${icon('down')}</summary>
    <div class="sheet">
      <label for="cmd">App command</label><input id="cmd" autocomplete="off" spellcheck="false" placeholder="npm test">
      <code>${e(prefix)}</code>
      <button data-copy="${e(prefix)}">${icon('copy')}<span>Copy prefix</span></button>
      <p>Run in the original directory. Replay still runs your tools.</p>
    </div>
  </details>
</div></header>
<main class="wrap">
  <div class="hero">
    <div><h1>${mark(verdict)}${title}</h1><p>${subtitle}</p></div>
    ${replay ? comparison(active,replay) : runs.length > 1 ? `<nav aria-label="Select run">${runs.map(r=>`<button data-run="${e(r.id)}" class="${r.verdict}" aria-label="${e(r.id)} ${r.verdict}" title="${e(r.id)} · ${label(r.verdict)}" aria-pressed="${r===active}"></button>`).join('')}</nav>` : ''}
  </div>
  ${exhausted ? '<p class="notice">Call budget reached before the next run.</p>' : ''}
  ${replay?.hint ? `<p class="notice">${replay.mismatch ? 'Call ' + (replay.mismatch.expected ?? replay.mismatch.received) + ' · ' : ''}${e(replay.hint)} The fix is unverified.</p>` : ''}
  ${calls ? `<p class="sensitive">${icon('lock')} Private file · Anyone with this report can read the prompts and replies.</p>` : ''}
  ${runs.map(r=>workspace(r,replay,calls,r===active)).join('')}
  <footer>${simulation ? 'Billing simulation · The second run deliberately requests an ineligible refund.' :
    'Tool calls show model requests. Check your app for actual writes.'}
    ${replay ? 'Times and tokens reflect the recording.' : ''}</footer>
</main><script>${script}</script></body></html>`;
}

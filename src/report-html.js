import { readFileSync } from 'node:fs';
import { icon, ribbons } from './report-art.js';

const read = path => readFileSync(new URL(path, import.meta.url));
const font = (family, file, weight) => {
  const license = read('../assets/fonts/' + file + '-OFL.txt');
  const data = read('../assets/fonts/' + file + '.woff2').toString('base64');
  return `/* ${license} */
@font-face{font-family:${family};font-weight:${weight};font-display:swap;src:url(data:font/woff2;base64,${data}) format('woff2')}`;
};
export const fonts = [
  font('InstrumentSans', 'instrument-sans', '400 700'),
  font('Inter', 'inter', '100 900'),
  font('PlexMono', 'ibm-plex-mono', '400')
].join('\n');
const styles = fonts + read('./report.css');
const script = read('./report-ui.js');
export const logo = read('../assets/icon.svg');
export const escape = s => String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const labels = { passed: 'Passed', fixed: 'Fixed', regression: 'Regression', existing: 'Existing failure', error: 'Error', review: 'Review' };
const failed = status => ['regression', 'existing', 'error', 'review'].includes(status);

function header(report, files) {
  const date = new Date(report.startedAt);
  const day = date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  // A file:// page cannot reliably download a neighboring file. Embed the
  // exact bytes written by the CLI so a single HTML attachment works offline.
  const download = (name, type, label) =>
    `<a download="${name}" href="data:application/${type};base64,${Buffer.from(files[name]).toString('base64')}">${label}</a>`;
  return `<header>
    <div class="brand">${logo}PromptParity</div><span class="breadcrumb">Migration report</span>
    <time datetime="${report.startedAt}">${icon('clock')}${day} &nbsp;${report.startedAt.slice(11, 16)} UTC</time>
    <button id="theme" class="square interactive" aria-label="Toggle dark mode" title="Toggle dark mode">${icon('moon')}${icon('sun')}</button>
    <details class="export"><summary>${icon('export')}Export${icon('down')}</summary>
      <div>${download('report.json', 'json', 'Report JSON')}${download('junit.xml', 'xml', 'JUnit XML')}
      <button id="print" class="interactive">Print or save PDF</button></div>
    </details>
  </header>`;
}

function overview(report) {
  const s = report.summary;
  const model = side => {
    const names = new Set(report.results.map(r => r[side]?.returned || r[side]?.requested).filter(Boolean));
    return names.size === 1 ? escape([...names][0]) : names.size ? count(names.size, 'model') : 'Skipped';
  };
  const stat = (value, label) => `<span><strong>${value}</strong>${label}</span>`;
  const stats = report.patterns ? [
    stat(s.comparisons, 'Comparisons'), stat(report.patterns.length, 'Patterns'),
    stat(report.results.filter(r => r.patternIds.length).length, 'Affected')
  ] : [
    stat(`${s.passed}<small> / ${s.comparisons}</small>`, 'Passed'),
    stat(s.regressions, s.regressions === 1 ? 'Regression' : 'Regressions'),
    s.existing ? stat(s.existing, s.existing === 1 ? 'Existing failure' : 'Existing failures') : '',
    s.fixes ? stat(s.fixes, s.fixes === 1 ? 'Fix' : 'Fixes') : '',
    s.errors || !(s.existing && s.fixes) ? stat(s.errors, s.errors === 1 ? 'Error' : 'Errors') : ''
  ];
  return `<section class="overview ${s.verdict}">
    <div>
      <h1>${report.verification ? 'Candidate' : 'Migration'} ${s.verdict}<span>.</span></h1>
      <div class="models">
        <span title="Baseline · ${report.modes.baseline}">${icon('model')}<bdi>${model('baseline')}</bdi></span>
        ${icon('right')}
        <span title="Candidate · ${report.modes.candidate}">${icon('model')}<bdi>${model('candidate')}</bdi></span>
      </div>
      <div class="stats">${stats.join('')}</div>
    </div>
    ${ribbons()}
  </section>`;
}

function reviewPanel(patterns, digest) {
  if (!patterns) return '';
  if (!patterns.length) return '<p class="no-changes">No differences detected in the recorded comparisons.</p>';
  return `<section class="patterns" data-report="${digest}">
    <div class="review-heading"><h2>Changes by pattern</h2><button id="save" class="interactive">${icon('export')}Save decisions</button></div>
    ${patterns.map((p,i) => `<div class="pattern ${p.kind}" data-id="${p.id}" data-decision="${p.decision ?? ''}">
      <button class="pick" aria-pressed="${i === 0}">
        <span>${p.category}</span><strong>${escape(p.label)}</strong>
        <code>${p.count}</code>
      </button>
      <div class="choices interactive"><button data-choice="fine">Fine</button><button data-choice="problem">Problem</button></div>
    </div>`).join('')}
    <p class="instructions">Review decisions apply on the next run. Failed checks and API errors still block.</p>
    <p hidden id="import-help">From your project, run <code>npx promptparity review --import PATH_TO_DOWNLOAD</code> to use these decisions in CI.</p>
  </section>`;
}

function verification(data) {
  if (!data) return '';
  const isolated = data.runs.flatMap(r => r.isolation?.calls ?? []);
  const state = result => `<td class="${result?.outcome === 'passed' ? 'passed' : 'regression'}">${result?.outcome ?? 'skipped'}</td>`;
  return `<section class="verification">
    <h2>${data.label ? escape(data.label) : 'App command'} · ${data.afterSha256 ? 'revised run ' : ''}${data.verdict}</h2>
    ${isolated.length ? `<p>Reproduced with <code>${escape(isolated.join(', '))}</code>. Restoring the baseline passed.</p>` : ''}
    <table><thead><tr><th>Trial</th><th>Baseline</th><th>Candidate</th>${data.afterSha256 ? '<th>Revised</th>' : ''}</tr></thead>
    <tbody>${data.runs.map(r => `<tr><td>${r.trial}</td>${state(r.baseline)}${state(r.candidate)}${data.afterSha256 ? state(r.after) : ''}</tr>`).join('')}</tbody></table>
  </section>`;
}

function controls(s, patterns) {
  const filters = patterns ? [] : [
    ['all', 'All results', 'All', s.comparisons], ['issue', 'Needs attention', 'Issues', s.blocked + s.errors],
    ['changed', 'Output changed', 'Changed', s.changed], ['passed', 'Passed', 'Passed', s.passed]
  ];
  return `<div class="controls interactive">
    ${patterns ? '<button id="all-patterns">Show all changes</button>' : ''}
    <div role="group" aria-label="Filter results" class="filters">
      ${filters.map(([key, title, short, n]) => `<button data-filter="${key}" aria-pressed="${key === 'all'}">
        <span class="wide">${title}</span><span class="short">${short}</span><span class="count">${n}</span></button>`).join('')}
    </div>
    <label class="search">${icon('search')}<input type="search" placeholder="Search cases" aria-label="Search cases"><kbd>/</kbd></label>
    <button id="expand">${icon('expand')}${icon('collapse')}<span>Expand all</span></button>
  </div>
  <p id="empty" hidden>No matching results. <button>Reset filters</button></p>`;
}

function formatOutput(output) {
  const { content, tools, refusal, finish } = output;
  if (tools.length && content === null && refusal === null && finish === 'tool_calls') {
    const value = tools.length === 1 ? tools[0] : tools;
    return { type: tools.length === 1 ? 'Tool call' : 'Tool calls', text: JSON.stringify(value, null, 2) };
  }
  if (finish === 'length' && !tools.length && refusal === null && content) {
    const text = content.text ?? JSON.stringify(content.json, null, 2);
    return { type: 'Cut off at the token limit', text };
  }
  if (tools.length || refusal !== null || finish !== 'stop') {
    return { type: 'Response', text: JSON.stringify(output, null, 2) };
  }
  if (content?.text !== undefined) return { type: 'Text', text: content.text };
  return { type: 'JSON', text: JSON.stringify(content?.json, null, 2) };
}

// When both responses have the same line count, highlight the changed
// section of each line. Keep differently shaped outputs side by side.
function lineDiff(line, other) {
  if (line === other) return escape(line);
  let start = 0, end = 0;
  const limit = Math.min(line.length, other.length);
  while (start < limit && line[start] === other[start]) start++;
  while (end < limit - start && line.at(-end - 1) === other.at(-end - 1)) end++;
  // Include entire words and never split surrogate pairs.
  while (start && /[\p{L}\p{N}\p{Cs}_]/u.test(line[start - 1])) start--;
  while (end && /[\p{L}\p{N}\p{Cs}_]/u.test(line.at(-end))) end--;
  return escape(line.slice(0, start)) + '<mark>' + escape(line.slice(start, line.length - end)) +
    '</mark>' + escape(line.slice(line.length - end));
}

function output(data, other, changed) {
  const lines = data.text.split('\n');
  const before = changed && other?.type === data.type ? other.text.split('\n') : null;
  const code = lines.map((line, i) => {
    const differs = before?.length === lines.length && line !== before[i];
    return `<span class="line${differs ? ' edited' : ''}">${differs ? lineDiff(line, before[i]) : escape(line)}</span>`;
  }).join('\n');
  return `<pre><code>${code}</code></pre>`;
}

function side(result, key, title, formatted, other) {
  const data = result[key];
  const info = data && [data.mode === 'live' ? 'Live' : 'Recorded', formatted?.type,
    data.httpStatus && data.error !== `HTTP ${data.httpStatus}` && `HTTP ${data.httpStatus}`,
    data.latencyMs != null && `${data.latencyMs} ms`, data.tokens != null && count(data.tokens, 'token')];
  const name = data?.returned ?? data?.requested;
  const route = data?.requested && data.returned && data.requested !== name ? escape(data.requested) + ' → ' : '';
  let content = '';
  if (!data) content = '<p>Skipped because the baseline failed.</p>';
  else if (data.error) content = `<p class="error">${escape(data.error)}</p>`;
  else if (formatted) content = output(formatted, other, result.changed);

  const pass = result.checks.every(c => c[key]);
  return `<div class="side ${key} ${pass ? 'ok' : 'fail'}">
    <div class="side-head${route || name?.length > 28 ? ' long' : ''}">
      <h3>${title}</h3>${name ? `<code>${route}${escape(name)}</code>` : ''}
      ${result.checks.length ? `<span class="outcome">${pass ? icon('pass') + 'Pass' : icon('fail') + 'Fail'}</span>` : ''}
      ${data?.output ? `<button class="copy square interactive" aria-label="Copy ${key} output" title="Copy output">${icon('copy')}${icon('pass')}</button>` : ''}
    </div>
    ${content}
    ${data ? `<div class="side-meta"><span>${info.filter(Boolean).join(' · ')}</span>
       ${data.outputSha256 ? `<details class="digest"><summary title="Output SHA-256">SHA-256 ${icon('down')}</summary><code>${data.outputSha256}</code></details>` : ''}
    </div>` : ''}
  </div>`;
}

function checks(result, includeOutputs) {
  if (!result.checks.length) return '';
  const mark = passed => passed ? '<span class="passed">Pass</span>' : '<span class="regression">Fail</span>';
  const rows = result.checks.map(c => `<tr>
    <td>${escape(c.label)}${c.label !== c.type ? ` <code>${c.type}</code>` : ''}</td>
    <td>${mark(c.baseline)}</td><td>${mark(c.candidate)}</td><td class="${c.status}">${labels[c.status]}</td></tr>`);
  return `<details class="checks" ${includeOutputs ? '' : 'open'}>
    <summary>${icon('list')}${result.checks.filter(c => c.candidate).length} of ${result.checks.length} checks passed${icon('down')}</summary>
    <table><thead><tr><th>Requirement</th><th>Baseline</th><th>Candidate</th><th>Result</th></tr></thead>
    <tbody>${rows.join('')}</tbody></table>
  </details>`;
}

function row(r, report, index) {
  const baseline = r.baseline.output && formatOutput(r.baseline.output);
  const candidate = r.candidate?.output && formatOutput(r.candidate.output);
  const check = r.checks.find(c => !c.candidate) ?? r.checks.find(c => c.type !== 'complete');
  const title = !report.patterns && check && check.label !== check.type ? check.label : r.id;
  const id = title !== r.id ? r.id : null;
  const meta = [id, report.repeat > 1 && `trial ${r.trial}`, !report.patterns && check?.type].filter(Boolean).join(' · ');
  const issue = failed(r.status);
  const glyph = r.status === 'error' ? 'error' : issue ? 'fail' : 'pass';
  return `<details class="case" data-patterns="${r.patternIds?.join(' ') ?? ''}" data-issue="${issue}" data-changed="${r.changed}" data-passed="${!issue}" ${index === 0 ? 'open' : ''}>
    <summary>
      <span class="status-icon ${r.status}">${icon(glyph)}</span>
      <span class="heading"><strong>${escape(title)}</strong>${meta ? `<code>${escape(meta)}</code>` : ''}</span>
      <span class="status ${r.status}">${labels[r.status]}</span>${icon('down')}
    </summary>
    <div class="body">
      <div class="pair">${side(r, 'baseline', 'Baseline', baseline, candidate)}${side(r, 'candidate', 'Candidate', candidate, baseline)}</div>
      ${r.checks.length ? `<div class="case-info">
        ${checks(r, report.includeOutputs)}
        <span>${icon('diff')}Output ${r.changed ? 'changed' : 'matched'}</span>
      </div>` : ''}
    </div>
  </details>`;
}

function footer(report, digest) {
  const { modes, summary: s } = report;
  const details = {
    Started: report.startedAt, Finished: report.finishedAt, Baseline: modes.baseline, Candidate: modes.candidate,
    Cases: report.cases, 'Trials per case': report.repeat, 'Blocked comparisons': s.blocked,
    Commit: report.commit ?? 'Local run', 'Suite SHA-256': report.suiteSha256, 'Report SHA-256': digest
  };
  return `<footer>
    <details class="metadata"><summary>${icon('file')}Run details${icon('down')}</summary>
    <dl>${Object.entries(details).map(([key, value]) => `<dt>${key}</dt><dd>${escape(value)}</dd>`).join('')}</dl></details>
    <span>${report.includeOutputs ? 'Includes model outputs. Review before sharing.' : 'Prompts and outputs omitted.'}</span>
    <code>PromptParity v${report.toolVersion}</code>
  </footer>`;
}

export function html(report, digest, files) {
  const ranks = new Map(report.patterns?.map((p,i) => [p.id, i]));
  const rank = r => Math.min(...r.patternIds.map(id => ranks.get(id)));
  const results = report.patterns ? report.results.filter(r => r.patternIds.length).sort((a,b) => rank(a) - rank(b))
    : [...report.results].sort((a, b) => Number(failed(b.status)) - Number(failed(a.status)));
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; font-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>Migration ${report.summary.verdict} · PromptParity</title>
<style>${styles}</style><noscript><style>.interactive{display:none!important}</style></noscript></head>
<body><main>
${header(report, files)}
${overview(report)}
<section aria-label="Comparison results">
${verification(report.verification)}
${reviewPanel(report.patterns, digest)}
<div ${results.length ? '' : 'hidden'}>${controls(report.summary, report.patterns)}</div>
${results.map((r, index) => row(r, report, index)).join('\n')}
</section>
${footer(report, digest)}
</main><div id="notice" role="status"></div>
<script>${script}</script></body></html>`;
}

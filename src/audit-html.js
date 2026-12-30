import { readFileSync } from 'node:fs';
import { escape, fonts, logo } from './report-html.js';
import { guidance } from './audit.js';

const styles = readFileSync(new URL('./audit.css', import.meta.url), 'utf8');
const rows = list => list.length ? 'Row' + (list.length > 1 ? 's ' : ' ') + list.join(', ') : 'No row';
const label = word => word[0].toUpperCase() + word.slice(1);

function item({ action, key, status, intentRows, receipts, conflicts }) {
  const records = receipts.map(r => `<code>${escape(r.id)}</code>`).join(' ');
  return `<details data-status="${status}">
    <summary>
      <span class="status">${label(status)}</span>
      <span class="key"><code>${escape(key)}</code><small>${escape(action)}</small></span>
      <span class="ids">${records || 'No receipt'}</span><span class="toggle" aria-hidden="true"></span>
    </summary>
    <section>
      <strong>${guidance[status]}</strong>
      ${conflicts.map(c => `<p>${c}</p>`).join('')}
      <dl><dt>Intent</dt><dd>${rows(intentRows)}</dd>
      ${receipts.map(r => `<dt><code>${escape(r.id)}</code></dt><dd>${rows(r.rows)}
        ${r.differences.length ? '<br>Fields that differ · ' + escape(r.differences.join(', ')) : ''}</dd>`).join('')}</dl>
    </section>
  </details>`;
}

export function auditHtml({ summary: s, results, sources, compare }) {
  const fields = Object.entries(compare).map(([a, b]) => escape(a) + ' → ' + escape(b));
  const options = Object.keys(guidance).filter(k => s[k]).map(k =>
    `<option value="${k}">${label(k)} (${s[k]})</option>`).join('');
  const title = s.issues ? `${s.issues} ${s.issues === 1 ? 'action needs' : 'actions need'} review` : 'All actions matched';
  return `<!doctype html>
<!-- PromptParity action audit -->
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; font-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>${title} · PromptParity</title><style>${fonts}${styles}</style></head>
<body><main>
<header>${logo}PromptParity <span>Action audit</span></header>
<div class="intro">
<p>${sources.intents.selected} of ${sources.intents.rows} intent rows &nbsp; / &nbsp; ${sources.receipts.selected} of ${sources.receipts.rows} receipt rows</p>
<h1>${title}<b class="${s.verdict}">.</b></h1>
<p>${s.matched} of ${s.actions} actions matched exactly one record. ${s.issues ? 'Verify unresolved actions before retrying.' : ''}</p>
</div>
<div class="tools">
<select aria-label="Filter by result"><option value="all">All actions (${s.actions})</option>
${s.issues ? `<option value="review" selected>For review (${s.issues})</option>` : ''}${options}</select>
<input aria-label="Find an action, key or record" placeholder="Search actions, keys, IDs" type="search">
</div>
<div class="columns"><span>Result</span><span>Key / action</span><span>Backend record</span></div>
${results.map(item).join('')}
<p id="empty" hidden>No actions match these filters.</p>
<footer>${fields.length ? 'Compared fields · ' + fields.join(' · ') : 'Checked record IDs and counts only.'}<br>
Each key identifies one intended action. Repeated observations of the same record count once.</footer>
</main>
<script>
const filter = document.querySelector('select');
const query = document.querySelector('input');
const list = Array.from(document.querySelectorAll('details'));
function update() {
  let count = 0;
  const term = query.value.trim().toLowerCase();
  for (const row of list) {
    const status = row.dataset.status;
    const include = filter.value === 'all' || filter.value === status || (filter.value === 'review' && status !== 'matched');
    row.hidden = !include || !row.querySelector('summary').textContent.toLowerCase().includes(term);
    if (!row.hidden) count++;
  }
  document.getElementById('empty').hidden = count !== 0;
}
filter.onchange = query.oninput = update;
update();
</script></body></html>`;
}

// Inlined in the offline report. All report data is rendered as escaped HTML.
const $ = selector => document.querySelector(selector);
const rows = Array.from(document.querySelectorAll('.case'));
const search = $('input[type=search]');
const expand = $('#expand');
const filters = document.querySelectorAll('[data-filter]');
const menu = $('.export');
const notice = $('#notice');
let filter = 'all', pattern, timer;
const groups = [...document.querySelectorAll('.pattern')];

function updateExpand() {
  const visible = rows.filter(row => !row.hidden);
  const expanded = visible.every(row => row.open);
  expand.disabled = visible.length === 0;
  expand.classList.toggle('expanded', expanded && !expand.disabled);
  expand.querySelector('span').textContent = expanded && !expand.disabled ? 'Collapse all' : 'Expand all';
}

function updateResults() {
  const query = search.value.trim().toLowerCase();
  for (const button of filters) button.setAttribute('aria-pressed', button.dataset.filter === filter);
  for (const row of rows) {
    row.hidden = (pattern && !row.dataset.patterns.split(' ').includes(pattern))
      || (filter !== 'all' && row.dataset[filter] !== 'true')
      || !row.querySelector('summary').textContent.toLowerCase().includes(query);
  }
  const first = rows.find(row => !row.hidden);
  $('#empty').hidden = !!first;
  if (first && !rows.some(row => row.open && !row.hidden)) first.open = true;
  updateExpand();
}

for (const button of filters) button.onclick = () => {
  filter = button.dataset.filter;
  updateResults();
};
search.oninput = updateResults;
$('#empty button').onclick = () => {
  filter = 'all';
  pattern = undefined;
  for (const group of groups) group.querySelector('.pick').setAttribute('aria-pressed', false);
  search.value = '';
  updateResults();
  search.focus();
};
// Batch toggle events when a large suite is expanded or printed.
let frame;
for (const row of rows) row.ontoggle = () => {
  cancelAnimationFrame(frame);
  frame = requestAnimationFrame(updateExpand);
};
expand.onclick = () => {
  const open = !expand.classList.contains('expanded');
  for (const row of rows) if (!row.hidden) row.open = open;
};
updateExpand();

const theme = $('#theme');
function setTheme(dark) {
  document.documentElement.classList.toggle('dark', dark);
  theme.setAttribute('aria-pressed', dark);
}
setTheme(matchMedia('(prefers-color-scheme: dark)').matches);
theme.onclick = () => setTheme(theme.getAttribute('aria-pressed') !== 'true');

document.addEventListener('click', event => {
  if (!menu.contains(event.target) || event.target.closest('a,button')) menu.open = false;
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && menu.open) {
    menu.open = false;
    menu.querySelector('summary').focus();
  }
  if (event.key === '/' && event.target !== search && !event.ctrlKey && !event.metaKey && !event.altKey) {
    event.preventDefault();
    search.focus();
  }
});

for (const button of document.querySelectorAll('.copy')) button.onclick = async () => {
  const code = button.closest('.side').querySelector('pre');
  try {
    await navigator.clipboard.writeText(code.textContent);
    button.classList.add('copied');
    setTimeout(() => button.classList.remove('copied'), 1500);
    notice.textContent = 'Output copied';
  } catch {
    getSelection().selectAllChildren(code);
    notice.textContent = 'Output selected. Use your copy shortcut.';
  }
  clearTimeout(timer);
  timer = setTimeout(() => notice.textContent = '', 1800);
};

let closed = [];
$('#print').onclick = () => {
  menu.open = false;
  window.print();
};
window.onbeforeprint = () => {
  closed = Array.from(document.querySelectorAll('details:not([open], .export)'));
  for (const item of closed) item.open = true;
};
window.onafterprint = () => {
  for (const item of closed) item.open = false;
};

if (groups.length) {
  const storage = 'promptparity:' + $('.patterns').dataset.report;
  let drafts = {};
  try { drafts = JSON.parse(localStorage.getItem(storage)) ?? {}; } catch { /* storage is optional */ }
  function select(id) {
    pattern = id;
    for (const group of groups) group.querySelector('.pick').setAttribute('aria-pressed', group.dataset.id === id);
    search.value = '';
    updateResults();
  }
  for (const group of groups) {
    const id = group.dataset.id;
    const pick = group.querySelector('.pick');
    pick.onclick = () => select(id);
    function show(value) {
      group.dataset.decision = value;
      for (const button of group.querySelectorAll('[data-choice]')) {
        button.setAttribute('aria-pressed', button.dataset.choice === value);
      }
    }
    show(drafts[id] ?? group.dataset.decision);
    for (const button of group.querySelectorAll('[data-choice]')) button.onclick = () => {
      const choice = button.dataset.choice;
      drafts[id] = group.dataset.decision === choice ? '' : choice;
      show(drafts[id]);
      try { localStorage.setItem(storage, JSON.stringify(drafts)); } catch { /* allow download */ }
      $('#import-help').hidden = false;
    };
  }
  $('#all-patterns').onclick = () => select();
  $('#save').onclick = () => {
    const decisions = {};
    for (const { dataset } of groups) if (dataset.decision) decisions[dataset.id] = dataset.decision;
    const link = document.createElement('a');
    link.download = 'promptparity.decisions.json';
    link.href = 'data:application/json;charset=utf-8,' + encodeURIComponent(JSON.stringify({ version: 1, decisions }, null, 2));
    link.click();
    $('#import-help').hidden = false;
  };
  select(groups.find(g => !g.dataset.decision)?.dataset.id ?? groups[0].dataset.id);
}

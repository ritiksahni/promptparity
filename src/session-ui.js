// Inline in the offline report. Keep recorded values in the escaped HTML.
const all = (selector, parent = document) => [...parent.querySelectorAll(selector)];
const one = (selector, parent = document) => parent.querySelector(selector);
const menu = one('.command');
const input = one('#cmd');
const copy = one('[data-copy]',menu);
const picker = one('.picker');
let active = one('article:not([hidden])');
const rows = () => all('.call:not([hidden])', active);
const current = () => one('.call[aria-pressed=true]', active);
const mobile = () => matchMedia('(max-width: 680px)').matches;
function close(except) {
  for (const pop of all('.pop[open]')) if(pop !== except) pop.open = false;
}
document.addEventListener('click',event => close(event.target.closest('.pop')));
for (const pop of all('.pop')) pop.ontoggle = () => {
  if (pop.open) {
    close(pop);
    if(pop === menu) input.focus();
  }
};

function filter(reset) {
  const search = one('.find input', active);
  if (!search) return;
  if(reset) search.value = '';
  const query = search.value.trim().toLowerCase();
  for (const row of all('.call',active)) {
    row.hidden = ![row.title, row.textContent].join(' ').toLowerCase().includes(query);
  }
  one('.calls p',active).hidden = !!rows().length;
  arrows();
}
function arrows() {
  const visible = rows();
  const index = visible.indexOf(current());
  const [prev,next] = all('.arrows button',active);
  prev.disabled = index <= 0;
  next.disabled = index === visible.length - 1;
}
function select(row, action) {
  if (!row) return;
  const n = row.dataset.step;
  for(const item of all('.call',active)) item.setAttribute('aria-pressed',item === row);
  for(const pane of all('.inspection',active)) pane.hidden = pane.dataset.step !== n;
  for(const segment of all('[data-jump]')) segment.classList.toggle('selected',segment.dataset.jump === n);
  arrows();
  if (action === 'keyboard') row.focus({preventScroll:true});
  const box = one('.calls',active);
  const top = row.offsetTop;
  if (top < box.scrollTop || top + row.offsetHeight > box.scrollTop + box.clientHeight) {
    box.scrollTop = top - (box.clientHeight - row.offsetHeight)/2;
  }
  if (mobile() && action === 'click') one('.inspector',active).scrollIntoView({block:'nearest'});
}
function move(delta, action) {
  const visible = rows();
  select(visible[visible.indexOf(current()) + delta], action);
}
for (const article of all('article')) {
  if(!one('.call',article)) continue;
  for(const row of all('.call',article)) row.onclick = () => select(row, 'click');
  const search = one('.find input',article);
  search.oninput = () => filter(false);
  search.onkeydown = event => {
    if (['Enter','ArrowDown'].includes(event.key)) {
      event.preventDefault();
      select(rows()[0],'keyboard');
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      filter(true);
      current().focus();
    }
  };
  const [prev,next] = all('.arrows button',article);
  prev.onclick = () => move(-1);
  next.onclick = () => move(1);
}
for(const button of all('[data-jump]')) button.onclick = () => {
  filter(true);
  select(one('.call[data-step="'+button.dataset.jump+'"]',active),'click');
};
function command() {
  const prefix = 'npx promptparity replay ' + active.id + ' -- ';
  copy.dataset.copy = prefix + input.value.trim();
  one('code',menu).textContent = copy.dataset.copy;
  one('span',copy).textContent = input.value.trim() ? 'Copy command' : 'Copy prefix';
}
input.oninput = command;
function show(article) {
  active.hidden = true;
  active = article;
  active.hidden = false;
  if (picker) {
    one('summary code',picker).textContent = active.id;
    for (const item of all('[data-run]')) item.setAttribute('aria-pressed',item.dataset.run === active.id);
  }
  menu.hidden = !!one('.notice',active);
  close();
  command();
  select(current());
}
for (const button of all('[data-run]')) button.onclick = () => {
  show(document.getElementById(button.dataset.run));
  if (picker.contains(button)) one('summary',picker).focus();
};
if(picker) {
  const hide = one('input',picker);
  hide.onchange = () => {
    for(const button of all('.passed[data-run]',picker)) button.hidden = hide.checked;
    one('.options p',picker).hidden = !!one('[data-run]:not([hidden])',picker);
  };
}
document.addEventListener('keydown',event => {
  if (event.ctrlKey || event.altKey || event.metaKey || event.defaultPrevented) return;
  if (event.key === 'Escape' && one('.pop[open]')) {
    one('.pop[open] summary').focus();
    close();
    return;
  }
  if (event.target.matches('input,textarea') || one('.pop[open]') || !current()) return;
  if (event.key === '/') {
    event.preventDefault();
    one('.find input',active).focus();
  }
  if (event.target.matches('.call') && ['ArrowDown','ArrowUp'].includes(event.key)) {
    event.preventDefault();
    move(event.key === 'ArrowDown' ? 1 : -1, 'keyboard');
  }
});
for (const button of all('[data-copy]')) {
  const text = one('span',button);
  const original = text.textContent;
  let timer;
  button.onclick = async () => {
    try {
      await navigator.clipboard.writeText(button.dataset.copy);
      text.textContent = 'Copied';
      clearTimeout(timer);
      timer = setTimeout(() => {
        if(button === copy) command();
        else text.textContent = original;
      },1400);
    } catch { window.prompt('Copy command', button.dataset.copy); }
  };
}
show(active);

// What a developer sees while the runs happen. Terminal text only. App output
// can be private, so nothing here is written to a recording or report.
const width = 10;
const marks = { passed: ['●', 32], failed: ['✗', 31], incomplete: ['!', 33], running: ['○', 0], waiting: ['·', 2] };

export function paint(text, code, stream = process.stderr) {
  return stream.isTTY && !process.env.NO_COLOR && code ? `\x1b[${code}m${text}\x1b[0m` : text;
}

export function grid(total, stream = process.stderr) {
  const cells = Array(total).fill('waiting');
  const rows = Math.ceil(total / width);
  // Moving the cursor only works while the whole grid fits on screen.
  const live = stream.isTTY && rows + 3 < (stream.rows ?? 24);
  let drawn = false;
  function draw() {
    if (!live) return;
    const lines = [];
    for (let i = 0; i < total; i += width) {
      lines.push('  ' + cells.slice(i, i + width).map(c => paint(...marks[c], stream)).join(' '));
    }
    stream.write((drawn ? `\x1b[${rows}A` : '\n') + lines.map(l => '\x1b[2K' + l + '\n').join(''));
    drawn = true;
  }
  draw();
  return { live, set(index, state) { cells[index] = state; draw(); } };
}

// Pick the line of app output that best explains a failure.
export function reason(output) {
  const clean = text => text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').split(/[\r\n]+/)
    .map(l => l.replace(/[\x00-\x1f\x7f-\x9f]/g, ' ').trim())
    .filter(l => l && !/^(at |Node\.js v\d|npm (ERR!|error)|[\^~]+$|[{}\]]+$)/.test(l));
  const errors = clean(output.stderr), logs = clean(output.stdout);
  const line = [...errors, ...logs].find(l => /^(Uncaught )?[\w.]*(Error|Exception)\b[^:]*: \S/.test(l)) ??
    errors.at(-1) ?? logs.at(-1);
  return line && (line.length > 110 ? line.slice(0, 107) + '...' : line);
}

export function verdictLines(stats, reasons) {
  const { passed, failed, incomplete } = stats;
  const finished = passed + failed;
  const lines = [];
  if (failed) lines.push(paint(`Failed ${failed} of ${finished} runs.`, '1;31', process.stdout));
  else if (passed) lines.push(paint(`Passed ${finished} of ${finished} runs.`, '1;32', process.stdout));
  if (incomplete) lines.push(`${incomplete} incomplete, not counted.`);
  // Rule of three: the 95% upper bound after n clean runs is about 3/n.
  if (!failed && finished >= 10) lines.push(`It could still fail up to about ${Math.ceil(300 / finished)}% of the time. More runs narrow that down.`);
  const groups = new Map();
  for (const { id, text } of reasons) groups.set(text, [...(groups.get(text) ?? []), id]);
  for (const [text, ids] of [...groups].sort((a, b) => b[1].length - a[1].length).slice(0, 5)) {
    lines.push(`  ${ids.length}×  ${text}  (${ids.slice(0, 3).join(', ')}${ids.length > 3 ? ', …' : ''})`);
  }
  return lines;
}

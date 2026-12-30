import { mkdir, writeFile, readFile, lstat } from 'node:fs/promises';
import { resolve } from 'node:path';

export async function installSkill(target) {
  if (!['codex','claude'].includes(target)) throw new Error('Use skill codex or skill claude in your project directory.');
  const root = target === 'codex' ? '.agents' : '.claude';
  const source = new URL('../' + root + '/skills/promptparity/SKILL.md', import.meta.url);
  const body = await readFile(source);
  let dir = process.cwd();
  for (const part of [root, 'skills', 'promptparity']) {
    dir = resolve(dir, part);
    await mkdir(dir).catch(e => { if (e.code !== 'EEXIST') throw e; });
    if (!(await lstat(dir)).isDirectory()) throw new Error('Expected a project directory at ' + dir);
  }
  const file = resolve(dir, 'SKILL.md');
  await writeFile(file, body, { flag: 'wx' }).catch(e => {
    if (e.code === 'EEXIST') throw new Error('Existing skill preserved at ' + file);
    throw e;
  });
  return { message: 'Installed project skill at ' + file, data: { command: 'skill', target, file } };
}

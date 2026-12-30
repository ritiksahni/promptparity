// Install the real tarball outside the checkout. Never publish or contact a model.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const cwd = mkdtempSync(join(tmpdir(), 'promptparity package '));
try {
  const npm = (...args) => execFileSync('npm', args, { encoding: 'utf8', cwd });
  const [pkg] = JSON.parse(npm('pack', process.cwd(), '--offline', '--ignore-scripts', '--json'));
  for (const file of pkg.files) assert.doesNotMatch(file.path, /(^|\/)(\.env|\.promptparity)(\/|\.|$)|-report\.html$/);
  npm('install','--offline','--no-audit','--no-fund','--ignore-scripts','./'+pkg.filename);
  const command = (...args) => JSON.parse(execFileSync(join(cwd,'node_modules/.bin/promptparity'), ['--json',...args], {
    cwd, env:{PATH:process.env.PATH}, encoding:'utf8', stdio:['ignore','pipe','pipe']
  }));
  assert.equal(command('--version').version,pkg.version);
  const demo = command('demo');
  assert.equal(demo.fixed.outcome,'now-passing');
  const id = command('list','--status','failed').runs[0].id;
  assert.equal(id,demo.id);
  assert.equal(command('inspect',id).run.calls,8);
  const proof = command('replay',id,'--',process.execPath,'node_modules/promptparity/examples/billing/agent.js','--queue','--check-policy');
  assert.equal(proof.summary.matched,8);
  assert.equal(proof.summary.providerCalls,0);
  for (const target of ['codex','claude']) assert.equal(command('skill',target).target,target);
  console.log(pkg.filename, 'installed offline. Demo, history, inspection, fixed replay and both skills passed.');
} finally {
  rmSync(cwd,{recursive:true,force:true});
}

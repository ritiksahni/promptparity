// Validate the grader independently of any model. Never called by agent.js.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {workspace} from './workspace.js';

const box=workspace();
try {
  const initial=box.tool('test',{file:'all'});
  console.log('Before the new tests:',initial.output.split('\n').at(-1));
  assert.equal(initial.exit,0);
  assert.match(initial.output,/1283 passed/);
  const failed=box.grade();
  console.log('With regression tests:',failed.output.split('\n').at(-1));
  assert.equal(failed.exit,1);
  assert.match(failed.output,/2 failed, 1283 passed/);
  assert.match(failed.output,/FAILED tests\/test_context.py::test_with_resource_exception/);
  assert.match(failed.output,/FAILED tests\/test_context.py::test_with_resource_nested_exception/);
  const file='src/click/core.py';
  const source=dir=>readFileSync('.promptparity/coding/'+dir+'/'+file,'utf8');
  assert.equal(box.tool('replace',{file,before:source('base'),after:source('reference')}),'Edited '+file);
  assert.ok(box.patch().startsWith('--- a/'+file));
  const fixed=box.grade();
  console.log('Upstream fix:',fixed.output.split('\n').at(-1));
  assert.equal(fixed.exit,0);
  assert.match(fixed.output,/1285 passed/);
} finally { box.close(); }

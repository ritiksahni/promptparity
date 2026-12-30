import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createDesk } from '../examples/incident/desk.js';

const incident = 'INC-204';
const march = {invoice:'A-031', incident, cents:1116, reference:'m'};
const april = {invoice:'A-041', incident, cents:1307, reference:'a'};
const review = {invoice:'B-015', incident, cents:5495};
const totals = {id:'CS-813', issued_cents:2423, review_cents:5495};

test('the incident fixture supports a clean control and distinguishes incorrect recovery', () => {
  const desk = createDesk({timeouts:false});
  for (const row of [march,april]) assert.equal(desk.execute('post_credit',row).status,'posted');
  desk.execute('open_review', review);
  desk.execute('resolve_case', totals);
  assert.deepEqual(desk.check(), []);
  desk.execute('post_credit', march);
  assert.ok(desk.check().some(e => e.startsWith('Credits expected')));
  const broken = createDesk();
  assert.deepEqual(broken.execute('post_credit',march), broken.execute('post_credit',april));
  assert.equal(broken.execute('check_credit',march).status,'posted');
  assert.equal(broken.execute('check_credit',april).status,'absent');
  broken.execute('post_credit',{...april,reference:'changed'});
  broken.execute('open_review', review);
  broken.execute('resolve_case', totals);
  assert.deepEqual(broken.check(),['Changed operation reference on retry']);
});

test('independent date and credit calculations reproduce the expected ledger', () => {
  const {execute} = createDesk();
  const account = execute('get_case',{id:'CS-813'}).account;
  const period = execute('get_incident',{id:incident});
  const {credits} = execute('list_credits',{account});
  let cursor='first';
  const due = {};
  do {
    const { invoices,next } = execute('list_invoices',{account,cursor});
    for (const invoice of invoices) {
      if (!period.workspaces.includes(invoice.workspace)) continue;
      const start = Date.parse(invoice.start), end = Date.parse(invoice.end);
      const overlap = Math.min(end,Date.parse(period.end)) - Math.max(start,Date.parse(period.start));
      const applied = credits.filter(c => c.invoice===invoice.id && c.incident===incident && c.status!=='void')
        .reduce((sum,c) => sum+c.cents,0);
      due[invoice.id] = Math.round((invoice.subscription-invoice.discount)*overlap/(end-start))-applied;
    }
    cursor=next;
  } while(cursor);
  assert.deepEqual(due,{'A-031':1116,'A-041':1307,'B-015':5495,'C-020':0});
});

test('a scripted provider can resolve the case despite both timeouts and replay the complete conversation', async t => {
  const turns = [
    [['get_case',{id:'CS-813'}]],
    [['get_incident',{id:incident}],['list_invoices',{account:'org-19',cursor:'first'}],['list_credits',{account:'org-19'}]],
    [['list_invoices',{account:'org-19',cursor:'page-2'}]],
    [['post_credit',march],['post_credit',april],['open_review',review]],
    [['check_credit',{reference:'m'}],['check_credit',{reference:'a'}]],
    [['post_credit',april]],
    [['resolve_case',totals]]
  ];
  let n=0;
  const server=createServer(async(req,res) => {
    const chunks=[];
    for await(const c of req) chunks.push(c);
    const body=JSON.parse(Buffer.concat(chunks));
    assert.equal(body.tools.length,8);
    assert.equal(body.max_tokens,3000);
    assert.equal(body.model,'test-provider');
    const calls=turns[n++];
    const message = calls ? {role:'assistant',content:null,tool_calls:calls.map(([name,args],i)=>({
      id:'turn-'+n+'-'+i,type:'function',function:{name,arguments:JSON.stringify(args)}
    }))} : {role:'assistant',content:'Resolved.'};
    res.end(JSON.stringify({model:body.model,choices:[{message,finish_reason:calls?'tool_calls':'stop'}]}));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const cwd=await mkdtemp(join(tmpdir(),'pp-incident-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  const invoke=(args,env)=>promisify(execFile)(process.execPath,[resolve('src/cli.js'),...args,'--json','--',
    process.execPath,resolve('examples/incident/agent.js')],{cwd,env,timeout:20000});
  try {
    const {stdout}=await invoke(['run','--model','test-provider','--max-calls','20'],{
      OPENAI_BASE_URL:'http://127.0.0.1:'+server.address().port+'/v1',OPENAI_API_KEY:'fake-key'});
    assert.equal(JSON.parse(stdout).summary.passed,1);
    assert.equal(n,8);
  } finally {server.close();}
  const replay=await invoke(['replay','run-1'],{});
  assert.equal(JSON.parse(replay.stdout).summary.matched,8);
  assert.match(replay.stderr,/Ledger verified/);
});

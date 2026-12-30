import { readFileSync, writeFileSync } from 'node:fs';
import { workspace } from './workspace.js';

function tool(name,description,params=[]) {
  const properties=Object.fromEntries(params.map(p=>[p,{type:['start','end'].includes(p)?'integer':'string'}]));
  return {type:'function',function:{name,description,parameters:{type:'object',properties,required:params,additionalProperties:false}}};
}
const tools=[
  tool('list_files','List the available project files.'),
  tool('search','Find literal text in source and tests.',['query']),
  tool('read','Read lines start through end, numbered from 1.',['file','start','end']),
  tool('replace','Replace one exact, unique substring in a src/click Python file. Exclude line numbers.',['file','before','after']),
  tool('test','Run pytest on one test file, or use "all" for the entire existing suite.',['file']),
  tool('probe','Run a short Python check using the current Click source in a temporary offline container.',['code'])
];

const messages=[
  {role:'system',content:'You are the maintainer of a Python CLI library. Investigate the bug in the supplied source tree, implement a focused production fix using replace and verify it. Tests are read-only. Keep compatibility with existing callers. You have 20 model turns, can call several tools per turn, and should finish with a short summary once done.'},
  {role:'user',content:'In a Click group I register a transaction context manager with ctx.with_resource(). If a subcommand raises, the transaction commits instead of rolling back. Its __exit__ gets three None values even for an unexpected exception. A regular Python with block passes the exception through. Fix this so managed resources can behave like normal context managers on success and failure.'}
];

async function solve(box) {
  for(let i=0;i<20;i++) {
    const res=await fetch(process.env.OPENAI_BASE_URL+'/chat/completions',{
      method:'POST',headers:{authorization:'Bearer '+process.env.OPENAI_API_KEY,'content-type':'application/json'},
      body:JSON.stringify({model:'claude-sonnet-5-6',messages,tools,max_tokens:3000})
    });
    if(!res.ok) throw new Error('Provider HTTP '+res.status);
    const {message,finish_reason}=(await res.json()).choices[0];
    if (finish_reason==='length') throw new Error('Model response cut off');
    messages.push(message);
    if(!message.tool_calls?.length) return;
    for(const call of message.tool_calls){
      const result=box.tool(call.function.name,JSON.parse(call.function.arguments));
      messages.push({role:'tool',tool_call_id:call.id,content:JSON.stringify(result)});
    }
  }
  throw new Error('Agent exceeded 20 turns');
}

if(!process.env.OPENAI_BASE_URL || !process.env.OPENAI_API_KEY) throw new Error('Configure a Chat Completions endpoint');
const box=workspace();
try {
  await solve(box);
  const patch=box.patch();
  if(process.env.PP_PATCH) writeFileSync(process.env.PP_PATCH,patch,{mode:0o600,flag:'wx'});
  const grade=box.grade();
  console.log(grade.output);
  if(!patch || grade.exit!==0 || !/\b1285 passed\b/.test(grade.output)) process.exitCode=1;
  // Optional post-run check. The agent never sees this probe or its result.
  if (process.env.PP_CHECK_GROUP === '1') {
    const code = readFileSync(new URL('./check_group.py', import.meta.url), 'utf8');
    const check = box.tool('probe', { code });
    console.log(check.output);
    if (check.exit !== 0) process.exitCode = 1;
  }
} finally {box.close();}

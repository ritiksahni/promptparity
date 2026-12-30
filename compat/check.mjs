// Exercise installed clients against a loopback provider. No user credentials or model traffic.
import { createServer } from 'node:http';
import { once } from 'node:events';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { resolve } from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
const exec = promisify(execFile);
const cli = resolve('src/cli.js');
const dir = resolve('.promptparity/compat');
const python = dir + '/.venv/bin/python';
const usage = { input_tokens: 2, output_tokens: 1 };
function reply(url, body) {
  const { model } = body;
  const common = { model, id: 'msg_example', usage };
  if (url.startsWith('/v1/messages')) return { ...common, role: 'assistant', type: 'message', stop_reason: 'end_turn',
    content: [{ type: 'text', text: 'OK' }] };
  if (url === '/v1/responses') {
    const tool = body.tools?.find(t => t.name === 'get_weather');
    const first = tool && !JSON.stringify(body.input).includes('function_call_output');
    const item = first ? { type: 'function_call', call_id: 'call_example', name: tool.name, arguments: '{"city":"Tokyo"}' }
      : { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'OK', annotations: [] }] };
    return { ...common, id:'resp_example', object:'response', created_at:1700000000, status:'completed',
      output:[{...item,id:'msg_example',status:'completed'}], usage: {...usage, total_tokens:3}, tools:[], parallel_tool_calls:false, tool_choice:'auto' };
  }
  if (url !== '/v1/chat/completions') throw new Error(url);
  const tool = body.tools?.[0]?.function;
  const message = tool ? { role:'assistant', content:null, tool_calls:[{ id:'call_example', type:'function',
    function:{name:tool.name,arguments:'{"city":"Chicago","country":"USA"}'} }] } : { role:'assistant', content:'OK' };
  return { ...common, object:'chat.completion', created:1700000000, choices:[{index:0,message,finish_reason:tool?'tool_calls':'stop'}],
    usage:{prompt_tokens:2,completion_tokens:1,total_tokens:3} };
}
async function exercise(name, command, count) {
  const cwd = await mkdtemp(resolve(tmpdir(),'pp-client-'));
  let hits = 0;
  const server = createServer(async (req,res) => {
    const chunks = [];
    for await (const part of req) chunks.push(part);
    hits++;
    const body = JSON.parse(Buffer.concat(chunks));
    res.writeHead(200,{'content-type':'application/json'});
    res.end(JSON.stringify(reply(req.url,body)));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  const env = { HOME:cwd, PATH:process.env.PATH, OPENAI_API_KEY:'local-fixture', ANTHROPIC_API_KEY:'local-fixture',
    OPENAI_BASE_URL:base+'/v1', ANTHROPIC_BASE_URL:base, OPENAI_AGENTS_DISABLE_TRACING:'1',
    LOGFIRE_SEND_TO_LOGFIRE:'false', PYDANTIC_AI_MODEL:'openai-chat:gpt-4o', PYTHONDONTWRITEBYTECODE:'1' };
  const invoke = async args => {
    const result = await exec(process.execPath,[cli,...args,'--json','--',...command],{cwd,env,timeout:60000});
    return JSON.parse(result.stdout);
  };
  try {
    const live = await invoke(['run','--max-calls',String(count)]);
    server.close();
    assert.equal(hits,count);
    const replay = await invoke(['replay',live.runs[0].id]);
    assert.equal(replay.summary.providerCalls,0);
    assert.equal(replay.summary.matched,count);
    console.log(name, count, 'calls matched offline');
  } catch (error) {
    console.error(name, error.stderr?.slice(-1100), error.stdout?.slice(-850) ?? error.message);
    process.exitCode = 1;
  } finally {
    if (server.listening) server.close();
    await rm(cwd,{recursive:true,force:true});
  }
}
await exercise('JavaScript SDKs and AI SDK',[process.execPath,dir+'/sdk.mjs'],4);
await exercise('Python SDKs and LangGraph',[python,dir+'/sdk.py'],5);
if (process.argv.includes('--examples')) {
  await exercise('OpenAI Agents weather',[python,dir+'/agents/examples/basic/tools.py'],2);
  await exercise('Pydantic AI structured output',[python,dir+'/pydantic/examples/pydantic_ai_examples/pydantic_model.py'],1);
}

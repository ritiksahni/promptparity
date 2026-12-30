// Click #2447. Only public, pre-fix files are available to the model.
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';

const fixtures = resolve('.promptparity/coding');
const python = 'python@sha256:df5f432ededef71dda688441d1e57f631b2427541ac6cce5cf65da41745d3f76';
const limit = text => text.length > 6500 ? text.slice(0,6500) + '\n[truncated]' : text;
const env = { PATH: process.env.PATH, HOME: process.env.HOME };
const read = file => readFileSync(file, 'utf8');

export function workspace() {
  const base = join(fixtures,'base');
  const dir = mkdtempSync(join(tmpdir(), 'pp-click-'));
  const files = readdirSync(base,{recursive:true,withFileTypes:true})
    .filter(f => f.isFile() && /\.(py|toml)$/.test(f.name))
    .map(f => join(f.parentPath.slice(base.length+1),f.name)).sort();
  cpSync(base,dir,{recursive:true});
  chmodSync(dir,0o755);
  const changed = new Set();

  function test(target, probe) {
    const args = ['run','--rm','--pull=never','--network=none','--read-only','--cap-drop=ALL',
      '--security-opt=no-new-privileges','--pids-limit=64','--memory=512m','--cpus=2','--user=65534:65534',
      '--tmpfs=/tmp:rw,noexec,nosuid,size=64m','-e','HOME=/tmp','-e','PYTHONDONTWRITEBYTECODE=1',
      '-e','PYTHONHASHSEED=0','-e','PYTHONPATH=/app/src:/deps',
      '-v',dir+':/app:ro','-v',join(fixtures,'deps')+':/deps:ro','-w','/app', '-i',python,
      'timeout','25','python', ...(probe ? ['-'] : ['-m','pytest','-p','no:cacheprovider','-q','--tb=short',target])];
    const r=spawnSync('docker',args,{env,input:probe||'',encoding:'utf8',timeout:35000,maxBuffer:1024*1024});
    if (r.error || r.status === null) throw new Error('Test container failed or timed out');
    // Keep replay stable across invocations. Preserve failures and test counts.
    const output=(r.stdout+r.stderr).replace(/ in \d+\.\d+s\s*$/,'').replace(/0x[0-9a-f]{8,}/gi,'0xADDR')
      .replace(/\/tmp\/pytest-of-[^/]+\/pytest-\d+/g,'/tmp/pytest');
    return {exit:r.status,output:limit(output)};
  }

  function tool(name,args) {
    const {file,query,start,end,before,after,code}=args;
    if (name==='list_files') return files;
    if (name==='search' && typeof query==='string' && query) {
      const hits=[];
      for(const path of files) read(join(dir,path)).split('\n').forEach((line,i)=>{
        if(line.includes(query)) hits.push(path+':'+(i+1)+' '+line);
      });
      return limit(hits.join('\n')) || 'No matches';
    }
    if (name==='probe' && typeof code==='string' && code) return test(null,code);
    if (name==='test' && file==='all') return test('tests');
    if (!files.includes(file)) return 'Unknown file. Choose a path from list_files.';
    const path=join(dir,file);
    if (name==='test' && file.startsWith('tests/test_')) return test(file);
    const content=read(path);
    if (name==='read' && Number.isInteger(start) && start>0 && Number.isInteger(end) && end>=start) {
      return limit(content.split('\n').slice(start-1,end).map((line,i)=>(i+start)+' '+line).join('\n'));
    }
    if(name==='replace' && file.startsWith('src/click/') && typeof before==='string' && before && typeof after==='string') {
      if(content.split(before).length!==2) return 'The old text must match exactly once. Read the file and retry.';
      writeFileSync(path,content.replace(before,()=>after));
      changed.add(file);
      return 'Edited '+file;
    }
    return 'Unsupported tool arguments. Only src/click Python files are editable.';
  }

  function patch() {
    return [...changed].sort().map(file=>{
      const r=spawnSync('diff',['-u','--label','a/'+file,'--label','b/'+file,join(base,file),join(dir,file)],{encoding:'utf8',env});
      if (![0,1].includes(r.status)) throw new Error('Could not save patch');
      return r.stdout;
    }).join('');
  }

  // Only the outer grader can install the held-out regression tests.
  function grade() {
    cpSync(join(fixtures,'reference/tests/test_context.py'),join(dir,'tests/test_context.py'));
    return test('tests');
  }
  return { tool, grade, patch, close:()=>rmSync(dir,{recursive:true,force:true}) };
}

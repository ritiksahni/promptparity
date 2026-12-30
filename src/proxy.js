import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
const routes = new Map([['/chat/completions', 'chat'], ['/responses', 'responses'], ['/v1/messages', 'messages']]);
export const limit = 32 * 1024 * 1024;

// The app only gets a capability for this short-lived loopback listener.
// The incoming Host, query string and body never select the upstream host.
export async function withApp(command, handler, { json = false, offline = false, quiet = false, onError = () => {} } = {}) {
  if (!command?.length) throw new Error('Supply an app command after --');
  const token = '/' + randomUUID();
  const jobs = new Set();
  const server = createServer((req, res) => {
    const task = (async () => {
      const match = req.url.match(/^\/([^/]+)\/(openai|anthropic)(\/[^?]*)(\?.*)?$/);
      if (!match || '/' + match[1] !== token || req.headers.origin) {
        res.writeHead(403).end();
        return;
      }
      const [, , provider, path, query = ''] = match;
      const api = routes.get(path);
      const supported = api && (api === 'messages') === (provider === 'anthropic') && req.method === 'POST';
      const chunks = [];
      let bytes = 0;
      for await (const chunk of req) {
        bytes += chunk.length;
        if (bytes > limit) { onError('Request exceeds 32 MiB'); res.writeHead(413).end(); return; }
        chunks.push(chunk);
      }
      const body = Buffer.concat(chunks);
      let request;
      try { request = JSON.parse(body); } catch { /* count as unsupported */ }
      await handler({ req, res, body, request, provider, path, query, api: supported ? api : null });
    })().catch(() => {
      onError('Could not process proxy request');
      if (!res.headersSent) res.writeHead(502).end();
      else res.destroy();
    });
    jobs.add(task);
    task.finally(() => jobs.delete(task));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}${token}`;
  const env = { ...process.env, OPENAI_BASE_URL: url + '/openai', ANTHROPIC_BASE_URL: url + '/anthropic' };
  if (offline) {
    env.OPENAI_API_KEY = env.ANTHROPIC_API_KEY = 'promptparity-offline';
    delete env.ANTHROPIC_AUTH_TOKEN;
  }
  const child = spawn(command[0], command.slice(1), { env,
    stdio: quiet ? ['ignore', 'pipe', 'pipe'] : ['inherit', json ? 2 : 1, 2] });
  // Keep the end of each stream. That is where a failing app explains itself.
  const output = { stdout: '', stderr: '' };
  if (quiet) {
    for (const name of ['stdout', 'stderr']) {
      child[name].setEncoding('utf8').on('data', text => { output[name] = (output[name] + text).slice(-65537); });
      child[name].on('end', () => {
        // Discard any clipped line so a partial credential cannot bypass detection.
        if (output[name].length > 65536) output[name] = output[name].replace(/^[^\n]*\n?/, '');
      });
    }
  }
  const interrupt = () => child.kill('SIGINT');
  const terminate = () => child.kill('SIGTERM');
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', terminate);
  try {
    // 'close' also waits for captured output to finish.
    const [exit, signal] = await once(child, quiet ? 'close' : 'exit');
    return { exit, signal, ...(quiet && { output }) };
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', terminate);
    server.close();
    server.closeAllConnections();
    await Promise.all(jobs);
  }
}

export const hop = new Set(['host', 'connection', 'content-length', 'transfer-encoding', 'keep-alive',
  'upgrade', 'proxy-authorization', 'proxy-authenticate', 'trailer', 'te', 'accept-encoding']);

// A tiny harness for the Vercel functions in api/: calls a (req, res) handler in-process with a fake request and
// collects the response. No server, no network unless the handler itself makes calls.
import { Readable } from 'node:stream';

export async function call(handler, { method = 'POST', headers = {}, body } = {}) {
  const text = body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body);
  const req = Readable.from(text ? [Buffer.from(text)] : []);
  req.method = method;
  req.headers = Object.fromEntries(Object.entries({ 'content-type': 'application/json', ...headers }).map(([k, v]) => [k.toLowerCase(), v]));
  const out = { status: 200, headers: {}, body: '' };
  await new Promise((resolve, reject) => {
    const res = {
      set statusCode(v) { out.status = v; },
      get statusCode() { return out.status; },
      setHeader(k, v) { out.headers[k.toLowerCase()] = v; },
      end(chunk) { if (chunk) out.body += chunk; resolve(); },
    };
    Promise.resolve(handler(req, res)).catch(reject);
  });
  out.json = out.body && /json/.test(out.headers['content-type'] || '') ? JSON.parse(out.body) : undefined;
  return out;
}

/// An MCP client over the harness: rpc(method, params) -> result, tool(name, args) -> parsed JSON (or throws).
export function mcpClient(handler) {
  let id = 0;
  const rpc = async (method, params = {}) => {
    const r = await call(handler, { body: { jsonrpc: '2.0', id: ++id, method, params }, headers: { 'mcp-protocol-version': '2025-06-18' } });
    if (r.json.error) throw Object.assign(new Error(r.json.error.message), { rpc: r.json.error });
    return r.json.result;
  };
  const tool = async (name, args = {}) => {
    const res = await rpc('tools/call', { name, arguments: args });
    if (res.isError) throw Object.assign(new Error(res.content[0].text), { toolError: true });
    return JSON.parse(res.content[0].text);
  };
  return { rpc, tool };
}

import { fail, SESSION_MS } from './store/shared.mjs';

export const sessionCookie = (token, age = SESSION_MS / 1000) =>
  `cq_v2_session=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}`;
export function sessionToken(req) {
  return (
    req.headers.cookie
      ?.split(';')
      .map(x => x.trim())
      .find(x => x.startsWith('cq_v2_session='))
      ?.slice('cq_v2_session='.length) ?? ''
  );
}
export async function readBody(req, limit) {
  if (Number(req.headers['content-length']) > limit) fail(413, '内容过大');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) fail(413, '内容过大');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
export async function readJson(req, limit = 16384) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') fail(415, '请求需为 JSON');
  let value;
  try {
    value = JSON.parse((await readBody(req, limit)).toString());
  } catch (error) {
    if (error.status) throw error;
    fail(400, '内容格式不正确');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(400, '内容格式不正确');
  return value;
}
export function sendJson(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
}

// A handler returns the value to send as JSON with status 200, or reply(status, value) for another
// status. A handler that writes the response itself (a download) returns nothing.
class Reply {
  constructor(status, value) {
    Object.assign(this, { status, value });
  }
}
export const reply = (status, value) => new Reply(status, value);
export function sendResult(res, result) {
  if (res.writableEnded) return;
  if (result instanceof Reply) sendJson(res, result.status, result.value);
  else sendJson(res, 200, result);
}

const PARAMETERS = {
  id: '[a-f0-9-]{36}',
  item: '[a-f0-9-]{36}',
  posting: '[a-f0-9]{64}',
  school: '\\d+',
  track: 'cs|data'
};
// Routes are [method, path, handler, { limit }]; ":name" in a path takes the shapes above, and limit
// names the per-account rate limit charged before the handler runs.
export function router(routes) {
  const table = routes.map(([method, path, handler, options = {}]) => ({
    method,
    pattern: new RegExp('^' + path.replace(/:(\w+)/g, (_match, name) => `(?<${name}>${PARAMETERS[name]})`) + '$'),
    handler,
    limit: options.limit
  }));
  return (method, path) => {
    for (const route of table) {
      const match = route.method === method && route.pattern.exec(path);
      if (match) return { handler: route.handler, limit: route.limit, params: { ...match.groups } };
    }
    return null;
  };
}

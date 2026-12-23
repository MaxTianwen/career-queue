import { workspaceId } from '../../background-services.mjs';
import { readJson, sessionCookie, sessionToken } from '../http.mjs';

const address = req => req.socket.remoteAddress || 'unknown';
async function signIn({ store, req, res }, register) {
  const account = await store.authenticate(await readJson(req), register, address(req));
  const previous = sessionToken(req);
  if (previous) store.logout(previous);
  res.setHeader('Set-Cookie', sessionCookie(account.token));
  return { user: account.user, csrf: account.csrf, expires: account.expires };
}

// Reachable without signing in.
export const publicRoutes = [
  [
    'GET',
    '/api/health',
    ({ root }) => ({
      app: 'career-queue-v2-local',
      stage: 'workspace-preview',
      workspaceId: workspaceId(root),
      ready: true
    })
  ],
  ['GET', '/api/registration', ({ store }) => ({ registrationOpen: store.registrationOpen() })],
  ['POST', '/api/login', context => signIn(context, false)],
  ['POST', '/api/register', context => signIn(context, true)]
];

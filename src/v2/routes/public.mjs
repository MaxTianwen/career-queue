import { workspaceId } from '../../background-services.mjs';
import { readJson, reply, sessionCookie, sessionToken } from '../http.mjs';

const address = req => req.socket.remoteAddress || 'unknown';
async function signIn({ store, req, res }, register) {
  const account = await store.authenticate(await readJson(req), register, address(req));
  const previous = sessionToken(req);
  if (previous) store.logout(previous);
  res.setHeader('Set-Cookie', sessionCookie(account.token));
  return { user: account.user, csrf: account.csrf, expires: account.expires };
}
const complete =
  kind =>
  async ({ emailAccounts, req }) =>
    emailAccounts.complete(await readJson(req), kind, address(req));
const requestCode =
  resend =>
  async ({ emailAccounts, req }) =>
    reply(202, emailAccounts.requestVerification(await readJson(req), address(req), resend));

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
  [
    'GET',
    '/api/registration',
    ({ store, emailAccounts, legacyRegistration }) => ({
      registrationOpen: store.registrationOpen(),
      securityVersion: 1,
      emailVerification: !legacyRegistration,
      emailReady: emailAccounts.ready
    })
  ],
  ['POST', '/api/login', context => signIn(context, false)],
  [
    'POST',
    '/api/register',
    context => (context.legacyRegistration ? signIn(context, true) : requestCode(false)(context))
  ],
  ['POST', '/api/email/resend', requestCode(true)],
  ['POST', '/api/email/verify', complete('verify')],
  ['POST', '/api/password/reset', complete('reset')],
  [
    'POST',
    '/api/password/request',
    async ({ emailAccounts, req }) => reply(202, emailAccounts.requestReset(await readJson(req), address(req)))
  ]
];

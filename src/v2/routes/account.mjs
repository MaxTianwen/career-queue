import { listBackups } from '../auto-backup.mjs';
import { reply, sessionCookie } from '../http.mjs';
import { fail } from '../store/shared.mjs';

// Checks the role before the request body is read.
const admin =
  (handler, { change = false } = {}) =>
  context => {
    context.store.security.admin(context.owner);
    if (change) context.store.security.resource(context.owner, 'admin');
    return handler(context);
  };
const change = handler => admin(handler, { change: true });

export const accountRoutes = [
  [
    'GET',
    '/api/session',
    ({ session }) => ({
      user: { id: session.id, username: session.username, role: session.role },
      csrf: session.csrf,
      expires: session.expires
    })
  ],
  [
    'POST',
    '/api/logout',
    ({ store, token, res }) => {
      store.logout(token);
      res.setHeader('Set-Cookie', sessionCookie('', 0));
      return { ok: true };
    }
  ],
  [
    'POST',
    '/api/account/password',
    async ({ store, token, input, res }) => {
      const result = await store.changePassword(token, await input());
      res.setHeader('Set-Cookie', sessionCookie('', 0));
      return result;
    }
  ],
  [
    'GET',
    '/api/backup',
    async ({ session, backups }) => {
      if (session.role !== 'admin') fail(403, '仅管理员可查看备份');
      const list = backups ? await listBackups(backups) : [];
      return { enabled: Boolean(backups), count: list.length, lastBackup: list[0]?.createdAt ?? null };
    }
  ],
  [
    'PUT',
    '/api/admin/registration',
    async ({ store, owner, input }) => store.setRegistration(owner, (await input()).registrationOpen)
  ],
  ['GET', '/api/admin/invitations', admin(({ store, owner }) => store.security.invitations(owner))],
  [
    'POST',
    '/api/admin/invitations',
    change(async ({ store, owner, input }) => reply(201, store.security.issue(owner, await input())))
  ],
  [
    'POST',
    '/api/admin/invitations/:id/revoke',
    change(async ({ store, owner, params, input }) => store.security.revoke(owner, params.id, await input()))
  ],
  ['GET', '/api/admin/accounts', admin(({ store, owner }) => store.security.users(owner))],
  [
    'PUT',
    '/api/admin/accounts/:id/status',
    change(async ({ store, owner, params, input }) => store.security.status(owner, params.id, await input()))
  ]
];

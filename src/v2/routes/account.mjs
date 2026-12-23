import { listBackups } from '../auto-backup.mjs';
import { sessionCookie } from '../http.mjs';
import { fail } from '../store/shared.mjs';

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
  ]
];

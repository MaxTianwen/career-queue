import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkspaceStore } from '../src/v2/store.mjs';
import { startWorkspace } from '../src/v2/server.mjs';
import { autoBackup, listBackups } from '../src/v2/auto-backup.mjs';
import { backupWorkspace } from '../src/v2/backup.mjs';

const DAY = 24 * 60 * 60 * 1000;

async function workspace() {
  const root = mkdtempSync(join(tmpdir(), 'cq-autobackup-'));
  const database = join(root, 'db.sqlite');
  const store = new WorkspaceStore(database);
  await store.createAdmin({ username: 'backupqa', password: 'Synthetic backup password!' });
  store.close();
  return { root, database, dir: join(root, 'backups') };
}

test('a daily backup is made once, old automatic backups are pruned and manual ones kept', async () => {
  const { database, dir } = await workspace();
  assert.deepEqual(await listBackups(dir), []);
  mkdirSync(join(dir, 'auto-interrupted'), { recursive: true }); // no manifest: ignored
  const first = await autoBackup({ source: database, dir });
  assert.match(first, /^auto-/);
  assert.equal(await autoBackup({ source: database, dir }), null, 'fresh backup is not repeated');
  await backupWorkspace(database, join(dir, 'manual-copy'));
  // Pretend later days by letting `now` run ahead of the manifests.
  for (let day = 1; day <= 3; day++) assert.ok(await autoBackup({ source: database, dir, keep: 2, now: Date.now() + day * DAY + 1 }));
  const backups = await listBackups(dir);
  assert.equal(backups.filter(b => b.auto).length, 2);
  assert.ok(backups.some(b => b.name === 'manual-copy'));
  assert.equal(existsSync(join(dir, first)), false, 'oldest automatic backup removed');
  assert.ok(readdirSync(dir).includes('auto-interrupted'), 'unknown folders are left alone');
});

test('backup status is admin-only and reports the newest backup', async t => {
  const { database, dir } = await workspace();
  const store = new WorkspaceStore(database);
  await store.createAdmin({ username: 'memberqa', password: 'Synthetic backup password!' });
  store.db.prepare("UPDATE users SET role='member' WHERE username='memberqa'").run();
  store.close();
  await autoBackup({ source: database, dir });
  const server = await startWorkspace({ port: 0, database, online: async () => false, backups: dir });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(r => server.close(r));
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const get = async username => {
    const login = await fetch(origin + '/api/login', {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password: 'Synthetic backup password!' })
    });
    const auth = await login.json();
    return fetch(origin + '/api/backup', {
      headers: { Origin: origin, 'X-CQ-CSRF': auth.csrf, Cookie: login.headers.get('set-cookie').split(';')[0] }
    });
  };
  const status = await (await get('backupqa')).json();
  assert.deepEqual([status.enabled, status.count, typeof status.lastBackup], [true, 1, 'string']);
  assert.equal((await get('memberqa')).status, 403);
});

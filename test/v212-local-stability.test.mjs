import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { randomUUID, createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { access, mkdir, readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import * as service from '../src/v2/server.mjs';
import { WorkspaceStore } from '../src/v2/store.mjs';
import { backupWorkspace, restoreWorkspace } from '../src/v2/backup.mjs';
const start = options => service.startWorkspace(options);
const stop = server => new Promise(r => server.close(r));
test('restore closes registration only in restored copy while preserving live and backup policy/data', async t => {
  const folder = resolve('output/test-runs', 'restore-policy-' + randomUUID()),
    source = resolve(folder, 'live/db.sqlite'),
    s = new WorkspaceStore(source);
  t.after(() => s.close());
  const password = 'Synthetic restore policy password!',
    admin = await s.createAdmin({ username: 'operator', password });
  s.setRegistration(admin.id, true);
  const a = await s.authenticate({ username: 'alice', password }, true),
    job = s.saveJob(a.user.id, { company: 'Retain', title: 'Intern', notes: 'Private note' }),
    file = s.saveFile(a.user.id, 'original.pdf', Buffer.from('%PDF-1.7 synthetic original'));
  const backup = resolve(folder, 'backup'),
    restored = resolve(folder, 'restored');
  await backupWorkspace(source, backup);
  const snapshot = await readFile(resolve(backup, 'workspaces.sqlite'));
  await restoreWorkspace(backup, restored);
  const r = new WorkspaceStore(resolve(restored, 'workspaces.sqlite'));
  try {
    assert.equal(r.registrationOpen(), false);
    assert.equal(s.registrationOpen(), true);
    assert.deepEqual(await readFile(resolve(backup, 'workspaces.sqlite')), snapshot);
    assert.equal(r.session(a.token), null);
    assert.equal(r.job(a.user.id, job.id).notes, 'Private note');
    assert.deepEqual(Buffer.from(r.file(a.user.id, file.id).bytes), Buffer.from('%PDF-1.7 synthetic original'));
    assert.equal((await r.authenticate({ username: 'alice', password })).user.id, a.user.id);
  } finally {
    r.close();
  }
});
test('occupied port fails before creating a new database or its parent directory', async t => {
  const existing = createServer((req, res) => res.end('existing instance'));
  existing.listen(0, '127.0.0.1');
  await once(existing, 'listening');
  t.after(() => stop(existing));
  const port = existing.address().port,
    folder = resolve('output/test-runs', 'startup-' + randomUUID()),
    database = resolve(folder, 'new/db.sqlite');
  await assert.rejects(start({ port, database }), { code: 'EADDRINUSE' });
  await assert.rejects(access(resolve(folder, 'new')), { code: 'ENOENT' });
  assert.equal(await (await fetch('http://127.0.0.1:' + port)).text(), 'existing instance');
});
test('occupied port cannot migrate an existing database before reporting collision', async t => {
  const existing = createServer();
  existing.listen(0, '127.0.0.1');
  await once(existing, 'listening');
  t.after(() => stop(existing));
  const folder = resolve('output/test-runs', 'startup-existing-' + randomUUID());
  await mkdir(folder, { recursive: true });
  const database = resolve(folder, 'db.sqlite'),
    db = new DatabaseSync(database);
  db.exec("CREATE TABLE sentinel(value TEXT); INSERT INTO sentinel VALUES ('unchanged')");
  db.close();
  const before = await readFile(database);
  await assert.rejects(start({ port: existing.address().port, database }), { code: 'EADDRINUSE' });
  assert.equal(
    createHash('sha256')
      .update(await readFile(database))
      .digest('hex'),
    createHash('sha256').update(before).digest('hex')
  );
});
test('initialization failure releases the bound port for a safe retry; startup errors stay actionable', async () => {
  const folder = resolve('output/test-runs', 'startup-retry-' + randomUUID());
  await mkdir(folder, { recursive: true });
  const probe = createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = probe.address().port;
  await stop(probe);
  await assert.rejects(start({ port, database: folder }));
  const server = await start({ port, database: resolve(folder, 'valid/db.sqlite') });
  try {
    const response = await fetch('http://127.0.0.1:' + port + '/api/health');
    assert.equal(response.status, 200);
    assert.equal((await response.json()).ready, true);
    const policy = await (await fetch('http://127.0.0.1:' + port + '/api/registration')).json();
    assert.equal(policy.registrationOpen, false);
    assert.equal(policy.emailReady, false);
  } finally {
    await stop(server);
  }
  if (service.startupMessage) {
    assert.match(service.startupMessage({ code: 'EADDRINUSE' }, port), /未打开数据库/);
    assert.match(service.startupMessage({ code: 'SQLITE_CANTOPEN', message: 'sensitive path' }), /数据库/);
    assert.ok(!service.startupMessage({ message: 'sensitive path' }).includes('sensitive path'));
  }
});

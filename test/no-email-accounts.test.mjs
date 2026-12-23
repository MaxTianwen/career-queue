import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { backupWorkspace, restoreWorkspace } from '../src/v2/backup.mjs';
import { workspaceServer } from '../src/v2/server.mjs';
import { WorkspaceStore } from '../src/v2/store.mjs';

const password = 'Synthetic original password 2026!',
  next = 'Synthetic replacement password 2026!';
// The tables versions before 4.11.0 created, with the rows a verified account would have.
const oldTables = `CREATE TABLE pending_signups(id TEXT PRIMARY KEY,username TEXT UNIQUE NOT NULL,email TEXT UNIQUE NOT NULL,expires INTEGER NOT NULL,invitation_id TEXT);
  CREATE TABLE verified_emails(user_id TEXT PRIMARY KEY REFERENCES users(id),email TEXT UNIQUE NOT NULL,verified INTEGER NOT NULL);
  CREATE TABLE account_email_tokens(token_hash TEXT PRIMARY KEY,purpose TEXT NOT NULL CHECK(purpose IN ('verify','reset')),subject TEXT NOT NULL,expires INTEGER NOT NULL,auth_revision INTEGER);`;
const emailTables = store =>
  store.db
    .prepare(
      "SELECT count(*) n FROM sqlite_master WHERE name IN ('pending_signups','verified_emails','account_email_tokens')"
    )
    .get().n;

test('a database from an earlier version keeps its accounts, passwords and data', async t => {
  const folder = resolve('output/test-runs', 'no-email-' + randomUUID()),
    database = resolve(folder, 'db.sqlite');
  const before = new WorkspaceStore(database);
  assert.equal(emailTables(before), 0, 'a new database has no email tables');
  before.db.exec(oldTables);
  const admin = await before.createAdmin({ username: 'operator', password });
  before.db.prepare('INSERT INTO verified_emails VALUES(?,?,?)').run(admin.id, 'operator@example.test', 1);
  const job = before.saveJob(admin.id, { company: 'Retained', title: 'Intern' });
  before.close();

  const store = new WorkspaceStore(database);
  t.after(() => store.close());
  const session = await store.authenticate({ username: 'operator', password });
  assert.equal(session.user.id, admin.id);
  assert.equal(store.job(admin.id, job.id).company, 'Retained');
  await store.changePassword(session.token, { currentPassword: password, newPassword: next, confirmPassword: next });
  await assert.rejects(store.authenticate({ username: 'operator', password }), { status: 401 });
  await store.authenticate({ username: 'operator', password: next });
  await store.resetPassword({ username: 'operator', password });
  const again = await store.authenticate({ username: 'operator', password });
  assert.equal(again.user.role, 'admin');

  const invite = store.security.issue(admin.id, { username: 'alice', confirmed: true, requestId: randomUUID() });
  const alice = await store.authenticate({ username: 'alice', password, invitation: invite.code }, true);
  store.security.status(admin.id, alice.user.id, { confirmed: true, disabled: true, revision: 0 });
  assert.equal(store.session(alice.token), null);
  assert.equal(emailTables(store), 3, 'old tables are left as they are');

  await backupWorkspace(database, resolve(folder, 'backup'));
  await restoreWorkspace(resolve(folder, 'backup'), resolve(folder, 'restored'));
  const restored = new WorkspaceStore(resolve(folder, 'restored', 'workspaces.sqlite'));
  try {
    assert.equal(restored.job(admin.id, job.id).company, 'Retained');
    await restored.authenticate({ username: 'operator', password });
  } finally {
    restored.close();
  }
});

test('registration stays closed by default, an invitation still works and the email addresses are gone', async t => {
  const database = resolve('output/test-runs', 'no-email-' + randomUUID(), 'db.sqlite');
  const store = new WorkspaceStore(database),
    admin = await store.createAdmin({ username: 'operator', password }),
    invite = store.security.issue(admin.id, { username: 'alice', confirmed: true, requestId: randomUUID() });
  store.close();
  const server = workspaceServer({ database, discover: async () => ({ jobs: [], sources: [] }) });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(done => server.close(done)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const post = async (path, value) => {
    const response = await fetch(origin + path, {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify(value)
    });
    return { status: response.status, data: await response.json(), cookie: response.headers.get('set-cookie') };
  };
  assert.deepEqual(await (await fetch(origin + '/api/registration')).json(), { registrationOpen: false });
  const refused = await post('/api/register', { username: 'mallory', password });
  assert.equal(refused.status, 403);
  assert.equal(refused.cookie, null);
  assert.equal((await post('/api/register', { username: 'mallory', password, invitation: invite.code })).status, 403);
  const joined = await post('/api/register', { username: 'alice', password, invitation: invite.code });
  assert.equal(joined.status, 200);
  assert.equal(joined.data.user.role, 'member');
  assert.equal((await post('/api/login', { username: 'operator', password })).data.user.role, 'admin');
  for (const path of ['/api/email/resend', '/api/email/verify', '/api/password/request', '/api/password/reset'])
    assert.equal((await post(path, { email: 'a@example.test' })).status, 401, path);
});

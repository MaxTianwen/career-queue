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
// The tables versions before 4.11.0 (email) and 4.12.0 (invitations) created, with registration left open.
const oldTables = `CREATE TABLE pending_signups(id TEXT PRIMARY KEY,username TEXT UNIQUE NOT NULL,email TEXT UNIQUE NOT NULL,expires INTEGER NOT NULL,invitation_id TEXT);
  CREATE TABLE verified_emails(user_id TEXT PRIMARY KEY REFERENCES users(id),email TEXT UNIQUE NOT NULL,verified INTEGER NOT NULL);
  CREATE TABLE account_email_tokens(token_hash TEXT PRIMARY KEY,purpose TEXT NOT NULL CHECK(purpose IN ('verify','reset')),subject TEXT NOT NULL,expires INTEGER NOT NULL,auth_revision INTEGER);
  CREATE TABLE account_invitations(id TEXT PRIMARY KEY,token_hash TEXT UNIQUE NOT NULL,username TEXT NOT NULL,created_by TEXT NOT NULL,created INTEGER NOT NULL,expires INTEGER NOT NULL,revoked INTEGER,used_by TEXT,request_id TEXT NOT NULL UNIQUE);
  CREATE TABLE security_events(id TEXT PRIMARY KEY,actor TEXT NOT NULL,action TEXT NOT NULL,target TEXT NOT NULL,created INTEGER NOT NULL);
  UPDATE settings SET value=1 WHERE name='registration_open';`;
const oldTableCount = store =>
  store.db
    .prepare(
      "SELECT count(*) n FROM sqlite_master WHERE name IN ('pending_signups','verified_emails','account_email_tokens','account_invitations','security_events')"
    )
    .get().n;

test('a database from an earlier version keeps its accounts, passwords and data', async t => {
  const folder = resolve('output/test-runs', 'no-email-' + randomUUID()),
    database = resolve(folder, 'db.sqlite');
  const before = new WorkspaceStore(database);
  assert.equal(oldTableCount(before), 0, 'a new database has none of them');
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

  assert.equal(oldTableCount(store), 5, 'old tables are left as they are');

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

test('signing in is the only way in: nothing over HTTP creates or manages accounts', async t => {
  const database = resolve('output/test-runs', 'single-user-' + randomUUID(), 'db.sqlite');
  const store = new WorkspaceStore(database);
  t.after(() => store.close());
  store.db.exec(oldTables);
  await store.createAdmin({ username: 'operator', password });
  const owner = await store.authenticate({ username: 'operator', password });
  const server = workspaceServer({ database, discover: async () => ({ jobs: [], sources: [] }) });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(done => server.close(done)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const call = async (path, { method = 'POST', value = {}, headers = {} } = {}) =>
    fetch(origin + path, {
      method,
      headers: { Origin: origin, 'Content-Type': 'application/json', ...headers },
      ...(method === 'GET' ? {} : { body: JSON.stringify(value) })
    });
  const signedIn = { Cookie: 'cq_v2_session=' + owner.token, 'X-CQ-CSRF': owner.csrf };
  const removed = [
    ['GET', '/api/registration'],
    ['POST', '/api/register'],
    ['PUT', '/api/admin/registration'],
    ['GET', '/api/admin/invitations'],
    ['POST', '/api/admin/invitations'],
    ['GET', '/api/admin/accounts'],
    ['PUT', '/api/admin/accounts/' + owner.user.id + '/status'],
    ['POST', '/api/email/verify'],
    ['POST', '/api/password/reset']
  ];
  const value = { username: 'mallory', password, registrationOpen: true, disabled: true, confirmed: true, revision: 0 };
  for (const [method, path] of removed) {
    assert.equal((await call(path, { method, value })).status, 401, path);
    assert.equal((await call(path, { method, value, headers: signedIn })).status, 404, path);
  }
  assert.equal(store.db.prepare('SELECT count(*) n FROM users').get().n, 1);

  const login = headers => call('/api/login', { value: { username: 'operator', password }, headers });
  assert.equal((await login({ Origin: 'https://invalid.example' })).status, 403);
  assert.equal((await login({ 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  assert.equal((await login({ 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await (await login()).json()).user.role, 'admin');
});

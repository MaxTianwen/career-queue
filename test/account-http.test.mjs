import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { randomUUID, createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { WorkspaceStore } from '../src/v2/store.mjs';
import { SESSION_MS } from '../src/v2/store/shared.mjs';
import {
  password,
  changedPassword,
  job,
  source,
  fixture,
  prepareApplication,
  materialOptions
} from './helpers/workspace.mjs';

test('v2 password changes require own credentials and CSRF, revoke old sessions and preserve private data', async t => {
  const f = await fixture(t, materialOptions),
    a = await f.account('alice'),
    b = await f.account('bob');
  const prepared = await prepareApplication(f, a);
  await f.call(`/api/jobs/${prepared.saved.id}/channel`, { method: 'PUT', auth: a, value: { channel: 'both' } });
  const submitted = await f.call(`/api/jobs/${prepared.saved.id}/submission-confirmation`, {
    method: 'POST',
    auth: a,
    value: {
      channel: 'employer',
      date: '2026-01-01',
      resumeName: 'tailored.pdf',
      requestId: randomUUID()
    }
  });
  assert.equal(submitted.status, 200, submitted.text);
  const before = (await f.call(`/api/jobs/${prepared.saved.id}/application`, { auth: a })).data;
  const path = '/api/account/password',
    value = {
      currentPassword: password,
      newPassword: changedPassword,
      confirmPassword: changedPassword,
      username: 'bob',
      owner: 'bob'
    };
  assert.equal((await f.call(path, { method: 'POST', value })).status, 401);
  assert.equal((await f.call(path, { method: 'POST', auth: { ...a, csrf: 'wrong' }, value })).status, 403);
  for (const bad of [
    { currentPassword: 'Wrong current password!' },
    { newPassword: 'short' },
    { confirmPassword: 'Mismatch password!' },
    { newPassword: password, confirmPassword: password }
  ]) {
    assert.equal((await f.call(path, { method: 'POST', auth: a, value: { ...value, ...bad } })).status, 400);
    assert.equal((await f.call('/api/session', { auth: a })).status, 200);
  }
  const result = await f.call(path, { method: 'POST', auth: a, value });
  assert.equal(result.status, 200);
  assert.match(result.headers['set-cookie'][0], /Max-Age=0/);
  assert.equal((await f.call('/api/session', { auth: a })).status, 401);
  assert.equal((await f.call('/api/session', { auth: b })).status, 200);
  assert.equal((await f.call('/api/login', { method: 'POST', value: { username: 'alice', password } })).status, 401);
  const login = await f.call('/api/login', { method: 'POST', value: { username: 'alice', password: changedPassword } });
  assert.equal(login.status, 200);
  const fresh = { cookie: login.headers['set-cookie'][0].split(';')[0], csrf: login.data.csrf };
  assert.deepEqual((await f.call(`/api/jobs/${prepared.saved.id}/application`, { auth: fresh })).data, before);
  const db = new DatabaseSync(f.database);
  assert.equal(db.prepare('SELECT count(*) n FROM pdf_reviews').get().n, 0);
  db.close();
  await f.restart();
  assert.equal((await f.call('/api/session', { auth: fresh })).status, 200);
  assert.equal((await f.call('/api/admin/reset-password', { method: 'POST', auth: fresh, value })).status, 404);
});

test('v2 password guessing shares the persisted authentication attempt limit', async t => {
  const f = await fixture(t),
    a = await f.account('alice');
  const db = new DatabaseSync(f.database);
  for (let i = 0; i < 20; i++)
    db.prepare('INSERT INTO security_limits VALUES (?,?)').run(
      createHash('sha256').update('auth-account:alice').digest('hex'),
      Date.now()
    );
  db.close();
  const result = await f.call('/api/account/password', {
    method: 'POST',
    auth: a,
    value: { currentPassword: password, newPassword: changedPassword, confirmPassword: changedPassword }
  });
  assert.equal(result.status, 429);
  assert.equal((await f.call('/api/session', { auth: a })).status, 200);
});

test('v2 logout and new login revoke prior sessions, persisted expiry rejects old session', async t => {
  let clock = Date.now();
  const f = await fixture(t, { now: () => clock }),
    a = await f.account('alice');
  const login = await f.call('/api/login', { method: 'POST', value: { username: 'alice', password } });
  assert.equal(login.status, 200);
  assert.match(login.headers['set-cookie'][0], /HttpOnly; SameSite=Strict/);
  assert.equal((await f.call('/api/session', { auth: a })).status, 401);
  const current = { cookie: login.headers['set-cookie'][0].split(';')[0], csrf: login.data.csrf };
  await f.call('/api/jobs', { method: 'POST', auth: current, value: job });
  await f.restart();
  assert.equal((await f.call('/api/jobs', { auth: current })).data.length, 1);
  clock += SESSION_MS + 1;
  assert.equal((await f.call('/api/jobs', { auth: current })).status, 401);
  const again = await f.call('/api/login', { method: 'POST', value: { username: 'alice', password } });
  const last = { cookie: again.headers['set-cookie'][0].split(';')[0], csrf: again.data.csrf };
  assert.equal((await f.call('/api/logout', { method: 'POST', auth: last, value: {} })).status, 200);
  assert.equal((await f.call('/api/jobs', { auth: last })).status, 401);
});

test('v2 authentication validates credentials and keeps salts, password hashes and session tokens private', async t => {
  const f = await fixture(t),
    a = await f.account('alice');
  await f.account('bob');
  for (const username of ['alice', 'missing'])
    assert.equal(
      (await f.call('/api/login', { method: 'POST', value: { username, password: 'Wrong test password!' } })).data
        .error,
      '账号或密码不正确'
    );
  assert.equal(
    (await f.call('/api/login', { method: 'POST', value: { username: 'tiny', password: 'short' } })).status,
    400
  );
  const session = (await f.call('/api/session', { auth: a })).text;
  assert.ok(!session.includes('password') && !session.includes('salt'));
  const db = new DatabaseSync(f.database);
  try {
    const users = db.prepare('SELECT * FROM users').all();
    assert.notEqual(users[0].password_hash, users[1].password_hash);
    assert.ok(users.every(u => u.password_hash !== password && u.password_hash.length === 128));
    const sessions = db.prepare('SELECT * FROM sessions').all();
    assert.ok(sessions.every(s => !a.cookie.includes(s.token_hash)));
  } finally {
    db.close();
  }
});

test('v2 old page tokens reject a new account cookie', async t => {
  const f = await fixture(t);
  const a = await f.account('alice');
  const b = await f.account('bob');
  const stalePage = { cookie: b.cookie, csrf: a.csrf };
  assert.equal((await f.call('/api/jobs', { auth: stalePage })).status, 403);
  assert.equal((await f.call('/api/jobs', { method: 'POST', auth: stalePage, value: job })).status, 403);
  assert.deepEqual((await f.call('/api/jobs', { auth: b })).data, []);
});

test('v2 logout during a pending JSON body cannot commit private data', async t => {
  const f = await fixture(t),
    a = await f.account('alice');
  const origin = `http://127.0.0.1:${f.port()}`;
  const pending = request(origin + '/api/jobs', {
    method: 'POST',
    headers: { Origin: origin, Cookie: a.cookie, 'X-CQ-CSRF': a.csrf, 'Content-Type': 'application/json' }
  });
  const complete = new Promise((done, reject) => {
    pending.on('response', res => {
      res.resume();
      res.on('end', () => done(res.statusCode));
    });
    pending.on('error', reject);
  });
  pending.write('{"company":"');
  await f.call('/api/logout', { method: 'POST', auth: a, value: {} });
  pending.end('Synthetic","title":"Developer"}');
  assert.equal(await complete, 401);
  const db = new DatabaseSync(f.database);
  try {
    assert.equal(db.prepare('SELECT count(*) n FROM jobs').get().n, 0);
  } finally {
    db.close();
  }
});

test('v2 provisioning never overwrites an existing account or silently elevates it', async t => {
  const f = await fixture(t);
  await f.account('admin');
  const store = new WorkspaceStore(f.database);
  try {
    await assert.rejects(store.createAdmin({ username: 'ADMIN', password: 'New test password 2026!' }), {
      status: 409
    });
  } finally {
    store.close();
  }
  const login = await f.call('/api/login', { method: 'POST', value: { username: 'admin', password } });
  assert.equal(login.status, 200);
  assert.equal(login.data.user.role, 'member');
});

test('v2 adding roles to the previous schema preserves accounts, saved jobs and sessions', async t => {
  const f = await fixture(t),
    member = await f.account('member');
  const saved = (await f.call('/api/jobs', { method: 'POST', auth: member, value: job })).data;
  const db = new DatabaseSync(f.database);
  try {
    db.exec('ALTER TABLE users DROP COLUMN role');
  } finally {
    db.close();
  }
  await f.restart();
  assert.equal((await f.call('/api/session', { auth: member })).data.user.role, 'member');
  assert.equal((await f.call(`/api/jobs/${saved.id}`, { auth: member })).data.notes, job.notes);
});

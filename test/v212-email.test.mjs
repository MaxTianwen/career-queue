import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { once } from 'node:events';
import { WorkspaceStore } from '../src/v2/store.mjs';
import { EmailAccounts, emailAddress } from '../src/v2/email-accounts.mjs';
import { workspaceServer } from '../src/v2/server.mjs';
import { backupWorkspace, restoreWorkspace } from '../src/v2/backup.mjs';
const password = 'Synthetic original password 2026!',
  next = 'Synthetic replacement password 2026!',
  tick = () => new Promise(r => setImmediate(r));
async function fixture(t, { transport } = {}) {
  const directory = resolve('output/test-runs', 'email-' + randomUUID()),
    database = resolve(directory, 'db.sqlite');
  let time = Date.now();
  const s = new WorkspaceStore(database, { now: () => time }),
    admin = await s.createAdmin({ username: 'operator', password });
  s.setRegistration(admin.id, true);
  const messages = [],
    adapter = transport ?? {
      send: async message => {
        messages.push(message);
      }
    },
    mail = new EmailAccounts(s, adapter);
  t.after(() => {
    mail.close();
    s.close();
  });
  const request = async (name, email = name + '@example.test', invitation) => {
    const result = mail.requestVerification({ username: name, email, invitation }, 'source');
    await tick();
    return result;
  };
  const complete = (code, purpose = 'verify', newPassword = password) =>
    mail.complete({ code, password: newPassword, confirmPassword: newPassword }, purpose, 'source');
  const signup = async name => {
    await request(name);
    await complete(messages.at(-1).code);
    return s.authenticate({ username: name, password });
  };
  return {
    s,
    mail,
    messages,
    adapter,
    admin,
    directory,
    database,
    request,
    complete,
    signup,
    now: () => time,
    advance: n => (time += n)
  };
}

test('mail registration creates no account or session until verified; only hashes and member role, no owner inheritance', async t => {
  const f = await fixture(t);
  const reply = await f.request('alice');
  assert.equal(reply.ok, true);
  assert.equal(f.s.db.prepare("SELECT count(*) n FROM users WHERE role='member'").get().n, 0);
  assert.equal(f.s.db.prepare('SELECT count(*) n FROM sessions').get().n, 0);
  const msg = f.messages[0];
  assert.match(msg.code, /^[a-f0-9]{64}$/);
  assert.equal(msg.purpose, 'verify');
  assert.equal(msg.username, 'alice');
  assert.equal(msg.expires - f.now(), 1800000);
  for (const table of ['pending_signups', 'account_email_tokens', 'security_events'])
    assert.ok(!JSON.stringify(f.s.db.prepare('SELECT * FROM ' + table).all()).includes(msg.code));
  await f.mail.complete(
    { code: msg.code, password, confirmPassword: password, role: 'admin', user_id: f.admin.id },
    'verify',
    'source'
  );
  const a = await f.s.authenticate({ username: 'alice', password });
  assert.equal(a.user.role, 'member');
  assert.deepEqual(f.s.preferences(a.user.id), {});
  assert.equal(f.s.jobs(a.user.id).length, 0);
  assert.equal(f.s.db.prepare('SELECT count(*) n FROM pending_signups').get().n, 0);
  assert.equal(
    f.s.db.prepare('SELECT email FROM verified_emails WHERE user_id=?').get(a.user.id).email,
    'alice@example.test'
  );
  await assert.rejects(f.complete(msg.code), { status: 400 });
});
test('purposes are isolated and verification expires; resends rotate without extending pending lifetime', async t => {
  const f = await fixture(t);
  await f.request('alice');
  const first = f.messages[0],
    expires = f.s.db.prepare('SELECT expires FROM pending_signups').get().expires;
  await assert.rejects(f.complete(first.code, 'reset'), { status: 400 });
  f.advance(60001);
  f.mail.requestVerification({ username: 'alice', email: 'alice@example.test' }, 'source', true);
  await tick();
  const second = f.messages.at(-1);
  assert.notEqual(first.code, second.code);
  assert.equal(f.s.db.prepare('SELECT expires FROM pending_signups').get().expires, expires);
  await assert.rejects(f.complete(first.code), { status: 400 });
  f.advance(1800001);
  await assert.rejects(f.complete(second.code), { status: 400 });
  f.mail.requestVerification({ username: 'alice', email: 'alice@example.test' }, 'source', true);
  await tick();
  await f.complete(f.messages.at(-1).code);
});
test('expired pending requests release only pending data and never occupy member seats; bounded pending storage', async t => {
  const f = await fixture(t);
  for (let i = 0; i < 100; i++)
    f.s.db
      .prepare('INSERT INTO pending_signups VALUES(?,?,?,?,NULL)')
      .run(randomUUID(), 'pending' + i, 'pending' + i + '@example.test', f.now() + 1000);
  const reply = await f.request('alice');
  assert.equal(reply.ok, true);
  assert.equal(f.messages.length, 0);
  assert.equal(f.s.db.prepare("SELECT count(*) n FROM users WHERE role='member'").get().n, 0);
  f.advance(86400001);
  await f.request('alice');
  assert.equal(f.messages.length, 1);
  assert.equal(f.s.db.prepare('SELECT count(*) n FROM pending_signups').get().n, 1);
  assert.equal(f.s.db.prepare('SELECT count(*) n FROM users').get().n, 1);
});
test('verification races across stores for last seat; overflow retains token, disabled members retain seats', async t => {
  const f = await fixture(t);
  await f.request('alice');
  await f.request('bob');
  for (let i = 0; i < 29; i++)
    f.s.db
      .prepare('INSERT INTO users(id,username,salt,password_hash) VALUES(?,?,?,?)')
      .run(randomUUID(), 'fixture' + i, 'synthetic', 'synthetic');
  const other = new WorkspaceStore(f.database, { now: f.now }),
    mail = new EmailAccounts(other, f.adapter);
  t.after(() => {
    mail.close();
    other.close();
  });
  const results = await Promise.allSettled([
    f.complete(f.messages[0].code),
    mail.complete({ code: f.messages[1].code, password, confirmPassword: password }, 'verify', 'other')
  ]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(results.find(r => r.status === 'rejected').reason.status, 409);
  assert.match(results.find(r => r.status === 'rejected').reason.message, /名额已满/);
  assert.equal(f.s.db.prepare("SELECT count(*) n FROM users WHERE role='member'").get().n, 30);
  assert.equal(f.s.db.prepare('SELECT count(*) n FROM account_email_tokens').get().n, 1);
  const user = f.s.db.prepare("SELECT id FROM users WHERE username IN ('alice','bob')").get();
  f.s.security.status(f.admin.id, user.id, { confirmed: true, disabled: true, revision: 0 });
  assert.throws(() => f.mail.capacity(), { status: 409 });
});
test('verification transaction failure rolls back account, email and token; concurrent replay succeeds once', async t => {
  const f = await fixture(t);
  await f.request('alice');
  const code = f.messages[0].code;
  f.s.db.exec(
    "CREATE TRIGGER broken_email BEFORE INSERT ON verified_emails BEGIN SELECT RAISE(ABORT,'synthetic failure'); END"
  );
  await assert.rejects(f.complete(code));
  assert.equal(f.s.db.prepare("SELECT count(*) n FROM users WHERE username='alice'").get().n, 0);
  assert.equal(f.s.db.prepare('SELECT count(*) n FROM account_email_tokens').get().n, 1);
  f.s.db.exec('DROP TRIGGER broken_email');
  const results = await Promise.allSettled([f.complete(code), f.complete(code)]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(results.find(r => r.status === 'rejected').reason.status, 400);
});
test('registration closure during derivation blocks verification; invitations cannot bypass email or capacity', async t => {
  const f = await fixture(t);
  await f.request('alice');
  const pending = f.complete(f.messages[0].code);
  f.s.setRegistration(f.admin.id, false);
  await assert.rejects(pending, { status: 403 });
  const invite = f.s.security.issue(f.admin.id, { username: 'bob', confirmed: true, requestId: randomUUID() });
  await f.request('bob', 'bob@example.test', invite.code);
  assert.equal(f.s.security.invitation(invite.code, 'bob').used_by, null);
  const code = f.messages.at(-1).code;
  f.s.security.revoke(f.admin.id, invite.id, { confirmed: true });
  await assert.rejects(f.complete(code), { status: 403 });
});
test('reset requires verified mailbox; generic requests do not enumerate existing, unknown, disabled or legacy users', async t => {
  const f = await fixture(t),
    a = await f.signup('alice');
  f.advance(60001);
  const known = f.mail.requestReset({ email: 'alice@example.test' }, 'source');
  await tick();
  assert.equal(f.messages.at(-1).purpose, 'reset');
  const count = f.messages.length,
    unknown = f.mail.requestReset({ email: 'unknown@example.test' }, 'source');
  await tick();
  assert.deepEqual(known, unknown);
  assert.equal(f.messages.length, count);
  f.s.security.status(f.admin.id, a.user.id, { confirmed: true, disabled: true, revision: 0 });
  f.advance(60001);
  assert.deepEqual(f.mail.requestReset({ email: 'alice@example.test' }, 'source'), known);
  await tick();
  assert.equal(f.messages.length, count);
  const legacy = await f.s.authenticate({ username: 'legacy', password }, true);
  assert(legacy.user);
  assert.deepEqual(f.mail.requestReset({ email: 'legacy@example.test' }, 'source'), known);
  await tick();
  assert.equal(f.messages.length, count);
});
test('reset single use, purpose, expiry, concurrent replay and session revocation preserve all private data', async t => {
  const f = await fixture(t),
    a = await f.signup('alice'),
    job = f.s.saveJob(a.user.id, { company: 'Private sentinel', title: 'Intern' });
  f.advance(60001);
  f.mail.requestReset({ email: 'alice@example.test' }, 'source');
  await tick();
  const code = f.messages.at(-1).code;
  await assert.rejects(f.complete(code, 'verify', next), { status: 400 });
  const results = await Promise.allSettled([f.complete(code, 'reset', next), f.complete(code, 'reset', next)]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(f.s.session(a.token), null);
  assert.equal(f.s.job(a.user.id, job.id).company, 'Private sentinel');
  await assert.rejects(f.s.authenticate({ username: 'alice', password }), { status: 401 });
  assert.equal((await f.s.authenticate({ username: 'alice', password: next })).user.id, a.user.id);
  f.advance(60001);
  f.mail.requestReset({ email: 'alice@example.test' }, 'source');
  await tick();
  const expired = f.messages.at(-1).code;
  f.advance(900001);
  await assert.rejects(f.complete(expired, 'reset', password), { status: 400 });
});
test('password changes, operator recovery and disable/restore invalidate reset capabilities', async t => {
  const f = await fixture(t),
    a = await f.signup('alice');
  f.advance(60001);
  f.mail.requestReset({ email: 'alice@example.test' }, 'source');
  await tick();
  const old = f.messages.at(-1).code;
  await f.s.changePassword(a.token, { currentPassword: password, newPassword: next, confirmPassword: next });
  await assert.rejects(f.complete(old, 'reset'), { status: 400 });
  f.advance(60001);
  f.mail.requestReset({ email: 'alice@example.test' }, 'source');
  await tick();
  const operatorToken = f.messages.at(-1).code;
  await f.s.resetPassword({ username: 'alice', password });
  await assert.rejects(f.complete(operatorToken, 'reset'), { status: 400 });
  f.advance(60001);
  f.mail.requestReset({ email: 'alice@example.test' }, 'source');
  await tick();
  const code = f.messages.at(-1).code;
  const resetting = f.complete(code, 'reset', next);
  const user = f.s.security.users(f.admin.id).find(u => u.id === a.user.id);
  f.s.security.status(f.admin.id, a.user.id, { confirmed: true, disabled: true, revision: user.revision });
  await assert.rejects(resetting, { status: 400 });
  f.s.security.status(f.admin.id, a.user.id, { confirmed: true, disabled: false, revision: user.revision + 1 });
  await assert.rejects(f.complete(code, 'reset', next), { status: 400 });
});
test('mail failure stays generic, revokes only failed token and permits retry without storing transport errors', async t => {
  let broken = true;
  const messages = [];
  const f = await fixture(t, {
    transport: {
      send: async message => {
        if (broken) throw Error('secret provider credential SENTINEL');
        messages.push(message);
      }
    }
  });
  const result = await f.request('alice');
  assert.equal(result.ok, true);
  assert.equal(f.s.db.prepare('SELECT count(*) n FROM account_email_tokens').get().n, 0);
  assert.ok(!JSON.stringify(f.s.db.prepare('SELECT * FROM security_events').all()).includes('SENTINEL'));
  broken = false;
  f.advance(60001);
  await f.request('alice');
  assert.equal(messages.length, 1);
  await f.complete(messages[0].code);
});
test('mail cooldown/source/global budgets persist and ignore forwarding claims; validation rejects malformed input', async t => {
  const f = await fixture(t);
  for (const input of ['a\r\nb@example.test', 'a@localhost', '..a@example.test', 'a@-bad.test'])
    assert.throws(() => emailAddress(input), { status: 400 });
  assert.equal(emailAddress(' Alice+Tag@EXAMPLE.TEST '), 'alice+tag@example.test');
  await f.request('alice');
  assert.throws(() => f.mail.requestReset({ email: 'alice@example.test' }, 'other'), { status: 429 });
  const other = new WorkspaceStore(f.database, { now: f.now }),
    mail = new EmailAccounts(other, f.adapter);
  t.after(() => {
    mail.close();
    other.close();
  });
  assert.throws(() => mail.requestReset({ email: 'alice@example.test' }, 'other'), { status: 429 });
  for (let i = 0; i < 29; i++) f.mail.requestReset({ email: 'unknown' + i + '@example.test' }, 'source');
  assert.throws(() => f.mail.requestReset({ email: 'blocked@example.test' }, 'source'), { status: 429 });
  assert.equal(f.mail.requestReset({ email: 'fresh@example.test' }, 'another-source').ok, true);
  for (let i = 0; i < 69; i++) f.mail.requestReset({ email: 'global' + i + '@example.test' }, 'source-' + i);
  assert.throws(() => f.mail.requestReset({ email: 'global-overflow@example.test' }, 'last-source'), { status: 429 });
});
test('backup and restore retain verified mapping and data but revoke pending registrations/reset tokens', async t => {
  const f = await fixture(t),
    a = await f.signup('alice');
  const job = f.s.saveJob(a.user.id, { company: 'Retained', title: 'Intern' });
  await f.request('pending');
  f.advance(60001);
  f.mail.requestReset({ email: 'alice@example.test' }, 'source');
  await tick();
  const backup = resolve(f.directory, 'backup'),
    restored = resolve(f.directory, 'restored');
  await backupWorkspace(f.database, backup);
  await restoreWorkspace(backup, restored);
  const s = new WorkspaceStore(resolve(restored, 'workspaces.sqlite'));
  try {
    assert.equal(s.db.prepare('SELECT count(*) n FROM account_email_tokens').get().n, 0);
    assert.equal(s.db.prepare('SELECT count(*) n FROM pending_signups').get().n, 0);
    assert.equal(s.db.prepare('SELECT count(*) n FROM verified_emails').get().n, 1);
    assert.equal(s.job(a.user.id, job.id).company, 'Retained');
    assert.equal(s.session(a.token), null);
    assert.ok(f.s.db.prepare('SELECT count(*) n FROM account_email_tokens').get().n > 0);
  } finally {
    s.close();
  }
});
test('HTTP defaults fail closed without mail; all email mutations require same-origin JSON and never return tokens', async t => {
  const f = await fixture(t);
  const server = workspaceServer({ database: f.database });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(r => server.close(r)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const call = (path, value, headers = {}) =>
    fetch(origin + path, {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(value)
    });
  const status = await (await fetch(origin + '/api/registration')).json();
  assert.equal(status.emailReady, false);
  assert.equal(status.emailVerification, true);
  assert.equal((await call('/api/register', { username: 'alice', email: 'alice@example.test', password })).status, 503);
  assert.equal((await call('/api/password/request', { email: 'unknown@example.test' })).status, 503);
  for (const route of [
    '/api/register',
    '/api/email/resend',
    '/api/email/verify',
    '/api/password/request',
    '/api/password/reset'
  ]) {
    assert.equal((await call(route, {}, { Origin: 'https://evil.example' })).status, 403);
    assert.equal((await call(route, {}, { 'Content-Type': 'text/plain' })).status, 415);
    assert.equal((await call(route, {}, { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  }
  assert.equal((await fetch(origin + '/api/email/verify?code=ignored')).status, 401);
});
test('HTTP synthetic delivery creates an unprivileged account and reset requests resist account enumeration', async t => {
  const f = await fixture(t),
    server = workspaceServer({ database: f.database, now: f.now, mailTransport: f.adapter });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(r => server.close(r)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const call = async (path, value) => {
    const r = await fetch(origin + path, {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify(value)
    });
    return { status: r.status, headers: r.headers, data: await r.json() };
  };
  const r = await call('/api/register', { username: 'alice', email: 'alice@example.test', role: 'admin' });
  await tick();
  assert.equal(r.status, 202);
  assert.equal(r.headers.get('set-cookie'), null);
  assert.ok(!JSON.stringify(r.data).includes(f.messages[0].code));
  assert.equal((await call('/api/login', { username: 'alice', password })).status, 401);
  assert.equal(
    (await call('/api/email/verify', { code: f.messages[0].code, password, confirmPassword: password })).status,
    200
  );
  const login = await call('/api/login', { username: 'alice', password });
  assert.equal(login.data.user.role, 'member');
  f.advance(60001);
  const known = await call('/api/password/request', { email: 'alice@example.test' }),
    unknown = await call('/api/password/request', { email: 'unknown@example.test' });
  assert.equal(known.status, 202);
  assert.deepEqual(known.data, unknown.data);
});

test('mail dispatch concurrency is bounded; timeout aborts and revokes only its token without enumeration', async t => {
  const signals = [],
    f = await fixture(t, {
      transport: {
        send: message =>
          new Promise((resolve, reject) => {
            signals.push(message.signal);
            message.signal.addEventListener('abort', () => reject(Error('synthetic abort')), { once: true });
          })
      }
    });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const known = await f.request('alice');
  await f.request('bob');
  assert.equal(f.mail.active.size, 2);
  assert.deepEqual(f.mail.requestReset({ email: 'unknown@example.test' }, 'another-source'), known);
  assert.deepEqual(await f.request('charlie'), known);
  assert.equal(f.mail.active.size, 2);
  assert.equal(f.s.db.prepare('SELECT count(*) n FROM account_email_tokens').get().n, 2);
  t.mock.timers.tick(10001);
  await tick();
  assert(signals.every(s => s.aborted));
  assert.equal(f.mail.active.size, 0);
  assert.equal(f.s.db.prepare('SELECT count(*) n FROM account_email_tokens').get().n, 0);
  assert.equal(f.s.db.prepare("SELECT count(*) n FROM security_events WHERE action='delivery-unconfirmed'").get().n, 3);
});
test('reset database failure rolls back password and revocations; racing login cannot retain an old session', async t => {
  const f = await fixture(t),
    a = await f.signup('alice');
  f.advance(60001);
  f.mail.requestReset({ email: 'alice@example.test' }, 'source');
  await tick();
  const code = f.messages.at(-1).code;
  f.s.db.exec(
    "CREATE TRIGGER broken_reset BEFORE DELETE ON sessions BEGIN SELECT RAISE(ABORT,'synthetic reset failure'); END"
  );
  await assert.rejects(f.complete(code, 'reset', next));
  assert.equal(f.s.session(a.token).id, a.user.id);
  assert.equal(f.s.db.prepare("SELECT count(*) n FROM account_email_tokens WHERE purpose='reset'").get().n, 1);
  f.s.db.exec('DROP TRIGGER broken_reset');
  const [reset, login] = await Promise.allSettled([
    f.complete(code, 'reset', next),
    f.s.authenticate({ username: 'alice', password })
  ]);
  assert.equal(reset.status, 'fulfilled');
  if (login.status === 'fulfilled') assert.equal(f.s.session(login.value.token), null);
  else assert.equal(login.reason.status, 401);
  assert.equal(f.s.session(a.token), null);
  assert.equal((await f.s.authenticate({ username: 'alice', password: next })).user.id, a.user.id);
});
test('email HTTP rate limits use socket source, never attacker supplied forwarded headers', async t => {
  const f = await fixture(t),
    server = workspaceServer({ database: f.database, now: f.now, mailTransport: f.adapter });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(r => server.close(r)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  for (let i = 0; i < 31; i++) {
    const r = await fetch(origin + '/api/password/request', {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.' + i },
      body: JSON.stringify({ email: 'absent' + i + '@example.test' })
    });
    assert.equal(r.status, i < 30 ? 202 : 429);
    if (i === 30) assert(Number(r.headers.get('retry-after')) > 0);
    await r.json();
  }
  assert.equal(f.messages.length, 0);
});

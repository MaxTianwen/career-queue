import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { workspaceServer } from '../src/v2/server.mjs';
import { WorkspaceStore } from '../src/v2/store.mjs';
import { SESSION_MS, FILE_BYTES } from '../src/v2/store/shared.mjs';
import { catalogueJob, fetchCatalogue, recommend } from '../src/v2/catalogue.mjs';
import { scoreFor } from '../src/v2/resume.mjs';

const password = 'Synthetic test password 2026!';
const changedPassword = 'Another synthetic password 2026!';

test('v2 discovery status needs a session and reports refresh runs only', async t => {
  const f = await fixture(t, {
    discover: async () => ({
      jobs: [],
      sources: [{ id: 'test', status: 'complete' }],
      finishedAt: new Date().toISOString()
    })
  });
  const a = await f.account('alice');
  assert.equal((await f.call('/api/discovery/status')).status, 401);
  const status = (await f.call('/api/discovery/status', { auth: a })).data;
  assert.deepEqual(Object.keys(status).sort(), ['broken', 'running', 'runs']);
  for (const path of ['/api/discovery/tick', '/api/discovery/settings'])
    assert.equal((await f.call(path, { method: 'POST', auth: a, value: {} })).status, 404);
});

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
      source: 'manual-confirmation',
      channel: 'employer',
      date: '2026-01-01',
      resumeName: 'tailored.pdf',
      confirmed: true,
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
const job = {
  company: 'Synthetic Company',
  title: 'Developer',
  location: 'Test City',
  url: 'https://example.com/job/1',
  notes: 'Private note'
};
const source = { id: 'synthetic', name: 'Synthetic', url: 'https://example.com/careers' };
const publicJob = catalogueJob(
  {
    ...job,
    title: 'Software Developer Intern',
    location: 'Vancouver, Canada',
    jd: 'Requirements\nPython and SQL required.\nFour months, Summer 2028.',
    deadline: '2028-12-01'
  },
  source
);
const resumeText =
  'Synthetic graduate. Built data analysis projects using Python and SQL. Designed reports for stakeholders.';
const wordBytes = Buffer.from([80, 75, 3, 4, 1, 2]);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const wordOptions = { extract: async () => ({ text: resumeText, pages: null, parser: 'fixture' }) };
async function wordApplication(f, auth) {
  const file = (
    await f.call('/api/files', {
      method: 'POST',
      auth,
      bytes: wordBytes,
      headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': 'baseline.docx' }
    })
  ).data;
  const parsed = (await f.call(`/api/files/${file.id}/parse`, { method: 'POST', auth, value: {} })).data;
  await f.call('/api/resume/activate', { method: 'POST', auth, value: { ...parsed, confirmed: true } });
  const saved = (await f.call('/api/jobs', { method: 'POST', auth, value: { ...job, jd: 'Python SQL required.' } }))
    .data;
  return { job: saved, file };
}

async function upload(f, auth, name = 'resume.pdf') {
  return (
    await f.call('/api/files', {
      method: 'POST',
      auth,
      bytes: Buffer.from('%PDF-1.7 synthetic file'),
      headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': name }
    })
  ).data;
}
async function fixture(t, options = {}) {
  const database = resolve('output/test-runs', `v2-${randomUUID()}`, 'workspace.sqlite');
  const setup = new WorkspaceStore(database);
  setup.db.prepare("UPDATE settings SET value=1 WHERE name='registration_open'").run();
  setup.close();
  let server;
  async function start() {
    server = workspaceServer({
      legacyRegistration: true,
      /* Existing pre-email HTTP contract fixture. */ database,
      ...options
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
  }
  async function stop() {
    await new Promise((done, reject) => server.close(error => (error ? reject(error) : done())));
  }
  await start();
  t.after(stop);
  function call(path, { method = 'GET', auth, value, bytes, headers = {} } = {}) {
    const origin = `http://127.0.0.1:${server.address().port}`;
    const payload = bytes ?? (value === undefined ? null : Buffer.from(JSON.stringify(value)));
    return new Promise((done, reject) => {
      const req = request(
        origin + path,
        {
          method,
          headers: {
            Origin: origin,
            ...(auth ? { Cookie: auth.cookie, 'X-CQ-CSRF': auth.csrf } : {}),
            ...(value === undefined ? {} : { 'Content-Type': 'application/json' }),
            ...(payload ? { 'Content-Length': payload.length } : {}),
            ...headers
          }
        },
        res => {
          const chunks = [];
          res.on('data', c => chunks.push(c));
          res.on('end', () => {
            const bytes = Buffer.concat(chunks),
              text = bytes.toString();
            done({
              status: res.statusCode,
              headers: res.headers,
              bytes,
              text,
              data: res.headers['content-type']?.includes('json') ? JSON.parse(text) : null
            });
          });
        }
      );
      req.on('error', reject);
      req.end(payload);
    });
  }
  async function account(username) {
    const res = await call('/api/register', { method: 'POST', value: { username, password } });
    assert.equal(res.status, 200, res.text);
    return { cookie: res.headers['set-cookie'][0].split(';')[0], csrf: res.data.csrf, id: res.data.user.id };
  }
  async function syncSchool(auth, text) {
    const result = await call('/api/school/preview', { auth, method: 'POST', value: { text } });
    if (result.status !== 200) return result;
    const p = result.data;
    return call('/api/school/opportunities', {
      auth,
      method: 'POST',
      value: { text, fingerprint: p.listImport.fingerprint, confirmed: true, requestId: randomUUID() }
    });
  }
  return {
    call,
    syncSchool,
    account,
    database,
    restart: async () => {
      await stop();
      await start();
    },
    port: () => server.address().port
  };
}

test('v2 private jobs are owner-scoped even with forged owner fields', async t => {
  const f = await fixture(t),
    a = await f.account('alice'),
    b = await f.account('bob');
  const saved = await f.call('/api/jobs', { method: 'POST', auth: a, value: { ...job, user_id: b.id } });
  assert.equal(saved.status, 201);
  const id = saved.data.id;
  assert.deepEqual((await f.call('/api/jobs', { auth: b })).data, []);
  assert.equal((await f.call(`/api/jobs/${id}`, { auth: b })).status, 404);
  assert.equal(
    (await f.call(`/api/jobs/${id}`, { method: 'PUT', auth: b, value: { ...job, notes: 'stolen' } })).status,
    404
  );
  assert.equal((await f.call(`/api/jobs/${id}`, { auth: a })).data.notes, job.notes);
  const edit = await f.call(`/api/jobs/${id}`, { method: 'PUT', auth: a, value: { ...job, notes: 'revised' } });
  assert.equal(edit.data.notes, 'revised');
});

test('v2 no anonymous, old-page CSRF, cross-origin, DNS-rebinding or personal v1 routes', async t => {
  const f = await fixture(t),
    a = await f.account('alice');
  for (const path of ['/api/jobs', '/api/files', '/private/v2-local/workspaces.sqlite'])
    assert.equal((await f.call(path)).status, 401);
  assert.equal((await f.call('/api/jobs', { auth: a, headers: { 'X-CQ-CSRF': 'stale' } })).status, 403);
  assert.equal(
    (await f.call('/api/jobs', { method: 'POST', auth: a, value: job, headers: { Origin: 'http://evil.example' } }))
      .status,
    403
  );
  assert.equal((await f.call('/api/session', { auth: a, headers: { Host: 'evil.example' } })).status, 403);
  assert.equal((await f.call('/api/session', { auth: a, headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  for (const path of [
    '/api/status',
    '/api/resume-base/file',
    '/.env',
    '/private/v2-local/workspaces.sqlite',
    '/src/v2/store.mjs'
  ])
    assert.equal((await f.call(path, { auth: a })).status, 404);
  const page = await f.call('/');
  assert.equal(page.status, 200);
  assert.equal(page.headers['cache-control'], 'no-store');
  assert.match(page.headers['content-security-policy'], /frame-ancestors 'none'/);
});

test('v2 original file bytes persist and foreign IDs cannot be read, files are never inline HTML', async t => {
  const f = await fixture(t),
    a = await f.account('alice'),
    b = await f.account('bob');
  const bytes = Buffer.from('%PDF-1.7\nSynthetic document fixture, not a rendered PDF.');
  const upload = await f.call('/api/files', {
    method: 'POST',
    auth: a,
    bytes,
    headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent('测试简历.pdf') }
  });
  assert.equal(upload.status, 201, upload.text);
  assert.equal(upload.data.sha256, createHash('sha256').update(bytes).digest('hex'));
  assert.deepEqual((await f.call('/api/files', { auth: b })).data, []);
  const path = `/api/files/${upload.data.id}`;
  assert.equal((await f.call(path, { auth: b })).status, 404);
  assert.equal((await f.call(path)).status, 401);
  const download = await f.call(path, { auth: a });
  assert.deepEqual(download.bytes, bytes);
  assert.equal(download.headers['content-type'], 'application/octet-stream');
  assert.match(download.headers['content-disposition'], /^attachment;/);
  assert.equal(download.headers['x-content-type-options'], 'nosniff');
  await f.restart();
  assert.deepEqual((await f.call(path, { auth: a })).bytes, bytes);
});

test('v2 logout and new login revoke prior sessions, persisted expiry rejects old session', async t => {
  let clock = Date.now();
  const f = await fixture(t, { now: () => clock }),
    a = await f.account('alice');
  assert.match(
    (await f.call('/api/register', { method: 'POST', value: { username: 'second', password } })).headers[
      'set-cookie'
    ][0],
    /HttpOnly; SameSite=Strict/
  );
  const login = await f.call('/api/login', { method: 'POST', value: { username: 'alice', password } });
  assert.equal(login.status, 200);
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
  assert.equal((await f.call('/api/register', { method: 'POST', value: { username: 'ALICE', password } })).status, 409);
  assert.equal(
    (await f.call('/api/register', { method: 'POST', value: { username: 'tiny', password: 'short' } })).status,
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

test('v2 unsafe links, oversized bodies and malformed uploads leave prior data intact', async t => {
  const f = await fixture(t),
    a = await f.account('alice');
  const saved = (await f.call('/api/jobs', { method: 'POST', auth: a, value: job })).data;
  for (const url of ['javascript:alert(1)', 'file:///C:/private.pdf', 'https://user:secret@example.com'])
    assert.equal(
      (await f.call(`/api/jobs/${saved.id}`, { method: 'PUT', auth: a, value: { ...job, url } })).status,
      400
    );
  assert.equal((await f.call(`/api/jobs/${saved.id}`, { auth: a })).data.url, job.url);
  assert.equal(
    (await f.call('/api/jobs', { method: 'POST', auth: a, value: { ...job, notes: 'x'.repeat(270000) } })).status,
    413
  );
  for (const name of ['../resume.pdf', 'script.html', 'bad.docx']) {
    assert.equal(
      (
        await f.call('/api/files', {
          method: 'POST',
          auth: a,
          bytes: Buffer.from('%PDF-1.7'),
          headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(name) }
        })
      ).status,
      400
    );
  }
  assert.deepEqual((await f.call('/api/files', { auth: a })).data, []);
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

test('v2 concurrent registration cannot replace an account and old page tokens reject a new account cookie', async t => {
  const f = await fixture(t);
  const registrations = await Promise.all(
    [1, 2].map(() => f.call('/api/register', { method: 'POST', value: { username: 'alice', password } }))
  );
  assert.deepEqual(registrations.map(r => r.status).sort(), [200, 409]);
  const registered = registrations.find(r => r.status === 200);
  const a = { cookie: registered.headers['set-cookie'][0].split(';')[0], csrf: registered.data.csrf };
  const b = await f.account('bob');
  const stalePage = { cookie: b.cookie, csrf: a.csrf };
  assert.equal((await f.call('/api/jobs', { auth: stalePage })).status, 403);
  assert.equal((await f.call('/api/jobs', { method: 'POST', auth: stalePage, value: job })).status, 403);
  assert.deepEqual((await f.call('/api/jobs', { auth: b })).data, []);
});

test('v2 interrupted binary upload does not leave a partial original', async t => {
  const f = await fixture(t),
    a = await f.account('alice');
  const origin = `http://127.0.0.1:${f.port()}`;
  const upload = request(origin + '/api/files', {
    method: 'POST',
    headers: {
      Origin: origin,
      Cookie: a.cookie,
      'X-CQ-CSRF': a.csrf,
      'Content-Type': 'application/octet-stream',
      'X-File-Name': 'fixture.pdf',
      'Content-Length': 10000
    }
  });
  upload.on('error', () => {});
  upload.write('%PDF-1.7 partial', () => upload.destroy());
  await new Promise(done => upload.once('close', done));
  assert.deepEqual((await f.call('/api/files', { auth: a })).data, []);
});

test('v2 auth rate limit persists across restart and clears after the time window', async t => {
  let clock = Date.now();
  const f = await fixture(t, { now: () => clock });
  for (let i = 0; i < 20; i++)
    assert.equal((await f.call('/api/login', { method: 'POST', value: { username: 'no', password: '' } })).status, 400);
  await f.restart();
  assert.equal((await f.call('/api/login', { method: 'POST', value: { username: 'no', password: '' } })).status, 429);
  clock += 15 * 60 * 1000 + 1;
  assert.equal((await f.call('/api/login', { method: 'POST', value: { username: 'alice', password } })).status, 401);
});

test('v2 file quota and immutable versions are enforced per owner', async t => {
  const database = resolve('output/test-runs', `v2-quota-${randomUUID()}`, 'workspace.sqlite');
  const store = new WorkspaceStore(database);
  t.after(() => store.close());
  store.db.prepare("UPDATE settings SET value=1 WHERE name='registration_open'").run();
  const a = await store.authenticate({ username: 'alice', password }, true),
    b = await store.authenticate({ username: 'bob', password }, true);
  const bytes = Buffer.alloc(FILE_BYTES);
  bytes.write('%PDF-1.7');
  const files = Array.from({ length: 4 }, () => store.saveFile(a.user.id, 'resume.pdf', bytes));
  assert.equal(new Set(files.map(f => f.id)).size, 4);
  assert.throws(() => store.saveFile(a.user.id, 'resume.pdf', bytes), { status: 409 });
  assert.throws(() => store.saveFile(a.user.id, 'resume.pdf', Buffer.alloc(FILE_BYTES + 1)), { status: 413 });
  assert.equal(store.saveFile(b.user.id, 'resume.pdf', bytes).size, FILE_BYTES);
  assert.equal(store.files(a.user.id).length, 4);
});

test('v2 local admin controls registration but cannot read another user workspace', async t => {
  const f = await fixture(t),
    member = await f.account('member');
  const memberJob = (await f.call('/api/jobs', { method: 'POST', auth: member, value: job })).data;
  const store = new WorkspaceStore(f.database);
  try {
    await store.createAdmin({ username: 'admin', password });
  } finally {
    store.close();
  }
  const login = await f.call('/api/login', { method: 'POST', value: { username: 'admin', password } });
  assert.equal(login.data.user.role, 'admin');
  const admin = { cookie: login.headers['set-cookie'][0].split(';')[0], csrf: login.data.csrf };
  assert.equal((await f.call('/api/session', { auth: admin })).data.user.role, 'admin');
  assert.equal(
    (
      await f.call('/api/admin/registration', {
        method: 'PUT',
        auth: member,
        value: { registrationOpen: false, role: 'admin' }
      })
    ).status,
    403
  );
  assert.equal(
    (await f.call('/api/admin/registration', { method: 'PUT', auth: admin, value: { registrationOpen: false } }))
      .status,
    200
  );
  assert.equal(
    (await f.call('/api/register', { method: 'POST', value: { username: 'blocked', password } })).status,
    403
  );
  assert.equal((await f.call(`/api/jobs/${memberJob.id}`, { auth: admin })).status, 404);
  await f.restart();
  assert.equal((await f.call('/api/registration')).data.registrationOpen, false);
  assert.equal((await f.call('/api/login', { method: 'POST', value: { username: 'member', password } })).status, 200);
  assert.equal(
    (await f.call('/api/admin/registration', { method: 'PUT', auth: admin, value: { registrationOpen: 'false' } }))
      .status,
    400
  );
  await f.call('/api/admin/registration', { method: 'PUT', auth: admin, value: { registrationOpen: true } });
  const attempt = await f.call('/api/register', {
    method: 'POST',
    value: { username: 'forgedadmin', password, role: 'admin' }
  });
  assert.equal(attempt.data.user.role, 'member');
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

test('v2 resume confirmation is owner-bound, persists and switches scoring without changing originals', async t => {
  const f = await fixture(t, {
    extract: async file => ({
      text:
        file.name === 'second.pdf'
          ? 'Synthetic graduate. Built Java and C++ application projects and object oriented software systems.'
          : resumeText,
      parser: 'fixture',
      pages: 1
    })
  });
  const a = await f.account('alice'),
    b = await f.account('bob');
  const file = await upload(f, a),
    second = await upload(f, a, 'second.pdf');
  assert.equal((await f.call('/api/resume', { auth: a })).data, null);
  assert.equal((await f.call(`/api/files/${file.id}/parse`, { method: 'POST', auth: b, value: {} })).status, 404);
  const parsed = (await f.call(`/api/files/${file.id}/parse`, { method: 'POST', auth: a, value: {} })).data;
  assert.equal(
    (await f.call('/api/resume/activate', { method: 'POST', auth: a, value: { ...parsed, confirmed: false } })).status,
    409
  );
  assert.equal(
    (
      await f.call('/api/resume/activate', {
        method: 'POST',
        auth: a,
        value: { ...parsed, confirmed: true, textHash: 'wrong' }
      })
    ).status,
    409
  );
  assert.equal(
    (await f.call('/api/resume/activate', { method: 'POST', auth: b, value: { ...parsed, confirmed: true } })).status,
    404
  );
  assert.equal(
    (await f.call('/api/resume/activate', { method: 'POST', auth: a, value: { ...parsed, confirmed: true } })).status,
    200
  );
  const saved = (await f.call('/api/jobs', { method: 'POST', auth: a, value: publicJob })).data;
  assert.equal(saved.match.score, 100);
  assert.equal(saved.match.source.fileId, file.id);
  await f.restart();
  assert.equal((await f.call('/api/resume', { auth: a })).data.fileId, file.id);
  assert.equal((await f.call('/api/resume', { auth: b })).data, null);
  const parsed2 = (await f.call(`/api/files/${second.id}/parse`, { method: 'POST', auth: a, value: {} })).data;
  await f.call('/api/resume/activate', { method: 'POST', auth: a, value: { ...parsed2, confirmed: true } });
  const changed = (await f.call(`/api/jobs/${saved.id}`, { auth: a })).data;
  assert.equal(changed.match.score, 0);
  assert.notEqual(changed.match.source.textHash, saved.match.source.textHash);
  const edited = (
    await f.call(`/api/jobs/${saved.id}`, {
      method: 'PUT',
      auth: a,
      value: { ...publicJob, jd: 'Requirements\nJava required.' }
    })
  ).data;
  assert.equal(edited.match.score, 100);
  assert.notEqual(edited.match.source.jdHash, saved.match.source.jdHash);
  await f.call('/api/resume/clear', { method: 'POST', auth: a, value: {} });
  assert.equal((await f.call(`/api/jobs/${saved.id}`, { auth: a })).data.match.score, null);
  assert.equal((await f.call('/api/files', { auth: a })).data.find(row => row.id === file.id).sha256, file.sha256);
});

test('v2 failed parsing keeps active baseline and logout during parsing cannot store private text', async t => {
  let release, started;
  const wait = new Promise(resolve => {
    started = resolve;
  });
  const f = await fixture(t, {
    extract: async file => {
      if (file.name === 'bad.pdf') throw Object.assign(new Error('Synthetic parse failure'), { status: 422 });
      if (file.name === 'slow.pdf') {
        started();
        await new Promise(resolve => {
          release = resolve;
        });
      }
      return { text: resumeText, parser: 'fixture', pages: 1 };
    }
  });
  const a = await f.account('alice'),
    file = await upload(f, a);
  const parsed = (await f.call(`/api/files/${file.id}/parse`, { method: 'POST', auth: a, value: {} })).data;
  await f.call('/api/resume/activate', { method: 'POST', auth: a, value: { ...parsed, confirmed: true } });
  const bad = await upload(f, a, 'bad.pdf');
  assert.equal((await f.call(`/api/files/${bad.id}/parse`, { method: 'POST', auth: a, value: {} })).status, 422);
  assert.equal((await f.call('/api/resume', { auth: a })).data.fileId, file.id);
  const slow = await upload(f, a, 'slow.pdf'),
    pending = f.call(`/api/files/${slow.id}/parse`, { method: 'POST', auth: a, value: {} });
  await wait;
  await f.call('/api/logout', { method: 'POST', auth: a, value: {} });
  release();
  assert.equal((await pending).status, 401);
  const db = new DatabaseSync(f.database);
  assert.equal(db.prepare('SELECT count(*) n FROM resume_text WHERE file_id=?').get(slow.id).n, 0);
  db.close();
});

test('v2 recommendations do not inherit 2027/GTA/duration rules; preference and deadline filters apply', () => {
  const other = catalogueJob(
    {
      ...publicJob,
      title: 'Data Analyst Co-op',
      url: 'https://example.com/job/2',
      jd: 'SQL data analysis required.',
      deadline: '2020-01-01'
    },
    source
  );
  assert.equal(recommend([publicJob, other], {}, null, new Date('2026-10-03')).length, 1);
  assert.equal(recommend([publicJob], { locations: 'Toronto' }, null).length, 0);
  assert.equal(recommend([publicJob], { locations: 'Toronto, Vancouver', jobTypes: 'intern' }, null).length, 1);
  assert.equal(recommend([publicJob], { jobTypes: 'co-op' }, null).length, 0);
  assert.equal(recommend([publicJob], { jobTypes: 'new grad' }, null).length, 0);
  assert.equal(recommend([publicJob], {}, null)[0].match.score, null);
  assert.equal(catalogueJob({ ...publicJob, location: 'United States' }, source), null);
  assert.equal(catalogueJob({ ...publicJob, title: 'Accountant Intern', jd: 'Accounting and finance.' }, source), null);
  assert.equal(scoreFor({ jd: '' }, { text: resumeText }).score, null);
});

test('v2 public refresh and repeated saves are independent from owner notes and keep partial source history', async t => {
  let time = Date.now(),
    run = 0;
  const f = await fixture(t, {
    now: () => time,
    discover: async () => ({
      jobs: run++ ? [] : [publicJob],
      sources: [{ ...source, status: run === 1 ? 'complete' : 'failed', count: run === 1 ? 1 : 0 }],
      finishedAt: new Date(time).toISOString()
    })
  });
  const a = await f.account('alice'),
    b = await f.account('bob');
  const refresh = async auth => {
    const result = await f.call('/api/recommendations/update', { method: 'POST', auth, value: { trigger: 'manual' } });
    assert.equal(result.status, 202);
    let status;
    do status = (await f.call('/api/discovery/status', { auth })).data;
    while (status.running);
    return { reused: result.data.reused, last: status.runs.at(-1).status };
  };
  assert.deepEqual(await refresh(a), { reused: false, last: 'done' });
  assert.deepEqual(await refresh(b), { reused: true, last: 'done' });
  const saved = (await f.call(`/api/recommendations/${publicJob.id}/prepare`, { method: 'POST', auth: a, value: {} }))
    .data;
  await f.call(`/api/jobs/${saved.id}`, {
    method: 'PUT',
    auth: a,
    value: { ...saved, notes: 'Keep private note', jd: 'My corrected JD' }
  });
  const repeated = (
    await f.call(`/api/recommendations/${publicJob.id}/prepare`, { method: 'POST', auth: a, value: {} })
  ).data;
  assert.equal(repeated.id, saved.id);
  assert.equal(repeated.notes, 'Keep private note');
  assert.equal(repeated.jd, 'My corrected JD');
  assert.deepEqual((await f.call('/api/jobs', { auth: b })).data, []);
  time += 61000;
  assert.deepEqual(await refresh(a), { reused: false, last: 'failed' });
  const results = (await f.call('/api/recommendations', { auth: b })).data;
  assert.equal(results.jobs.length, 1);
  assert.equal(results.jobs[0].stale, false);
  assert.equal(results.jobs[0].notes, undefined);
});

test('v2 source collection reports partial failures and deduplicates normalized URLs', async () => {
  const result = await fetchCatalogue({
    sources: [source, { ...source, id: 'broken' }],
    readBoard: async src => {
      if (src.id === 'broken') throw new Error('secret diagnostics must not be exposed');
      return { status: 'complete', jobs: [publicJob, publicJob] };
    }
  });
  assert.equal(result.jobs.length, 1);
  assert.equal(result.sources.find(row => row.id === 'broken').status, 'failed');
  assert.doesNotMatch(JSON.stringify(result), /secret diagnostics/);
});

test('v2 listing-only records fetch official detail and keep missing text unscored on failure', async () => {
  let calls = 0;
  const result = await fetchCatalogue({
    sources: [source],
    readBoard: async () => ({
      status: 'complete',
      jobs: [
        { ...publicJob, jd: '' },
        { ...publicJob, url: 'https://example.com/job/broken', jd: '' }
      ]
    }),
    readDetail: async raw => {
      calls++;
      if (raw.url.endsWith('broken')) throw new Error('unavailable');
      return { ...raw, jd: 'Requirements\nPython required.' };
    }
  });
  assert.equal(calls, 2);
  assert.equal(result.jobs.length, 2);
  assert.equal(result.sources[0].detailed, 1);
  assert.equal(
    scoreFor(
      result.jobs.find(row => row.detailError),
      { text: resumeText }
    ).score,
    null
  );
});

test('v2 detail failures retain old public text with a visible stale marker; complete empty lists remove only suggestions', t => {
  const store = new WorkspaceStore(resolve('output/test-runs', `v2-catalogue-${randomUUID()}`, 'workspace.sqlite'));
  t.after(() => store.close());
  const sources = [{ ...source, status: 'complete', count: 1 }];
  store.saveCatalogue({ sources, jobs: [publicJob], finishedAt: 'first' });
  const stale = store.saveCatalogue({
    sources,
    jobs: [{ ...publicJob, jd: '', detailError: 'failed' }],
    finishedAt: 'second'
  });
  assert.equal(stale.jobs[0].jd, publicJob.jd);
  assert.equal(stale.jobs[0].stale, true);
  assert.equal(store.saveCatalogue({ sources, jobs: [], finishedAt: 'third' }).jobs.length, 0);
});

async function prepareApplication(f, auth, name = 'application.pdf') {
  const file = await upload(f, auth, name);
  const parsed = (await f.call(`/api/files/${file.id}/parse`, { method: 'POST', auth, value: {} })).data;
  await f.call('/api/resume/activate', { method: 'POST', auth, value: { ...parsed, confirmed: true } });
  const saved = (await f.call('/api/jobs', { method: 'POST', auth, value: publicJob })).data;
  const application = (await f.call(`/api/jobs/${saved.id}/application`, { auth })).data;
  return { file, saved, application };
}
const materialOptions = {
  extract: async () => ({ text: resumeText, parser: 'fixture', pages: 1 }),
  preview: async file => ({
    pages: file.name === 'two.pdf' ? 2 : 1,
    images: file.name === 'two.pdf' ? ['fixture', 'fixture'] : ['fixture']
  })
};

test('v2 school HTTP import supports large pasted tables, enforces CSRF and keeps accounts separate', async t => {
  const f = await fixture(t),
    a = await f.account('alice'),
    b = await f.account('bob');
  const text =
    'Copy notes '.repeat(1800) +
    '\n\tApp Status\tTerm\tID\tJob Title\tOrganization\tOpenings\tLocation\tApp Deadline\t\nShortlist Apply\tApplied\t2028 - Summer\t900111\tSoftware Intern\tSynthetic Employer\t1\tToronto, ON\tOct 31, 2026 11:59 PM\t';
  assert.equal((await f.call('/api/school/preview', { method: 'POST', value: { text } })).status, 401);
  assert.equal(
    (await f.call('/api/school/preview', { method: 'POST', auth: { ...a, csrf: 'wrong' }, value: { text } })).status,
    403
  );
  const preview = await f.call('/api/school/preview', { method: 'POST', auth: a, value: { text } });
  assert.equal(preview.status, 200, preview.text);
  assert.equal(preview.data.rows[0].row.id, '900111');
  const value = {
    text,
    fingerprint: preview.data.fingerprint,
    selections: [{ index: 0, target: 'new' }],
    requestId: randomUUID(),
    confirmed: true
  };
  const saved = await f.call('/api/school/import', { method: 'POST', auth: a, value });
  assert.equal(saved.status, 200, saved.text);
  assert.deepEqual((await f.call('/api/school/import', { method: 'POST', auth: a, value })).data, saved.data);
  assert.equal((await f.call('/api/school', { auth: a })).data[0].row.sourceStatus, 'Applied');
  assert.deepEqual((await f.call('/api/school', { auth: b })).data, []);
  assert.deepEqual(
    (await f.call(`/api/jobs/${saved.data.saved[0].jobId}/application`, { auth: a })).data.submissions,
    []
  );
  await f.restart();
  assert.equal((await f.call('/api/school', { auth: a })).data.length, 1);
});

test('v2 school association preserves frozen applications and reports only personal employer/school confirmations', async t => {
  const f = await fixture(t, materialOptions),
    a = await f.account('alice'),
    b = await f.account('bob'),
    p = await correctionApplication(f, a);
  const text =
    '|Term|ID|Job Title|Organization|Location|App Deadline|\n|---|---|---|---|---|---|\n|2028 - Summer|900222|Developer|Synthetic Company|Vancouver, Canada|Oct 31, 2026 11:59 PM|';
  const preview = (await f.call('/api/school/preview', { auth: a, method: 'POST', value: { text } })).data;
  const value = {
    text,
    fingerprint: preview.fingerprint,
    selections: [{ index: 0, target: `saved:${p.saved.id}` }],
    confirmed: true,
    requestId: randomUUID()
  };
  const foreignPreview = (await f.call('/api/school/preview', { auth: b, method: 'POST', value: { text } })).data;
  assert.equal(
    (
      await f.call('/api/school/import', {
        auth: b,
        method: 'POST',
        value: { ...value, fingerprint: foreignPreview.fingerprint }
      })
    ).status,
    404
  );
  assert.equal((await f.call('/api/school/import', { auth: a, method: 'POST', value })).status, 200);
  assert.deepEqual((await f.call(`${p.prefix}/application`, { auth: a })).data, p.app);
  const school = (await f.call('/api/school', { auth: a })).data[0];
  assert.equal(school.required.includes('school'), true);
  assert.deepEqual(school.submissions, [{ channel: 'employer', date: '2026-01-01' }]);
  await f.call('/api/logout', { auth: a, method: 'POST', value: {} });
  assert.equal((await f.call('/api/school', { auth: a })).status, 401);
});

async function correctionApplication(f, auth) {
  const p = await prepareApplication(f, auth);
  const prefix = `/api/jobs/${p.saved.id}`;
  await f.call(`${prefix}/channel`, { method: 'PUT', auth, value: { channel: 'both' } });
  const input = {
    source: 'manual-confirmation',
    channel: 'employer',
    date: '2026-01-01',
    receipt: 'original receipt',
    resumeName: 'tailored.pdf',
    confirmed: true,
    requestId: randomUUID()
  };
  const submitted = await f.call(`${prefix}/submission-confirmation`, { method: 'POST', auth, value: input });
  assert.equal(submitted.status, 200, submitted.text);
  const record = submitted.data.submissions[0];
  return { ...p, prefix, input, record, app: submitted.data };
}

test('school maintenance HTTP authenticates, previews, audits and retries independently of employer submissions', async t => {
  const f = await fixture(t, materialOptions),
    a = await f.account('alice'),
    b = await f.account('bob'),
    p = await correctionApplication(f, a);
  const text =
    '|Term|ID|Job Title|Organization|Location|App Deadline|\n|---|---|---|---|---|---|\n|2028 - Summer|900333|Developer|Synthetic Company|Toronto|Oct 31, 2026 11:59 PM|';
  const preview = (await f.call('/api/school/preview', { auth: a, method: 'POST', value: { text } })).data;
  await f.call('/api/school/import', {
    auth: a,
    method: 'POST',
    value: {
      text,
      fingerprint: preview.fingerprint,
      selections: [{ index: 0, target: `saved:${p.saved.id}` }],
      confirmed: true,
      requestId: randomUUID()
    }
  });
  const link = (await f.call('/api/school', { auth: a })).data[0],
    path = '/api/school/900333';
  const input = { action: 'unlink', revision: link.revision };
  assert.equal(link.locked, false);
  assert.equal((await f.call(`${path}/change-preview`, { method: 'POST', value: input })).status, 401);
  assert.equal((await f.call(`${path}/change-preview`, { auth: b, method: 'POST', value: input })).status, 404);
  const plan = await f.call(`${path}/change-preview`, { auth: a, method: 'POST', value: input });
  assert.equal(plan.status, 200);
  const value = {
    ...input,
    fingerprint: plan.data.fingerprint,
    reason: '<b>Wrong school link</b>',
    confirmed: true,
    requestId: randomUUID()
  };
  assert.equal((await f.call(`${path}/changes`, { auth: { ...a, csrf: 'bad' }, method: 'POST', value })).status, 403);
  assert.equal((await f.call(`${path}/changes`, { auth: b, method: 'POST', value })).status, 404);
  assert.equal((await f.call(`${path}/changes`, { auth: a, method: 'POST', value })).status, 200);
  await f.restart();
  assert.equal((await f.call(`${path}/changes`, { auth: a, method: 'POST', value })).status, 200);
  assert.deepEqual((await f.call('/api/school', { auth: a })).data, []);
  const history = (await f.call('/api/school/history', { auth: a })).data;
  assert.equal(history.events.length, 2);
  assert.equal(history.events[1].reason, value.reason);
  assert.equal(history.events[1].before.jobId, p.saved.id);
  assert.equal(history.events[1].after, null);
  assert.deepEqual((await f.call('/api/school/history', { auth: b })).data, { events: [], sources: [] });
  assert.deepEqual((await f.call(`${p.prefix}/application`, { auth: a })).data, p.app);
  await f.call('/api/logout', { auth: a, method: 'POST', value: {} });
  assert.equal((await f.call('/api/school/history', { auth: a })).status, 401);
});

test('school maintenance HTTP detects newly submitted school channel and preserves original source through later edits', async t => {
  const f = await fixture(t, { ...materialOptions }),
    a = await f.account('alice'),
    p = await correctionApplication(f, a);
  const text =
    '|Term|ID|Job Title|Organization|Location|App Deadline|\n|---|---|---|---|---|---|\n|2028 - Summer|900444|Developer|Synthetic Company|Toronto|Oct 31, 2026 11:59 PM|';
  const preview = (await f.call('/api/school/preview', { auth: a, method: 'POST', value: { text } })).data;
  await f.call('/api/school/import', {
    auth: a,
    method: 'POST',
    value: {
      text,
      fingerprint: preview.fingerprint,
      selections: [{ index: 0, target: `saved:${p.saved.id}` }],
      confirmed: true,
      requestId: randomUUID()
    }
  });
  const link = (await f.call('/api/school', { auth: a })).data[0],
    path = '/api/school/900444';
  const input = { action: 'unlink', revision: link.revision };
  const plan = (await f.call(`${path}/change-preview`, { auth: a, method: 'POST', value: input })).data;
  const submitted = await f.call(`${p.prefix}/submission-confirmation`, {
    auth: a,
    method: 'POST',
    value: { ...p.input, channel: 'school', schoolRevision: link.revision, requestId: randomUUID() }
  });
  assert.equal(submitted.status, 200);
  assert.equal(
    (
      await f.call(`${path}/changes`, {
        auth: a,
        method: 'POST',
        value: {
          ...input,
          fingerprint: plan.fingerprint,
          confirmed: true,
          reason: 'Old preview',
          requestId: randomUUID()
        }
      })
    ).status,
    409
  );
  const edit = { action: 'update', revision: link.revision, row: { ...link.row, deadlineText: '2026-12-01' } };
  const updatedPlan = await f.call(`${path}/change-preview`, { auth: a, method: 'POST', value: edit });
  assert.equal(updatedPlan.status, 200);
  assert.equal(
    (
      await f.call(`${path}/changes`, {
        auth: a,
        method: 'POST',
        value: {
          ...edit,
          fingerprint: updatedPlan.data.fingerprint,
          reason: 'Extended deadline',
          confirmed: true,
          requestId: randomUUID()
        }
      })
    ).status,
    200
  );
  assert.deepEqual((await f.call(`${p.prefix}/application`, { auth: a })).data, submitted.data);
  const history = (await f.call('/api/school/history', { auth: a })).data;
  assert.equal(history.sources[0].row.deadlineText, link.row.deadlineText);
  assert.equal(history.sources[0].basis, 'manual-confirmation');
});

test('v2 school-only records need explicit channel choice and do not create employer dates', async t => {
  const f = await fixture(t, materialOptions),
    a = await f.account('alice');
  const { saved } = await prepareApplication(f, a);
  await f.call(`/api/jobs/${saved.id}`, { method: 'PUT', auth: a, value: { ...saved, url: '' } });
  let application = (await f.call(`/api/jobs/${saved.id}/application`, { auth: a })).data;
  assert.equal(application.channel, 'unknown');
  await f.call(`/api/jobs/${saved.id}/channel`, { method: 'PUT', auth: a, value: { channel: 'school-only' } });
  const text =
    '|Term|ID|Job Title|Organization|Location|App Deadline|\n|---|---|---|---|---|---|\n|2028 - Summer|900555|Developer|Synthetic Company|Toronto|Oct 31, 2026 11:59 PM|';
  const preview = (await f.call('/api/school/preview', { auth: a, method: 'POST', value: { text } })).data;
  await f.call('/api/school/import', {
    auth: a,
    method: 'POST',
    value: {
      text,
      fingerprint: preview.fingerprint,
      selections: [{ index: 0, target: `saved:${saved.id}` }],
      confirmed: true,
      requestId: randomUUID()
    }
  });
  const link = (await f.call('/api/school', { auth: a })).data[0];
  const value = {
    source: 'manual-confirmation',
    channel: 'school',
    schoolRevision: link.revision,
    date: '2026-10-02',
    confirmed: true,
    requestId: randomUUID()
  };
  const response = await f.call(`/api/jobs/${saved.id}/submission-confirmation`, { method: 'POST', auth: a, value });
  assert.equal(response.status, 200, response.text);
  const recorded = response.data;
  assert.equal(recorded.complete, true);
  assert.equal(recorded.submissions.length, 1);
  assert.equal(recorded.submissions[0].channel, 'school');
  await f.restart();
  assert.deepEqual(
    (await f.call(`/api/jobs/${saved.id}/application`, { auth: a })).data.submissions,
    recorded.submissions
  );
});

test('saved jobs can be hidden and restored without changing history; visibility is owner scoped and persistent', async t => {
  const f = await fixture(t),
    a = await f.account('alice'),
    b = await f.account('bob');
  const j = (
    await f.call('/api/jobs', {
      auth: a,
      method: 'POST',
      value: { company: 'Example', title: 'Developer', notes: 'Keep notes', url: 'https://example.com/job' }
    })
  ).data;
  const path = '/api/jobs/' + j.id + '/visibility';
  const before = (await f.call('/api/jobs/' + j.id + '/application', { auth: a })).data;
  assert.equal((await f.call(path, { auth: b, method: 'PUT', value: { hidden: true } })).status, 404);
  assert.equal((await f.call(path, { auth: a, method: 'PUT', value: { hidden: 'true' } })).status, 400);
  for (const hidden of [true, true, false]) {
    const result = await f.call(path, { auth: a, method: 'PUT', value: { hidden } });
    assert.equal(result.status, 200, result.text);
    assert.equal(result.data.hidden, Number(hidden));
    assert.equal(result.data.notes, j.notes);
    const db = new WorkspaceStore(f.database);
    assert.equal(db.job(a.id, j.id).hidden, Number(hidden));
    db.close();
    assert.deepEqual((await f.call('/api/jobs/' + j.id + '/application', { auth: a })).data, before);
    assert.equal((await f.call('/api/jobs', { auth: a })).data.find(row => row.id === j.id).hidden, Number(hidden));
  }
});

test('school opportunities sync by ID, retain absent rows and reuse linked application history', async t => {
  const f = await fixture(t),
    a = await f.account('alice'),
    b = await f.account('bob');
  const text =
    '|Term|ID|Job Title|Organization|Location|App Deadline|\n|---|---|---|---|---|---|\n|2027 - Summer|123456|Software Developer Intern|Example|Toronto, ON|Oct 31, 2026 11:59 PM|';
  const sync = text => f.syncSchool(a, text);
  assert.equal((await sync(text)).status, 200);
  assert.equal((await sync(text)).status, 200);
  let items = (await f.call('/api/school/opportunities', { auth: a })).data;
  assert.equal(items.length, 1);
  assert.deepEqual((await f.call('/api/school/opportunities', { auth: b })).data, []);
  const start = (auth, item) =>
    f.call('/api/school/opportunities/start', {
      auth,
      method: 'POST',
      value: { schoolId: item.schoolId, fingerprint: item.fingerprint }
    });
  assert.equal((await start(b, items[0])).status, 404);
  const job = (await start(a, items[0])).data;
  assert.equal((await start(a, items[0])).data.id, job.id);
  const before = (await f.call('/api/jobs/' + job.id + '/application', { auth: a })).data;
  await sync(text.replace('Toronto, ON', 'Ottawa, ON'));
  assert.equal((await start(a, items[0])).status, 409);
  items = (await f.call('/api/school/opportunities', { auth: a })).data;
  assert.equal(items[0].row.location, 'Ottawa, ON');
  assert.equal(items[0].jobId, job.id);
  assert.deepEqual((await f.call('/api/jobs/' + job.id + '/application', { auth: a })).data, before);
  await sync(text.replace('123456', '123457'));
  assert.equal((await f.call('/api/school/opportunities', { auth: a })).data.length, 2);
  assert.equal((await sync('invalid')).status, 400);
  assert.equal((await f.call('/api/school/opportunities', { auth: a })).data.length, 2);
});

test('school repaste preserves missing links and returns a fresh matching preview after updating linked rows', async t => {
  const f = await fixture(t),
    a = await f.account('alice');
  const text =
    '|Term|ID|Job Title|Organization|Location|App Deadline|\n|---|---|---|---|---|---|\n|2027 - Summer|223456|Software Developer Intern|Example|Toronto, ON|Oct 31, 2026 11:59 PM|';
  await f.syncSchool(a, text);
  const item = (await f.call('/api/school/opportunities', { auth: a })).data[0];
  await f.call('/api/school/opportunities/start', {
    auth: a,
    method: 'POST',
    value: { schoolId: item.schoolId, fingerprint: item.fingerprint }
  });
  const db = new WorkspaceStore(f.database);
  const link = db.schoolLinks(a.id)[0];
  link.row.url = 'https://school.example/jobs/223456';
  link.row.externalUrl = 'https://example.com/job';
  db.db
    .prepare('UPDATE school_links SET snapshot=? WHERE user_id=? AND school_id=?')
    .run(JSON.stringify(link.row), a.id, item.schoolId);
  db.close();
  const changed = text.replace('Toronto, ON', 'Ottawa, ON');
  const response = await f.syncSchool(a, changed);
  assert.equal(response.status, 200, response.text);
  const records = (await f.call('/api/school', { auth: a })).data;
  assert.equal(records[0].row.externalUrl, link.row.externalUrl);
  assert.equal(records[0].row.url, link.row.url);
  const preview = (await f.call('/api/school/preview', { auth: a, method: 'POST', value: { text: changed } })).data;
  assert.equal(response.data.preview.fingerprint, preview.fingerprint);
  assert.equal(preview.rows[0].sourceChanged, false);
});

test('v2 usability assets load and repeated save prepares one persistent unsubmitted job', async t => {
  const f = await fixture(t),
    a = await f.account('uxcheck');
  assert.equal((await f.call('/src/resume-track.mjs')).status, 200);
  const asset = await f.call('/opportunity.js');
  assert.equal(asset.status, 200);
  assert.match(asset.headers['content-type'], /javascript/);
  const candidate = catalogueJob(
    {
      company: 'Synthetic UX',
      title: 'Software Developer Intern Summer 2027',
      location: 'Toronto, Canada',
      jd: 'Internship term: Summer 2027 for 4 months.',
      url: 'https://jobs.ashbyhq.com/synthetic/ux'
    },
    { id: 'fixture', name: 'Synthetic QA' }
  );
  assert.ok(candidate);
  const db = new WorkspaceStore(f.database);
  db.saveCatalogue({ jobs: [candidate], sources: [], finishedAt: new Date().toISOString() });
  db.close();
  const results = await Promise.all(
    [1, 2].map(() => f.call(`/api/recommendations/${candidate.id}/prepare`, { method: 'POST', auth: a, value: {} }))
  );
  for (const response of results) assert.equal(response.status, 200, response.text);
  assert.equal(results[0].data.id, results[1].data.id);
  const id = results[0].data.id;
  const application = await f.call(`/api/jobs/${id}/application`, { auth: a });
  assert.deepEqual(application.data.submissions, []);
  assert.equal(application.data.versions, undefined);
  await f.restart();
  const saved = await f.call('/api/jobs', { auth: a });
  assert.equal(saved.data.length, 1);
  assert.equal(saved.data[0].id, id);
  assert.equal(saved.data[0].jd, candidate.jd);
});

test('opening a recommendation saves one job and keeps notes without creating an application record', async t => {
  const f = await fixture(t),
    a = await f.account('direct');
  const candidate = catalogueJob(
    {
      company: 'Synthetic Direct',
      title: 'Software Intern',
      location: 'Toronto, Canada',
      url: 'https://example.com/direct',
      jd: 'Software internship Summer 2027 for 4 months.'
    },
    { id: 'fixture', name: 'Fixture' }
  );
  const db = new WorkspaceStore(f.database);
  db.saveCatalogue({ jobs: [candidate], sources: [], finishedAt: new Date().toISOString() });
  db.close();
  const responses = await Promise.all(
    [1, 2].map(() => f.call(`/api/recommendations/${candidate.id}/prepare`, { auth: a, method: 'POST', value: {} }))
  );
  assert.equal(responses[0].status, 200);
  assert.equal(responses[0].data.id, responses[1].data.id);
  const id = responses[0].data.id,
    base = `/api/jobs/${id}`;
  const saved = (await f.call(base, { auth: a })).data;
  assert.equal(
    (await f.call(base, { auth: a, method: 'PUT', value: { ...saved, notes: 'Synthetic persistent draft' } })).status,
    200
  );
  assert.deepEqual((await f.call('/api/applications', { auth: a })).data, []);
  await f.restart();
  assert.equal((await f.call(base, { auth: a })).data.notes, 'Synthetic persistent draft');
  assert.equal((await f.call('/api/jobs', { auth: a })).data.length, 1);
  assert.deepEqual((await f.call('/api/applications', { auth: a })).data, []);
});

test('manual submission requires explicit real-date confirmation and rejects claimed automatic success', async t => {
  const f = await fixture(t, {}),
    a = await f.account('confirm'),
    b = await f.account('other');
  const job = (await f.call('/api/jobs', { auth: a, method: 'POST', value: publicJob })).data;
  const path = `/api/jobs/${job.id}/submission-confirmation`;
  const value = {
    source: 'manual-confirmation',
    confirmed: true,
    channel: 'employer',
    date: '2026-01-01',
    receipt: 'Synthetic success receipt',
    requestId: randomUUID()
  };
  for (const invalid of [
    { confirmed: false },
    { source: 'automatic-success' },
    { source: 'trusted-webhook' },
    { date: '' },
    { date: '2099-01-01' }
  ])
    assert.equal((await f.call(path, { auth: a, method: 'POST', value: { ...value, ...invalid } })).status, 400);
  assert.equal((await f.call(path, { auth: b, method: 'POST', value })).status, 404);
  assert.equal((await f.call(path, { method: 'POST', value })).status, 401);
  assert.deepEqual((await f.call('/api/applications', { auth: a })).data, []);
  const responses = await Promise.all([1, 2].map(() => f.call(path, { auth: a, method: 'POST', value })));
  for (const res of responses) assert.equal(res.status, 200, res.text);
  assert.equal(responses[0].data.submissions[0].id, responses[1].data.submissions[0].id);
  assert.equal(
    (await f.call(path, { auth: a, method: 'POST', value: { ...value, requestId: randomUUID() } })).data.submissions
      .length,
    1
  );
  assert.equal((await f.call(path, { auth: a, method: 'POST', value: { ...value, date: '2026-01-02' } })).status, 409);
  const rows = (await f.call('/api/applications', { auth: a })).data;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].submissions[0].source, 'manual-confirmation');
  assert.equal(rows[0].submissions[0].materialId, null);
  await f.restart();
  assert.equal((await f.call('/api/applications', { auth: a })).data[0].submissions.length, 1);
  const { backupWorkspace, restoreWorkspace } = await import('../src/v2/backup.mjs');
  const backup = resolve('output/test-runs', `confirmed-backup-${randomUUID()}`),
    restore = resolve('output/test-runs', `confirmed-restore-${randomUUID()}`);
  await backupWorkspace(f.database, backup);
  await restoreWorkspace(backup, restore);
  const restored = new WorkspaceStore(resolve(restore, 'workspaces.sqlite'));
  assert.equal(restored.applications(a.id)[0].submissions[0].source, 'manual-confirmation');
  restored.close();
});

test('school confirmation binds the current School ID and preserves its maintenance lock', async t => {
  const f = await fixture(t),
    a = await f.account('schoolconfirm');
  const text =
    '|Term|ID|Job Title|Organization|Location|App Deadline|\n|---|---|---|---|---|---|\n|2027 - Summer|955123|Software Intern|Synthetic|Toronto|Oct 31, 2026 11:59 PM|';
  assert.equal((await f.syncSchool(a, text)).status, 200);
  const item = (await f.call('/api/school/opportunities', { auth: a })).data[0];
  const job = (
    await f.call('/api/school/opportunities/start', {
      auth: a,
      method: 'POST',
      value: { schoolId: item.schoolId, fingerprint: item.fingerprint }
    })
  ).data;
  const base = `/api/jobs/${job.id}`,
    value = {
      source: 'manual-confirmation',
      confirmed: true,
      channel: 'school',
      date: '2026-01-01',
      requestId: randomUUID()
    };
  assert.deepEqual((await f.call('/api/applications', { auth: a })).data, []);
  assert.equal((await f.call(base + '/submission-confirmation', { auth: a, method: 'POST', value })).status, 409);
  const context = (await f.call(base + '/school-context', { auth: a })).data;
  assert.equal(
    (
      await f.call(base + '/submission-confirmation', {
        auth: a,
        method: 'POST',
        value: { ...value, schoolRevision: context.revision }
      })
    ).status,
    200
  );
  const link = (await f.call('/api/school', { auth: a })).data[0];
  assert.equal(link.locked, true);
  assert.equal(link.sources[0].schoolId, '955123');
  assert.equal(
    (
      await f.call('/api/school/955123/change-preview', {
        auth: a,
        method: 'POST',
        value: { action: 'unlink', revision: link.revision }
      })
    ).status,
    409
  );
});

test('confirmation correction withdrawal and restore preserve one record and audit with owner and revision guards', async t => {
  const f = await fixture(t, {}),
    a = await f.account('recoverconfirm'),
    b = await f.account('outsider');
  const job = (await f.call('/api/jobs', { auth: a, method: 'POST', value: publicJob })).data,
    base = `/api/jobs/${job.id}`;
  const original = {
    channel: 'employer',
    date: '2026-01-01',
    receipt: 'original',
    confirmed: true,
    source: 'manual-confirmation',
    requestId: randomUUID()
  };
  const initial = (await f.call(base + '/submission-confirmation', { auth: a, method: 'POST', value: original })).data
    .submissions[0];
  const path = base + `/submission-confirmations/${initial.id}/changes`;
  const correction = {
    action: 'correct',
    revision: 0,
    date: '2026-01-02',
    receipt: 'corrected',
    confirmed: true,
    reason: 'Wrong day',
    requestId: randomUUID()
  };
  assert.equal((await f.call(path, { auth: b, method: 'POST', value: correction })).status, 404);
  assert.equal((await f.call(path, { auth: { ...a, csrf: 'wrong' }, method: 'POST', value: correction })).status, 403);
  assert.equal(
    (await f.call(path, { auth: a, method: 'POST', value: { ...correction, confirmed: false } })).status,
    400
  );
  const corrected = await f.call(path, { auth: a, method: 'POST', value: correction });
  assert.equal(corrected.status, 200, corrected.text);
  assert.equal(corrected.data.submissions[0].revision, 1);
  assert.equal(
    (await f.call(path, { auth: a, method: 'POST', value: correction })).data.submissions[0].corrections.length,
    1
  );
  assert.equal(
    (await f.call(path, { auth: a, method: 'POST', value: { ...correction, requestId: randomUUID() } })).status,
    409
  );
  const withdraw = { action: 'withdraw', revision: 1, confirmed: true, requestId: randomUUID() };
  const results = await Promise.all([1, 2].map(() => f.call(path, { auth: a, method: 'POST', value: withdraw })));
  for (const result of results) assert.equal(result.status, 200, result.text);
  assert.deepEqual((await f.call('/api/applications', { auth: a })).data, []);
  const history = (await f.call('/api/withdrawn-applications', { auth: a })).data;
  assert.equal(history[0].withdrawn[0].id, initial.id);
  assert.equal(history[0].withdrawn[0].corrections.length, 2);
  assert.deepEqual((await f.call('/api/withdrawn-applications', { auth: b })).data, []);
  assert.equal((await f.call('/api/jobs', { auth: a })).data[0].jd, publicJob.jd);
  // Old confirmation retries cannot revive a withdrawn entry.
  assert.deepEqual(
    (await f.call(base + '/submission-confirmation', { auth: a, method: 'POST', value: original })).data.submissions,
    []
  );
  assert.equal(
    (
      await f.call(base + '/submission-confirmation', {
        auth: a,
        method: 'POST',
        value: { ...original, requestId: randomUUID() }
      })
    ).status,
    409
  );
  const restore = {
    action: 'restore',
    revision: 2,
    date: '2026-01-02',
    receipt: 'corrected',
    confirmed: true,
    requestId: randomUUID()
  };
  assert.equal((await f.call(path, { auth: a, method: 'POST', value: restore })).status, 200);
  const row = (await f.call('/api/applications', { auth: a })).data[0];
  assert.equal(row.submissions[0].id, initial.id);
  assert.equal(row.submissions[0].revision, 3);
  assert.deepEqual((await f.call('/api/withdrawn-applications', { auth: a })).data, []);
  await f.restart();
  assert.equal((await f.call('/api/applications', { auth: a })).data[0].submissions[0].corrections.length, 3);
});

test('local calendar confirmation date accepts the current local day without allowing future or invalid offsets', async t => {
  const f = await fixture(t, { now: () => Date.parse('2026-01-01T23:30:00Z') }),
    a = await f.account('localdate');
  const job = (await f.call('/api/jobs', { auth: a, method: 'POST', value: publicJob })).data,
    path = `/api/jobs/${job.id}/submission-confirmation`;
  const value = {
    source: 'manual-confirmation',
    confirmed: true,
    channel: 'employer',
    date: '2026-01-02',
    timezoneOffset: -60,
    requestId: randomUUID()
  };
  assert.equal((await f.call(path, { auth: a, method: 'POST', value: { ...value, date: '2026-01-03' } })).status, 400);
  assert.equal(
    (await f.call(path, { auth: a, method: 'POST', value: { ...value, timezoneOffset: -900 } })).status,
    400
  );
  const res = await f.call(path, { auth: a, method: 'POST', value });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.data.submissions[0].timezoneOffset, -60);
});

test('withdrawn school confirmations release a mistaken lock but cannot restore onto another school ID', async t => {
  const f = await fixture(t),
    a = await f.account('schoolundo');
  const text =
    '|Term|ID|Job Title|Organization|Location|App Deadline|\n|---|---|---|---|---|---|\n|2027 - Summer|955321|Software Intern|Synthetic|Toronto|Oct 31, 2026 11:59 PM|';
  await f.syncSchool(a, text);
  const item = (await f.call('/api/school/opportunities', { auth: a })).data[0];
  const job = (
      await f.call('/api/school/opportunities/start', {
        auth: a,
        method: 'POST',
        value: { schoolId: item.schoolId, fingerprint: item.fingerprint }
      })
    ).data,
    base = `/api/jobs/${job.id}`;
  const context = (await f.call(base + '/school-context', { auth: a })).data;
  const initial = (
    await f.call(base + '/submission-confirmation', {
      auth: a,
      method: 'POST',
      value: {
        source: 'manual-confirmation',
        confirmed: true,
        channel: 'school',
        date: '2026-01-01',
        schoolRevision: context.revision,
        requestId: randomUUID()
      }
    })
  ).data.submissions[0];
  const path = base + `/submission-confirmations/${initial.id}/changes`;
  await f.call(path, {
    auth: a,
    method: 'POST',
    value: { action: 'withdraw', revision: 0, confirmed: true, requestId: randomUUID() }
  });
  const link = (await f.call('/api/school', { auth: a })).data[0];
  assert.equal(link.locked, false);
  const plan = (
    await f.call('/api/school/955321/change-preview', {
      auth: a,
      method: 'POST',
      value: { action: 'unlink', revision: link.revision }
    })
  ).data;
  assert.equal(
    (
      await f.call('/api/school/955321/changes', {
        auth: a,
        method: 'POST',
        value: {
          action: 'unlink',
          revision: link.revision,
          fingerprint: plan.fingerprint,
          confirmed: true,
          reason: 'Wrong link',
          requestId: randomUUID()
        }
      })
    ).status,
    200
  );
  assert.equal(
    (
      await f.call(path, {
        auth: a,
        method: 'POST',
        value: {
          action: 'restore',
          revision: 1,
          date: '2026-01-01',
          confirmed: true,
          schoolRevision: null,
          requestId: randomUUID()
        }
      })
    ).status,
    409
  );
  const otherText = text.replace('955321', '955322');
  const preview = (await f.call('/api/school/preview', { auth: a, method: 'POST', value: { text: otherText } })).data;
  assert.equal(
    (
      await f.call('/api/school/import', {
        auth: a,
        method: 'POST',
        value: {
          text: otherText,
          fingerprint: preview.fingerprint,
          selections: [{ index: 0, target: `saved:${job.id}` }],
          confirmed: true,
          requestId: randomUUID()
        }
      })
    ).status,
    200
  );
  const changed = (await f.call(base + '/school-context', { auth: a })).data;
  assert.equal(
    (
      await f.call(path, {
        auth: a,
        method: 'POST',
        value: {
          action: 'restore',
          revision: 1,
          date: '2026-01-01',
          confirmed: true,
          schoolRevision: changed.revision,
          requestId: randomUUID()
        }
      })
    ).status,
    409
  );
});

test('dashboard has no preference or capacity UI and keeps saved preferences', async t => {
  const f = await fixture(t),
    a = await f.account('dashboard');
  const preferences = { direction: 'cs', locations: 'Toronto', jobTypes: 'intern' };
  const saved = () => {
    const s = new WorkspaceStore(f.database);
    try {
      return s.preferences(a.id);
    } finally {
      s.close();
    }
  };
  const db = new WorkspaceStore(f.database);
  db.db.prepare('UPDATE users SET preferences=? WHERE id=?').run(JSON.stringify(preferences), a.id);
  db.close();
  const html = (await f.call('/')).text;
  for (const removed of [
    'data-tab="data"',
    'data-tab="preferences"',
    'id="data-tab"',
    'id="preferences-tab"',
    'id="preferences-form"'
  ])
    assert.equal(html.includes(removed), false, removed);
  for (const required of [
    'id="discovery-filters"',
    'id="school-filters"',
    'id="confirmation-form"',
    'id="applications-list"',
    'class="opportunity-grid"',
    'href="#page-content"'
  ])
    assert.ok(html.includes(required), required);
  const code = (await f.call('/app.js')).text;
  assert.doesNotMatch(code, /preferences-form|data-usage|refreshUsage/);
  for (const path of ['/api/preferences', '/api/data/usage', '/api/data/export', '/api/data/migrations'])
    assert.equal((await f.call(path, { auth: a })).status, 404, path);
  assert.deepEqual((await f.call('/api/applications', { auth: a })).data, []);
  await f.restart();
  assert.deepEqual(saved(), preferences);
});

test('unified discovery HTTP updates from school import and protects private IDs across accounts', async t => {
  const f = await fixture(t),
    a = await f.account('unified_a'),
    b = await f.account('unified_b');
  const text =
    '|Term|ID|Job Title|Organization|Location|App Deadline|\n|---|---|---|---|---|---|\n|2027 - Summer|955123|Software Intern|Synthetic School Only|Toronto||';
  const imported = await f.syncSchool(a, text);
  assert.equal(imported.status, 200, imported.text);
  const data = (await f.call('/api/recommendations', { auth: a })).data;
  assert.equal(data.jobs.length, 1);
  assert.equal(data.jobs[0].hasSchool, true);
  assert.equal((await f.call('/api/recommendations', { auth: b })).data.jobs.length, 0);
  assert.equal(
    (await f.call('/api/recommendations/' + data.jobs[0].id + '/prepare', { method: 'POST', auth: b, value: {} }))
      .status,
    404
  );
  const prepared = await f.call('/api/recommendations/' + data.jobs[0].id + '/prepare', {
    method: 'POST',
    auth: a,
    value: {}
  });
  assert.equal(prepared.status, 200, prepared.text);
  assert.equal((await f.call('/api/applications', { auth: a })).data.length, 0);
  const confirmed = await f.call('/api/jobs/' + prepared.data.id + '/submission-confirmation', {
    method: 'POST',
    auth: a,
    value: {
      source: 'manual-confirmation',
      confirmed: true,
      channel: 'employer',
      date: '2026-01-01',
      receipt: 'Synthetic receipt',
      requestId: randomUUID()
    }
  });
  assert.equal(confirmed.status, 200, confirmed.text);
  const records = (await f.call('/api/applications', { auth: a })).data;
  await f.syncSchool(a, text);
  await f.restart();
  assert.equal((await f.call('/api/recommendations', { auth: a })).data.jobs.length, 0);
  assert.deepEqual((await f.call('/api/applications', { auth: a })).data, records);
});

test('portal submitted HTTP import groups channel records and removes pending school/discovery entries', async t => {
  const f = await fixture(t),
    a = await f.account('portal_a'),
    b = await f.account('portal_b');
  const text =
    '|Term|ID|Job Title|Organization|Location|App Deadline|App Status|\n|---|---|---|---|---|---|---|\n|2027 - Summer|955777|Software Intern|Synthetic Portal|Toronto|2026-12-31|Application Submitted|';
  const imported = await f.syncSchool(a, text);
  assert.equal(imported.status, 200, imported.text);
  assert.equal(imported.data.submissions.added, 1);
  const rows = (await f.call('/api/applications', { auth: a })).data;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].submissions[0].channel, 'school');
  assert.equal(rows[0].submissions[0].date, '');
  assert.equal((await f.call('/api/school/opportunities', { auth: a })).data.length, 0);
  assert.equal((await f.call('/api/recommendations', { auth: a })).data.jobs.length, 0);
  assert.equal((await f.call('/api/applications', { auth: b })).data.length, 0);
  assert.equal((await f.syncSchool(a, text)).data.submissions.existing, 1);
});

test('opening refresh HTTP is asynchronous and coalesces accounts/tabs', async t => {
  let release,
    calls = 0;
  const f = await fixture(t, {
      discover: () => {
        calls++;
        return new Promise(
          resolve =>
            (release = () =>
              resolve({
                jobs: [],
                sources: [{ id: 'synthetic', status: 'complete' }],
                finishedAt: new Date().toISOString()
              }))
        );
      }
    }),
    a = await f.account('open_a'),
    b = await f.account('open_b');
  const post = auth => f.call('/api/recommendations/update', { method: 'POST', auth, value: { trigger: 'open' } });
  assert.equal((await post()).status, 401);
  assert.equal(
    (await f.call('/api/recommendations/update', { method: 'POST', auth: a, value: { trigger: 'scheduled' } })).status,
    400
  );
  const first = await post(a);
  assert.equal(first.status, 202);
  assert.equal(first.data.refreshing, true);
  assert.equal((await post(b)).data.reused, true);
  assert.equal(calls, 1);
  assert.equal((await f.call('/api/recommendations', { auth: a })).status, 200);
  release();
  for (let i = 0; i < 20; i++) {
    const state = (await f.call('/api/discovery/status', { auth: a })).data;
    if (!state.running) break;
    await new Promise(r => setTimeout(r, 5));
  }
  assert.equal((await post(a)).data.reused, true);
  assert.equal(calls, 1);
  const html = (await f.call('/')).text,
    code = (await f.call('/discovery.js')).text;
  assert.doesNotMatch(html, /id="discovery-toggle"|id="discovery-reload"/);
  assert.match(html, /id="refresh-status"/);
  assert.match(code, /updates.refresh\('open'\)/);
  assert.equal((await f.call('/refresh-controller.js')).status, 200);
});

test('school list HTTP writes require confirmed current preview and replay a lost response exactly', async t => {
  const f = await fixture(t),
    a = await f.account('previewqa');
  const text =
    '|Term|ID|Job Title|Organization|Location|App Status|\n|---|---|---|---|---|---|\n|Summer 2027|900123|Software Intern|Synthetic|Toronto|Application Submitted|';
  assert.equal((await f.call('/api/school/opportunities', { auth: a, method: 'POST', value: { text } })).status, 400);
  const plan = (await f.call('/api/school/preview', { auth: a, method: 'POST', value: { text } })).data.listImport;
  assert.equal(plan.counts.schoolSubmissions, 1);
  assert.equal((await f.call('/api/applications', { auth: a })).data.length, 0);
  const value = { text, fingerprint: plan.fingerprint, requestId: randomUUID(), confirmed: true };
  assert.equal(
    (
      await f.call('/api/school/opportunities', {
        auth: a,
        method: 'POST',
        value: { ...value, text: text.replace('900123', '900124') }
      })
    ).status,
    409
  );
  const first = await f.call('/api/school/opportunities', { auth: a, method: 'POST', value });
  assert.equal(first.status, 200, first.text);
  const second = await f.call('/api/school/opportunities', { auth: a, method: 'POST', value });
  assert.deepEqual(second.data, first.data);
  assert.equal((await f.call('/api/applications', { auth: a })).data.length, 1);
});

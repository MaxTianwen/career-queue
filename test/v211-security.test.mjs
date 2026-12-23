import { accountSnapshot } from './helpers/account-snapshot.mjs';
import { mkdir } from 'node:fs/promises';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { once } from 'node:events';
import { request } from 'node:http';
import { WorkspaceStore } from '../src/v2/store.mjs';
import { workspaceServer } from '../src/v2/server.mjs';
import { backupWorkspace, restoreWorkspace } from '../src/v2/backup.mjs';
import { addMember } from './helpers/accounts.mjs';
const password = 'Synthetic security password 2026!';
async function fixture(t, options = {}) {
  const database = resolve('output/test-runs', 'security-' + randomUUID(), 'db.sqlite');
  let time = options.initialTime ?? Date.now();
  const s = new WorkspaceStore(database, { now: () => time });
  t.after(() => s.close());
  const admin = await s.createAdmin({ username: 'operator', password }),
    root = await s.authenticate({ username: 'operator', password });
  const member = name => addMember(s, name, password);
  const server = workspaceServer({
    database,
    now: () => time,
    discover: async () => ({ jobs: [], sources: [] }),
    ...options
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(r => server.close(r)));
  async function call(path, { auth, method = 'GET', value, headers = {} } = {}) {
    const origin = 'http://127.0.0.1:' + server.address().port;
    return new Promise((done, reject) => {
      const req = request(
        origin + path,
        {
          method,
          headers: {
            Origin: origin,
            ...(auth ? { Cookie: 'cq_v2_session=' + auth.token, 'X-CQ-CSRF': auth.csrf } : {}),
            ...(value !== undefined ? { 'Content-Type': 'application/json' } : {}),
            ...headers
          }
        },
        res => {
          const parts = [];
          res.on('data', x => parts.push(x));
          res.on('end', () => {
            const text = Buffer.concat(parts).toString();
            done({
              status: res.statusCode,
              headers: res.headers,
              text,
              data: res.headers['content-type']?.includes('json') ? JSON.parse(text) : null
            });
          });
        }
      );
      req.on('error', reject);
      req.end(value === undefined ? undefined : JSON.stringify(value));
    });
  }
  return { s, root, admin, member, call, database, advance: n => (time += n) };
}
test('an account an earlier version disabled stays signed out and keeps its data', async t => {
  const f = await fixture(t),
    a = await f.member('alice'),
    b = await f.member('bob'),
    job = f.s.saveJob(a.user.id, { company: 'Retain', title: 'Intern' });
  const pending = f.s.authenticate({ username: 'alice', password });
  f.s.db.prepare('UPDATE users SET disabled_at=1,auth_revision=auth_revision+1 WHERE id=?').run(a.user.id);
  await assert.rejects(pending, { status: 401 });
  assert.equal(f.s.session(a.token), null);
  assert.equal((await f.call('/api/jobs', { auth: a })).status, 401);
  await assert.rejects(f.s.authenticate({ username: 'alice', password }), { status: 401 });
  assert.ok(f.s.session(b.token));
  assert.equal(f.s.job(a.user.id, job.id).title, 'Intern');

  const folder = resolve('output/test-runs', 'security-backup-' + randomUUID());
  await mkdir(folder, { recursive: true });
  await backupWorkspace(f.database, folder + '/backup');
  await restoreWorkspace(folder + '/backup', folder + '/restored');
  const restored = new WorkspaceStore(folder + '/restored/workspaces.sqlite');
  try {
    assert.equal(restored.session(b.token), null);
    await assert.rejects(restored.authenticate({ username: 'alice', password }), { status: 401 });
    assert.ok((await restored.authenticate({ username: 'bob', password })).token);
  } finally {
    restored.close();
  }
});
test('account-scoped limits survive restart and one account cannot exhaust another; forwarded IP cannot bypass real source budget', async t => {
  const f = await fixture(t);
  for (let i = 0; i < 20; i++)
    assert.equal(
      (
        await f.call('/api/login', {
          method: 'POST',
          value: { username: 'no', password: '' },
          headers: { 'X-Forwarded-For': 'test-' + i }
        })
      ).status,
      400
    );
  const blocked = await f.call('/api/login', { method: 'POST', value: { username: 'no', password: '' } });
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.headers['retry-after']) > 0);
  const reopened = new WorkspaceStore(f.database);
  try {
    assert.throws(() => reopened.reserveAuth('no', '127.0.0.1'), { status: 429 });
  } finally {
    reopened.close();
  }
  assert.equal((await f.call('/api/login', { method: 'POST', value: { username: 'operator', password } })).status, 200);
  for (let i = 0; i < 79; i++)
    await f.call('/api/login', {
      method: 'POST',
      value: { username: 'unknown' + i, password: '' },
      headers: { 'X-Forwarded-For': '192.0.2.' + i }
    });
  assert.equal(
    (
      await f.call('/api/login', {
        method: 'POST',
        value: { username: 'another', password: '' },
        headers: { 'X-Forwarded-For': '203.0.113.2' }
      })
    ).status,
    429
  );
  f.advance(900001);
  assert.equal((await f.call('/api/login', { method: 'POST', value: { username: 'operator', password } })).status, 200);
});
test('resource limits are per account and kind; repeated refresh requests cannot monopolize the shared runner', async t => {
  const f = await fixture(t),
    a = await f.member('alice'),
    b = await f.member('bob');
  for (let i = 0; i < 20; i++)
    await f.call('/api/recommendations/update', { auth: a, method: 'POST', value: { trigger: 'open' } });
  assert.equal(
    (await f.call('/api/recommendations/update', { auth: a, method: 'POST', value: { trigger: 'open' } })).status,
    429
  );
  assert.equal(
    (await f.call('/api/recommendations/update', { auth: b, method: 'POST', value: { trigger: 'open' } })).status,
    202
  );
  assert.equal((await f.call('/api/jobs', { auth: a })).status, 200);
});
test('owner matrix denies member/admin IDOR, file history, preview and resume mutation; lists, school and catalogue remain private', async t => {
  const f = await fixture(t),
    a = await f.member('alice'),
    b = await f.member('bob'),
    marker = 'PRIVATE_SENTINEL_ALICE';
  const j = f.s.saveJob(a.user.id, {
      company: marker,
      title: 'Software Intern 2027',
      jd: 'Private school JD ' + marker
    }),
    file = f.s.saveFile(a.user.id, 'private.pdf', Buffer.from('%PDF-1.7 ' + marker));
  f.s.syncSchoolOpportunities(
    a.user.id,
    '|Term|ID|Job Title|Organization|Location|\n|---|---|---|---|---|\n|Summer 2027|900123|Software Intern|' +
      marker +
      '|Toronto|'
  );
  const before = accountSnapshot(f.s, a.user.id);
  for (const auth of [b, f.root]) {
    for (const suffix of ['', '/application', '/school-context'])
      assert.equal((await f.call('/api/jobs/' + j.id + suffix, { auth })).status, 404, suffix);
    for (const [method, suffix, value] of [
      ['PUT', '/visibility', { hidden: true }],
      ['PUT', '', { company: 'forged', title: 'x' }],
      ['PUT', '/channel', { channel: 'employer' }]
    ])
      assert.equal((await f.call('/api/jobs/' + j.id + suffix, { auth, method, value })).status, 404, suffix);
    for (const suffix of ['', '/parse', '/view', '/trash', '/restore'])
      assert.equal(
        (
          await f.call('/api/files/' + file.id + suffix, {
            auth,
            method: suffix ? 'POST' : 'GET',
            value: suffix ? { confirmed: true } : undefined
          })
        ).status,
        404,
        suffix
      );
    assert.equal(
      (await f.call('/api/resume/activate', { auth, method: 'POST', value: { fileId: file.id, confirmed: true } }))
        .status,
      404
    );
    for (const path of [
      '/api/jobs',
      '/api/files',
      '/api/files/trash',
      '/api/resume',
      '/api/applications',
      '/api/withdrawn-applications',
      '/api/school',
      '/api/school/opportunities',
      '/api/school/history',
      '/api/recommendations',
      '/api/eligibility/exclusions'
    ]) {
      const response = await f.call(path, { auth });
      assert.equal(response.status, 200, path);
      assert.ok(!response.text.includes(marker), path);
    }
  }
  assert.equal(accountSnapshot(f.s, a.user.id), before);
  assert.ok(!JSON.stringify(f.s.catalogue()).includes(marker));
});
test('each expensive resource has an independent quota per account', async t => {
  const f = await fixture(t);
  for (const [kind, count] of Object.entries({ upload: 30, parse: 30, preview: 120, refresh: 20 })) {
    for (let n = 0; n < count; n++) f.s.security.resource('synthetic-a', kind);
    assert.throws(() => f.s.security.resource('synthetic-a', kind), { status: 429 });
    assert.doesNotThrow(() => f.s.security.resource('synthetic-b', kind));
  }
  f.advance(300001);
  assert.doesNotThrow(() => f.s.security.resource('synthetic-a', 'upload'));
});

test('confirmation changes and file view reject both member and admin cross-owner IDs without side effects', async t => {
  let previews = 0;
  const f = await fixture(t, {
      initialTime: Date.parse('2026-10-17T01:00:00Z'),
      preview: async () => {
        previews++;
        return { pages: 1, images: ['synthetic-owner-preview'] };
      }
    }),
    a = await f.member('alice'),
    b = await f.member('bob');
  const j = f.s.saveJob(a.user.id, { company: 'PRIVATE_CONFIRMATION_OWNER', title: 'Intern' }),
    file = f.s.saveFile(a.user.id, 'private.pdf', Buffer.from('%PDF-1.7 synthetic owner'));
  const confirmation = {
    source: 'manual-confirmation',
    confirmed: true,
    channel: 'employer',
    date: new Date(f.s.now()).toISOString().slice(0, 10),
    timezoneOffset: 0,
    receipt: 'PRIVATE_RECEIPT_OWNER',
    requestId: randomUUID()
  };
  f.s.confirmSubmission(a.user.id, j.id, confirmation);
  const record = f.s.application(a.user.id, j.id).submissions[0];
  assert.ok(record.id);
  const before = () => accountSnapshot(f.s, a.user.id);
  const snapshot = before();
  for (const auth of [b, f.root]) {
    const ownJob = f.s.saveJob(auth.user.id, { company: 'Other', title: 'Intern' });
    for (const jobId of [j.id, ownJob.id])
      for (const action of ['correct', 'withdraw', 'restore']) {
        const r = await f.call('/api/jobs/' + jobId + '/submission-confirmations/' + record.id + '/changes', {
          auth,
          method: 'POST',
          value: { action, confirmed: true, revision: 0, requestId: randomUUID(), date: confirmation.date }
        });
        assert.equal(r.status, 404);
        assert(!r.text.includes('PRIVATE_RECEIPT_OWNER'));
      }
    assert.equal(
      (
        await f.call('/api/jobs/' + j.id + '/submission-confirmation', {
          auth,
          method: 'POST',
          value: { ...confirmation, requestId: randomUUID() }
        })
      ).status,
      404
    );
    for (const suffix of ['view', 'trash', 'restore'])
      assert.equal(
        (
          await f.call('/api/files/' + file.id + '/' + suffix, {
            auth,
            method: 'POST',
            value: { confirmed: true, name: file.name, sha256: file.sha256 }
          })
        ).status,
        404,
        suffix
      );
    assert.equal((await f.call('/api/files/' + file.id, { auth, method: 'DELETE' })).status, 404);
    assert.equal((await f.call('/api/jobs/' + j.id, { auth, method: 'DELETE' })).status, 404);
    for (const path of ['/api/applications', '/api/withdrawn-applications'])
      assert(!(await f.call(path, { auth })).text.includes('PRIVATE_CONFIRMATION_OWNER'));
  }
  assert.equal(previews, 0);
  assert.equal(before(), snapshot);
  assert.equal((await f.call('/api/files/' + file.id + '/view', { auth: a, method: 'POST', value: {} })).status, 200);
  assert.equal(previews, 1);
  assert.equal(
    (
      await f.call('/api/jobs/' + j.id + '/submission-confirmations/' + record.id + '/changes', {
        auth: a,
        method: 'POST',
        value: { action: 'withdraw', confirmed: true, revision: 0, requestId: randomUUID() }
      })
    ).status,
    200
  );
  assert.equal(f.s.applications(a.user.id).length, 0);
  assert.equal(f.s.withdrawnApplications(a.user.id).length, 1);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { resolve } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { WorkspaceStore } from '../src/v2/store.mjs';
import { FILE_BYTES } from '../src/v2/store/shared.mjs';
import { addMember } from './helpers/accounts.mjs';
import { password, job, upload, fixture } from './helpers/workspace.mjs';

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

test('v2 file quota and immutable versions are enforced per owner', async t => {
  const database = resolve('output/test-runs', `v2-quota-${randomUUID()}`, 'workspace.sqlite');
  const store = new WorkspaceStore(database);
  t.after(() => store.close());
  const a = await addMember(store, 'alice', password),
    b = await addMember(store, 'bob', password);
  const bytes = Buffer.alloc(FILE_BYTES);
  bytes.write('%PDF-1.7');
  const files = Array.from({ length: 4 }, () => store.saveFile(a.user.id, 'resume.pdf', bytes));
  assert.equal(new Set(files.map(f => f.id)).size, 4);
  assert.throws(() => store.saveFile(a.user.id, 'resume.pdf', bytes), { status: 409 });
  assert.throws(() => store.saveFile(a.user.id, 'resume.pdf', Buffer.alloc(FILE_BYTES + 1)), { status: 413 });
  assert.equal(store.saveFile(b.user.id, 'resume.pdf', bytes).size, FILE_BYTES);
  assert.equal(store.files(a.user.id).length, 4);
});

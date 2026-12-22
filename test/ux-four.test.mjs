import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { WorkspaceStore } from '../src/v2/store.mjs';
import { startWorkspace } from '../src/v2/server.mjs';
import { backupWorkspace, restoreWorkspace } from '../src/v2/backup.mjs';
import { refreshController } from '../web/v2/refresh-controller.js';
const bytes = Buffer.from('%PDF-1.7 synthetic'),
  password = 'Synthetic purpose password!';
async function fixture(t, disk = false) {
  const path = disk ? resolve('output/test-runs', randomUUID(), 'db.sqlite') : ':memory:',
    s = new WorkspaceStore(path);
  t.after(() => s.close());
  const a = await s.createAdmin({ username: 'alice', password }),
    b = await s.createAdmin({ username: 'bob', password });
  return { s, a: a.id, b: b.id, path };
}
test('purpose is explicit, never guessed from misleading names; old unknown and parsed text remain unclassified', async t => {
  const { s, a } = await fixture(t),
    cover = s.saveFile(a, 'resume.pdf', bytes, 'cover'),
    resume = s.saveFile(a, 'cover-letter.pdf', bytes, 'resume'),
    old = s.saveFile(a, 'Resume.pdf', bytes);
  assert.equal(cover.kind, 'cover');
  assert.equal(resume.kind, 'resume');
  assert.equal(old.kind, 'unknown');
  s.saveParsed(a, old.id, { text: 'Synthetic text '.repeat(10), parser: 'test' });
  assert.equal(s.files(a).find(f => f.id === old.id).kind, 'unknown');
  assert.throws(() => s.saveParsed(a, cover.id, { text: 'Synthetic text '.repeat(10), parser: 'test' }), {
    status: 409
  });
  assert.throws(() => s.activateResume(a, { fileId: cover.id }), { status: 409 });
  assert.equal(s.setFileKind(a, old.id, 'cover').kind, 'cover');
  assert.throws(() => s.parsedResume(a, old.id), { status: 409 });
  assert.throws(() => s.saveFile(a, 'bad.pdf', Buffer.from('not pdf'), 'cover'), { status: 400 });
  assert.throws(() => s.saveFile(a, 'valid.pdf', bytes, 'admin'), { status: 400 });
});
test('classification is owner scoped, protects established references, survives trash and backup restore', async t => {
  const { s, a, b, path } = await fixture(t, true),
    f = s.saveFile(a, 'original Chinese 文件.pdf', bytes, 'cover');
  assert.throws(() => s.setFileKind(b, f.id, 'resume'), { status: 404 });
  assert.throws(() => s.setFileKind(a, f.id, 'resume'), { status: 409 });
  s.trashFile(a, f.id, { confirmed: true, name: f.name, sha256: f.sha256 });
  assert.equal(s.files(a, { includeDeleted: true })[0].kind, 'cover');
  s.restoreFile(a, f.id);
  assert.deepEqual(Buffer.from(s.file(a, f.id).bytes), bytes);
  const destination = resolve('output/test-runs', randomUUID()),
    restored = resolve('output/test-runs', randomUUID());
  await backupWorkspace(path, destination);
  await restoreWorkspace(destination, restored);
  const copy = new WorkspaceStore(resolve(restored, 'workspaces.sqlite'));
  try {
    assert.equal(copy.files(a)[0].kind, 'cover');
    assert.equal(copy.files(a)[0].name, f.name);
  } finally {
    copy.close();
  }
});
test('historical material roles classify old files without name guesses or rewriting snapshots', async t => {
  const { s, a } = await fixture(t),
    f = s.saveFile(a, 'x.pdf', bytes),
    j = s.saveJob(a, { company: 'Old', title: 'Intern' });
  const snapshot = JSON.stringify({ resume: { id: 'different' }, cover: { id: f.id } });
  s.db.prepare('INSERT INTO materials VALUES(?,?,?,?,?,?)').run(randomUUID(), a, j.id, 'fingerprint', snapshot, 1);
  assert.equal(s.files(a)[0].kind, 'cover');
  assert.throws(() => s.setFileKind(a, f.id, 'resume'), { status: 409 });
  assert.equal(s.db.prepare('SELECT snapshot FROM materials').get().snapshot, snapshot);
});
test('HTTP file purposes enforce input, session, CSRF and owner isolation', async t => {
  const { s, a, path } = await fixture(t, true),
    server = await startWorkspace({ port: 0, database: path });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(r => server.close(r));
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const login = async username => {
    const r = await fetch(origin + '/api/login', {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password })
      }),
      v = await r.json();
    return { Origin: origin, Cookie: r.headers.get('set-cookie').split(';')[0], 'X-CQ-CSRF': v.csrf };
  };
  const auth = await login('alice'),
    other = await login('bob');
  const upload = await fetch(origin + '/api/files', {
    method: 'POST',
    headers: {
      ...auth,
      'Content-Type': 'application/octet-stream',
      'X-File-Name': 'Resume.pdf',
      'X-File-Kind': 'cover'
    },
    body: bytes
  });
  assert.equal(upload.status, 201);
  const f = await upload.json();
  assert.equal(f.kind, 'cover');
  const change = (h, kind) =>
    fetch(origin + '/api/files/' + f.id + '/kind', {
      method: 'PUT',
      headers: { ...h, 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind })
    });
  assert.equal((await change(other, 'resume')).status, 404);
  assert.equal((await change({ ...auth, 'X-CQ-CSRF': 'bad' }, 'cover')).status, 403);
  assert.equal((await change(auth, 'bad')).status, 400);
  assert.equal(
    (
      await fetch(origin + '/api/files/' + f.id + '/parse', {
        method: 'POST',
        headers: { ...auth, 'Content-Type': 'application/json' },
        body: '{}'
      })
    ).status,
    409
  );
});
test('inspect tracks an existing run, coalesces clicks and handles completion/failure without starting fetch', async () => {
  let requests = 0,
    reads = 0,
    timer,
    release,
    slow = false,
    running = true,
    fail = false;
  const states = [];
  const c = refreshController({
    request: async () => requests++,
    status: async () => {
      reads++;
      if (slow) return new Promise(r => (release = r));
      if (fail) throw Error('offline');
      return { running };
    },
    updated: async () => {},
    changed: x => states.push(x),
    setTimer: fn => ((timer = fn), 1),
    clearTimer: () => (timer = null)
  });
  await c.inspect();
  assert.equal(requests, 0);
  assert.ok(timer);
  slow = true;
  const first = c.inspect();
  assert.equal(c.inspect(), first);
  release({ running: false });
  await first;
  assert.equal(requests, 0);
  slow = false;
  running = false;
  await c.inspect();
  fail = true;
  await c.inspect();
  assert.match(states.at(-1).error, /offline/);
  fail = false;
  await c.inspect();
  assert.equal(requests, 0);
  c.stop();
});

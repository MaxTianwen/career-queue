import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { WorkspaceStore } from '../src/v2/store.mjs';
import { backupWorkspace, restoreWorkspace } from '../src/v2/backup.mjs';
import { addMember } from './helpers/accounts.mjs';

const password = 'Synthetic backup password 2026!';

async function fixture(t) {
  const folder = resolve('output/test-runs', `v2-backup-${randomUUID()}`),
    source = resolve(folder, 'live/workspaces.sqlite');
  const store = new WorkspaceStore(source);
  t.after(() => store.close());
  await store.createAdmin({ username: 'admin', password });
  const a = await store.authenticate({ username: 'admin', password }),
    b = await addMember(store, 'member', password);
  const owner = a.user.id,
    file = store.saveFile(owner, 'same-name.pdf', Buffer.from('%PDF-1.7 synthetic'));
  const parsed = store.saveParsed(owner, file.id, {
    text: 'Synthetic applicant with Python, SQL and data analysis project experience.',
    pages: 1,
    parser: 'fixture'
  });
  store.activateResume(owner, { ...parsed, confirmed: true });
  const job = store.saveJob(owner, {
    company: 'Synthetic Company',
    title: 'Intern',
    jd: 'Python SQL required',
    notes: 'Keep my note'
  });
  store.setApplicationChannel(owner, job.id, { channel: 'both' });
  // A 3.x material version and the submission that used it; 4.x only reads them.
  const materialId = randomUUID();
  store.db
    .prepare('INSERT INTO materials VALUES (?,?,?,?,?,?)')
    .run(materialId, owner, job.id, 'fixture', JSON.stringify({ resume: { id: file.id, name: file.name } }), 1);
  store.db
    .prepare(
      'INSERT INTO submissions(id,user_id,job_id,channel,material_id,submitted_date,receipt,created) VALUES (?,?,?,?,?,?,?,?)'
    )
    .run(randomUUID(), owner, job.id, 'employer', materialId, '2026-01-01', 'Fixture receipt', 1);
  store.confirmSubmission(owner, job.id, {
    channel: 'linkedin',
    date: '2026-01-02',
    resumeName: 'tailored.pdf',
    requestId: randomUUID()
  });
  store.db
    .prepare('UPDATE users SET preferences=? WHERE id=?')
    .run(JSON.stringify({ direction: 'data', locations: 'Toronto', jobTypes: 'intern' }), owner);
  store.saveJob(b.user.id, { company: 'Other Company', title: 'Other Job' });
  return { store, folder, source, owner, a, b, job, file };
}

test('v2 live WAL backup restores independent data, bytes and history without reviving sessions', async t => {
  const f = await fixture(t),
    backupPath = resolve(f.folder, 'backup'),
    restoredPath = resolve(f.folder, 'restored');
  const before = f.store.application(f.owner, f.job.id);
  const manifest = await backupWorkspace(f.source, backupPath);
  assert.equal(manifest.counts.users, 2);
  assert.equal(manifest.counts.submissions, 1);
  assert.equal(before.submissions.length, 2);
  assert.ok(f.store.session(f.a.token)); // The live database is never scrubbed.
  f.store.saveJob(f.owner, { ...f.job, notes: 'Changed after backup' }, f.job.id);
  await restoreWorkspace(backupPath, restoredPath);
  const restored = new WorkspaceStore(resolve(restoredPath, 'workspaces.sqlite'));
  t.after(() => restored.close());
  assert.equal(restored.session(f.a.token), null);
  assert.equal(restored.db.prepare('SELECT count(*) n FROM pdf_reviews').get().n, 0);
  assert.equal((await restored.authenticate({ username: 'admin', password })).user.role, 'admin');
  assert.equal(restored.job(f.owner, f.job.id).notes, 'Keep my note');
  assert.equal(f.store.job(f.owner, f.job.id).notes, 'Changed after backup');
  assert.deepEqual(Buffer.from(restored.file(f.owner, f.file.id).bytes), Buffer.from('%PDF-1.7 synthetic'));
  assert.deepEqual(restored.application(f.owner, f.job.id), before);
  assert.throws(() => restored.file(f.b.user.id, f.file.id), { status: 404 });
  assert.equal(restored.activeResume(f.owner).fileId, f.file.id);
});

test('v2 backup and restore refuse existing destinations and incomplete or changed backups', async t => {
  const f = await fixture(t),
    dest = resolve(f.folder, 'backup');
  await backupWorkspace(f.source, dest);
  await assert.rejects(backupWorkspace(f.source, dest), { code: 'EEXIST' });
  const original = await readFile(f.source);
  await assert.rejects(restoreWorkspace(dest, resolve(f.folder, 'live')), { code: 'EEXIST' });
  assert.deepEqual(await readFile(f.source), original);
  await writeFile(resolve(dest, 'workspaces.sqlite'), Buffer.from('damaged'), { flag: 'a' });
  await assert.rejects(restoreWorkspace(dest, resolve(f.folder, 'bad-restore')), /校验失败/);
  const incomplete = resolve(f.folder, 'incomplete');
  await mkdir(incomplete);
  await assert.rejects(restoreWorkspace(incomplete, resolve(f.folder, 'incomplete-restore')), { code: 'ENOENT' });
});

test('v2 backup rejects a file blob whose recorded digest is corrupt', async t => {
  const f = await fixture(t);
  f.store.db.prepare("UPDATE files SET sha256='invalid' WHERE id=?").run(f.file.id);
  await assert.rejects(backupWorkspace(f.source, resolve(f.folder, 'bad-backup')), /文件内容校验/);
  await assert.rejects(readFile(resolve(f.folder, 'bad-backup/manifest.json')), { code: 'ENOENT' });
});

test('restore ends sessions only in the restored copy and leaves the live data and the backup unchanged', async t => {
  const folder = resolve('output/test-runs', 'restore-copy-' + randomUUID()),
    source = resolve(folder, 'live/db.sqlite'),
    s = new WorkspaceStore(source);
  t.after(() => s.close());
  const password = 'Synthetic restore policy password!',
    a = await addMember(s, 'alice', password),
    job = s.saveJob(a.user.id, { company: 'Retain', title: 'Intern', notes: 'Private note' }),
    file = s.saveFile(a.user.id, 'original.pdf', Buffer.from('%PDF-1.7 synthetic original'));
  const backup = resolve(folder, 'backup'),
    restored = resolve(folder, 'restored');
  await backupWorkspace(source, backup);
  const snapshot = await readFile(resolve(backup, 'workspaces.sqlite'));
  await restoreWorkspace(backup, restored);
  const r = new WorkspaceStore(resolve(restored, 'workspaces.sqlite'));
  try {
    assert.ok(s.session(a.token));
    assert.deepEqual(await readFile(resolve(backup, 'workspaces.sqlite')), snapshot);
    assert.equal(r.session(a.token), null);
    assert.equal(r.job(a.user.id, job.id).notes, 'Private note');
    assert.deepEqual(Buffer.from(r.file(a.user.id, file.id).bytes), Buffer.from('%PDF-1.7 synthetic original'));
    assert.equal((await r.authenticate({ username: 'alice', password })).user.id, a.user.id);
  } finally {
    r.close();
  }
});

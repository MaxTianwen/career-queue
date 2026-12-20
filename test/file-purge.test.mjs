import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { WorkspaceStore } from '../src/v2/store.mjs';

const bytes = Buffer.from('%PDF-1.4\n synthetic file for purge checks'),
  password = 'Synthetic Purge Test Password 2026!';
async function fixture(t) {
  const s = new WorkspaceStore(':memory:');
  s.db.prepare("UPDATE settings SET value=1 WHERE name='registration_open'").run();
  t.after(() => s.close());
  const a = await s.authenticate({ username: 'alice', password }, true),
    b = await s.authenticate({ username: 'bob', password }, true);
  return { s, a: a.user.id, b: b.user.id };
}
const confirm = f => ({ confirmed: true, name: f.name, sha256: f.sha256 });

test('purge removes a trashed file and its parsed text; only the owner, only from the trash', async t => {
  const { s, a, b } = await fixture(t),
    f = s.saveFile(a, 'Synthetic Resume.pdf', bytes, 'resume');
  s.saveParsed(a, f.id, { text: 'Synthetic resume text '.repeat(5), parser: 'test' });
  assert.throws(() => s.purgeFile(a, f.id, confirm(f)), { status: 409 }, 'not in the trash yet');
  s.trashFile(a, f.id, confirm(f));
  assert.equal(s.files(a, { includeDeleted: true })[0].purgeBlocked, null);
  assert.throws(() => s.purgeFile(b, f.id, confirm(f)), { status: 404 });
  assert.throws(() => s.purgeFile(a, f.id, { ...confirm(f), confirmed: false }), { status: 409 });
  assert.throws(() => s.purgeFile(a, f.id, { ...confirm(f), name: 'other.pdf' }), { status: 409 });
  assert.deepEqual(s.purgeFile(a, f.id, confirm(f)), { id: f.id, purged: true });
  assert.equal(s.files(a, { includeDeleted: true }).length, 0);
  assert.equal(s.usage(a).files.count, 0);
  for (const table of ['files', 'resume_text', 'file_trash', 'file_kinds'])
    assert.equal(s.db.prepare(`SELECT count(*) n FROM ${table}`).get().n, 0, table);
});

test('a trashed file still read by history cannot be purged and says why', async t => {
  const { s, a } = await fixture(t),
    f = s.saveFile(a, 'Synthetic Cover.pdf', bytes, 'cover');
  s.trashFile(a, f.id, confirm(f));
  const job = s.saveJob(a, { company: 'Synthetic Co', title: 'Intern' });
  s.db
    .prepare('INSERT INTO materials VALUES (?,?,?,?,?,?)')
    .run(randomUUID(), a, job.id, 'synthetic', JSON.stringify({ coverFileId: f.id }), Date.now());
  const listed = s.files(a, { includeDeleted: true })[0];
  assert.match(listed.purgeBlocked, /申请材料历史.*不能彻底删除/);
  assert.throws(() => s.purgeFile(a, f.id, confirm(f)), { status: 409, message: /不能彻底删除/ });
  assert.equal(s.files(a, { includeDeleted: true }).length, 1);
});

test('active scoring resume reports its use kind so the page can offer to stop it', async t => {
  const { s, a } = await fixture(t),
    f = s.saveFile(a, 'Synthetic Resume.pdf', bytes, 'resume');
  s.saveParsed(a, f.id, { text: 'Synthetic resume text '.repeat(5), parser: 'test' });
  s.db.prepare('INSERT INTO active_resume VALUES (?,?)').run(a, f.id);
  const [listed] = s.files(a);
  assert.equal(listed.useKind, 'active');
  assert.match(listed.deleteBlocked, /请先停用/);
  assert.throws(() => s.trashFile(a, f.id, confirm(f)), { status: 409 });
  s.clearResume(a);
  assert.equal(s.files(a)[0].useKind, null);
  s.trashFile(a, f.id, confirm(f));
});

test('a file only named in a migration receipt can be purged; the receipt keeps its own copy of name and hash', async t => {
  const { s, a } = await fixture(t),
    f = s.saveFile(a, 'resume-legacy-generated.pdf', bytes, 'resume'),
    job = s.saveJob(a, { company: 'Synthetic Co', title: 'Intern' });
  s.recordMigration(a, {
    jobId: job.id,
    sourceKey: 'a'.repeat(24),
    source: 'v1-notion',
    original: { company: 'Synthetic Co', title: 'Intern' },
    documents: [{ fileId: f.id, sha256: f.sha256, version: 'legacy-1' }]
  });
  s.trashFile(a, f.id, confirm(f));
  assert.equal(s.files(a, { includeDeleted: true })[0].purgeBlocked, null);
  s.purgeFile(a, f.id, confirm(f));
  assert.equal(s.files(a, { includeDeleted: true }).length, 0);
  const [receipt] = s.migrationReceipts(a);
  assert.equal(receipt.documents[0].name, 'resume-legacy-generated.pdf');
  assert.equal(receipt.documents[0].sha256, f.sha256);
});

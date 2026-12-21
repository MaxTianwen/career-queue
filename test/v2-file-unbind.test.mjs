import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { WorkspaceStore } from '../src/v2/store.mjs';

function fixture(t) {
  const store = new WorkspaceStore(resolve('output/test-runs', `v2-unbind-${randomUUID()}`, 'db.sqlite'));
  t.after(() => store.close());
  const owner = randomUUID(),
    other = randomUUID();
  for (const id of [owner, other])
    store.db.prepare('INSERT INTO users(id,username,salt,password_hash) VALUES (?,?,?,?)').run(id, id, 's', 'h');
  const upload = name => {
    const file = store.saveFile(owner, name, Buffer.from('%PDF-1.7 synthetic ' + name), 'resume');
    const parsed = store.saveParsed(owner, file.id, {
      text:
        'Synthetic candidate ' +
        name +
        ': built Python and SQL data analysis projects and software services with tests.',
      pages: 1,
      parser: 'fixture'
    });
    return { file, input: { ...parsed, fileId: file.id, fileSha: file.sha256, confirmed: true } };
  };
  return { store, owner, other, upload };
}

test('unbinding a file clears its CS/Data baselines and per-job choices so it can be deleted', t => {
  const { store, owner, other, upload } = fixture(t);
  const a = upload('a.pdf'),
    b = upload('b.pdf');
  store.setResumeBaseline(owner, 'cs', a.input);
  store.setResumeBaseline(owner, 'data', a.input);
  const job1 = store.saveJob(owner, { company: 'Synthetic', title: 'Intern', jd: 'Build services.' });
  const job2 = store.saveJob(owner, { company: 'Synthetic', title: 'Analyst', jd: 'Analyse data.' });
  store.setResumeOverride(owner, job1.id, a.input);
  store.setResumeOverride(owner, job2.id, b.input);
  assert.equal(store.fileUseKind(owner, a.file.id), 'binding');
  assert.throws(() => store.unbindResumeFile(other, a.file.id), { status: 404 });
  assert.deepEqual(store.unbindResumeFile(owner, a.file.id), { tracks: ['cs', 'data'], jobs: 1 });
  assert.equal(store.fileUseKind(owner, a.file.id), null);
  assert.equal(store.fileUseReason(owner, a.file.id), null);
  assert.equal(store.fileUseKind(owner, b.file.id), 'binding', 'other files keep their bindings');
  assert.deepEqual(store.unbindResumeFile(owner, a.file.id), { tracks: [], jobs: 0 });
});

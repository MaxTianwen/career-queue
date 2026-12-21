import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { WorkspaceStore } from '../src/v2/store.mjs';

test('a submission recorded after the fact can be linked to a reviewed material version', t => {
  const store = new WorkspaceStore(resolve('output/test-runs', `v2-link-${randomUUID()}`, 'workspaces.sqlite'));
  t.after(() => store.close());
  const owner = randomUUID(),
    other = randomUUID();
  for (const [id, name] of [
    [owner, 'link_owner'],
    [other, 'link_other']
  ])
    store.db.prepare('INSERT INTO users(id,username,salt,password_hash) VALUES (?,?,?,?)').run(id, name, 'x', 'x');
  const file = store.saveFile(owner, 'cs-2.1.pdf', Buffer.from('%PDF-1.7 synthetic fixture'));
  const parsed = store.saveParsed(owner, file.id, {
    text: 'Synthetic candidate: Java SQL software projects.',
    pages: 1,
    parser: 'fixture'
  });
  store.activateResume(owner, { ...parsed, confirmed: true });
  const job = store.saveJob(owner, {
    company: 'Synthetic Co',
    title: 'Intern - Technology',
    url: 'https://www.linkedin.com/jobs/view/1/',
    notes: '',
    jd: 'Java SQL Oracle'
  });
  store.markPdfViewed(owner, file.id, 1, 'session');
  const material = store.reviewMaterial(
    owner,
    job.id,
    { contextHash: store.materialContext(owner, job.id).hash, resumeFileId: file.id, confirmed: true },
    'session'
  ).versions[0];
  store.confirmSubmission(owner, job.id, {
    source: 'manual-confirmation',
    confirmed: true,
    channel: 'linkedin',
    date: '2026-12-20',
    receipt: '',
    requestId: randomUUID()
  });
  const record = store.application(owner, job.id).submissions[0];
  assert.equal(record.materialId, null);
  assert.deepEqual(store.applications(owner)[0].resumes, []);
  store.linkConfirmationMaterial(owner, job.id, record.id, { materialId: material.id });
  assert.equal(store.application(owner, job.id).submissions[0].linkedMaterialId, material.id);
  assert.equal(store.application(owner, job.id).submissions[0].materialId, null, 'still shown as a confirmation');
  assert.deepEqual(store.applications(owner)[0].resumes, ['cs-2.1.pdf']);
  assert.throws(
    () => store.linkConfirmationMaterial(owner, job.id, record.id, { materialId: randomUUID() }),
    /已审阅的材料版本/
  );
  assert.throws(() => store.linkConfirmationMaterial(other, job.id, record.id, { materialId: material.id }), /不存在/);
  store.linkConfirmationMaterial(owner, job.id, record.id, { materialId: null });
  assert.deepEqual(store.applications(owner)[0].resumes, []);
});

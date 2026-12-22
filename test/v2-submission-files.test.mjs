import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { WorkspaceStore } from '../src/v2/store.mjs';
import { claudeBrief, submissionLine } from '../web/v2/submission-text.js';

function fixture(t) {
  const store = new WorkspaceStore(resolve('output/test-runs', `v2-files-${randomUUID()}`, 'workspaces.sqlite'));
  t.after(() => store.close());
  const owner = randomUUID();
  store.db.prepare('INSERT INTO users(id,username,salt,password_hash) VALUES (?,?,?,?)').run(owner, 'files', 'x', 'x');
  const job = store.saveJob(owner, {
    company: 'Synthetic Co',
    title: 'Data Intern',
    location: 'Toronto, ON',
    url: 'https://example.com/jobs/1',
    notes: '',
    jd: 'SQL Python dashboards'
  });
  const confirm = (input = {}) =>
    store.confirmSubmission(owner, job.id, {
      source: 'manual-confirmation',
      confirmed: true,
      channel: 'employer',
      date: '2026-12-20',
      receipt: '',
      requestId: randomUUID(),
      ...input
    });
  return { store, owner, job, confirm };
}

test('a submission records the resume and cover letter file names sent', t => {
  const { store, owner, job, confirm } = fixture(t);
  const app = confirm({ resumeName: ' Resume_Synthetic_Data.pdf ', coverName: 'Cover_Synthetic.pdf' });
  assert.equal(app.job.company, 'Synthetic Co');
  assert.equal(app.status, '已记录提交');
  const [record] = app.submissions;
  assert.equal(record.resumeName, 'Resume_Synthetic_Data.pdf');
  assert.equal(record.coverName, 'Cover_Synthetic.pdf');
  const [row] = store.applications(owner);
  assert.deepEqual(row.resumes, ['Resume_Synthetic_Data.pdf']);
  assert.deepEqual(row.covers, ['Cover_Synthetic.pdf']);
  // Names are optional.
  const other = store.saveJob(owner, { company: 'B', title: 'Intern', url: '', notes: '', jd: '' });
  store.confirmSubmission(owner, other.id, {
    source: 'manual-confirmation',
    confirmed: true,
    channel: 'linkedin',
    date: '2026-12-20',
    requestId: randomUUID()
  });
  assert.deepEqual(store.applications(owner).find(r => r.jobId === other.id).resumes, []);
  assert.equal(store.application(owner, job.id).submissions.length, 1);
});

test('file names can be corrected later and the change is kept in history', t => {
  const { store, owner, job, confirm } = fixture(t);
  const [record] = confirm({ resumeName: 'old.pdf' }).submissions;
  const change = input =>
    store.changeConfirmation(owner, job.id, record.id, {
      action: 'correct',
      confirmed: true,
      requestId: randomUUID(),
      date: '2026-12-20',
      receipt: '',
      ...input
    });
  const [updated] = change({ revision: 0, resumeName: 'new.pdf', coverName: 'cover.pdf' }).submissions;
  assert.equal(updated.resumeName, 'new.pdf');
  assert.equal(updated.coverName, 'cover.pdf');
  assert.equal(updated.corrections[0].before.resumeName, 'old.pdf');
  assert.throws(() => change({ revision: 1, resumeName: 'new.pdf', coverName: 'cover.pdf' }), /内容没有变化/);
  assert.deepEqual(store.applications(owner)[0].resumes, ['new.pdf']);
});

test('records linked to a 3.x material version keep showing that resume name', t => {
  const { store, owner, job, confirm } = fixture(t);
  const [record] = confirm().submissions;
  const materialId = randomUUID();
  store.db
    .prepare('INSERT INTO materials(id,user_id,job_id,fingerprint,snapshot,created) VALUES (?,?,?,?,?,?)')
    .run(materialId, owner, job.id, 'fixture', JSON.stringify({ resume: { name: 'cs-2.1.pdf' } }), 1);
  store.db.prepare('UPDATE submission_confirmations SET material_id=? WHERE id=?').run(materialId, record.id);
  assert.equal(store.application(owner, job.id).submissions[0].resumeName, 'cs-2.1.pdf');
  assert.deepEqual(store.applications(owner)[0].resumes, ['cs-2.1.pdf']);
});

test('the Claude brief carries the posting and the full JD', () => {
  const job = { company: 'Acme', title: 'Data Intern', location: 'Toronto', url: 'https://x.test/1', jd: ' SQL \n' };
  assert.equal(
    claudeBrief(job),
    'Company: Acme\nPosition: Data Intern\nLocation: Toronto\nPosting: https://x.test/1\n\nJob description:\nSQL'
  );
  assert.match(
    claudeBrief({ company: 'A', title: 'B', jd: '' }),
    /^Company: A\nPosition: B\n\nJob description:\n\(not saved yet\)$/
  );
});

test('a submission line names the files sent', () => {
  assert.equal(
    submissionLine({ channel: 'employer', date: '2026-12-20', resumeName: 'r.pdf', coverName: 'c.pdf', receipt: 'ok' }),
    '官网 · 2026-12-20 · 简历：r.pdf · 求职信：c.pdf · ok'
  );
  assert.equal(
    submissionLine({ channel: 'school', date: '', source: 'school-portal' }),
    '学校 · 提交日期未知 · 学校 Portal 状态'
  );
});

test('3.x material submissions stay readable and count as applied; identities stay owner-scoped', t => {
  const { store, owner, job } = fixture(t);
  const other = randomUUID();
  store.db.prepare('INSERT INTO users(id,username,salt,password_hash) VALUES (?,?,?,?)').run(other, 'other', 'x', 'x');
  const unsubmitted = store.saveJob(owner, { company: 'Not yet', title: 'Intern', url: '', notes: '', jd: '' });
  const materialId = randomUUID();
  store.db
    .prepare('INSERT INTO materials(id,user_id,job_id,fingerprint,snapshot,created) VALUES (?,?,?,?,?,?)')
    .run(materialId, owner, job.id, 'fixture', JSON.stringify({ resume: { name: 'legacy.pdf' } }), 1);
  store.db
    .prepare(
      'INSERT INTO submissions(id,user_id,job_id,channel,material_id,submitted_date,receipt,created) VALUES (?,?,?,?,?,?,?,?)'
    )
    .run(randomUUID(), owner, job.id, 'employer', materialId, '2026-10-02', 'receipt', 1);
  const [record] = store.application(owner, job.id).submissions;
  assert.equal(record.materialId, materialId);
  assert.equal(record.resumeName, 'legacy.pdf');
  const rows = store.applications(owner);
  assert.deepEqual(
    rows.map(row => row.jobId),
    [job.id]
  );
  assert.deepEqual(store.submittedIdentities(owner).jobIds, new Set([job.id]));
  assert.ok(!store.submittedIdentities(owner).jobIds.has(unsubmitted.id));
  assert.equal(store.submittedIdentities(other).jobIds.size, 0);
});

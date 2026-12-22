import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { WorkspaceStore } from '../src/v2/store.mjs';
const paste = (status = 'Shortlist', id = '900001') =>
  '|Term|ID|Job Title|Organization|Location|App Status|\n|---|---|---|---|---|---|\n|Summer 2027|' +
  id +
  '|Software Intern|Synthetic|Toronto|' +
  status +
  '|';
function fixture(t) {
  const path = resolve('output/test-runs', randomUUID(), 'db.sqlite'),
    s = new WorkspaceStore(path, { now: () => Date.parse('2026-10-13T12:00:00Z') }),
    owner = randomUUID();
  s.db.prepare('INSERT INTO users(id,username,salt,password_hash) VALUES(?,?,?,?)').run(owner, owner, 'test', 'test');
  t.after(() => s.close());
  const preview = text => s.schoolPreview(owner, text).listImport,
    request = text => ({ text, fingerprint: preview(text).fingerprint, confirmed: true, requestId: randomUUID() });
  return { s, owner, path, preview, request };
}
test('list preview is read only and distinguishes new, duplicate, changed source status and submission effects', t => {
  const { s, owner, preview, request } = fixture(t);
  const first = preview(paste());
  assert.deepEqual(first.counts, { new: 1, unchanged: 0, updated: 0, statusChanged: 0, schoolSubmissions: 0 });
  assert.equal(s.schoolOpportunities(owner).length, 0);
  assert.equal(s.db.prepare('SELECT count(*) n FROM school_imports').get().n, 0);
  s.confirmSchoolOpportunities(owner, request(paste()));
  assert.equal(preview(paste()).counts.unchanged, 1);
  const changed = preview(paste('Application Submitted'));
  assert.equal(changed.counts.updated, 1);
  assert.equal(changed.counts.statusChanged, 1);
  assert.equal(changed.changes[0].submissionEffect, 'add_school');
  assert.equal(s.applications(owner).length, 0);
  const both = paste() + '\n|Summer 2027|900001|Software Intern|Synthetic|Toronto|Shortlist|';
  assert.equal(preview(both).canConfirm, false);
});
test('confirmation rejects modified text and stale school or withdrawn states without writing', t => {
  const { s, owner, request } = fixture(t);
  const initial = request(paste());
  assert.throws(() => s.confirmSchoolOpportunities(owner, { ...initial, confirmed: false }), { status: 400 });
  assert.throws(() => s.confirmSchoolOpportunities(owner, { ...initial, text: paste('Application Submitted') }), {
    status: 409
  });
  assert.equal(s.schoolOpportunities(owner).length, 0);
  s.syncSchoolOpportunities(owner, paste('Application Submitted'));
  const retry = request(paste('Application Submitted')),
    app = s.applications(owner)[0],
    record = app.submissions[0];
  s.changeConfirmation(owner, app.jobId, record.id, {
    action: 'withdraw',
    confirmed: true,
    revision: 0,
    requestId: randomUUID(),
    schoolRevision: s.schoolContext(owner, app.jobId).revision,
    date: '',
    receipt: 'Synthetic mistaken status'
  });
  assert.throws(() => s.confirmSchoolOpportunities(owner, retry), { status: 409 });
  const plan = s.schoolPreview(owner, retry.text).listImport;
  assert.equal(plan.changes[0].submissionEffect, 'preserve_withdrawn');
  s.confirmSchoolOpportunities(owner, request(retry.text));
  assert.equal(s.applications(owner).length, 0);
  assert.equal(s.pendingSchoolOpportunities(owner).length, 1);
});
test('lost response replay survives restart and cannot reapply after a later user withdrawal', t => {
  const { s, owner, request, path } = fixture(t),
    input = request(paste('Application Submitted'));
  const first = s.confirmSchoolOpportunities(owner, input),
    app = s.applications(owner)[0],
    record = app.submissions[0];
  s.changeConfirmation(owner, app.jobId, record.id, {
    action: 'withdraw',
    confirmed: true,
    revision: 0,
    requestId: randomUUID(),
    schoolRevision: s.schoolContext(owner, app.jobId).revision,
    date: '',
    receipt: 'Synthetic correction'
  });
  const again = new WorkspaceStore(path);
  try {
    assert.deepEqual(again.confirmSchoolOpportunities(owner, input), JSON.parse(JSON.stringify(first)));
    assert.equal(again.applications(owner).length, 0);
    assert.equal(again.db.prepare('SELECT count(*) n FROM school_imports').get().n, 1);
    assert.throws(() => again.confirmSchoolOpportunities(owner, { ...input, text: paste() }), { status: 409 });
  } finally {
    again.close();
  }
});
test('receipt storage failure rolls back school rows, observations and submission writes together', t => {
  const { s, owner, request } = fixture(t),
    input = request(paste('Application Submitted'));
  s.db.exec(
    "CREATE TRIGGER fail_receipt BEFORE INSERT ON school_imports BEGIN SELECT RAISE(ABORT,'Synthetic disk failure'); END"
  );
  assert.throws(() => s.confirmSchoolOpportunities(owner, input), /Synthetic disk failure/);
  assert.equal(s.schoolOpportunities(owner).length, 0);
  assert.equal(s.applications(owner).length, 0);
  assert.equal(s.db.prepare('SELECT count(*) n FROM portal_submission_observations').get().n, 0);
  s.db.exec('DROP TRIGGER fail_receipt');
  assert.equal(s.confirmSchoolOpportunities(owner, input).submissions.added, 1);
});

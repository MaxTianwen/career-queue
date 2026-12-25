import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { WorkspaceStore } from '../src/v2/store.mjs';
import { job, source, publicJob, fixture } from './helpers/workspace.mjs';

test('a submission needs a real date, is saved once however often it is sent, and survives a restart and a backup', async t => {
  const f = await fixture(t, {}),
    a = await f.account('confirm'),
    b = await f.account('other');
  const job = (await f.call('/api/jobs', { auth: a, method: 'POST', value: publicJob })).data;
  const path = `/api/jobs/${job.id}/submission-confirmation`;
  const value = {
    channel: 'employer',
    date: '2026-01-01',
    receipt: 'Synthetic success receipt',
    requestId: randomUUID()
  };
  for (const invalid of [{ date: '' }, { date: '2099-01-01' }, { channel: 'fax' }, { requestId: 'not-an-id' }])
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
  assert.equal(
    (await f.call(path, { auth: a, method: 'POST', value: { ...value, date: '2026-01-02', requestId: randomUUID() } }))
      .status,
    409
  );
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
      value: { schoolId: item.schoolId }
    })
  ).data;
  const base = `/api/jobs/${job.id}`,
    value = {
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
    reason: 'Wrong day',
    requestId: randomUUID()
  };
  assert.equal((await f.call(path, { auth: b, method: 'POST', value: correction })).status, 404);
  assert.equal((await f.call(path, { auth: { ...a, csrf: 'wrong' }, method: 'POST', value: correction })).status, 403);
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
  const withdraw = { action: 'withdraw', revision: 1, requestId: randomUUID() };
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
        value: { schoolId: item.schoolId }
      })
    ).data,
    base = `/api/jobs/${job.id}`;
  const context = (await f.call(base + '/school-context', { auth: a })).data;
  const initial = (
    await f.call(base + '/submission-confirmation', {
      auth: a,
      method: 'POST',
      value: {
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
    value: { action: 'withdraw', revision: 0, requestId: randomUUID() }
  });
  const link = (await f.call('/api/school', { auth: a })).data[0];
  assert.equal(link.locked, false);
  assert.equal(
    (
      await f.call('/api/school/955321/changes', {
        auth: a,
        method: 'POST',
        value: {
          action: 'unlink',
          revision: link.revision,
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
          schoolRevision: changed.revision,
          requestId: randomUUID()
        }
      })
    ).status,
    409
  );
});

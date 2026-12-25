import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { WorkspaceStore } from '../src/v2/store.mjs';
import {
  job,
  source,
  fixture,
  prepareApplication,
  materialOptions,
  correctionApplication
} from './helpers/workspace.mjs';

test('v2 school HTTP import supports large pasted tables, enforces CSRF and keeps accounts separate', async t => {
  const f = await fixture(t),
    a = await f.account('alice'),
    b = await f.account('bob');
  const text =
    'Copy notes '.repeat(1800) +
    '\n\tApp Status\tTerm\tID\tJob Title\tOrganization\tOpenings\tLocation\tApp Deadline\t\nShortlist Apply\tApplied\t2028 - Summer\t900111\tSoftware Intern\tSynthetic Employer\t1\tToronto, ON\tOct 31, 2026 11:59 PM\t';
  assert.equal((await f.call('/api/school/preview', { method: 'POST', value: { text } })).status, 401);
  assert.equal(
    (await f.call('/api/school/preview', { method: 'POST', auth: { ...a, csrf: 'wrong' }, value: { text } })).status,
    403
  );
  const preview = await f.call('/api/school/preview', { method: 'POST', auth: a, value: { text } });
  assert.equal(preview.status, 200, preview.text);
  assert.equal(preview.data.rows[0].row.id, '900111');
  const value = {
    text,
    fingerprint: preview.data.fingerprint,
    selections: [{ index: 0, target: 'new' }],
    requestId: randomUUID()
  };
  const saved = await f.call('/api/school/import', { method: 'POST', auth: a, value });
  assert.equal(saved.status, 200, saved.text);
  assert.deepEqual((await f.call('/api/school/import', { method: 'POST', auth: a, value })).data, saved.data);
  assert.equal((await f.call('/api/school', { auth: a })).data[0].row.sourceStatus, 'Applied');
  assert.deepEqual((await f.call('/api/school', { auth: b })).data, []);
  assert.deepEqual(
    (await f.call(`/api/jobs/${saved.data.saved[0].jobId}/application`, { auth: a })).data.submissions,
    []
  );
  await f.restart();
  assert.equal((await f.call('/api/school', { auth: a })).data.length, 1);
});

test('school maintenance HTTP authenticates, previews, audits and retries independently of employer submissions', async t => {
  const f = await fixture(t, materialOptions),
    a = await f.account('alice'),
    b = await f.account('bob'),
    p = await correctionApplication(f, a);
  const text =
    '|Term|ID|Job Title|Organization|Location|App Deadline|\n|---|---|---|---|---|---|\n|2028 - Summer|900333|Developer|Synthetic Company|Toronto|Oct 31, 2026 11:59 PM|';
  const preview = (await f.call('/api/school/preview', { auth: a, method: 'POST', value: { text } })).data;
  await f.call('/api/school/import', {
    auth: a,
    method: 'POST',
    value: {
      text,
      fingerprint: preview.fingerprint,
      selections: [{ index: 0, target: `saved:${p.saved.id}` }],
      requestId: randomUUID()
    }
  });
  const link = (await f.call('/api/school', { auth: a })).data[0],
    path = '/api/school/900333';
  const input = { action: 'unlink', revision: link.revision };
  assert.equal(link.locked, false);
  assert.equal((await f.call(`${path}/change-preview`, { method: 'POST', value: input })).status, 401);
  assert.equal((await f.call(`${path}/change-preview`, { auth: b, method: 'POST', value: input })).status, 404);
  const plan = await f.call(`${path}/change-preview`, { auth: a, method: 'POST', value: input });
  assert.equal(plan.status, 200);
  const value = {
    ...input,
    reason: '<b>Wrong school link</b>',
    requestId: randomUUID()
  };
  assert.equal((await f.call(`${path}/changes`, { auth: { ...a, csrf: 'bad' }, method: 'POST', value })).status, 403);
  assert.equal((await f.call(`${path}/changes`, { auth: b, method: 'POST', value })).status, 404);
  assert.equal((await f.call(`${path}/changes`, { auth: a, method: 'POST', value })).status, 200);
  await f.restart();
  assert.equal((await f.call(`${path}/changes`, { auth: a, method: 'POST', value })).status, 200);
  assert.deepEqual((await f.call('/api/school', { auth: a })).data, []);
  const history = (await f.call('/api/school/history', { auth: a })).data;
  assert.equal(history.events.length, 2);
  assert.equal(history.events[1].reason, value.reason);
  assert.equal(history.events[1].before.jobId, p.saved.id);
  assert.equal(history.events[1].after, null);
  assert.deepEqual((await f.call('/api/school/history', { auth: b })).data, { events: [], sources: [] });
  assert.deepEqual((await f.call(`${p.prefix}/application`, { auth: a })).data, p.app);
  await f.call('/api/logout', { auth: a, method: 'POST', value: {} });
  assert.equal((await f.call('/api/school/history', { auth: a })).status, 401);
});

test('v2 school-only records need explicit channel choice and do not create employer dates', async t => {
  const f = await fixture(t, materialOptions),
    a = await f.account('alice');
  const { saved } = await prepareApplication(f, a);
  await f.call(`/api/jobs/${saved.id}`, { method: 'PUT', auth: a, value: { ...saved, url: '' } });
  let application = (await f.call(`/api/jobs/${saved.id}/application`, { auth: a })).data;
  assert.equal(application.channel, 'unknown');
  await f.call(`/api/jobs/${saved.id}/channel`, { method: 'PUT', auth: a, value: { channel: 'school-only' } });
  const text =
    '|Term|ID|Job Title|Organization|Location|App Deadline|\n|---|---|---|---|---|---|\n|2028 - Summer|900555|Developer|Synthetic Company|Toronto|Oct 31, 2026 11:59 PM|';
  const preview = (await f.call('/api/school/preview', { auth: a, method: 'POST', value: { text } })).data;
  await f.call('/api/school/import', {
    auth: a,
    method: 'POST',
    value: {
      text,
      fingerprint: preview.fingerprint,
      selections: [{ index: 0, target: `saved:${saved.id}` }],
      requestId: randomUUID()
    }
  });
  const link = (await f.call('/api/school', { auth: a })).data[0];
  const value = {
    channel: 'school',
    schoolRevision: link.revision,
    date: '2026-10-02',
    requestId: randomUUID()
  };
  const response = await f.call(`/api/jobs/${saved.id}/submission-confirmation`, { method: 'POST', auth: a, value });
  assert.equal(response.status, 200, response.text);
  const recorded = response.data;
  assert.equal(recorded.complete, true);
  assert.equal(recorded.submissions.length, 1);
  assert.equal(recorded.submissions[0].channel, 'school');
  await f.restart();
  assert.deepEqual(
    (await f.call(`/api/jobs/${saved.id}/application`, { auth: a })).data.submissions,
    recorded.submissions
  );
});

test('school opportunities sync by ID, retain absent rows and reuse linked application history', async t => {
  const f = await fixture(t),
    a = await f.account('alice'),
    b = await f.account('bob');
  const text =
    '|Term|ID|Job Title|Organization|Location|App Deadline|\n|---|---|---|---|---|---|\n|2027 - Summer|123456|Software Developer Intern|Example|Toronto, ON|Oct 31, 2026 11:59 PM|';
  const sync = text => f.syncSchool(a, text);
  assert.equal((await sync(text)).status, 200);
  assert.equal((await sync(text)).status, 200);
  let items = (await f.call('/api/school/opportunities', { auth: a })).data;
  assert.equal(items.length, 1);
  assert.deepEqual((await f.call('/api/school/opportunities', { auth: b })).data, []);
  const start = (auth, item) =>
    f.call('/api/school/opportunities/start', {
      auth,
      method: 'POST',
      value: { schoolId: item.schoolId }
    });
  assert.equal((await start(b, items[0])).status, 404);
  const job = (await start(a, items[0])).data;
  assert.equal((await start(a, items[0])).data.id, job.id);
  const before = (await f.call('/api/jobs/' + job.id + '/application', { auth: a })).data;
  await sync(text.replace('Toronto, ON', 'Ottawa, ON'));
  items = (await f.call('/api/school/opportunities', { auth: a })).data;
  assert.equal(items[0].row.location, 'Ottawa, ON');
  assert.equal(items[0].jobId, job.id);
  assert.deepEqual((await f.call('/api/jobs/' + job.id + '/application', { auth: a })).data, before);
  await sync(text.replace('123456', '123457'));
  assert.equal((await f.call('/api/school/opportunities', { auth: a })).data.length, 2);
  assert.equal((await sync('invalid')).status, 400);
  assert.equal((await f.call('/api/school/opportunities', { auth: a })).data.length, 2);
});

test('school repaste preserves missing links and returns a fresh matching preview after updating linked rows', async t => {
  const f = await fixture(t),
    a = await f.account('alice');
  const text =
    '|Term|ID|Job Title|Organization|Location|App Deadline|\n|---|---|---|---|---|---|\n|2027 - Summer|223456|Software Developer Intern|Example|Toronto, ON|Oct 31, 2026 11:59 PM|';
  await f.syncSchool(a, text);
  const item = (await f.call('/api/school/opportunities', { auth: a })).data[0];
  await f.call('/api/school/opportunities/start', {
    auth: a,
    method: 'POST',
    value: { schoolId: item.schoolId }
  });
  const db = new WorkspaceStore(f.database);
  const link = db.schoolLinks(a.id)[0];
  link.row.url = 'https://school.example/jobs/223456';
  link.row.externalUrl = 'https://example.com/job';
  db.db
    .prepare('UPDATE school_links SET snapshot=? WHERE user_id=? AND school_id=?')
    .run(JSON.stringify(link.row), a.id, item.schoolId);
  db.close();
  const changed = text.replace('Toronto, ON', 'Ottawa, ON');
  const response = await f.syncSchool(a, changed);
  assert.equal(response.status, 200, response.text);
  const records = (await f.call('/api/school', { auth: a })).data;
  assert.equal(records[0].row.externalUrl, link.row.externalUrl);
  assert.equal(records[0].row.url, link.row.url);
  const preview = (await f.call('/api/school/preview', { auth: a, method: 'POST', value: { text: changed } })).data;
  assert.equal(response.data.preview.fingerprint, preview.fingerprint);
  assert.equal(preview.rows[0].sourceChanged, false);
});

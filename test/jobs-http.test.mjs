import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { WorkspaceStore } from '../src/v2/store.mjs';
import { catalogueJob } from '../src/v2/catalogue.mjs';
import { job, publicJob, resumeText, upload, fixture } from './helpers/workspace.mjs';

test('opening a recommendation saves one job and keeps notes without creating an application record', async t => {
  const f = await fixture(t),
    a = await f.account('direct');
  const candidate = catalogueJob(
    {
      company: 'Synthetic Direct',
      title: 'Software Intern',
      location: 'Toronto, Canada',
      url: 'https://example.com/direct',
      jd: 'Software internship Summer 2027 for 4 months.'
    },
    { id: 'fixture', name: 'Fixture' }
  );
  const db = new WorkspaceStore(f.database);
  db.saveCatalogue({ jobs: [candidate], sources: [], finishedAt: new Date().toISOString() });
  db.close();
  const responses = await Promise.all(
    [1, 2].map(() => f.call(`/api/recommendations/${candidate.id}/prepare`, { auth: a, method: 'POST', value: {} }))
  );
  assert.equal(responses[0].status, 200);
  assert.equal(responses[0].data.id, responses[1].data.id);
  const id = responses[0].data.id,
    base = `/api/jobs/${id}`;
  const saved = (await f.call(base, { auth: a })).data;
  assert.equal(
    (await f.call(base, { auth: a, method: 'PUT', value: { ...saved, notes: 'Synthetic persistent draft' } })).status,
    200
  );
  assert.deepEqual((await f.call('/api/applications', { auth: a })).data, []);
  await f.restart();
  assert.equal((await f.call(base, { auth: a })).data.notes, 'Synthetic persistent draft');
  assert.equal((await f.call('/api/jobs', { auth: a })).data.length, 1);
  assert.deepEqual((await f.call('/api/applications', { auth: a })).data, []);
});

test('saved jobs can be hidden and restored without changing history; visibility is owner scoped and persistent', async t => {
  const f = await fixture(t),
    a = await f.account('alice'),
    b = await f.account('bob');
  const j = (
    await f.call('/api/jobs', {
      auth: a,
      method: 'POST',
      value: { company: 'Example', title: 'Developer', notes: 'Keep notes', url: 'https://example.com/job' }
    })
  ).data;
  const path = '/api/jobs/' + j.id + '/visibility';
  const before = (await f.call('/api/jobs/' + j.id + '/application', { auth: a })).data;
  assert.equal((await f.call(path, { auth: b, method: 'PUT', value: { hidden: true } })).status, 404);
  assert.equal((await f.call(path, { auth: a, method: 'PUT', value: { hidden: 'true' } })).status, 400);
  for (const hidden of [true, true, false]) {
    const result = await f.call(path, { auth: a, method: 'PUT', value: { hidden } });
    assert.equal(result.status, 200, result.text);
    assert.equal(result.data.hidden, Number(hidden));
    assert.equal(result.data.notes, j.notes);
    const db = new WorkspaceStore(f.database);
    assert.equal(db.job(a.id, j.id).hidden, Number(hidden));
    db.close();
    assert.deepEqual((await f.call('/api/jobs/' + j.id + '/application', { auth: a })).data, before);
    assert.equal((await f.call('/api/jobs', { auth: a })).data.find(row => row.id === j.id).hidden, Number(hidden));
  }
});

test('v2 resume confirmation is owner-bound, persists and switches scoring without changing originals', async t => {
  const f = await fixture(t, {
    extract: async file => ({
      text:
        file.name === 'second.pdf'
          ? 'Synthetic graduate. Built Java and C++ application projects and object oriented software systems.'
          : resumeText,
      parser: 'fixture',
      pages: 1
    })
  });
  const a = await f.account('alice'),
    b = await f.account('bob');
  const file = await upload(f, a),
    second = await upload(f, a, 'second.pdf');
  assert.equal((await f.call('/api/resume', { auth: a })).data, null);
  assert.equal((await f.call(`/api/files/${file.id}/parse`, { method: 'POST', auth: b, value: {} })).status, 404);
  const parsed = (await f.call(`/api/files/${file.id}/parse`, { method: 'POST', auth: a, value: {} })).data;
  assert.equal(
    (await f.call('/api/resume/activate', { method: 'POST', auth: a, value: { ...parsed, confirmed: false } })).status,
    409
  );
  assert.equal(
    (
      await f.call('/api/resume/activate', {
        method: 'POST',
        auth: a,
        value: { ...parsed, confirmed: true, textHash: 'wrong' }
      })
    ).status,
    409
  );
  assert.equal(
    (await f.call('/api/resume/activate', { method: 'POST', auth: b, value: { ...parsed, confirmed: true } })).status,
    404
  );
  assert.equal(
    (await f.call('/api/resume/activate', { method: 'POST', auth: a, value: { ...parsed, confirmed: true } })).status,
    200
  );
  const saved = (await f.call('/api/jobs', { method: 'POST', auth: a, value: publicJob })).data;
  assert.equal(saved.match.score, 100);
  assert.equal(saved.match.source.fileId, file.id);
  await f.restart();
  assert.equal((await f.call('/api/resume', { auth: a })).data.fileId, file.id);
  assert.equal((await f.call('/api/resume', { auth: b })).data, null);
  const parsed2 = (await f.call(`/api/files/${second.id}/parse`, { method: 'POST', auth: a, value: {} })).data;
  await f.call('/api/resume/activate', { method: 'POST', auth: a, value: { ...parsed2, confirmed: true } });
  const changed = (await f.call(`/api/jobs/${saved.id}`, { auth: a })).data;
  assert.equal(changed.match.score, 0);
  assert.notEqual(changed.match.source.textHash, saved.match.source.textHash);
  const edited = (
    await f.call(`/api/jobs/${saved.id}`, {
      method: 'PUT',
      auth: a,
      value: { ...publicJob, jd: 'Requirements\nJava required.' }
    })
  ).data;
  assert.equal(edited.match.score, 100);
  assert.notEqual(edited.match.source.jdHash, saved.match.source.jdHash);
  await f.call('/api/resume/clear', { method: 'POST', auth: a, value: {} });
  assert.equal((await f.call(`/api/jobs/${saved.id}`, { auth: a })).data.match.score, null);
  assert.equal((await f.call('/api/files', { auth: a })).data.find(row => row.id === file.id).sha256, file.sha256);
});

test('v2 failed parsing keeps active baseline and logout during parsing cannot store private text', async t => {
  let release, started;
  const wait = new Promise(resolve => {
    started = resolve;
  });
  const f = await fixture(t, {
    extract: async file => {
      if (file.name === 'bad.pdf') throw Object.assign(new Error('Synthetic parse failure'), { status: 422 });
      if (file.name === 'slow.pdf') {
        started();
        await new Promise(resolve => {
          release = resolve;
        });
      }
      return { text: resumeText, parser: 'fixture', pages: 1 };
    }
  });
  const a = await f.account('alice'),
    file = await upload(f, a);
  const parsed = (await f.call(`/api/files/${file.id}/parse`, { method: 'POST', auth: a, value: {} })).data;
  await f.call('/api/resume/activate', { method: 'POST', auth: a, value: { ...parsed, confirmed: true } });
  const bad = await upload(f, a, 'bad.pdf');
  assert.equal((await f.call(`/api/files/${bad.id}/parse`, { method: 'POST', auth: a, value: {} })).status, 422);
  assert.equal((await f.call('/api/resume', { auth: a })).data.fileId, file.id);
  const slow = await upload(f, a, 'slow.pdf'),
    pending = f.call(`/api/files/${slow.id}/parse`, { method: 'POST', auth: a, value: {} });
  await wait;
  await f.call('/api/logout', { method: 'POST', auth: a, value: {} });
  release();
  assert.equal((await pending).status, 401);
  const db = new DatabaseSync(f.database);
  assert.equal(db.prepare('SELECT count(*) n FROM resume_text WHERE file_id=?').get(slow.id).n, 0);
  db.close();
});

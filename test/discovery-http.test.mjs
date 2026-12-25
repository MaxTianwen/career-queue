import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { WorkspaceStore } from '../src/v2/store.mjs';
import { catalogueJob, fetchCatalogue, recommend } from '../src/v2/catalogue.mjs';
import { scoreFor } from '../src/v2/resume.mjs';
import { job, source, publicJob, resumeText, fixture } from './helpers/workspace.mjs';

test('v2 discovery status needs a session and reports refresh runs only', async t => {
  const f = await fixture(t, {
    discover: async () => ({
      jobs: [],
      sources: [{ id: 'test', status: 'complete' }],
      finishedAt: new Date().toISOString()
    })
  });
  const a = await f.account('alice');
  assert.equal((await f.call('/api/discovery/status')).status, 401);
  const status = (await f.call('/api/discovery/status', { auth: a })).data;
  assert.deepEqual(Object.keys(status).sort(), ['broken', 'running', 'runs']);
  for (const path of ['/api/discovery/tick', '/api/discovery/settings'])
    assert.equal((await f.call(path, { method: 'POST', auth: a, value: {} })).status, 404);
});

test('v2 recommendations do not inherit 2027/GTA/duration rules; preference and deadline filters apply', () => {
  const other = catalogueJob(
    {
      ...publicJob,
      title: 'Data Analyst Co-op',
      url: 'https://example.com/job/2',
      jd: 'SQL data analysis required.',
      deadline: '2020-01-01'
    },
    source
  );
  assert.equal(recommend([publicJob, other], {}, null, new Date('2026-10-03')).length, 1);
  assert.equal(recommend([publicJob], { locations: 'Toronto' }, null).length, 0);
  assert.equal(recommend([publicJob], { locations: 'Toronto, Vancouver', jobTypes: 'intern' }, null).length, 1);
  assert.equal(recommend([publicJob], { jobTypes: 'co-op' }, null).length, 0);
  assert.equal(recommend([publicJob], { jobTypes: 'new grad' }, null).length, 0);
  assert.equal(recommend([publicJob], {}, null)[0].match.score, null);
  assert.equal(catalogueJob({ ...publicJob, location: 'United States' }, source), null);
  assert.equal(catalogueJob({ ...publicJob, title: 'Accountant Intern', jd: 'Accounting and finance.' }, source), null);
  assert.equal(scoreFor({ jd: '' }, { text: resumeText }).score, null);
});

test('v2 public refresh and repeated saves are independent from owner notes and keep partial source history', async t => {
  let time = Date.now(),
    run = 0;
  const f = await fixture(t, {
    now: () => time,
    discover: async () => ({
      jobs: run++ ? [] : [publicJob],
      sources: [{ ...source, status: run === 1 ? 'complete' : 'failed', count: run === 1 ? 1 : 0 }],
      finishedAt: new Date(time).toISOString()
    })
  });
  const a = await f.account('alice'),
    b = await f.account('bob');
  const refresh = async auth => {
    const result = await f.call('/api/recommendations/update', { method: 'POST', auth, value: { trigger: 'manual' } });
    assert.equal(result.status, 202);
    let status;
    do status = (await f.call('/api/discovery/status', { auth })).data;
    while (status.running);
    return { reused: result.data.reused, last: status.runs.at(-1).status };
  };
  assert.deepEqual(await refresh(a), { reused: false, last: 'done' });
  assert.deepEqual(await refresh(b), { reused: true, last: 'done' });
  const saved = (await f.call(`/api/recommendations/${publicJob.id}/prepare`, { method: 'POST', auth: a, value: {} }))
    .data;
  await f.call(`/api/jobs/${saved.id}`, {
    method: 'PUT',
    auth: a,
    value: { ...saved, notes: 'Keep private note', jd: 'My corrected JD' }
  });
  const repeated = (
    await f.call(`/api/recommendations/${publicJob.id}/prepare`, { method: 'POST', auth: a, value: {} })
  ).data;
  assert.equal(repeated.id, saved.id);
  assert.equal(repeated.notes, 'Keep private note');
  assert.equal(repeated.jd, 'My corrected JD');
  assert.deepEqual((await f.call('/api/jobs', { auth: b })).data, []);
  time += 61000;
  assert.deepEqual(await refresh(a), { reused: false, last: 'failed' });
  const results = (await f.call('/api/recommendations', { auth: b })).data;
  assert.equal(results.jobs.length, 1);
  assert.equal(results.jobs[0].stale, false);
  assert.equal(results.jobs[0].notes, undefined);
});

test('v2 source collection reports partial failures and deduplicates normalized URLs', async () => {
  const result = await fetchCatalogue({
    sources: [source, { ...source, id: 'broken' }],
    readBoard: async src => {
      if (src.id === 'broken') throw new Error('secret diagnostics must not be exposed');
      return { status: 'complete', jobs: [publicJob, publicJob] };
    }
  });
  assert.equal(result.jobs.length, 1);
  assert.equal(result.sources.find(row => row.id === 'broken').status, 'failed');
  assert.doesNotMatch(JSON.stringify(result), /secret diagnostics/);
});

test('v2 listing-only records fetch official detail and keep missing text unscored on failure', async () => {
  let calls = 0;
  const result = await fetchCatalogue({
    sources: [source],
    readBoard: async () => ({
      status: 'complete',
      jobs: [
        { ...publicJob, jd: '' },
        { ...publicJob, url: 'https://example.com/job/broken', jd: '' }
      ]
    }),
    readDetail: async raw => {
      calls++;
      if (raw.url.endsWith('broken')) throw new Error('unavailable');
      return { ...raw, jd: 'Requirements\nPython required.' };
    }
  });
  assert.equal(calls, 2);
  assert.equal(result.jobs.length, 2);
  assert.equal(result.sources[0].detailed, 1);
  assert.equal(
    scoreFor(
      result.jobs.find(row => row.detailError),
      { text: resumeText }
    ).score,
    null
  );
});

test('v2 detail failures retain old public text with a visible stale marker; complete empty lists remove only suggestions', t => {
  const store = new WorkspaceStore(resolve('output/test-runs', `v2-catalogue-${randomUUID()}`, 'workspace.sqlite'));
  t.after(() => store.close());
  const sources = [{ ...source, status: 'complete', count: 1 }];
  store.saveCatalogue({ sources, jobs: [publicJob], finishedAt: 'first' });
  const stale = store.saveCatalogue({
    sources,
    jobs: [{ ...publicJob, jd: '', detailError: 'failed' }],
    finishedAt: 'second'
  });
  assert.equal(stale.jobs[0].jd, publicJob.jd);
  assert.equal(stale.jobs[0].stale, true);
  assert.equal(store.saveCatalogue({ sources, jobs: [], finishedAt: 'third' }).jobs.length, 0);
});

test('opening refresh HTTP is asynchronous and coalesces accounts/tabs', async t => {
  let release,
    calls = 0;
  const f = await fixture(t, {
      discover: () => {
        calls++;
        return new Promise(
          resolve =>
            (release = () =>
              resolve({
                jobs: [],
                sources: [{ id: 'synthetic', status: 'complete' }],
                finishedAt: new Date().toISOString()
              }))
        );
      }
    }),
    a = await f.account('open_a'),
    b = await f.account('open_b');
  const post = auth => f.call('/api/recommendations/update', { method: 'POST', auth, value: { trigger: 'open' } });
  assert.equal((await post()).status, 401);
  assert.equal(
    (await f.call('/api/recommendations/update', { method: 'POST', auth: a, value: { trigger: 'scheduled' } })).status,
    400
  );
  const first = await post(a);
  assert.equal(first.status, 202);
  assert.equal(first.data.refreshing, true);
  assert.equal((await post(b)).data.reused, true);
  assert.equal(calls, 1);
  assert.equal((await f.call('/api/recommendations', { auth: a })).status, 200);
  release();
  for (let i = 0; i < 20; i++) {
    const state = (await f.call('/api/discovery/status', { auth: a })).data;
    if (!state.running) break;
    await new Promise(r => setTimeout(r, 5));
  }
  assert.equal((await post(a)).data.reused, true);
  assert.equal(calls, 1);
  const html = (await f.call('/')).text,
    code = (await f.call('/discovery.js')).text;
  assert.doesNotMatch(html, /id="discovery-toggle"|id="discovery-reload"/);
  assert.match(html, /id="refresh-status"/);
  assert.match(code, /updates.refresh\('open'\)/);
  assert.equal((await f.call('/refresh-controller.js')).status, 200);
});

test('unified discovery HTTP updates from school import and protects private IDs across accounts', async t => {
  const f = await fixture(t),
    a = await f.account('unified_a'),
    b = await f.account('unified_b');
  const text =
    '|Term|ID|Job Title|Organization|Location|App Deadline|\n|---|---|---|---|---|---|\n|2027 - Summer|955123|Software Intern|Synthetic School Only|Toronto||';
  const imported = await f.syncSchool(a, text);
  assert.equal(imported.status, 200, imported.text);
  const data = (await f.call('/api/recommendations', { auth: a })).data;
  assert.equal(data.jobs.length, 1);
  assert.equal(data.jobs[0].hasSchool, true);
  assert.equal((await f.call('/api/recommendations', { auth: b })).data.jobs.length, 0);
  assert.equal(
    (await f.call('/api/recommendations/' + data.jobs[0].id + '/prepare', { method: 'POST', auth: b, value: {} }))
      .status,
    404
  );
  const prepared = await f.call('/api/recommendations/' + data.jobs[0].id + '/prepare', {
    method: 'POST',
    auth: a,
    value: {}
  });
  assert.equal(prepared.status, 200, prepared.text);
  assert.equal((await f.call('/api/applications', { auth: a })).data.length, 0);
  const confirmed = await f.call('/api/jobs/' + prepared.data.id + '/submission-confirmation', {
    method: 'POST',
    auth: a,
    value: {
      channel: 'employer',
      date: '2026-01-01',
      receipt: 'Synthetic receipt',
      requestId: randomUUID()
    }
  });
  assert.equal(confirmed.status, 200, confirmed.text);
  const records = (await f.call('/api/applications', { auth: a })).data;
  await f.syncSchool(a, text);
  await f.restart();
  assert.equal((await f.call('/api/recommendations', { auth: a })).data.jobs.length, 0);
  assert.deepEqual((await f.call('/api/applications', { auth: a })).data, records);
});

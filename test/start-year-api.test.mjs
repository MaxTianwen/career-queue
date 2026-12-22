import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkspaceStore } from '../src/v2/store.mjs';
import { startWorkspace } from '../src/v2/server.mjs';
import { catalogueJob } from '../src/v2/catalogue.mjs';
test('opportunity API scope ignores stale URL year; saved jobs and application history remain', async t => {
  const database = join(mkdtempSync(join(tmpdir(), 'cq-year-')), 'db.sqlite'),
    s = new WorkspaceStore(database);
  const password = 'Synthetic year password!';
  const owner = (await s.createAdmin({ username: 'yearqa', password })).id;
  const source = { id: 'synthetic', name: 'Synthetic', url: 'https://example.invalid' };
  const raw = (id, term) => ({
    company: 'Synthetic',
    title: 'Software Intern',
    location: 'Toronto, Canada',
    url: 'https://example.invalid/jobs/' + id,
    jd: 'Software internship responsibilities.',
    term
  });
  s.saveCatalogue({
    jobs: [
      catalogueJob(raw('new', 'Summer 2027'), source),
      catalogueJob(raw('old', 'Summer 2026'), source),
      catalogueJob(raw('unknown', ''), source)
    ],
    sources: []
  });
  for (const [id, term] of [
    ['990001', 'Summer 2027'],
    ['990002', 'Fall 2028'],
    ['990003', '']
  ])
    s.db
      .prepare('INSERT INTO school_opportunities VALUES(?,?,?,?)')
      .run(owner, id, JSON.stringify({ id, ...raw(id, term) }), 1);
  const saved = s.saveJob(owner, raw('history', 'Summer 2026'));
  s.confirmSubmission(owner, saved.id, {
    source: 'manual-confirmation',
    confirmed: true,
    channel: 'employer',
    date: '2026-10-10',
    receipt: 'Synthetic',
    requestId: crypto.randomUUID()
  });
  const server = await startWorkspace({ port: 0, database });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(r => server.close(r));
    s.close();
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  assert.equal((await fetch(origin + '/src/start-terms.mjs')).status, 200);
  const login = await fetch(origin + '/api/login', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'yearqa', password })
  });
  assert.equal(login.status, 200);
  const auth = await login.json();
  const headers = { Origin: origin, 'X-CQ-CSRF': auth.csrf, Cookie: login.headers.get('set-cookie').split(';')[0] };
  const get = async path => {
    const r = await fetch(origin + path, { headers });
    assert.equal(r.status, 200);
    return r.json();
  };
  const rec = await get('/api/recommendations?year=2026');
  assert(!rec.jobs.some(j => j.term === 'Summer 2026' || j.term === 'Fall 2028'));
  assert(rec.jobs.some(j => j.url.endsWith('/unknown')));
  assert(rec.jobs.some(j => j.term === 'Summer 2027'));
  const school = await get('/api/school/opportunities?year=2028');
  assert(!school.some(j => j.schoolId === '990002'));
  assert(school.some(j => j.schoolId === '990003'));
  assert((await get('/api/jobs')).some(j => j.id === saved.id));
  assert((await get('/api/applications')).some(j => j.id === saved.id || j.jobId === saved.id));
  assert.equal(s.catalogue().jobs.length, 3);
});

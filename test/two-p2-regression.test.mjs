import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { startTerms } from '../src/start-terms.mjs';
import { matchesOpportunity } from '../web/v2/opportunity.js';
import { viewLoader, invalidatesViews } from '../web/v2/page-stability.js';
for (const [date, season] of [
  ['January 2027', 'winter'],
  ['May 2027', 'summer'],
  ['June 15, 2027', 'summer'],
  ['September 2027', 'fall'],
  ['2027-11-01', 'fall']
])
  test('explicit start month ' + date, () => {
    const job = {
      title: 'Software Intern',
      jd: 'Start Date: ' + date + '. End Date: August 2028. Graduation November 2028.'
    };
    assert.deepEqual(startTerms(job), [{ season, year: '2027' }]);
    assert(matchesOpportunity(job, { year: '2027', season }));
    assert(!matchesOpportunity(job, { year: '2028', season }));
  });
test('end, graduation and publication months are not start months; year-only starts stay unknown', () => {
  for (const jd of [
    'End Date: May 2027.',
    'Graduation Date: May 2027.',
    'Published May 2027.',
    'Graduation start date: May 2027.'
  ])
    assert.deepEqual(startTerms({ title: 'Intern', jd }), []);
  assert.deepEqual(startTerms({ title: 'Intern', jd: 'Start Date: 2027. End Date: May 2028.' }), [
    { season: null, year: '2027' }
  ]);
});
const source = readFileSync(new URL('../web/v2/session.js', import.meta.url), 'utf8'),
  apiSource = source.slice(source.indexOf('async function api('), source.indexOf('export function setBusy(')),
  id = '00000000-0000-4000-8000-000000000001';
function harness() {
  const cache = viewLoader();
  let release;
  const fetch = async path =>
    path === '/api/recommendations'
      ? new Promise(r => (release = () => r({ ok: true, json: async () => ({ jobs: ['synthetic'] }) })))
      : { ok: true, json: async () => ({ ok: true }) };
  const api = new Function(
    'viewReads',
    'fetch',
    'invalidatesViews',
    `const session={epoch:0,csrf:'synthetic',account:{id:'synthetic'}},sessionEnded=()=>{};${apiSource};return {api,logout:()=>{session.epoch++;viewReads.invalidate();}};`
  )(cache, fetch, invalidatesViews);
  return { cache, ...api, release: () => release() };
}
test('actual API passive view preserves pending render and fresh list cache', async () => {
  const f = harness();
  let renders = 0;
  const pending = f.cache.run('discovery', async current => {
    await f.api('/api/recommendations');
    if (current()) renders++;
  });
  await Promise.resolve();
  await f.api('/api/files/' + id + '/view', { method: 'POST', value: {} });
  f.release();
  await pending;
  assert.equal(renders, 1);
  await f.cache.run('discovery', () => {
    renders++;
  });
  assert.equal(renders, 1);
});
test('actual API writes still invalidate pending list results and permit a fresh read', async () => {
  for (const path of [
    '/api/jobs',
    '/api/files/' + id + '/trash',
    '/api/files/' + id + '/restore',
    '/api/files/' + id + '/classify'
  ]) {
    const f = harness();
    let renders = 0;
    const pending = f.cache.run('discovery', async current => {
      await f.api('/api/recommendations');
      if (current()) renders++;
    });
    await Promise.resolve();
    await f.api(path, { method: 'POST', value: {} });
    f.release();
    await pending;
    assert.equal(renders, 0, path);
    await f.cache.run('discovery', () => renders++);
    assert.equal(renders, 1, path);
  }
});
test('account change still rejects pending reads after a passive preview', async () => {
  const f = harness();
  let renders = 0;
  const pending = f.cache.run('discovery', async current => {
    await f.api('/api/recommendations');
    if (current()) renders++;
  });
  await Promise.resolve();
  await f.api('/api/files/' + id + '/view', { method: 'POST', value: {} });
  f.logout();
  f.release();
  await assert.rejects(pending);
  assert.equal(renders, 0);
});
test('only exact passive view POST is exempt; unknown mutations fail closed', () => {
  assert.equal(invalidatesViews('/api/files/' + id + '/view', 'POST'), false);
  for (const path of ['/api/files/' + id + '/view-extra', '/api/files/' + id + '/view?mutate=1', '/api/new-route'])
    assert.equal(invalidatesViews(path, 'POST'), true);
  assert.equal(invalidatesViews('/api/files/' + id + '/view', 'DELETE'), true);
});
test('a year-only title allows matching explicit start month but never borrows a conflicting year', () => {
  assert.deepEqual(startTerms({ title: '2027 Software Intern', jd: 'Start Date: May 2027.' }), [
    { season: 'summer', year: '2027' }
  ]);
  assert.deepEqual(startTerms({ title: '2026 Software Intern', jd: 'Start Date: May 2027.' }), [
    { season: null, year: '2026' }
  ]);
  assert.deepEqual(startTerms({ title: 'Winter 2027 Intern', jd: 'Start Date: May 2027.' }), [
    { season: 'winter', year: '2027' }
  ]);
});

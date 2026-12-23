import test from 'node:test';
import assert from 'node:assert/strict';
import { readEmployerBoards } from '../src/employer-boards.mjs';
import { durationFacts, weeksInMonths } from '../src/duration-facts.mjs';
import { fetchCatalogue } from '../src/v2/catalogue.mjs';
import { WorkspaceStore } from '../src/v2/store.mjs';
import { factsLabel, matchesOpportunity } from '../web/v2/opportunity.js';

const DAY = 86400000,
  now = Date.parse('2026-12-22T12:00:00Z');
const posting = (name, id = 1) => ({
  company: name,
  title: 'Software Engineering Intern',
  url: `https://${name}.wd1.myworkdayjobs.com/x/job/T/Intern_R${id}`,
  location: 'Toronto, ON, Canada',
  term: 'Summer 2027',
  jd: '',
  indexInternship: true
});
async function refresh(rows, cachedJobs) {
  const asked = [];
  const result = await fetchCatalogue({
    sources: [{ id: 'index', name: 'Index' }],
    cachedJobs,
    now,
    readIndex: async () => ({ jobs: rows, status: 'complete' }),
    readDetail: async raw => {
      asked.push(raw.company);
      return { jd: 'New text for a software engineering internship.', sourceEvidence: {} };
    }
  });
  return { asked, jobs: result.jobs };
}
const saved = (row, days, extra = {}) => ({
  ...row,
  jd: 'Saved text for a software engineering internship.',
  sourceEvidence: { retrievedAt: new Date(now - days * DAY).toISOString() },
  ...extra
});
const limited = { detailError: '正文读取失败：来源返回 HTTP 429', detailRateLimit: { status: 429, nextRetryAt: 0 } };

test('postings without a JD are read before saved ones are read again', async () => {
  const rows = ['old', 'older', 'oldest', 'missing'].map(name => posting(name));
  const { asked } = await refresh(
    rows,
    rows.slice(0, 3).map(row => saved(row, 30))
  );
  assert.equal(asked[0], 'missing');
  assert.equal(asked.length, 4);
});

test('a Workday JD is reused for a week, even after a refused read; other sites for a day', async () => {
  const week = posting('week'),
    refused = posting('refused'),
    due = posting('due'),
    elsewhere = { ...posting('elsewhere'), url: 'https://jobs.example.com/1' },
    denied = posting('denied');
  const { asked, jobs } = await refresh(
    [week, refused, due, elsewhere, denied],
    [
      saved(week, 5),
      saved(refused, 5, limited),
      saved(due, 8),
      saved(elsewhere, 5),
      saved(denied, 5, { detailError: '正文读取失败：HTTP 403' })
    ]
  );
  assert.deepEqual(asked.sort(), ['due', 'elsewhere']);
  const reused = jobs.find(job => job.company === 'refused');
  assert.match(reused.jd, /^Saved text/);
  assert.equal(reused.detailError || null, null, 'a recent JD is not shown as unverified');
});

const job = jd => ({
  id: 'x',
  title: 'Intern',
  company: 'S',
  url: 'https://example.com/1',
  location: 'Toronto, ON',
  jd
});
const found = (jd, unknown = false) =>
  [3, 4, 8, 12, 16].filter(n => matchesOpportunity(job(jd), { country: 'all', months: String(n), unknown }));

test('a length in weeks is found by its months and shown with both', () => {
  assert.deepEqual([10, 12, 13, 16, 17].map(weeksInMonths), [2, 3, 3, 4, 4]);
  assert.deepEqual(found('This is a 12-week internship.', true), [3], 'known, so not "unknown" elsewhere');
  assert.deepEqual(found('A 12-16 week internship.'), [3, 4]);
  assert.deepEqual(found('Summer 16-week co-op, or Summer 12-week internship.'), [3, 4]);
  assert.match(factsLabel(job('This is a 12-week internship.')), /12 周（约 3 个月）/);
  assert.match(factsLabel(job('A 12-16 week internship.')), /12–16 周（约 3–4 个月）/);
});

test('stated months win over weeks, and weeks win over dates', () => {
  assert.deepEqual(found('An 8 month co-op term. The internship includes a 12-week project placement.'), [8]);
  assert.deepEqual(found('A 12-week internship. Term: May – August 2027'), [3]);
});

test('more wordings in weeks are read, and time for a background check is not a length', () => {
  const weeks = jd => durationFacts({ jd }).other.map(item => `${item.value} ${item.unit}`);
  assert.deepEqual(weeks('Students available for a minimum of 16 consecutive weeks beginning May 2027'), ['16 weeks']);
  assert.deepEqual(weeks('Able to work full-time, on-site for a minimum of 16 consecutive weeks beginning May 3'), [
    '16 weeks'
  ]);
  assert.deepEqual(weeks('Join us full-time (think 40 hours a week for approx. 16 weeks) and it is paid.'), [
    '16 weeks'
  ]);
  assert.deepEqual(weeks('Over 12 weeks, we will provide you with a project.'), ['12 weeks']);
  assert.deepEqual(weeks('You will learn a lot over the course of 12-weeks.'), ['12 weeks']);
  assert.deepEqual(weeks('Internship. Delays for the security background check take minimum 12 weeks.'), []);
  assert.deepEqual(weeks('Sales grew over 12 weeks in this market.'), []);
});

const board = name => ({
  id: 'board:greenhouse:' + name,
  name,
  type: 'greenhouse',
  board: name,
  url: 'https://x.test'
});

test('a board that answers 404 is closed, not failed; other errors still fail', async () => {
  const read = status =>
    readEmployerBoards([board('gone')], async () => ({ ok: false, status, text: async () => '' }), {
      cache: new Map(),
      now
    });
  const closed = await read(404);
  assert.deepEqual(
    [closed.status, closed.failedBoards, closed.closedBoards],
    ['complete', [], ['board:greenhouse:gone']]
  );
  const failed = await read(500);
  assert.deepEqual(
    [failed.status, failed.failedBoards, failed.closedBoards],
    ['failed', ['board:greenhouse:gone'], []]
  );
});

test('a closed Workday board waits for its next turn instead of being asked every time', async () => {
  const wd = { ...board('w'), id: 'board:workday:w', type: 'workday', tenant: 'w', site: 'w' };
  wd.base = 'https://w.wd1.myworkdayjobs.com/w';
  const result = await readEmployerBoards([wd], async () => ({ ok: false, status: 404 }), { cache: new Map(), now });
  assert.deepEqual(result.closedBoards, [wd.id]);
  assert.equal(result.visits[wd.id], now);
});

test('postings of a closed board stay and say so until the board answers again', () => {
  const store = new WorkspaceStore(':memory:');
  try {
    const row = { id: 'a', title: 'Data Intern', company: 'A', url: 'https://a.test/1', boardId: 'board:a' };
    Object.assign(row, { source: { id: 'boards' }, sources: [{ id: 'boards' }] });
    const save = (jobs, status) => {
      store.saveCatalogue({ jobs, sources: [{ id: 'boards', status: 'complete', ...status }], finishedAt: 'x' });
      return store.catalogue().jobs.map(j => [j.id, j.stale, Boolean(j.boardClosed)]);
    };
    assert.deepEqual(save([row], {}), [['a', false, false]]);
    assert.deepEqual(save([], { closedBoards: ['board:a'] }), [['a', true, true]]);
    assert.deepEqual(save([], { postponedBoards: ['board:a'] }), [['a', true, true]], 'remembered between turns');
    assert.deepEqual(save([row], {}), [['a', false, false]]);
    assert.deepEqual(save([], {}), []);
  } finally {
    store.close();
  }
});

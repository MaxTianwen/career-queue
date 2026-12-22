import test from 'node:test';
import assert from 'node:assert/strict';
import { BOARDS_PER_HOUR, planWorkday } from '../src/board-schedule.mjs';
import { readEmployerBoards, wantedTenants } from '../src/employer-boards.mjs';
import { fetchCatalogue } from '../src/v2/catalogue.mjs';
import { WorkspaceStore } from '../src/v2/store.mjs';

const HOUR = 3600000,
  now = Date.parse('2026-12-22T12:00:00Z');
const board = name => ({
  id: 'board:workday:' + name,
  name,
  type: 'workday',
  tenant: name,
  site: name,
  base: `https://${name}.wd1.myworkdayjobs.com/${name}`,
  url: `https://${name}.wd1.myworkdayjobs.com/${name}`
});
const ids = boards => boards.map(b => b.tenant);

test('employers with a listed posting are read daily, others every three days, most overdue first', () => {
  const boards = ['fresh', 'wanted', 'other', 'old', 'never', 'waiting'].map(board);
  const plan = planWorkday(boards, {
    now,
    wanted: new Set(['fresh', 'wanted']),
    visits: {
      'board:workday:fresh': now - 10 * HOUR,
      'board:workday:wanted': now - 24 * HOUR,
      'board:workday:other': now - 24 * HOUR,
      'board:workday:old': now - 100 * HOUR
    },
    pauses: { 'board:workday:waiting': { nextRetryAt: now + 1, lastAttemptAt: now - 2 * HOUR } }
  });
  assert.deepEqual(ids(plan.read), ['never', 'old', 'wanted']);
  assert.deepEqual(ids(plan.paused), ['waiting']);
  assert.deepEqual(ids(plan.postponed), ['fresh', 'other']);
});

test('opening the app again within the hour does not start another batch, and every board gets its turn', () => {
  const boards = Array.from({ length: 70 }, (_, i) => board('e' + i)),
    visits = {},
    read = at => {
      const plan = planWorkday(boards, { now: at, visits });
      for (const b of plan.read) visits[b.id] = at;
      return plan.read.length;
    };
  assert.equal(read(now), BOARDS_PER_HOUR);
  assert.equal(read(now + 60000), 0);
  assert.equal(read(now + 2 * HOUR), BOARDS_PER_HOUR);
  assert.equal(read(now + 4 * HOUR), 10);
  assert.equal(read(now + 6 * HOUR), 0, 'all were read; none is due yet');
  assert.equal(Object.keys(visits).length, 70);
});

test('wanted employers come from any saved Workday link', () => {
  const jobs = [{ url: 'https://acme.wd3.myworkdayjobs.com/en-US/X/job/T/I_R1' }, { url: 'https://example.com/1' }];
  assert.deepEqual([...wantedTenants(jobs)], ['acme']);
});

const page = jobPostings => ({ ok: true, status: 200, text: async () => JSON.stringify({ jobPostings }) });
const intern = { title: 'Data Intern', externalPath: '/job/X/Data-Intern_R1', locationsText: 'Toronto, Ontario' };

test('at most two Workday boards are read at once and the read time is returned', async () => {
  let active = 0,
    most = 0;
  const registry = ['a', 'b', 'c', 'd'].map(board);
  const result = await readEmployerBoards(
    registry,
    async () => {
      most = Math.max(most, ++active);
      await new Promise(resolve => setTimeout(resolve, 3));
      active--;
      return page([intern]);
    },
    { cache: new Map(), now, visits: { 'board:workday:a': now - 5 * HOUR, 'board:workday:gone': 1 } }
  );
  assert.equal(most, 2);
  assert.equal(result.status, 'complete', 'a board waiting for its turn is not a failure');
  assert.deepEqual(result.postponedBoards, ['board:workday:a']);
  assert.equal(result.visits['board:workday:b'], now);
  assert.equal(result.visits['board:workday:a'], now - 5 * HOUR);
  assert.equal(result.visits['board:workday:gone'], undefined);
});

test('a board that is refused halfway keeps its other saved postings', async () => {
  let calls = 0;
  const result = await readEmployerBoards(
    [board('a')],
    async () => (calls++ ? { ok: false, status: 429, text: async () => '' } : page([intern])),
    { cache: new Map(), now }
  );
  assert.equal(result.jobs.length, 1);
  assert.deepEqual(result.failedBoards, ['board:workday:a']);
  assert.equal(result.visits['board:workday:a'], undefined);
});

test('saved postings survive while their board waits its turn or the index is down', () => {
  const store = new WorkspaceStore(':memory:');
  try {
    const job = name => ({
      id: name,
      title: 'Data Intern',
      company: name,
      url: `https://${name}.test/1`,
      boardId: 'board:' + name,
      source: { id: 'boards' },
      sources: [{ id: 'boards' }]
    });
    const save = (jobs, status) =>
      store.saveCatalogue({ jobs, sources: [{ id: 'boards', ...status }], finishedAt: new Date(now).toISOString() });
    save([job('a'), job('b')], { status: 'complete' });
    save([], { status: 'complete', failedBoards: [], postponedBoards: ['board:a'] });
    assert.deepEqual(
      store.catalogue().jobs.map(j => [j.id, j.stale]),
      [['a', false]]
    );
    save([], { status: 'failed', failedBoards: [] });
    assert.deepEqual(
      store.catalogue().jobs.map(j => [j.id, j.stale]),
      [['a', true]]
    );
  } finally {
    store.close();
  }
});

test('refusals in a row stop reading Workday descriptions, and the next refresh starts with other employers', async () => {
  const names = Array.from({ length: 8 }, (_, i) => 'e' + i);
  const jobs = names.map(name => ({
    company: name,
    title: 'Software Engineering Intern',
    url: `https://${name}.wd1.myworkdayjobs.com/x/job/T/Intern_R1`,
    location: 'Toronto, ON, Canada',
    term: 'Summer 2027',
    jd: '',
    indexInternship: true
  }));
  let asked = [];
  const refresh = (cachedJobs, at) =>
    fetchCatalogue({
      sources: [{ id: 'index', name: 'Index' }],
      cachedJobs,
      now: at,
      readIndex: async () => ({ jobs, status: 'complete' }),
      readDetail: async raw => {
        asked.push(raw.company);
        throw Object.assign(new Error('来源返回 HTTP 429'), { status: 429, receivedAt: at });
      }
    });
  const first = await refresh([], now);
  // Three are read at a time, so up to two may already be on their way.
  assert.ok(asked.length >= 5 && asked.length <= 7, String(asked.length));
  assert.equal(first.jobs.length, 8);
  const before = asked;
  asked = [];
  await refresh(first.jobs, now + 1000);
  assert.deepEqual(
    asked.sort(),
    names.filter(name => !before.includes(name)),
    'only the ones not asked yet'
  );
});

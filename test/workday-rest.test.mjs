import test from 'node:test';
import assert from 'node:assert/strict';
import { readEmployerBoards } from '../src/employer-boards.mjs';
import { fetchCatalogue } from '../src/v2/catalogue.mjs';
import { fillOrder, nextToFill } from '../web/v2/fill-jd.js';

const HOUR = 3600000,
  now = Date.parse('2026-12-22T12:00:00Z');
const posting = (name, url = `https://${name}.wd1.myworkdayjobs.com/x/job/T/Intern_R1`) => ({
  company: name,
  title: 'Software Engineering Intern',
  url,
  location: 'Toronto, ON, Canada',
  term: 'Summer 2027',
  jd: '',
  indexInternship: true
});
const rows = [...Array.from({ length: 8 }, (_, i) => posting('e' + i)), posting('other', 'https://jobs.example.com/1')];

async function refresh({ at = now, boardPauses = {}, refuse = true, boards = {} } = {}) {
  const asked = [],
    seen = {};
  const result = await fetchCatalogue({
    sources: [
      { id: 'index', name: 'Index' },
      { id: 'boards', name: 'Boards' },
      { id: 'genesys', name: 'Genesys', type: 'workday' }
    ],
    now: at,
    boardPauses,
    readIndex: async () => ({ jobs: rows, status: 'complete' }),
    readBoards: async (registry, fetchImpl, options) => {
      seen.resting = options.resting;
      return { jobs: [], status: 'complete', pauses: options.pauses, visits: {}, ...boards };
    },
    readBoard: async source => {
      asked.push(source.id);
      return { jobs: [], status: 'complete' };
    },
    readDetail: async raw => {
      asked.push(raw.company);
      if (refuse && raw.company !== 'other')
        throw Object.assign(new Error('来源返回 HTTP 429'), { status: 429, receivedAt: at });
      return { jd: 'Software engineering internship.', sourceEvidence: {} };
    }
  });
  return { ...result, asked, seen, retryAt: result.sources.find(s => s.id === 'boards').workdayRetryAt };
}

test('after refusals in a row Workday rests for three hours, other sites are still read', async () => {
  const first = await refresh();
  assert.equal(first.boardPauses.workday.nextRetryAt, now + 3 * HOUR);
  assert.equal(first.retryAt, now + 3 * HOUR);

  const during = await refresh({ at: now + HOUR, boardPauses: first.boardPauses });
  assert.deepEqual(during.asked, ['other'], 'no Workday employer, also not one with its own reader');
  assert.equal(during.seen.resting, true);
  assert.equal(during.retryAt, now + 3 * HOUR, 'asking again does not make the rest longer');
  assert.equal(during.jobs.length, rows.length);

  const after = await refresh({ at: now + 3 * HOUR, boardPauses: during.boardPauses, refuse: false });
  assert.equal(after.asked.length, rows.length + 1);
  assert.equal(after.boardPauses.workday, undefined);
  assert.equal(after.retryAt, undefined);
});

test('refused board lists start the rest too', async () => {
  const result = await refresh({ refuse: false, boards: { workdayRefused: true } });
  assert.equal(result.boardPauses.workday.nextRetryAt, now + 3 * HOUR);
});

test('while Workday rests its boards wait their turn and are not failures', async () => {
  const board = (type, name) => ({
    id: `board:${type}:${name}`,
    name,
    type,
    board: name,
    tenant: name,
    site: name,
    base: `https://${name}.wd1.myworkdayjobs.com/${name}`,
    url: 'https://x.test'
  });
  const asked = [];
  const read = resting =>
    readEmployerBoards(
      [board('workday', 'w'), board('greenhouse', 'g')],
      async url => {
        asked.push(new URL(url).hostname);
        return { ok: true, status: 200, text: async () => JSON.stringify({ jobs: [], jobPostings: [] }) };
      },
      { cache: new Map(), now, resting }
    );
  const result = await read(true);
  assert.deepEqual(asked, ['boards-api.greenhouse.io']);
  assert.deepEqual(
    [result.status, result.postponedBoards, result.workdayRefused],
    ['complete', ['board:workday:w'], false]
  );
  await read(false);
  assert.ok(asked.includes('w.wd1.myworkdayjobs.com'));
});

test('filling goes by employer, most gaps first, and stays on the current posting', () => {
  const entry = (company, id) => ({ job: { company, id } });
  const list = [entry('One', 'a'), entry('Many', 'b'), entry('One', 'c'), entry('Many', 'd'), entry('Many', 'e')];
  const ids = entries => entries.map(({ job }) => job.id).join('');
  assert.equal(ids(fillOrder(list)), 'bdeac');
  const next = options => nextToFill(list, options)?.job.id;
  assert.equal(next(), 'b');
  assert.equal(next({ current: 'd' }), 'd');
  assert.equal(next({ current: 'b', skipped: new Set(['b']) }), 'd');
  assert.equal(next({ company: 'One', current: 'd' }), 'a');
  assert.equal(next({ skipped: new Set(['a', 'b', 'c', 'd', 'e']) }), undefined);
});

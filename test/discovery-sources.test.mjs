import test from 'node:test';
import assert from 'node:assert/strict';
import { readEmployerBoard } from '../src/discovery-sources.mjs';
import { postingText } from '../src/page-reader.mjs';

const source = (type = 'greenhouse') => ({
  id: type,
  name: 'Synthetic',
  type,
  board: 'synthetic',
  url: `https://example.com/${type}`
});
const reply = data => new Response(JSON.stringify(data));
const id = n => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const gh = (n, extra = {}) => ({
  id: n,
  title: 'Software Intern Summer 2027',
  content: '&lt;p&gt;Duration: 8 months&lt;/p&gt;',
  location: { name: 'Toronto' },
  first_published: '2026-09-20',
  ...extra
});
const ashby = (n, extra = {}) => ({
  id: id(n),
  title: 'Data Intern Winter 2027',
  descriptionPlain: 'SQL required. Duration: 4 months',
  isListed: true,
  location: 'Toronto',
  workplaceType: 'Hybrid',
  ...extra
});

test('public boards retain official fields and ignore embedded API/host instructions', async () => {
  const result = await readEmployerBoard(source(), async (url, options) => {
    assert.equal(url, 'https://boards-api.greenhouse.io/v1/boards/synthetic/jobs?content=true');
    assert.equal(options.redirect, 'error');
    return reply({
      jobs: [gh(1, { absolute_url: 'https://localhost/private', updated_at: '2026-09-29', requisition_id: 'REQ1' })],
      meta: { total: 1 }
    });
  });
  assert.equal(result.status, 'complete');
  assert.equal(result.jobs[0].postedAt, '2026-09-20');
  assert.equal(result.jobs[0].jd, 'Duration: 8 months');
  assert.match(result.jobs[0].url, /^https:\/\/job-boards.greenhouse.io/);
  assert.equal(result.jobs[0].sourceEvidence.requisitionIdField, 'requisition_id');
  assert.equal(postingText('&lt;h2&gt;Required&lt;/h2&gt;&lt;li&gt;C&#43;&#43;&lt;/li&gt;'), 'Required\n\n• C++');
});

test('Ashby rejects unlisted/invalid records and preserves salary currency/unit without creating a publication time', async () => {
  const result = await readEmployerBoard(source('ashby'), async () =>
    reply({
      jobs: [
        ashby(1, {
          compensation: {
            summaryComponents: [
              { compensationType: 'EquityPercentage', minValue: 1, maxValue: 2 },
              { compensationType: 'Salary', currencyCode: 'CAD', interval: '1 YEAR', minValue: 50000, maxValue: 60000 }
            ]
          }
        }),
        ashby(2, { isListed: false }),
        { id: 'bad' }
      ]
    })
  );
  assert.equal(result.jobs.length, 1);
  assert.equal(result.malformed, 1);
  assert.equal(result.status, 'partial');
  assert.equal(result.jobs[0].salary, 'CAD 50000–60000 / 1 YEAR');
  assert.equal(result.jobs[0].postedAt, null);
  assert.equal(result.jobs[0].workMode, 'hybrid');
});

test('Lever paginates and retains retrieved jobs if later page is throttled', async () => {
  let count = 0;
  const fetchImpl = async url => {
    assert.match(url, new RegExp(`skip=${count * 100}$`));
    count++;
    return count === 1
      ? reply(
          Array.from({ length: 100 }, (_, i) => ({
            id: id(i),
            text: 'Software Intern',
            descriptionPlain: 'Official JD',
            categories: { location: 'Toronto' },
            createdAt: 100
          }))
        )
      : new Response('', { status: 429 });
  };
  const result = await readEmployerBoard(source('lever'), fetchImpl);
  assert.equal(result.status, 'partial');
  assert.equal(result.raw, 100);
  assert.equal(result.jobs.length, 100);
  assert.match(result.error, /429/);
  assert.equal(result.jobs[0].postedAt, null);
});

test('Lever completes a two-page list and guards page cap / repeated page', async () => {
  const rows = Array.from({ length: 100 }, (_, i) => ({ id: id(i), text: 'Intern', descriptionPlain: 'JD' }));
  let count = 0;
  const complete = await readEmployerBoard(source('lever'), async () => reply(count++ ? [] : rows));
  assert.equal(complete.status, 'complete');
  assert.equal(complete.pages, 2);
  const repeated = await readEmployerBoard(source('lever'), async () => reply(rows));
  assert.equal(repeated.status, 'partial');
  assert.ok(repeated.pages <= 20);
  assert.equal(repeated.jobs.length, 100);
});

test('empty, incomplete count, malformed and failed sources are distinct outcomes', async () => {
  assert.equal(
    (await readEmployerBoard(source(), async () => reply({ jobs: [], meta: { total: 0 } }))).status,
    'complete'
  );
  const partial = await readEmployerBoard(source(), async () => reply({ jobs: [gh(1)], meta: { total: 2 } }));
  assert.equal(partial.status, 'partial');
  assert.equal(partial.jobs.length, 1);
  for (const fetchImpl of [
    async () => reply({ changed: true }),
    async () => {
      throw new Error('Timeout');
    },
    async () => new Response('', { status: 503 })
  ]) {
    assert.notEqual((await readEmployerBoard(source(), fetchImpl)).status, 'complete');
  }
  await assert.rejects(readEmployerBoard({ ...source(), board: '../private' }), /不支持/);
});

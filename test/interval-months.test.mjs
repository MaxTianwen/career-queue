import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { intervalMonths } from '../src/duration-facts.mjs';
import { factsLabel, matchesOpportunity } from '../web/v2/opportunity.js';
import { removeRunFolder } from '../scripts/helpers/run-folder.mjs';

const job = jd => ({
  id: 'x',
  title: 'Software Engineering Intern',
  company: 'Synthetic',
  url: 'https://example.com/jobs/1',
  location: 'Toronto, ON, Canada',
  hasPublic: true,
  jd
});
const found = (jd, unknown = false) =>
  [4, 8, 12, 16].filter(n => matchesOpportunity(job(jd), { country: 'all', months: String(n), unknown }));

test('months between a start and an end include both months; exact days are rounded', () => {
  const months = (start, end, precision = 'month') => intervalMonths({ start, end, precision });
  assert.equal(months('2027-05', '2027-08'), 4);
  assert.equal(months('2027-05', '2027-12'), 8);
  assert.equal(months('2027-05', '2028-08'), 16);
  assert.equal(months('2027-05-03', '2027-08-27', 'day'), 4);
  assert.equal(months('2027-06-17', '2027-08-28', 'day'), 2);
});

test('a posting with only a start and an end is found by its length and no other', () => {
  assert.deepEqual(found('Term: May – August 2027'), [4]);
  assert.deepEqual(found('Work Term: May 2027 - August 2028'), [16]);
  assert.deepEqual(found('Work Term: January - June 2027', true), [], 'six months is known, so not "unknown" either');
  assert.match(factsLabel(job('Term: May – August 2027')), /2027-05 至 2027-08（约 4 个月）/);
});

test('a stated number of months wins over the dates', () => {
  assert.deepEqual(found('This is a 12 month internship. Term: May – August 2027'), [12]);
});

test('a passed UI run removes its folder unless asked to keep it', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'cq-run-')),
    before = process.env.CQ_KEEP_TEST_ARTIFACTS;
  mkdirSync(join(folder, 'edge'));
  writeFileSync(join(folder, 'edge', 'cache'), 'x');
  try {
    process.env.CQ_KEEP_TEST_ARTIFACTS = '1';
    await removeRunFolder(folder);
    assert.ok(existsSync(folder));
    delete process.env.CQ_KEEP_TEST_ARTIFACTS;
    await removeRunFolder(folder);
    assert.ok(!existsSync(folder));
  } finally {
    if (before === undefined) delete process.env.CQ_KEEP_TEST_ARTIFACTS;
    else process.env.CQ_KEEP_TEST_ARTIFACTS = before;
    rmSync(folder, { recursive: true, force: true });
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { matchesOpportunity, opportunityFacts } from '../web/v2/opportunity.js';
const base = { title: 'Software Intern', location: 'Toronto, Canada' };
test('year still intersects publication, duration, country and linked placements', () => {
  const job = { ...base, term: 'Summer 2027', duration: '4 months', postedAt: '2026-10-14T10:00:00Z' };
  const f = {
    year: '2027',
    season: 'summer',
    months: '4',
    country: 'CA',
    publication: '24h',
    now: Date.parse('2026-10-14T20:00:00Z')
  };
  assert(matchesOpportunity(job, f));
  assert(!matchesOpportunity(job, { ...f, year: '2026' }));
  assert(!matchesOpportunity(job, { ...f, months: '8' }));
  assert(!matchesOpportunity({ ...job, postedAt: null }, f));
  const unknown = { ...base, title: 'Software Intern', jd: 'Applicants graduating in 2027 or 2028 are welcome.' };
  assert.equal(opportunityFacts(unknown).terms.length, 0);
  assert(matchesOpportunity(unknown, { year: '2027' }));
});

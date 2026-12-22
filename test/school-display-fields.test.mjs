import test from 'node:test';
import assert from 'node:assert/strict';
import { durationFacts } from '../src/duration-facts.mjs';
import { opportunityFacts, matchesOpportunity } from '../web/v2/opportunity.js';
const row = {
  term: 'Summer 2027',
  duration: '16 Months',
  jd: 'Synthetic placement duration: 16 months (January 2025 to April 2026). Example school co-op policy: winter 12 months; summer 8, 12 or 16 months; fall 8 or 12 months.',
  schoolCurrentPageEvidence: {
    identityBasis: 'saved-list-and-exact-title-employer-term',
    term: '2027 - Summer',
    duration: '16 Months'
  }
};
test('validated school fields exclude generic policy without changing original JD or inventing dates', () => {
  const original = JSON.stringify(row),
    f = opportunityFacts(row);
  assert.deepEqual(f.seasons, ['summer']);
  assert.deepEqual(f.durationInfo.options, [16]);
  assert.deepEqual(f.durationInfo.intervals, []);
  assert.deepEqual(f.durationInfo.placements, []);
  assert.equal(matchesOpportunity(row, { season: 'summer', months: '16' }), true);
  assert.equal(matchesOpportunity(row, { season: 'winter', months: '8' }), false);
  assert.equal(matchesOpportunity(row, { season: 'fall', months: '12' }), false);
  assert.equal(JSON.stringify(row), original);
});
test('missing, stale or unverified school evidence never overrides general parsing', () => {
  for (const evidence of [
    undefined,
    { ...row.schoolCurrentPageEvidence, identityBasis: 'unverified' },
    { ...row.schoolCurrentPageEvidence, term: 'Winter 2027' },
    { ...row.schoolCurrentPageEvidence, duration: '8 Months' }
  ])
    assert.deepEqual(durationFacts({ ...row, schoolCurrentPageEvidence: evidence }).options, [8, 12, 16]);
});
test('validated school range and weeks retain their source meaning', () => {
  for (const duration of ['8-16 months', '16 weeks']) {
    const f = durationFacts({
      ...row,
      duration,
      schoolCurrentPageEvidence: { ...row.schoolCurrentPageEvidence, duration }
    });
    assert.deepEqual(f.options, []);
    assert.equal(
      duration === '16 weeks' ? f.other[0].unit : f.ranges[0].unit,
      duration === '16 weeks' ? 'weeks' : 'months'
    );
  }
});

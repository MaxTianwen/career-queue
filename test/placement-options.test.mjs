import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeJob, newRecord } from '../src/core.mjs';
import { previewPortal, portalDiscovery, linkPortal } from '../src/portal.mjs';

// Public JD excerpts recorded from Qualcomm and Amazon, 2026-10-03.
const qualcomm = { company: 'Qualcomm', title: 'Intern', term: 'Unknown', durationMonths: 16,
  jd: 'For 16-month internships: must be available May/June 2027 - August/September 2028', location: 'Markham, ON' };
const amazon = { company: 'Amazon', title: 'ML Systems Software Development Engineer Intern', term: 'Unknown', durationMonths: null,
  requisitionId: '10538066', url: 'https://www.amazon.jobs/en/jobs/10538066', location: 'Toronto, ON', fullJd: true,
  jd: '12-16 month internship (starts May 2027)\n3-4 month internship (starts January 2027, May 2027, September 2027)' };

test('school single-season match accepts official multi-season options and still requires explicit linking', () => {
  const j = newRecord(normalizeJob(amazon));
  const row = { id: 'school-1', company: j.company, title: j.title, term: 'Summer 2027', location: j.location, requisitionId: j.requisitionId };
  const preview = previewPortal([row], [j])[0];
  assert.equal(preview.category, 'exact');
  assert.deepEqual(preview.candidates[0].conflicts, []);
  assert.equal(preview.candidates[0].term, 'Unknown');
  assert.match(preview.candidates[0].termLabel, /Winter 2027/);
  const candidate = portalDiscovery(row, { finishedAt: '2026-10-03T13:00:00Z', results: [j] }).candidates[0];
  assert.equal(candidate.strong, true);
  assert.throws(() => linkPortal(j, row, [j], {}), /确认关联/);
  assert.ok(previewPortal([{ ...row, term: 'Summer 2028' }], [j])[0].candidates[0].conflicts.includes('入职批次不同'));
});

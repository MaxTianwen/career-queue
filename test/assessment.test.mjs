import test from 'node:test';
import assert from 'node:assert/strict';
import { assessJob, assessmentSnapshot, jobInputHash, materialFreshness, availabilityState, requireAvailable } from '../src/assessment.mjs';
import { buildResumeProfile } from '../src/matching.mjs';

const now = new Date('2026-09-29T12:00:00Z');
const sample = { company: 'Synthetic Company', title: 'Software Developer Intern', url: 'https://example.com/jobs/1',
  term: 'Summer 2027', location: 'Toronto, ON', jd: 'Required qualifications\nPython required.\nMust be enrolled in a degree program.', fullJd: true };
function profiles(version = 'v1') {
  return Object.fromEntries(['cs', 'data'].map(track => [track, buildResumeProfile(
    'Synthetic applicant built Python and SQL projects for a university course.',
    { track, name: `${track}.pdf`, version, sha256: `${track}-${version}` })]));
}

test('assessment identity follows JD and active resumes, not assessment time or unrelated notes', () => {
  const first = assessJob(sample, profiles(), now);
  const again = assessJob({ ...sample, notes: 'User reminder', status: '待提交' }, profiles(), new Date(now.getTime() + 1000));
  assert.equal(first.assessment.id, again.assessment.id);
  assert.notEqual(first.assessment.assessedAt, again.assessment.assessedAt);
  assert.equal(jobInputHash(sample), jobInputHash({ ...sample, notes: 'Different note' }));
  for (const changed of [{ ...sample, jd: sample.jd + '\nJava required.' }, { ...sample, deadline: '2027-02-01' }, { ...sample, fullJd: false }]) {
    assert.notEqual(assessJob(changed, profiles(), now).assessment.id, first.assessment.id);
  }
  assert.notEqual(assessJob(sample, profiles('v2'), now).assessment.id, first.assessment.id);
  const unavailable = profiles();
  unavailable.cs = { available: false, source: { track: 'cs' }, reason: 'Synthetic unreadable resume' };
  const result = assessJob(sample, unavailable, now);
  assert.notEqual(result.assessment.id, first.assessment.id);
  assert.equal(result.match.score, null);
});

test('material freshness distinguishes legacy, JD, resume, rule, and qualification changes', () => {
  const assessed = assessJob(sample, profiles(), now), material = assessmentSnapshot(sample, assessed);
  assert.deepEqual(materialFreshness(material, assessed.assessment), { status: 'current', reasons: [], needsReview: false });
  assert.equal(materialFreshness({}, assessed.assessment).status, 'unknown');
  for (const [field, value, reason] of [['jdHash', 'changed', /JD/], ['resumes', [], /简历/], ['ruleVersion', 'new-rule', /规则/], ['id', 'new-confirmation', /资格/]]) {
    const result = materialFreshness(material, { ...assessed.assessment, [field]: value });
    assert.equal(result.status, 'stale'); assert.equal(result.needsReview, true); assert.match(result.reasons[0], reason);
  }
  assert.equal(material.assessment.id, assessed.assessment.id);
  assert.equal(material.job.jd, sample.jd);
});

test('a manually selected Data resume produces Data evidence while retaining the same input identity', () => {
  const current = profiles();
  current.data = buildResumeProfile('Synthetic applicant builds SQL reports, with no experience with Python.',
    { track: 'data', name: 'data.pdf', version: 'v1', sha256: 'data-v1' });
  const automatic = assessJob(sample, current, now);
  const selected = assessJob(sample, current, now, 'data');
  assert.equal(automatic.resumeClassification.track, 'cs');
  assert.equal(automatic.match.source.track, 'cs');
  assert.equal(selected.assessment.id, automatic.assessment.id);
  assert.equal(selected.match.source.track, 'data');
  assert.equal(selected.eligibility.source.track, 'data');
  assert.equal(selected.eligibilityComparisons.length, 1);
  assert.equal(selected.match.score, 0);
  assert.ok(automatic.match.score > selected.match.score);
  const saved = assessmentSnapshot(sample, selected);
  assert.equal(saved.match.source.track, 'data');
  assert.equal(saved.eligibility.requirements.find(r => /Python/.test(r.quote)).status, 'not-demonstrated');
});

test('availability allows only a recent matching check and scopes manual confirmation to the exact check and JD', () => {
  const checkedAt = new Date(now.getTime() - 60000).toISOString();
  const checked = { ...sample, availability: { status: 'unknown', checkedAt, jdHash: jobInputHash(sample), evidence: 'Temporary outage' } };
  assert.throws(() => requireAvailable(checked, now), /暂无法确认/);
  checked.availability.manual = { checkedAt, jdHash: jobInputHash(sample), confirmedAt: now.toISOString(), note: 'Verified on the employer website' };
  assert.doesNotThrow(() => requireAvailable(checked, now));
  assert.equal(availabilityState(checked, now).manual, true);
  assert.throws(() => requireAvailable({ ...checked, jd: sample.jd + '\nSQL required.' }, now), /暂无法确认/);
  assert.throws(() => requireAvailable({ ...checked, availability: { ...checked.availability, checkedAt: now.toISOString() } }, now), /暂无法确认/);
  assert.throws(() => requireAvailable(checked, new Date(now.getTime() + 15 * 60000)), /暂无法确认/);
  assert.throws(() => requireAvailable({ ...checked, availability: { ...checked.availability, checkedAt: new Date(now.getTime() + 1000).toISOString() } }, now), /暂无法确认/);
  assert.doesNotThrow(() => requireAvailable({ ...checked, availability: { ...checked.availability, status: 'open', manual: undefined } }, now));
});

test('explicit closure and elapsed deadline cannot be bypassed by an earlier manual confirmation', () => {
  const checkedAt = new Date(now.getTime() - 30 * 60000).toISOString();
  const job = { ...sample, availability: { status: 'closed', checkedAt, jdHash: jobInputHash(sample),
    manual: { checkedAt, jdHash: jobInputHash(sample) }, evidence: 'Employer explicitly closed posting' } };
  assert.equal(availabilityState(job, now).status, 'closed');
  assert.throws(() => requireAvailable(job, now), /已关闭或截止/);
  const expired = { ...sample, deadline: '2026-09-28', availability: { status: 'open', checkedAt: now.toISOString() } };
  assert.equal(availabilityState(expired, now).status, 'closed');
  assert.throws(() => requireAvailable(expired, now), /已关闭或截止/);
});

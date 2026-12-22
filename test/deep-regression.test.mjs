import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePortalPaste } from '../src/portal-paste.mjs';
import { publicJobIdentity, publicStructuredJob } from '../src/public-structured-job.mjs';
import { durationFacts } from '../src/duration-facts.mjs';
import { opportunityScope } from '../src/opportunity-scope.mjs';
test('school employer R requisition survives paste without inferring from year', () => {
  const row = title =>
    parsePortalPaste(
      '|Term|ID|Job Title|Organization|\n|---|---|---|---|\n|Summer 2027|115387|' +
        title +
        '|Restaurant Brands International|'
    ).rows[0];
  assert.equal(row('Undergraduate Summer Internship Program - Toronto - R3758').requisitionId, 'R3758');
  assert.equal(row('Intern Summer 2027').requisitionId, '');
});
test('RBI exact requisition structured JD is readable; graduation interval is not internship length', async () => {
  const url = 'https://careers.rbi.com/global/en/job/R3758/Undergraduate-Summer-Internship-Program-Toronto';
  assert.equal(publicJobIdentity(url), 'R3758');
  const description =
    'Start Date: May 10, 2027. Project ownership with mentoring and a final presentation. Our ideal interns have a graduation date between December 2027 and June 2028. Work 40 hours per week.';
  const html = id =>
    '<link rel="canonical" href="' +
    url +
    '"><script type="application/ld+json">' +
    JSON.stringify({
      '@type': 'JobPosting',
      title: 'Undergraduate Summer Internship Program - Toronto',
      identifier: { value: id },
      description
    }) +
    '</script>';
  const candidate = {
    url,
    title: 'Undergraduate Summer Internship Program - Toronto',
    company: 'Restaurant Brands International'
  };
  const job = await publicStructuredJob(candidate, async () => new Response(html('R3758')));
  assert.equal(job.requisitionId, 'R3758');
  assert.equal(job.jd, description);
  assert.equal(durationFacts(job).status, 'not_stated');
  await assert.rejects(publicStructuredJob(candidate, async () => new Response(html('R9999'))));
});
test('explicit remote US in JD is retained as exclusion even if generic location is Remote', () => {
  const p = { opportunityScope: 'canada-or-remote' };
  assert.equal(opportunityScope({ location: 'Remote', jd: 'Location: Remote (U.S.)' }, p).excluded, true);
  assert.equal(opportunityScope({ location: 'Remote', jd: 'We have US customers.' }, p).excluded, false);
  assert.equal(
    opportunityScope({ location: 'Toronto, Canada', jd: 'Our US office location: Remote (U.S.)' }, p).excluded,
    false
  );
});

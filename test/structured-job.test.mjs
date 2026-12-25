import test from 'node:test';
import assert from 'node:assert/strict';
import { publicJobIdentity, publicStructuredJob, parseStructuredJob } from '../src/public-structured-job.mjs';
import { durationFacts } from '../src/duration-facts.mjs';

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

test('official URL establishes exact JSON-LD identity without identifier and rejects a different canonical job', () => {
  const c = { url: 'https://careers-kinaxis.icims.com/jobs/35329/foo/job', title: 'Short index title' };
  const job = {
    '@type': 'JobPosting',
    url: c.url,
    title: 'Full official title - 8 months',
    description: 'Internship responsibilities and requirements. '.repeat(10)
  };
  const html = `<script type="application/ld+json">${JSON.stringify(job)}</script>`;
  assert.equal(parseStructuredJob(html, c).title, job.title);
  assert.throws(
    () =>
      parseStructuredJob(
        `<link rel="canonical" href="https://careers-kinaxis.icims.com/jobs/99999/other/job">${html}`,
        c
      ),
    /不匹配/
  );
});

test('SmartRecruiters public API verifies exact company and ID instead of accepting an unrelated canonical page', async () => {
  const candidate = { url: 'https://jobs.smartrecruiters.com/Example/123456', company: 'Example' };
  const payload = {
    id: '123456',
    company: { identifier: 'Example' },
    name: 'Software intern 12 months',
    jobAd: {
      sections: { jobDescription: { title: 'Description', text: 'Official internship description. '.repeat(10) } }
    }
  };
  const result = await publicStructuredJob(candidate, async () => new Response(JSON.stringify(payload)));
  assert.deepEqual(durationFacts(result).options, [12]);
  assert.match(result.sourceEvidence.url, /companies\/Example\/postings\/123456/);
  await assert.rejects(
    () => publicStructuredJob(candidate, async () => new Response(JSON.stringify({ ...payload, id: '999999' }))),
    /不匹配/
  );
});

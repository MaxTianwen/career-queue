import test from 'node:test';
import assert from 'node:assert/strict';
import { hostedJob } from '../src/hosted-job.mjs';
import { fetchCelestica } from '../src/celestica.mjs';
import { publicStructuredJob } from '../src/public-structured-job.mjs';
import { fetchCatalogue } from '../src/v2/catalogue.mjs';

const text = 'Build reports with SQL and Python for the operations team. '.repeat(4);
const candidate = url => ({ company: 'Synthetic', title: 'Index title', location: 'Canada', url });
const page = body => async () => new Response(body);
const never = () => assert.fail('must not fetch');

test('other hosts and unsafe links are left to the other readers', async () => {
  for (const url of [
    'https://example.com/careers/1',
    'http://intercept.bamboohr.com/careers/1',
    'https://user:secret@intercept.bamboohr.com/careers/1',
    'https://a.bamboohr.com.evil.test/careers/1',
    'https://www.riotgames.com/en/work-with-us/job/1',
    'https://recruiting.ultipro.ca/ACME/JobBoard/x/Other?opportunityId=1'
  ])
    assert.equal(await hostedJob(candidate(url), never), null);
});

test('employer pages that show a Greenhouse posting use its public API and keep the employer link', async () => {
  const calls = [];
  const api = async url => {
    calls.push(url);
    return Response.json({ id: 77, title: 'Data Intern', content: text, first_published: '2026-12-01T00:00:00Z' });
  };
  const url = 'https://www.riotgames.com/en/work-with-us/job/77?gh_jid=77';
  const job = await hostedJob(candidate(url), api);
  assert.deepEqual(calls, ['https://boards-api.greenhouse.io/v1/boards/riotgames/jobs/77']);
  assert.equal(job.url, url);
  assert.equal(job.company, 'Synthetic');
  assert.equal(job.title, 'Data Intern');

  const embedded = await hostedJob(candidate('https://boards.greenhouse.io/embed/job_app?token=77'), async url =>
    url.includes('/embed/')
      ? new Response(null, {
          status: 301,
          headers: { location: 'https://job-boards.greenhouse.io/embed/job_app?for=acme&token=77' }
        })
      : api(url)
  );
  assert.equal(calls.at(-1), 'https://boards-api.greenhouse.io/v1/boards/acme/jobs/77');
  assert.equal(embedded.title, 'Data Intern');
});

test('SuccessFactors pages keep nested text, and another posting number is refused', async () => {
  const url = 'https://jobs.scotiabank.com/job/Toronto-Data-Intern-ON/608/?ats=successfactors';
  const html = id => `<link rel="canonical" href="https://jobs.scotiabank.com/job/Toronto-Data-Intern-ON/${id}/" />
    <meta itemprop="addressLocality" content="Toronto"><meta itemprop="addressCountry" content="CA">
    <meta itemprop="datePosted" content="Thu Dec 10 00:00:00 UTC 2026"><span itemprop="title">Data Intern</span>
    <span class="jobdescription"><p><span>${text}</span></p><p>Term: May – August 2027</p></span><span>Navigation</span>`;
  const job = await hostedJob(candidate(url), page(html(608)));
  assert.equal(job.title, 'Data Intern');
  assert.equal(job.location, 'Toronto, CA');
  assert.equal(job.postedAt, '2026-12-10');
  assert.match(job.jd, /Term: May – August 2027$/);
  await assert.rejects(hostedJob(candidate(url), page(html(609))), /编号不匹配/);
});

test('UltiPro postings are read from the page data; closed or different postings are refused', async () => {
  const url = 'https://recruiting.ultipro.ca/ACME/JobBoard/b/OpportunityDetail?opportunityId=abc';
  const html = extra =>
    `<script>var o = new US.Opportunity.CandidateOpportunityDetail(${JSON.stringify({
      Id: 'abc',
      Title: 'Software Intern',
      Description: `<p>${text} {braces} "quotes"</p>`,
      RequisitionNumber: 'SOFT1',
      PostedDate: '2026-11-13T18:45:04Z',
      Locations: [{ Address: { City: 'Calgary', State: { Code: 'AB' }, Country: { Name: 'Canada' } } }],
      ...extra
    })}, other);</script>`;
  const job = await hostedJob(candidate(url), page(html()));
  assert.equal(job.title, 'Software Intern');
  assert.equal(job.location, 'Calgary, AB, Canada');
  assert.equal(job.requisitionId, 'SOFT1');
  assert.match(job.jd, /\{braces\} "quotes"/);
  await assert.rejects(hostedJob(candidate(url), page(html({ OpportunityIsClosed: true }))), /已关闭/);
  await assert.rejects(hostedJob(candidate(url), page(html({ Id: 'other' }))), /不匹配/);
});

test('BambooHR postings come from the public detail address', async () => {
  const url = 'https://acme.bamboohr.com/careers/50';
  const body = extra => ({
    result: {
      jobOpening: {
        jobOpeningShareUrl: url,
        jobOpeningName: 'Analytics Co-op',
        jobOpeningStatus: 'Open',
        description: `<p>${text}</p>`,
        atsLocation: { city: 'Toronto', state: 'Ontario', country: 'Canada' },
        compensation: '$35.00 per hour',
        datePosted: '2026-11-27',
        ...extra
      }
    }
  });
  const job = await hostedJob(candidate(url), async requested => {
    assert.equal(requested, url + '/detail');
    return Response.json(body());
  });
  assert.equal(job.salary, '$35.00 per hour');
  assert.equal(job.location, 'Toronto, Ontario, Canada');
  await assert.rejects(
    hostedJob(candidate(url), async () => Response.json(body({ jobOpeningStatus: 'Closed' }))),
    /已关闭/
  );
});

test('Jobvite is matched by its posting number even when the index title differs', async () => {
  const url = 'https://jobs.jobvite.com/acme/job/oPHcBfw3?nl=1';
  const html = id =>
    `<script type="application/ld+json">${JSON.stringify({ '@type': 'JobPosting', title: 'AI Intern', identifier: id, description: text })}</script>`;
  assert.equal((await publicStructuredJob(candidate(url), page(html('oPHcBfw3')))).title, 'AI Intern');
  await assert.rejects(publicStructuredJob(candidate(url), page(html('other'))), /唯一/);
});

test('Celestica accepts its own address with an encoded comma', async () => {
  const url = 'https://careers.celestica.com/job/Student-Intern,-AI-ON/101/';
  const html = `<link rel="canonical" href="${url.replace(',', '%2C')}"><h1 itemprop="title">Student Intern, AI</h1>
    <a href="/talentcommunity/apply/101/">Apply</a><span itemprop="description"><p>Req ID: 142715</p>${text}</span>`;
  assert.equal((await fetchCelestica(candidate(url), page(html))).requisitionId, '142715');
});

test('an employer with its own reader also waits after HTTP 429', async () => {
  const sources = [{ id: 'genesys', name: 'Genesys' }],
    now = Date.now();
  let reads = 0,
    error = '公开列表 HTTP 429';
  const refresh = (boardPauses, at) =>
    fetchCatalogue({
      sources,
      boardPauses,
      now: at,
      readBoard: async () => {
        reads++;
        return { jobs: [], status: error ? 'failed' : 'complete', error };
      }
    });
  const first = await refresh({}, now);
  assert.equal(first.sources[0].limitedBoards, 1);
  const second = await refresh(first.boardPauses, now + 1000);
  assert.equal(reads, 1, 'not asked again while waiting');
  assert.deepEqual(second.boardPauses, first.boardPauses);
  error = null;
  const third = await refresh(second.boardPauses, now + 3600000);
  assert.equal(reads, 2);
  assert.deepEqual(third.boardPauses, {});
  assert.equal(third.sources[0].status, 'complete');
});

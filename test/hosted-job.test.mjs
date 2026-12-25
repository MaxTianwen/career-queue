import test from 'node:test';
import assert from 'node:assert/strict';
import { hostedJob } from '../src/hosted-job.mjs';
import { fetchCelestica } from '../src/celestica.mjs';
import { publicStructuredJob } from '../src/public-structured-job.mjs';
import { catalogueJob, fetchCatalogue, readCatalogueDetail } from '../src/v2/catalogue.mjs';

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

test('newer SuccessFactors pages follow the move to the new posting number on the same site only', async () => {
  const url = 'https://careers.skyworksinc.com/job/Ottawa-RFIC-Co-Op-ON/1421212400',
    moved = 'https://careers.skyworksinc.com/job/Ottawa-RFIC-Co-Op-ON/78205-en_US/';
  const block = (
    label,
    value
  ) => `<div class="joblayouttoken displayDTM "><div><span class="joblayouttoken-label" role="heading">${label}:   </span>
    <span class="rtl">${value}   </span></div></div>`;
  const html = id => `<link rel="canonical" href="https://careers.skyworksinc.com/job/RFIC-Co-Op/${id}-en_US/" />
    ${block('Job Title', 'RFIC Design Co-Op')}${block('Posting Start Date', '8/19/26')}${block('Job Location(s)', 'Ottawa')}
    <div class="joblayouttoken "><div><span itemprop="description"><p>About the company.</p></span></div></div>
    ${block('Job Description', `<div><div><p>${text}</p></div></div>  <div><p>Term: May 2027 – April 2028</p></div>`)}<div>Navigation</div>`;
  const site =
    (location, id = 78205) =>
    async (requested, options) =>
      requested === url
        ? (assert.equal(options.redirect, 'manual'), new Response(null, { status: 302, headers: { location } }))
        : (assert.equal(requested, moved), new Response(html(id)));
  const job = await hostedJob(candidate(url), site('/job/Ottawa-RFIC-Co-Op-ON/78205-en_US/'));
  assert.equal(job.title, 'RFIC Design Co-Op');
  assert.equal(job.location, 'Canada');
  assert.equal(job.postedAt, '2026-08-19');
  assert.equal(job.requisitionId, '78205');
  assert.match(job.jd, /^About the company\.\n\nBuild reports[\s\S]*\nTerm: May 2027 – April 2028$/);
  assert.equal(job.url, url);
  await assert.rejects(hostedJob(candidate(url), site(moved, 78206)), /编号不匹配/);
  for (const elsewhere of ['https://evil.test/job/a/78205-en_US/', '/search/?closed=1'])
    await assert.rejects(hostedJob(candidate(url), site(elsewhere)), /跳转无法核实/);
  await assert.rejects(
    hostedJob(candidate(url), async () => new Response('', { status: 403 })),
    /HTTP 403/
  );
});

test('Epic Games postings come from Greenhouse and keep the places named by the index', async () => {
  const url = 'https://epicgames.com/careers/jobs/77';
  const raw = { ...candidate(url), title: 'Machine Learning Intern', location: 'Canada / United States' };
  const detail = await readCatalogueDetail(raw, async requested => {
    assert.equal(requested, 'https://boards-api.greenhouse.io/v1/boards/epicgames/jobs/77');
    return Response.json({
      id: 77,
      requisition_id: 'R1',
      title: 'Machine Learning Intern',
      content: text,
      first_published: '2026-12-01T00:00:00Z',
      location: { name: 'BLANK,BLANK,Multiple Locations' }
    });
  });
  const job = catalogueJob({ ...raw, ...detail }, { id: 'index', name: 'Index' });
  assert.equal(job.location, 'Canada / United States', 'stays on the Canadian list');
  assert.ok(job.jd);
  assert.equal(job.requisitionId, '', 'postings of other places are not merged into this one');
});

test('Paylocity and University of Phoenix pages give the whole posting without buttons or scripts', async () => {
  const paylocity = 'https://recruiting.paylocity.com/Recruiting/Jobs/Details/465';
  const apply = id => `<a class="button" href="/Recruiting/Jobs/Apply/${id}" style="">Apply</a>`;
  const paylocityPage = id => `${apply(id)}<span class="job-preview-title left"> <span>Applied AI Intern</span> </span>
    <div class="job-preview-details"><div>${apply(id)}</div>
      <div class="job-listing-header">Description</div>
      <div><p>${text}</p></div>
      <div class="job-listing-header">Salary Description</div>
      <div>$22-$30/hr</div>
    </div><div>Footer</div>`;
  const ai = await hostedJob(candidate(paylocity), page(paylocityPage(465)));
  assert.equal(ai.title, 'Applied AI Intern');
  assert.match(ai.jd, /^Description\n+Build reports[\s\S]*Salary Description\n+\$22-\$30\/hr$/);
  await assert.rejects(hostedJob(candidate(paylocity), page(paylocityPage(466))), /不匹配或已关闭/);

  const phoenix = 'https://uop.avature.net/careers/JobDetail/26122';
  const phoenixPage = id => `<h2 class="headerBannerTitle commonWrapper"><span>Data Engineer Internship</span></h2>
    <div class="detailDescription row"><h3>Description</h3><div><p>${text}</p></div>
      <div id="relatedJobs"></div><script>tpt.queue.add(1);</script></div>
    <script type="application/ld+json">${JSON.stringify({ '@type': 'JobPosting', description: null, datePosted: '2026-12-15', identifier: { value: id } })}</script>`;
  const data = await hostedJob(candidate(phoenix), page(phoenixPage(26122)));
  assert.equal(data.title, 'Data Engineer Internship');
  assert.equal(data.postedAt, '2026-12-15');
  assert.match(data.jd, /^Description\n+Build reports[^<]*operations team\.$/);
  await assert.rejects(hostedJob(candidate(phoenix), page(phoenixPage(1))), /不匹配或已关闭/);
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

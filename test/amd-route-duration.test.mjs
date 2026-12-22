import { identityConflicts } from '../src/v2/unified-opportunities.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { catalogueJob, catalogueDetailTarget, fetchCatalogue, readCatalogueDetail } from '../src/v2/catalogue.mjs';
import { postingUrl } from '../src/posting-url.mjs';
import { WorkspaceStore } from '../src/v2/store.mjs';
import { durationFacts } from '../src/duration-facts.mjs';
import { matchesOpportunity, factsLabel, factBadges } from '../web/v2/opportunity.js';
const url = 'https://careers.amd.com/careers-home/jobs/91320?icims=1',
  oldUrl = 'https://careers.amd.com/jobs/91320?icims=1';
const text =
  'Winter Duration: 4 Months: January 11, 2027 to April 23, 2027; 8 Months: January 11, 2027 to August 20, 2027.\nSummer Duration: 4 Months: May 3, 2027 to August 20, 2027; 8 Months: May 3, 2027 to December 10, 2027.\nFall Duration: 4 Months: September 13, 2027 to December 10, 2027.';
const source = { id: 'fixture', name: 'AMD' },
  raw = {
    company: 'AMD',
    title: 'Firmware Engineer Intern/Co-op',
    location: 'Markham, ON, Canada',
    url: oldUrl,
    term: 'Winter 2027 / Summer 2027 / Fall 2027'
  },
  evidence = {
    text,
    url,
    requisitionId: '91320',
    sourceKind: 'user-provided employer excerpt',
    fullJd: false,
    capturedAt: '2026-10-12'
  };
test('AMD official route migration retains stable identity and exact requisition', () => {
  assert.equal(postingUrl(url), postingUrl(oldUrl));
  assert.equal(catalogueDetailTarget(raw).url, url);
  assert.equal(catalogueJob(raw, source).requisitionId, '91320');
  assert.equal(catalogueJob({ ...raw, url }, source).id, catalogueJob(raw, source).id);
});
test('91320 user excerpt has five paired UI options and survives summary or denied refresh', async t => {
  const s = new WorkspaceStore(':memory:');
  t.after(() => s.close());
  const j = catalogueJob({ ...raw, durationEvidence: evidence }, source);
  s.saveCatalogue({ jobs: [j], sources: [{ ...source, status: 'complete' }] });
  for (const incoming of [
    { ...j, jd: 'Summary only', durationEvidence: null },
    { ...j, jd: '', detailAccessDenied: true, detailError: 'HTTP 403', durationEvidence: null }
  ])
    s.saveCatalogue({ jobs: [incoming], sources: [{ ...source, status: 'complete' }] });
  const saved = s.catalogue().jobs[0];
  assert.equal(saved.durationEvidence.sourceKind, evidence.sourceKind);
  assert.equal(saved.durationEvidence.fullJd, false);
  const f = durationFacts(saved);
  assert.deepEqual(
    f.placements.map(x => [x.season, x.months.min]),
    [
      ['winter', 4],
      ['winter', 8],
      ['summer', 4],
      ['summer', 8],
      ['fall', 4]
    ]
  );
  for (const season of ['winter', 'summer']) assert.equal(matchesOpportunity(saved, { season, months: '8' }), true);
  assert.equal(matchesOpportunity(saved, { season: 'fall', months: '8' }), false);
  assert.equal(matchesOpportunity(saved, { season: 'fall', months: '4' }), true);
  assert.match(factsLabel(saved), /Winter 4 \/ 8/);
  assert.equal(saved.location, raw.location);
  assert.equal(saved.salary, '未披露');
});
test('legacy AMD route refusal does not suppress verified official route; current refusal does', async () => {
  const cached = catalogueJob({ ...raw, detailAccessDenied: true, detailError: 'HTTP 403' }, source);
  let calls = 0;
  const options = {
    sources: [source],
    readBoard: async () => ({ jobs: [raw], status: 'complete' }),
    readDetail: async () => {
      calls++;
      throw Error('HTTP 403');
    }
  };
  const first = await fetchCatalogue({ ...options, cachedJobs: [cached] });
  assert.equal(calls, 1);
  assert.equal(first.jobs[0].detailFetchUrl, url);
  const second = await fetchCatalogue({ ...options, cachedJobs: first.jobs });
  await fetchCatalogue({ ...options, cachedJobs: second.jobs });
  assert.equal(calls, 1);
});
test('same AMD adapter reads a distinct exact role and never transfers 91320 evidence', async () => {
  let requested = '';
  const j = await readCatalogueDetail({ ...raw, url: oldUrl.replace('91320', '91367') }, async address => {
    requested = String(address);
    return new Response(
      '<link rel="canonical" href="' +
        requested +
        '"><script type="application/ld+json">' +
        JSON.stringify({
          '@type': 'JobPosting',
          identifier: { value: '91367' },
          title: 'Software Engineer Intern/Co-op',
          description: 'Duration: 4 months. Internship software responsibilities. '.repeat(4)
        }) +
        '</script>'
    );
  });
  assert.match(requested, /careers-home\/jobs\/91367/);
  assert.equal(j.requisitionId, '91367');
  assert.equal(j.durationEvidence, undefined);
});

test('exact AMD requisition accepts a school term subset only with verified official starts', () => {
  const school = { ...raw, requisitionId: '91320', term: 'Summer 2027' },
    official = { ...raw, requisitionId: '91320', durationEvidence: evidence };
  assert.ok(!identityConflicts(school, official).includes('term'));
  assert.ok(identityConflicts({ ...school, term: 'Summer 2028' }, official).includes('term'));
  assert.ok(identityConflicts(school, { ...official, durationEvidence: null }).includes('term'));
  assert.ok(identityConflicts({ ...school, requisitionId: '91321' }, official).includes('requisitionId'));
});

test('excerpt provenance stays internal and exact placements remain visible', () => {
  const saved = globalThis.document;
  class Node {
    constructor() {
      this.children = [];
    }
    append(...v) {
      this.children.push(...v);
    }
  }
  globalThis.document = { createElement: () => new Node() };
  try {
    const before = JSON.stringify(evidence),
      job = { ...raw, durationEvidence: evidence };
    const badges = factBadges(job);
    assert.equal(
      badges.children.some(x => x.className === 'badge duration-source'),
      false
    );
    assert.equal(
      badges.children.some(x => String(x.textContent).includes('时长依据')),
      false
    );
    assert.equal(badges.children.find(x => x.className === 'placement-options').children.length, 3);
    assert.equal(durationFacts(job).placements.length, 5);
    assert.equal(JSON.stringify(job.durationEvidence), before);
    assert.equal(job.durationEvidence.fullJd, false);
  } finally {
    globalThis.document = saved;
  }
});

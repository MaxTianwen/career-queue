import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { durationFacts } from '../src/duration-facts.mjs';
import { citizenshipFacts } from '../src/citizenship.mjs';
import { parsePortalPaste } from '../src/portal-paste.mjs';
import { normalizePortalRow } from '../src/portal.mjs';
import { parseStructuredJob, publicStructuredJob } from '../src/public-structured-job.mjs';
import { fetchCatalogue } from '../src/v2/catalogue.mjs';
import { WorkspaceStore } from '../src/v2/store.mjs';

test('real cached JD forms preserve alternatives, ranges and weeks without whole-paragraph experience rejection', () => {
  const cases = [
    [
      'Eligible to work full time hours, 40 hours a week for a term of 8 or 12 months (consecutive semesters) starting January 2027',
      [8, 12]
    ],
    [
      'Applicants with engineering experience are available for a 12-or 16-month full-time co-op starting in May 2027',
      [12, 16]
    ],
    ['Duration: 4-, 8-, 12-month internship', [4, 8, 12]]
  ];
  for (const [jd, expected] of cases) assert.deepEqual(durationFacts({ jd }).options, expected);
  const r = durationFacts({ jd: 'This is an 8–16 month co-op.' });
  assert.deepEqual(r.options, []);
  assert.equal(r.ranges[0].max, 16);
  const weeks = durationFacts({ jd: 'All intern roles are 12 weeks in duration.' });
  assert.deepEqual(weeks.options, []);
  assert.equal(weeks.other[0].value, 12);
  assert.equal(weeks.status, 'nonstandard');
  const span = durationFacts({ title: 'Software Engineering Co-op - 4 months - 8 months' });
  assert.deepEqual(span.options, []);
  assert.equal(span.ranges[0].min, 4);
});

test('experience, parental leave, initial ramp-up, hours and graduation never become internship duration', () => {
  for (const jd of [
    'Intern applicants require 8 months of experience.',
    'Intern benefits: parental leave for 12 months.',
    'Interns receive 8 weeks of paid vacation.',
    'In the first 3 months, the intern will receive training.',
    'Work 40 hours per week. Graduation date: 2027-08-31.',
    'Internship applications require 4 months prior experience.'
  ])
    assert.equal(durationFacts({ jd }).evidence.length, 0, jd);
  const exact = durationFacts({ jd: 'Internship start date: 2027-05-01. End date: 2027-08-31.' });
  assert.deepEqual(exact.options, [4]);
  const partial = durationFacts({ jd: 'Internship start date: 2027-05-03. End date: 2027-08-20.' });
  assert.deepEqual(partial.options, []);
  assert.equal(partial.status, 'needs_review');
});

test('school import and normalization keep explicit duration, multi-values and JD source fields', () => {
  const text =
    '|Term|ID|Job Title|Organization|Duration|Job Description|\n|---|---|---|---|---|---|\n|Summer 2027|12345|Software Intern|Synthetic|4/8/12 months|Internship duration: 4/8/12 months.|';
  const row = normalizePortalRow(parsePortalPaste(text).rows[0]);
  assert.equal(row.duration, '4/8/12 months');
  assert.ok(row.jd);
  assert.deepEqual(durationFacts(row).options, [4, 8, 12]);
});

test('public structured detail refuses ambiguous or unrelated postings and HTTP refusal has no fallback', async () => {
  const candidate = {
    title: 'Software Intern',
    url: 'https://www.google.com/about/careers/applications/jobs/results/12345'
  };
  const html =
    '<script type="application/ld+json">' +
    JSON.stringify({
      '@type': 'JobPosting',
      title: 'Software Intern',
      description: 'A 4-month internship. '.repeat(10),
      identifier: { value: '12345' }
    }) +
    '</script>';
  assert.ok(parseStructuredJob(html, candidate).jd);
  assert.throws(() =>
    parseStructuredJob(html, { ...candidate, title: 'Other', url: 'https://www.google.com/jobs/9988' })
  );
  assert.throws(() => parseStructuredJob(html + html, candidate));
  assert.throws(() => parseStructuredJob(html, { ...candidate, url: 'https://www.google.com/jobs/99999' }));
  let count = 0;
  await assert.rejects(
    () =>
      publicStructuredJob(candidate, async () => {
        count++;
        return new Response('', { status: 403 });
      }),
    /403/
  );
  assert.equal(count, 1);
});

test('JD detail cache and failed retry cooldown avoid unnecessary repeated requests', async () => {
  const raw = { company: 'Synthetic', title: 'Software Intern', location: 'Toronto', url: 'https://example.com/job' };
  let reads = 0;
  const base = {
    sources: [{ id: 'fixture', name: 'Synthetic' }],
    readBoard: async () => ({ jobs: [raw], status: 'complete' }),
    readDetail: async () => {
      reads++;
      return { ...raw, jd: 'Internship for 8 months.' };
    },
    now: 10000
  };
  let result = await fetchCatalogue({
    ...base,
    cachedJobs: [
      { ...raw, jd: 'Internship for 4 months.', sourceEvidence: { retrievedAt: new Date(9000).toISOString() } }
    ]
  });
  assert.equal(reads, 0);
  assert.match(result.jobs[0].jd, /4 months/);
  await fetchCatalogue({ ...base, cachedJobs: [{ ...raw, detailRetryAt: 20000, detailError: 'HTTP 403' }] });
  assert.equal(reads, 0);
  await fetchCatalogue({ ...base, cachedJobs: [{ ...raw, detailRetryAt: 9000 }] });
  assert.equal(reads, 1);
});

test('citizens-only evidence excludes exactly the restriction, not PR eligibility, preferences or unrelated nationality', () => {
  for (const jd of [
    'Please note that only Only Canadian citizens may apply.',
    'Canadian citizenship is mandatory.',
    'Applicants must be a Canadian citizen.',
    'Canadian citizen required.'
  ])
    assert.equal(citizenshipFacts({ jd }).restricted, true, jd);
  for (const jd of [
    'Canadian citizens or permanent residents may apply.',
    'Canadian citizenship is not required.',
    'Canadian citizens preferred.',
    'Must be legally entitled to work in Canada.',
    'Must pass CGP security clearance.',
    'Only US citizens may apply.',
    'Must attend a Canadian university.'
  ])
    assert.equal(citizenshipFacts({ jd }).restricted, false, jd);
});

test('citizen filter is personal, survives reimport and refresh, and never deletes drafts or application history', t => {
  const s = new WorkspaceStore(resolve('output/test-runs', randomUUID(), 'db.sqlite'));
  t.after(() => s.close());
  const a = randomUUID(),
    b = randomUUID();
  for (const id of [a, b])
    s.db.prepare('INSERT INTO users(id,username,salt,password_hash) VALUES (?,?,?,?)').run(id, id, 'test', 'test');
  s.db.prepare('UPDATE users SET preferences=? WHERE id=?').run(
    JSON.stringify({
      excludeCitizenOnly: true,
      citizenExclusions: {
        116231: {
          reason: 'Only Canadian citizens',
          evidence: ['Please note that only Only Canadian citizens may apply.']
        }
      }
    }),
    a
  );
  const text =
    '|Term|ID|Job Title|Organization|\n|---|---|---|---|\n|Summer 2027|116231|CSU Intercept Support Specialist Co-Op|RCMP|';
  s.syncSchoolOpportunities(a, text);
  s.syncSchoolOpportunities(b, text);
  assert.equal(s.schoolOpportunities(a).length, 1);
  assert.equal(s.pendingSchoolOpportunities(a).length, 0);
  assert.equal(s.pendingSchoolOpportunities(b).length, 1);
  s.syncSchoolOpportunities(a, text);
  assert.equal(s.pendingOpportunities(a).length, 0);
  const raw = {
    id: 'abc',
    source: { id: 'test', name: 'Synthetic' },
    title: 'Software Intern',
    company: 'Synthetic',
    url: 'https://example.com/job',
    jd: 'Only Canadian citizens may apply.',
    classification: { track: 'cs' }
  };
  s.saveCatalogue({ jobs: [raw], sources: [], finishedAt: new Date().toISOString() });
  s.saveCatalogue({
    jobs: [{ ...raw, jd: 'Software internship.' }],
    sources: [],
    finishedAt: new Date().toISOString()
  });
  assert.equal(
    s.pendingOpportunities(a).some(j => j.id === 'abc'),
    false
  );
  assert.equal(
    s.pendingOpportunities(b).some(j => j.id === 'abc'),
    true
  );
});

test('citizen restriction annotates school preview, survives linked reimport and rejects stale prepare; PR allowed', t => {
  const s = new WorkspaceStore(resolve('output/test-runs', randomUUID(), 'db.sqlite'));
  t.after(() => s.close());
  const id = randomUUID();
  s.db
    .prepare('INSERT INTO users(id,username,salt,password_hash,preferences) VALUES(?,?,?,?,?)')
    .run(id, id, 'x', 'x', JSON.stringify({ excludeCitizenOnly: true }));
  const text =
    '|Term|ID|Job Title|Organization|Job Description|\n|---|---|---|---|---|\n|Summer 2027|116231|Software Intern|RCMP|Only Canadian citizens may apply.|\n|Summer 2027|116232|Software Intern|RCMP|Canadian citizens or permanent residents may apply.|';
  s.syncSchoolOpportunities(id, text);
  const restricted = s.schoolOpportunities(id).find(i => i.schoolId === '116231');
  assert.equal(s.pendingSchoolOpportunities(id).length, 1);
  assert.ok(s.schoolPreview(id, text).rows[0].eligibilityExclusion);
  assert.throws(() => s.startSchoolOpportunity(id, '116231'), /公民/);
  s.syncSchoolOpportunities(
    id,
    '|Term|ID|Job Title|Organization|\n|---|---|---|---|\n|Summer 2027|116231|Software Intern|RCMP|'
  );
  assert.equal(
    s.pendingOpportunities(id).some(j => j.schoolSources.some(i => i.schoolId === '116231')),
    false
  );
  assert.equal(s.eligibilityExclusions(id).length, 1);
});

test('reimport preserves newer school evidence when an older linked snapshot has no JD', t => {
  const s = new WorkspaceStore(resolve('output/test-runs', randomUUID(), 'db.sqlite'));
  t.after(() => s.close());
  const id = randomUUID();
  s.db
    .prepare('INSERT INTO users(id,username,salt,password_hash,preferences) VALUES(?,?,?,?,?)')
    .run(id, id, 'x', 'x', JSON.stringify({ excludeCitizenOnly: true }));
  const text = '|Term|ID|Job Title|Organization|\n|---|---|---|---|\n|Summer 2027|116233|Software Intern|RCMP|';
  s.syncSchoolOpportunities(id, text);
  let row = s.schoolOpportunities(id)[0];
  s.startSchoolOpportunity(id, row.schoolId);
  row = s.schoolOpportunities(id)[0];
  s.db
    .prepare('UPDATE school_opportunities SET snapshot=? WHERE user_id=? AND school_id=?')
    .run(JSON.stringify({ ...row.row, eligibilityText: 'Only Canadian citizens may apply.' }), id, row.schoolId);
  s.syncSchoolOpportunities(id, text);
  assert.equal(s.pendingSchoolOpportunities(id).length, 0);
  assert.equal(s.schoolOpportunities(id).length, 1);
  assert.equal(s.schoolPreview(id, text).rows[0].eligibilityExclusion.restricted, true);
});

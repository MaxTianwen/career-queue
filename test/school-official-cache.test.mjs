import test from 'node:test';
import assert from 'node:assert/strict';
import { WorkspaceStore } from '../src/v2/store.mjs';
import { parseStructuredJob } from '../src/public-structured-job.mjs';
import { durationFacts } from '../src/duration-facts.mjs';
test('official school cache preserves source rows, isolates accounts and expires on source change', t => {
  const s = new WorkspaceStore(':memory:');
  t.after(() => s.close());
  for (const id of ['a', 'b'])
    s.db
      .prepare('INSERT INTO users(id,username,salt,password_hash,preferences) VALUES(?,?,?,?,?)')
      .run(id, id, 'x', 'x', '{}');
  const row = {
    id: '123456',
    company: 'Synthetic',
    title: 'May 2027 Software Co-op',
    location: 'Calgary, Alberta',
    term: 'Summer 2027',
    jd: ''
  };
  for (const id of ['a', 'b'])
    s.db.prepare('INSERT INTO school_opportunities VALUES(?,?,?,?)').run(id, row.id, JSON.stringify(row), 1);
  const item = s.schoolOpportunities('a')[0],
    original = s.db.prepare('SELECT snapshot FROM school_opportunities WHERE user_id=?').get('a').snapshot;
  const detail = {
    ...row,
    url: 'https://example.com/jobs/exact',
    location: 'Calgary, AB',
    jd: 'Start Date: May 2027. Duration: 8 or 12 months. Engineering co-op responsibilities.',
    sourceEvidence: { url: 'https://example.com/jobs/exact', retrievedAt: '2026-10-11' }
  };
  s.db
    .prepare('INSERT INTO school_official_cache VALUES(?,?,?,?,?)')
    .run('a', row.id, item.fingerprint, JSON.stringify(detail), 1);
  assert.equal(s.db.prepare('SELECT snapshot FROM school_opportunities WHERE user_id=?').get('a').snapshot, original);
  assert.deepEqual(durationFacts(s.pendingOpportunities('a')[0]).options, [8, 12]);
  assert.equal(s.pendingOpportunities('b')[0].jd, '');
  assert.equal(s.applications('a').length, 0);
  s.db
    .prepare('UPDATE school_opportunities SET snapshot=? WHERE user_id=?')
    .run(JSON.stringify({ ...row, term: 'Summer 2028' }), 'a');
  assert.equal(s.pendingOpportunities('a')[0].jd, '');
});
test('Google public location overrides candidate location, preventing same-title US-to-Canada match', () => {
  const url = 'https://www.google.com/about/careers/applications/jobs/results/123-security-intern';
  const h = `<title>Security Intern – Google Careers</title><link rel="canonical" href="${url}"><i>place</i><span class="r0wTof ">Mountain View, CA, USA</span><p>Minimum qualifications: ${'Internship work and software responsibilities. '.repeat(5)}</p>`;
  assert.equal(
    parseStructuredJob(h, { url, title: 'Security Intern', location: 'Toronto, Canada' }).location,
    'Mountain View, CA, USA'
  );
});
test('ARC exact canonical page uses job-description container and actual title', () => {
  const url = 'https://careers.arcresources.com/job/Calgary-Test/123456/';
  const h = `<title>Software Intern Job Details | ARC</title><link rel="canonical" href="${url}"><span itemprop="title">Software Intern</span><meta itemprop="addressLocality" content="Calgary"><span class="jobdescription">This 4-month work term starts May 2027. ${'Software internship responsibilities. '.repeat(5)}</span>`;
  const j = parseStructuredJob(h, { url, title: 'Software Intern' });
  assert.equal(j.title, 'Software Intern');
  assert.equal(j.location, 'Calgary');
  assert.deepEqual(durationFacts(j).options, [4]);
});

test('Google complete body retains internship introduction but excludes application response timing', () => {
  const url = 'https://www.google.com/about/careers/applications/jobs/results/123-security-intern';
  const h = `<title>Security Intern</title><link rel="canonical" href="${url}"><div class="KwJkGe"><p>If you have not heard from us in three months about your application, we proceeded with others. Participation in the internship requires Canada.</p><h3>Minimum qualifications:</h3><p>Available for 12 weeks outside university term time for this internship.</p></div>`;
  const j = parseStructuredJob(h, { url });
  assert.match(j.jd, /heard from us/);
  assert.deepEqual(
    durationFacts(j).other.map(x => [x.value, x.unit]),
    [[12, 'weeks']]
  );
});

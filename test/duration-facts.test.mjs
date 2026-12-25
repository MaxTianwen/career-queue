import test from 'node:test';
import assert from 'node:assert/strict';
import { durationFacts } from '../src/duration-facts.mjs';
import { factsLabel, matchesOpportunity, factBadges, opportunityFacts } from '../web/v2/opportunity.js';
import { identityConflicts } from '../src/v2/unified-opportunities.mjs';
import { amd, amazon } from './fixtures/user-duration-fixtures.mjs';

for (const [name, jd, start, end] of [
  ['RTX numerical', 'Internship dates: January 5th to April 23rd, 2027.', '2027-01-05', '2027-04-23'],
  ['RTX global sales', 'Internship dates: January 5th to April 23th , 2027.', '2027-01-05', '2027-04-23'],
  [
    'RTX spare parts',
    'Internship dates: January 5th to April 23th , 2027. Location: Longueuil',
    '2027-01-05',
    '2027-04-23'
  ],
  ['RTX DES', 'Internship dates: January 5 to April 23, 2027', '2027-01-05', '2027-04-23'],
  ['SailPoint', 'Your internship will begin 28 June 2027 and run until 3 September 2027.', '2027-06-28', '2027-09-03'],
  ['Equitable', 'Work Term: January - April 2027', '2027-01', '2027-04'],
  ...['Marketing', 'Engineering', 'Solutions'].map(n => [
    'Risepoint ' + n,
    'Co-op Duration This opportunity runs from January 2027 through June 2027, with some flexibility on start and end to accommodate academic schedules.',
    '2027-01',
    '2027-06'
  ])
])
  test(name + ' retains exact source calendar window without rounding', () => {
    const j = { jd, url: 'https://example.com/job' },
      f = durationFacts(j);
    assert.equal(f.status, 'dates');
    assert.deepEqual(f.options, []);
    assert.equal(f.intervals[0].start, start);
    assert.equal(f.intervals[0].end, end);
    assert.ok(jd.includes(f.evidence[0].quote));
    assert.equal(f.evidence[0].sourceUrl, j.url);
    assert.ok(factsLabel(j).includes(start));
    // The dates stay as written; only the length filter compares the months in between.
    assert.equal(matchesOpportunity(j, { months: '4' }), start.startsWith('2027-01') && end.startsWith('2027-04'));
  });

test('Superhuman preserves three months and twelve weeks independently', () => {
  const f = durationFacts({
    jd: 'Engineering Interns join our team for three months in summer 2027. Is available for the entire duration of a twelve-week program.'
  });
  assert.deepEqual(f.options, []);
  assert.deepEqual(
    f.other.map(x => [x.value, x.unit]),
    [
      [3, 'months'],
      [12, 'weeks']
    ]
  );
  assert.equal(f.status, 'nonstandard');
});

test('calendar parser rejects graduation, deadlines, invalid days and reversed intervals', () => {
  for (const jd of [
    'Graduation Work Term: January - April 2027',
    'Application deadline Internship dates: January 5 to April 23, 2027',
    'Internship dates: February 30 to April 23, 2027',
    'Internship dates: May 5 to April 23, 2027',
    'Expected graduation between January 2027 and April 2027'
  ])
    assert.equal(durationFacts({ jd }).intervals.length, 0, jd);
});

test('spelled duration rejects experience, leave and initial weeks', () => {
  for (const jd of [
    'Internship requires three months of previous experience.',
    'Interns receive twelve weeks parental leave.',
    'Internship: first four weeks are training.',
    'Internship requires experience of four months.'
  ])
    assert.deepEqual(durationFacts({ jd }).options.concat(durationFacts({ jd }).other), [], jd);
});

test('more employer wordings: starting dates, title months, term dates and typographic hyphens', () => {
  const read = job => durationFacts({ title: 'Intern', ...job });
  assert.deepEqual(read({ jd: 'This 4\u2011month work term offers exposure.' }).options, [4]);
  assert.deepEqual(read({ jd: '16 months (required) starting May 2027 - August 2028' }).options, [16]);
  assert.equal(read({ jd: 'Our 12-week program is designed to expose you to software.' }).other[0].value, 12);
  const interval = job => read(job).intervals.map(i => [i.start, i.end]);
  assert.deepEqual(interval({ title: 'Software Intern (May - December 2027)', jd: 'x' }), [['2027-05', '2027-12']]);
  assert.deepEqual(interval({ jd: 'Term: May – August 2027' }), [['2027-05', '2027-08']]);
  assert.deepEqual(interval({ jd: 'Work Term: May 2027 - August 2028' }), [['2027-05', '2028-08']]);
  assert.deepEqual(interval({ jd: 'Winter 2027 term (January - April)' }), [['2027-01', '2027-04']]);
  assert.deepEqual(interval({ jd: 'Program dates: Anticipated start June 17, 2027 through August 28th, 2027' }), [
    ['2027-06-17', '2027-08-28']
  ]);
  for (const jd of [
    '3+ months of experience in Python',
    'One-week orientation and training program',
    "4 weeks' paid vacation",
    'Rotations of 12 weeks starting soon'
  ])
    assert.equal(read({ jd }).status, 'not_stated', jd);
});

test('duration handles four alternatives, parenthetical month count and explicit term dates, excludes graduation horizons', () => {
  assert.deepEqual(durationFacts({ title: 'Internship 4/8/12/16 months' }).options, [4, 8, 12, 16]);
  assert.deepEqual(durationFacts({ jd: 'Internship in Winter 2027 lasting four (4) months.' }).options, [4]);
  assert.deepEqual(
    durationFacts({ jd: 'Available for the Winter 2027 Term (January to April).' }).intervals.map(x => [
      x.start,
      x.end
    ]),
    [['2027-01', '2027-04']]
  );
  assert.deepEqual(durationFacts({ jd: 'Internship placement: graduation within 12 months.' }).options, []);
});

test('TRC labelled flexible June-through-August duration retains month precision without invented days', () => {
  const f = durationFacts({
    jd: 'This is a paid full-time position. Anticipated duration will be from June through August 2027 (flexible).'
  });
  assert.equal(f.status, 'dates');
  assert.deepEqual(f.options, []);
  assert.deepEqual(
    f.intervals.map(i => [i.start, i.end, i.precision]),
    [['2027-06', '2027-08', 'month']]
  );
  assert.match(f.evidence[0].quote, /flexible/);
});

test('ordinary and user-excerpt badges omit duration provenance without mutating evidence', () => {
  const old = globalThis.document;
  globalThis.document = {
    createElement: tag => ({
      tag,
      children: [],
      append(...nodes) {
        this.children.push(...nodes);
      }
    })
  };
  try {
    const job = { title: 'Software Internship 8 months', location: 'Toronto, Canada' };
    assert.equal(
      factBadges(job).children.some(n => n.className === 'badge duration-source'),
      false
    );
    const evidence = {
      sourceKind: 'user-provided-employer-excerpt',
      text: 'Internship duration: 8 months',
      url: 'https://example.com/jobs/123',
      fullJd: false
    };
    const snapshot = JSON.stringify(evidence);
    const supplied = factBadges({ ...job, durationEvidence: evidence, hasSchool: true });
    assert.equal(
      supplied.children.some(n => n.className === 'badge duration-source'),
      false
    );
    assert.equal(
      supplied.children.some(n => String(n.textContent).includes('时长依据')),
      false
    );
    assert.ok(supplied.children.some(n => n.className === 'badge school-source'));
    assert.equal(JSON.stringify(evidence), snapshot);
    assert.equal(durationFacts(job).evidence.length, 1);
  } finally {
    globalThis.document = old;
  }
});

const base = {
  company: 'Synthetic',
  title: 'Software Engineering Intern',
  location: 'Vancouver, Canada',
  url: 'https://example.com/jobs/91367',
  term: 'Summer 2027'
};

test('AMD user evidence keeps five exact term-length-date choices; Fall eight months never matches', () => {
  const job = {
    ...base,
    durationEvidence: { text: amd, url: base.url, capturedAt: '2026-10-10', sourceKind: 'user-provided excerpt' }
  };
  const f = durationFacts(job);
  assert.equal(f.placements.length, 5);
  assert.deepEqual(
    f.placements.map(p => [p.season, p.months.min, p.start, p.end]),
    [
      ['winter', 4, '2027-01-11', '2027-04-23'],
      ['winter', 8, '2027-01-11', '2027-08-20'],
      ['summer', 4, '2027-05-03', '2027-08-20'],
      ['summer', 8, '2027-05-03', '2027-12-10'],
      ['fall', 4, '2027-09-13', '2027-12-10']
    ]
  );
  assert.deepEqual(f.options, [4, 8]);
  assert.equal(matchesOpportunity(job, { season: 'fall', months: '8', unknown: true }), false);
  assert.equal(matchesOpportunity(job, { season: 'fall', months: '4' }), true);
  for (const season of ['summer', 'winter']) assert.equal(matchesOpportunity(job, { season, months: '8' }), true);
  assert.ok(!f.evidence.some(e => /37.5|salary|hours/.test(e.quote)));
});

test('Amazon ranges and start-month linkage survive and never become exact four or sixteen', () => {
  const job = { jd: amazon };
  const f = durationFacts(job);
  assert.deepEqual(f.options, []);
  assert.equal(f.placements.length, 4);
  assert.deepEqual(
    f.ranges.map(r => [r.min, r.max]),
    [
      [12, 16],
      [3, 4]
    ]
  );
  assert.equal(matchesOpportunity(job, { season: 'summer', months: '12' }), true);
  assert.equal(matchesOpportunity(job, { season: 'winter', months: '12' }), false);
  assert.equal(matchesOpportunity(job, { season: 'fall', months: '3' }), true);
  assert.equal(matchesOpportunity(job, { season: 'fall', months: '8' }), false);
});

test('saved and preparation summaries retain season-duration relationships too', () => {
  const summary = factsLabel({ durationEvidence: { text: amd } });
  assert.match(summary, /Winter 4 \/ 8 个月/);
  assert.match(summary, /Summer 4 \/ 8 个月/);
  assert.match(summary, /Fall 4 个月/);
  assert.ok(!summary.includes('Fall 4 / 8'));
  assert.match(factsLabel({ jd: amazon }), /3–4（范围）/);
});

test('AMD and Amazon actual badge DOM display linked choices and visible original ranges', () => {
  const saved = globalThis.document;
  class Node {
    constructor(tag) {
      this.tag = tag;
      this.children = [];
    }
    append(...nodes) {
      this.children.push(...nodes);
    }
  }
  globalThis.document = { createElement: t => new Node(t) };
  try {
    const a = factBadges({ durationEvidence: { text: amd } }),
      choices = a.children.find(n => n.className === 'placement-options');
    assert.equal(choices.children.length, 3);
    assert.ok(
      choices.children.some(
        n => n.textContent === 'Winter · 2027-01-11 起 · 4 个月（至 2027-04-23） / 8 个月（至 2027-08-20）'
      )
    );
    assert.ok(
      choices.children.some(
        n => n.textContent === 'Summer · 2027-05-03 起 · 4 个月（至 2027-08-20） / 8 个月（至 2027-12-10）'
      )
    );
    assert.ok(choices.children.some(n => n.textContent === 'Fall · 2027-09-13 起 · 4 个月（至 2027-12-10）'));
    assert.ok(!choices.children.some(n => /Fall.*8 个月/.test(n.textContent)));
    const b = factBadges({ jd: amazon }).children.find(n => n.className === 'placement-options');
    assert.ok(b.children.some(n => n.textContent === 'Fall · 2027-09 起 · 3–4 个月'));
    assert.ok(b.children.some(n => n.textContent === 'Summer · 2027-05 起 · 12–16 个月 / 3–4 个月'));
  } finally {
    globalThis.document = saved;
  }
});

test('duration choices retain exact sets and labelled ranges with range containment filtering', () => {
  for (const text of ['4/8/12 months', '4, 8 or 12 months', '4, 8, or 12 months', '4 and 8 months', '4个月']) {
    const facts = opportunityFacts({ term: text });
    assert.ok(
      facts.durations.some(d => d.min === 4),
      text
    );
    assert.equal(matchesOpportunity({ term: text }, { months: '6' }), false);
  }
  assert.deepEqual(
    opportunityFacts({ term: '4/8/12 months' }).durations.map(d => d.min),
    [4, 8, 12]
  );
  for (const text of ['8 weeks', '6 months', '4–16 months']) {
    const facts = opportunityFacts({ term: text });
    assert.equal(facts.durations.length, 0, text);
    assert.deepEqual(facts.durationIssues, [text]);
    assert.equal(matchesOpportunity({ term: text }, { months: '4' }), text === '4–16 months');
  }
  assert.ok(identityConflicts({ term: '4/8 months' }, { term: '8 months' }).includes('duration'));
  assert.equal(opportunityFacts({ jd: 'Requires 8 months of experience.' }).durations.length, 0);
  assert.equal(matchesOpportunity({ term: '8 months' }, { months: '4', unknown: true }), false);
  assert.equal(matchesOpportunity({}, { months: '4', unknown: true }), true);
});

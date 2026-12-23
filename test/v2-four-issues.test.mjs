import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { amd, amazon } from './fixtures/user-duration-fixtures.mjs';
import { durationFacts } from '../src/duration-facts.mjs';
import { matchesOpportunity, factBadges, factsLabel } from '../web/v2/opportunity.js';
import { returnGuard, preserveList } from '../web/v2/page-stability.js';
import { WorkspaceStore } from '../src/v2/store.mjs';
import { catalogueJob, fetchCatalogue } from '../src/v2/catalogue.mjs';
const source = { id: 'fixture', name: 'Synthetic' },
  base = {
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
test('structured source and user excerpt survive refresh, failed detail and store roundtrip without claiming full JD', async t => {
  const s = new WorkspaceStore(resolve('output/test-runs', randomUUID(), 'db.sqlite'));
  t.after(() => s.close());
  const raw = catalogueJob(
    {
      ...base,
      durationEvidence: { text: amd, url: base.url, capturedAt: '2026-10-10', sourceKind: 'user-provided excerpt' }
    },
    source
  );
  s.saveCatalogue({ jobs: [raw], sources: [{ ...source, status: 'complete' }] });
  const result = await fetchCatalogue({
    sources: [source],
    cachedJobs: s.catalogue().jobs,
    readBoard: async () => ({ jobs: [base], status: 'complete' }),
    readDetail: async () => {
      throw Error('HTTP 403');
    }
  });
  s.saveCatalogue(result);
  assert.equal(s.catalogue().jobs[0].jd, '');
  assert.equal(s.catalogue().jobs[0].durationInfo.placements.length, 5);
  s.saveCatalogue({
    jobs: [catalogueJob({ ...base, jd: 'Official current general responsibilities.' }, source)],
    sources: [{ ...source, status: 'complete' }]
  });
  assert.equal(s.catalogue().jobs[0].durationInfo.placements.length, 5);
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
  assert.throws(() => s.startSchoolOpportunity(id, '116231', restricted.fingerprint), /公民/);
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
test('return from official tab validates only; repeated visibility and stale responses never search or destroy layout', async () => {
  let masks = [],
    checks = 0,
    invalid = 0,
    preview = 0,
    release;
  const g = returnGuard({
    validate: () => {
      checks++;
      return new Promise(r => (release = r));
    },
    mask: x => masks.push(x),
    clearPreview: () => preview++,
    invalid: () => invalid++
  });
  g.hide();
  const p = g.show();
  g.hide();
  release(true);
  await p;
  assert.deepEqual(masks, [true, true]);
  const q = g.show();
  release(true);
  await q;
  assert.deepEqual(masks, [true, true, false]);
  assert.equal(checks, 2);
  assert.equal(invalid, 0);
  assert.equal(preview, 2);
});
test('refresh rendering preserves card/table anchor, detail expansion, focused action and horizontal scroll', () => {
  let focus = false,
    scroll;
  const action = {
    focus: options => {
      focus = options.preventScroll;
    }
  };
  const make = (top, opened) => ({
    dataset: { jobId: 'one' },
    getBoundingClientRect: () => ({ top, bottom: top + 100 }),
    querySelectorAll: s => (s === 'details' ? [{ open: opened }] : [action])
  });
  const old = make(20, true),
    next = make(70, false);
  const detail = { open: false };
  next.querySelectorAll = s => (s === 'details' ? [detail] : [action]);
  let cards = [old];
  const frame = { scrollLeft: 150 },
    container = { querySelectorAll: () => cards, querySelector: () => frame },
    active = { closest: () => old };
  old.querySelectorAll = s => (s === 'details' ? [{ open: true }] : [active]);
  preserveList(
    container,
    () => {
      cards = [next];
      frame.scrollLeft = 0;
    },
    { window: { scrollX: 0, scrollY: 800, scrollTo: (x, y) => (scroll = [x, y]) }, document: { activeElement: active } }
  );
  assert.deepEqual(scroll, [0, 850]);
  assert.equal(detail.open, true);
  assert.equal(focus, true);
  assert.equal(frame.scrollLeft, 150);
});
test('actual app wiring has no focus-search or bfcache reload; official link is isolated and header diagnostics collapse', () => {
  const app = ['app', 'discovery']
      .map(name => readFileSync('web/v2/' + name + '.js', 'utf8'))
      .join('')
      .replace(/\s+/g, ''),
    html = readFileSync('web/v2/index.html', 'utf8');
  const events = app.slice(app.indexOf('constsessionReturn='), app.indexOf('asyncfunctionboot'));
  assert.ok(!events.includes('location.reload'));
  assert.ok(!events.includes('updates.refresh'));
  assert.ok(!events.includes('.hidden=true'));
  assert.ok(app.includes("link.addEventListener('click',event=>{event.stopPropagation();"));
  assert.ok(app.includes("preserveList($('#recommendations-list')"));
  assert.ok(!app.includes('recommendations=data.jobs;visibleRecommendations=20'));
  assert.ok(html.includes('Summer · Fall 2027') && !html.includes('Winter · Summer'));
  assert.ok(!html.includes('夏季与秋季 ·'));
  assert.ok(html.indexOf('id="recommendation-status"') > html.indexOf('class="source-panel"'));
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
  s.startSchoolOpportunity(id, row.schoolId, row.fingerprint);
  row = s.schoolOpportunities(id)[0];
  s.db
    .prepare('UPDATE school_opportunities SET snapshot=? WHERE user_id=? AND school_id=?')
    .run(JSON.stringify({ ...row.row, eligibilityText: 'Only Canadian citizens may apply.' }), id, row.schoolId);
  s.syncSchoolOpportunities(id, text);
  assert.equal(s.pendingSchoolOpportunities(id).length, 0);
  assert.equal(s.schoolOpportunities(id).length, 1);
  assert.equal(s.schoolPreview(id, text).rows[0].eligibilityExclusion.restricted, true);
});

test('saved and preparation summaries retain season-duration relationships too', () => {
  const summary = factsLabel({ durationEvidence: { text: amd } });
  assert.match(summary, /Winter 4 \/ 8 个月/);
  assert.match(summary, /Summer 4 \/ 8 个月/);
  assert.match(summary, /Fall 4 个月/);
  assert.ok(!summary.includes('Fall 4 / 8'));
  assert.match(factsLabel({ jd: amazon }), /3–4（范围）/);
});
test('brief tab switch keeps workspace and preview, re-checks the session; long absence masks and clears', async () => {
  let clock = 0,
    masks = [],
    preview = 0,
    invalid = 0,
    valid = true;
  const g = returnGuard({
    validate: async () => valid,
    mask: x => masks.push(x),
    clearPreview: () => preview++,
    invalid: () => invalid++,
    grace: 600000,
    now: () => clock
  });
  g.leave();
  clock += 599999;
  await g.resume();
  assert.deepEqual(masks, []);
  assert.equal(preview, 0);
  assert.equal(invalid, 0);
  g.leave();
  clock += 1000;
  valid = false;
  await g.resume();
  assert.deepEqual(masks, []);
  assert.equal(invalid, 1);
  valid = true;
  g.leave();
  clock += 600000;
  await g.resume();
  assert.deepEqual(masks, [true, false]);
  assert.equal(preview, 1);
  g.leave();
  clock += 10;
  valid = false;
  const late = g.resume();
  g.leave();
  await late;
  assert.equal(invalid, 1);
});

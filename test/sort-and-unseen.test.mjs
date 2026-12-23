import test from 'node:test';
import assert from 'node:assert/strict';
import { nextDeadline } from '../src/deadlines.mjs';
import { assets } from '../src/v2/assets.mjs';
import { knownSort, orderPostings } from '../web/v2/list-order.js';
import { deadlineEntries, matchesOpportunity } from '../web/v2/opportunity.js';
import { seenPostings } from '../web/v2/seen-postings.js';

// 07:00 in Toronto on 22 December.
const now = Date.parse('2026-12-22T12:00:00Z'),
  DAY = 86400000;
const job = (id, extra = {}) => ({ id, company: 'Synthetic', title: 'Intern', hasPublic: true, ...extra });
const ids = jobs => jobs.map(item => item.id).join(' ');

test('the next deadline is the earliest one still open, counted in Toronto days', () => {
  assert.equal(nextDeadline(job('a'), now), null);
  assert.equal(nextDeadline(job('a', { deadline: 'rolling' }), now), null);
  assert.equal(nextDeadline(job('a', { deadline: '2026-12-21' }), now), null);
  assert.equal(nextDeadline(job('a', { deadline: '2026-12-22' }), now).days, 0);
  // 04:59 UTC on the 30th is still the 29th in Toronto.
  assert.equal(nextDeadline(job('a', { deadline: '2026-12-30T04:59:00Z' }), now).days, 7);
  const both = job('a', { deadline: '2026-12-20', schoolSources: [{ row: { deadline: '2026-12-24' } }] });
  assert.equal(nextDeadline(both, now).value, '2026-12-24');
  // The merged copy's deadline is the school's own when there is no public posting.
  const school = job('a', { hasPublic: false, deadline: '2026-12-23', schoolSources: [{ row: {} }] });
  assert.equal(nextDeadline(school, now), null);
});

test('the deadline filter keeps the next 7 days; unknown deadlines only on request', () => {
  const kept = (deadline, extra) => matchesOpportunity(job('a', { deadline }), { deadline: '7d', now, ...extra });
  assert.equal(kept('2026-12-22'), true);
  assert.equal(kept('2026-12-29'), true);
  assert.equal(kept('2026-12-30'), false);
  assert.equal(kept(null), false);
  assert.equal(kept(null, { unknown: true }), true);
  assert.equal(kept('2026-12-01', { unknown: true }), false);
  assert.equal(matchesOpportunity(job('a'), { deadline: '', now }), true);
});

test('a saved posting that left the public list still shows its deadline', () => {
  const [entry] = deadlineEntries({ deadline: '2026-12-24' }, new Date(now));
  assert.equal(entry.value, '2026-12-24');
  assert.deepEqual(deadlineEntries({}, new Date(now)), []);
});

test('sorting by score or deadline puts missing values last and breaks ties by the newest', () => {
  const on = day => ({ postedAt: `2026-12-${day}` });
  const list = [
    job('old', { ...on('01'), match: { score: 80 }, deadline: '2026-12-28' }),
    job('none', on('21')),
    job('new', { ...on('20'), match: { score: 80 }, deadline: '2026-12-24' }),
    job('top', { ...on('02'), match: { score: 95 }, deadline: '2026-12-10' }),
    job('zero', { ...on('03'), match: { score: 0 }, deadline: '2026-12-24T17:00:00Z' })
  ];
  assert.equal(ids(orderPostings(list, 'published', now)), 'none new zero top old');
  assert.equal(ids(orderPostings(list, 'score', now)), 'top new old zero none');
  assert.equal(ids(orderPostings(list, 'deadline', now)), 'zero new old none top');
  assert.equal(knownSort('score'), 'score');
  assert.equal(knownSort('anything'), 'published');
  assert.equal(knownSort(null), 'published');
});

function box() {
  const values = new Map();
  return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), values };
}
test('postings stay unseen until marked, however many days pass', () => {
  const storage = box();
  let clock = now;
  const open = account => seenPostings({ storage, account: () => account, now: () => clock });
  const early = job('early', { firstSeenAt: new Date(now - 2 * DAY).toISOString() }),
    late = job('late', { firstSeenAt: new Date(now - 3600000).toISOString() }),
    unknown = job('unknown', { firstSeenAt: null });
  const unseen = account => ids([early, late, unknown].filter(open(account).unseen()));
  assert.equal(unseen('one'), 'late');
  clock += 5 * DAY;
  assert.equal(unseen('one'), 'late');
  open('one').mark(['late']);
  assert.equal(unseen('one'), '');
  open('one').unmark(['late']);
  assert.equal(unseen('one'), 'late');
  // Another account on this computer keeps its own record.
  open('one').mark(['late']);
  clock = now;
  assert.equal(unseen('two'), 'late');
  assert.equal(unseen('one'), '');
  assert.equal(unseen(undefined), '');
});

test('blocked or damaged browser storage does not break the list', () => {
  const fresh = job('fresh', { firstSeenAt: new Date(now).toISOString() });
  const blocked = {
    getItem() {
      throw Error('blocked');
    },
    setItem() {
      throw Error('blocked');
    }
  };
  const damaged = box();
  damaged.values.set('cq-seen-one', '{"since":');
  for (const storage of [undefined, blocked, damaged])
    assert.equal(seenPostings({ storage, account: () => 'one', now: () => now }).unseen()(fresh), true);
  const memoryOnly = seenPostings({ account: () => 'one', now: () => now });
  memoryOnly.mark(['fresh']);
  assert.equal(memoryOnly.unseen()(fresh), false);
});

test('the new page modules are served', () => {
  for (const path of ['/list-order.js', '/seen-postings.js']) assert(assets.has(path), path);
});

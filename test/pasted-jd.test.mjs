import test from 'node:test';
import assert from 'node:assert/strict';
import { unifiedOpportunities } from '../src/v2/unified-opportunities.mjs';

const url = 'https://acme.wd3.myworkdayjobs.com/Acme/job/Toronto/Data-Intern_R1';
const posting = extra => ({
  id: 'p1',
  company: 'Acme',
  title: 'Data Intern Summer 2027',
  location: 'Toronto, Canada',
  url,
  jd: '',
  detailError: '正文读取失败：HTTP 429',
  source: { id: 'index', name: 'Index' },
  ...extra
});
const pasted = 'Python and SQL. Duration: 8 months. This role is hybrid. Apply by: January 15, 2027';
const saved = { id: 's1', company: 'Acme', title: 'Data Intern', location: 'Toronto', url, notes: '', jd: pasted };
const read = (job, drafts) => unifiedOpportunities('owner', { jobs: [job], finishedAt: null }, [], drafts)[0];

test('a pasted JD fills in a public posting whose page could not be read', () => {
  const before = read(posting(), []);
  assert.equal(before.durationInfo?.status === 'known', false);
  const after = read(posting(), [saved]);
  assert.equal(after.jd, pasted);
  assert.equal(after.durationInfo.status, 'known');
  assert.deepEqual(after.durationInfo.options, [8]);
  assert.equal(after.workMode, 'hybrid');
  assert.equal(after.deadline, '2027-01-15');
});

test('the text read from the employer wins, and two saved copies are never guessed between', () => {
  assert.equal(read(posting({ jd: 'Official text' }), [saved]).jd, 'Official text');
  assert.equal(read(posting(), [saved, { ...saved, id: 's2', jd: 'Other' }]).jd, '');
  assert.equal(read(posting(), [{ ...saved, jd: '  ' }]).jd, '');
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { opportunityScope } from '../src/opportunity-scope.mjs';
import { WorkspaceStore } from '../src/v2/store.mjs';

const p = { opportunityScope: 'canada-or-remote' };

test('fixed account geography accepts Canada and unconfirmed remote, rejects foreign hybrid and explicit remote residency', () => {
  for (const location of [
    'Toronto, ON',
    'Vancouver, Canada',
    'St. Johns, NL',
    'Various Locations in the GTA',
    'Greater Toronto Area'
  ])
    assert.equal(opportunityScope({ location, workMode: 'hybrid' }, p).excluded, false);
  assert.equal(opportunityScope({ location: 'Remote', workMode: 'remote' }, p).review, true);
  for (const job of [
    { location: 'London, UK', workMode: 'hybrid' },
    { location: 'Remote in USA' },
    { location: 'Remote, US' },
    { location: 'Remote in Australia' },
    { location: 'Remote', jd: 'Applicants must reside in Germany for this internship.' },
    { location: '999 REMOTE, United States of America' },
    {
      location: 'Worldwide remote',
      jd: 'Student must be located in the United States for the duration of the internship.'
    },
    { location: 'San Francisco, CA', workMode: 'onsite' }
  ])
    assert.equal(opportunityScope(job, p).excluded, true);
  assert.equal(
    opportunityScope(
      { location: 'Remote in USA' },
      { location: 'Remote, US' },
      { location: 'Remote in Australia' },
      { location: 'Remote', jd: 'Applicants must reside in Germany for this internship.' },
      { location: '999 REMOTE, United States of America' },
      {}
    ).excluded,
    false
  );
  assert.equal(opportunityScope({ location: 'Remote, Canada / USA' }, p).excluded, false);
});

test('scope persists through preference edits and isolates owners without deleting school sources', t => {
  const s = new WorkspaceStore(resolve('output/test-runs', randomUUID(), 'db.sqlite'));
  t.after(() => s.close());
  const ids = [randomUUID(), randomUUID()];
  for (const [i, id] of ids.entries())
    s.db
      .prepare('INSERT INTO users(id,username,salt,password_hash,preferences) VALUES(?,?,?,?,?)')
      .run(id, id, 'x', 'x', JSON.stringify(i ? {} : p));
  const text =
    '|Term|ID|Job Title|Organization|Location|\n|---|---|---|---|---|\n|Summer 2027|123456|Software Intern|Synthetic|Remote in USA|';
  for (const id of ids) s.syncSchoolOpportunities(id, text);
  assert.equal(s.pendingSchoolOpportunities(ids[0]).length, 0);
  assert.equal(s.pendingSchoolOpportunities(ids[1]).length, 1);
  assert.equal(s.schoolOpportunities(ids[0]).length, 1);
  assert.equal(s.eligibilityExclusions(ids[0])[0].reason.kind, 'geography');
});

test('explicit remote US in JD is retained as exclusion even if generic location is Remote', () => {
  const p = { opportunityScope: 'canada-or-remote' };
  assert.equal(opportunityScope({ location: 'Remote', jd: 'Location: Remote (U.S.)' }, p).excluded, true);
  assert.equal(opportunityScope({ location: 'Remote', jd: 'We have US customers.' }, p).excluded, false);
  assert.equal(
    opportunityScope({ location: 'Toronto, Canada', jd: 'Our US office location: Remote (U.S.)' }, p).excluded,
    false
  );
});

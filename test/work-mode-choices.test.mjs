import test from 'node:test';
import assert from 'node:assert/strict';
import { workModes } from '../src/job-facts.mjs';
import { extractFacts } from '../src/discovery.mjs';

const choice = { title: 'Software Developer Intern Summer 2027', workMode: 'onsite', location: 'Remote, Canada',
  jd: 'This position can be on-site in our Toronto office, hybrid or entirely remote in Ontario.', fullJd: true };
test('Vena production wording with duration and start month exposes all three explicit choices', () => {
  for (const region of ['Canada', 'Ontario']) {
    const job = { ...choice, jd: `This is a 12-16 month co-op position starting in May 2027 and can be on-site in our Toronto office, hybrid or entirely remote in ${region}.` };
    assert.deepEqual(workModes(job), ['onsite', 'hybrid', 'remote']);
    assert.equal(extractFacts(job).fieldEvidence.workMode.status, 'options');
  }
});

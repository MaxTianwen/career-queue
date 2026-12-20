import test from 'node:test';
import assert from 'node:assert/strict';
import { inOpportunityScope, inOpportunityYear } from '../src/start-terms.mjs';

const job = (title, jd = '') => ({ title, location: 'Toronto, Canada', jd });

test('winter 2027 only is out of scope while still inside the 2027 year', () => {
  const winter = job('Software Intern - Winter 2027');
  assert.equal(inOpportunityYear(winter), true);
  assert.equal(inOpportunityScope(winter), false);
  assert.equal(inOpportunityScope(job('Intern', 'Start Date: January 2027. End Date: April 2027.')), false);
});

test('summer and fall 2027 stay, including postings that also offer winter', () => {
  assert.equal(inOpportunityScope(job('Software Intern - Summer 2027')), true);
  assert.equal(inOpportunityScope(job('Data Intern (Fall 2027)')), true);
  assert.equal(inOpportunityScope(job('Co-op - Winter/Summer 2027')), true);
});

test('unknown terms stay for review; other years stay out', () => {
  assert.equal(inOpportunityScope(job('Software Intern')), true);
  assert.equal(inOpportunityScope(job('Software Intern - Summer 2026')), false);
  assert.equal(inOpportunityScope(job('Software Intern - Winter 2028')), false);
});

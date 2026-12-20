import test from 'node:test';
import assert from 'node:assert/strict';
import { scheduledAt } from '../src/discovery-runner.mjs';

test('Toronto 09:00 follows DST including transition days', () => {
  assert.equal(scheduledAt('2026-09-29'), '2026-09-29T13:00:00.000Z');
  assert.equal(scheduledAt('2026-11-01'), '2026-11-01T14:00:00.000Z');
  assert.equal(scheduledAt('2027-03-14'), '2027-03-14T13:00:00.000Z');
});

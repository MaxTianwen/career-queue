import test from 'node:test';
import assert from 'node:assert/strict';
import { postingUrl } from '../src/posting-url.mjs';

test('known application URL aliases merge without collapsing unrelated query identifiers', () => {
  assert.equal(
    postingUrl('https://boards.greenhouse.io/example/jobs/1/apply?gh_src=x'),
    'https://job-boards.greenhouse.io/example/jobs/1'
  );
  assert.notEqual(postingUrl('https://example.com/job?id=1'), postingUrl('https://example.com/job?id=2'));
  assert.throws(() => postingUrl('https://user:secret@example.com/job'));
  assert.throws(() => postingUrl('javascript:alert(1)'));
});

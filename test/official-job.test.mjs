import test from 'node:test';
import assert from 'node:assert/strict';
import { officialJob } from '../src/official-job.mjs';

const now = new Date('2026-09-24T16:00:00Z');
const reply = data => new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } });

test('ATS requests use only allowlisted hosts and do not follow redirects', async () => {
  for (const url of [
    'http://jobs.lever.co/site/123',
    'https://jobs.lever.co.evil.example/site/00000000-0000-0000-0000-000000000001',
    'https://jobs.ashbyhq.com/%2e%2e%2fsecret/00000000-0000-0000-0000-000000000001',
    'https://user:pass@jobs.lever.co/site/00000000-0000-0000-0000-000000000001'
  ]) {
    assert.equal(
      await officialJob({ url }, async () => {
        throw new Error('must not fetch');
      }),
      null
    );
  }
  const id = '00000000-0000-0000-0000-000000000001';
  const job = await officialJob(
    { url: `https://jobs.lever.co/site/${id}/apply`, company: 'Example' },
    async (url, options) => {
      assert.equal(options.redirect, 'error');
      assert.match(url, /^https:\/\/(?:api|jobs).lever.co\//);
      if (url.startsWith('https://jobs.'))
        return new Response(
          '<script type="application/ld+json">{"@type":"JobPosting","title":"Intern","datePosted":"2026-09-20"}</script>'
        );
      return reply({
        id,
        text: 'Intern',
        descriptionPlain: 'Opening',
        lists: [{ text: 'Requirements', content: '<li>SQL</li>' }],
        additionalPlain: 'Closing',
        createdAt: now.getTime(),
        workplaceType: 'hybrid'
      });
    }
  );
  assert.match(job.jd, /Opening[\s\S]*Requirements[\s\S]*SQL[\s\S]*Closing/);
  assert.equal(job.postedAt, '2026-09-20');
  assert.equal(job.workMode, 'hybrid');
});

test('Ashby caches boards, excludes unlisted jobs and keeps republished time separate', async () => {
  const id = '00000000-0000-0000-0000-000000000001';
  let count = 0;
  const candidate = { url: `https://jobs.ashbyhq.com/Test%20Board/${id}/application`, company: 'Test' };
  const boards = new Map();
  const fetchImpl = async () => {
    count++;
    return reply({
      jobs: [
        {
          id,
          isListed: true,
          title: 'Intern',
          descriptionPlain: 'Full JD',
          publishedAt: now.toISOString(),
          workplaceType: 'Hybrid',
          isRemote: true,
          location: 'Toronto'
        }
      ]
    });
  };
  const [a, b] = await Promise.all([
    officialJob(candidate, fetchImpl, boards),
    officialJob(candidate, fetchImpl, boards)
  ]);
  assert.equal(count, 1);
  assert.equal(a.workMode, 'hybrid');
  assert.equal(b.postedAt, now.toISOString());
  assert.equal(b.postedAtKind, 'latest');
  assert.equal(a.sourceEvidence.lastPublishedAt, now.toISOString());
  await assert.rejects(
    officialJob(candidate, async () => reply({ jobs: [{ id, isListed: false }] })),
    /不再公开/
  );
});

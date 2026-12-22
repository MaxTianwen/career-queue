import test from 'node:test';
import assert from 'node:assert/strict';
import { EMPLOYER_SOURCES, readEmployerBoard, fetchPinpoint, pinpointUrl } from '../src/discovery-sources.mjs';
import { officialJob } from '../src/official-job.mjs';
import { postingUrl } from '../src/posting-url.mjs';

const id = '11111111-2222-3333-4444-555555555555';
const url = `https://www.lifeatvena.com/en/postings/${id}`;
const source = EMPLOYER_SOURCES.find(s => s.id === 'vena');
const post = {
  url,
  title: 'Software Developer Co-op (May 2027 | 12-16 months)',
  description: '<p>Python required.</p>',
  key_responsibilities_header: 'Responsibilities',
  key_responsibilities: '<ul><li>Build software</li></ul>',
  location: { name: 'Canada - Flex' },
  workplace_type: 'hybrid'
};
const ld = {
  '@type': 'JobPosting',
  title: post.title,
  identifier: { value: id },
  description: '<p>Duration: 12-16 months</p><h2>Requirements</h2><ul><li>Python required</li></ul>',
  datePosted: '2026-09-21T19:30:17+01:00',
  jobLocation: { name: 'Canada - Flex' }
};
const html = value => new Response(`<script type="application/ld+json">${JSON.stringify(value)}</script>`);

test('Pinpoint canonical URLs accept only verified host and paths, without following redirects', async () => {
  assert.equal(postingUrl(url + '/applications/new?source=x'), url);
  for (const bad of [
    'http://www.lifeatvena.com',
    'https://localhost',
    'https://www.lifeatvena.com.evil.test',
    'https://user:secret@www.lifeatvena.com'
  ]) {
    assert.equal(pinpointUrl(bad + '/en/postings/' + id), null);
    await assert.rejects(fetchPinpoint({ url: bad + '/en/postings/' + id }, () => assert.fail('must not fetch')));
  }
  const job = await officialJob({ url }, async (requested, opts) => {
    assert.equal(requested, url);
    assert.equal(opts.redirect, 'error');
    return html(ld);
  });
  assert.match(job.jd, /• Python/);
  assert.equal(job.postedAt, ld.datePosted);
  assert.equal(job.deadline, null);
});

test('Pinpoint refuses mismatched identifiers, conflicting structured jobs, maintenance and oversized pages', async () => {
  for (const value of [{ ...ld, identifier: { value: 'other' } }, [ld, { ...ld, title: 'Other' }], {}]) {
    await assert.rejects(
      fetchPinpoint({ url }, async () => html(value)),
      /唯一/
    );
  }
  await assert.rejects(
    fetchPinpoint({ url }, async () => new Response('', { status: 503 })),
    /503/
  );
  await assert.rejects(
    fetchPinpoint({ url }, async () => new Response('a'.repeat(2_000_001))),
    /过大/
  );
});

test('Pinpoint board preserves partial failures and does not infer dates or expose hidden salary', async () => {
  const result = await readEmployerBoard(source, async () =>
    Response.json({
      data: [
        { ...post, compensation_visible: false, compensation: 'secret' },
        { ...post, url: 'https://localhost/' }
      ]
    })
  );
  assert.equal(result.status, 'partial');
  assert.equal(result.jobs.length, 1);
  assert.equal(result.jobs[0].postedAt, null);
  assert.equal(result.jobs[0].salary, '未披露');
  assert.equal(result.jobs[0].deadline, null);
  assert.match(result.jobs[0].jd, /Responsibilities/);
  const paged = await readEmployerBoard(source, async () => Response.json({ data: [post], links: { next: '/next' } }));
  assert.equal(paged.status, 'partial');
  assert.equal(paged.jobs.length, 1);
});

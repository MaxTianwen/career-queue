import test from 'node:test';
import assert from 'node:assert/strict';
import { EMPLOYER_SOURCES, readEmployerBoard } from '../src/discovery-sources.mjs';
import { boardRegistry } from '../src/employer-boards.mjs';
const source = EMPLOYER_SOURCES.find(s => s.id === 'genesys');

test('Genesys is read like every other Workday employer, inside Canada only', async () => {
  const searches = [];
  const result = await readEmployerBoard(source, async (url, options) => {
    assert.equal(url, 'https://genesys.wd1.myworkdayjobs.com/wday/cxs/genesys/Genesys/jobs');
    const { searchText, appliedFacets } = JSON.parse(options.body);
    searches.push([searchText, appliedFacets]);
    return new Response(
      JSON.stringify({
        facets: [{ facetParameter: 'country', values: [{ descriptor: 'Canada', id: 'ca' }] }],
        jobPostings: [
          {
            title: 'Software Intern Summer 2027',
            externalPath: '/job/Toronto/Software-Intern_JR1',
            locationsText: 'Toronto',
            bulletFields: ['JR1']
          }
        ]
      })
    );
  });
  assert.deepEqual(searches, [
    ['intern', {}],
    ['intern', { country: ['ca'] }],
    ['co-op', { country: ['ca'] }],
    ['student', { country: ['ca'] }]
  ]);
  assert.equal(result.status, 'complete');
  assert.equal(result.jobs.length, 1);
  assert.equal(result.jobs[0].company, 'Genesys');
  assert.equal(result.jobs[0].requisitionId, 'JR1');
  assert.equal(
    result.jobs[0].url,
    'https://genesys.wd1.myworkdayjobs.com/en-US/Genesys/job/Toronto/Software-Intern_JR1'
  );
});

test('a Genesys link in the index does not add the same board a second time', () => {
  const now = Date.now(),
    entry = {
      company_name: 'Genesys',
      url: 'https://genesys.wd1.myworkdayjobs.com/en-US/Genesys/job/Toronto/Software-Intern_JR1',
      locations: ['Toronto, ON'],
      date_posted: now / 1000
    };
  assert.deepEqual(boardRegistry([entry], { now }), []);
});

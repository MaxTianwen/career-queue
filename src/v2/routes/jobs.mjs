import { reply } from '../http.mjs';

export const jobRoutes = [
  // Public postings and refreshing them
  [
    'GET',
    '/api/recommendations',
    ({ views, runner, owner }) => ({ ...views.recommendations(owner), refreshing: Boolean(runner.pending) })
  ],
  [
    'POST',
    '/api/recommendations/update',
    async ({ runner, input }) => reply(202, runner.requestRefresh((await input()).trigger)),
    { limit: 'refresh' }
  ],
  [
    'POST',
    '/api/recommendations/:posting/prepare',
    ({ store, views, owner, params }) => views.scored(owner, store.saveSuggested(owner, params.posting))
  ],
  ['GET', '/api/discovery/status', ({ runner }) => runner.status()],
  ['GET', '/api/eligibility/exclusions', ({ views, owner }) => views.exclusions(owner)],

  // Saved postings
  ['GET', '/api/jobs', ({ views, owner }) => views.saved(owner)],
  [
    'POST',
    '/api/jobs',
    async ({ store, views, owner, input }) => reply(201, views.scored(owner, store.saveJob(owner, await input())))
  ],
  ['GET', '/api/jobs/:id', ({ store, views, owner, params }) => views.scored(owner, store.job(owner, params.id))],
  [
    'PUT',
    '/api/jobs/:id',
    async ({ store, views, owner, params, input }) =>
      views.scored(owner, store.saveJob(owner, await input(), params.id))
  ],
  [
    'PUT',
    '/api/jobs/:id/visibility',
    async ({ store, views, owner, params, input }) =>
      views.scored(owner, store.setJobHidden(owner, params.id, (await input()).hidden))
  ],

  // Which resume a posting is scored against
  [
    'GET',
    '/api/jobs/:id/resume-selection',
    ({ store, owner, params }) => store.resolveResume(owner, store.job(owner, params.id)).selection
  ],
  [
    'PUT',
    '/api/jobs/:id/resume-selection',
    async ({ store, owner, params, input }) => store.setResumeOverride(owner, params.id, await input())
  ]
];

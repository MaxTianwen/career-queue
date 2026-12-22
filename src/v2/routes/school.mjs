import { inOpportunityScope } from '../../start-terms.mjs';

export const schoolRoutes = [
  // The imported school list
  [
    'GET',
    '/api/school/opportunities',
    ({ store, owner }) =>
      store.pendingSchoolOpportunities(owner).filter(item => inOpportunityScope({ ...item.facts, ...item.row }))
  ],
  ['POST', '/api/school/preview', async ({ store, owner, input }) => store.schoolPreview(owner, (await input()).text)],
  [
    'POST',
    '/api/school/opportunities',
    async ({ store, owner, input }) => store.confirmSchoolOpportunities(owner, await input())
  ],
  [
    'POST',
    '/api/school/opportunities/start',
    async ({ store, owner, input }) => {
      const { schoolId, fingerprint } = await input();
      return store.startSchoolOpportunity(owner, schoolId, fingerprint);
    }
  ],

  // Links between school postings and saved postings
  [
    'GET',
    '/api/school',
    ({ store, owner }) =>
      store.schoolRecords(owner).map(row => ({
        ...row,
        eligibilityExclusion: store.citizenExclusion(owner, { ...row.row, schoolId: row.schoolId })
      }))
  ],
  [
    'GET',
    '/api/school/history',
    ({ store, owner }) => ({ events: store.schoolHistory(owner), sources: store.schoolSubmissionSources(owner) })
  ],
  ['GET', '/api/jobs/:id/school-context', ({ store, owner, params }) => store.schoolContext(owner, params.id)],
  ['POST', '/api/school/import', async ({ store, owner, input }) => store.importSchool(owner, await input())],
  [
    'POST',
    '/api/school/:school/change-preview',
    async ({ store, owner, params, input }) => store.schoolChangePreview(owner, params.school, await input())
  ],
  [
    'POST',
    '/api/school/:school/changes',
    async ({ store, owner, params, input }) => store.changeSchool(owner, params.school, await input())
  ]
];

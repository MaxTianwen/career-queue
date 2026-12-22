import { applicationsWorkbook } from '../xlsx.mjs';

export const submissionRoutes = [
  ['GET', '/api/applications', ({ store, owner }) => store.applications(owner)],
  ['GET', '/api/withdrawn-applications', ({ store, owner }) => store.withdrawnApplications(owner)],
  [
    'GET',
    '/api/applications/export.xlsx',
    ({ store, owner, res }) => {
      const bytes = applicationsWorkbook(store.applications(owner)),
        day = new Date(store.now()).toISOString().slice(0, 10);
      res.writeHead(200, {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="applications-${day}.xlsx"; filename*=UTF-8''${encodeURIComponent('申请记录-' + day + '.xlsx')}`,
        'Cache-Control': 'no-store'
      });
      res.end(bytes);
    }
  ],
  ['GET', '/api/applications/notion', ({ notion, owner, session }) => notion.status(owner, session.role === 'admin')],
  ['POST', '/api/applications/notion', ({ notion, owner, session }) => notion.syncNow(owner, session.role === 'admin')],

  // One posting: channel, submissions and corrections
  ['GET', '/api/jobs/:id/application', ({ store, owner, params }) => store.application(owner, params.id)],
  [
    'PUT',
    '/api/jobs/:id/channel',
    async ({ store, owner, params, input }) => store.setApplicationChannel(owner, params.id, await input())
  ],
  [
    'POST',
    '/api/jobs/:id/submission-confirmation',
    async ({ store, owner, params, input }) => store.confirmSubmission(owner, params.id, await input())
  ],
  [
    'POST',
    '/api/jobs/:id/submission-confirmations/:item/changes',
    async ({ store, owner, params, input }) => store.changeConfirmation(owner, params.id, params.item, await input())
  ],

  // Follow-up after submitting
  [
    'PUT',
    '/api/jobs/:id/tracking',
    async ({ store, owner, params, input }) => store.saveApplicationTracking(owner, params.id, await input())
  ],
  [
    'POST',
    '/api/jobs/:id/stage-events',
    async ({ store, owner, params, input }) => store.addApplicationStage(owner, params.id, await input())
  ],
  [
    'POST',
    '/api/jobs/:id/stage-events/:item/void',
    async ({ store, owner, params, input }) => store.voidApplicationStage(owner, params.id, params.item, await input())
  ]
];

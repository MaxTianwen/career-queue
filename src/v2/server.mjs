import { inOpportunityScope } from '../start-terms.mjs';
import { EmailAccounts } from './email-accounts.mjs';
import { schoolCapture } from './school-capture.mjs';
import { cachedClassification } from './resume-routing.mjs';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { WorkspaceStore, FILE_BYTES, SESSION_MS, fail } from './store.mjs';
import { extractResume, extractDocumentText, scoreFor, resumeProfile } from './resume.mjs';
import { fetchCatalogue, recommend } from './catalogue.mjs';
import { renderPdf } from './pdf-preview.mjs';
import { digest } from './resume.mjs';
import { workspaceId } from '../background-services.mjs';
import { CatalogueRunner } from './discovery-runner.mjs';
import { autoBackup, listBackups } from './auto-backup.mjs';
import { exportArchive } from './data.mjs';
import { applicationsWorkbook } from './xlsx.mjs';
import { NotionApplications, syncApplications } from './notion-sync.mjs';
import { parseEnv } from 'node:util';

const root = fileURLToPath(new URL('../../', import.meta.url));
const assets = new Map([
  ['/src/start-terms.mjs', ['../../src/start-terms.mjs', 'text/javascript']],
  ['/file-preview.js', ['file-preview.js', 'text/javascript']],
  ['/safe-url.js', ['safe-url.js', 'text/javascript']],
  ['/application-table.js', ['application-table.js', 'text/javascript']],
  ['/application-tracker.js', ['application-tracker.js', 'text/javascript']],
  ['/application-board.js', ['application-board.js', 'text/javascript']],
  ['/dom.js', ['dom.js', 'text/javascript']],
  ['/files.js', ['files.js', 'text/javascript']],
  ['/src/publication-facts.mjs', ['../../src/publication-facts.mjs', 'text/javascript']],
  ['/src/deadlines.mjs', ['../../src/deadlines.mjs', 'text/javascript']],
  ['/src/toronto-date.mjs', ['../../src/toronto-date.mjs', 'text/javascript']],
  ['/editorial.css', ['editorial.css', 'text/css']],
  ['/school-capture-ui.js', ['school-capture-ui.js', 'text/javascript']],
  ['/src/job-category.mjs', ['../../src/job-category.mjs', 'text/javascript']],
  ['/src/job-country.mjs', ['../../src/job-country.mjs', 'text/javascript']],
  ['/src/internship-options.mjs', ['../../src/internship-options.mjs', 'text/javascript']],
  ['/page-stability.js', ['page-stability.js', 'text/javascript']],
  ['/src/duration-facts.mjs', ['../../src/duration-facts.mjs', 'text/javascript']],
  ['/requirements.js', ['requirements.js', 'text/javascript']],
  ['/onboarding.js', ['onboarding.js', 'text/javascript']],
  ['/jd-text.js', ['jd-text.js', 'text/javascript']],
  ['/opportunity-view.js', ['opportunity-view.js', 'text/javascript']],
  ['/refresh-controller.js', ['refresh-controller.js', 'text/javascript']],
  ['/src/resume-track.mjs', ['../../src/resume-track.mjs', 'text/javascript']],
  ['/opportunity.js', ['opportunity.js', 'text/javascript']],
  ['/', ['index.html', 'text/html']],
  ['/app.js', ['app.js', 'text/javascript']],
  ['/application.js', ['application.js', 'text/javascript']],
  ['/school.js', ['school.js', 'text/javascript']],
  ['/style.css', ['style.css', 'text/css']]
]);
const cookie = (token, age = SESSION_MS / 1000) =>
  `cq_v2_session=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}`;
function tokenFrom(req) {
  return (
    req.headers.cookie
      ?.split(';')
      .map(x => x.trim())
      .find(x => x.startsWith('cq_v2_session='))
      ?.slice('cq_v2_session='.length) ?? ''
  );
}
async function body(req, limit) {
  if (Number(req.headers['content-length']) > limit) fail(413, '内容过大');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) fail(413, '内容过大');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
async function jsonBody(req, limit = 16384) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') fail(415, '请求需为 JSON');
  let value;
  try {
    value = JSON.parse((await body(req, limit)).toString());
  } catch (error) {
    if (error.status) throw error;
    fail(400, '内容格式不正确');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(400, '内容格式不正确');
  return value;
}
function json(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
}

// Notion settings live in the project's .env (never in the database), read on each use.
async function readNotionConfig() {
  let local = {};
  try {
    local = parseEnv(await readFile(resolve(root, '.env'), 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const env = { ...process.env, ...local };
  return {
    token: env.NOTION_TOKEN || '',
    databaseId: env.NOTION_APPLICATIONS_DATABASE_ID || '',
    autoSync: /^(1|true|yes)$/i.test(env.NOTION_AUTO_SYNC || '')
  };
}
export function workspaceServer({
  database = resolve(root, 'private/v2-local/workspaces.sqlite'),
  now,
  extract = extractResume,
  discover = fetchCatalogue,
  preview = renderPdf,
  documentText = extractDocumentText,
  archive = exportArchive,
  mailTransport = null,
  legacyRegistration = false,
  httpServer = null,
  logError = console.error,
  notionConfig = readNotionConfig,
  notionFetch = fetch,
  notionInterval = null,
  backups = null
} = {}) {
  const store = new WorkspaceStore(database, { now });
  let notionSyncing = false;
  // Push one owner's records; unchanged rows cost no Notion calls beyond the column check.
  const pushNotion = async (owner, config) => {
    notionSyncing = true;
    try {
      const result = await syncApplications(
        store.applications(owner),
        store.notionSyncState(owner),
        new NotionApplications({ ...config, fetchImpl: notionFetch })
      );
      store.saveNotionSync(owner, result.saved);
      store.removeNotionSync(owner, result.removed);
      const { saved, removed, ...summary } = result;
      return summary;
    } finally {
      notionSyncing = false;
    }
  };
  // NOTION_AUTO_SYNC=1 in .env: push administrators' records on a timer. Off by default.
  const autoSync = async () => {
    const config = await notionConfig();
    if (!config.autoSync || !config.token || !config.databaseId || notionSyncing) return;
    for (const owner of store.adminIds()) {
      const result = await pushNotion(owner, config);
      if (result.failed.length) logError(`Notion 自动同步：${result.failed.length} 条失败`);
    }
  };
  const notionTimer =
    notionInterval &&
    setInterval(() => autoSync().catch(error => logError('Notion 自动同步失败：' + error.message)), notionInterval);
  notionTimer?.unref();
  try {
    const emailAccounts = new EmailAccounts(store, mailTransport);
    const runner = new CatalogueRunner(store, {
      discover: discover === fetchCatalogue ? () => fetchCatalogue({ cachedJobs: store.catalogue().jobs }) : discover
    });
    let parsing = false;
    let exporting = false;
    // Per-owner list cache: same data version within the same minute gives the same list. The minute
    // bounds time-based facts (deadlines, today/yesterday); refresh status is added live by the caller.
    const viewCache = new Map();
    const cachedView = (owner, key, build) => {
      const version = store.dataVersion(),
        minute = Math.floor(store.now() / 60000),
        id = owner + '|' + key,
        hit = viewCache.get(id);
      if (version !== null && hit?.version === version && hit.minute === minute) return hit.value;
      const value = build();
      if (version !== null) viewCache.set(id, { version, minute, value });
      return value;
    };
    // A score depends only on the owner's resume version and the JD text, so it is kept per owner and
    // resume version; a new upload or re-parse changes textHash and starts fresh. Bounded.
    const scoreMemo = new Map();
    const memoScore = (owner, job, resume, profile) => {
      const key = resume ? [owner, resume.fileId, resume.textHash, job.jd || ''].join('\u0000') : null;
      let score = key && scoreMemo.get(key);
      if (!score) {
        score = scoreFor(job, resume, profile);
        if (key) {
          if (scoreMemo.size >= 5000) scoreMemo.clear();
          scoreMemo.set(key, score);
        }
      }
      return score;
    };
    const scored = (owner, job, cache = {}) => {
      const { resume, selection } = store.resolveResume(owner, job, cache);
      // One profile per resume per request (it was rebuilt for every job); never kept across requests.
      cache.profiles ??= new Map();
      if (resume && !cache.profiles.has(resume.fileId)) cache.profiles.set(resume.fileId, resumeProfile(resume));
      return {
        ...job,
        resumeSelection: selection,
        eligibilityExclusion: store.citizenExclusion(owner, job),
        match: {
          ...memoScore(owner, job, resume, resume ? cache.profiles.get(resume.fileId) : undefined),
          selection,
          ...(!resume ? { reason: selection.reason } : {})
        }
      };
    };
    const server = httpServer ?? createServer();
    server.on('request', async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
      );
      try {
        const host = `127.0.0.1:${server.address().port}`,
          origin = `http://${host}`;
        const path = new URL(req.url, origin).pathname;
        if (
          req.headers.host !== host ||
          (req.headers.origin && req.headers.origin !== origin) ||
          req.headers['sec-fetch-site'] === 'cross-site'
        )
          fail(403, '仅允许本机工作区访问');
        const mutation = !['GET', 'HEAD'].includes(req.method);
        if (mutation && req.headers.origin !== origin) fail(403, '请求来源不正确');
        if (req.method === 'GET' && assets.has(path)) {
          const [name, type] = assets.get(path);
          res.setHeader('Content-Type', `${type}; charset=utf-8`);
          return res.end(await readFile(resolve(root, 'web/v2', name)));
        }
        if (req.method === 'GET' && path === '/api/health')
          return json(res, 200, {
            app: 'career-queue-v2-local',
            stage: 'workspace-preview',
            workspaceId: workspaceId(root),
            ready: true
          });
        if (req.method === 'GET' && path === '/api/registration')
          return json(res, 200, {
            registrationOpen: store.registrationOpen(),
            securityVersion: 1,
            emailVerification: !legacyRegistration,
            emailReady: emailAccounts.ready
          });
        const emailRoutes = {
          '/api/email/resend': 'resend',
          '/api/email/verify': 'verify',
          '/api/password/request': 'request',
          '/api/password/reset': 'reset'
        };
        if (req.method === 'POST' && (emailRoutes[path] || (path === '/api/register' && !legacyRegistration))) {
          const input = await jsonBody(req),
            source = req.socket.remoteAddress || 'unknown',
            kind = emailRoutes[path];
          const result =
            kind === 'verify' || kind === 'reset'
              ? await emailAccounts.complete(input, kind, source)
              : kind === 'request'
                ? emailAccounts.requestReset(input, source)
                : emailAccounts.requestVerification(input, source, kind === 'resend');
          return json(res, kind === 'verify' || kind === 'reset' ? 200 : 202, result);
        }
        if (req.method === 'POST' && ['/api/register', '/api/login'].includes(path)) {
          const account = await store.authenticate(
            await jsonBody(req),
            path === '/api/register',
            req.socket.remoteAddress || 'unknown'
          );
          const previous = tokenFrom(req);
          if (previous) store.logout(previous);
          res.setHeader('Set-Cookie', cookie(account.token));
          return json(res, 200, { user: account.user, csrf: account.csrf, expires: account.expires });
        }
        const token = tokenFrom(req),
          session = store.session(token);
        if (!session) fail(401, '请重新登录');
        if (path !== '/api/session' && req.headers['x-cq-csrf'] !== session.csrf) fail(403, '页面已失效，请刷新后重试');
        const owner = session.id;
        const input = async () => {
          const value = await jsonBody(
            req,
            path.startsWith('/api/school') ? 1048576 : path.startsWith('/api/jobs') ? 262144 : 16384
          );
          if (!store.session(token)) fail(401, '请重新登录');
          return value;
        };
        if (req.method === 'GET' && path === '/api/session')
          return json(res, 200, {
            user: { id: owner, username: session.username, role: session.role },
            csrf: session.csrf,
            expires: session.expires
          });
        if (req.method === 'POST' && path === '/api/account/password') {
          const result = await store.changePassword(token, await input());
          res.setHeader('Set-Cookie', cookie('', 0));
          return json(res, 200, result);
        }
        if (req.method === 'PUT' && path === '/api/admin/registration')
          return json(res, 200, store.setRegistration(owner, (await input()).registrationOpen));
        if (
          ['/api/admin/invitations', '/api/admin/accounts', '/api/admin/security-events'].includes(path) ||
          /^\/api\/admin\/(?:invitations\/[a-f0-9-]{36}\/revoke|accounts\/[a-f0-9-]{36}\/status)$/.test(path)
        ) {
          store.security.admin(owner);
          if (mutation) store.security.resource(owner, 'admin');
          if (path === '/api/admin/invitations' && req.method === 'GET')
            return json(res, 200, store.security.invitations(owner));
          if (path === '/api/admin/invitations' && req.method === 'POST')
            return json(res, 201, store.security.issue(owner, await input()));
          if (path === '/api/admin/accounts' && req.method === 'GET')
            return json(res, 200, store.security.users(owner));
          if (path === '/api/admin/security-events' && req.method === 'GET')
            return json(res, 200, store.security.events(owner));
          const invitation = path.match(/^\/api\/admin\/invitations\/([a-f0-9-]{36})\/revoke$/);
          if (invitation && req.method === 'POST')
            return json(res, 200, store.security.revoke(owner, invitation[1], await input()));
          const status = path.match(/^\/api\/admin\/accounts\/([a-f0-9-]{36})\/status$/);
          if (status && req.method === 'PUT')
            return json(res, 200, store.security.status(owner, status[1], await input()));
        }
        if (mutation) {
          const kind =
            path === '/api/files'
              ? 'upload'
              : /\/parse$/.test(path)
                ? 'parse'
                : /\/view$/.test(path) && path.startsWith('/api/files/')
                  ? 'preview'
                  : path === '/api/data/export'
                    ? 'export'
                    : /^\/api\/recommendations\/(update|refresh)$/.test(path)
                      ? 'refresh'
                      : null;
          if (kind) store.security.resource(owner, kind);
        }
        if (req.method === 'POST' && path === '/api/logout') {
          store.logout(token);
          res.setHeader('Set-Cookie', cookie('', 0));
          return json(res, 200, { ok: true });
        }
        if (path === '/api/preferences' && ['GET', 'PUT'].includes(req.method))
          return json(res, 200, store.preferences(owner, req.method === 'PUT' ? await input() : undefined));
        if (path === '/api/data/migrations' && req.method === 'GET')
          return json(res, 200, store.migrationReceipts(owner));
        if (path === '/api/data/usage' && req.method === 'GET') return json(res, 200, store.usage(owner));
        if (path === '/api/data/export' && req.method === 'POST') {
          if (exporting) fail(409, '正在准备另一份导出，请稍后重试');
          exporting = true;
          try {
            const bytes = await archive(store.exportData(owner));
            if (!store.session(token)) fail(401, '会话已结束，未发送私人导出');
            res.writeHead(200, {
              'Content-Type': 'application/zip',
              'Content-Disposition': 'attachment; filename="career-queue-personal.zip"'
            });
            return res.end(bytes);
          } finally {
            exporting = false;
          }
        }
        if (path === '/api/applications' && req.method === 'GET') return json(res, 200, store.applications(owner));
        if (path === '/api/backup' && req.method === 'GET') {
          if (session.role !== 'admin') fail(403, '仅管理员可查看备份');
          const list = backups ? await listBackups(backups) : [];
          return json(res, 200, {
            enabled: Boolean(backups),
            count: list.length,
            lastBackup: list[0]?.createdAt ?? null
          });
        }
        if (path === '/api/applications/notion' && req.method === 'GET') {
          const config = await notionConfig();
          return json(res, 200, {
            configured: Boolean(config.token && config.databaseId),
            autoSync: Boolean(notionTimer && config.autoSync),
            canSync: session.role === 'admin',
            ...store.notionSyncSummary(owner)
          });
        }
        if (path === '/api/applications/notion' && req.method === 'POST') {
          // One Notion database per machine, so only the administrator pushes to it.
          if (session.role !== 'admin') fail(403, '仅管理员可同步到 Notion');
          const config = await notionConfig();
          if (!config.token || !config.databaseId)
            fail(409, 'Notion 尚未配置：请在项目 .env 填写 NOTION_TOKEN 和 NOTION_APPLICATIONS_DATABASE_ID');
          if (notionSyncing) fail(409, '正在同步，请稍候');
          let summary;
          try {
            summary = await pushNotion(owner, config);
          } catch (error) {
            fail(502, error.message);
          }
          return json(res, 200, { ...summary, ...store.notionSyncSummary(owner) });
        }
        if (path === '/api/applications/export.xlsx' && req.method === 'GET') {
          const bytes = applicationsWorkbook(store.applications(owner)),
            day = new Date(store.now()).toISOString().slice(0, 10);
          res.writeHead(200, {
            'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            'Content-Disposition': `attachment; filename="applications-${day}.xlsx"; filename*=UTF-8''${encodeURIComponent('申请记录-' + day + '.xlsx')}`,
            'Cache-Control': 'no-store'
          });
          return res.end(bytes);
        }
        const tracking = path.match(/^\/api\/jobs\/([a-f0-9-]{36})\/tracking$/);
        if (tracking && req.method === 'PUT')
          return json(res, 200, store.saveApplicationTracking(owner, tracking[1], await input()));
        const stage = path.match(/^\/api\/jobs\/([a-f0-9-]{36})\/stage-events(?:\/([a-f0-9-]{36})\/void)?$/);
        if (stage && req.method === 'POST')
          return json(
            res,
            200,
            stage[2]
              ? store.voidApplicationStage(owner, stage[1], stage[2], await input())
              : store.addApplicationStage(owner, stage[1], await input())
          );
        if (['/api/school/capture-preview', '/api/school/capture-import'].includes(path) && req.method === 'POST')
          return json(res, 200, schoolCapture(store, owner, await input(), path.endsWith('capture-import')));
        if (path === '/api/school/opportunities' && req.method === 'GET')
          return json(
            res,
            200,
            store.pendingSchoolOpportunities(owner).filter(item => inOpportunityScope({ ...item.facts, ...item.row }))
          );
        if (path === '/api/school/opportunities' && req.method === 'POST')
          return json(res, 200, store.confirmSchoolOpportunities(owner, await input()));
        if (path === '/api/school/opportunities/start' && req.method === 'POST') {
          const value = await input();
          return json(res, 200, store.startSchoolOpportunity(owner, value.schoolId, value.fingerprint));
        }
        if (path === '/api/school' && req.method === 'GET')
          return json(
            res,
            200,
            store.schoolRecords(owner).map(row => ({
              ...row,
              eligibilityExclusion: store.citizenExclusion(owner, { ...row.row, schoolId: row.schoolId })
            }))
          );
        if (path === '/api/school/history' && req.method === 'GET')
          return json(res, 200, { events: store.schoolHistory(owner), sources: store.schoolSubmissionSources(owner) });
        const schoolContext = path.match(/^\/api\/jobs\/([a-f0-9-]{36})\/school-context$/);
        if (schoolContext && req.method === 'GET') return json(res, 200, store.schoolContext(owner, schoolContext[1]));
        const schoolChange = path.match(/^\/api\/school\/(\d+)\/(change-preview|changes)$/);
        if (schoolChange && req.method === 'POST')
          return json(
            res,
            200,
            schoolChange[2] === 'change-preview'
              ? store.schoolChangePreview(owner, schoolChange[1], await input())
              : store.changeSchool(owner, schoolChange[1], await input())
          );
        if (path === '/api/school/preview' && req.method === 'POST')
          return json(res, 200, store.schoolPreview(owner, (await input()).text));
        if (path === '/api/school/import' && req.method === 'POST')
          return json(res, 200, store.importSchool(owner, await input()));
        if (path === '/api/withdrawn-applications' && req.method === 'GET')
          return json(res, 200, store.withdrawnApplications(owner));
        const confirmationChange = path.match(
          /^\/api\/jobs\/([a-f0-9-]{36})\/submission-confirmations\/([a-f0-9-]{36})\/changes$/
        );
        if (confirmationChange && req.method === 'POST')
          return json(
            res,
            200,
            store.changeConfirmation(owner, confirmationChange[1], confirmationChange[2], await input())
          );
        const application = path.match(/^\/api\/jobs\/([a-f0-9-]{36})\/(application|channel|submission-confirmation)$/);
        if (application) {
          const [, id, operation] = application;
          if (operation === 'application' && req.method === 'GET') return json(res, 200, store.application(owner, id));
          if (operation === 'channel' && req.method === 'PUT')
            return json(res, 200, store.setApplicationChannel(owner, id, await input()));
          if (operation === 'submission-confirmation' && req.method === 'POST')
            return json(res, 200, store.confirmSubmission(owner, id, await input()));
        }
        const viewing = path.match(/^\/api\/files\/([a-f0-9-]{36})\/view$/);
        if (viewing && req.method === 'POST') {
          await input();
          const file = store.file(owner, viewing[1], { includeDeleted: true });
          if (file.size > FILE_BYTES || file.bytes.length !== file.size || digest(file.bytes) !== file.sha256)
            fail(422, '文件校验失败，原件保持不变');
          if (parsing) fail(409, '正在读取另一个文件，请稍后重试');
          parsing = true;
          try {
            const data =
              file.format === 'pdf'
                ? { mode: 'pages', ...(await preview(file)) }
                : { mode: 'text', text: (await documentText(file)).text };
            if (!store.session(token)) fail(401, '请重新登录');
            store.file(owner, file.id, { includeDeleted: true });
            return json(res, 200, { ...data, id: file.id, name: file.name, format: file.format, sha256: file.sha256 });
          } finally {
            parsing = false;
          }
        }
        if (path === '/api/resume-routing' && req.method === 'GET')
          return json(res, 200, {
            bindings: store.resumeBindings(owner),
            legacy: store.activeResume(owner)?.name || null
          });
        const baselineRoute = path.match(/^\/api\/resume-routing\/(cs|data)$/);
        if (baselineRoute && req.method === 'PUT')
          return json(res, 200, store.setResumeBaseline(owner, baselineRoute[1], await input()));
        const resumeRoute = path.match(/^\/api\/jobs\/([a-f0-9-]{36})\/resume-selection$/);
        if (resumeRoute && req.method === 'GET')
          return json(res, 200, store.resolveResume(owner, store.job(owner, resumeRoute[1])).selection);
        if (resumeRoute && req.method === 'PUT')
          return json(res, 200, store.setResumeOverride(owner, resumeRoute[1], await input()));
        if (path === '/api/resume' && req.method === 'GET') return json(res, 200, store.activeResume(owner));
        if (path === '/api/resume/activate' && req.method === 'POST')
          return json(res, 200, store.activateResume(owner, await input()));
        if (path === '/api/resume/clear' && req.method === 'POST') {
          store.clearResume(owner);
          return json(res, 200, { ok: true });
        }
        const parsed = path.match(/^\/api\/files\/([a-f0-9-]{36})\/parse$/);
        if (parsed && req.method === 'POST') {
          const file = store.file(owner, parsed[1]),
            cached = store.parsedResume(owner, parsed[1]);
          if (cached) return json(res, 200, cached);
          if (parsing) fail(409, '另一个文件正在解析，请稍后重试');
          parsing = true;
          try {
            const result = await extract(file);
            if (!store.session(token)) fail(401, '请重新登录');
            return json(res, 200, store.saveParsed(owner, file.id, result));
          } finally {
            parsing = false;
          }
        }
        if (path === '/api/discovery/status' && req.method === 'GET') return json(res, 200, runner.status());
        if (path === '/api/recommendations' && req.method === 'GET') {
          const view = cachedView(owner, 'recommendations', () => {
            const { discoveryHistory, ...catalogue } = store.catalogue();
            const data = {
                ...catalogue,
                jobs: store.pendingOpportunities(owner).filter(job => inOpportunityScope(job))
              },
              preferences = store.preferences(owner),
              scoreCache = {};
            return {
              ...data,
              total: data.jobs.length,
              jobs: recommend(
                data.jobs.map(job => ({ ...job, classification: cachedClassification(job, scoreCache) })),
                preferences,
                null,
                new Date(store.now())
              ).map(job => scored(owner, job, scoreCache)),
              unsupportedType: Boolean(
                preferences.jobTypes && !['intern', 'co-op', 'intern,co-op'].includes(preferences.jobTypes)
              )
            };
          });
          return json(res, 200, { ...view, refreshing: Boolean(runner.pending) });
        }
        if (path === '/api/eligibility/exclusions' && req.method === 'GET')
          return json(
            res,
            200,
            cachedView(owner, 'exclusions', () => store.eligibilityExclusions(owner))
          );
        if (path === '/api/recommendations/update' && req.method === 'POST') {
          const value = await input();
          return json(res, 202, runner.requestRefresh(value.trigger));
        }
        if (path === '/api/recommendations/refresh' && req.method === 'POST') {
          await input();
          const result = await runner.start('manual');
          if (!store.session(token)) fail(401, '请重新登录');
          return json(res, 200, { sources: result.sources, finishedAt: result.finishedAt });
        }
        const suggested = path.match(/^\/api\/recommendations\/([a-f0-9]{64})\/(?:save|prepare)$/);
        if (suggested && req.method === 'POST')
          return json(res, 200, scored(owner, store.saveSuggested(owner, suggested[1])));
        if (path === '/api/jobs' && req.method === 'GET') {
          const cache = {};
          return json(
            res,
            200,
            store.jobs(owner).map(job => scored(owner, job, cache))
          );
        }
        if (path === '/api/jobs' && req.method === 'POST')
          return json(res, 201, scored(owner, store.saveJob(owner, await input())));
        const returned = path.match(/^\/api\/jobs\/([a-f0-9-]{36})\/return$/);
        if (returned && req.method === 'PUT') {
          await input();
          return json(res, 200, scored(owner, store.returnJob(owner, returned[1])));
        }
        const visibility = path.match(/^\/api\/jobs\/([a-f0-9-]{36})\/visibility$/);
        if (visibility && req.method === 'PUT')
          return json(res, 200, scored(owner, store.setJobHidden(owner, visibility[1], (await input()).hidden)));
        const job = path.match(/^\/api\/jobs\/([a-f0-9-]{36})$/);
        if (job && req.method === 'GET') return json(res, 200, scored(owner, store.job(owner, job[1])));
        if (job && req.method === 'PUT')
          return json(res, 200, scored(owner, store.saveJob(owner, await input(), job[1])));
        if (path === '/api/files/trash' && req.method === 'GET')
          return json(
            res,
            200,
            store.files(owner, { includeDeleted: true }).filter(file => file.deletedAt !== null)
          );
        const fileKind = path.match(/^\/api\/files\/([a-f0-9-]{36})\/kind$/);
        if (fileKind && req.method === 'PUT')
          return json(res, 200, store.setFileKind(owner, fileKind[1], (await input()).kind));
        const fileUnbind = path.match(/^\/api\/files\/([a-f0-9-]{36})\/unbind$/);
        if (fileUnbind && req.method === 'POST') {
          await input();
          return json(res, 200, store.unbindResumeFile(owner, fileUnbind[1]));
        }
        const fileAction = path.match(/^\/api\/files\/([a-f0-9-]{36})\/(trash|restore|purge)$/);
        if (fileAction && req.method === 'POST') {
          const value = await input();
          return json(
            res,
            200,
            fileAction[2] === 'trash'
              ? store.trashFile(owner, fileAction[1], value)
              : fileAction[2] === 'purge'
                ? store.purgeFile(owner, fileAction[1], value)
                : store.restoreFile(owner, fileAction[1])
          );
        }
        if (path === '/api/files' && req.method === 'GET') return json(res, 200, store.files(owner));
        if (path === '/api/files' && req.method === 'POST') {
          if (req.headers['content-type'] !== 'application/octet-stream') fail(415, '请上传原始文件');
          let name;
          try {
            name = decodeURIComponent(req.headers['x-file-name'] ?? '');
          } catch {
            fail(400, '文件名不正确');
          }
          const bytes = await body(req, FILE_BYTES);
          // Recheck after an upload: logout or expiration may happen while reading the body.
          if (!store.session(token)) fail(401, '请重新登录');
          return json(res, 201, store.saveFile(owner, name, bytes, req.headers['x-file-kind'] ?? 'unknown'));
        }
        const file = path.match(/^\/api\/files\/([a-f0-9-]{36})(\/view-download)?$/);
        if (file && req.method === 'GET') {
          // A tab opened by another account must not download using a replaced shared cookie.
          if (req.headers['x-cq-csrf'] !== session.csrf) fail(403, '请从当前工作区下载');
          const row = file[2]
            ? store.file(owner, file[1], { includeDeleted: true })
            : store.downloadFile(owner, file[1]);
          res.setHeader('Content-Type', 'application/octet-stream');
          res.setHeader(
            'Content-Disposition',
            `attachment; filename="document.${row.format}"; filename*=UTF-8''${encodeURIComponent(row.name).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase())}`
          );
          return res.end(Buffer.from(row.bytes));
        }
        fail(404, '未找到此页面');
      } catch (error) {
        if (!error.status) logError(`${req.method} ${String(req.url).split('?')[0]} failed:`, error?.stack || error);
        if (error.retryAfter && !res.headersSent) res.setHeader('Retry-After', String(error.retryAfter));
        if (!res.headersSent)
          json(res, error.status ?? 500, { error: error.status ? error.message : '暂时无法保存或读取，请重试' });
        else res.end();
      }
    });
    server.requestTimeout = 30000;
    server.on('close', () => {
      clearInterval(notionTimer);
      emailAccounts.close();
      store.close();
    });
    return server;
  } catch (error) {
    store.close();
    throw error;
  }
}

// Reserve the listener before opening/migrating the database. A duplicate start is read-only.
export async function startWorkspace({ port = 4322, ...options } = {}) {
  const server = createServer();
  await new Promise((done, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.removeListener('error', reject);
      done();
    });
  });
  try {
    return workspaceServer({ ...options, httpServer: server });
  } catch (error) {
    await new Promise(done => server.close(done));
    throw error;
  }
}
export function startupMessage(error, port = 4322) {
  return error.code === 'EADDRINUSE'
    ? port + ' 端口已被占用，本次未打开数据库。请检查已有实例，不要重复启动；不会停止现用服务。'
    : '本机工作区启动失败。请检查配置文件、数据目录权限和数据库完整性；不要删除原数据库。';
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const backups = resolve(root, 'private/v2-backups');
    await startWorkspace({ backups, notionInterval: 10 * 60000 });
    // Daily automatic backup, checked hourly; a failure is logged and retried next hour.
    const check = () =>
      autoBackup({ source: resolve(root, 'private/v2-local/workspaces.sqlite'), dir: backups }).catch(error =>
        console.error('自动备份失败：' + error.message)
      );
    setTimeout(check, 60000).unref();
    setInterval(check, 60 * 60000).unref();
    console.log('Career Queue v2 本机工作区预览：http://127.0.0.1:4322/');
  } catch (error) {
    console.error(startupMessage(error));
    process.exitCode = 1;
  }
}

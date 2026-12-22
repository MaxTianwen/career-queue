import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { assets } from './assets.mjs';
import { autoBackup } from './auto-backup.mjs';
import { fetchCatalogue } from './catalogue.mjs';
import { CatalogueRunner } from './discovery-runner.mjs';
import { EmailAccounts } from './email-accounts.mjs';
import { readJson, router, sendJson, sendResult, sessionToken } from './http.mjs';
import { JobViews } from './job-views.mjs';
import { NotionService, notionConfigReader } from './notion-service.mjs';
import { renderPdf } from './pdf-preview.mjs';
import { extractResume, extractDocumentText } from './resume.mjs';
import { WorkspaceStore } from './store.mjs';
import { fail } from './store/shared.mjs';
import { publicRoutes } from './routes/public.mjs';
import { accountRoutes } from './routes/account.mjs';
import { jobRoutes } from './routes/jobs.mjs';
import { submissionRoutes } from './routes/submissions.mjs';
import { schoolRoutes } from './routes/school.mjs';
import { fileRoutes } from './routes/files.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const publicRoute = router(publicRoutes);
const accountRoute = router([...accountRoutes, ...jobRoutes, ...submissionRoutes, ...schoolRoutes, ...fileRoutes]);

// Largest JSON body accepted: a pasted school table, then a job description, then small forms.
const inputLimit = path => (path.startsWith('/api/school') ? 1048576 : path.startsWith('/api/jobs') ? 262144 : 16384);

// A refresh starts from what the last one read, when each board was read and which employers asked it to wait.
function refreshCatalogue(store) {
  const { jobs, boardPauses, boardVisits } = store.catalogue();
  return fetchCatalogue({ cachedJobs: jobs, boardPauses, boardVisits });
}
export function workspaceServer({
  database = resolve(root, 'private/v2-local/workspaces.sqlite'),
  now,
  extract = extractResume,
  discover = fetchCatalogue,
  preview = renderPdf,
  documentText = extractDocumentText,
  mailTransport = null,
  legacyRegistration = false,
  httpServer = null,
  logError = console.error,
  notionConfig = notionConfigReader(resolve(root, '.env')),
  notionFetch = fetch,
  notionInterval = null,
  backups = null
} = {}) {
  const store = new WorkspaceStore(database, { now });
  const notion = new NotionService(store, {
    config: notionConfig,
    fetchImpl: notionFetch,
    interval: notionInterval,
    logError
  });
  try {
    const emailAccounts = new EmailAccounts(store, mailTransport);
    const runner = new CatalogueRunner(store, {
      discover: discover === fetchCatalogue ? () => refreshCatalogue(store) : discover
    });
    // Everything a route handler may use; each request adds its own part.
    const services = {
      root,
      store,
      notion,
      emailAccounts,
      runner,
      views: new JobViews(store),
      readers: { extract, preview, documentText },
      reading: { busy: false },
      legacyRegistration,
      backups
    };
    const server = httpServer ?? createServer();

    // 1. Only this machine's own pages may call the server.
    function checkOrigin(req) {
      const host = `127.0.0.1:${server.address().port}`,
        origin = `http://${host}`;
      if (
        req.headers.host !== host ||
        (req.headers.origin && req.headers.origin !== origin) ||
        req.headers['sec-fetch-site'] === 'cross-site'
      )
        fail(403, '仅允许本机工作区访问');
      if (!['GET', 'HEAD'].includes(req.method) && req.headers.origin !== origin) fail(403, '请求来源不正确');
      return new URL(req.url, origin).pathname;
    }
    // 2. Everything but sign-in needs a live session and the page's CSRF token.
    function signedIn(req, path) {
      const token = sessionToken(req),
        session = store.session(token);
      if (!session) fail(401, '请重新登录');
      if (path !== '/api/session' && req.headers['x-cq-csrf'] !== session.csrf) fail(403, '页面已失效，请刷新后重试');
      // Checked again after slow steps: logout or expiry may happen meanwhile.
      const checkSession = () => {
        if (!store.session(token)) fail(401, '请重新登录');
      };
      const input = async () => {
        const value = await readJson(req, inputLimit(path));
        checkSession();
        return value;
      };
      return { token, session, owner: session.id, checkSession, input };
    }
    async function handle(req, res) {
      const path = checkOrigin(req);
      if (req.method === 'GET' && assets.has(path)) {
        const [name, type] = assets.get(path);
        res.setHeader('Content-Type', `${type}; charset=utf-8`);
        return res.end(await readFile(resolve(root, 'web/v2', name)));
      }
      const open = publicRoute(req.method, path);
      if (open) return sendResult(res, await open.handler({ ...services, req, res }));
      const account = signedIn(req, path),
        route = accountRoute(req.method, path);
      if (!route) fail(404, '未找到此页面');
      if (route.limit) store.security.resource(account.owner, route.limit);
      sendResult(res, await route.handler({ ...services, ...account, params: route.params, req, res }));
    }
    server.on('request', async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
      );
      try {
        await handle(req, res);
      } catch (error) {
        if (!error.status) logError(`${req.method} ${String(req.url).split('?')[0]} failed:`, error?.stack || error);
        if (error.retryAfter && !res.headersSent) res.setHeader('Retry-After', String(error.retryAfter));
        if (!res.headersSent)
          sendJson(res, error.status ?? 500, { error: error.status ? error.message : '暂时无法保存或读取，请重试' });
        else res.end();
      }
    });
    server.requestTimeout = 30000;
    server.on('close', () => {
      notion.close();
      emailAccounts.close();
      store.close();
    });
    return server;
  } catch (error) {
    notion.close();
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

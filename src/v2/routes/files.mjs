import { readBody, reply } from '../http.mjs';
import { digest } from '../resume.mjs';
import { fail, FILE_BYTES } from '../store/shared.mjs';

// Reading a document starts an external process, so one file is read at a time.
async function readDocument(context, busyMessage, read) {
  if (context.reading.busy) fail(409, busyMessage);
  context.reading.busy = true;
  try {
    const result = await read();
    context.checkSession();
    return result;
  } finally {
    context.reading.busy = false;
  }
}
async function upload({ store, owner, req, checkSession }) {
  if (req.headers['content-type'] !== 'application/octet-stream') fail(415, '请上传原始文件');
  let name;
  try {
    name = decodeURIComponent(req.headers['x-file-name'] ?? '');
  } catch {
    fail(400, '文件名不正确');
  }
  const bytes = await readBody(req, FILE_BYTES);
  checkSession();
  return reply(201, store.saveFile(owner, name, bytes, req.headers['x-file-kind'] ?? 'unknown'));
}
async function view(context) {
  const { store, owner, params, input, readers } = context;
  await input();
  const file = store.file(owner, params.id, { includeDeleted: true });
  if (file.size > FILE_BYTES || file.bytes.length !== file.size || digest(file.bytes) !== file.sha256)
    fail(422, '文件校验失败，原件保持不变');
  const data = await readDocument(context, '正在读取另一个文件，请稍后重试', async () =>
    file.format === 'pdf'
      ? { mode: 'pages', ...(await readers.preview(file)) }
      : { mode: 'text', text: (await readers.documentText(file)).text }
  );
  store.file(owner, file.id, { includeDeleted: true });
  return { ...data, id: file.id, name: file.name, format: file.format, sha256: file.sha256 };
}
async function parse(context) {
  const { store, owner, params, readers } = context;
  const file = store.file(owner, params.id),
    cached = store.parsedResume(owner, params.id);
  if (cached) return cached;
  const result = await readDocument(context, '另一个文件正在解析，请稍后重试', () => readers.extract(file));
  return store.saveParsed(owner, file.id, result);
}
function download({ res }, row) {
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="document.${row.format}"; filename*=UTF-8''${encodeURIComponent(row.name).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase())}`
  );
  res.end(Buffer.from(row.bytes));
}

export const fileRoutes = [
  ['GET', '/api/files', ({ store, owner }) => store.files(owner)],
  ['POST', '/api/files', upload, { limit: 'upload' }],
  [
    'GET',
    '/api/files/trash',
    ({ store, owner }) => store.files(owner, { includeDeleted: true }).filter(file => file.deletedAt !== null)
  ],
  ['GET', '/api/files/:id', context => download(context, context.store.downloadFile(context.owner, context.params.id))],
  [
    'GET',
    '/api/files/:id/view-download',
    context => download(context, context.store.file(context.owner, context.params.id, { includeDeleted: true }))
  ],
  ['POST', '/api/files/:id/view', view, { limit: 'preview' }],
  ['POST', '/api/files/:id/parse', parse, { limit: 'parse' }],
  [
    'PUT',
    '/api/files/:id/kind',
    async ({ store, owner, params, input }) => store.setFileKind(owner, params.id, (await input()).kind)
  ],
  [
    'POST',
    '/api/files/:id/trash',
    async ({ store, owner, params, input }) => store.trashFile(owner, params.id, await input())
  ],
  [
    'POST',
    '/api/files/:id/restore',
    async ({ store, owner, params, input }) => {
      await input();
      return store.restoreFile(owner, params.id);
    }
  ],
  [
    'POST',
    '/api/files/:id/purge',
    async ({ store, owner, params, input }) => store.purgeFile(owner, params.id, await input())
  ],
  [
    'POST',
    '/api/files/:id/unbind',
    async ({ store, owner, params, input }) => {
      await input();
      return store.unbindResumeFile(owner, params.id);
    }
  ],

  // Baseline resumes used for scoring
  [
    'GET',
    '/api/resume-routing',
    ({ store, owner }) => ({
      bindings: store.resumeBindings(owner),
      legacy: store.activeResume(owner)?.name || null
    })
  ],
  [
    'PUT',
    '/api/resume-routing/:track',
    async ({ store, owner, params, input }) => store.setResumeBaseline(owner, params.track, await input())
  ],
  ['GET', '/api/resume', ({ store, owner }) => store.activeResume(owner)],
  ['POST', '/api/resume/activate', async ({ store, owner, input }) => store.activateResume(owner, await input())],
  [
    'POST',
    '/api/resume/clear',
    ({ store, owner }) => {
      store.clearResume(owner);
      return { ok: true };
    }
  ]
];

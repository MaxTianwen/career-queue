import { renderPdf } from '../src/v2/pdf-preview.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { WorkspaceStore } from '../src/v2/store.mjs';
import { FILE_BYTES } from '../src/v2/store/shared.mjs';
import { startWorkspace } from '../src/v2/server.mjs';
import { extractResume, extractDocumentText } from '../src/v2/resume.mjs';
import { documentBytes, python } from './helpers/file-view-fixture.mjs';
import { applicationCells } from '../web/v2/application-table.js';
const password = 'Synthetic view password!';
async function fixture(t, options = {}) {
  const database = resolve('output/test-runs', randomUUID(), 'db.sqlite'),
    s = new WorkspaceStore(database),
    a = await s.createAdmin({ username: 'alice', password }),
    b = await s.createAdmin({ username: 'bob', password }),
    server = await startWorkspace({
      port: 0,
      database,
      preview: file => renderPdf(file, python),
      documentText: file => extractDocumentText(file, python),
      ...options
    });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(r => server.close(r));
    s.close();
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const login = async name => {
    const r = await fetch(origin + '/api/login', {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: name, password })
      }),
      data = await r.json();
    return { Origin: origin, Cookie: r.headers.get('set-cookie').split(';')[0], 'X-CQ-CSRF': data.csrf };
  };
  const auth = await login('alice'),
    other = await login('bob'),
    view = (id, h = auth) =>
      fetch(origin + '/api/files/' + id + '/view', {
        method: 'POST',
        headers: { ...h, 'Content-Type': 'application/json' },
        body: '{}'
      });
  return { s, a: a.id, b: b.id, origin, auth, other, view };
}
test('MyFiles previews real PDF for every purpose and archives without approving material or changing bytes', async t => {
  const { s, a, origin, auth, view } = await fixture(t),
    bytes = documentBytes();
  for (const kind of ['resume', 'cover', 'unknown']) {
    const f = s.saveFile(a, "中文 <img onerror=1> O'Brien.pdf", bytes, kind),
      r = await view(f.id),
      v = await r.json();
    assert.equal(r.status, 200);
    assert.match(r.headers.get('cache-control'), /no-store/);
    assert.equal(v.mode, 'pages');
    assert.equal(v.name, f.name);
    assert.equal(v.pages, 1);
    assert(v.images[0].startsWith('iVBORw0KGgo'));
    s.trashFile(a, f.id, { name: f.name, sha256: f.sha256, confirmed: true });
    assert.equal((await view(f.id)).status, 200);
    const d = await fetch(origin + '/api/files/' + f.id + '/view-download', { headers: auth });
    assert.equal(d.status, 200);
    assert.equal(d.headers.get('content-type'), 'application/octet-stream');
    assert.equal(d.headers.get('x-content-type-options'), 'nosniff');
    assert.match(d.headers.get('content-disposition'), /^attachment;/);
    assert.deepEqual(Buffer.from(await d.arrayBuffer()), bytes);
    assert.deepEqual(Buffer.from(s.file(a, f.id, { includeDeleted: true }).bytes), bytes);
  }
  for (const table of ['resume_text', 'active_resume', 'pdf_reviews', 'materials'])
    assert.equal(s.db.prepare('SELECT count(*) n FROM ' + table).get().n, 0);
});
test('Word preview is passive text, supports short letters and leaves resume parsing rules unchanged', async t => {
  const { s, a, view } = await fixture(t),
    bytes = documentBytes('short'),
    f = s.saveFile(a, 'letter.docx', bytes, 'cover'),
    r = await view(f.id),
    v = await r.json();
  assert.equal(r.status, 200);
  assert.equal(v.mode, 'text');
  assert.equal(v.text, 'Hi');
  assert.equal(v.images, undefined);
  await assert.rejects(extractResume(s.file(a, f.id), python), { status: 422 });
  assert.equal((await extractDocumentText(s.file(a, f.id), python)).text, 'Hi');
  const html = s.saveFile(a, 'unknown.docx', documentBytes('docx'));
  const result = await (await view(html.id)).json();
  assert(result.text.includes('<img src=x onerror=alert(1)>'));
  assert.equal(s.db.prepare('SELECT count(*) n FROM resume_text').get().n, 0);
});
test('preview and archived download enforce owner, CSRF, origin, expired sessions and absent file', async t => {
  const { s, a, view, origin, auth, other } = await fixture(t),
    f = s.saveFile(a, 'private.pdf', documentBytes());
  assert.equal((await view(f.id, other)).status, 404);
  assert.equal((await view(f.id, { ...auth, 'X-CQ-CSRF': 'wrong' })).status, 403);
  assert.equal((await view(f.id, { ...auth, Origin: 'https://evil.invalid' })).status, 403);
  assert.equal((await view(f.id, {})).status, 403);
  assert.equal((await view(randomUUID())).status, 404);
  assert.equal((await fetch(origin + '/api/files/' + f.id + '/view-download', { headers: other })).status, 404);
  assert.equal(
    (await fetch(origin + '/api/files/' + f.id + '/view-download', { headers: { Cookie: auth.Cookie } })).status,
    403
  );
  s.db.exec('UPDATE sessions SET expires=0');
  assert.equal((await view(f.id)).status, 401);
});
test('invalid PDF and excessive size fail closed then permit a later valid preview', async t => {
  const { s, a, view } = await fixture(t);
  for (const bytes of [Buffer.from('%PDF-broken'), documentBytes('bigpage')]) {
    const f = s.saveFile(a, 'broken.pdf', bytes);
    assert.equal((await view(f.id)).status, 422);
  }
  const huge = s.saveFile(a, 'huge.pdf', documentBytes());
  s.db.prepare('UPDATE files SET size=? WHERE id=?').run(FILE_BYTES + 1, huge.id);
  assert.equal((await view(huge.id)).status, 422);
  const valid = s.saveFile(a, 'valid.pdf', documentBytes());
  assert.equal((await view(valid.id)).status, 200);
});
test('render in flight is bounded and logout or missing file prevents late private response', async t => {
  let release, started;
  const rendering = () =>
    new Promise(r => {
      release = r;
      started?.();
    });
  const { s, a, origin, auth, view } = await fixture(t, { preview: rendering }),
    f = s.saveFile(a, 'slow.pdf', documentBytes());
  let began = new Promise(r => (started = r)),
    pending = view(f.id);
  await began;
  assert.equal((await view(f.id)).status, 409);
  await fetch(origin + '/api/logout', {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: '{}'
  });
  release({ pages: 1, images: ['synthetic'] });
  assert.equal((await pending).status, 401);
  assert.equal(s.db.prepare('SELECT count(*) n FROM pdf_reviews').get().n, 0);
});
test('table summarizes both channels once without using import timestamps as application dates', () => {
  const row = {
    company: 'Synthetic',
    title: 'Intern',
    schoolContext: { schoolId: '42' },
    submissions: [
      { channel: 'school', date: '', firstObserved: 999999 },
      { channel: 'employer', date: '2026-10-12' }
    ],
    channelProgress: { missing: [], employer: '已提交' }
  };
  const before = JSON.stringify(row),
    c = applicationCells(row);
  assert.equal(c.source, '学校');
  assert.deepEqual(c.status, ['学校已提交', '官网已提交']);
  assert.deepEqual(
    c.dates.map(x => x.date),
    ['—', '2026-10-12']
  );
  assert.equal(JSON.stringify(row), before);
});
test('table preserves external and pending-channel distinctions with concise unknown dates', () => {
  const c = applicationCells({ company: 'X', title: 'Intern', submissions: [{ channel: 'employer', date: '' }] });
  assert.equal(c.source, '官网');
  assert.deepEqual(c.status, ['官网已提交']);
  assert.equal(c.dates[0].date, '—');
  const school = applicationCells({
    company: 'Y',
    title: 'Intern',
    submissions: [{ channel: 'school', date: '' }],
    channelProgress: { missing: ['employer'] }
  });
  assert.deepEqual(school.status, ['学校已提交', '官网待提交']);
});

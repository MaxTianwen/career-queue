import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { WorkspaceStore } from '../src/v2/store.mjs';
import { startWorkspace } from '../src/v2/server.mjs';
import {
  APPLICATION_SCHEMA,
  NotionApplications,
  applicationProperties,
  syncApplications
} from '../src/v2/notion-sync.mjs';

const DATABASE = '11111111111111111111111111111111',
  SOURCE = '22222222-2222-2222-2222-222222222222';

// In-memory stand-in for the Notion API: one database, one data source, pages by id.
function fakeNotion({ properties = { Name: { type: 'title' } } } = {}) {
  const pages = new Map(),
    calls = [];
  const reply = (status, body) => new Response(JSON.stringify(body), { status });
  const key = page => page.properties['Career Queue key'].rich_text[0]?.text.content;
  const fetchImpl = async (url, init) => {
    const path = new URL(url).pathname.replace('/v1', ''),
      body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method: init.method, path, body });
    assert.equal(init.headers.Authorization, 'Bearer secret_synthetic');
    if (init.method === 'GET' && path === `/databases/${DATABASE}`)
      return reply(200, { data_sources: [{ id: SOURCE }] });
    if (init.method === 'GET' && path === `/data_sources/${SOURCE}`) return reply(200, { properties });
    if (init.method === 'PATCH' && path === `/data_sources/${SOURCE}`) {
      for (const [name, value] of Object.entries(body.properties)) {
        if (value.name) {
          properties[value.name] = properties[name];
          delete properties[name];
        } else properties[name] = { type: Object.keys(value)[0] };
      }
      return reply(200, { properties });
    }
    if (init.method === 'POST' && path === `/data_sources/${SOURCE}/query`)
      return reply(200, {
        results: [...pages.entries()]
          .filter(([, page]) => key(page) === body.filter.rich_text.equals)
          .map(([id]) => ({ id }))
      });
    if (init.method === 'POST' && path === '/pages') {
      const id = randomUUID();
      pages.set(id, { properties: body.properties });
      return reply(200, { id });
    }
    const page = path.match(/^\/pages\/(.+)$/)?.[1];
    if (init.method === 'PATCH' && page) {
      if (!pages.has(page)) return reply(404, {});
      if (body.in_trash) pages.delete(page);
      else pages.set(page, { properties: body.properties });
      return reply(200, { id: page });
    }
    return reply(400, {});
  };
  return { fetchImpl, pages, calls, properties };
}
const client = fake =>
  new NotionApplications({ token: 'secret_synthetic', databaseId: DATABASE, fetchImpl: fake.fetchImpl });
const row = (jobId, extra = {}) => ({
  jobId,
  company: 'Synthetic Labs',
  title: 'Software Intern',
  resumes: ['resume_cs.pdf'],
  covers: ['cover_cs.pdf'],
  submissions: [
    { channel: 'employer', date: '2026-10-12' },
    { channel: 'linkedin', date: '2026-10-13' },
    { channel: 'school', date: '2026-10-14', withdrawn: true }
  ],
  tracking: {
    stageLabel: '面试',
    appliedDate: '2026-10-12',
    stageDate: '2026-10-18',
    nextStep: 'Prepare system design',
    due: '2026-10-25T10:00',
    notes: 'Synthetic note',
    facts: {
      company: 'Synthetic Labs',
      title: 'Software Intern',
      location: 'Toronto, Canada',
      term: 'Summer 2027',
      duration: '4 个月',
      salary: '$30/h',
      url: 'https://example.invalid/jobs/1'
    },
    ...extra
  }
});

test('application properties carry the record and skip withdrawn channels', () => {
  const p = applicationProperties(row('a'));
  assert.deepEqual(Object.keys(p).sort(), Object.keys(APPLICATION_SCHEMA).sort());
  assert.equal(p.Position.title[0].text.content, 'Software Intern');
  assert.equal(p.Stage.select.name, '面试');
  assert.deepEqual(p.Applied.date, { start: '2026-10-12' });
  assert.deepEqual(p.Due.date, { start: '2026-10-25' });
  assert.deepEqual(
    p.Channels.multi_select.map(x => x.name),
    ['官网', 'LinkedIn']
  );
  assert.equal(p['Career Queue key'].rich_text[0].text.content, 'cq:a');
  assert.equal(p.Resume.rich_text[0].text.content, 'resume_cs.pdf');
  assert.equal(p['Cover letter'].rich_text[0].text.content, 'cover_cs.pdf');
  const empty = applicationProperties(row('b', { appliedDate: '', due: '', notes: '' }));
  assert.equal(empty.Applied.date, null);
  assert.deepEqual(empty.Notes.rich_text, []);
});

test('a record without a submission date uses the first-seen date and says so in Notes', () => {
  const p = applicationProperties(row('c', { appliedDate: '', appliedSeen: '2026-11-03', notes: 'Own note' }));
  assert.deepEqual(p.Applied.date, { start: '2026-11-03' });
  assert.equal(
    p.Notes.rich_text[0].text.content,
    '申请日期为首次发现已提交的日期（2026-11-03），非实际提交日\nOwn note'
  );
});

test('sync sets up columns, creates, skips unchanged, updates and recreates deleted pages', async () => {
  const fake = fakeNotion(),
    state = new Map();
  const save = result => result.saved.forEach(entry => state.set(entry.jobId, entry));
  let result = await syncApplications([row('a'), row('b')], state, client(fake));
  assert.deepEqual([result.created, result.updated, result.unchanged, result.failed.length], [2, 0, 0, 0]);
  assert.equal(fake.properties.Position.type, 'title', 'existing title column is renamed');
  assert.equal(fake.properties.Name, undefined);
  for (const name of Object.keys(APPLICATION_SCHEMA)) assert.ok(fake.properties[name], name);
  save(result);
  result = await syncApplications([row('a'), row('b')], state, client(fake));
  assert.deepEqual([result.created, result.updated, result.unchanged], [0, 0, 2]);
  const changed = row('a', { stageLabel: 'Offer' });
  result = await syncApplications([changed, row('b')], state, client(fake));
  assert.deepEqual([result.created, result.updated, result.unchanged], [0, 1, 1]);
  save(result);
  assert.equal(fake.pages.get(state.get('a').pageId).properties.Stage.select.name, 'Offer');
  // Deleted in Notion: recreated instead of failing on every run.
  fake.pages.delete(state.get('b').pageId);
  result = await syncApplications([changed, row('b', { notes: 'changed' })], state, client(fake));
  assert.deepEqual([result.created, result.updated, result.failed.length], [1, 0, 0]);
  // Nothing is ever deleted or read back from page content.
  assert.equal(
    fake.calls.some(call => call.method === 'DELETE' || (/^\/pages\/[^/]+$/.test(call.path) && call.method === 'GET')),
    false
  );
});

test('records deleted locally are moved to the Notion trash once', async () => {
  const fake = fakeNotion(),
    state = new Map();
  let result = await syncApplications([row('a'), row('b')], state, client(fake));
  result.saved.forEach(entry => state.set(entry.jobId, entry));
  const gone = state.get('b').pageId;
  result = await syncApplications([row('a')], state, client(fake));
  assert.deepEqual([result.archived, result.removed, result.failed.length], [1, ['b'], 0]);
  assert.equal(fake.pages.has(gone), false);
  assert.ok(fake.calls.some(call => call.path === `/pages/${gone}` && call.body?.in_trash === true));
  // Already removed in Notion: still cleared locally, not reported as a failure.
  state.set('c', { pageId: 'missing-page', hash: 'x' });
  result = await syncApplications([row('a')], state, client(fake));
  assert.deepEqual([result.removed.includes('c'), result.failed.length], [true, 0]);
});

test('a page found by key is updated, duplicates fail that row only, bad columns stop the sync', async () => {
  const fake = fakeNotion();
  await syncApplications([row('a')], new Map(), client(fake));
  // Local state lost: the existing page is found by its key, not duplicated.
  let result = await syncApplications([row('a', { notes: 'x' })], new Map(), client(fake));
  assert.deepEqual([result.created, result.updated], [0, 1]);
  assert.equal(fake.pages.size, 1);
  const [only] = fake.pages.values();
  fake.pages.set(randomUUID(), structuredClone(only));
  result = await syncApplications([row('a', { notes: 'y' }), row('c')], new Map(), client(fake));
  assert.equal(result.failed.length, 1);
  assert.match(result.failed[0].message, /两条相同记录/);
  assert.equal(result.created, 1);
  const wrong = fakeNotion({ properties: { Position: { type: 'title' }, Stage: { type: 'rich_text' } } });
  await assert.rejects(syncApplications([row('a')], new Map(), client(wrong)), /字段「Stage」类型应为 select/);
  assert.throws(() => new NotionApplications({ token: 't', databaseId: 'not-an-id' }), /ID 格式无效/);
});

test('the sync route is admin-only, explains missing settings and saves sync state', async t => {
  const database = join(mkdtempSync(join(tmpdir(), 'cq-notion-')), 'db.sqlite'),
    s = new WorkspaceStore(database),
    password = 'Synthetic notion password!';
  const owner = (await s.createAdmin({ username: 'notionqa', password })).id;
  await s.createAdmin({ username: 'memberqa', password });
  s.db.prepare("UPDATE users SET role='member' WHERE username='memberqa'").run();
  const job = s.saveJob(owner, {
    company: 'Synthetic Labs',
    title: 'Software Intern',
    location: 'Toronto, Canada',
    url: 'https://www.linkedin.com/jobs/view/7/',
    notes: '',
    jd: 'Build services.'
  });
  s.confirmSubmission(owner, job.id, {
    source: 'manual-confirmation',
    confirmed: true,
    channel: 'linkedin',
    date: '2026-10-18',
    receipt: '',
    requestId: randomUUID()
  });
  const fake = fakeNotion();
  let config = { token: '', databaseId: '' };
  const server = await startWorkspace({
    port: 0,
    database,
    notionConfig: async () => config,
    notionFetch: fake.fetchImpl
  });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(r => server.close(r));
    s.close();
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const session = async username => {
    const login = await fetch(origin + '/api/login', {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password })
    });
    assert.equal(login.status, 200);
    const auth = await login.json(),
      headers = { Origin: origin, 'X-CQ-CSRF': auth.csrf, Cookie: login.headers.get('set-cookie').split(';')[0] };
    return (path, method = 'GET') =>
      fetch(origin + path, {
        method,
        headers: { ...headers, 'Content-Type': 'application/json' },
        ...(method === 'GET' ? {} : { body: '{}' })
      });
  };
  const admin = await session('notionqa'),
    member = await session('memberqa');
  let status = await (await admin('/api/applications/notion')).json();
  assert.deepEqual([status.configured, status.canSync, status.count], [false, true, 0]);
  let sync = await admin('/api/applications/notion', 'POST');
  assert.equal(sync.status, 409);
  assert.match((await sync.json()).error, /NOTION_APPLICATIONS_DATABASE_ID/);
  config = { token: 'secret_synthetic', databaseId: DATABASE };
  assert.equal((await member('/api/applications/notion', 'POST')).status, 403);
  assert.equal((await (await member('/api/applications/notion')).json()).canSync, false);
  sync = await admin('/api/applications/notion', 'POST');
  assert.equal(sync.status, 200);
  const body = await sync.json();
  assert.deepEqual([body.created, body.updated, body.unchanged, body.count], [1, 0, 0, 1]);
  assert.equal(body.saved, undefined);
  const [page] = fake.pages.values();
  assert.deepEqual(
    page.properties.Channels.multi_select.map(x => x.name),
    ['LinkedIn']
  );
  sync = await (await admin('/api/applications/notion', 'POST')).json();
  assert.deepEqual([sync.created, sync.unchanged], [0, 1]);
  status = await (await admin('/api/applications/notion')).json();
  assert.deepEqual([status.configured, status.count], [true, 1]);
  assert.ok(status.lastSynced);
});

test("auto sync pushes administrators' records on a timer only when NOTION_AUTO_SYNC is on", async t => {
  const database = join(mkdtempSync(join(tmpdir(), 'cq-notion-auto-')), 'db.sqlite'),
    s = new WorkspaceStore(database);
  const owner = (await s.createAdmin({ username: 'autoqa', password: 'Synthetic auto password!' })).id;
  const job = s.saveJob(owner, { company: 'Synthetic Labs', title: 'Data Intern', notes: '', jd: 'Analyse data.' });
  s.confirmSubmission(owner, job.id, {
    source: 'manual-confirmation',
    confirmed: true,
    channel: 'employer',
    date: '2026-10-18',
    receipt: '',
    requestId: randomUUID()
  });
  s.close();
  const fake = fakeNotion();
  let config = { token: 'secret_synthetic', databaseId: DATABASE, autoSync: false };
  const server = await startWorkspace({
    port: 0,
    database,
    notionConfig: async () => config,
    notionFetch: fake.fetchImpl,
    notionInterval: 20
  });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(r => server.close(r));
  });
  await new Promise(r => setTimeout(r, 120));
  assert.equal(fake.pages.size, 0, 'off by default');
  config = { ...config, autoSync: true };
  for (let i = 0; i < 50 && !fake.pages.size; i++) await new Promise(r => setTimeout(r, 20));
  assert.equal(fake.pages.size, 1);
  const [page] = fake.pages.values();
  assert.equal(page.properties.Position.title[0].text.content, 'Data Intern');
});

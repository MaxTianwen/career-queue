import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { workspaceServer } from '../../src/v2/server.mjs';
import { WorkspaceStore } from '../../src/v2/store.mjs';
import { catalogueJob } from '../../src/v2/catalogue.mjs';
import { addMemberTo } from './accounts.mjs';

export const password = 'Synthetic test password 2026!';

export const changedPassword = 'Another synthetic password 2026!';

export const job = {
  company: 'Synthetic Company',
  title: 'Developer',
  location: 'Test City',
  url: 'https://example.com/job/1',
  notes: 'Private note'
};

export const source = { id: 'synthetic', name: 'Synthetic', url: 'https://example.com/careers' };

export const publicJob = catalogueJob(
  {
    ...job,
    title: 'Software Developer Intern',
    location: 'Vancouver, Canada',
    jd: 'Requirements\nPython and SQL required.\nFour months, Summer 2028.',
    deadline: '2028-12-01'
  },
  source
);

export const resumeText =
  'Synthetic graduate. Built data analysis projects using Python and SQL. Designed reports for stakeholders.';

export async function upload(f, auth, name = 'resume.pdf') {
  return (
    await f.call('/api/files', {
      method: 'POST',
      auth,
      bytes: Buffer.from('%PDF-1.7 synthetic file'),
      headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': name }
    })
  ).data;
}

export async function fixture(t, options = {}) {
  const database = resolve('output/test-runs', `v2-${randomUUID()}`, 'workspace.sqlite');
  const setup = new WorkspaceStore(database);
  setup.close();
  let server;
  async function start() {
    server = workspaceServer({
      database,
      ...options
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
  }
  async function stop() {
    await new Promise((done, reject) => server.close(error => (error ? reject(error) : done())));
  }
  await start();
  t.after(stop);
  function call(path, { method = 'GET', auth, value, bytes, headers = {} } = {}) {
    const origin = `http://127.0.0.1:${server.address().port}`;
    const payload = bytes ?? (value === undefined ? null : Buffer.from(JSON.stringify(value)));
    return new Promise((done, reject) => {
      const req = request(
        origin + path,
        {
          method,
          headers: {
            Origin: origin,
            ...(auth ? { Cookie: auth.cookie, 'X-CQ-CSRF': auth.csrf } : {}),
            ...(value === undefined ? {} : { 'Content-Type': 'application/json' }),
            ...(payload ? { 'Content-Length': payload.length } : {}),
            ...headers
          }
        },
        res => {
          const chunks = [];
          res.on('data', c => chunks.push(c));
          res.on('end', () => {
            const bytes = Buffer.concat(chunks),
              text = bytes.toString();
            done({
              status: res.statusCode,
              headers: res.headers,
              bytes,
              text,
              data: res.headers['content-type']?.includes('json') ? JSON.parse(text) : null
            });
          });
        }
      );
      req.on('error', reject);
      req.end(payload);
    });
  }
  async function account(username) {
    const { token, csrf, user } = await addMemberTo(database, username, password);
    return { cookie: 'cq_v2_session=' + token, csrf, id: user.id };
  }
  async function syncSchool(auth, text) {
    const result = await call('/api/school/preview', { auth, method: 'POST', value: { text } });
    if (result.status !== 200) return result;
    const p = result.data;
    return call('/api/school/opportunities', {
      auth,
      method: 'POST',
      value: { text, fingerprint: p.listImport.fingerprint, requestId: randomUUID() }
    });
  }
  return {
    call,
    syncSchool,
    account,
    database,
    restart: async () => {
      await stop();
      await start();
    },
    port: () => server.address().port
  };
}

export async function prepareApplication(f, auth, name = 'application.pdf') {
  const file = await upload(f, auth, name);
  const parsed = (await f.call(`/api/files/${file.id}/parse`, { method: 'POST', auth, value: {} })).data;
  await f.call('/api/resume/activate', { method: 'POST', auth, value: { ...parsed, confirmed: true } });
  const saved = (await f.call('/api/jobs', { method: 'POST', auth, value: publicJob })).data;
  const application = (await f.call(`/api/jobs/${saved.id}/application`, { auth })).data;
  return { file, saved, application };
}

export const materialOptions = {
  extract: async () => ({ text: resumeText, parser: 'fixture', pages: 1 }),
  preview: async file => ({
    pages: file.name === 'two.pdf' ? 2 : 1,
    images: file.name === 'two.pdf' ? ['fixture', 'fixture'] : ['fixture']
  })
};

export async function correctionApplication(f, auth) {
  const p = await prepareApplication(f, auth);
  const prefix = `/api/jobs/${p.saved.id}`;
  await f.call(`${prefix}/channel`, { method: 'PUT', auth, value: { channel: 'both' } });
  const input = {
    channel: 'employer',
    date: '2026-01-01',
    receipt: 'original receipt',
    resumeName: 'tailored.pdf',
    requestId: randomUUID()
  };
  const submitted = await f.call(`${prefix}/submission-confirmation`, { method: 'POST', auth, value: input });
  assert.equal(submitted.status, 200, submitted.text);
  const record = submitted.data.submissions[0];
  return { ...p, prefix, input, record, app: submitted.data };
}

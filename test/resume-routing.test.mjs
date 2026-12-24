import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { WorkspaceStore } from '../src/v2/store.mjs';
import { classifyResumeDuties } from '../src/v2/resume-routing.mjs';
import { scoreFor } from '../src/v2/resume.mjs';
import { workspaceServer } from '../src/v2/server.mjs';
import { documentBytes } from './helpers/file-view-fixture.mjs';
const csJD = 'Develop software applications and REST APIs. Implement backend services using JavaScript.',
  dataJD = 'Analyze datasets using SQL. Build analytical reports and dashboards.',
  embeddedJD = 'Develop firmware and debug embedded systems. Implement device drivers using C++.';
const docx = documentBytes('docx').toString('base64'),
  bytes = { cs: docx, data: docx, cover: docx };
function fixture(t) {
  const store = new WorkspaceStore(resolve('output/test-runs', randomUUID(), 'db.sqlite'));
  t.after(() => store.close());
  const owner = randomUUID(),
    other = randomUUID();
  for (const id of [owner, other])
    store.db
      .prepare('INSERT INTO users(id,username,salt,password_hash) VALUES(?,?,?,?)')
      .run(id, id, 'synthetic', 'synthetic');
  const files = {};
  for (const kind of ['cs', 'data', 'cover']) {
    const file = store.saveFile(
      owner,
      kind + '.docx',
      Buffer.from(bytes[kind], 'base64'),
      kind === 'cover' ? 'cover' : 'resume'
    );
    files[kind] = file;
    if (kind !== 'cover')
      store.saveParsed(owner, file.id, {
        text:
          kind === 'cs'
            ? 'Synthetic developer. Built JavaScript software applications and REST APIs. Implemented C++ firmware and backend services.'
            : 'Synthetic analyst. Analyzed datasets using SQL and built dashboards and analytical reports.',
        parser: 'synthetic'
      });
  }
  const input = id => ({
    ...store.parsedResume(owner, id),
    fileId: id,
    fileSha: store.file(owner, id).sha256,
    confirmed: true
  });
  const bind = (track, id = files[track].id) => store.setResumeBaseline(owner, track, input(id));
  const job = jd =>
    store.saveJob(owner, {
      company: 'Synthetic',
      title: 'Intern 2027',
      location: 'Toronto, Canada',
      url: 'https://example.test/' + randomUUID(),
      jd
    });
  return { store, owner, other, files, input, bind, job };
}
test('routing classifies JD duties, not conflicting titles, degree or generic Python/SQL', () => {
  for (const [jd, track, category] of [
    [csJD, 'cs', 'cs'],
    [dataJD, 'data', 'data'],
    [embeddedJD, 'cs', 'embedded'],
    [csJD + ' ' + dataJD, 'mixed', 'mixed'],
    ['Python SQL. Computer Science degree.', 'unknown', 'unknown']
  ]) {
    const c = classifyResumeDuties({ title: 'Data scientist software firmware', jd });
    assert.equal(c.track, track);
    assert.equal(c.category, category);
  }
  assert.equal(classifyResumeDuties({ title: 'Software Engineer', jd: dataJD }).track, 'data');
  assert.equal(classifyResumeDuties({ jd: csJD, fullJd: false }).track, 'unknown');
});
test('per-job score/context, missing templates, explicit override and unbinding share one selection', t => {
  const f = fixture(t);
  f.bind('cs');
  const c = f.job(csJD),
    d = f.job(dataJD),
    m = f.job(csJD + ' ' + dataJD),
    u = f.job('Python SQL, internship.');
  assert.equal(f.store.resolveResume(f.owner, c).resume.fileId, f.files.cs.id);
  assert.equal(f.store.resolveResume(f.owner, d).resume, null);
  // Mixed or unclear duties use whichever baseline exists, then the better of the two.
  for (const j of [m, u]) assert.equal(f.store.resolveResume(f.owner, j).resume.fileId, f.files.cs.id);
  f.bind('data');
  const unclear = f.store.resolveResume(f.owner, u);
  assert.equal(unclear.resume.fileId, f.files.data.id);
  assert.equal(unclear.selection.mode, 'best');
  assert.equal(unclear.selection.track, 'data');
  assert.match(unclear.selection.reason, /取较高分（data\.docx）/);
  const noJd = f.store.resolveResume(f.owner, f.job(''));
  assert.equal(noJd.resume, null);
  assert.match(noJd.selection.reason, /缺 JD/);
  assert.equal(f.store.resolveResume(f.owner, d).resume.fileId, f.files.data.id);
  f.store.setResumeOverride(f.owner, c.id, f.input(f.files.data.id));
  const chosen = f.store.resolveResume(f.owner, c);
  assert.equal(chosen.resume.fileId, f.files.data.id);
  assert.equal(scoreFor(c, chosen.resume).source.fileId, f.files.data.id);
  f.store.setResumeOverride(f.owner, c.id, { fileId: null });
  assert.equal(f.store.resolveResume(f.owner, c).resume.fileId, f.files.cs.id);
  f.store.setResumeBaseline(f.owner, 'cs', { fileId: null });
  f.store.setResumeBaseline(f.owner, 'data', { fileId: null });
  assert.equal(f.store.resolveResume(f.owner, c).resume, null);
  assert.equal(f.store.resolveResume(f.owner, c).selection.mode, 'automatic');
});
test('bindings preserve original bytes, protect deletion, reject cross-account and stale confirmations', t => {
  const f = fixture(t),
    before = f.store.file(f.owner, f.files.cs.id).sha256;
  assert.throws(() => f.store.setResumeBaseline(f.other, 'cs', f.input(f.files.cs.id)), { status: 404 });
  assert.throws(() => f.store.setResumeBaseline(f.owner, 'cs', { ...f.input(f.files.cs.id), fileSha: 'stale' }), {
    status: 409
  });
  f.bind('cs');
  assert.match(f.store.fileUseReason(f.owner, f.files.cs.id), /基准/);
  const job = f.job(csJD);
  assert.throws(() => f.store.setResumeOverride(f.other, job.id, f.input(f.files.cs.id)), { status: 404 });
  assert.equal(f.store.file(f.owner, f.files.cs.id).sha256, before);
  assert.deepEqual(f.store.resumeBindings(f.other), {});
  const reopened = new WorkspaceStore(f.store.db.location());
  try {
    assert.equal(reopened.resumeBindings(f.owner).cs.fileId, f.files.cs.id);
  } finally {
    reopened.close();
  }
});
test('new baseline version changes the scoring source; public projection uses saved override', t => {
  const f = fixture(t);
  f.bind('cs');
  const job = f.job(csJD);
  const updated = f.store.saveFile(f.owner, 'CS-v2.docx', Buffer.from(bytes.cs, 'base64'), 'resume');
  f.store.saveParsed(f.owner, updated.id, {
    text: 'Synthetic version two. Built JavaScript and Python software applications with REST APIs and tests.',
    parser: 'synthetic'
  });
  f.bind('cs', updated.id);
  assert.equal(f.store.resolveResume(f.owner, job).resume.fileId, updated.id);
  f.store.setResumeOverride(f.owner, job.id, f.input(f.files.data.id));
  assert.equal(
    f.store.resolveResume(f.owner, { ...job, id: 'a'.repeat(64), draftIds: [job.id] }).resume.fileId,
    f.files.data.id
  );
});
test('HTTP routing endpoints enforce account, CSRF and shared score selection', async t => {
  const f = fixture(t);
  const admin = await f.store.createAdmin({ username: 'routing-http', password: 'Synthetic routing passphrase!' }),
    job = f.store.saveJob(admin.id, { company: 'Synthetic', title: 'Data Intern', jd: csJD });
  const file = f.store.saveFile(admin.id, 'CS.docx', Buffer.from(bytes.cs, 'base64'), 'resume');
  const parsed = f.store.saveParsed(admin.id, file.id, {
    text: 'Synthetic developer built JavaScript software applications and REST APIs with tests.',
    parser: 'synthetic'
  });
  const server = workspaceServer({ database: f.store.db.location() });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(r => server.close(r));
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const login = await fetch(origin + '/api/login', {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'routing-http', password: 'Synthetic routing passphrase!' })
    }),
    session = await login.json(),
    headers = {
      Origin: origin,
      Cookie: login.headers.get('set-cookie').split(';')[0],
      'X-CQ-CSRF': session.csrf,
      'Content-Type': 'application/json'
    };
  const put = (path, value, h = headers) =>
    fetch(origin + path, { method: 'PUT', headers: h, body: JSON.stringify(value) });
  assert.equal(
    (await put('/api/resume-routing/cs', { ...parsed, confirmed: true }, { ...headers, 'X-CQ-CSRF': 'bad' })).status,
    403
  );
  assert.equal((await put('/api/resume-routing/cs', f.input(f.files.cs.id))).status, 404);
  assert.equal((await put('/api/resume-routing/cs', { ...parsed, confirmed: true })).status, 200);
  const result = await (await fetch(origin + '/api/jobs/' + job.id, { headers })).json();
  assert.equal(result.match.source.fileId, file.id);
  assert.equal(result.resumeSelection.classification.track, 'cs');
  assert.equal((await put('/api/jobs/' + f.job(dataJD).id + '/resume-selection', { fileId: null })).status, 404);
});

test('single-line JD education/collaboration text cannot erase explicit own responsibilities; domain requirements need pairs', () => {
  assert.equal(
    classifyResumeDuties({
      jd: 'Responsibilities: Work closely with software engineers to build and maintain our software applications Minimum qualifications: degree in Computer Science.'
    }).track,
    'cs'
  );
  assert.equal(
    classifyResumeDuties({
      jd: 'Participate in code and design reviews. C/C++ programming and Object-Oriented Design.'
    }).track,
    'cs'
  );
  assert.equal(
    classifyResumeDuties({ jd: 'Code reviews and codebase contributions. Java programming required.' }).track,
    'cs'
  );
  assert.equal(classifyResumeDuties({ jd: 'SQL, Tableau and data visualization required.' }).track, 'data');
  assert.equal(classifyResumeDuties({ jd: 'Python SQL required. Computer Science degree.' }).track, 'unknown');
  assert.equal(
    classifyResumeDuties({ jd: 'Collaborate with professionals who develop software applications.' }).track,
    'unknown'
  );
});

test('routing excludes negative, optional and third-person requirements without dropping own duties', () => {
  for (const [jd, track] of [
    ['Develop software applications. SQL and data visualization are not required.', 'cs'],
    ['Analyze datasets. Collaborate with professionals who perform code reviews and Java programming.', 'data'],
    ['SQL and data visualization are not required. Develop software applications.', 'cs'],
    ['SQL and data visualization are not required; develop software applications.', 'cs'],
    ['SQL and data visualization are preferred. Develop software applications.', 'cs'],
    ['SQL and data visualization are not required but preferred. Develop software applications.', 'cs'],
    ['Collaborate with engineers with code reviews and Java programming experience. Analyze datasets.', 'data'],
    ['Collaborate with engineers who develop software applications and you will analyze datasets.', 'data'],
    ['Not responsible for developing software applications. Analyze datasets.', 'data'],
    ['Develop software applications. Analyze datasets.', 'mixed'],
    ['Develop firmware. SQL and data visualization are not required.', 'cs'],
    ['Work closely with software engineers to build and maintain software applications.', 'cs'],
    ['Code reviews required. Java programming required.', 'cs'],
    ['Data visualization required. SQL required.', 'data'],
    ['Python SQL. Computer Science degree.', 'unknown']
  ])
    assert.equal(classifyResumeDuties({ jd }).track, track, jd);
});

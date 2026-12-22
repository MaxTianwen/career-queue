import { testBrowser } from './helpers/test-browser.mjs';
import { removeRunFolder } from './helpers/run-folder.mjs';
import { waitForDevToolsPort } from './helpers/browser-devtools.mjs';
import { extractDocumentText } from '../src/v2/resume.mjs';
import { documentBytes, python } from '../test/helpers/file-view-fixture.mjs';
import { renderPdf } from '../src/v2/pdf-preview.mjs';
import { startWorkspace } from '../src/v2/server.mjs';
import { WorkspaceStore } from '../src/v2/store.mjs';
import { readFile, writeFile, mkdir, mkdtemp } from 'node:fs/promises';
import { resolve } from 'node:path';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
const outputRoot = resolve('output/refresh-priority-ui');
await mkdir(outputRoot, { recursive: true });
const out = await mkdtemp(resolve(outputRoot, 'run-'));
console.log('UI evidence: ' + out);
const password = 'Synthetic local polish password!',
  wait = ms => new Promise(r => setTimeout(r, ms)),
  phase = process.argv[2] || 'after';
const harness = String.raw`const $=s=>document.querySelector(s),checks=[],wait=ms=>new Promise(r=>setTimeout(r,ms)),check=(name,ok)=>{checks.push({name,ok:!!ok});if(!ok)throw Error(name);};async function until(fn){for(let i=0;i<600;i++){if(fn())return;await wait(50);}throw Error('UI wait timeout');}const rows=()=>[...document.querySelectorAll('#recommendations-list [data-job-id]')],labels=()=>[...document.querySelectorAll('#recommendations-list .discovery-priority')].map(x=>x.textContent),mode=async value=>{const state=await(await fetch('/qa/scenario?value='+value)).json();Date.now=()=>state.now;},refresh=async()=>{$('#refresh-sources').click();await until(()=>$('#refresh-status').dataset.state!=='loading');await wait(400);};
try{await until(()=>!$('#auth-submit').disabled);$('#auth-form').elements.username.value='operator';$('#auth-form').elements.password.value='Synthetic local polish password!';$('#auth-form').requestSubmit();await until(()=>rows().length===3&&labels().some(x=>x.includes('新发现')));check('new first',rows()[0].textContent.includes('New role'));check('recent second',rows()[1].textContent.includes('Recent role'));check('overlap has only new badge',rows()[0].querySelectorAll('.discovery-priority').length===1&&rows()[0].textContent.includes('近24小时发布'));check('recent distinct text',labels().some(x=>x.includes('近24小时发布')));check('visible lifecycle explanation',$('.discovery-batch-note').textContent.includes('重复刷新不重置'));
const data=await(await fetch('/api/recommendations')).json();check('history identities not exposed',!('discoveryHistory' in data));const location=$('#discovery-filters [name=location]');location.value='toronto';location.dispatchEvent(new Event('input',{bubbles:true}));check('new does not bypass city filter',rows().length===2&&!rows().some(x=>x.textContent.includes('New role')));location.value='';location.dispatchEvent(new Event('input',{bubbles:true}));const country=$('#discovery-filters [name=country]');country.value='US';country.dispatchEvent(new Event('change',{bubbles:true}));check('new does not bypass country filter',rows().length===0);country.value='CA';country.dispatchEvent(new Event('change',{bubbles:true}));
const section=$('#recommendations-list').parentElement;[...section.querySelectorAll('.view-switch button')].find(b=>b.textContent==='表格').click();check('table preserves order',rows()[0].textContent.includes('New role')&&rows()[1].textContent.includes('Recent role'));check('table preserves text badges',labels().filter(x=>x.includes('近24小时发布')).length===2);await fetch('/qa/capture');
await mode('failed');await refresh();check('failed refresh visible',$('#refresh-status').dataset.state==='error');check('failed refresh retains prior new marker',labels().some(x=>x.includes('新发现')));await mode('same');await refresh();check('successful zero-new retains badge',labels().some(x=>x.includes('新发现')));check('zero-new lifecycle note',$('.discovery-batch-note').textContent.includes('本次新增 0 条'));await mode('partial');await refresh();check('unknown publication last despite new discovery',rows().at(-1).textContent.includes('Partial role')&&rows().at(-1).textContent.includes('新发现'));check('partial explicitly labelled',$('.discovery-batch-note').textContent.includes('部分成功'));check('table viewport fits',document.documentElement.scrollWidth<=innerWidth+2);await fetch('/qa/capture');[...section.querySelectorAll('.view-switch button')].find(b=>b.textContent==='卡片').click();$('#logout').click();await until(()=>$('#workspace').hidden);check('logout clears markers',!$('#recommendations-list').textContent.trim());await fetch('/qa/report',{method:'POST',body:JSON.stringify({width:innerWidth,checks})});}catch(e){await fetch('/qa/report',{method:'POST',body:JSON.stringify({width:innerWidth,checks,error:e.message})});}`;

for (const width of [1280, 390]) {
  let clock = Date.now(),
    scenario = 'initial';
  const now = () => clock;
  const database = resolve(out, 'ui-' + phase + '-' + width + '-' + Date.now() + '.sqlite'),
    s = new WorkspaceStore(database, { now });
  const admin = await s.createAdmin({ username: 'operator', password });
  const pdfBytes = documentBytes();
  s.saveFile(admin.id, "中文 <img onerror=1> O'Brien.pdf", pdfBytes, 'resume');
  s.saveFile(admin.id, 'cover.docx', documentBytes('docx'), 'cover');
  s.saveFile(admin.id, 'retry.pdf', pdfBytes);
  s.saveFile(admin.id, 'slow.pdf', pdfBytes);
  s.saveFile(admin.id, 'broken.pdf', Buffer.from('%PDF-broken'));
  const archived = s.saveFile(admin.id, 'archived.pdf', pdfBytes, 'cover');
  s.db.prepare('INSERT INTO file_trash VALUES(?,?,?)').run(archived.id, admin.id, Date.now());
  const paste =
    '|Term|ID|Job Title|Organization|Location|App Status|\n|---|---|---|---|---|---|\n|Summer 2027|900001|Software Intern|Synthetic School|Toronto|Application Submitted|'.replaceAll(
      '\\n',
      '\n'
    );
  s.syncSchoolOpportunities(admin.id, paste);
  const app = s.applications(admin.id)[0];
  s.setApplicationChannel(admin.id, app.jobId, { channel: 'both' });
  s.confirmSubmission(admin.id, app.jobId, {
    source: 'manual-confirmation',
    confirmed: true,
    channel: 'employer',
    date: '2026-10-12',
    receipt: 'Synthetic receipt',
    requestId: crypto.randomUUID()
  });
  const external = s.saveJob(admin.id, {
    company: 'Synthetic External',
    title: 'A longer intern title to verify compact readable two-line truncation without losing the complete title',
    url: 'https://example.invalid/job'
  });
  s.confirmSubmission(admin.id, external.id, {
    source: 'manual-confirmation',
    confirmed: true,
    channel: 'employer',
    date: '2026-10-13',
    receipt: 'Synthetic',
    requestId: crypto.randomUUID()
  });
  let keyRequest,
    releaseSlow,
    failPreview = true,
    captureIndex = 0;
  const pubSource = { id: 'fixture', name: 'Synthetic public' },
    pub = (n, title, location, postedAt) => ({
      id: String(n).padStart(64, '0'),
      company: 'Synthetic',
      title: title + ' Software Intern 2027',
      location,
      url: 'https://example.test/jobs/' + n,
      jd: 'Start Date: May 2027. Duration: 4 months. Develop software applications.',
      classification: { track: 'cs' },
      source: pubSource,
      sources: [pubSource],
      postedAt
    });
  const old = pub(1, 'Old role', 'Toronto, Canada', '2026-01-01T00:00:00Z'),
    recent = pub(2, 'Recent role', 'Toronto, Canada', new Date(clock - 7200000).toISOString()),
    fresh = pub(3, 'New role', 'Montreal, Canada', new Date(clock - 3600000).toISOString()),
    partial = pub(4, 'Partial role', 'Toronto, Canada', null);
  s.saveCatalogue({ jobs: [old, recent], sources: [{ ...pubSource, status: 'complete' }] });
  const server = await startWorkspace({
      port: 0,
      database,
      now,
      documentText: file => extractDocumentText(file, python),
      discover: async () => {
        await wait(300);
        if (scenario === 'failed') throw Error('Synthetic source failure');
        return {
          jobs: scenario === 'partial' ? [old, recent, fresh, partial] : [old, recent, fresh],
          sources: [{ ...pubSource, status: scenario === 'partial' ? 'partial' : 'complete' }],
          finishedAt: new Date(clock).toISOString()
        };
      },
      preview: async file => {
        if (file.name === 'retry.pdf' && failPreview) {
          failPreview = false;
          throw Object.assign(Error('模拟预览失败，请重试'), { status: 422 });
        }
        if (file.name === 'slow.pdf') await new Promise(r => (releaseSlow = r));
        return renderPdf(file, python);
      }
    }),
    original = server.listeners('request')[0];
  let report,
    captureResponse,
    failRead = false,
    failRestore = false;
  server.removeAllListeners('request');
  server.on('request', async (req, res) => {
    if (req.url.startsWith('/qa/scenario?')) {
      scenario = new URL(req.url, 'http://localhost').searchParams.get('value');
      clock += 60001;
      return res.end(JSON.stringify({ now: clock }));
    }
    if (req.url === '/qa/key') {
      keyRequest = res;
      return;
    }
    if (req.url === '/qa/release') {
      releaseSlow?.();
      return res.end('ok');
    }
    if (req.url === '/qa/expire') {
      s.db.exec('UPDATE sessions SET expires=0');
      return res.end('ok');
    }
    if (req.url === '/qa.js') {
      res.setHeader('Content-Type', 'text/javascript');
      return res.end(harness);
    }
    if (req.url === '/qa/capture') {
      captureResponse = res;
      return;
    }
    if (req.url === '/qa/report') {
      let body = '';
      for await (const c of req) body += c;
      report = JSON.parse(body);
      return res.end('ok');
    }
    if (req.url === '/api/files/trash' && failRead) {
      failRead = false;
      res.writeHead(503, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: '模拟读取失败，请重试' }));
    }
    if (req.url.endsWith('/restore') && failRestore) {
      failRestore = false;
      res.writeHead(503, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: '模拟还原失败，请重试' }));
    }
    if (req.url.split('?')[0] === '/') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.end(
        (await readFile('web/v2/index.html', 'utf8')).replace(
          '</body>',
          '<script type="module" src="/qa.js"></script></body>'
        )
      );
    }
    return original(req, res);
  });
  const profile = await mkdtemp(resolve(out, 'edge-' + width + '-'));
  const origin = 'http://127.0.0.1:' + server.address().port,
    child = spawn(
      testBrowser,
      [
        '--headless=new',
        '--disable-gpu',
        '--no-first-run',
        '--remote-debugging-port=0',
        '--user-data-dir=' + profile,
        'about:blank'
      ],
      { windowsHide: true }
    );
  let ws;
  child.stderr.resume();
  try {
    const port = await waitForDevToolsPort(profile, child);
    const pages = await (
      await fetch('http://127.0.0.1:' + port + '/json/list', { signal: AbortSignal.timeout(5000) })
    ).json();
    ws = new WebSocket(pages.find(x => x.type === 'page').webSocketDebuggerUrl);
    await new Promise(r => ws.addEventListener('open', r, { once: true }));
    let seq = 0;
    const pending = new Map();
    ws.addEventListener('message', e => {
      const m = JSON.parse(e.data);
      if (pending.has(m.id)) {
        pending.get(m.id)(m);
        pending.delete(m.id);
      }
    });
    const send = (method, params = {}) =>
      new Promise((r, reject) => {
        const id = ++seq;
        pending.set(id, m => (m.error ? reject(Error(JSON.stringify(m.error))) : r(m.result)));
        ws.send(JSON.stringify({ id, method, params }));
      });
    await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: resolve(out, 'downloads-' + width) });
    await send('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 1, mobile: false });
    if (process.env.CQ_UI_DARK)
      await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
    await send('Page.navigate', { url: origin + '/?year=2028' });
    for (let i = 0; i < 600 && !report; i++) {
      if (keyRequest) {
        await send('Input.dispatchKeyEvent', {
          type: 'keyDown',
          key: 'Escape',
          code: 'Escape',
          windowsVirtualKeyCode: 27
        });
        await send('Input.dispatchKeyEvent', {
          type: 'keyUp',
          key: 'Escape',
          code: 'Escape',
          windowsVirtualKeyCode: 27
        });
        keyRequest.end('ok');
        keyRequest = null;
      }
      if (captureResponse) {
        const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
        await writeFile(
          resolve(out, 'capture-' + ++captureIndex + '-' + width + '.png'),
          Buffer.from(shot.data, 'base64')
        );
        captureResponse.end('ok');
        captureResponse = null;
      }
      await wait(50);
    }
    assert(report, 'UI report timeout');
    await writeFile(resolve(out, 'ui-' + phase + '-' + width + '.json'), JSON.stringify(report, null, 2));
    const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
    await writeFile(resolve(out, 'ui-' + phase + '-' + width + '.png'), Buffer.from(shot.data, 'base64'));
    console.log(JSON.stringify(report));
    assert(!report.error && report.checks.every(c => c.ok));
  } finally {
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ id: 2147483647, method: 'Browser.close' }));
    ws?.close();
    child.kill();
    server.closeAllConnections();
    await new Promise(r => server.close(r));
    s.close();
  }
}
await removeRunFolder(out);

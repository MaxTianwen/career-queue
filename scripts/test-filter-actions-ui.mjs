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
const outputRoot = resolve('output/filter-actions-ui');
await mkdir(outputRoot, { recursive: true });
const out = await mkdtemp(resolve(outputRoot, 'run-'));
console.log('UI evidence: ' + out);
const password = 'Synthetic local polish password!',
  wait = ms => new Promise(r => setTimeout(r, ms)),
  phase = process.argv[2] || 'after';
const harness = String.raw`
const $=s=>document.querySelector(s),checks=[],wait=ms=>new Promise(r=>setTimeout(r,ms)),check=(name,ok)=>{checks.push({name,ok:!!ok});if(!ok)throw Error(name);};async function until(fn){for(let i=0;i<400;i++){if(fn())return;await wait(30);}throw Error('UI wait timeout');}const previewButton=name=>[...document.querySelectorAll('#files-list button')].find(b=>b.getAttribute('aria-label')==='预览 '+name);const open=name=>{const b=previewButton(name);b.focus();b.click();return b;};const escape=()=>fetch('/qa/key',{method:'POST'});const ready=()=>until(()=>$('#file-preview-status').dataset.state==='success');
try{await until(()=>$('#registration-status').textContent.includes('未开放自行注册'));$('#auth-form').elements.username.value='operator';$('#auth-form').elements.password.value='Synthetic local polish password!';$('#auth-form').requestSubmit();await until(()=>!$('#workspace').hidden&&!$('#logout').disabled);

const audit=await import('/opportunity.js');const fixture=document.createElement('div');document.body.append(fixture);const read= audit.mountFilters(fixture,()=>{});for(const [month,season] of [['May','summer'],['September','fall']]){fixture.querySelector('[name=season]').value=season;fixture.querySelector('[name=season]').dispatchEvent(new Event('change',{bubbles:true}));check('explicit '+month+' start matches browser '+season+' filter',audit.matchesOpportunity({title:'Intern',location:'Toronto, Canada',jd:'Start Date: '+month+' 2027. End Date: May 2028.'},read()));}fixture.remove();
const filters=$('#discovery-filters'),reset=filters.querySelector('.filter-reset');check('school year control absent',!$('#school-filters [name=year]'));check('2027 scope and unknown policy visible',$('#discovery-filters .opportunity-year-scope').textContent.includes('2027')&&$('#school-filters .opportunity-year-scope').textContent.includes('未知'));check('manual add label clear',$('#new-job').textContent.includes('手动添加职位'));check('reset shows active conditions',reset.dataset.active==='true');reset.focus();reset.click();check('clear removes all conditions',filters.querySelector('[name=country]').value==='all'&&!filters.querySelector('[name=year]')&&reset.getAttribute('aria-disabled')==='true');check('reset retains keyboard focus',document.activeElement===reset);const query=filters.querySelector('[name=query]');query.value='no match synthetic';query.dispatchEvent(new Event('input',{bubbles:true}));check('reset becomes active',reset.dataset.active==='true'&&reset.textContent.includes('1'));filters.querySelector('.filter-extra').open=true;filters.querySelector('[name=unknown]').checked=true;filters.querySelector('[name=unknown]').dispatchEvent(new Event('change',{bubbles:true}));reset.click();check('clear resets advanced checkbox',!filters.querySelector('[name=unknown]').checked&&query.value==='');filters.querySelector('.filter-extra').open=false;await wait(200);check('redundant return hidden with filters visible',$('#recommendations-tab .refine-filters').hidden);const spacer=document.createElement('div');spacer.style.height='1500px';$('#recommendations-list').append(spacer);window.scrollTo(0,document.body.scrollHeight);await wait(200);check('return available after scrolling filters away',!$('#recommendations-tab .refine-filters').hidden);$('#recommendations-tab .refine-filters').click();await wait(200);check('return focuses search',document.activeElement===query);spacer.remove();window.scrollTo(0,0);await fetch('/qa/capture',{method:'POST'});$('#new-job').click();await until(()=>!$('#job-detail').hidden);check('manual form focused',document.activeElement===$('#job-form').elements.company);const form=$('#job-form');form.elements.company.value='Synthetic manual company';form.elements.title.value='Synthetic manual internship';form.elements.url.value='https://example.invalid/manual';form.elements.jd.value='Synthetic job description.';form.requestSubmit();await until(()=>form.elements.id.value);check('manual save not submission',!$('#applications-tab').textContent.includes('Synthetic manual company'));$('[data-tab=recommendations]').click();await wait(200);const refresh=$('#refresh-sources');await until(()=>refresh.textContent==='刷新岗位');await wait(15500);let refreshRequests=0;const originalFetch=window.fetch;window.fetch=(url,options)=>{if(url==='/api/recommendations/update')refreshRequests++;return originalFetch(url,options);};refresh.click();refresh.click();await wait(50);check('refresh turns into progress without duplicate requests',refresh.textContent==='查看更新进度'&&refreshRequests===1);$('#view-update-progress').click();await until(()=>$('#update-details').open);check('progress remains accessible',$('#update-history').open);await until(()=>refresh.textContent==='刷新岗位');window.fetch=originalFetch;check('no viewport overflow',document.documentElement.scrollWidth<=innerWidth+2);
$('[data-tab=applications]').click();await until(()=>$('#applications-list [data-job-id]'));const cards=[...new Set([...document.querySelectorAll('#applications-list [data-job-id]')].map(n=>n.dataset.jobId))].sort();const switches=[...document.querySelectorAll('[aria-label="申请记录显示方式"] button')];switches[1].click();check('semantic table with nine headers',$('#applications-table table')&&document.querySelectorAll('#applications-table thead th').length===9);check('stage chips count all records',$('.tracking-group[data-group=all] strong').textContent==='2');const rows=[...document.querySelectorAll('#applications-table tbody tr')];check('one row per job including dual channel',rows.length===2&&new Set(rows.map(r=>r.dataset.jobId)).size===2);check('same data as cards',JSON.stringify(rows.map(r=>r.dataset.jobId).sort())===JSON.stringify(cards));check('unknown date not imported time',$('#applications-table').textContent.includes('—')&&!$('#applications-table').textContent.includes('首次观察'));check('compact without redundant form',!$('#applications-table select')&&!$('#applications-table').textContent.includes('核对申请途径'));check('bounded row height',rows.every(r=>r.getBoundingClientRect().height<130));check('table keyboard focus region',$('.application-table-scroll').tabIndex===0);check('table does not overflow viewport',document.documentElement.scrollWidth<=innerWidth+2);check('saved preference',localStorage.getItem('cq-view-applications')==='table');await fetch('/qa/capture',{method:'POST'});switches[0].click();check('cards retained',!$('#applications-list').hidden);switches[2].click();check('board has five columns',document.querySelectorAll('#applications-board .board-column').length===5&&$('#applications-list').hidden&&$('#applications-table').hidden);check('board shows every record once',document.querySelectorAll('#applications-board .board-card').length===2);check('board keeps page width',document.documentElement.scrollWidth<=innerWidth+2);check('board preference saved',localStorage.getItem('cq-view-applications')==='board');await fetch('/qa/capture',{method:'POST'});switches[1].click();$('#applications-table tbody .application-track-button').click();await until(()=>$('#tracking-dialog[open]'));check('follow-up dialog shows timeline',$('#tracking-dialog .tracking-timeline li'));$('#tracking-dialog').close();const detail=$('#applications-table tbody .application-detail-button');detail.focus();detail.click();await until(()=>document.body.dataset.view==='jobs');check('detail route works',!$('#job-detail').hidden);$('[data-tab=applications]').click();check('table survives navigation',!$('#applications-table').hidden);
$('[data-tab=files]').click();await until(()=>previewButton('slow.pdf'));check('all categories have preview',document.querySelectorAll('#files-list .file-group button[aria-label^="预览 "]').length===5);const trigger=open('中文 <img onerror=1> O\'Brien.pdf');check('dialog immediately shows loading',$('#file-preview-dialog').open&&$('#file-preview-status').textContent.includes('正在'));await ready();await until(()=>$('#file-preview-content img')?.naturalWidth>0);check('safe PDF images without embeds',$('#file-preview-note').textContent.includes('PDF版式')&&!$('#file-preview-content iframe')&&!$('#file-preview-content object'));check('special filename text only',$('#file-preview-title').textContent.includes('<img onerror=1>')&&!$('#file-preview-title img'));await fetch('/qa/capture',{method:'POST'});await escape();await until(()=>!$('#file-preview-dialog').open);check('Escape restores opener focus',document.activeElement===trigger);check('close clears private image',$('#file-preview-content').children.length===0);
open('cover.docx');await ready();check('Word explicitly text not layout',$('#file-preview-note').textContent.includes('文字预览')&&$('#file-preview-note').textContent.includes('不代表原始排版'));check('Word text cannot execute markup',$('#file-preview-content pre').textContent.includes('<img src=x')&&!$('#file-preview-content img'));await fetch('/qa/capture',{method:'POST'});$('#file-preview-close').click();await until(()=>!$('#file-preview-dialog').open);
open('retry.pdf');await until(()=>$('#file-preview-status').dataset.state==='error');check('failure keeps close download and retry',!$('#file-preview-close').disabled&&!$('#file-preview-download').disabled&&!$('#file-preview-retry').hidden);$('#file-preview-retry').click();await ready();check('retry succeeds',!!$('#file-preview-content img'));$('#file-preview-close').click();const slow=open('slow.pdf');await until(()=>$('#file-preview-status').dataset.state==='loading');await wait(100);await escape();await until(()=>!$('#file-preview-dialog').open);check('loading is escapable and focus restored',document.activeElement===slow);await fetch('/qa/release',{method:'POST'});await wait(300);check('late response cannot reopen dialog',!$('#file-preview-dialog').open&&$('#file-preview-content').children.length===0);
open('broken.pdf');await until(()=>$('#file-preview-status').dataset.state==='error');check('invalid PDF fails without stale page',!$('#file-preview-content img'));$('#file-preview-close').click();$('#toggle-file-trash').click();await until(()=>previewButton('archived.pdf'));check('trash offers permanent delete',[...document.querySelectorAll('#files-list button')].some(b=>b.textContent==='彻底删除'));open('archived.pdf');await ready();check('archived preview is clearly readonly',$('#file-preview-status').textContent.includes('回收站'));const created=[],revoked=[],create=URL.createObjectURL.bind(URL),revoke=URL.revokeObjectURL.bind(URL);URL.createObjectURL=b=>{const u=create(b);created.push(u);return u;};URL.revokeObjectURL=u=>{revoked.push(u);revoke(u);};$('#file-preview-download').click();await until(()=>created.length===1);await until(()=>revoked.length===1);check('download object URL released',created[0]===revoked[0]);$('#file-preview-close').click();open('archived.pdf');await ready();check('mobile preview within viewport',document.documentElement.scrollWidth<=innerWidth+2&&$('#file-preview-dialog').getBoundingClientRect().width<=innerWidth);$('#file-preview-close').click();await fetch('/qa/expire',{method:'POST'});open('archived.pdf');await until(()=>!$('#workspace').hidden===false);check('expired session clears dialog',!$('#file-preview-dialog').open&&$('#file-preview-content').children.length===0);await fetch('/qa/report',{method:'POST',body:JSON.stringify({width:innerWidth,checks})});}catch(e){await fetch('/qa/report',{method:'POST',body:JSON.stringify({width:innerWidth,checks,error:e.message})});}
`;
await mkdir(out, { recursive: true });
for (const width of [1280, 390]) {
  const database = resolve(out, 'ui-' + phase + '-' + width + '-' + Date.now() + '.sqlite'),
    s = new WorkspaceStore(database);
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
  const server = await startWorkspace({
      port: 0,
      database,
      documentText: file => extractDocumentText(file, python),
      discover: async () => {
        await wait(900);
        return { jobs: [], sources: [{ name: 'Synthetic', status: 'complete' }] };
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

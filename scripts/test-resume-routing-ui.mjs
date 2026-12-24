import { testBrowser } from './helpers/test-browser.mjs';
import { removeRunFolder } from './helpers/run-folder.mjs';
import { waitForDevToolsPort } from './helpers/browser-devtools.mjs';
import { startWorkspace } from '../src/v2/server.mjs';
import { WorkspaceStore } from '../src/v2/store.mjs';
import { readFile, writeFile, mkdtemp } from 'node:fs/promises';
import { resolve } from 'node:path';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { documentBytes } from '../test/helpers/file-view-fixture.mjs';
const out = await mkdtemp(resolve('output', 'routing-ui-'));
console.log('UI evidence: ' + out);
const wait = ms => new Promise(r => setTimeout(r, ms));
const harness = String.raw`const $=s=>document.querySelector(s),all=s=>[...document.querySelectorAll(s)],checks=[],wait=ms=>new Promise(r=>setTimeout(r,ms));const check=(name,ok)=>{checks.push({name,ok:!!ok});if(!ok)throw Error(name);};async function until(fn){for(let i=0;i<400;i++){if(await fn())return;await wait(50);}throw Error('timeout: '+String(fn));}const rows=()=>all('#recommendations-list [data-job-id]'),row=name=>rows().find(r=>r.querySelector('h3')?.textContent.startsWith(name)),button=(root,text)=>[...root.querySelectorAll('button')].find(b=>b.textContent===text);try{
await until(()=>!$('#auth-submit').disabled);$('#auth-form').elements.username.value='operator';$('#auth-form').elements.password.value='Synthetic routing UI password!';$('#auth-form').requestSubmit();await until(()=>rows().length===6);check('unconfigured has no score',rows().every(r=>r.textContent.includes(r===row('Empty')?'缺 JD':'需设置简历')));
const setBase=async(name,track)=>{$('[data-tab=files]').click();await until(()=>all('.file-row').length===3);const file=all('.file-row').find(r=>r.querySelector('strong').textContent===name);button(file,'设为基准简历').click();await until(()=>!$('#resume-review').hidden&&$('#resume-name').textContent===name&&!$('#activate-form button').disabled);$('#activate-form').elements.track.value=track;$('#activate-form').elements.confirmed.checked=true;$('#activate-form').requestSubmit();await until(()=>$('#resume-status').textContent==='已启用'&&!$('#activate-form button').disabled);check(track+' binding control accessible',all('#resume-routing button').some(b=>b.getAttribute('aria-label').includes(name)));check('top baseline summary removed',!$('#files-tab .baseline')&&!$('#active-resume')&&!$('#resume-routing').textContent.includes('尚未指定'));await fetch('/qa/capture');};
await setBase('CS.docx','cs');$('#resume-binding-controls').open=true;button($('#resume-routing'),'解除CS绑定').click();await until(()=>!button($('#resume-routing'),'解除CS绑定')&&!$('#auth-submit').disabled);check('unbind operation retained',!button($('#resume-routing'),'解除CS绑定'));await setBase('CS.docx','cs');$('#resume-binding-controls').open=false;$('[data-tab=recommendations]').click();await until(()=>row('Software').textContent.includes('基于 CS.docx'));check('missing Data does not borrow CS',row('Analytics').textContent.includes('尚未设置DATA基准')&&row('Analytics').textContent.includes('需设置简历'));await setBase('Data.docx','data');$('[data-tab=recommendations]').click();await until(()=>row('Analytics').textContent.includes('基于 Data.docx'));check('firmware uses CS',row('Firmware').textContent.includes('基于 CS.docx')&&row('Firmware').textContent.includes('Firmware / Embedded'));check('mixed takes the better score',row('Mixed').textContent.includes('取较高分')&&!row('Mixed').textContent.includes('需设置简历'));check('unknown takes the better score',row('Unknown').textContent.includes('基于 Data.docx')&&!row('Unknown').textContent.includes('需设置简历'));check('missing JD is named',row('Empty').querySelector('.score-label').textContent==='缺 JD'&&!row('Empty').textContent.includes('需设置简历'));check('thin evidence is marked',row('Firmware').querySelector('.score-label').textContent==='依据不足');check('software uses CS',row('Software').textContent.includes('基于 CS.docx'));
const before=rows().map(r=>[r.dataset.jobId,r.querySelector('.match-view').textContent]);const section=$('#recommendations-list').parentElement;button(section,'表格').click();check('table selection and order identical',JSON.stringify(rows().map(r=>[r.dataset.jobId,r.querySelector('.match-view').textContent]))===JSON.stringify(before));
const target=row('Software');target.querySelector('.card-detail').open=true;button(target,'选择／覆盖本岗简历').click();await until(()=>row('Software').querySelector('.resume-choice select'));const select=row('Software').querySelector('.resume-choice select');select.value=[...select.options].find(o=>o.textContent==='Data.docx').value;select.dispatchEvent(new Event('change'));await until(()=>row('Software').querySelector('.resume-choice pre').textContent.includes('Synthetic Data'));row('Software').querySelector('.resume-choice input').checked=true;button(row('Software'),'保存本岗选择').click();await until(()=>row('Software').textContent.includes('单岗覆盖')&&row('Software').textContent.includes('基于 Data.docx')&&!$('#auth-submit').disabled);check('manual override changes displayed score source',row('Software').textContent.includes('基于 Data.docx'));
check('score warning is explicit',row('Software').textContent.includes('录取概率'));check('viewport fits',document.documentElement.scrollWidth<=innerWidth+2);row('Software').querySelector('.card-detail').open=true;await fetch('/qa/capture');button(section,'卡片').click();check('card keeps override',row('Software').textContent.includes('基于 Data.docx'));await fetch('/qa/capture');$('#logout').click();await until(()=>$('#workspace').hidden);check('logout clears bindings',!$('#resume-routing').textContent);await fetch('/qa/report',{method:'POST',body:JSON.stringify({width:innerWidth,checks})});}catch(e){await fetch('/qa/report',{method:'POST',body:JSON.stringify({width:innerWidth,checks,error:e.message})});}`;
const docx = documentBytes('docx').toString('base64'),
  sources = { cs: docx, data: docx, cover: docx };
for (const width of [1280, 390]) {
  const database = resolve(out, 'ui-' + width + '.sqlite'),
    s = new WorkspaceStore(database);
  const admin = await s.createAdmin({ username: 'operator', password: 'Synthetic routing UI password!' });
  for (const [kind, name] of [
    ['cs', 'CS.docx'],
    ['data', 'Data.docx'],
    ['cover', 'CL.docx']
  ]) {
    const f = s.saveFile(admin.id, name, Buffer.from(sources[kind], 'base64'), kind === 'cover' ? 'cover' : 'resume');
    if (kind !== 'cover')
      s.saveParsed(admin.id, f.id, {
        text:
          kind === 'cs'
            ? 'Synthetic Software Resume. Built software applications with JavaScript and REST APIs and firmware.'
            : 'Synthetic Data Resume. Analyzed sample datasets with SQL and built dashboards and analytical reports.',
        parser: 'synthetic'
      });
  }
  const source = { id: 'fixture', name: 'Synthetic' },
    jobs = [
      [
        'Software',
        'Develop software applications and REST APIs using JavaScript. SQL and data visualization are not required.'
      ],
      [
        'Analytics',
        'Analyze datasets using SQL. Build dashboards and analytical reports. Collaborate with professionals who perform code reviews and Java programming.'
      ],
      ['Firmware', 'Develop firmware and debug embedded systems using C++.'],
      ['Mixed', 'Develop software applications. Analyze datasets.'],
      ['Unknown', 'Python SQL. Computer science degree.'],
      ['Empty', '']
    ].map(([name, jd], i) => ({
      id: String(i + 1).padStart(64, '0'),
      company: 'Synthetic',
      title: name + ' Intern 2027',
      location: 'Toronto, Canada',
      url: 'https://example.test/jobs/' + i,
      jd: jd && jd + ' Start Date: May 2027. Duration: 4 months.',
      source,
      sources: [source],
      postedAt: '2026-10-17T12:00:00Z'
    }));
  s.saveCatalogue({ jobs, sources: [{ ...source, status: 'complete' }] });
  const server = await startWorkspace({
      port: 0,
      database,
      discover: async () => ({ jobs, sources: [{ ...source, status: 'complete' }] })
    }),
    original = server.listeners('request')[0];
  let report,
    captureResponse,
    captureIndex = 0;
  server.removeAllListeners('request');
  server.on('request', async (req, res) => {
    if (req.url === '/qa.js') {
      res.setHeader('Content-Type', 'text/javascript');
      return res.end(harness);
    }
    if (req.url === '/qa/report') {
      let body = '';
      for await (const c of req) body += c;
      report = JSON.parse(body);
      return res.end('ok');
    }
    if (req.url === '/qa/capture') {
      captureResponse = res;
      return;
    }
    if (req.url === '/') {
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
  const profile = await mkdtemp(resolve(out, 'edge-' + width + '-')),
    origin = 'http://127.0.0.1:' + server.address().port,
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
  child.stderr.resume();
  let ws;
  try {
    const port = await waitForDevToolsPort(profile, child),
      pages = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
    ws = new WebSocket(pages.find(p => p.type === 'page').webSocketDebuggerUrl);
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
      new Promise((resolve, reject) => {
        const id = ++seq;
        pending.set(id, m => (m.error ? reject(Error(JSON.stringify(m.error))) : resolve(m.result)));
        ws.send(JSON.stringify({ id, method, params }));
      });
    await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: resolve(out, 'downloads-' + width) });
    await send('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 1, mobile: false });
    if (process.env.CQ_UI_DARK)
      await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
    await send('Page.navigate', { url: origin });
    for (let i = 0; i < 1600 && !report; i++) {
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
    await writeFile(resolve(out, 'result-' + width + '.json'), JSON.stringify(report, null, 2));
    const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
    await writeFile(resolve(out, 'final-' + width + '.png'), Buffer.from(shot.data, 'base64'));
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

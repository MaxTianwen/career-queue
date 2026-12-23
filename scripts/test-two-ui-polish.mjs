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
const out = await mkdtemp(resolve('output', 'two-ui-polish-'));
console.log('UI evidence: ' + out);
const wait = ms => new Promise(r => setTimeout(r, ms));
const harness =
  "const $=s=>document.querySelector(s),all=s=>[...document.querySelectorAll(s)],checks=[],wait=ms=>new Promise(r=>setTimeout(r,ms));\nconst check=(name,ok)=>{checks.push({name,ok:!!ok});if(!ok)throw Error(name);};async function until(fn){for(let i=0;i<300;i++){if(await fn())return;await wait(50);}throw Error('timeout '+fn);}\nconst rows=()=>all('#recommendations-list [data-job-id]'),button=text=>all('.list-controls button').find(b=>b.textContent===text),settled=()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));\nconst intersects=(a,b)=>{a=a.getBoundingClientRect();b=b.getBoundingClientRect();return Math.min(a.right,b.right)>Math.max(a.left,b.left)+1&&Math.min(a.bottom,b.bottom)>Math.max(a.top,b.top)+1;};\nfunction inspect(view){check(view+' page fits',document.documentElement.scrollWidth<=innerWidth+1);check(view+' full long company retained',rows().some(r=>r.querySelector('.company-name').textContent.includes('UnbrokenLongCompanyNameForWrapping')));for(const row of rows()){const header=row.querySelector('.card-header'),children=[...header.children],rect=header.getBoundingClientRect();check(view+' header contains all children '+row.dataset.jobId,children.every(e=>{const b=e.getBoundingClientRect();return b.left>=rect.left-1&&b.right<=rect.right+1&&b.bottom<=rect.bottom+1;}));check(view+' no overlapping marks '+row.dataset.jobId,children.every((e,i)=>children.slice(i+1).every(other=>!intersects(e,other))));check(view+' score separate '+row.dataset.jobId,!intersects(header,row.querySelector('.score-ring')));}}\ntry{await until(()=>!$('#auth-submit').disabled);$('#auth-form').elements.username.value='operator';$('#auth-form').elements.password.value='Synthetic routing UI password!';$('#auth-form').requestSubmit();await until(()=>rows().length===5&&$('#refresh-status').textContent.startsWith('最近更新')&&!!$('.discovery-current-status'));await settled();check('rules default closed',!$('#discovery-rules').open);check('current state remains outside rules',!!$('.discovery-current-status')&&!$('.discovery-current-status').closest('details'));\nconst fields=()=>rows().map(r=>['h3','.company-name','.card-location','.fact-badges','.card-publication','.card-deadline','.card-actions'].map(q=>r.querySelector(q)?.textContent||''));const before=JSON.stringify(fields());\nfor(const view of ['卡片','表格']){button(view).click();await settled();inspect(view);$('#discovery-rules').scrollIntoView({block:'center'});await settled();const summary=$('#discovery-rules summary');summary.focus({preventScroll:true});const y=scrollY,top=summary.getBoundingClientRect().top,cardTop=rows()[0].getBoundingClientRect().top;await fetch('/qa/enter');await settled();check(view+' keyboard opens rules',$('#discovery-rules').open);window.polishDebug={y,scrollY,top,newTop:summary.getBoundingClientRect().top,active:document.activeElement.tagName};check(view+' opening keeps summary and scroll stable',Math.abs(scrollY-y)<=2&&Math.abs(summary.getBoundingClientRect().top-top)<=2);await fetch('/qa/enter');await settled();check(view+' keyboard closes rules',!$('#discovery-rules').open);check(view+' closing restores card position',Math.abs(rows()[0].getBoundingClientRect().top-cardTop)<=2);check(view+' fields retained',JSON.stringify(fields())===before);await fetch('/qa/capture');await wait(250);}\n$('#discovery-rules').open=true;const anchor=rows()[0];anchor.scrollIntoView({block:'start'});await settled();const top=anchor.getBoundingClientRect().top;button('卡片').click();await settled();check('view switch preserves rule expansion',$('#discovery-rules').open);check('view switch preserves visible row position',Math.abs(rows()[0].getBoundingClientRect().top-top)<=2);\nawait fetch('/qa/mode?value=capacity');$('#refresh-sources').click();await until(()=>$('.discovery-current-status')?.textContent.includes('容量边界'));check('capacity warning not collapsed',!$('.discovery-current-status').closest('details'));check('refresh status visible',!$('#refresh-status').closest('details'));await fetch('/qa/capture');\nawait fetch('/qa/report',{method:'POST',body:JSON.stringify({width:innerWidth,checks})});}catch(e){await fetch('/qa/report',{method:'POST',body:JSON.stringify({width:innerWidth,checks,error:e.message,debug:window.polishDebug})});}\n";
const docx = documentBytes('docx').toString('base64'),
  sources = { cs: docx, data: docx, cover: docx };
for (const width of [1280, 390, 320]) {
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
      ['Firmware', 'Develop firmware and debug embedded systems.'],
      ['Mixed', 'Develop software applications. Analyze datasets.'],
      ['Unknown', 'Python SQL. Computer science degree.']
    ].map(([name, jd], i) => ({
      id: String(i + 1).padStart(64, '0'),
      company:
        i === 0
          ? 'Synthetic International Research & Engineering UnbrokenLongCompanyNameForWrapping 有限公司'
          : i === 1
            ? 'Synthetic 联合研究中心 / North American Product Group'
            : 'Synthetic',
      title: name + ' Intern 2027',
      location: 'Toronto, Canada',
      url: 'https://example.test/jobs/' + i,
      jd: jd + ' Start Date: May 2027. Duration: 4 months.',
      source,
      sources: [source],
      postedAt: new Date().toISOString()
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
    enterResponse,
    mode = 'normal',
    captureIndex = 0;
  server.removeAllListeners('request');
  server.on('request', async (req, res) => {
    if (req.url === '/qa/enter') {
      enterResponse = res;
      return;
    }
    if (req.url.startsWith('/qa/mode?')) {
      mode = new URL(req.url, 'http://localhost').searchParams.get('value');
      return res.end('ok');
    }
    if (req.url === '/api/recommendations') {
      const end = res.end.bind(res);
      res.end = (body, ...args) => {
        try {
          const data = JSON.parse(body);
          if (data.refreshBatch && mode === 'capacity') data.refreshBatch.historyComplete = false;
          body = JSON.stringify(data);
        } catch {}
        return end(body, ...args);
      };
    }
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
    await send('Page.navigate', { url: origin });
    for (let i = 0; i < 1600 && !report; i++) {
      if (enterResponse) {
        await send('Input.dispatchKeyEvent', {
          type: 'keyDown',
          key: 'Enter',
          code: 'Enter',
          text: '\r',
          unmodifiedText: '\r',
          windowsVirtualKeyCode: 13
        });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
        enterResponse.end('ok');
        enterResponse = null;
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

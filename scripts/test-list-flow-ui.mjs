// Local Edge walk through the single opportunity list, posting detail and school import (synthetic account).
import { testBrowser } from './helpers/test-browser.mjs';
import { removeRunFolder } from './helpers/run-folder.mjs';
import { waitForDevToolsPort } from './helpers/browser-devtools.mjs';
import { startWorkspace } from '../src/v2/server.mjs';
import { WorkspaceStore } from '../src/v2/store.mjs';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import assert from 'node:assert/strict';
import { addMemberTo } from '../test/helpers/accounts.mjs';

await mkdir('output', { recursive: true });
const out = await mkdtemp(resolve('output', 'list-flow-ui-'));
console.log('UI evidence: ' + out);
const wait = ms => new Promise(done => setTimeout(done, ms));
const password = randomBytes(18).toString('base64url');
const source = { id: 'fixture', name: 'Synthetic' };
const jobs = ['Software', 'Analytics'].map((name, i) => ({
  id: String(i + 1).padStart(64, '0'),
  company: 'Synthetic ' + name,
  title: name + ' Intern 2027',
  location: 'Toronto, Canada',
  url: 'https://example.test/jobs/' + i,
  jd: `Requirements for ${name}: SQL and JavaScript. Start Date: May 2027. Duration: 4 months.`,
  source,
  sources: [source],
  postedAt: new Date().toISOString()
}));

// Added near the end: the employer page could not be read, and Workday is limiting reads.
const unread = {
  ...jobs[0],
  id: '9'.padStart(64, '0'),
  company: 'Synthetic Unread',
  title: 'Unread Intern 2027',
  url: 'https://example.test/jobs/unread',
  jd: '',
  detailError: '正文读取失败：来源返回 HTTP 429'
};
const limited = {
  jobs: [...jobs, unread],
  sources: [
    { ...source, status: 'complete' },
    { id: 'boards', name: 'Boards', status: 'partial', limitedBoards: 7, failedBoards: [] }
  ]
};

for (const width of [1280, 390]) {
  let found = { jobs, sources: [{ ...source, status: 'complete' }] };
  const database = resolve(out, `ui-${width}.sqlite`);
  let store = new WorkspaceStore(database);
  await store.createAdmin({ username: 'operator', password });
  store.close();
  await addMemberTo(database, 'alice', password);
  store = new WorkspaceStore(database);
  store.saveCatalogue({ jobs, sources: [{ ...source, status: 'complete' }] });
  store.close();
  const server = await startWorkspace({
    port: 0,
    database,
    discover: async () => found
  });
  const profile = await mkdtemp(resolve(out, `edge-${width}-`));
  const child = spawn(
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
  const checks = [];
  let socket;
  try {
    const port = await waitForDevToolsPort(profile, child);
    const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    socket = new WebSocket(pages.find(page => page.type === 'page').webSocketDebuggerUrl);
    await new Promise(done => socket.addEventListener('open', done, { once: true }));
    let sequence = 0;
    const pending = new Map();
    socket.addEventListener('message', event => {
      const message = JSON.parse(event.data);
      if (message.method === 'Page.javascriptDialogOpening') send('Page.handleJavaScriptDialog', { accept: true });
      pending.get(message.id)?.(message);
      pending.delete(message.id);
    });
    function send(method, params = {}) {
      return new Promise((done, reject) => {
        const id = ++sequence;
        pending.set(id, message => (message.error ? reject(Error(message.error.message)) : done(message.result)));
        socket.send(JSON.stringify({ id, method, params }));
      });
    }
    const run = async expression => {
      const { result, exceptionDetails } = await send('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true
      });
      if (exceptionDetails) throw Error(exceptionDetails.exception?.description || expression);
      return result.value;
    };
    const until = async expression => {
      for (let i = 0; i < 200; i++) {
        if (await run(expression)) return;
        await wait(50);
      }
      throw Error('timeout: ' + expression);
    };
    const check = async (name, expression) => {
      const ok = Boolean(await run(expression));
      checks.push({ name, ok });
      assert(ok, `${width}px: ${name}`);
    };
    const capture = async name => {
      await check(name + ' fits the page width', 'document.documentElement.scrollWidth<=innerWidth+1');
      const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
      await writeFile(resolve(out, `${name}-${width}.png`), Buffer.from(data, 'base64'));
    };
    const idle = () => until('!document.body.matches(".busy") && !$("#new-job").disabled');

    await send('Page.enable');
    await send('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 1, mobile: false });
    await send('Page.navigate', { url: 'http://127.0.0.1:' + server.address().port });
    await until('document.readyState==="complete" && !document.querySelector("#auth-submit").disabled');
    const helpers = `globalThis.$=s=>document.querySelector(s);
      globalThis.titles=()=>[...document.querySelectorAll('#recommendations-list h3')].map(e=>e.textContent).sort().join('|');
      globalThis.card=name=>[...document.querySelectorAll('#recommendations-list [data-job-id]')].find(e=>e.querySelector('h3').textContent.startsWith(name));
      globalThis.press=(root,text)=>[...root.querySelectorAll('button')].find(b=>b.textContent===text).click();
      globalThis.scope=name=>$('[data-scope='+name+']').click();0`;
    await run(helpers);
    await until('!$("#auth").hidden && !$("#auth-submit").disabled');
    await check(
      'signing in asks for a name and a password only',
      '[...$("#auth").querySelectorAll("input,select")].filter(e=>e.offsetParent).map(e=>e.name).join()==="username,password" && [...$("#auth").querySelectorAll("button")].map(e=>e.textContent).join()==="登录"'
    );
    await capture('sign-in');
    await run(
      `$('#auth-form').elements.username.value='operator';$('#auth-form').elements.password.value=${JSON.stringify(password)};$('#auth-form').requestSubmit();0`
    );
    await until('titles()==="Analytics Intern 2027|Software Intern 2027"');
    await idle();
    await capture('list');
    await run('scope("saved")');
    await check(
      'nothing is saved at first',
      'titles()==="" && $("#recommendations-list").textContent.includes("还没有保存的岗位")'
    );

    // Adding by hand opens the editor; afterwards the detail shows score and JD with the editor collapsed.
    await run('$("#new-job").click()');
    await check('a new posting starts in the editor', '$("#job-edit-details").open && $("#job-overview").hidden');
    await run(
      `{const f=$('#job-form').elements;f.company.value='Synthetic Manual';f.title.value='Manual Intern 2027';f.location.value='Toronto, Canada';f.jd.value='Hand pasted description. Start Date: May 2027.';$('#job-form').requestSubmit();}0`
    );
    await until('!$("#job-overview").hidden');
    await idle();
    await check(
      'the JD is shown and the editor is collapsed',
      '$("#job-jd").textContent.startsWith("Hand pasted") && !$("#job-edit-details").open'
    );
    await run('$("#back-opportunities").click()');
    await until('titles()==="Manual Intern 2027"');
    await run('scope("all")');
    await check('all includes the posting added by hand', 'titles().split("|").length===3');

    // One click from the card to the record form.
    await run('press(card("Software"),"已投递？")');
    await until('$("#record-details").open && document.activeElement===$("#confirmation-form").elements.channel');
    await capture('detail');
    await run(
      `$('#confirmation-form').elements.resumeName.value='Resume_Synthetic.pdf';$('#confirmation-form').requestSubmit();0`
    );
    await until('$("#submission-history").textContent.includes("Resume_Synthetic.pdf")');
    await idle();

    // Correct it here, then withdraw and restore it from the records page.
    await run(
      `globalThis.edit=(root,button,resumeName)=>{const e=[...root.querySelectorAll('details')].find(d=>[...d.children].some(b=>b.textContent===button));const inputs=e.querySelectorAll('input');if(resumeName)inputs[1].value=resumeName;e.querySelector('[type=checkbox]').checked=true;press(e,button);};edit($('#submission-history'),'保存更正','Resume_Corrected.pdf');0`
    );
    await until('$("#submission-history").textContent.includes("Resume_Corrected.pdf")');
    await until('$("#applications-status").textContent.startsWith("更正已记录")');
    await idle();
    await run('$("#back-opportunities").click();$("[data-tab=applications]").click()');
    await until('$("#applications-list .application-record-card")?.textContent.includes("Resume_Corrected.pdf")');
    await check('the correction keeps its history', '$("#applications-list").textContent.includes("变更历史 · 1")');
    await run('edit($("#applications-list"),"撤回误标已提交");0');
    await until('$("#applications-history").textContent.includes("已撤回")');
    await check('a withdrawn record leaves the list', '!$("#applications-list .application-record-card")');
    await idle();
    await run('edit($("#applications-history"),"确认实际提交，恢复记录");0');
    await until('$("#applications-list .application-record-card") && !$("#applications-history").textContent');
    await idle();
    await run('$("[data-tab=recommendations]").click()');
    await until('titles()==="Analytics Intern 2027|Manual Intern 2027"');
    await run('scope("saved")');
    await check(
      'a submitted posting stays under saved with a mark',
      'card("Software").textContent.includes("已投递") && ![...card("Software").querySelectorAll("button")].some(b=>b.textContent==="已投递？")'
    );
    await capture('saved');

    await run('press(card("Manual"),"隐藏")');
    await until('titles()==="Software Intern 2027"');
    await run('scope("hidden")');
    await check('hidden lists only the hidden posting', 'titles()==="Manual Intern 2027"');
    await idle();
    await run('press(card("Manual"),"恢复")');
    await until('titles()===""');
    await idle();

    // School page: import and list; the association area appears only once there is something in it.
    await run('$("[data-tab=school-jobs]").click()');
    await until('$("#school-import").open');
    await check('associations are hidden while there are none', '$("#school-tab").hidden');
    await run(
      `$('#school-paste-form').elements.text.value='|Term|ID|Job Title|Organization|Location|\\n|---|---|---|---|---|\\n|Summer 2027|900001|School Software Intern|Synthetic School Employer|Toronto, Canada|';$('#school-paste-form').requestSubmit();0`
    );
    await until('!$("#school-import-preview").hidden');
    await idle();
    await run('$("#school-import-confirm").click()');
    await until('$("#school-jobs-list h3")?.textContent==="School Software Intern"');
    await idle();
    await check(
      'the import result is visible outside the import form',
      '!$("#school-status").closest("details") && $("#school-status").textContent.includes("已确认导入")'
    );
    await capture('school');

    // A school submission asks which route the posting needs.
    await run('press($("#school-jobs-list"),"加入岗位")');
    await until(
      '!$("#job-detail").hidden && $("#selected-job-summary").textContent.includes("School Software Intern")'
    );
    await idle();
    await run('$("#open-record").click()');
    await until('!$("#confirmation-form").elements.channel.disabled');
    await run('$("#confirmation-form").elements.channel.value="school";$("#confirmation-form").requestSubmit();0');
    await until('$("#submission-history").textContent.includes("更正")');
    await idle();
    await run('$("#back-opportunities").click();$("[data-tab=applications]").click()');
    await until('$("#applications-list .channel-progress")');
    await run(
      '{const p=$("#applications-list .channel-progress");p.querySelector("select").value="school-only";press(p,"保存核对结果");}0'
    );
    await until('$("#applications-list .channel-progress")?.querySelector("select").value==="school-only"');
    await idle();
    await check(
      'the confirmed route is kept',
      '$("#applications-list .channel-progress").querySelector("strong").textContent.includes("仅")'
    );
    await run('$("[data-tab=files]").click()');
    await check(
      'files offers only the resume upload',
      'document.querySelectorAll("#files-tab input[type=file]").length===1 && !$("#files-list [data-kind=cover]")'
    );
    await capture('files');

    // A posting without a description: say why, find it, paste the JD, get a duration.
    await run('$("[data-tab=recommendations]").click();scope("all")');
    await check('no notice while every source answers', '$("#source-notice").hidden');
    found = limited;
    const other = new WorkspaceStore(database);
    other.saveCatalogue(limited);
    other.close();
    await run('$("#refresh-sources").click()');
    await until('card("Unread") && !$("#source-notice").hidden');
    await check('the notice counts the employers', '$("#source-notice").textContent.includes("7 家公司")');
    await run('$("#missing-jd-toggle").click()');
    await check(
      'only postings without a JD are left',
      'titles().split("|").every(t=>!t.startsWith("Analytics")) && !!card("Unread")'
    );
    await run(
      'press(card("Unread"),"粘贴 JD");{const t=card("Unread").querySelector("textarea");t.value="<p>SQL and Python.</p><p>Duration: 8 months.</p>";t.dispatchEvent(new Event("input"));}scope("all")'
    );
    await until('card("Unread").querySelector("textarea")');
    await check(
      'unsaved text survives a redraw',
      'card("Unread").querySelector("textarea").value.includes("Duration: 8 months")'
    );
    await capture('paste-jd');
    await run('press(card("Unread"),"保存并评分")');
    await until('$("#job-list-status").textContent.startsWith("已保存 Synthetic Unread")');
    await idle();
    await run('scope("saved")');
    await check(
      'the pasted JD is used and the button is gone',
      'card("Unread").textContent.includes("SQL and Python.") && !card("Unread").textContent.includes("<p>") && /8\\s*个月/.test(card("Unread").textContent) && ![...card("Unread").querySelectorAll("button")].some(b=>b.textContent==="粘贴 JD")'
    );
    await capture('pasted');

    // The same form inside the table view.
    await run(
      '[...document.querySelectorAll("#recommendations-tab .list-controls button")].find(b=>b.textContent==="表格").click();scope("all")'
    );
    found = {
      ...limited,
      jobs: [
        ...limited.jobs,
        { ...unread, id: '8'.padStart(64, '0'), title: 'Table Intern 2027', url: unread.url + '-2' }
      ]
    };
    const again = new WorkspaceStore(database);
    again.saveCatalogue(found);
    again.close();
    await send('Page.reload');
    await until('document.readyState==="complete" && !!document.querySelector(".opportunity-table")');
    await run(
      '{const row=[...document.querySelectorAll(".opportunity-table [data-job-id]")].find(r=>r.textContent.includes("Table Intern"));[...row.querySelectorAll("button")].find(b=>b.textContent==="粘贴 JD").click();}0'
    );
    await check(
      'the form opens inside the table row',
      '!!document.querySelector(".opportunity-table td .paste-jd textarea")'
    );

    // One by one: the employer with the most gaps first; save, skip and hide each lead to the next.
    const group = [1, 2].map(n => ({
      ...unread,
      id: String(n).padStart(64, '7'),
      company: 'Synthetic Group',
      title: `Group Intern ${n}`,
      url: unread.url + '-group-' + n
    }));
    found = { ...found, jobs: [...found.jobs, ...group] };
    const filled = new WorkspaceStore(database);
    filled.saveCatalogue(found);
    filled.close();
    await send('Page.reload');
    await until('document.readyState==="complete" && document.querySelector("#fill-jd-start")?.hidden===false');
    await run(helpers);
    await idle();
    await run(`globalThis.filling=()=>$('#fill-jd h3')?.textContent||'';
      globalThis.pressFill=text=>{const b=[...document.querySelectorAll('#fill-jd button')].find(b=>b.textContent===text);if(!b)throw Error('no '+text);b.click();};
      globalThis.first='';$('#fill-jd-start').click();first=filling();0`);
    await check('the employer with the most gaps comes first', 'first.startsWith("Group Intern")');
    await check(
      'the list makes room and the employer link has the focus',
      '$("#recommendations-list").hidden && $("#fill-jd-start").hidden && getComputedStyle($("#recommendations-tab .list-controls")).display==="none" && document.activeElement.textContent==="打开官网 ↗"'
    );
    await check(
      'the picker counts each employer',
      '[...$("#fill-jd select").options].map(o=>o.text).join("|")==="全部公司（3）|Synthetic Group（2）|Synthetic Unread（1）"'
    );
    await capture('fill-jd');
    await run('pressFill("保存并看下一个")');
    await until('$("#job-list-status").textContent==="请先粘贴 JD"');
    await check('nothing is saved without text', 'filling()===first');
    await run(
      '{const t=$("#fill-jd textarea");t.value="SQL and Python. Duration: 4 months.";t.dispatchEvent(new Event("input"));globalThis.typed=t;}0'
    );
    await run('$("#discovery-filters [name=query]").dispatchEvent(new Event("input",{bubbles:true}))');
    await wait(300);
    await check(
      'a redraw leaves the text being typed alone',
      '$("#fill-jd textarea")===typed && typed.value.length>10'
    );
    await run('pressFill("保存并看下一个")');
    await until('filling().startsWith("Group Intern") && filling()!==first');
    await idle();
    await check(
      'the saved posting is reported and the next link has the focus',
      '$("#job-list-status").textContent.includes("已保存 Synthetic Group") && document.activeElement.textContent==="打开官网 ↗"'
    );
    await run('pressFill("跳过")');
    await check('skipping leads to the next employer', 'filling()==="Table Intern 2027"');
    await run('pressFill("不感兴趣，隐藏")');
    await until('$("#fill-jd").textContent.includes("这一轮看完了")');
    await idle();
    await check('hidden with a way back', '$("#job-list-status").textContent.includes("可在“已隐藏”中恢复")');
    await run('pressFill("重看跳过的")');
    await check('skipped postings can be seen again', 'filling().startsWith("Group Intern")');
    await run('pressFill("退出")');
    await check(
      'leaving shows the list again',
      '$("#fill-jd").hidden && !$("#recommendations-list").hidden && !$("#fill-jd-start").hidden && !titles().includes("Table Intern")'
    );

    // Unseen postings, marking them, sorting and the deadline filter.
    const soon = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10),
      later = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
    const dated = [
      ['Later', later],
      ['Soon', soon]
    ].map(([name, deadline], i) => ({
      ...jobs[0],
      id: String(i + 1).padStart(64, '6'),
      company: 'Synthetic ' + name,
      title: name + ' Intern 2027',
      url: 'https://example.test/jobs/' + name,
      deadline
    }));
    const datedStore = new WorkspaceStore(database);
    datedStore.saveCatalogue({ ...found, jobs: [...found.jobs, ...dated] });
    datedStore.close();
    await send('Page.reload');
    await until('document.readyState==="complete" && !!document.querySelector(".opportunity-table")');
    await run(
      helpers +
        ';globalThis.order=()=>[...document.querySelectorAll("#recommendations-list h3")].map(e=>e.textContent.split(" ")[0]);globalThis.unseenCount=()=>Number($("#unseen-toggle").textContent.match(/\\d+/)?.[0]);0'
    );
    await until('!!card("Soon")');
    await idle();
    await run('press($("#recommendations-tab .list-controls"),"卡片")');
    await check(
      'only postings never opened count as unseen',
      'unseenCount()>=2 && unseenCount()<order().length && !$("#mark-seen").hidden && $("#undo-seen").hidden'
    );
    await run('globalThis.total=order().length;globalThis.fresh=unseenCount();$("#unseen-toggle").click()');
    await check(
      'the unseen view lists exactly those',
      'order().length===fresh && order().includes("Soon") && !order().includes("Software") && $("#unseen-toggle").textContent==="显示全部岗位"'
    );
    await capture('unseen');
    await run('$("#mark-seen").click()');
    await check(
      'marking them returns to the whole list and offers a way back',
      'order().length===total && $("#unseen-toggle").hidden && $("#mark-seen").hidden && !$("#undo-seen").hidden && $("#job-list-status").textContent==="已把 "+fresh+" 个岗位标为看过。"'
    );
    await run('$("#undo-seen").click()');
    await check('undo restores them', 'unseenCount()===fresh && $("#undo-seen").hidden');
    await run(
      '$("#discovery-rules summary").focus();globalThis.rules=$("#discovery-rules");$("#discovery-filters [name=query]").dispatchEvent(new Event("input",{bubbles:true}));0'
    );
    await check(
      'a redraw keeps the keyboard on the rules line',
      '$("#discovery-rules")!==rules && document.activeElement===$("#discovery-rules summary")'
    );
    await run('{const s=$("#list-sort");s.value="deadline";s.dispatchEvent(new Event("change"));}0');
    await check('the nearest deadline comes first', 'order().slice(0,2).join()==="Soon,Later"');
    await capture('sorted');
    await run(
      '{const s=$("#discovery-filters [name=deadline]");s.value="7d";s.dispatchEvent(new Event("change",{bubbles:true}));}0'
    );
    await check('the filter keeps the next 7 days', 'order().join()==="Soon"');
    await run('$("#mark-seen").click()');
    await run(
      '{const s=$("#discovery-filters [name=deadline]");s.value="";s.dispatchEvent(new Event("change",{bubbles:true}));}0'
    );
    await check('marking respects the filters', 'unseenCount()===fresh-1');
    await run('press(card("Later"),"打开岗位")');
    await until('!$("#job-detail").hidden');
    await idle();
    await run('$("#back-opportunities").click()');
    await check(
      'opening a posting marks it as seen',
      'fresh===2 ? $("#unseen-toggle").hidden : unseenCount()===fresh-2'
    );
    await run('scope("saved")');
    await check(
      'sorting and marking belong to the full list',
      '$("#list-sort-field").hidden && $("#unseen-toggle").hidden && $("#mark-seen").hidden'
    );
    await send('Page.reload');
    await until('document.readyState==="complete" && document.querySelectorAll("#recommendations-list h3").length>1');
    await run(helpers);
    await check(
      'the order and the marks survive a reload',
      '$("#list-sort").value==="deadline" && document.querySelector("#recommendations-list h3").textContent.startsWith("Soon") && !card("Soon").textContent.includes("没看过")'
    );

    await idle();
    await run('$("[data-tab=security]").click()');
    await check(
      'account settings hold the password form and the backup status, nothing about other accounts',
      '!$("#backup-panel").hidden && $("#backup-status").textContent.length>5 && $("#security-tab").querySelectorAll("form").length===1'
    );
    await capture('account');

    // Another account from an earlier version signs in and sees nothing of the owner's.
    await run('$("#logout").click()');
    await until('!$("#auth").hidden && !$("#auth-submit").disabled');
    await run(
      `{const f=$('#auth-form').elements;f.username.value='alice';f.password.value=${JSON.stringify(password)};$('#auth-form').requestSubmit();}0`
    );
    await until('$("#username").textContent==="alice" && !$("#workspace").hidden');
    await idle();
    await run('scope("saved")');
    await check('nothing of the other account is visible', 'titles()===""');
  } finally {
    await writeFile(resolve(out, `result-${width}.json`), JSON.stringify({ width, checks }, null, 2));
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ id: 2147483647, method: 'Browser.close' }));
    socket?.close();
    child.kill();
    server.closeAllConnections();
    await new Promise(done => server.close(done));
  }
  console.log(JSON.stringify({ width, checks }));
}
await removeRunFolder(out);

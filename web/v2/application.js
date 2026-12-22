import { renderBoard, renderWeek } from './application-board.js';
import { applicationCells, renderApplicationTable, statusChannel, statusText } from './application-table.js';
import {
  dueLabel,
  filterApplications,
  openTrackingDialog,
  renderTrackerBar,
  sortApplications,
  stageBadge
} from './application-tracker.js';
import { readView as readDisplay, saveView } from './opportunity-view.js';
const $ = selector => document.querySelector(selector);
const el = (tag, text) => {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
};
const channels = {
  unknown: '待确认',
  employer: '官网',
  school: '学校',
  linkedin: 'LinkedIn',
  both: '官网 + 学校',
  'school-only': '仅学校'
};

export function submissionSummary(records = []) {
  if (!records.length) return '尚未记录实际提交';
  return records
    .map(row => {
      const source =
        row.source === 'school-portal'
          ? '学校 Portal 状态'
          : row.source === 'manual-confirmation'
            ? '本人确认已提交'
            : '已记录提交（来源待核实）';
      return `${channels[row.channel] || '渠道待确认'}：${row.date || '提交日期未知'}，${source}`;
    })
    .join('；');
}

export function localDate(date = new Date()) {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0')
  ].join('-');
}
// One line per submission: channel, date, the files sent and any receipt.
export function submissionLine(record) {
  return [
    channels[record.channel] || '渠道待确认',
    record.date || '提交日期未知',
    record.source === 'school-portal' ? '学校 Portal 状态' : null,
    record.resumeName ? '简历：' + record.resumeName : null,
    record.coverName ? '求职信：' + record.coverName : null,
    record.receipt || null
  ]
    .filter(Boolean)
    .join(' · ');
}
// Text handed to Claude (outside Career Queue) to tailor a resume and cover letter.
export function claudeBrief(job) {
  const lines = [`Company: ${job.company}`, `Position: ${job.title}`];
  if (job.location) lines.push(`Location: ${job.location}`);
  if (job.url) lines.push(`Posting: ${job.url}`);
  lines.push('', 'Job description:', job.jd?.trim() || '(not saved yet)');
  return lines.join('\n');
}
// The Clipboard API can be denied (permissions, embedded views); fall back to a selection copy.
export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return;
  } catch {}
  const box = document.createElement('textarea');
  box.value = text;
  box.readOnly = true;
  box.style.cssText = 'position:fixed;opacity:0';
  document.body.append(box);
  box.select();
  const copied = document.execCommand('copy');
  box.remove();
  if (!copied) throw new Error('浏览器不允许写入剪贴板，请手动复制岗位信息');
}
export function applicationWorkspace({
  api,
  action,
  jobDirty,
  chooseJob,
  downloadFile,
  readView = (_key, load) => load(() => true)
}) {
  let jobId = null,
    state = null,
    revision = 0,
    requestId = 0,
    schoolContext = null,
    recordWanted = false;
  let displayStorage;
  try {
    displayStorage = globalThis.localStorage;
  } catch {}
  let displayMode = readDisplay(displayStorage, 'applications');
  const displayControls = el('div', '');
  displayControls.className = 'view-switch';
  displayControls.setAttribute('role', 'group');
  displayControls.setAttribute('aria-label', '申请记录显示方式');
  const tableHost = el('div', ''),
    boardHost = el('div', ''),
    weekHost = el('section', ''),
    historyHost = el('div', '');
  tableHost.id = 'applications-table';
  boardHost.id = 'applications-board';
  boardHost.className = 'application-board';
  weekHost.id = 'applications-week';
  weekHost.className = 'week-agenda';
  weekHost.hidden = true;
  historyHost.id = 'applications-history';
  $('#applications-tab').append(tableHost, boardHost, historyHost);
  const displayButtons = [];
  const display = () => {
    $('#applications-list').hidden = displayMode !== 'cards';
    tableHost.hidden = displayMode !== 'table';
    boardHost.hidden = displayMode !== 'board';
    for (const [b, value] of displayButtons) b.setAttribute('aria-pressed', String(displayMode === value));
  };
  for (const [value, label] of [
    ['cards', '卡片'],
    ['table', '列表'],
    ['board', '看板']
  ]) {
    const b = el('button', label);
    b.type = 'button';
    b.addEventListener('click', () => {
      displayMode = value;
      saveView(displayStorage, 'applications', value);
      display();
    });
    displayButtons.push([b, value]);
    displayControls.append(b);
  }
  $('#applications-tab').insertBefore(displayControls, $('#applications-list'));
  const trackerHost = el('div', '');
  trackerHost.id = 'applications-tracker';
  trackerHost.className = 'tracking-bar';
  $('#applications-tab').insertBefore(trackerHost, displayControls);
  $('#applications-tab').insertBefore(weekHost, trackerHost);
  let allRows = [],
    allWithdrawn = [],
    trackerState = { group: 'all', query: '' };
  display();
  const dirty = new Set();
  const confirmation = $('#confirmation-form');
  for (const id of ['confirmation-form', 'channel-form']) $(`#${id}`).addEventListener('input', () => dirty.add(id));
  let confirmationRequestId = crypto.randomUUID();
  confirmation.addEventListener('input', () => {
    confirmationRequestId = crypto.randomUUID();
  });
  // Picking a file only fills in its name; the file itself is never read or uploaded.
  for (const picker of document.querySelectorAll('[data-fills]'))
    picker.addEventListener('change', () => {
      const name = picker.files[0]?.name;
      if (name) confirmation.elements[picker.dataset.fills].value = name;
      picker.value = '';
      dirty.add('confirmation-form');
    });
  // The form is disabled until the posting's records load, so an early request waits for refresh().
  function openRecord() {
    recordWanted = !state;
    $('#record-details').open = true;
    $('#record-details').scrollIntoView({ block: 'start' });
    if (state) confirmation.elements.channel.focus({ preventScroll: true });
  }
  $('#open-record').addEventListener('click', openRecord);
  function reset(id) {
    recordWanted = false;
    revision++;
    jobId = id;
    state = null;
    schoolContext = null;
    dirty.clear();
    confirmation.reset();
    $('#channel-form').reset();
    confirmation.elements.date.value = localDate();
    for (const status of ['confirmation-status', 'copy-status', 'submission-school-context'])
      $('#' + status).textContent = '';
    $('#channel-details').open = $('#record-details').open = false;
    $('#application-panel').hidden = !id;
    $('#application-fields').disabled = true;
    $('#submission-history').replaceChildren();
    $('#application-status').textContent = id ? '正在读取投递记录…' : '';
    const captured = revision;
    if (id)
      refresh().catch(error => {
        if (revision === captured)
          $('#application-status').textContent = `投递记录读取失败：${error.message}。可点击刷新重试。`;
      });
  }
  async function refresh() {
    const captured = revision,
      request = ++requestId,
      target = jobId;
    if (!target) return;
    const [next, nextSchool] = await Promise.all([
      api(`/api/jobs/${target}/application`),
      api(`/api/jobs/${target}/school-context`)
    ]);
    if (captured !== revision || request !== requestId) return;
    const schoolChanged = state && schoolContext?.revision !== nextSchool?.revision;
    schoolContext = nextSchool;
    $('#submission-school-context').hidden = !schoolContext && !schoolChanged;
    $('#submission-school-context').textContent =
      `${schoolChanged ? '学校关联已变化，请重新核对。' : ''}${schoolContext ? `学校投递将对应 School ID ${schoolContext.schoolId}：${schoolContext.company} · ${schoolContext.title}` : ''}`;
    state = next;
    if (!dirty.has('channel-form')) $('#channel-form').elements.channel.value = state.channel;
    // A LinkedIn plan has one place to submit; preselect it.
    if (state.channel === 'linkedin' && !dirty.has('confirmation-form'))
      confirmation.elements.channel.value = 'linkedin';
    $('#channel-details').open = Boolean(schoolContext && state.channel === 'unknown');
    $('#application-status').textContent = submissionSummary(state.submissions);
    $('#application-fields').disabled = false;
    drawHistory();
    if (recordWanted) openRecord();
  }
  function drawHistory() {
    const host = $('#submission-history');
    host.replaceChildren();
    for (const record of state.submissions) {
      const row = el('section', '');
      row.className = 'submission-record';
      row.append(el('p', submissionLine(record)));
      if (record.materialId) row.append(el('small', '3.x 应用内准备的材料记录，只读。'));
      confirmationControls(row, jobId, record, schoolContext);
      host.append(row);
    }
    if (!state.submissions.length) host.append(el('p', '还没有投递记录。'));
  }
  $('#copy-for-claude').addEventListener('click', () =>
    action('#copy-status', async () => {
      if (!state) throw new Error('请稍候，岗位信息还在读取');
      if (jobDirty()) throw new Error('职位资料有未保存的修改，请先保存');
      await copyText(claudeBrief(state.job));
      $('#copy-status').textContent = state.job.jd.trim()
        ? '已复制公司、职位、链接和完整 JD，可直接粘贴给 Claude。'
        : '已复制公司、职位和链接；这个岗位还没有保存 JD，建议先在下方补充。';
    })
  );
  function confirmationControls(container, target, record, school) {
    if (record.materialId) return;
    const editor = document.createElement('details');
    editor.append(el('summary', record.withdrawn ? '重新确认已提交' : '更正 / 撤回误标'));
    const date = document.createElement('input');
    date.type = 'date';
    date.value = record.date || '';
    if (record.source === 'school-portal')
      editor.append(el('p', '日期可留空表示未知；观察时间和截止日期都不是提交日期。'));
    const receipt = document.createElement('input');
    receipt.value = record.receipt || '';
    receipt.maxLength = 500;
    const resumeName = document.createElement('input'),
      coverName = document.createElement('input');
    resumeName.value = record.resumeName || '';
    coverName.value = record.coverName || '';
    resumeName.maxLength = coverName.maxLength = 200;
    const reason = document.createElement('input');
    reason.maxLength = 500;
    reason.placeholder = '选填';
    for (const [text, input] of [
      ['实际提交日期（按本人所在地）', date],
      ['所用简历文件名', resumeName],
      ['所用求职信文件名', coverName],
      ['回执 / 备注', receipt],
      ['更改原因', reason]
    ]) {
      const label = el('label', text);
      label.append(input);
      editor.append(label);
    }
    const checked = document.createElement('input');
    checked.type = 'checkbox';
    const label = el(
      'label',
      record.withdrawn ? '我已核对并确认实际提交成功' : '我已核对本次更正；撤回仅取消本机误标，不撤销网站申请'
    );
    label.className = 'check';
    label.prepend(checked);
    editor.append(label);
    if (school) editor.append(el('p', '当前学校 ID：' + school.schoolId));
    const status = el('p', '');
    status.setAttribute('role', 'status');
    let requestId = crypto.randomUUID();
    editor.addEventListener('input', () => {
      requestId = crypto.randomUUID();
    });
    for (const [kind, text] of record.withdrawn
      ? [['restore', '确认实际提交，恢复记录']]
      : [
          ['correct', '保存更正'],
          ['withdraw', '撤回误标已提交']
        ]) {
      const button = el('button', text);
      button.type = 'button';
      button.addEventListener('click', () =>
        action(status, async () => {
          if (!checked.checked) throw new Error('请先核对并勾选本次操作确认');
          const value = {
            action: kind,
            revision: record.revision,
            confirmed: true,
            requestId,
            date: date.value,
            receipt: receipt.value,
            resumeName: resumeName.value,
            coverName: coverName.value,
            reason: reason.value,
            timezoneOffset: new Date().getTimezoneOffset(),
            schoolRevision: school?.revision ?? null
          };
          await api(`/api/jobs/${target}/submission-confirmations/${record.id}/changes`, { method: 'POST', value });
          await records();
          if (jobId === target) await refresh();
          $('#applications-status').textContent =
            kind === 'withdraw'
              ? '已撤回误标；历史保留，可在已撤回历史中重新确认。'
              : kind === 'restore'
                ? '已重新确认实际提交并恢复记录，未新增副本。'
                : '更正已记录，原内容及原因保留在变更历史中。';
        })
      );
      editor.append(button);
    }
    editor.append(status);
    container.append(editor);
    if (record.corrections?.length) {
      const history = document.createElement('details');
      history.append(el('summary', '变更历史 · ' + record.corrections.length));
      for (const change of record.corrections)
        history.append(
          el(
            'p',
            `${{ correct: '更正', withdraw: '撤回', restore: '重新确认' }[change.action]} · ${change.before.date} → ${change.after.date} · ${change.reason} · ${new Date(change.created).toLocaleString()}`
          )
        );
      container.append(history);
    }
  }
  function records(force = true) {
    return readView('applications', readRecords, { force });
  }
  async function readRecords(current) {
    const [rows, withdrawn, notion] = await Promise.all([
      api('/api/applications'),
      api('/api/withdrawn-applications'),
      api('/api/applications/notion')
    ]);
    if (!current()) return;
    allRows = rows;
    allWithdrawn = withdrawn;
    notionState = notion;
    drawRecords();
  }
  function track(row) {
    openTrackingDialog(row, {
      api,
      action,
      localDate,
      onSaved: async (next, message) => {
        await records();
        const fresh = allRows.find(item => item.jobId === row.jobId) || next;
        track(fresh);
        $('#tracking-status').textContent = message;
      }
    });
  }
  let notionState = null;
  const notionSummary = state =>
    state.lastSynced
      ? `Notion 中已有 ${state.count} 条 · 上次同步 ${new Date(state.lastSynced).toLocaleString()}${state.autoSync ? ' · 每 10 分钟自动同步' : ''}`
      : '尚未同步到 Notion';
  function syncNotion() {
    action('#tracking-export-status', async () => {
      $('#tracking-export-status').textContent = '正在同步到 Notion…';
      const result = await api('/api/applications/notion', { method: 'POST', value: {} });
      notionState = { ...notionState, ...result };
      const failed = result.failed.length
        ? `；${result.failed.length} 条失败：${result.failed.map(row => row.company + ' · ' + row.message).join('；')}`
        : '';
      $('#tracking-export-status').textContent =
        `已同步到 Notion：新增 ${result.created}，更新 ${result.updated}，未变 ${result.unchanged}${result.archived ? `，移入回收站 ${result.archived}` : ''}${failed}。`;
    });
  }
  // Board drag: record the new stage as of today; the timeline keeps it and it can be undone there.
  function moveStage(row, stage) {
    action('#tracking-export-status', async () => {
      await api(`/api/jobs/${row.jobId}/stage-events`, {
        method: 'POST',
        value: {
          stage,
          date: localDate(),
          note: '',
          requestId: crypto.randomUUID(),
          timezoneOffset: new Date().getTimezoneOffset()
        }
      });
      await records();
      $('#tracking-export-status').textContent = `已记录：${row.company} · ${row.title} 进入新阶段。`;
    });
  }
  function exportRecords() {
    action('#tracking-export-status', async () => {
      await downloadFile({ path: '/api/applications/export.xlsx', name: '申请记录.xlsx' });
      $('#tracking-export-status').textContent = '已导出 Excel：申请记录与进展时间线两张表。';
    });
  }
  // Typing in the search box only redraws the lists, so the box keeps focus.
  function drawRecords({ bar = true } = {}) {
    const today = localDate(),
      rows = sortApplications(filterApplications(allRows, trackerState, today)),
      withdrawn = allWithdrawn;
    if (bar)
      renderTrackerBar(trackerHost, allRows, trackerState, {
        today,
        onChange: (next, typing) => {
          trackerState = next;
          drawRecords({ bar: !typing });
        },
        onExport: exportRecords,
        // Shown to the administrator; without .env settings the click explains what to fill in.
        notion: notionState?.canSync
          ? { onSync: syncNotion, title: notionState.configured ? notionSummary(notionState) : 'Notion 尚未配置' }
          : null
      });
    $('#applications-list').replaceChildren();
    historyHost.replaceChildren();
    renderApplicationTable(tableHost, rows, chooseJob, { track, today, total: allRows.length });
    renderBoard(boardHost, rows, { today, track, onMove: moveStage });
    renderWeek(weekHost, allRows, { today, track });
    display();
    for (const channel of ['all']) {
      const group = document.createElement('section');
      const entries = rows;
      group.className = 'application-group';
      if (!entries.length) group.append(el('p', allRows.length ? '没有符合当前筛选的记录。' : '暂无记录'));
      for (const row of entries) {
        const card = el('article', '');
        card.className = 'recommendation-card application-record-card';
        card.dataset.jobId = row.jobId;
        card.dataset.channel = channel;
        const data = applicationCells(row),
          company = el('p', data.company),
          heading = el('h3', data.title),
          source = el('span', data.source);
        company.className = 'application-card-company';
        heading.title = data.title;
        source.className = 'application-source-badge';
        source.dataset.source = data.source === '学校' ? 'school' : 'external';
        card.append(company, heading, source);
        const progress = el('div', '');
        progress.className = 'application-card-progress';
        progress.append(stageBadge(row, today));
        if (data.appliedDate) progress.append(el('span', '申请于 ' + data.appliedDate));
        if (data.place) progress.append(el('span', data.place));
        card.append(progress);
        if (row.tracking?.nextStep || row.tracking?.due) {
          const next = el(
            'p',
            [row.tracking.nextStep, row.tracking.due && '截止 ' + dueLabel(row.tracking.due)]
              .filter(Boolean)
              .join(' · ')
          );
          next.className = 'application-card-next';
          card.append(next);
        }
        const summary = el('div', '');
        summary.className = 'application-card-status';
        for (const value of data.status) {
          const line = el('div', ''),
            badge = el('span', statusText(value)),
            matched = data.dates.find(d => d.label === statusChannel(value)),
            stamp = el('span', matched?.date || '—');
          badge.className = 'application-status-badge';
          badge.dataset.state = value.endsWith('已提交') ? 'submitted' : 'pending';
          stamp.className =
            matched?.date && matched.date !== '—' ? 'application-date-value' : 'application-date-unknown';
          if (stamp.textContent === '—') stamp.setAttribute('aria-label', '申请日期未知或尚未提交');
          line.append(badge, stamp);
          summary.append(line);
        }
        card.append(summary);
        const recordDetails = document.createElement('details');
        recordDetails.className = 'application-record-details';
        recordDetails.append(el('summary', '记录详情与更正'));
        if (data.source === '学校') {
          const progress = row.channelProgress;
          const overview = el('div', '');
          overview.className = 'channel-progress';
          overview.append(
            el('strong', progress.requirement),
            el('p', `学校 Portal：${progress.portal} · 官网：${progress.employer}`)
          );
          if (progress.missing.includes('employer'))
            overview.append(el('p', '尚需官网步骤：前往官网完成申请后，单独记录官网提交。'));
          if (progress.employer === '待确认')
            overview.append(el('p', '学校提交不代表官网已提交。请核对该岗位是否还需要官网申请。'));
          for (const quote of row.requirement.evidence) overview.append(el('p', '原文依据：' + quote));
          const label = el('label', '核对申请途径'),
            choice = document.createElement('select');
          for (const [value, text] of [
            ['unknown', '待确认'],
            ['both', '学校 Portal + 官网'],
            ['school-only', '仅学校 Portal']
          ])
            choice.append(new Option(text, value));
          choice.value = ['both', 'school-only'].includes(row.channel) ? row.channel : 'unknown';
          label.append(choice);
          overview.append(label);
          const save = el('button', '保存核对结果'),
            status = el('p', '');
          save.type = 'button';
          status.setAttribute('role', 'status');
          save.addEventListener('click', () =>
            action(status, async () => {
              await api(`/api/jobs/${row.jobId}/channel`, { method: 'PUT', value: { channel: choice.value } });
              await records();
              if (jobId === row.jobId) await refresh();
            })
          );
          overview.append(save, status);
          recordDetails.append(overview);
        }
        for (const record of row.submissions) {
          recordDetails.append(el('p', submissionLine(record)));
          for (const evidence of record.portalEvidence || [])
            recordDetails.append(
              el(
                'p',
                `学校 ID ${evidence.schoolId} · 首次观察 ${new Date(evidence.firstObserved).toLocaleString()}（非提交日期）`
              )
            );
          confirmationControls(recordDetails, row.jobId, record, row.schoolContext);
        }
        const button = el('button', '详情');
        button.type = 'button';
        button.className = 'application-detail-button';
        button.setAttribute('aria-label', '查看 ' + data.company + ' · ' + data.title + ' 的申请详情');
        button.addEventListener('click', () => chooseJob(row.jobId));
        const trackButton = el('button', '跟进');
        trackButton.type = 'button';
        trackButton.className = 'application-track-button';
        trackButton.setAttribute('aria-label', '记录 ' + data.company + ' · ' + data.title + ' 的进展');
        trackButton.addEventListener('click', () => track(row));
        const buttons = el('div', '');
        buttons.className = 'application-card-actions';
        buttons.append(trackButton, button);
        card.append(recordDetails, buttons);
        group.append(card);
      }
      $('#applications-list').append(group);
    }
    if (!allRows.length)
      $('#applications-list').append(el('p', '尚无投递记录。在外部投递后，到岗位详情里点「记录已投递」即可加入。'));
    if (withdrawn.length) {
      const history = document.createElement('details');
      history.append(el('summary', '已撤回历史（不计为已申请）'));
      for (const row of withdrawn)
        for (const record of row.withdrawn) {
          const card = el('article', '');
          card.className = 'recommendation-card';
          card.append(
            el('h3', row.company + ' · ' + row.title),
            el('p', `${channels[record.channel]} · 原记录日期 ${record.date || '提交日期未知'} · 已撤回`)
          );
          confirmationControls(card, row.jobId, record, row.schoolContext);
          history.append(card);
        }
      historyHost.append(history);
    }
  }
  async function afterSave(message) {
    try {
      await refresh();
      await records();
      $('#application-status').textContent = message;
    } catch {
      $('#application-status').textContent = `${message}；列表刷新失败，请点击“刷新”，无需重复保存。`;
    }
  }
  $('#application-reload').addEventListener('click', () =>
    action('#application-status', async () => {
      await refresh();
      await records();
    })
  );
  $('#channel-form').addEventListener('submit', event => {
    event.preventDefault();
    action('#application-status', async () => {
      await api(`/api/jobs/${jobId}/channel`, {
        method: 'PUT',
        value: { channel: event.target.elements.channel.value }
      });
      dirty.delete('channel-form');
      await afterSave('申请途径已保存；投递历史保留');
    });
  });
  confirmation.addEventListener('submit', event => {
    event.preventDefault();
    action('#confirmation-status', async () => {
      const form = event.target;
      const value = {
        channel: form.elements.channel.value,
        date: form.elements.date.value,
        resumeName: form.elements.resumeName.value.trim(),
        coverName: form.elements.coverName.value.trim(),
        receipt: form.elements.receipt.value,
        confirmed: true,
        source: 'manual-confirmation',
        timezoneOffset: new Date().getTimezoneOffset(),
        requestId: confirmationRequestId
      };
      if (value.channel === 'school') value.schoolRevision = schoolContext?.revision ?? null;
      await api(`/api/jobs/${jobId}/submission-confirmation`, { method: 'POST', value });
      dirty.delete('confirmation-form');
      form.reset();
      form.elements.date.value = localDate();
      confirmationRequestId = crypto.randomUUID();
      await afterSave('已记录投递，并加入申请记录。');
      $('#confirmation-status').textContent = '已加入申请记录。';
    });
  });
  return {
    reset,
    refresh,
    records,
    openRecord,
    dirty: () => dirty.size > 0,
    clear: () => {
      reset(null);
      $('#applications-status').textContent = '';
      $('#applications-list').replaceChildren();
      tableHost.replaceChildren();
      historyHost.replaceChildren();
    }
  };
}

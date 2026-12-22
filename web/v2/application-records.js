import { applicationCells, renderApplicationTable, statusChannel, statusText } from './application-table.js';
import { renderBoard, renderWeek } from './application-board.js';
import {
  dueLabel,
  filterApplications,
  openTrackingDialog,
  renderTrackerBar,
  sortApplications,
  stageBadge
} from './application-tracker.js';
import { $, node as el } from './dom.js';
import { readView as readDisplay, saveView } from './opportunity-view.js';
import { action, api, readView } from './session.js';
import { submissionEditor } from './submission-editor.js';
import { channels, localDate, submissionLine } from './submission-text.js';

// How far each channel of a posting is, with the date it was submitted.
function channelStatus(data) {
  const summary = el('div', '');
  summary.className = 'application-card-status';
  for (const value of data.status) {
    const line = el('div', ''),
      badge = el('span', statusText(value)),
      matched = data.dates.find(d => d.label === statusChannel(value)),
      stamp = el('span', matched?.date || '—');
    badge.className = 'application-status-badge';
    badge.dataset.state = value.endsWith('已提交') ? 'submitted' : 'pending';
    stamp.className = matched?.date && matched.date !== '—' ? 'application-date-value' : 'application-date-unknown';
    if (stamp.textContent === '—') stamp.setAttribute('aria-label', '申请日期未知或尚未提交');
    line.append(badge, stamp);
    summary.append(line);
  }
  return summary;
}

// 申请记录: every submitted posting as cards, table or board, with follow-up, Excel and Notion.
// submissionChanged(jobId) lets the posting page update when it shows the same posting.
export function applicationRecords({ chooseJob, downloadFile, submissionChanged }) {
  let allRows = [],
    allWithdrawn = [],
    notionState = null,
    trackerState = { group: 'all', query: '' };
  // ---- Layout: this week, filters, view switch, then the chosen view ----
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
  display();

  // ---- Reading ----
  function load(force = true) {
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
    draw();
  }
  // After a submission changed here: reload this list and the posting page.
  async function changed(jobId, message) {
    await load();
    await submissionChanged(jobId);
    if (message) $('#applications-status').textContent = message;
  }
  const edit = (container, row, record) =>
    submissionEditor(container, {
      jobId: row.jobId,
      record,
      school: row.schoolContext,
      changed: message => changed(row.jobId, message)
    });

  // ---- Follow-up, Notion and Excel ----
  function track(row) {
    openTrackingDialog(row, {
      api,
      action,
      localDate,
      onSaved: async (next, message) => {
        await load();
        const fresh = allRows.find(item => item.jobId === row.jobId) || next;
        track(fresh);
        $('#tracking-status').textContent = message;
      }
    });
  }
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
      await load();
      $('#tracking-export-status').textContent = `已记录：${row.company} · ${row.title} 进入新阶段。`;
    });
  }
  function exportRecords() {
    action('#tracking-export-status', async () => {
      await downloadFile({ path: '/api/applications/export.xlsx', name: '申请记录.xlsx' });
      $('#tracking-export-status').textContent = '已导出 Excel：申请记录与进展时间线两张表。';
    });
  }

  // ---- Drawing ----
  // A school posting may need two submissions; the person confirms which.
  function schoolRoute(row) {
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
        await changed(row.jobId);
      })
    );
    overview.append(save, status);
    return overview;
  }
  function recordCard(row, today) {
    const card = el('article', '');
    card.className = 'recommendation-card application-record-card';
    card.dataset.jobId = row.jobId;
    card.dataset.channel = 'all';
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
        [row.tracking.nextStep, row.tracking.due && '截止 ' + dueLabel(row.tracking.due)].filter(Boolean).join(' · ')
      );
      next.className = 'application-card-next';
      card.append(next);
    }
    card.append(channelStatus(data));
    const recordDetails = document.createElement('details');
    recordDetails.className = 'application-record-details';
    recordDetails.append(el('summary', '记录详情与更正'));
    if (data.source === '学校') recordDetails.append(schoolRoute(row));
    for (const record of row.submissions) {
      recordDetails.append(el('p', submissionLine(record)));
      for (const evidence of record.portalEvidence || [])
        recordDetails.append(
          el(
            'p',
            `学校 ID ${evidence.schoolId} · 首次观察 ${new Date(evidence.firstObserved).toLocaleString()}（非提交日期）`
          )
        );
      edit(recordDetails, row, record);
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
    return card;
  }
  // Typing in the search box only redraws the lists, so the box keeps focus.
  function draw({ bar = true } = {}) {
    const today = localDate(),
      rows = sortApplications(filterApplications(allRows, trackerState, today)),
      withdrawn = allWithdrawn;
    if (bar)
      renderTrackerBar(trackerHost, allRows, trackerState, {
        today,
        onChange: (next, typing) => {
          trackerState = next;
          draw({ bar: !typing });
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
    const group = document.createElement('section');
    group.className = 'application-group';
    if (!rows.length) group.append(el('p', allRows.length ? '没有符合当前筛选的记录。' : '暂无记录'));
    for (const row of rows) group.append(recordCard(row, today));
    $('#applications-list').append(group);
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
          edit(card, row, record);
          history.append(card);
        }
      historyHost.append(history);
    }
  }
  return {
    load,
    changed,
    clear() {
      allRows = [];
      allWithdrawn = [];
      $('#applications-status').textContent = '';
      for (const host of [$('#applications-list'), tableHost, historyHost]) host.replaceChildren();
    }
  };
}

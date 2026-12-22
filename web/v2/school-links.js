import { $, node } from './dom.js';
import { channelLabel } from './requirements.js';
import { safeHref } from './safe-url.js';
import { rowChanges, rowLabels, schoolFacts } from './school-parts.js';
import { action, api } from './session.js';

const actionNames = { link: '建立关联', update: '更新学校资料', unlink: '解除关联', relink: '改绑职位' };

// Saved links between school postings and postings: the list, one editor at a time, and the history.
// changed() reloads every school page after a link was edited.
export function schoolLinks({ openButton, changed }) {
  let records = [],
    maintenance = null;
  function snapshot(value) {
    const box = node('div', '');
    if (!value) {
      box.append(node('p', '无关联'));
      return box;
    }
    box.append(
      node('p', `学校 ID ${value.schoolId} → ${value.job?.company || ''} · ${value.job?.title || value.jobId}`)
    );
    for (const [key, label] of Object.entries(rowLabels))
      box.append(node('p', `${label}：${value.row[key] || '未提供'}`));
    return box;
  }
  function closeMaintenance() {
    maintenance = null;
    $('#school-maintenance').replaceChildren();
    $('#school-maintenance').hidden = true;
  }
  function maintenanceButton(record, proposed) {
    const button = node('button', proposed ? '核对并更新学校资料' : `维护学校关联 ${record.schoolId}`);
    button.type = 'button';
    button.addEventListener('click', () =>
      action('#school-status', async () => {
        if (maintenance) {
          $('#school-status').textContent = '请先保存或取消当前学校维护草稿。';
          $('#school-maintenance').scrollIntoView({ block: 'start' });
          return;
        }
        await openEditor(record, proposed, button);
      })
    );
    return button;
  }
  async function openEditor(record, proposed, button) {
    const jobs = await api('/api/jobs');
    const panel = $('#school-maintenance'),
      editor = document.createElement('form'),
      fields = node('div', ''),
      comparison = node('div', '');
    panel.replaceChildren(
      node('h3', `维护学校 ID ${record.schoolId}`),
      node('p', '学校提交锁定只针对此 School ID；官网提交及其他申请历史始终保留原位。'),
      editor
    );
    const operationLabel = node('label', '维护操作'),
      operation = document.createElement('select');
    operation.name = 'action';
    for (const [value, label] of Object.entries(actionNames).filter(([key]) => key !== 'link'))
      operation.append(new Option(label, value));
    operationLabel.append(operation);
    editor.append(operationLabel, fields);
    if (record.locked)
      editor.append(node('p', '此 School ID 已有学校实际提交记录，解除和改绑将被阻止；来源资料仍可更新。'));
    for (const [key, label] of Object.entries(rowLabels)) {
      const wrapper = node('label', label),
        input = document.createElement('input');
      input.name = key;
      input.maxLength = ['url', 'externalUrl'].includes(key) ? 2000 : key === 'deadlineText' ? 100 : 200;
      input.value = proposed?.[key] || record.row[key] || '';
      wrapper.append(input);
      fields.append(wrapper);
    }
    const targetLabel = node('label', '改绑到已保存职位'),
      target = document.createElement('select');
    target.name = 'targetJobId';
    target.append(new Option('请选择已核对的职位', ''));
    for (const job of jobs.filter(job => job.id !== record.jobId))
      target.append(new Option(`${job.company} · ${job.title}`, job.id));
    targetLabel.append(target);
    targetLabel.hidden = true;
    const reasonLabel = node('label', '维护原因'),
      reason = document.createElement('textarea');
    reason.name = 'reason';
    reason.required = true;
    reason.maxLength = 500;
    reasonLabel.append(reason);
    const previewButton = node('button', '预览维护差异');
    previewButton.type = 'button';
    const confirmLabel = node('label', ''),
      confirmed = document.createElement('input');
    confirmed.type = 'checkbox';
    confirmed.required = true;
    confirmed.name = 'confirmed';
    confirmLabel.className = 'check';
    confirmLabel.append(confirmed, node('span', '我已核对前后差异，确认仅维护学校关联'));
    const save = node('button', '确认保存学校维护'),
      cancel = node('button', '取消学校维护');
    cancel.type = 'button';
    save.hidden = true;
    confirmLabel.hidden = true;
    editor.append(targetLabel, reasonLabel, previewButton, comparison, confirmLabel, save, cancel);
    const draft = { record, requestId: crypto.randomUUID(), plan: null };
    maintenance = draft;
    const input = () => ({
      action: operation.value,
      revision: record.revision,
      targetJobId: target.value,
      row: Object.fromEntries(Object.keys(rowLabels).map(key => [key, editor.elements[key].value]))
    });
    editor.addEventListener('input', event => {
      if (event.target === confirmed) return;
      draft.plan = null;
      draft.requestId = crypto.randomUUID();
      comparison.replaceChildren();
      confirmed.checked = false;
      save.hidden = true;
      confirmLabel.hidden = true;
    });
    operation.addEventListener('change', () => {
      fields.hidden = operation.value !== 'update';
      targetLabel.hidden = operation.value !== 'relink';
    });
    previewButton.addEventListener('click', () =>
      action('#school-status', async () => {
        draft.plan = await api(`/api/school/${record.schoolId}/change-preview`, { method: 'POST', value: input() });
        const { before, after } = draft.plan;
        comparison.replaceChildren(node('h4', '本次变更'));
        if (!after)
          comparison.append(
            node(
              'p',
              `解除学校 ID ${record.schoolId} 与 ${before.job.company} · ${before.job.title} 的关联。职位与所有申请记录保留。`
            )
          );
        else if (before.jobId !== after.jobId)
          comparison.append(
            node('p', `原职位：${before.job.company} · ${before.job.title}`),
            node('p', `改绑到：${after.job.company} · ${after.job.title}。不迁移申请记录。`)
          );
        else comparison.append(...rowChanges(before.row, after.row));
        const full = node('details', '');
        full.append(
          node('summary', '完整前后资料'),
          node('h4', '修改前'),
          snapshot(before),
          node('h4', '修改后'),
          snapshot(after)
        );
        comparison.append(full);
        confirmed.checked = false;
        save.hidden = false;
        confirmLabel.hidden = false;
        $('#school-status').textContent = '差异已预览，尚未保存。';
      })
    );
    cancel.addEventListener('click', () => {
      closeMaintenance();
      (button.isConnected ? button : $('#school-reload')).focus();
      $('#school-status').textContent = '已取消维护。';
    });
    editor.addEventListener('submit', event => {
      event.preventDefault();
      action('#school-status', async () => {
        if (!draft.plan || maintenance !== draft) throw new Error('请先预览当前差异');
        await api(`/api/school/${record.schoolId}/changes`, {
          method: 'POST',
          value: {
            ...input(),
            fingerprint: draft.plan.fingerprint,
            reason: reason.value,
            confirmed: confirmed.checked,
            requestId: draft.requestId
          }
        });
        closeMaintenance();
        try {
          await changed();
          $('#school-reload').focus();
          $('#school-status').textContent = '学校维护已保存并记录历史；官网及提交记录未移动或修改。';
        } catch {
          $('#school-status').textContent = '维护已保存，但列表读取失败；请刷新关联，无需重复保存。';
        }
      });
    });
    panel.hidden = false;
    panel.scrollIntoView({ block: 'start' });
    operation.focus();
    $('#school-status').textContent = '维护草稿已打开。';
  }
  function drawHistory(history) {
    const container = $('#school-history');
    container.replaceChildren();
    // One line per event; expanding shows the reason and only the fields that changed.
    const jobLabel = value =>
      value?.job
        ? `${value.job.company} · ${value.job.title}`
        : value?.row
          ? `${value.row.company} · ${value.row.title}`
          : '';
    for (const event of history.events.slice().reverse()) {
      const detail = node('details', ''),
        target = jobLabel(event.after) || jobLabel(event.before);
      detail.append(
        node(
          'summary',
          `${event.schoolId} · ${actionNames[event.action]}${target ? ' · ' + target : ''} · ${new Date(event.created).toLocaleString()}`
        ),
        node('p', `原因：${event.reason}`)
      );
      if (event.action === 'relink') detail.append(node('p', `${jobLabel(event.before)} → ${jobLabel(event.after)}`));
      if (event.before && event.after) detail.append(...rowChanges(event.before.row, event.after.row));
      container.append(detail);
    }
    // Sources still attached to a saved association are already shown above; keep only the ones that outlived theirs.
    for (const source of history.sources.filter(
      source => !records.some(record => record.schoolId === source.schoolId)
    )) {
      const basis =
        {
          submission: '记录学校实际提交时',
          'confirmed-association': '本人后来确认关联时',
          'existing-association': '升级时已有的关联',
          'channel-correction': '本人更正为学校渠道时',
          'school-portal': '学校 Portal 显示已提交时',
          'manual-confirmation': '本人确认提交时'
        }[source.basis] || '提交时';
      container.append(
        node(
          'p',
          `${source.schoolId} · 已保留提交关联资料 · ${source.row.company} · ${source.row.title} · ${basis}记录于 ${new Date(source.captured).toLocaleString()}`
        )
      );
    }
    if (!history.events.length && !history.sources.length)
      container.append(node('p', '尚无维护历史。已有旧关联会在首次维护时保留原值。'));
  }
  function drawRecords() {
    const pending = $('#school-record-filter').value === 'pending';
    const visible = records.filter(
      record =>
        !pending ||
        (record.required.includes('school') &&
          record.submissions.some(s => s.channel === 'employer') &&
          !record.submissions.some(s => s.channel === 'school'))
    );
    $('#school-records').replaceChildren();
    for (const record of visible) {
      const card = node('article', '');
      card.className = 'recommendation-card';
      if (record.eligibilityExclusion)
        card.append(
          node('p', '已按公民限制排除，保留历史 · ' + (record.eligibilityExclusion.evidence || []).join(' '))
        );
      card.append(node('small', record.status), node('h3', record.row.title), schoolFacts(record.row));
      card.append(node('p', `关联：${record.job.company} · ${record.job.title}`));
      for (const submission of record.submissions)
        card.append(node('p', `${channelLabel(submission.channel)}本人已记录提交 · ${submission.date || '日期未知'}`));
      card.append(openButton(record.jobId));
      card.append(maintenanceButton(record));
      if (safeHref(record.row.url)) {
        const link = node('a', '打开学校岗位 ↗');
        link.href = safeHref(record.row.url);
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        card.append(link);
      }
      $('#school-records').append(card);
    }
    if (!visible.length)
      $('#school-records').append(
        node(
          'p',
          pending
            ? '目前没有“官网已交、学校待补交”的记录。需先为岗位确认包含学校的申请渠道。'
            : '尚未保存学校关联。请粘贴学校列表后预览。'
        )
      );
  }
  $('#school-record-filter').addEventListener('change', drawRecords);
  return {
    maintenanceButton,
    show(rows, history) {
      records = rows;
      drawRecords();
      drawHistory(history);
    },
    summary: () =>
      `已读取 ${records.length} 条学校关联。${maintenance ? '维护草稿已保留；不会自动接受新的记录版本。' : ''}`,
    clear() {
      closeMaintenance();
      records = [];
      $('#school-record-filter').value = 'all';
      $('#school-records').replaceChildren();
      $('#school-history').replaceChildren();
    }
  };
}

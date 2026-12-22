import { $, node as el } from './dom.js';
import { action, api } from './session.js';
import { submissionEditor } from './submission-editor.js';
import { claudeBrief, copyText, localDate, submissionLine, submissionSummary } from './submission-text.js';

// The submission panel of the open posting: copy for Claude, record a submission, its history.
// recordsChanged() reloads 申请记录 after something was saved here; corrected(jobId, message) reloads both.
export function applicationWorkspace({ jobDirty, recordsChanged, corrected }) {
  let jobId = null,
    state = null,
    revision = 0,
    requestId = 0,
    schoolContext = null,
    recordWanted = false;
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
    const host = $('#submission-history'),
      target = jobId;
    host.replaceChildren();
    for (const record of state.submissions) {
      const row = el('section', '');
      row.className = 'submission-record';
      row.append(el('p', submissionLine(record)));
      if (record.materialId) row.append(el('small', '3.x 应用内准备的材料记录，只读。'));
      submissionEditor(row, { jobId, record, school: schoolContext, changed: message => corrected(target, message) });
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
  // The page may show another posting by the time a change is saved.
  async function refreshIf(target) {
    if (jobId === target) await refresh();
  }
  async function afterSave(message) {
    try {
      await refresh();
      await recordsChanged();
      $('#application-status').textContent = message;
    } catch {
      $('#application-status').textContent = `${message}；列表刷新失败，请点击“刷新”，无需重复保存。`;
    }
  }
  $('#application-reload').addEventListener('click', () =>
    action('#application-status', async () => {
      await refresh();
      await recordsChanged();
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
    refreshIf,
    openRecord,
    dirty: () => dirty.size > 0,
    clear: () => reset(null)
  };
}

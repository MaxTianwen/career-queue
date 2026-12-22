import { node as el } from './dom.js';
import { action, api } from './session.js';

const ACTIONS = {
  correct: ['保存更正', '更正已记录，原内容及原因保留在变更历史中。'],
  withdraw: ['撤回误标已提交', '已撤回误标；历史保留，可在已撤回历史中重新确认。'],
  restore: ['确认实际提交，恢复记录', '已重新确认实际提交并恢复记录，未新增副本。']
};
// Correct, withdraw or restore one submission, plus its change history.
// changed(message) runs after the change is saved.
export function submissionEditor(container, { jobId, record, school, changed }) {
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
  for (const kind of record.withdrawn ? ['restore'] : ['correct', 'withdraw']) {
    const [label, done] = ACTIONS[kind],
      button = el('button', label);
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
        await api(`/api/jobs/${jobId}/submission-confirmations/${record.id}/changes`, { method: 'POST', value });
        await changed(done);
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

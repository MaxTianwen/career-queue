import { $, node } from './dom.js';
import { schoolCompare } from './school-compare.js';
import { schoolLinks } from './school-links.js';
import { schoolList } from './school-list.js';
import { action, api, readView } from './session.js';

// 学校职位: the import form, and the list, comparison and links it feeds.
export function schoolWorkspace({ chooseJob, jobsChanged }) {
  const form = $('#school-paste-form');
  let listDraft = null,
    listRevision = 0,
    readRevision = 0;
  const list = schoolList({ chooseJob, jobsChanged });
  const links = schoolLinks({
    openButton,
    changed: async () => {
      compare.invalidate();
      await refresh();
      await refreshOpportunities();
      await jobsChanged();
    }
  });
  const compare = schoolCompare({
    openButton,
    maintenanceButton: links.maintenanceButton,
    sourceText: () => form.elements.text.value,
    saved: async () => {
      await refresh();
      await jobsChanged();
    }
  });
  function openButton(id) {
    const button = node('button', '打开已保存职位');
    button.type = 'button';
    button.addEventListener('click', () => action('#school-status', () => chooseJob(id)));
    return button;
  }

  // ---- Reading ----
  function showLinks(rows, history) {
    links.show(rows, history);
    $('#school-tab').hidden = !rows.length && !history.events.length && !history.sources.length && !compare.active();
  }
  async function refresh() {
    showLinks(...(await Promise.all([api('/api/school'), api('/api/school/history')])));
    $('#school-status').textContent = links.summary();
  }
  function refreshOpportunities(force = true) {
    return readView('school', readOpportunities, { force });
  }
  async function readOpportunities(current) {
    const revision = ++readRevision;
    const [rows, exclusions, linkRows, history] = await Promise.all([
      api('/api/school/opportunities'),
      api('/api/eligibility/exclusions'),
      api('/api/school'),
      api('/api/school/history')
    ]);
    if (!current() || revision !== readRevision) return;
    showLinks(linkRows, history);
    if (!rows.length) $('#school-import').open = true;
    list.show(rows, exclusions);
  }
  $('#school-jobs-reload').addEventListener('click', () => action('#school-jobs-status', refreshOpportunities));
  $('#school-reload').addEventListener('click', () => action('#school-status', refresh));

  // ---- Importing: paste, preview, confirm ----
  function cancelListPreview() {
    listRevision++;
    listDraft = null;
    $('#school-import-preview').hidden = true;
    $('#school-import-changes').replaceChildren();
    $('#school-import-summary').textContent = '';
  }
  form.elements.text.addEventListener('input', () => {
    if (listDraft) {
      cancelListPreview();
      $('#school-status').textContent = '原文已修改，请重新预览。';
    }
    if (compare.active()) {
      compare.invalidate();
      $('#school-status').textContent = '原文已修改，请重新预览后选择。';
    }
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    action('#school-status', async () => {
      const text = form.elements.text.value.trim();
      cancelListPreview();
      compare.invalidate();
      const revision = listRevision;
      const result = await api('/api/school/preview', { method: 'POST', value: { text } });
      if (revision !== listRevision || form.elements.text.value.trim() !== text) return;
      const plan = result.listImport;
      listDraft = { text, fingerprint: plan.fingerprint, requestId: crypto.randomUUID(), canConfirm: plan.canConfirm };
      const c = plan.counts;
      $('#school-import-summary').textContent =
        `新增 ${c.new} · 重复 ${c.unchanged} · 更新 ${c.updated} · 状态变化 ${c.statusChanged} · 将新增学校提交记录 ${c.schoolSubmissions}`;
      const labels = { new: '新增', unchanged: '重复，不新增职位', updated: '更新' },
        effects = {
          add_school: '将新增学校提交记录，实际日期留空',
          keep_school: '保留已有学校提交记录',
          preserve_withdrawn: '保留本地撤回，不恢复提交记录',
          none: '不新增或撤回提交记录'
        };
      $('#school-import-changes').replaceChildren(
        ...plan.changes.map(v =>
          node(
            'li',
            `${v.schoolId} · ${v.company} · ${v.title}：${labels[v.kind]}${v.statusChanged ? '；状态 ' + (v.beforeStatus || '未知') + ' → ' + (v.afterStatus || '未知') : ''}；${effects[v.submissionEffect]}`
          )
        ),
        ...result.errors.map(v => node('li', v))
      );
      $('#school-import-preview').hidden = false;
      $('#school-import-confirm').hidden = !plan.canConfirm;
      $('#school-status').textContent = plan.canConfirm
        ? '预览完成，尚未写入。请核对后确认，或取消返回编辑。'
        : '预览发现重复编号或无效行，尚未写入；请修改原文后重新预览。';
    });
  });
  $('#school-import-cancel').addEventListener('click', () => {
    cancelListPreview();
    $('#school-status').textContent = '已取消，未写入任何学校或申请记录。';
    form.elements.text.focus();
  });
  $('#school-import-confirm').addEventListener('click', () =>
    action('#school-status', async () => {
      const draft = listDraft;
      if (!draft?.canConfirm || form.elements.text.value.trim() !== draft.text) throw new Error('请重新预览当前原文');
      const updated = await api('/api/school/opportunities', {
        method: 'POST',
        value: { text: draft.text, fingerprint: draft.fingerprint, requestId: draft.requestId, confirmed: true }
      });
      if (listDraft !== draft) return;
      cancelListPreview();
      compare.show(updated.preview, draft.text);
      try {
        await refreshOpportunities();
        await refresh();
        await jobsChanged();
        $('#school-import').open = false;
        $('#school-status').textContent =
          `已确认导入 / 更新 ${updated.updated} 条；新增学校提交记录 ${updated.submissions.added} 条。`;
      } catch {
        $('#school-status').textContent = '导入已保存，但列表刷新失败；请刷新列表，无需重复导入。';
      }
    })
  );
  return {
    refreshOpportunities,
    clear: () => {
      cancelListPreview();
      readRevision++;
      $('#school-tab').hidden = true;
      $('#school-tab').open = $('#school-import').open = false;
      for (const part of [list, links, compare]) part.clear();
      form.reset();
    }
  };
}

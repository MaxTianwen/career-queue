import { $ } from './dom.js';
import { jdText } from './jd-text.js';
import { factsLabel } from './opportunity.js';
import { safeHref } from './safe-url.js';
import { action, api, session } from './session.js';
import { state } from './state.js';

// The job being prepared survives a reload. Storage can throw when site data is blocked;
// that only loses the reopen, so it is handled here once.
const draftMemo = {
  key: () => 'cq-draft-' + session.account.id,
  get() {
    try {
      return sessionStorage.getItem(this.key());
    } catch {
      return null;
    }
  },
  set(id) {
    try {
      sessionStorage.setItem(this.key(), id);
    } catch {}
  },
  clear() {
    try {
      sessionStorage.removeItem(this.key());
    } catch {}
  }
};

// 岗位详情: one saved posting, its editor and the way back to the list it was opened from.
// applications() gives the submission panel shown on the same page.
export function jobDetail({ applications, matchView, navigate, jobsChanged, schoolChanged }) {
  let returnTab = 'recommendations',
    returnPosition = 0,
    returnFocus = null;
  const form = $('#job-form'),
    fields = ['company', 'title', 'location', 'url', 'notes', 'jd'];
  function select(job, preserveApplication = false) {
    $('#job-detail').hidden = false;
    $('#job-edit-details').open = !job;
    $('#job-overview').hidden = !job;
    $('#job-jd').textContent = job?.jd || '还没有保存 JD。展开下方“修改职位资料”粘贴后才能打匹配分。';
    $('#selected-job-summary').textContent = job
      ? job.company + ' · ' + job.title + ' · ' + factsLabel(job)
      : '手动添加岗位';
    if (preserveApplication)
      applications()
        .refresh()
        .catch(error => {
          $('#application-status').textContent = `职位已保存；投递记录刷新失败：${error.message}`;
        });
    else applications().reset(job?.id ?? null);
    form.reset();
    for (const name of ['id', ...fields]) form.elements[name].value = job?.[name] ?? '';
    $('#job-mode').textContent = job?.schoolId ? '学校职位 · School ID ' + job.schoolId : job ? '已保存岗位' : '新职位';
    $('#back-school-jobs').hidden = !job?.schoolId;
    $('#job-status').textContent = '';
    $('#job-match').replaceChildren(...(job ? [matchView(job.match, job)] : []));
    $('#job-link').hidden = !job?.url;
    const jobHref = safeHref(job?.url);
    if (jobHref) $('#job-link').href = jobHref;
    else $('#job-link').removeAttribute('href');
  }
  function dirty() {
    const original = state.jobs.find(job => job.id === form.elements.id.value);
    return fields.some(name => form.elements[name].value !== (original?.[name] ?? ''));
  }
  function allowSwitch() {
    return (
      (!dirty() && !applications().dirty()) || window.confirm('这个职位或投递登记有未保存的内容。放弃修改并切换？')
    );
  }
  function open(job, from = 'recommendations', { record = false } = {}) {
    returnPosition = window.scrollY;
    returnFocus = document.activeElement;
    returnTab = from;
    draftMemo.set(job.id);
    navigate('jobs');
    select(job);
    if (record) return applications().openRecord();
    $('#job-detail').scrollIntoView({ block: 'start' });
    $('#selected-job-summary').focus();
  }
  $('#back-opportunities').addEventListener('click', () => {
    if (allowSwitch()) {
      draftMemo.clear();
      navigate(returnTab);
      window.scrollTo(0, returnPosition);
      if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
    }
  });
  $('#back-school-jobs').addEventListener('click', () => {
    navigate('school-jobs');
    schoolChanged();
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    action('#job-status', async () => {
      const id = form.elements.id.value;
      const value = Object.fromEntries(fields.map(name => [name, form.elements[name].value]));
      const saved = await api(id ? `/api/jobs/${id}` : '/api/jobs', { method: id ? 'PUT' : 'POST', value });
      state.jobs = [saved, ...state.jobs.filter(job => job.id !== saved.id)];
      jobsChanged();
      select(saved, Boolean(id));
      $('#job-status').textContent = '岗位已保存，尚未登记投递';
      draftMemo.set(saved.id);
    });
  });
  form.elements.jd.addEventListener('paste', event => {
    const pasted = event.clipboardData?.getData('text/plain') ?? '',
      clean = jdText(pasted);
    if (clean === pasted) return;
    event.preventDefault();
    event.target.setRangeText(clean, event.target.selectionStart, event.target.selectionEnd, 'end');
    event.target.dispatchEvent(new Event('input'));
    $('#job-status').textContent = '已去掉粘贴内容中的 HTML 标签；保存后重新计算匹配度';
  });
  form.elements.jd.addEventListener('input', () => {
    $('#job-status').textContent = 'JD 已修改；保存后重新计算匹配度';
  });
  $('#new-job').addEventListener('click', () => {
    if (allowSwitch()) {
      navigate('jobs');
      select(null);
      form.elements.company.focus();
    }
  });
  return {
    select,
    dirty,
    allowSwitch,
    open,
    selectedId: () => form.elements.id.value,
    // The posting left open before a page reload.
    draftId: () => draftMemo.get(),
    // Scores changed: redraw the match without touching unsaved edits.
    refreshMatch() {
      const current = state.jobs.find(job => job.id === form.elements.id.value);
      if (current) $('#job-match').replaceChildren(matchView(current.match, current));
    },
    clear() {
      $('#job-match').replaceChildren();
      $('#job-link').hidden = true;
      $('#job-link').removeAttribute('href');
    }
  };
}

import { accountPages } from './account.js';
import { applicationWorkspace } from './application.js';
import { applicationRecords } from './application-records.js';
import { discoveryList } from './discovery.js';
import { $ } from './dom.js';
import { jobDetail } from './job-detail.js';
import { matchViews } from './match.js';
import { renderOnboarding } from './onboarding.js';
import { returnGuard, viewNavigation } from './page-stability.js';
import { resumeWorkspace } from './resume.js';
import { schoolWorkspace } from './school.js';
import { action, api, backgroundRead, onSessionEnd, readView, session, setBusy, viewReads } from './session.js';
import { state } from './state.js';

// Starts the workspace and connects the pages. Each page lives in its own module and only knows the
// callbacks it is given here.

// ---- Pages ----
const matchView = matchViews({ changed: assessmentChanged });
const resume = resumeWorkspace({
  changed: assessmentChanged,
  baselineKnown: baseline => drawOnboarding({ baseline }),
  endSession: leave
});
const detail = jobDetail({
  applications: () => applications,
  matchView,
  navigate: tab,
  jobsChanged,
  schoolChanged: () => action('#school-jobs-status', school.refreshOpportunities)
});
const discovery = discoveryList({
  detail,
  matchView,
  jobsChanged,
  loaded: catalogue => drawOnboarding({ catalogue, prepared: state.jobs.length > 0 })
});
const applications = applicationWorkspace({
  jobDirty: detail.dirty,
  recordsChanged: () => records.load(),
  corrected: (jobId, message) => records.changed(jobId, message)
});
const records = applicationRecords({
  downloadFile: resume.download,
  submissionChanged: applications.refreshIf,
  chooseJob: id => {
    const job = state.jobs.find(job => job.id === id);
    if (job && detail.allowSwitch()) detail.open(job, 'applications');
  }
});
const school = schoolWorkspace({
  jobsChanged: async () => {
    state.jobs = await api('/api/jobs');
    jobsChanged();
    await discovery.load();
  },
  chooseJob: async id => {
    if (!detail.allowSwitch()) return;
    const job = await api(`/api/jobs/${id}`);
    state.jobs = [job, ...state.jobs.filter(row => row.id !== id)];
    jobsChanged();
    detail.open(job, 'school-jobs');
  }
});
const channel = new BroadcastChannel('career-queue-v2-account');
const accounts = accountPages({
  signedIn: enter,
  signOut: leave,
  announce: () => channel.postMessage('changed')
});

// ---- Changes that touch several pages ----
// The saved postings changed: update the checklist and the one list that shows them.
function jobsChanged() {
  drawOnboarding({ prepared: state.jobs.length > 0 });
  discovery.draw();
}
// A different resume is used for scoring: every score on screen is out of date.
async function assessmentChanged() {
  await resume.refresh();
  state.jobs = await api('/api/jobs');
  jobsChanged();
  detail.refreshMatch();
  await discovery.load();
  await applications.refresh();
  await records.load();
}
// Drawn once all three facts are known, so a half-loaded page never flashes the checklist.
const onboardingState = {};
function drawOnboarding(update) {
  Object.assign(onboardingState, update);
  if (!['baseline', 'catalogue', 'prepared'].every(key => key in onboardingState)) return;
  let storage;
  try {
    storage = globalThis.localStorage;
  } catch {}
  renderOnboarding($('#onboarding'), onboardingState, {
    storage,
    actions: {
      baseline: () => document.dispatchEvent(new CustomEvent('cq:open-baseline')),
      catalogue: () => $('#refresh-sources').click()
    }
  });
}

// ---- Navigation ----
function tab(name) {
  navigation.visit(name === 'school' ? 'school-jobs' : name);
}
function renderTab(name) {
  if (name === 'school') name = 'school-jobs';
  const labels = {
    recommendations: ['发现机会', '筛选适合你的机会，复制给 Claude 定制材料。'],
    'school-jobs': ['学校职位', '导入学校列表，与官网申请分开跟进。'],
    applications: ['申请记录', '只记录真实提交；误标可以撤回。'],
    files: ['我的文件', '基准简历与存档的原文件。'],
    jobs: ['岗位详情', '看 JD 和匹配分，复制给 Claude 定制材料；投递后在这里登记。'],
    security: ['账号设置', '管理本机账号。']
  };
  document.body.dataset.view = name;
  $('#view-title').textContent = labels[name]?.[0] || '工作区';
  $('#view-subtitle').textContent = labels[name]?.[1] || '';
  $('#job-detail').hidden = name !== 'jobs';
  if (name !== 'security') $('#password-form').reset();
  $('#resume-review').hidden = name !== 'files' || !resume.reviewing();
  for (const item of ['jobs', 'files', 'recommendations', 'applications', 'school', 'school-jobs', 'security']) {
    if (item !== 'school') $(`#${item}-tab`).hidden = item !== name;
    const button = $(`[data-tab="${item}"]`);
    if (item === name) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
}
function readTab(name) {
  if (name === 'recommendations') void backgroundRead('#recommendation-status', () => discovery.load(false));
  if (name === 'school-jobs') void backgroundRead('#school-jobs-status', () => school.refreshOpportunities(false));
  if (name === 'applications') void backgroundRead('#applications-status', () => records.load(false));
}
const navigation = viewNavigation({
  render: renderTab,
  read: readTab,
  restore: name => $(name === 'jobs' ? '#selected-job-summary' : '#view-title').focus({ preventScroll: true }),
  views: ['recommendations', 'school-jobs', 'applications', 'files', 'jobs', 'security']
});
for (const button of document.querySelectorAll('[data-tab]'))
  button.addEventListener('click', () => {
    tab(button.dataset.tab);
    readTab(button.dataset.tab);
  });
// "去设置基准简历" on a card: open 我的文件 with the baseline settings expanded.
document.addEventListener('cq:open-baseline', () => {
  $('[data-tab=files]').click();
  resume.openBaseline();
});

// ---- Signing in and out ----
let expiryTimer;
onSessionEnd(leave);
// Removes everything private from the page.
function leave(message = '') {
  viewReads.invalidate();
  navigation.reset();
  document.body.classList.remove('session-check', 'signed-in');
  $('#workspace').inert = false;
  sessionReturn.stop();
  clearTimeout(expiryTimer);
  session.epoch++;
  Object.assign(session, { account: null, csrf: '' });
  Object.assign(state, { jobs: [], recommendations: [] });
  for (const page of [discovery, applications, records, school, resume, detail]) page.clear();
  for (const key of Object.keys(onboardingState)) delete onboardingState[key];
  $('#onboarding').hidden = true;
  $('#workspace').hidden = true;
  $('#account').hidden = true;
  $('#auth').hidden = false;
  $('#username').textContent = '';
  for (const form of document.forms) form.reset();
  for (const field of document.querySelectorAll('.opportunity-filters input,.opportunity-filters select')) {
    if (field.type === 'checkbox') field.checked = false;
    else field.value = field.dataset.defaultValue || '';
  }
  for (const status of document.querySelectorAll('[role=status]')) status.textContent = '';
  accounts.clear();
  $('#notice').textContent = message;
}
async function enter(result) {
  Object.assign(session, { account: result.user, csrf: result.csrf });
  clearTimeout(expiryTimer);
  expiryTimer = setTimeout(() => leave('会话已过期，请重新登录。'), Math.max(0, result.expires - Date.now()));
  const captured = session.epoch;
  detail.select(null);
  $('#username').textContent = session.account.username + (session.account.role === 'admin' ? ' · 管理员' : '');
  $('#admin-panel').hidden = session.account.role !== 'admin';
  $('#auth-form').reset();
  $('#auth').hidden = true;
  $('#workspace').hidden = false;
  $('#account').hidden = false;
  $('#notice').textContent = '';
  document.body.classList.add('signed-in');
  tab('recommendations');
  void resume.showBindings();
  void backgroundRead('#notice', () =>
    readView('basics', async current => {
      const admin = session.account.role === 'admin';
      const [rows, files, activeResume, registration, backup] = await Promise.all([
        api('/api/jobs'),
        api('/api/files'),
        api('/api/resume'),
        admin ? api('/api/registration') : null,
        admin ? api('/api/backup') : null
      ]);
      if (captured !== session.epoch || !current()) return;
      state.jobs = rows;
      drawOnboarding({ prepared: state.jobs.length > 0 });
      resume.show(files, activeResume);
      accounts.showAdmin(registration, backup);
      const draft = state.jobs.find(job => job.id === detail.draftId());
      if (draft && document.body.dataset.view === 'recommendations' && !detail.dirty()) detail.open(draft);
    })
  );
  void backgroundRead('#recommendation-status', () => discovery.load(false));
  void discovery.refreshOnOpen();
}
channel.addEventListener('message', () => leave('其他页面的账号已变化，请重新登录。'));
const sessionReturn = returnGuard({
  validate: async () => {
    const captured = session.epoch,
      expected = session.account?.id,
      current = await api('/api/session');
    return captured === session.epoch && current.user.id === expected && current.csrf === session.csrf;
  },
  mask: value => {
    document.body.classList.toggle('session-check', value);
    $('#workspace').inert = value;
  },
  clearPreview: () => resume.clearPreview(),
  invalid: () => leave('会话已变化，请重新登录。')
});
window.addEventListener('pagehide', () => sessionReturn.hide());
window.addEventListener('pageshow', event => {
  if (event.persisted && session.account) void sessionReturn.show();
});
document.addEventListener('visibilitychange', () => {
  if (!session.account) return;
  if (document.hidden) sessionReturn.leave();
  else void sessionReturn.resume();
});
async function boot() {
  setBusy(true);
  try {
    const [settings, current] = await Promise.allSettled([api('/api/registration'), api('/api/session')]);
    accounts.showRegistration(settings.status === 'fulfilled' ? settings.value : null);
    if (current.status === 'rejected') throw current.reason;
    await enter(current.value);
  } catch (error) {
    leave(error.message === '请重新登录' ? '' : `工作区读取失败：${error.message}`);
  } finally {
    setBusy(false);
  }
}
boot();

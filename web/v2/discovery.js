import { claudeBrief, copyText } from './submission-text.js';
import { $, node } from './dom.js';
import { fillJdPanel } from './fill-jd.js';
import { pasteJdForm } from './paste-jd.js';
import { knownSort, orderPostings, SORTS } from './list-order.js';
import { ringContext } from './match.js';
import {
  countryCountSummary,
  deadlineSummary,
  discoveryBadge,
  discoveryPriority,
  factBadges,
  freshnessSummary,
  matchesOpportunity,
  mountFilters,
  publicationSummary,
  scoreRing
} from './opportunity.js';
import { mountView } from './opportunity-view.js';
import { preserveList } from './page-stability.js';
import { refreshController } from './refresh-controller.js';
import { schoolRequirement } from './requirements.js';
import { safeHref } from './safe-url.js';
import { seenPostings } from './seen-postings.js';
import { action, api, readView, session, viewReads } from './session.js';
import { state } from './state.js';

// Where a school posting has to be submitted, in one line.
function schoolRoute(job) {
  const confirmed = (job.schoolSources || []).map(s => s.requirement).filter(r => r?.source === 'user');
  const requirement = confirmed.length
    ? new Set(confirmed.map(r => r.kind)).size === 1
      ? confirmed[0]
      : { kind: 'unknown' }
    : schoolRequirement(
        (job.schoolSources || []).map(s => s.row),
        job
      );
  return node(
    'p',
    { both: '学校 Portal + 官网均需提交', portal_only: '仅学校 Portal 提交', unknown: '申请途径待确认' }[
      requirement.kind
    ],
    'route-summary'
  );
}

// 发现机会: the posting list with its filters, and refreshing the public sources.
export function discoveryList({ detail, matchView, jobsChanged, loaded }) {
  let visible = 20,
    refreshBatch = null,
    listScope = 'all',
    statusRevision = 0,
    refreshing = false,
    listRevision = 0,
    missingJdOnly = false,
    unseenOnly = false,
    unseenListed = [],
    lastMarked = [];
  let storage;
  try {
    storage = globalThis.localStorage;
  } catch {}
  const seen = seenPostings({ storage, account: () => session.account?.id });
  let sort = 'published';
  try {
    sort = knownSort(storage?.getItem('cq-sort-discovery'));
  } catch {}
  $('#list-sort').append(...SORTS.map(([value, label]) => new Option(label, value, false, value === sort)));
  // Pasted text not saved yet, by posting; a refresh redraws the cards but keeps it.
  const jdDrafts = new Map();
  const fill = fillJdPanel({
    panel: $('#fill-jd'),
    status: $('#job-list-status'),
    drafts: jdDrafts,
    save: async ({ job, saved }, jd) => {
      stopOnUnsavedEdits(saved);
      await savePastedJd(job, saved, jd);
    },
    hide: hidePosting,
    redraw: () => draw()
  });
  const discoveryFilters = mountFilters($('#discovery-filters'), () => {
    visible = 20;
    lastMarked = [];
    draw();
  });
  const discoveryView = mountView($('#recommendations-list'), 'discovery', draw);
  function setListScope(scope) {
    listScope = scope;
    visible = 20;
    lastMarked = [];
    for (const button of document.querySelectorAll('[data-scope]'))
      button.setAttribute('aria-pressed', String(button.dataset.scope === scope));
  }
  for (const button of document.querySelectorAll('[data-scope]'))
    button.addEventListener('click', () => {
      setListScope(button.dataset.scope);
      draw();
    });
  // Entries of the opportunity list: the posting to show, plus the saved copy it belongs to (if any).
  function listEntries() {
    const discovered = new Map();
    for (const job of state.recommendations) for (const id of job.draftIds || []) discovered.set(id, job);
    const own = state.jobs.filter(job => !job.schoolId && !job.eligibilityExclusion),
      entry = saved => ({ job: discovered.get(saved.id) || { ...saved, draftIds: [saved.id] }, saved });
    if (listScope !== 'all') return own.filter(job => Boolean(job.hidden) === (listScope === 'hidden')).map(entry);
    const saved = new Map(state.jobs.map(job => [job.id, job]));
    return [
      ...state.recommendations
        .filter(job => !(job.draftIds || []).some(id => saved.get(id)?.hidden))
        .map(job => ({ job, saved: job.draftIds?.length === 1 ? saved.get(job.draftIds[0]) : null })),
      // Added by hand, or no longer in the public lists, and still to be submitted.
      ...own.filter(job => !job.hidden && !job.submitted && !discovered.has(job.id)).map(entry)
    ];
  }
  // True when this posting is open with edits the user wants to keep.
  function keepsUnsavedEdits(saved) {
    return Boolean(saved) && detail.selectedId() === saved.id && !detail.allowSwitch();
  }
  function stopOnUnsavedEdits(saved) {
    if (keepsUnsavedEdits(saved)) throw new Error('已取消：岗位详情里还有未保存的修改。');
  }
  function setHidden(saved, hidden) {
    if (keepsUnsavedEdits(saved)) return;
    action('#job-list-status', async () => {
      const result = await api('/api/jobs/' + saved.id + '/visibility', { method: 'PUT', value: { hidden } });
      state.jobs = state.jobs.map(row => (row.id === result.id ? { ...result, submitted: row.submitted } : row));
      if (detail.selectedId() === result.id) detail.select(null);
      jobsChanged();
      $('#job-list-status').textContent = hidden ? '已隐藏；可在“已隐藏”中恢复。投递记录保留。' : '已恢复到岗位列表。';
    });
  }
  // Hides a posting from the list; one that was never opened is saved first, so it can be restored.
  async function hidePosting({ job, saved }) {
    stopOnUnsavedEdits(saved);
    const { id } = saved || (await api(`/api/recommendations/${job.id}/prepare`, { method: 'POST', value: {} }));
    await api(`/api/jobs/${id}/visibility`, { method: 'PUT', value: { hidden: true } });
    jdDrafts.delete(job.id);
    if (detail.selectedId() === id) detail.select(null);
    await load();
    jobsChanged();
    $('#job-list-status').textContent = `已隐藏 ${job.company} · ${job.title}；可在“已隐藏”中恢复。`;
  }
  // Save the pasted JD with the posting (saving the posting first if needed), then show its new score.
  async function savePastedJd(job, savedJob, jd) {
    const saved = savedJob
      ? await api('/api/jobs/' + savedJob.id)
      : await api(`/api/recommendations/${job.id}/prepare`, { method: 'POST', value: {} });
    const { company, title, location, url, notes } = saved;
    const result = await api('/api/jobs/' + saved.id, {
      method: 'PUT',
      value: { company, title, location, url, notes, jd }
    });
    jdDrafts.delete(job.id);
    seen.mark([job.id]);
    state.jobs = [result, ...state.jobs.filter(row => row.id !== result.id)];
    if (detail.selectedId() === result.id) detail.select(result);
    await load();
    const listed = state.recommendations.find(row => row.draftIds?.includes(result.id));
    const score = (listed || result).match?.score;
    $('#job-list-status').textContent =
      `已保存 ${result.company} · ${result.title} 和 JD` +
      (Number.isFinite(score) ? `，匹配分 ${score}${(listed || result).match.limited ? '（依据不足）' : ''}` : '') +
      (listed || !job.hasPublic ? '。' : '。按 JD 内容，它不符合当前的资格或截止条件，已不在“全部”中。');
  }
  function showSourceNotice(sources) {
    const limited = sources.reduce((sum, source) => sum + (source.limitedBoards || 0), 0),
      retryAt = Math.max(0, ...sources.map(source => source.workdayRetryAt || 0)),
      resting = retryAt > Date.now(),
      notes = [];
    if (limited) notes.push(`上次更新有 ${limited} 家公司没读到`);
    if (resting) notes.push(`${new Date(retryAt).toLocaleString()} 之前刷新会跳过 Workday，其他来源照常`);
    $('#source-notice').hidden = !notes.length;
    $('#source-notice').textContent = notes.length
      ? `Workday 正在限制程序读取：${notes.join('；')}。已有的岗位会保留；缺 JD 的岗位可以点“逐个补 JD”，从官网复制过来。`
      : '';
  }
  function showRefresh(data) {
    const el = $('#refresh-status'),
      last = data.runs?.at(-1);
    if (typeof data.running === 'boolean') refreshing = data.running;
    el.dataset.state =
      data.error || ['failed', 'interrupted'].includes(last?.status) ? 'error' : data.running ? 'loading' : 'success';
    el.textContent = data.error
      ? '更新暂未完成 · ' + data.error + ' · 保留已有岗位，可点击重试。'
      : data.running
        ? '正在更新公开岗位 · 可以继续浏览'
        : last && ['failed', 'interrupted'].includes(last.status)
          ? '上次更新未完成 · 已保留已有岗位，点击刷新重试'
          : last?.finishedAt
            ? '最近更新 ' +
              new Date(last.finishedAt).toLocaleString() +
              (last.status === 'partial' ? ' · 部分来源待重试' : '')
            : '打开时刷新 · 尚无更新记录';
    $('#refresh-sources').textContent = data.running ? '查看更新进度' : '刷新岗位';
  }
  async function loadDiscoveryStatus() {
    const revision = ++statusRevision;
    const data = await api('/api/discovery/status');
    if (revision !== statusRevision) return data;
    showRefresh(data);
    $('#discovery-status').textContent = '打开应用时更新，一小时内更新过就不重复；也可手动刷新。无后台每日计划。';
    $('#discovery-history').replaceChildren(
      ...data.runs
        .slice(-10)
        .reverse()
        .map(run =>
          node(
            'p',
            new Date(run.startedAt).toLocaleString() +
              ' · ' +
              ({ open: '打开应用', manual: '手动', scheduled: '历史定时' }[run.trigger] || run.trigger) +
              ' · ' +
              { running: '正在更新', done: '完成', partial: '部分完成', failed: '失败', interrupted: '中断' }[
                run.status
              ] +
              (run.count != null ? ' · ' + run.count + ' 条 / 新增 ' + run.added : '')
          )
        )
    );
    return data;
  }
  const updates = refreshController({
    request: trigger => api('/api/recommendations/update', { method: 'POST', value: { trigger } }),
    status: loadDiscoveryStatus,
    updated: () => {
      viewReads.invalidate('discovery');
      return load();
    },
    changed: showRefresh
  });
  function load(force = true) {
    return readView('discovery', read, { force });
  }
  async function read(current) {
    const revision = ++listRevision,
      captured = session.epoch;
    const [data, exclusions, saved] = await Promise.all([
      api('/api/recommendations'),
      api('/api/eligibility/exclusions'),
      api('/api/jobs')
    ]);
    if (!current() || revision !== listRevision || captured !== session.epoch) return;
    state.recommendations = data.jobs;
    state.jobs = saved;
    loaded(Boolean(data.finishedAt) || data.jobs.length > 0);
    refreshBatch = data.refreshBatch || null;
    showSourceNotice(data.sources);
    $('#recommendation-status').textContent = data.unsupportedType
      ? '以前保存的职位类型偏好不在支持范围内，因此没有结果。'
      : data.finishedAt
        ? `去重库 ${data.total ?? data.jobs.length} 条 · 截止与偏好筛选后 ${data.jobs.length} 条 · 最近刷新 ${new Date(data.finishedAt).toLocaleString()}`
        : '尚未读取公开列表，点击“刷新岗位”开始。';
    $('#source-status').replaceChildren(
      ...data.sources.map(source =>
        node(
          'p',
          `${source.name} · ${{ complete: '完整读取', partial: '部分读取', failed: '读取失败' }[source.status] || '待核实'} · 读取 ${source.raw ?? source.count} 条，范围内 ${source.count} 条 · ${source.detailed ?? 0} 条正文${source.closedBoards ? ` · ${source.closedBoards.length} 个招聘板已关闭或搬走` : ''}${source.error ? ' · ' + source.error : ''}`
        )
      )
    );

    $('#eligibility-exclusions').replaceChildren(
      ...exclusions.map(row =>
        node(
          'p',
          `${row.company} · ${row.title} · ${row.reason.reason || '明确仅限加拿大公民'} · ${row.reason.quote || (row.reason.evidence || []).join(' ')}`
        )
      )
    );
    $('#eligibility-filter-note').hidden = !exclusions.length;
    preserveList($('#recommendations-list'), draw);
  }
  function draw() {
    const rulesOpen = $('#discovery-rules')?.open || false,
      rulesFocused = Boolean(document.activeElement?.closest('#discovery-rules'));
    $('#recommendations-list').replaceChildren();
    const now = Date.now(),
      filters = { ...discoveryFilters(), now },
      entries = listEntries(),
      candidates = entries.map(entry => entry.job),
      isUnseen = listScope === 'all' ? seen.unseen() : () => false,
      matched = entries.filter(entry => matchesOpportunity(entry.job, filters));
    unseenListed = matched.filter(entry => isUnseen(entry.job)).map(entry => entry.job.id);
    // Only leave this mode when nothing is unseen at all, not when a filter hides the rest.
    if (listScope === 'all' && !candidates.some(isUnseen)) unseenOnly = false;
    const filtered = unseenOnly && listScope === 'all' ? matched.filter(entry => isUnseen(entry.job)) : matched,
      missing = filtered.filter(entry => !entry.job.jd?.trim());
    if (!missing.length) missingJdOnly = false;
    const matching = missingJdOnly ? missing : filtered;
    let available = matching;
    if (listScope === 'all') {
      const byJob = new Map(matching.map(entry => [entry.job, entry]));
      available = orderPostings([...byJob.keys()], sort, now).map(job => byJob.get(job));
    }
    const rules = node('details', '', 'discovery-rules');
    rules.id = 'discovery-rules';
    rules.open = rulesOpen;
    rules.append(node('summary', '筛选统计与新增规则'), countryCountSummary(candidates, filters));
    $('#recommendations-list').append(rules);
    if (rulesFocused) rules.querySelector('summary').focus({ preventScroll: true });
    $('#recommendations-list').append(
      node('p', `${available.length} 个机会 · 显示 ${Math.min(available.length, visible)} 个`, 'list-meta')
    );
    $('#unseen-toggle').hidden = fill.on || !(unseenOnly || unseenListed.length) || listScope !== 'all';
    $('#unseen-toggle').textContent = unseenOnly ? '显示全部岗位' : `只看没看过的 ${unseenListed.length} 个岗位`;
    $('#mark-seen').hidden = fill.on || missingJdOnly || !unseenListed.length;
    $('#mark-seen').textContent = `把这 ${unseenListed.length} 个标为看过`;
    $('#undo-seen').hidden = fill.on || !lastMarked.length;
    $('#list-sort-field').hidden = fill.on || listScope !== 'all';
    $('#missing-jd-toggle').hidden = fill.on || !missing.length;
    $('#missing-jd-toggle').textContent = missingJdOnly
      ? '不再只看缺 JD 的岗位'
      : `只看缺 JD 的 ${missing.length} 个岗位`;
    fill.draw(missing);
    $('#fill-jd-start').hidden = fill.on || !missing.length;
    $('#recommendations-list').hidden = fill.on;
    if (refreshBatch && listScope === 'all') {
      $('#recommendations-list').append(
        node(
          'p',
          refreshBatch.historyComplete === false
            ? '新增历史已达到容量边界，暂不标记新增；发布时间仍独立判断。'
            : `最近${refreshBatch.partial ? '部分成功' : '成功'}刷新 · 本次新增 ${refreshBatch.newIds.length} 条`,
          'discovery-current-status muted'
        )
      );
    }
    if (refreshBatch && refreshBatch.historyComplete !== false)
      rules.append(
        node(
          'p',
          `标记来自最近一次${refreshBatch.partial ? '部分成功' : '成功'}刷新（${new Date(refreshBatch.finishedAt).toLocaleString()}）；本次新增 ${refreshBatch.newIds.length} 条。新增提示按首次发现时间保留24小时，重复刷新不重置；近24小时发布独立依据官方时间。默认按发布时间从新到旧，未知置后；仅日期按日期排序，同日精确时间优先。历史记录始于 ${new Date(refreshBatch.startedAt).toLocaleDateString()}，不代表更早历史已完整核验。`,
          'discovery-batch-note muted'
        )
      );
    if (!available.length)
      $('#recommendations-list').append(
        node(
          'p',
          entries.length
            ? '没有符合当前条件的职位。试试清空筛选，或允许保留未知条件。'
            : {
                all: '还没有可浏览的职位。点击“刷新岗位”，或从学校列表开始。',
                saved: '还没有保存的岗位。打开或手动添加岗位后会出现在这里。',
                hidden: '没有已隐藏的岗位。'
              }[listScope],
          'empty'
        )
      );
    for (const { job, saved } of available.slice(0, visible))
      $('#recommendations-list').append(opportunityCard(job, saved, now, isUnseen(job)));
    discoveryView();
    $('#more-recommendations').hidden = fill.on || available.length <= visible;
  }
  // The collapsed part of a card: evidence, sources and the full JD.
  function cardDetail(job) {
    const detail = document.createElement('details');
    detail.className = 'card-detail';
    detail.append(
      node('summary', '职位详情与匹配依据'),
      publicationSummary(job, { detailed: true }),
      freshnessSummary(job)
    );
    detail.append(node('p', `${job.workMode || '办公方式未知'} · ${job.salary || '薪资未披露'}`, 'muted'));
    detail.append(
      node(
        'small',
        `来源：${(job.sources || [job.source || { name: '手动添加' }]).map(s => s.name).join(' / ')}${job.stale ? ' · 待核实更新' : ''}`
      ),
      matchView(job.match, job, { showScore: false }),
      node('pre', job.jd || job.detailError || '暂无完整 JD')
    );
    if (job.hasPublic)
      detail.append(
        node(
          'p',
          '网络来源更新：' + (job.publicUpdated || '未知') + ' · ' + (job.stale ? '状态待核实' : '以官网当前状态为准')
        )
      );
    for (const source of job.schoolSources || []) {
      detail.append(
        node(
          'p',
          `学校 ID ${source.schoolId} · 更新 ${new Date(source.updated).toLocaleString()} · 状态 ${source.row.sourceStatus || '未知'} · 截止 ${source.row.deadlineText || '未知'}`
        )
      );
      detail.append(
        node(
          'p',
          `${source.row.company} · ${source.row.title} · ${source.row.location || '地点未知'} · ${source.row.term || '学期未知'} · 官网编号 ${source.row.requisitionId || '未知'}`
        )
      );
      if (source.conflicts.length)
        detail.append(node('p', '已明确关联，但来源字段不同：' + source.conflicts.join(' / ')));
      for (const [label, url] of [
        ['学校原文', source.row.url],
        ['学校提供的官网链接', source.row.externalUrl]
      ])
        if (safeHref(url)) {
          const a = node('a', label);
          a.href = safeHref(url);
          a.target = '_blank';
          a.rel = 'noopener noreferrer';
          detail.append(a);
        }
    }
    if (/remote/i.test(job.location)) detail.append(node('p', '远程地点来自招聘信息；加拿大工作资格需核实。', 'muted'));
    return detail;
  }
  function opportunityCard(job, savedJob, now, unseen) {
    const card = node('article', '', 'recommendation-card' + (job.hasSchool ? ' school-opportunity' : ''));
    card.dataset.jobId = job.id;
    const header = node('div', '', 'card-header');
    header.append(node('span', job.company, 'company-name'));
    const priority = discoveryBadge(job, now);
    if (unseen && discoveryPriority(job, now).kind !== 'new')
      header.append(node('strong', '没看过', 'discovery-priority priority-new'));
    if (priority) header.append(priority);
    if (savedJob?.submitted) header.append(node('strong', '已投递', 'discovery-priority priority-recent'));
    card.append(
      header,
      node('h3', job.title),
      node('p', job.location || '地点未知', 'card-location'),
      factBadges(job),
      publicationSummary(job),
      deadlineSummary(job)
    );
    const score = node('div', '', 'card-resume-selection');
    score.append(scoreRing(job.match?.score, ringContext(job.match)));
    card.append(score);
    if (job.hasSchool) card.append(schoolRoute(job));
    const link = node('a', '官网申请 ↗'),
      linkHref = safeHref(job.url);
    if (linkHref) link.href = linkHref;
    link.target = '_blank';
    link.rel = 'noreferrer noopener';
    link.className = 'button-link';
    link.addEventListener('click', event => {
      event.stopPropagation();
      seen.mark([job.id]);
    });
    const prepare = node('button', savedJob ? '查看岗位' : '打开岗位');
    prepare.type = 'button';
    prepare.className = 'primary';
    const submitted = node('button', '已投递？');
    submitted.type = 'button';
    submitted.className = 'quiet';
    const status = node('p', '');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    async function prepareHere(record = false) {
      if (session.busy || !detail.allowSwitch()) return;
      await action(status, async () => {
        if (!savedJob) savedJob = await api(`/api/recommendations/${job.id}/prepare`, { method: 'POST', value: {} });
        else savedJob = await api('/api/jobs/' + savedJob.id);
        seen.mark([job.id]);
        state.jobs = [savedJob, ...state.jobs.filter(row => row.id !== savedJob.id)];
        jobsChanged();
        prepare.textContent = '查看岗位';
        status.textContent = '已打开岗位。';
        detail.open(savedJob, 'recommendations', { record });
      });
    }
    prepare.addEventListener('click', () => prepareHere());
    submitted.addEventListener('click', () => prepareHere(true));
    const actions = node('div', '', 'card-actions');
    actions.append(prepare);
    if (job.url) actions.append(link);
    const copy = node('button', '复制给 Claude');
    copy.type = 'button';
    copy.className = 'quiet';
    copy.addEventListener('click', () =>
      action(status, async () => {
        await copyText(claudeBrief(job));
        seen.mark([job.id]);
        status.textContent = job.jd?.trim() ? '已复制公司、职位、链接和 JD。' : '已复制公司、职位和链接；这条没有 JD。';
      })
    );
    actions.append(copy);
    if (!savedJob?.submitted) actions.append(submitted);
    if (!job.jd?.trim())
      actions.prepend(
        pasteJdForm({
          drafts: jdDrafts,
          id: job.id,
          status,
          save: async jd => {
            stopOnUnsavedEdits(savedJob);
            await savePastedJd(job, savedJob, jd);
          }
        })
      );
    if (savedJob && listScope !== 'all') {
      const hide = node('button', savedJob.hidden ? '恢复' : '隐藏', 'quiet');
      hide.type = 'button';
      hide.setAttribute('aria-label', `${hide.textContent} ${job.company} · ${job.title}`);
      hide.addEventListener('click', () => setHidden(savedJob, !savedJob.hidden));
      actions.append(hide);
    }
    card.append(cardDetail(job), actions, status);
    return card;
  }
  $('#missing-jd-toggle').addEventListener('click', () => {
    missingJdOnly = !missingJdOnly;
    visible = 20;
    draw();
  });
  $('#unseen-toggle').addEventListener('click', () => {
    unseenOnly = !unseenOnly;
    visible = 20;
    lastMarked = [];
    draw();
  });
  $('#mark-seen').addEventListener('click', () => {
    lastMarked = unseenListed;
    seen.mark(lastMarked);
    visible = 20;
    draw();
    $('#job-list-status').textContent = `已把 ${lastMarked.length} 个岗位标为看过。`;
    $('#undo-seen').focus();
  });
  $('#undo-seen').addEventListener('click', () => {
    seen.unmark(lastMarked);
    lastMarked = [];
    draw();
    $('#job-list-status').textContent = '已撤销，这些岗位重新算作没看过。';
    $('#mark-seen').focus();
  });
  $('#list-sort').addEventListener('change', event => {
    sort = knownSort(event.target.value);
    try {
      storage?.setItem('cq-sort-discovery', sort);
    } catch {}
    visible = 20;
    draw();
  });
  $('#fill-jd-start').addEventListener('click', () => fill.start());
  function showUpdateProgress() {
    const panel = $('#update-details');
    panel.open = true;
    $('#update-history').open = true;
    panel.querySelector('summary').focus();
    panel.scrollIntoView({ block: 'nearest' });
    void updates.inspect();
  }
  $('#refresh-sources').addEventListener('click', () => {
    if (refreshing) showUpdateProgress();
    else void updates.refresh('manual');
  });
  $('#view-update-progress').addEventListener('click', showUpdateProgress);
  $('#more-recommendations').addEventListener('click', () => {
    visible += 20;
    draw();
  });
  return {
    draw,
    load,
    refreshOnOpen: () => updates.refresh('open'),
    clear() {
      updates.stop();
      refreshBatch = null;
      missingJdOnly = false;
      unseenOnly = false;
      jdDrafts.clear();
      fill.stop();
      for (const id of ['unseen-toggle', 'mark-seen', 'undo-seen', 'fill-jd-start']) $('#' + id).hidden = true;
      $('#recommendations-list').hidden = false;
      $('#source-notice').hidden = true;
      setListScope('all');
      for (const id of ['recommendations-list', 'source-status', 'discovery-history']) $('#' + id).replaceChildren();
    }
  };
}

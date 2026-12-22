import { $, node } from './dom.js';
import {
  countryCountSummary,
  deadlineSummary,
  factBadges,
  freshnessSummary,
  matchesOpportunity,
  mountFilters,
  publicationSummary
} from './opportunity.js';
import { mountView } from './opportunity-view.js';
import { preserveList } from './page-stability.js';
import { schoolRequirement } from './requirements.js';
import { safeHref } from './safe-url.js';
import { schoolFacts } from './school-parts.js';
import { action, api } from './session.js';

const facts = item => ({ ...item.facts, ...item.row, hasSchool: true });

// The imported school postings, with their own filters.
export function schoolList({ chooseJob, jobsChanged }) {
  let opportunities = [];
  const filters = mountFilters($('#school-filters'), draw, { schoolOnly: true });
  const view = mountView($('#school-jobs-list'), 'school', draw);
  function schoolCard(item) {
    const job = facts(item);
    const card = node('article', '');
    card.className = 'recommendation-card school-opportunity';
    card.dataset.jobId = item.schoolId;
    const header = node('div', '');
    header.className = 'card-header';
    const company = node('span', item.row.company || '学校机会');
    company.className = 'company-name';
    header.append(company);
    const location = node('p', item.row.location || '地点未知');
    location.className = 'card-location';
    const requirement = item.requirement || schoolRequirement([item.row]),
      route = node(
        'p',
        { both: '学校 Portal + 官网均需提交', portal_only: '仅学校 Portal 提交', unknown: '申请途径待确认' }[
          requirement.kind
        ]
      );
    route.className = 'route-summary';
    card.append(
      header,
      node('h3', item.row.title),
      location,
      factBadges(job),
      publicationSummary(job),
      deadlineSummary({ schoolSources: [{ schoolId: item.schoolId, row: item.row }] }),
      route
    );
    const details = document.createElement('details');
    details.className = 'card-detail';
    details.append(
      node('summary', '学校资料与申请入口'),
      publicationSummary(job, { detailed: true }),
      freshnessSummary(job),
      schoolFacts(item.row),
      node('small', `学校 ID ${item.schoolId} · 更新 ${new Date(item.updated).toLocaleString()}`)
    );
    for (const [label, url] of [
      ['打开学校 Portal', item.row.url],
      ['打开官网', item.row.externalUrl]
    ])
      if (safeHref(url)) {
        const a = node('a', label + ' ↗');
        a.href = safeHref(url);
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        details.append(a);
      }
    details.append(node('p', '请核对原文申请要求；打开岗位后可确认“学校 + 官网”或“仅学校”，两个提交状态分别记录。'));
    for (const quote of requirement.evidence) details.append(node('p', quote));
    card.append(details);
    const localStatus = node('p', '');
    localStatus.setAttribute('role', 'status');
    card.append(localStatus);
    const start = node('button', item.jobId ? '查看岗位' : '加入岗位');
    start.type = 'button';
    start.addEventListener('click', () =>
      action(localStatus, async () => {
        const job = await api('/api/school/opportunities/start', {
          method: 'POST',
          value: { schoolId: item.schoolId, fingerprint: item.fingerprint }
        });
        await jobsChanged();
        await chooseJob(job.id);
        localStatus.textContent = '已打开岗位';
      })
    );
    start.className = 'primary';
    const actions = node('div', '');
    actions.className = 'card-actions';
    actions.append(start);
    card.append(actions);
    return card;
  }
  function draw() {
    const items = opportunities.filter(item => matchesOpportunity(facts(item), filters()));
    const list = $('#school-jobs-list');
    list.replaceChildren();
    list.append(...items.map(schoolCard));
    if (!items.length) {
      const empty = node(
        'p',
        opportunities.length ? '没有符合筛选的学校职位。' : '展开上方导入入口，粘贴学校职位表格即可开始。'
      );
      empty.className = 'empty';
      list.append(empty);
    }
    list.prepend(countryCountSummary(opportunities.map(facts), filters()));
    const count = node('p', `${items.length} / ${opportunities.length} 条学校职位`);
    count.className = 'list-meta';
    list.prepend(count);
    view();
    $('#school-jobs-status').textContent = '';
  }
  return {
    show(rows, exclusions) {
      opportunities = rows;
      const schoolExcluded = exclusions.filter(r => r.schoolIds.length);
      $('#school-eligibility-note').hidden = !schoolExcluded.length;
      $('#school-eligibility-exclusions').replaceChildren(
        ...schoolExcluded.map(r =>
          node('p', `已排除 · 学校 ${r.schoolIds.join(' / ')} · ${r.title} · ${(r.reason.evidence || []).join(' ')}`)
        )
      );
      preserveList($('#school-jobs-list'), draw);
    },
    clear() {
      opportunities = [];
      $('#school-jobs-list').replaceChildren();
      $('#school-jobs-status').textContent = '';
    }
  };
}

import { placementOptions, placementTermText } from './placement-options.mjs';
import { createHash } from 'node:crypto';
import { canonicalUrl } from './canonical-url.mjs';
import { schoolDeadline } from './portal-paste.mjs';

const norm = value =>
  String(value || '')
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
const known = value => value && !/^(unknown|待核实|未披露)$/i.test(value);
const field = (value, max = 300) => {
  if (value == null) return '';
  if (typeof value !== 'string' || value.length > max) throw new Error(`字段须为不超过 ${max} 字的文字`);
  return value.trim();
};
const safeLink = value => (value ? canonicalUrl(value) : '');
export const portalRevision = record =>
  createHash('sha256')
    .update(
      JSON.stringify({
        key: record.key,
        portal: record.portal,
        history: record.portalHistory,
        status: record.status,
        applicationDate: record.applicationDate,
        materials: record.materials,
        materialVersion: record.materialVersion,
        externalSubmission: record.externalSubmission
      })
    )
    .digest('hex');

export function normalizePortalRow(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('学校岗位字段无效');
  const row = Object.fromEntries(
    ['id', 'company', 'title', 'location', 'term', 'requisitionId'].map(k => [k, field(input[k])])
  );
  row.url = safeLink(field(input.url, 2000));
  row.externalUrl = safeLink(field(input.externalUrl, 2000));
  Object.assign(row, schoolDeadline(field(input.deadline, 100)));
  if (input.deadlineText) row.deadlineText = field(input.deadlineText, 100);
  row.sourceStatus = field(input.sourceStatus);
  for (const key of ['duration', 'jd', 'applicationInstructions'])
    if (input[key]) row[key] = field(input[key], key === 'jd' ? 60000 : 2000);
  if (!row.id || !row.company || !row.title) throw new Error('需要学校职位 ID、公司和标题');
  return row;
}

export function externalSubmitted(record) {
  // A closed application without a submission date is not proof of submission.
  return Boolean(record.applicationDate && ['已投递', '面试中', '已结束'].includes(record.status));
}

function evidence(row, job) {
  const sources = [job, ...(job.groupedSources || [])];
  const reasons = [],
    conflicts = [];
  const sameCompany = norm(row.company) === norm(job.company);
  const urlMatch =
    row.externalUrl &&
    sources.some(s => {
      try {
        return canonicalUrl(s.url) === row.externalUrl;
      } catch {
        return false;
      }
    });
  const idMatch =
    sameCompany && row.requisitionId && sources.some(s => norm(s.requisitionId) === norm(row.requisitionId));
  if (urlMatch) reasons.push('外部职位链接一致');
  if (idMatch) reasons.push('公司与雇主招聘编号一致');
  const placement = placementOptions(job);
  const terms =
    placement?.status === 'confirmed'
      ? placement.terms
      : job.term === 'Summer/Fall 2027'
        ? ['Summer 2027', 'Fall 2027']
        : known(job.term)
          ? [job.term]
          : [];
  if (placement && placement.status !== 'confirmed') conflicts.push(placement.reason);
  if (known(row.term) && terms.length && !terms.some(term => norm(row.term) === norm(term)))
    conflicts.push('入职批次不同');
  if (known(row.location) && known(job.location) && norm(row.location) !== norm(job.location))
    conflicts.push('地点表述不同，需核对');
  if (!sameCompany && urlMatch) conflicts.push('公司名称不同');
  if (row.requisitionId && job.requisitionId && norm(row.requisitionId) !== norm(job.requisitionId))
    conflicts.push('主记录招聘编号不同');
  const words = norm(row.title).split(' ').filter(Boolean),
    other = new Set(norm(job.title).split(' '));
  const titleSimilar =
    words.length && words.filter(w => other.has(w)).length / Math.max(words.length, other.size) >= 0.6;
  if (!reasons.length && sameCompany && titleSimilar) reasons.push('公司相同、标题相近，仅供核对');
  return { reasons, conflicts, strong: Boolean((urlMatch || idMatch) && !conflicts.length) };
}

export function previewPortal(rows, records) {
  if (!Array.isArray(rows) || !rows.length || rows.length > 100) throw new Error('每批需要 1–100 条学校岗位');
  const ids = new Set();
  return rows.map((input, index) => {
    try {
      const row = normalizePortalRow(input);
      if (ids.has(row.id)) throw new Error('本批学校职位 ID 重复，请保留一条后预览');
      ids.add(row.id);
      const linked = records.filter(j => j.portal?.id === row.id);
      const candidates = records
        .map(j => {
          const match = evidence(row, j);
          if (j.portal?.id === row.id && !match.reasons.length) match.reasons.push('已有关联，需要核对更新后的来源');
          return {
            key: j.key,
            company: j.company,
            title: j.title,
            location: j.location,
            term: j.term,
            termLabel: placementTermText(j),
            status: j.status,
            externalSubmitted: externalSubmitted(j),
            linkedId: j.portal?.id || null,
            revision: portalRevision(j),
            ...match
          };
        })
        .filter(c => c.reasons.length);
      const strong = candidates.filter(c => c.strong && (!c.linkedId || c.linkedId === row.id));
      const category = linked.length
        ? 'linked'
        : strong.length === 1
          ? 'exact'
          : candidates.length
            ? 'possible'
            : 'unmatched';
      return {
        index,
        row,
        category,
        candidates,
        suggestedKey: linked.length === 1 ? linked[0].key : category === 'exact' ? strong[0].key : null,
        relatedSchoolIds: rows
          .filter(
            other =>
              other?.id !== row.id &&
              row.requisitionId &&
              norm(other?.requisitionId) === norm(row.requisitionId) &&
              norm(other?.company) === norm(row.company) &&
              norm(other?.term) === norm(row.term)
          )
          .map(other => other.id),
        missing: ['url', 'location', 'term', 'externalUrl', 'requisitionId', 'deadline'].filter(k => !row[k])
      };
    } catch (e) {
      return { index, category: 'invalid', error: e.message, candidates: [] };
    }
  });
}

// Discovery suggestions are read-only; they never become an application match.
function history(record, action, now) {
  const events = record.portalHistory || [];
  if (events.length >= 30) throw new Error('关联历史已达本版上限，请保留记录并联系维护，不自动删除历史');
  return [...events, { action, at: now.toISOString(), portal: structuredClone(record.portal || null) }];
}

import { node } from './dom.js';

// Pieces shared by the school pages.
export const rowLabels = {
  company: '学校公司名称',
  title: '学校职位名称',
  location: '学校工作地点',
  term: '学校入职批次',
  requisitionId: '雇主招聘编号',
  url: '学校岗位链接',
  externalUrl: '来源中的官网链接',
  deadlineText: '学校截止原文',
  sourceStatus: '学校列表状态原文'
};
// Shows one school posting in two or three short lines.
export function schoolFacts(row) {
  const box = node('p', `${row.company} · ${row.location || '地点未提供'} · ${row.term || '入职批次未提供'}`);
  box.append(
    node('br', ''),
    node('span', `学校 ID ${row.id} · 学校截止：${row.deadlineText || row.deadline || '未提供'}`)
  );
  if (row.requisitionId) box.append(node('br', ''), node('span', `雇主招聘编号：${row.requisitionId}`));
  return box;
}
// The fields that differ between two versions of a school posting, one line each.
export function rowChanges(before, after) {
  return Object.entries(rowLabels)
    .filter(([key]) => (before[key] || '') !== (after[key] || ''))
    .map(([key, label]) => node('p', `${label}：${before[key] || '未提供'} → ${after[key] || '清空'}`));
}

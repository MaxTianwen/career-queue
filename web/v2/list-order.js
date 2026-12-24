import { nextDeadline } from '../../src/deadlines.mjs';
import { displayScore, orderDiscovery } from './opportunity.js';

export const SORTS = [
  ['published', '发布时间：新到旧'],
  ['score', '匹配分：高到低'],
  ['deadline', '截止日期：近到远']
];
export const knownSort = value => (SORTS.some(([key]) => key === value) ? value : 'published');

// Equal or missing values fall back to the newest first; postings without a score or an open deadline go last,
// and scores based on too few requirements come after the reliable ones.
export function orderPostings(jobs, sort = 'published', now = Date.now()) {
  const newest = orderDiscovery(jobs, now);
  if (sort === 'score') {
    const rank = match => {
      const value = displayScore(match?.score);
      return value === null ? -1000 : match.limited ? value - 200 : value;
    };
    const score = new Map(jobs.map(job => [job, rank(job.match)]));
    return newest.sort((a, b) => score.get(b) - score.get(a));
  }
  if (sort === 'deadline') {
    const ends = new Map(jobs.map(job => [job, nextDeadline(job, now)?.ends ?? Infinity]));
    return newest.sort((a, b) => (ends.get(a) === ends.get(b) ? 0 : ends.get(a) - ends.get(b)));
  }
  return newest;
}

import { validPublicationDate } from './job-facts.mjs';
import { jobPostings, readPage } from './page-reader.mjs';

export function parsePostingMetadata(html, title) {
  const normalized = s =>
    String(s || '')
      .trim()
      .replace(/\s+/g, ' ')
      .toLowerCase();
  const matches = jobPostings(html).filter(p => normalized(p.title) === normalized(title));
  const dates = [...new Set(matches.map(p => p.datePosted).filter(validPublicationDate))];
  const deadlines = [...new Set(matches.map(p => p.validThrough).filter(validPublicationDate))];
  return { postedAt: dates.length === 1 ? dates[0] : null, deadline: deadlines.length === 1 ? deadlines[0] : null };
}

export async function postingMetadata(url, title, fetchImpl = fetch) {
  const u = new URL(url);
  if (
    u.protocol !== 'https:' ||
    u.port ||
    u.username ||
    u.password ||
    !['jobs.lever.co', 'job-boards.greenhouse.io'].includes(u.hostname)
  )
    throw new Error('不允许的招聘元数据来源');
  try {
    const html = await readPage(u.href, fetchImpl, { label: '页面', timeout: 10000 });
    return { ...parsePostingMetadata(html, title), url: u.href, error: null };
  } catch (error) {
    return { postedAt: null, deadline: null, url: u.href, error: `发布日期补读失败：${error.message}` };
  }
}

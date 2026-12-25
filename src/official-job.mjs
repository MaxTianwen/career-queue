import { fetchVeevaPage } from './veeva-page.mjs';
import { amazonUrl, fetchAmazon } from './amazon.mjs';
import { qualcommUrl, fetchQualcomm } from './qualcomm.mjs';
import { fetchGreenhouse } from './greenhouse.mjs';
import { fetchWorkday } from './workday.mjs';
import { celesticaUrl, fetchCelestica } from './celestica.mjs';
import { postingMetadata } from './posting-metadata.mjs';
import { boardPosting, pinpointUrl, fetchPinpoint } from './discovery-sources.mjs';
import { readPublicJson } from './page-reader.mjs';

// Restrict each adapter to its public ATS hosts and supported job-detail paths.
export async function officialJob(candidate, fetchImpl = fetch, boards = new Map()) {
  const u = new URL(candidate.url);
  if (u.protocol !== 'https:' || u.port || u.username || u.password) return null;
  if (amazonUrl(candidate.url)) return fetchAmazon(candidate, fetchImpl);
  if (qualcommUrl(candidate.url)) return fetchQualcomm(candidate, fetchImpl);
  if (celesticaUrl(candidate.url)) return fetchCelestica(candidate, fetchImpl);
  if (pinpointUrl(candidate.url)) return fetchPinpoint(candidate, fetchImpl);
  if (/^[a-z0-9-]+\.wd\d+\.myworkdayjobs\.com$/.test(u.hostname)) return fetchWorkday(candidate, fetchImpl);
  if (
    ['boards.greenhouse.io', 'job-boards.greenhouse.io'].includes(u.hostname) &&
    /^\/[\w-]+\/jobs\/\d+\/?$/.test(u.pathname)
  ) {
    return fetchGreenhouse(u.href, candidate.company, fetchImpl);
  }
  const match = u.pathname.match(/^\/([^/]+)\/([a-f0-9-]{36})(?:\/(?:application|apply))?\/?$/i);
  if (!match) return null;
  const board = decodeURIComponent(match[1]);
  if (!/^[a-z0-9 ._-]{1,100}$/i.test(board)) return null;
  const id = match[2];
  if (u.hostname === 'jobs.lever.co') {
    const api = `https://api.lever.co/v0/postings/${encodeURIComponent(board)}/${id}?mode=json`;
    let j;
    try {
      j = await readPublicJson(api, fetchImpl);
    } catch (error) {
      if (board === 'veeva' && /HTTP 404\b/.test(error.message))
        return fetchVeevaPage({ ...candidate, url: `https://jobs.lever.co/veeva/${id}` }, fetchImpl);
      throw error;
    }
    if (j.id !== id || !j.text || !j.descriptionPlain) throw new Error('Lever 未返回完整 JD');
    const parsed = boardPosting({ name: candidate.company, type: 'lever', board: encodeURIComponent(board) }, j, api);
    const salary = j.salaryRange;
    const metadata = await postingMetadata(
      `https://jobs.lever.co/${encodeURIComponent(board)}/${id}`,
      j.text,
      fetchImpl
    );
    return {
      ...candidate,
      title: j.text,
      jd: parsed.jd,
      url: `https://jobs.lever.co/${encodeURIComponent(board)}/${id}`,
      location: j.categories?.allLocations?.join(' / ') || j.categories?.location || candidate.location,
      workMode: { 'on-site': 'onsite', remote: 'remote', hybrid: 'hybrid' }[j.workplaceType] || 'unknown',
      salary: parsed.salary,
      fieldEvidence: parsed.fieldEvidence,
      paid: salary?.min > 0 ? true : null,
      postedAt: metadata.postedAt,
      postedAtKind: 'official',
      deadline: metadata.deadline,
      sourceEvidence: {
        url: api,
        retrievedAt: new Date().toISOString(),
        postedAtField: metadata.postedAt ? 'JobPosting.datePosted' : null,
        publicationUrl: metadata.url,
        publicationError: metadata.error,
        note: '发布日期取自官方岗位网页 JobPosting.datePosted；createdAt 创建时间不作为发布日期。'
      }
    };
  }
  if (u.hostname === 'jobs.ashbyhq.com') {
    const api = `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(board)}?includeCompensation=true`;
    if (!boards.has(api)) boards.set(api, readPublicJson(api, fetchImpl));
    const data = await boards.get(api);
    if (!Array.isArray(data.jobs)) throw new Error('Ashby 返回格式变化');
    const j = data.jobs.find(x => x.id === id && x.isListed === true);
    if (!j) throw new Error('雇主已不再公开列出此岗位');
    if (!j.title || !j.descriptionPlain) throw new Error('Ashby 未返回完整 JD');
    const parsed = boardPosting({ name: candidate.company, type: 'ashby', board: encodeURIComponent(board) }, j, api);
    return {
      ...candidate,
      title: j.title,
      jd: j.descriptionPlain,
      url: `https://jobs.ashbyhq.com/${encodeURIComponent(board)}/${id}`,
      location: [j.location, ...(j.secondaryLocations ?? []).map(x => x.location)].filter(Boolean).join(' / '),
      workMode: { OnSite: 'onsite', Remote: 'remote', Hybrid: 'hybrid' }[j.workplaceType] || 'unknown',
      salary: parsed.salary,
      fieldEvidence: parsed.fieldEvidence,
      postedAt: j.publishedAt ?? null,
      postedAtKind: 'latest',
      sourceEvidence: {
        url: api,
        retrievedAt: new Date().toISOString(),
        postedAtField: 'publishedAt',
        lastPublishedAt: j.publishedAt,
        note: 'Ashby publishedAt 为最近一次发布，可能是重新发布；页面与排序保留这一含义。'
      }
    };
  }
  return null;
}

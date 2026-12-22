// Job pages on an employer's own address that run on a common recruiting system.
import { postingText } from './discovery-sources.mjs';
import { fetchGreenhouse } from './greenhouse.mjs';

// Employer pages that show a Greenhouse posting; the board name was read from the page or its job id checked.
const GREENHOUSE = {
  'www.riotgames.com': 'riotgames',
  'www.asana.com': 'asana',
  'careers.roblox.com': 'roblox',
  'www.tower-research.ca': 'capitalderecherchetower',
  'alayacare.com': 'alayacare',
  'procogia.com': 'procogia'
};
const SUCCESSFACTORS = new Set(['jobs.scotiabank.com', 'jobs.grainger.com']);
const PAGE_LIMIT = 2_000_000;

async function read(url, fetchImpl, accept = 'text/html') {
  const response = await fetchImpl(url, {
    redirect: 'error',
    signal: AbortSignal.timeout(12000),
    headers: { Accept: accept, 'User-Agent': 'CareerQueue/2.10' }
  });
  if (!response.ok) throw new Error('公开JD HTTP ' + response.status);
  const text = await response.text();
  if (text.length > PAGE_LIMIT) throw new Error('公开JD超过大小限制');
  return text;
}
function posting(candidate, { title, html, location, date, requisitionId, url, field }) {
  const jd = postingText(html);
  if (!title?.trim() || jd.length < 120 || jd.length > 60000) throw new Error('公开页面未返回完整岗位正文');
  const day = /^\d{4}-\d{2}-\d{2}/.exec(date || '')?.[0];
  return {
    ...candidate,
    title: title.trim(),
    jd,
    ...(location ? { location } : {}),
    ...(day ? { postedAt: day, postedAtKind: 'official' } : {}),
    requisitionId: requisitionId || candidate.requisitionId || '',
    detailError: null,
    sourceEvidence: { url, retrievedAt: new Date().toISOString(), field }
  };
}
// The whole element that `opening` starts, so nested elements of the same kind stay inside.
function inner(html, opening) {
  const match = opening.exec(html);
  if (!match) return '';
  const start = match.index + match[0].length;
  let depth = 1;
  for (const token of html.slice(start).matchAll(new RegExp(`</?${match[1]}\\b[^>]*>`, 'gi'))) {
    depth += token[0].startsWith('</') ? -1 : 1;
    if (!depth) return html.slice(start, start + token.index);
  }
  return '';
}
// The JSON object that starts at `start`, ignoring braces inside strings.
function objectAt(text, start) {
  let depth = 0,
    quoted = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '\\') i++;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return JSON.parse(text.slice(start, i + 1));
  }
  throw new Error('公开页面未返回完整岗位正文');
}
const place = (...parts) => parts.filter(Boolean).join(', ');

export function parseSuccessFactors(html, candidate) {
  const id = new URL(candidate.url).pathname.match(/\/job\/[^/]+\/(\d+)\/?$/)?.[1],
    canonical = html.match(/<link\b[^>]*rel="canonical"[^>]*href="([^"]+)"/i)?.[1] || '';
  if (!id || !canonical.replace(/\/$/, '').endsWith('/' + id)) throw new Error('官方页面岗位编号不匹配');
  const meta = name => html.match(new RegExp(`<meta\\b[^>]*itemprop="${name}"[^>]*content="([^"]*)"`, 'i'))?.[1] || '';
  const posted = Date.parse(meta('datePosted'));
  return posting(candidate, {
    title: postingText(inner(html, /<(span|h1)\b[^>]*itemprop="title"[^>]*>/i)),
    html: inner(html, /<(span|div)\b[^>]*class="[^"]*\bjobdescription\b[^"]*"[^>]*>/i),
    location: place(meta('addressLocality'), meta('addressRegion'), meta('addressCountry')),
    date: Number.isFinite(posted) ? new Date(posted).toISOString() : '',
    url: candidate.url,
    field: 'jobdescription'
  });
}
export function parseUltipro(html, candidate) {
  const id = new URL(candidate.url).searchParams.get('opportunityId'),
    marker = 'CandidateOpportunityDetail(',
    at = html.indexOf(marker);
  if (at < 0) throw new Error('公开页面未返回完整岗位正文');
  const job = objectAt(html, at + marker.length);
  if (!id || job.Id !== id || job.OpportunityIsClosed) throw new Error('岗位编号不匹配或已关闭');
  return posting(candidate, {
    title: job.Title,
    html: job.Description,
    location: (job.Locations || [])
      .map(({ Address: a }) => a && place(a.City, a.State?.Code, a.Country?.Name))
      .filter(Boolean)
      .join(' / '),
    date: job.PostedDate,
    requisitionId: job.RequisitionNumber,
    url: candidate.url,
    field: 'CandidateOpportunityDetail.Description'
  });
}
export function parseBamboo(text, candidate, api) {
  const job = JSON.parse(text).result?.jobOpening,
    path = new URL(candidate.url).pathname.replace(/\/$/, '');
  if (!job || job.jobOpeningStatus !== 'Open' || new URL(job.jobOpeningShareUrl).pathname !== path)
    throw new Error('岗位编号不匹配或已关闭');
  const at = job.atsLocation || {};
  return {
    ...posting(candidate, {
      title: job.jobOpeningName,
      html: job.description,
      location: place(at.city, at.state, at.country),
      date: job.datePosted,
      url: api,
      field: 'jobOpening.description'
    }),
    ...(job.compensation ? { salary: String(job.compensation) } : {})
  };
}

// Returns null when the link is not one of these systems. Hosts are fixed or belong to the recruiting system.
export async function hostedJob(candidate, fetchImpl = fetch) {
  const u = new URL(candidate.url);
  if (u.protocol !== 'https:' || u.port || u.username || u.password) return null;
  const greenhouse = async (board, id) => ({
    ...candidate,
    ...(await fetchGreenhouse(
      `https://job-boards.greenhouse.io/${board}/jobs/${id}`,
      candidate.company || board,
      fetchImpl
    )),
    url: candidate.url,
    company: candidate.company
  });
  const token = u.searchParams.get('gh_jid') || '';
  if (GREENHOUSE[u.hostname] && /^\d+$/.test(token)) return greenhouse(GREENHOUSE[u.hostname], token);
  if (u.hostname === 'boards.greenhouse.io' && u.pathname === '/embed/job_app') {
    const id = u.searchParams.get('token') || '';
    if (!/^\d+$/.test(id)) return null;
    let board = u.searchParams.get('for');
    if (!board) {
      // Greenhouse answers with a redirect that names the board.
      const response = await fetchImpl(`https://boards.greenhouse.io/embed/job_app?token=${id}`, {
        redirect: 'manual',
        signal: AbortSignal.timeout(12000)
      });
      const next = response.headers.get('location');
      board = next && new URL(next, u).searchParams.get('for');
    }
    if (!/^[a-z0-9_-]+$/i.test(board || '')) throw new Error('Greenhouse 未说明岗位所属公司');
    return greenhouse(board, id);
  }
  if (SUCCESSFACTORS.has(u.hostname)) return parseSuccessFactors(await read(u.href, fetchImpl), candidate);
  if (/^recruiting\d*\.ultipro\.(?:ca|com)$/.test(u.hostname) && /\/OpportunityDetail$/i.test(u.pathname))
    return parseUltipro(await read(u.href, fetchImpl), candidate);
  const bamboo = u.pathname.match(/^\/careers\/(\d+)\/?$/);
  if (/^[a-z0-9-]+\.bamboohr\.com$/.test(u.hostname) && bamboo) {
    const api = `${u.origin}/careers/${bamboo[1]}/detail`;
    return parseBamboo(await read(api, fetchImpl, 'application/json'), candidate, api);
  }
  return null;
}

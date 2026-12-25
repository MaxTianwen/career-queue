// Job pages on an employer's own address that run on a common recruiting system.
import { jobPostings, postingText, readPage } from './page-reader.mjs';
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
// The newer SuccessFactors page: a list of labelled blocks. Old posting numbers redirect to the new ones.
const SUCCESSFACTORS_BLOCKS = new Set(['careers.skyworksinc.com', 'seagatecareers.com']);

const read = (url, fetchImpl, accept) =>
  readPage(url, fetchImpl, { label: '公开JD', accept, agent: 'CareerQueue/2.10', timeout: 12000 });
function posting(candidate, { title, html, jd = postingText(html), location, date, requisitionId, url, field }) {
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
// Pages laid out with nested blocks leave indentation and empty lines between the paragraphs.
const compact = html =>
  postingText(html)
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n');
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
export function parseSuccessFactorsBlocks(html, candidate, address) {
  const id = new URL(address).pathname.match(/\/(\d+)-[a-z]{2}_[A-Z]{2}\/?$/)?.[1],
    canonical = html.match(/<link\b[^>]*rel="canonical"[^>]*href="([^"]+)"/i)?.[1] || '';
  if (!id || !canonical.includes(`/${id}-`)) throw new Error('官方页面岗位编号不匹配');
  const facts = {},
    body = [];
  for (const { index } of html.matchAll(/<div\b[^>]*class="joblayouttoken\b/g)) {
    const block = inner(html.slice(index), /<(div)\b[^>]*>/),
      label = postingText(inner(block, /<(span)\b[^>]*class="joblayouttoken-label"[^>]*>/)).replace(/\s*:$/, ''),
      text = compact(block.replace(/<span\b[^>]*class="joblayouttoken-label"[^>]*>[^<]*<\/span>/, ''));
    if (!label || label === 'Job Description') body.push(text);
    else facts[label] = text;
  }
  const [, month, day, year] = facts['Posting Start Date']?.match(/^(\d+)\/(\d+)\/(\d{2})$/) || [];
  // The page's location is only a city, so the fuller one from the index stays.
  return posting(candidate, {
    title: facts['Job Title'],
    jd: body.join('\n\n'),
    date: year && `20${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`,
    requisitionId: id,
    url: address,
    field: 'joblayouttoken'
  });
}
export function parsePaylocity(html, candidate) {
  const id = new URL(candidate.url).pathname.match(/(\d+)\/?$/)[1];
  if (!html.includes(`/Recruiting/Jobs/Apply/${id}"`)) throw new Error('岗位编号不匹配或已关闭');
  return posting(candidate, {
    title: postingText(inner(html, /<(span)\b[^>]*class="job-preview-title\b[^"]*"[^>]*>/)),
    jd: compact(inner(html, /<(div)\b[^>]*class="job-preview-details"[^>]*>/).replace(/<a\b[^>]*>Apply<\/a>/g, '')),
    url: candidate.url,
    field: 'job-preview-details'
  });
}
// University of Phoenix leaves the description out of its page data, so the text comes from the page itself.
export function parsePhoenix(html, candidate) {
  const id = new URL(candidate.url).pathname.match(/(\d+)\/?$/)[1],
    job = jobPostings(html).find(post => String(post.identifier?.value) === id);
  if (!job) throw new Error('岗位编号不匹配或已关闭');
  return posting(candidate, {
    title: postingText(inner(html, /<(h2)\b[^>]*class="headerBannerTitle\b[^"]*"[^>]*>/)),
    jd: compact(inner(html, /<(div)\b[^>]*class="detailDescription\b[^"]*"[^>]*>/).split('<div id="relatedJobs"')[0]),
    date: job.datePosted,
    url: candidate.url,
    field: 'detailDescription'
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

// Where the employer moved an old posting number; a closed posting goes to another kind of page.
async function movedTo(url, fetchImpl) {
  if (/\/\d+-[a-z]{2}_[A-Z]{2}\/?$/.test(url.pathname)) return url.href;
  const response = await fetchImpl(url.href, { redirect: 'manual', signal: AbortSignal.timeout(12000) }),
    location = response.headers.get('location');
  if (response.status >= 400) throw new Error('公开JD HTTP ' + response.status);
  const next = location && new URL(location, url);
  if (!next || next.origin !== url.origin || !/^\/job\/[^/]+\/\d+-[a-z]{2}_[A-Z]{2}\/?$/.test(next.pathname))
    throw new Error('公开页面跳转无法核实为原岗位');
  return next.href;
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
  const epic = u.pathname.match(/^\/careers\/jobs\/(\d+)\/?$/);
  if (/^(?:www\.)?epicgames\.com$/.test(u.hostname) && epic) {
    // Epic writes "BLANK,BLANK,Multiple Locations" for some postings; the index names the places.
    // Its requisition number is shared by the postings of every place, which would merge them into one.
    return { ...(await greenhouse('epicgames', epic[1])), location: candidate.location, requisitionId: '' };
  }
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
  if (SUCCESSFACTORS_BLOCKS.has(u.hostname) && /^\/job\/[^/]+\/[^/]+\/?$/.test(u.pathname)) {
    const address = await movedTo(u, fetchImpl);
    return parseSuccessFactorsBlocks(await read(address, fetchImpl), candidate, address);
  }
  if (u.hostname === 'recruiting.paylocity.com' && /^\/Recruiting\/Jobs\/Details\/\d+\/?$/i.test(u.pathname))
    return parsePaylocity(await read(u.href, fetchImpl), candidate);
  if (u.hostname === 'uop.avature.net' && /^\/careers\/JobDetail\/(?:[^/]+\/)?\d+\/?$/.test(u.pathname))
    return parsePhoenix(await read(u.href, fetchImpl), candidate);
  if (/^recruiting\d*\.ultipro\.(?:ca|com)$/.test(u.hostname) && /\/OpportunityDetail$/i.test(u.pathname))
    return parseUltipro(await read(u.href, fetchImpl), candidate);
  const bamboo = u.pathname.match(/^\/careers\/(\d+)\/?$/);
  if (/^[a-z0-9-]+\.bamboohr\.com$/.test(u.hostname) && bamboo) {
    const api = `${u.origin}/careers/${bamboo[1]}/detail`;
    return parseBamboo(await read(api, fetchImpl, 'application/json'), candidate, api);
  }
  return null;
}

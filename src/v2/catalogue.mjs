import { accessDenied, rateState, nextRateLimit } from '../detail-retry.mjs';
import { explicitJobRequirements } from '../job-requirements.mjs';
import { jobCategory } from '../job-category.mjs';
import { usRemoteEligibility } from '../job-country.mjs';
import { durationFacts } from '../duration-facts.mjs';
import { publicStructuredJob, publicJobIdentity } from '../public-structured-job.mjs';
import { EMPLOYER_SOURCES, readEmployerBoard } from '../discovery-sources.mjs';
import { readPublicJson } from '../page-reader.mjs';
import { classifyResume } from '../resume-track.mjs';
import { extractDeadline, deadlineExpired } from '../deadlines.mjs';
import { postingUrl } from '../posting-url.mjs';
import { digest, scoreFor, resumeProfile } from './resume.mjs';
import { hostedJob } from '../hosted-job.mjs';
import { officialJob } from '../official-job.mjs';
import { boardRegistry, readEmployerBoards, wantedTenants } from '../employer-boards.mjs';
import { collapseSamePostings } from './unified-opportunities.mjs';

// Public index and employer boards; no personal v1 cache or Notion data.
export const INDEX_SOURCE = {
  id: 'index',
  name: 'Simplify / Pitt CSC · 2027 Internships',
  url: 'https://github.com/SimplifyJobs/Summer2027-Internships',
  dataUrl: 'https://raw.githubusercontent.com/SimplifyJobs/Summer2027-Internships/dev/.github/scripts/listings.json'
};
// Every employer board the index has linked for a Canadian role, read directly from the employer.
export const BOARDS_SOURCE = { id: 'boards', name: '雇主招聘板直读', url: INDEX_SOURCE.url };
export async function readInternshipIndex(fetchImpl = fetch) {
  const data = await readPublicJson(INDEX_SOURCE.dataUrl, fetchImpl);
  if (!Array.isArray(data) || !data.length) throw new Error('公共索引格式异常');
  const jobs = [];
  let malformed = 0;
  for (const e of data) {
    if (
      !e ||
      !Array.isArray(e.terms) ||
      !Array.isArray(e.locations) ||
      typeof e.title !== 'string' ||
      typeof e.company_name !== 'string'
    ) {
      malformed++;
      continue;
    }
    if (!e.active || !e.is_visible || !e.terms.some(t => /^(Winter|Summer|Fall) 2027$/.test(t))) continue;
    try {
      jobs.push({
        company: e.company_name,
        title: e.title,
        url: postingUrl(e.url),
        location: e.locations.join(' / '),
        term: e.terms.join(' / '),
        jd: '',
        indexInternship: true
      });
    } catch {
      malformed++;
    }
  }
  return {
    jobs,
    raw: data.length,
    status: malformed ? 'partial' : 'complete',
    error: malformed ? '索引有无效记录' : null,
    registry: boardRegistry(data)
  };
}
const canada =
  /\b(?:canada|canadian|toronto|markham|vaughan|waterloo|ottawa|montreal|montréal|quebec|québec|vancouver|burnaby|richmond hill|scarborough|north york|newmarket|calgary|edmonton|halifax|winnipeg|saskatoon|mississauga|ontario|british columbia|alberta)\b/i;
export function catalogueJob(raw, source) {
  raw = explicitJobRequirements(raw);
  if (
    (!raw.indexInternship && !/\b(?:intern(?:ship)?|co[ -]?op)\b/i.test(raw.title || '')) ||
    !(canada.test(raw.location || '') || /\bremote\b/i.test(raw.location || '') || usRemoteEligibility(raw).eligible)
  )
    return null;
  const classification = classifyResume(raw);
  // Keep any role a category can name (CS/Data tracks, embedded, AI/ML, hardware, business analysis).
  if (classification.track === 'unknown' && jobCategory({ ...raw, classification }).primary === 'unknown') return null;
  const url = postingUrl(raw.url);
  if (!url || String(raw.jd || '').length > 60000) return null;
  return {
    id: digest(url),
    company: String(raw.company || source.name).slice(0, 200),
    title: String(raw.title).slice(0, 200),
    location: String(raw.location || '').slice(0, 500),
    url,
    jd: String(raw.jd || '').slice(0, 60000),
    durationText: String(raw.durationText || '').slice(0, 2000),
    durationMonths: raw.durationMonths ?? null,
    durationRange: raw.durationRange || null,
    fullJd: raw.fullJd === true ? true : raw.fullJd === false ? false : null,
    jdCompleteness: raw.jdCompleteness || null,
    officialTitle: String(raw.officialTitle || '').slice(0, 200),
    durationSource: raw.durationSource || null,
    fieldEvidence: raw.fieldEvidence || null,
    durationEvidence: raw.durationEvidence || null,
    duration: String(raw.duration || '').slice(0, 2000),
    sourceEvidence: raw.sourceEvidence || null,
    durationInfo: durationFacts(raw),
    salary: String(raw.salary || '未披露').slice(0, 500),
    workMode: raw.workMode || 'unknown',
    detailRateLimit: raw.detailRateLimit || null,
    detailRetryAt: raw.detailRetryAt || null,
    detailAccessDenied: raw.detailAccessDenied || false,
    detailFetchUrl: raw.detailFetchUrl || null,
    postedAt: raw.postedAt || null,
    postedAtKind: raw.postedAtKind || null,
    detailError: raw.detailError || null,
    requisitionId: String(
      raw.requisitionId || (new URL(url).hostname === 'careers.amd.com' ? publicJobIdentity(url) : '')
    ).slice(0, 100),
    term: String(raw.term || '').slice(0, 100),
    ...extractDeadline(raw),
    classification,
    jobCategory: jobCategory(raw),
    source: { id: source.id, name: source.name, url: source.url },
    ...(raw.boardId ? { boardId: raw.boardId } : {})
  };
}
export function catalogueDetailTarget(raw) {
  const u = new URL(raw.url);
  if (
    u.protocol === 'https:' &&
    !u.port &&
    !u.username &&
    !u.password &&
    u.hostname === 'careers.amd.com' &&
    /^\/(?:careers-home\/)?jobs\/\d+\/?$/.test(u.pathname)
  ) {
    u.pathname = '/careers-home/jobs/' + publicJobIdentity(raw.url);
    return { ...raw, url: u.href };
  }
  return raw;
}
const accessScope = job => {
  const u = new URL(job.detailFetchUrl || job.url);
  return u.hostname === 'careers.amd.com'
    ? u.origin + (u.pathname.startsWith('/careers-home/jobs/') ? '/careers-home/jobs/' : '/jobs/')
    : u.hostname;
};
export async function readCatalogueDetail(raw, fetchImpl = fetch) {
  const u = new URL(raw.url);
  let adapted = catalogueDetailTarget(raw);
  if (u.hostname === 'jobs.ashbyhq.com' && u.protocol === 'http:' && !u.port && !u.username && !u.password)
    adapted = { ...raw, url: raw.url.replace(/^http:/, 'https:') };
  if (u.hostname === 'app.careerpuck.com' && u.protocol === 'https:' && !u.port && !u.username && !u.password) {
    const m = u.pathname.match(/^\/job-board\/lyft\/job\/(\d+)$/);
    if (m && u.searchParams.get('gh_jid') === m[1])
      adapted = { ...raw, url: 'https://job-boards.greenhouse.io/lyft/jobs/' + m[1] };
  }
  const guardedFetch = async (...args) => {
    const response = await fetchImpl(...args);
    if (response.status === 429) {
      const error = new Error('来源返回 HTTP 429');
      error.status = 429;
      error.receivedAt = Date.now();
      error.retryAfter = response.headers?.get?.('retry-after') || null;
      throw error;
    }
    return response;
  };
  const detail =
    (await officialJob(adapted, guardedFetch)) ||
    (await hostedJob(adapted, guardedFetch)) ||
    (await publicStructuredJob(adapted, guardedFetch));
  return detail
    ? {
        ...detail,
        url: raw.url,
        detailFetchUrl: adapted.url,
        detailAccessDenied: false,
        detailRateLimit: null,
        detailRetryAt: null,
        detailError: null,
        jdCompleteness:
          detail.fullJd === true
            ? 'full'
            : /JobPosting/i.test(detail.sourceEvidence?.field || '')
              ? 'official-description'
              : 'official-detail'
      }
    : null;
}
const HOUR = 60 * 60 * 1000;
// Reads posting details one at a time per host. A host that refuses access is not asked again, and after
// an HTTP 429 the reads already queued for that host stop at once; there are no timers or automatic retries.
// Workday employers each have their own host, so refusals in a row there also stop the other Workday hosts.
const STOP_AFTER = 5;
// After that Workday is left alone for a while, also by later refreshes.
const WORKDAY_REST = 3 * HOUR;
const onWorkday = job => /\.myworkdayjobs\.com$/.test(new URL(job.url).hostname);
class DetailReader {
  constructor(read, cachedJobs, now, workdayRests) {
    Object.assign(this, { read, now, queues: new Map(), rates: new Map() });
    this.workdayRefusals = workdayRests ? STOP_AFTER : 0;
    this.denied = new Set(cachedJobs.filter(accessDenied).map(accessScope));
    for (const job of cachedJobs) {
      const state = rateState(job),
        scope = accessScope(job);
      if (state && (!this.rates.has(scope) || state.nextRetryAt > this.rates.get(scope).nextRetryAt))
        this.rates.set(scope, state);
    }
  }
  refuses(job) {
    return this.denied.has(accessScope({ ...job, detailFetchUrl: catalogueDetailTarget(job).url }));
  }
  // Postings without a JD go first; among them the host asked longest ago, so every employer gets its turn.
  inTurn(records, cached) {
    const known = raw => (raw?.url && cached.get(postingUrl(raw.url))?.jd ? 1 : 0),
      asked = raw => (raw?.url && this.rates.get(accessScope(catalogueDetailTarget(raw)))?.lastAttemptAt) || 0;
    return [...records].sort((a, b) => known(a) - known(b) || asked(a) - asked(b));
  }
  async get(raw) {
    const scope = accessScope({ ...raw, detailFetchUrl: catalogueDetailTarget(raw).url }),
      earlier = this.queues.get(scope) || Promise.resolve(),
      work = earlier.catch(() => {}).then(() => this.request(raw, scope));
    this.queues.set(scope, work);
    try {
      return await work;
    } finally {
      if (this.queues.get(scope) === work) this.queues.delete(scope);
    }
  }
  async request(raw, scope) {
    if (accessDenied(raw) || this.denied.has(scope)) {
      this.denied.add(scope);
      throw Object.assign(new Error('此前访问被拒绝，停止自动重试'), { accessStopped: true });
    }
    const state = this.rates.get(scope);
    if (state?.nextRetryAt > this.now)
      throw Object.assign(new Error('来源返回 HTTP 429（冷却中，沿用已有正文）'), { detailRateLimit: state });
    if (onWorkday(raw) && this.workdayRefusals >= STOP_AFTER)
      throw Object.assign(new Error('来源返回 HTTP 429（本次已停止请求 Workday）'), {
        detailRateLimit: state || {
          status: 429,
          attempts: 0,
          lastAttemptAt: 0,
          nextRetryAt: this.now,
          retryAfter: null
        }
      });
    try {
      const detail = await this.read(raw);
      if (onWorkday(raw)) this.workdayRefusals = 0;
      this.rates.delete(scope);
      return detail;
    } catch (error) {
      if (error.status === 429 || /HTTP 429\b/.test(error.message)) {
        error.detailRateLimit = nextRateLimit(error, state, this.now);
        this.rates.set(scope, error.detailRateLimit);
        if (onWorkday(raw)) this.workdayRefusals++;
      } else if (/HTTP (?:401|403)\b/.test(error.message)) this.denied.add(scope);
      throw error;
    }
  }
}
const DETAIL_FIELDS = [
  'title',
  'location',
  'workMode',
  'deadline',
  'deadlineEvidence',
  'jd',
  'requisitionId',
  'sourceEvidence',
  'fieldEvidence',
  'duration',
  'durationText',
  'durationMonths',
  'durationRange',
  'fullJd',
  'jdCompleteness',
  'officialTitle',
  'durationSource',
  'durationEvidence'
];
// A detail read in the last day is good enough to reuse. Workday allows few reads, so there it is a week,
// even when a later read was refused: those reads go to postings that have no JD yet.
function freshDetail(previous, now) {
  if (!previous?.jd) return false;
  const age = now - Date.parse(previous.sourceEvidence?.retrievedAt || previous.sourceUpdatedAt || ''),
    limited = Boolean(rateState(previous));
  if (age < 0 || (previous.detailError && !limited)) return false;
  return onWorkday(previous) ? age < 7 * 24 * HOUR : !limited && age < 24 * HOUR;
}
// Fills in the full JD: from the last refresh, or from the employer unless it asked us to wait or stop.
async function withDetail(job, { raw, source, previous, details, now }) {
  if (freshDetail(previous, now)) {
    const reusable = DETAIL_FIELDS.filter(
      key => previous[key] && (!['deadline', 'deadlineEvidence'].includes(key) || !job.deadline)
    );
    return { ...job, ...Object.fromEntries(reusable.map(key => [key, previous[key]])) };
  }
  if (details.refuses(job))
    return {
      ...job,
      detailFetchUrl: catalogueDetailTarget(job).url,
      detailAccessDenied: true,
      detailError: previous?.detailError || '此前访问被拒绝，停止自动重试'
    };
  if (previous?.detailRetryAt > now)
    return {
      ...job,
      detailError: previous.detailError,
      detailRetryAt: previous.detailRetryAt,
      detailRateLimit: rateState(previous)
    };
  try {
    const detail = await details.get(raw);
    return detail?.jd
      ? catalogueJob({ ...raw, ...detail }, source)
      : { ...job, detailError: '来源暂未支持完整JD', detailRetryAt: now + HOUR };
  } catch (error) {
    return {
      ...job,
      detailFetchUrl: catalogueDetailTarget(job).url,
      detailAccessDenied: Boolean(error.accessStopped) || /HTTP (?:401|403)\b/.test(error.message),
      detailRateLimit: error.detailRateLimit || null,
      detailError: '正文读取失败：' + error.message,
      detailRetryAt: error.detailRateLimit?.nextRetryAt || now + HOUR
    };
  }
}
// Runs work(item) for every item, at most `width` at a time.
async function inParallel(items, width, work) {
  let next = 0;
  const lane = async () => {
    while (next < items.length) await work(items[next++]);
  };
  await Promise.all(Array.from({ length: width }, lane));
}
// One refresh: read every source, fill in details, and merge postings listed by several sources.
// A source that fails is reported in `sources` and never stops the others.
export async function fetchCatalogue({
  readBoard = readEmployerBoard,
  readDetail = readCatalogueDetail,
  readIndex = readInternshipIndex,
  readBoards = readEmployerBoards,
  sources = [INDEX_SOURCE, ...EMPLOYER_SOURCES, BOARDS_SOURCE],
  cachedJobs = [],
  boardPauses = {},
  boardVisits = {},
  now = Date.now()
} = {}) {
  const jobs = new Map(),
    statuses = [],
    cached = new Map(cachedJobs.map(j => [postingUrl(j.url), j])),
    workdayRests = boardPauses.workday?.nextRetryAt > now,
    details = new DetailReader(readDetail, cachedJobs, now, workdayRests);
  let boardsRefused = false;
  // The board list comes from the index; the boards source waits for it (an empty list if the index failed).
  let registryReady;
  const registry = new Promise(resolve => (registryReady = resolve));
  if (!sources.some(s => s.id === 'index')) registryReady([]);
  async function readSource(source) {
    if (source.id === 'boards') {
      const result = await readBoards(await registry, fetch, {
        pauses: boardPauses,
        visits: boardVisits,
        wanted: wantedTenants(cachedJobs),
        resting: workdayRests
      });
      boardsRefused = Boolean(result.workdayRefused);
      boardPauses = result.pauses || boardPauses;
      boardVisits = result.visits || boardVisits;
      return result;
    }
    if (source.id !== 'index') return readEmployer(source);
    let result;
    try {
      return (result = await readIndex());
    } finally {
      registryReady(result?.registry || []);
    }
  }
  // Employers with their own reader wait after an HTTP 429 like the learned boards do.
  const ownPauses = new Map();
  async function readEmployer(source) {
    const pause = boardPauses[source.id];
    if (pause?.nextRetryAt > now || (workdayRests && source.type === 'workday')) {
      ownPauses.set(source.id, pause);
      return { status: 'failed', limited: 1, error: 'HTTP 429' };
    }
    const result = await readBoard(source, fetch);
    const limited = /HTTP 429\b/.test(result.error || '');
    ownPauses.set(source.id, limited ? nextRateLimit({}, pause, now) : null);
    return limited ? { ...result, limited: 1 } : result;
  }
  // Adds one record to the result; null when it is not a posting in scope.
  async function addPosting(raw, source) {
    let job = catalogueJob(raw, source);
    if (!job) return null;
    if (!job.jd || raw.fullJd === false) {
      // The index and an employer board often list the same posting; read its detail once.
      const sibling = jobs.get(job.id);
      job =
        sibling?.jd && sibling.fullJd !== false
          ? { ...sibling, source: job.source }
          : await withDetail(job, { raw, source, previous: cached.get(job.url), details, now });
      if (!job) return null;
    }
    job = explicitJobRequirements(job);
    job.durationEvidence = job.durationEvidence || cached.get(job.url)?.durationEvidence;
    job.durationInfo = durationFacts(job);
    job.jobCategory = jobCategory(job);
    const old = jobs.get(job.id),
      keepOld = old && (source.id === 'index' || (!job.jd && old.jd) || (old.fullJd && !job.fullJd)),
      lineage = [...new Map([...(old?.sources || []), job.source].map(s => [s.id, s])).values()];
    jobs.set(job.id, { ...(keepOld ? old : job), sources: lineage });
    return job;
  }
  await inParallel(sources, 2, async source => {
    try {
      const result = await readSource(source),
        records = result.jobs || [];
      let count = 0,
        detailed = 0;
      await inParallel(details.inTurn(records, cached), 3, async raw => {
        try {
          const job = await addPosting(raw, source);
          if (job) count++;
          if (job?.jd) detailed++;
        } catch {
          /* An invalid external record cannot become an application URL. */
        }
      });
      statuses.push({
        id: source.id,
        name: source.id === 'boards' ? `${source.name}（${result.boards ?? 0} 个）` : source.name,
        status: result.status,
        raw: result.raw ?? records.length,
        count,
        detailed,
        ...(Array.isArray(result.failedBoards) ? { failedBoards: result.failedBoards } : {}),
        ...(result.closedBoards?.length ? { closedBoards: result.closedBoards } : {}),
        ...(result.postponedBoards?.length ? { postponedBoards: result.postponedBoards } : {}),
        ...(result.limited ? { limitedBoards: result.limited } : {}),
        error: result.error ? '来源未能完整读取，请稍后重试' : null
      });
    } catch {
      statuses.push({ id: source.id, name: source.name, status: 'failed', count: 0, error: '公开列表暂时不可读' });
    }
  });
  if (!workdayRests)
    ownPauses.set(
      'workday',
      boardsRefused || details.workdayRefusals >= STOP_AFTER
        ? { status: 429, lastAttemptAt: now, nextRetryAt: now + WORKDAY_REST }
        : null
    );
  const rest = workdayRests ? boardPauses.workday : ownPauses.get('workday'),
    boards = statuses.find(source => source.id === 'boards');
  if (rest && boards) boards.workdayRetryAt = rest.nextRetryAt;
  return {
    jobs: collapseSamePostings([...jobs.values()]),
    sources: statuses,
    boardPauses: Object.fromEntries(
      Object.entries({ ...boardPauses, ...Object.fromEntries(ownPauses) }).filter(([, pause]) => pause)
    ),
    boardVisits,
    finishedAt: new Date().toISOString()
  };
}
export function recommend(jobs, preferences, resume, now = new Date()) {
  if (preferences.jobTypes && !['intern', 'co-op', 'intern,co-op'].includes(preferences.jobTypes)) return [];
  const keywords = String(preferences.locations || '')
    .split(/[,，;；/\n]+/)
    .map(s => s.trim().toLowerCase())
    .filter(Boolean);
  const profile = resumeProfile(resume);
  return jobs
    .filter(job => job.hasSchool || !deadlineExpired(job.deadline, now))
    .filter(
      job =>
        !preferences.jobTypes ||
        preferences.jobTypes === 'intern,co-op' ||
        (preferences.jobTypes === 'intern' ? /\bintern(?:ship)?\b/i : /\bco[ -]?op\b/i).test(job.title)
    )
    .filter(
      job =>
        !preferences.direction ||
        job.classification.track === preferences.direction ||
        // Hardware sits with CS and business analysis with Data; AI/ML counts for both.
        (preferences.direction === 'cs' && ['embedded', 'hardware'].includes(jobCategory(job).primary)) ||
        (preferences.direction === 'data' && jobCategory(job).primary === 'business') ||
        (preferences.direction !== 'mixed' &&
          (job.classification.track === 'mixed' || jobCategory(job).primary === 'mixed'))
    )
    .filter(
      job => !keywords.length || keywords.some(word => `${job.location} ${job.workMode}`.toLowerCase().includes(word))
    )
    .map(job => ({ ...job, match: scoreFor(job, resume, profile) }))
    .sort((a, b) => (b.match.score ?? -1) - (a.match.score ?? -1) || a.company.localeCompare(b.company));
}

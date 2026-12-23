import { EMPLOYER_SOURCES, readEmployerBoard } from './discovery-sources.mjs';
import { planWorkday } from './board-schedule.mjs';
import { nextRateLimit } from './detail-retry.mjs';
import { workdayUrl } from './workday.mjs';

// Employer boards are learned from links the public index has already published for
// Canadian roles, never guessed: a Workday site name or ATS slug only comes from a real URL.
const CANADA =
  /\b(?:canada|ontario|quebec|québec|british columbia|alberta|toronto|markham|vaughan|waterloo|kitchener|ottawa|kanata|montreal|montréal|vancouver|burnaby|richmond hill|mississauga|oakville|calgary|edmonton|halifax|winnipeg)\b|,\s*(?:ON|BC|QC|AB|MB|NS|NB|SK|NL|PE)\b/i;
const known = new Set(EMPLOYER_SOURCES.map(s => `${s.type}:${s.board}`.toLowerCase()));

export function boardFromUrl(value) {
  let u;
  try {
    u = new URL(value);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.port || u.username || u.password) return null;
  const parts = u.pathname.split('/').filter(Boolean);
  const wd = u.hostname.match(/^([a-z0-9-]+)\.(wd\d+)\.myworkdayjobs\.com$/);
  if (wd) {
    const locale = /^[a-z]{2}-[a-z]{2}$/i.test(parts[0] || '') ? parts.shift() : null;
    if (!/^[a-z0-9_-]+$/i.test(parts[0] || '') || parts[1] !== 'job') return null;
    return {
      type: 'workday',
      board: `${wd[1]}/${parts[0]}`,
      tenant: wd[1],
      site: parts[0],
      // Keep the published locale so generated links equal the index links and merge with them.
      base: `https://${u.hostname}/${locale ? locale + '/' : ''}${parts[0]}`
    };
  }
  const slug = (re, i = 0) => (re.test(parts[i] || '') ? parts[i] : null);
  if (['boards.greenhouse.io', 'job-boards.greenhouse.io'].includes(u.hostname)) {
    const board = u.searchParams.get('for') || slug(/^[a-z0-9_-]+$/i);
    return board && /^[a-z0-9_-]+$/i.test(board) && board !== 'embed' ? { type: 'greenhouse', board } : null;
  }
  if (u.hostname === 'jobs.lever.co') return slug(/^[a-z0-9_-]+$/i) ? { type: 'lever', board: parts[0] } : null;
  if (u.hostname === 'jobs.ashbyhq.com') return slug(/^[a-z0-9_-]+$/i) ? { type: 'ashby', board: parts[0] } : null;
  return null;
}

// Workday employers that already have a posting in the saved catalogue.
export function wantedTenants(jobs) {
  const tenants = jobs.map(job => boardFromUrl(job.url)).map(board => board?.type === 'workday' && board.tenant);
  return new Set(tenants.filter(Boolean));
}

// Index entries (any term) with a Canadian location in the last `days`; one board per employer site.
export function boardRegistry(entries, { now = Date.now(), days = 400, limit = 400 } = {}) {
  const boards = new Map();
  for (const e of Array.isArray(entries) ? entries : []) {
    if (!e || typeof e.url !== 'string' || !Array.isArray(e.locations) || !e.locations.some(l => CANADA.test(l)))
      continue;
    if (!Number.isFinite(e.date_posted) || now - e.date_posted * 1000 > days * 86400000) continue;
    const board = boardFromUrl(e.url);
    if (!board || known.has(`${board.type}:${board.board}`.toLowerCase())) continue;
    const key = `${board.type}:${board.board}`.toLowerCase(),
      seen = boards.get(key);
    if (seen) {
      seen.hits++;
      seen.lastSeen = Math.max(seen.lastSeen, e.date_posted);
    } else
      boards.set(key, {
        ...board,
        id: 'board:' + key,
        name: String(e.company_name || board.board).slice(0, 200),
        url: board.base || e.url,
        hits: 1,
        lastSeen: e.date_posted
      });
  }
  return [...boards.values()].sort((a, b) => b.lastSeen - a.lastSeen || b.hits - a.hits).slice(0, limit);
}

async function workdayPage(source, body, fetchImpl) {
  const api = `https://${new URL(source.base).hostname}/wday/cxs/${source.tenant}/${source.site}/jobs`;
  const response = await fetchImpl(api, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  if (!response.ok)
    throw Object.assign(new Error(`公开列表 HTTP ${response.status}`), {
      status: response.status,
      receivedAt: Date.now(),
      retryAfter: response.headers?.get?.('retry-after') || null
    });
  const text = await response.text();
  if (text.length > 2_000_000) throw new Error('公开列表响应过大');
  const data = JSON.parse(text);
  if (!Array.isArray(data.jobPostings) || data.jobPostings.length > 20) throw new Error('公开列表格式变化');
  return { api, data };
}

// The facet id for Canada differs by tenant (locationCountry, Location_Country, locationHierarchy1…).
export function canadaFacet(facets = []) {
  for (const facet of facets) {
    for (const value of facet.values || []) {
      if (/^canada$/i.test(value.descriptor || '') && typeof value.id === 'string')
        return { [facet.facetParameter]: [value.id] };
      if (value.facetParameter && Array.isArray(value.values)) {
        const nested = canadaFacet([value]);
        if (nested) return nested;
      }
    }
  }
  return null;
}

// Keyword search is relevance-ranked, not exhaustive: read the top pages per keyword and say so.
export async function readWorkdayBoard(
  source,
  fetchImpl = fetch,
  { keywords = ['intern', 'co-op', 'student'], pages = 5 } = {}
) {
  const result = { ...source, status: 'complete', raw: 0, malformed: 0, pages: 0, jobs: [], error: null };
  const seen = new Set();
  try {
    let facets = {};
    for (const searchText of keywords) {
      for (let page = 0; page < pages; page++) {
        const { api, data } = await workdayPage(
          source,
          { appliedFacets: facets, limit: 20, offset: page * 20, searchText },
          fetchImpl
        );
        if (page === 0 && !Object.keys(facets).length) {
          const canada = canadaFacet(data.facets);
          if (canada) {
            facets = canada;
            page = -1; // restart this keyword inside Canada only
            continue;
          }
        }
        result.pages++;
        result.raw += data.jobPostings.length;
        for (const item of data.jobPostings) {
          try {
            if (
              typeof item.title !== 'string' ||
              !item.title.trim() ||
              typeof item.externalPath !== 'string' ||
              !/^\/job\//.test(item.externalPath)
            )
              throw new Error('无效职位');
            const { url } = workdayUrl(source.base + item.externalPath);
            if (seen.has(url)) continue;
            seen.add(url);
            const listed = typeof item.locationsText === 'string' ? item.locationsText : '';
            result.jobs.push({
              company: source.name,
              title: item.title.trim(),
              url,
              jd: '',
              // "2 Locations" hides the cities; inside the Canada facet the country is still known.
              location:
                Object.keys(facets).length && (!listed || /^\d+ Locations?$/i.test(listed))
                  ? `${listed || 'Locations'} · Canada`
                  : listed || 'Unknown',
              requisitionId:
                Array.isArray(item.bulletFields) && typeof item.bulletFields[0] === 'string'
                  ? item.bulletFields[0]
                  : '',
              postedAt: null,
              workMode: 'unknown',
              salary: '未披露',
              sourceEvidence: {
                url: api,
                retrievedAt: new Date().toISOString(),
                listedPosted: typeof item.postedOn === 'string' ? item.postedOn : null,
                note: 'Workday 公开招聘列表；“Posted Today”等相对时间只作提示，发布日期以详情页为准。'
              },
              discoverySources: [{ id: source.id, name: source.name, url: source.url }],
              sourceLinks: [url]
            });
          } catch {
            result.malformed++;
          }
        }
        if (data.jobPostings.length < 20) break;
      }
    }
  } catch (error) {
    result.status = result.pages ? 'partial' : 'failed';
    result.error = error.message;
    if (error.status === 429) result.rateLimit = error;
  }
  return result;
}

const lastRead = new Map();
const STOP_AFTER = 5;
const WORKDAY_AT_ONCE = 2;
// One employer can expose the same Workday posting on several sites (e.g. External and Campus).
function postingIdentity(job) {
  const m = job.url.match(/^https:\/\/([^.]+)\.wd\d+\.myworkdayjobs\.com\/(?:[a-z]{2}-[a-z]{2}\/)?[^/]+(\/job\/.+)$/i);
  return m ? `workday:${m[1]}${m[2]}`.toLowerCase() : job.url;
}
// One composite source: every learned board, a few at a time, each re-read at most every `maxAgeMs`.
// Workday boards take turns (see board-schedule.mjs). `visits` and `pauses` remember when each was read and
// which answered HTTP 429; after STOP_AFTER refusals in a row the rest wait for a later refresh.
// While Workday is `resting` none of its boards is asked.
export async function readEmployerBoards(
  registry,
  fetchImpl = fetch,
  {
    concurrency = 6,
    maxAgeMs = 6 * 3600000,
    now = Date.now(),
    cache = lastRead,
    pauses: earlierPauses = {},
    visits: earlierVisits = {},
    wanted = new Set(),
    resting = false
  } = {}
) {
  const totals = {
    status: 'complete',
    raw: 0,
    pages: 0,
    jobs: [],
    boards: registry.length,
    failed: 0,
    failedBoards: [],
    postponedBoards: [],
    closedBoards: [],
    reused: 0,
    limited: 0,
    error: null
  };
  if (!registry.length)
    return {
      ...totals,
      status: 'failed',
      error: '公共索引不可用，未能整理雇主招聘板名单',
      pauses: earlierPauses,
      visits: earlierVisits
    };
  const pauses = { ...earlierPauses },
    // Boards that left the list are forgotten.
    visits = Object.fromEntries(registry.map(b => [b.id, earlierVisits[b.id]]).filter(([, at]) => at));
  const seen = new Set();
  function add(source, result) {
    totals.raw += result.raw || 0;
    totals.pages += result.pages || 0;
    for (const job of result.jobs || []) {
      const key = postingIdentity(job);
      if (seen.has(key)) continue;
      seen.add(key);
      totals.jobs.push({ ...job, boardId: source.id });
    }
  }
  function fail(source) {
    totals.failed++;
    totals.failedBoards.push(source.id);
  }
  // HTTP 404: the employer closed or moved this board. It is looked at again on its next turn.
  const isClosed = result => result.status === 'failed' && /HTTP 404\b/.test(result.error || '');
  // Boards read a short while ago are not asked again.
  const pending = registry.filter(source => {
    const prior = cache.get(source.id);
    if (!prior || now - prior.at >= maxAgeMs) return true;
    totals.reused++;
    add(source, prior.result);
    return false;
  });
  const isWorkday = source => source.type === 'workday',
    workday = pending.filter(isWorkday),
    plan = resting
      ? { read: [], paused: [], postponed: workday }
      : planWorkday(workday, { visits, pauses, wanted, now });
  totals.postponedBoards = plan.postponed.map(source => source.id);
  plan.paused.forEach(limit);
  function limit(source) {
    totals.limited++;
    fail(source);
  }

  let refusals = 0;
  async function readWorkday(source) {
    if (refusals >= STOP_AFTER) return limit(source);
    const result = await readWorkdayBoard(source, fetchImpl);
    add(source, result);
    if (result.rateLimit) {
      refusals++;
      pauses[source.id] = nextRateLimit(result.rateLimit, pauses[source.id], now);
      return limit(source);
    }
    if (isClosed(result)) {
      visits[source.id] = now;
      totals.closedBoards.push(source.id);
      return;
    }
    if (result.status === 'failed') return fail(source);
    refusals = 0;
    delete pauses[source.id];
    visits[source.id] = now;
    cache.set(source.id, { at: now, result });
  }
  async function readOther({ id, name, type, board, url }) {
    const result = await readEmployerBoard({ id, name, type, board, url }, fetchImpl);
    add({ id }, result);
    if (isClosed(result)) totals.closedBoards.push(id);
    else if (result.status === 'failed') fail({ id });
    else cache.set(id, { at: now, result });
  }
  async function readAll(queue, width, read) {
    let next = 0;
    const lane = async () => {
      while (next < queue.length) await read(queue[next++]);
    };
    await Promise.all(Array.from({ length: Math.min(width, queue.length) }, lane));
  }
  await Promise.all([
    readAll(plan.read, Math.min(WORKDAY_AT_ONCE, concurrency), readWorkday),
    readAll(
      pending.filter(source => !isWorkday(source)),
      concurrency,
      readOther
    )
  ]);
  if (totals.failed) {
    totals.status = totals.failed === registry.length ? 'failed' : 'partial';
    totals.error = `${totals.failed} / ${registry.length} 个招聘板暂时不可读`;
  }
  return { ...totals, pauses, visits, workdayRefused: refusals >= STOP_AFTER };
}

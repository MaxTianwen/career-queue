// The public job list of one employer's Workday site.
import { workdayUrl } from './workday.mjs';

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

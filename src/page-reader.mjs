// Reading public pages and APIs: one request with a time and size limit, and the text inside the answer.
export async function readPage(
  url,
  fetchImpl,
  { label = '公开页面', accept = 'text/html', agent, timeout = 15000, limit = 2_000_000, redirect = 'error' } = {}
) {
  const response = await fetchImpl(url, {
    redirect,
    signal: AbortSignal.timeout(timeout),
    headers: { Accept: accept, ...(agent ? { 'User-Agent': agent } : {}) }
  });
  if (!response.ok) {
    const moved = response.status >= 300 && response.status < 400 ? '（页面重定向，未跟随）' : '';
    throw new Error(`${label} HTTP ${response.status}${moved}`);
  }
  const text = await response.text();
  if (text.length > limit) throw new Error(`${label}过大，超过大小限制`);
  return text;
}
export async function readPublicJson(url, fetchImpl) {
  const options = { label: '来源返回', accept: 'application/json', agent: 'CareerQueue/1.2.1', limit: 25_000_000 };
  return JSON.parse(await readPage(url, fetchImpl, options));
}

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—' };
const decode = text =>
  text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, key) => {
    if (!key.startsWith('#')) return NAMED[key.toLowerCase()] ?? all;
    const code = key[1].toLowerCase() === 'x' ? parseInt(key.slice(2), 16) : Number(key.slice(1));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });
// Plain text of a posting's HTML, which is often escaped once more by the API.
export function postingText(value) {
  return decode(
    decode(String(value || ''))
      .replace(/<li\b[^>]*>/gi, '\n• ')
      .replace(/<br\s*\/?>|<\/(p|li|h[1-6]|div)>/gi, '\n')
      .replace(/<[^>]*>/g, '')
  )
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// Every schema.org JobPosting in the page. Malformed metadata is skipped: it cannot identify a job.
export function jobPostings(html) {
  const posts = [];
  const collect = value => {
    if (Array.isArray(value)) value.forEach(collect);
    else if (value && typeof value === 'object') {
      if ([value['@type']].flat().includes('JobPosting')) posts.push(value);
      if (value['@graph']) collect(value['@graph']);
    }
  };
  for (const m of html.matchAll(/<script\b[^>]*\btype\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi))
    try {
      collect(JSON.parse(m[1]));
    } catch {}
  return posts;
}

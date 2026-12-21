// One-way push of application records to a Notion database. The local database stays the
// source of truth: rows are created or updated by key, never read back, never deleted.
import { setTimeout as delay } from 'node:timers/promises';
import { sha256Json } from '../hash.mjs';
import { channelLabel } from '../../web/v2/requirements.js';

const NOTION_VERSION = '2026-03-11';
const KEY = 'Career Queue key';
const CHANNELS = ['官网', '学校', 'LinkedIn'];

// Columns the sync writes. Missing ones are added; a column of another type stops the sync.
export const APPLICATION_SCHEMA = {
  Position: { title: {} },
  Company: { rich_text: {} },
  Stage: { select: {} },
  Applied: { date: {} },
  'Stage date': { date: {} },
  Channels: { multi_select: { options: CHANNELS.map(name => ({ name })) } },
  Location: { rich_text: {} },
  Term: { rich_text: {} },
  Duration: { rich_text: {} },
  Salary: { rich_text: {} },
  'Work mode': { rich_text: {} },
  Contact: { rich_text: {} },
  Resume: { rich_text: {} },
  'Cover letter': { rich_text: {} },
  URL: { url: {} },
  'Next step': { rich_text: {} },
  Due: { date: {} },
  Notes: { rich_text: {} },
  [KEY]: { rich_text: {} }
};

const text = value => {
  const s = String(value ?? '').slice(0, 2000);
  return { rich_text: s ? [{ type: 'text', text: { content: s } }] : [] };
};
const day = value => ({ date: value ? { start: value } : null });
const id = value => {
  const clean = String(value ?? '').replace(/-/g, '');
  if (!/^[0-9a-f]{32}$/i.test(clean)) throw new Error('Notion 数据库 ID 格式无效');
  return clean;
};

// Notion page properties for one application record (shape of store.applications()).
export function applicationProperties(row) {
  const t = row.tracking,
    f = t.facts;
  return {
    Position: {
      title: [{ type: 'text', text: { content: String(f.title || row.title || '未命名职位').slice(0, 2000) } }]
    },
    Company: text(f.company || row.company),
    Stage: { select: t.stageLabel ? { name: t.stageLabel } : null },
    Applied: day(t.appliedDate || t.appliedSeen),
    'Stage date': day(t.stageDate),
    Channels: {
      multi_select: [...new Set(row.submissions.filter(s => !s.withdrawn).map(s => channelLabel(s.channel)))].map(
        name => ({ name })
      )
    },
    Location: text(f.location),
    Term: text(f.term),
    Duration: text(f.duration),
    Salary: text(f.salary),
    'Work mode': text(f.workMode),
    Contact: text(t.contact),
    Resume: text((row.resumes || []).join(', ')),
    'Cover letter': text((row.covers || []).join(', ')),
    URL: { url: f.url || null },
    'Next step': text(t.nextStep),
    Due: day(t.due ? t.due.slice(0, 10) : ''),
    Notes: text(
      [t.appliedSeen ? `申请日期为首次发现已提交的日期（${t.appliedSeen}），非实际提交日` : '', t.notes]
        .filter(Boolean)
        .join('\n')
    ),
    [KEY]: text('cq:' + row.jobId)
  };
}

export class NotionApplications {
  constructor({ token, databaseId, fetchImpl = fetch, wait = delay }) {
    if (!token) throw new Error('缺少 NOTION_TOKEN');
    if (!databaseId) throw new Error('缺少 NOTION_APPLICATIONS_DATABASE_ID');
    this.token = token;
    this.databaseId = id(databaseId);
    this.fetch = fetchImpl;
    this.wait = wait;
    this.dataSourceId = null;
  }
  async request(method, path, body) {
    if (!/^\/(pages|databases|data_sources)(\/|$)/.test(path)) throw new Error('不允许的 Notion 接口');
    for (let attempt = 0; ; attempt++) {
      const response = await this.fetch('https://api.notion.com/v1' + path, {
        method,
        redirect: 'error',
        signal: AbortSignal.timeout(30000),
        headers: {
          Authorization: 'Bearer ' + this.token,
          'Notion-Version': NOTION_VERSION,
          'Content-Type': 'application/json'
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) })
      });
      if (response.status === 429 && attempt < 2) {
        await this.wait(Math.min(Math.max(Number(response.headers.get('retry-after')) || 1, 1), 30) * 1000);
        continue;
      }
      if (!response.ok)
        throw new Error(
          `Notion HTTP ${response.status}` +
            (response.status === 401 || response.status === 404
              ? '：请检查 token，并在 Notion 中把该数据库分享给这个集成'
              : '')
        );
      return response.json();
    }
  }
  // Resolve the database's single data source and add any missing columns.
  async prepare() {
    if (this.dataSourceId) return;
    const database = await this.request('GET', `/databases/${this.databaseId}`);
    if (database.data_sources?.length !== 1) throw new Error('该 Notion 数据库应只有一个数据源');
    this.dataSourceId = database.data_sources[0].id;
    const source = await this.request('GET', `/data_sources/${this.dataSourceId}`),
      existing = source.properties || {},
      missing = {};
    for (const [name, definition] of Object.entries(APPLICATION_SCHEMA)) {
      const type = Object.keys(definition)[0];
      if (existing[name] && existing[name].type !== type)
        throw new Error(`Notion 字段「${name}」类型应为 ${type}，请改名或删除后重试`);
      if (!existing[name]) missing[name] = definition;
    }
    if (missing.Position) {
      // A new database already has a title column; rename it rather than add a second one.
      const title = Object.entries(existing).find(([, value]) => value.type === 'title');
      if (title) {
        delete missing.Position;
        missing[title[0]] = { name: 'Position' };
      }
    }
    if (Object.keys(missing).length)
      await this.request('PATCH', `/data_sources/${this.dataSourceId}`, { properties: missing });
  }
  async findPage(key) {
    const result = await this.request('POST', `/data_sources/${this.dataSourceId}/query`, {
      page_size: 2,
      filter: { property: KEY, rich_text: { equals: key } }
    });
    if (result.results.length > 1) throw new Error(`Notion 中有两条相同记录（${key}），请先手动删除一条`);
    return result.results[0]?.id ?? null;
  }
  async upsert(pageId, properties) {
    const key = properties[KEY].rich_text[0].text.content;
    const target = pageId || (await this.findPage(key));
    if (target) {
      try {
        await this.request('PATCH', `/pages/${target}`, { properties });
        return { pageId: target, created: false };
      } catch (error) {
        // A page deleted in Notion is recreated on the next sync instead of failing forever.
        if (!pageId || !/HTTP 404/.test(error.message)) throw error;
        return this.upsert(null, properties);
      }
    }
    const page = await this.request('POST', '/pages', {
      parent: { type: 'data_source_id', data_source_id: this.dataSourceId },
      properties
    });
    return { pageId: page.id, created: true };
  }
  // Move a page to Notion's trash; one already gone counts as done.
  async archive(pageId) {
    try {
      await this.request('PATCH', `/pages/${pageId}`, { in_trash: true });
    } catch (error) {
      if (!/HTTP 404/.test(error.message)) throw error;
    }
  }
}

// Push every record whose content changed since the last sync. `state` maps jobId to
// { pageId, hash } from earlier runs; the result carries the entries to save.
export async function syncApplications(rows, state, client) {
  await client.prepare();
  const result = { created: 0, updated: 0, unchanged: 0, archived: 0, failed: [], saved: [], removed: [] };
  for (const row of rows) {
    const properties = applicationProperties(row),
      hash = sha256Json(properties),
      known = state.get(row.jobId);
    if (known?.hash === hash) {
      result.unchanged++;
      continue;
    }
    try {
      const { pageId, created } = await client.upsert(known?.pageId || null, properties);
      result[created ? 'created' : 'updated']++;
      result.saved.push({ jobId: row.jobId, pageId, hash });
    } catch (error) {
      result.failed.push({ jobId: row.jobId, company: row.company, title: row.title, message: error.message });
    }
  }
  // Records deleted locally leave their Notion page behind; move those pages to the trash.
  const current = new Set(rows.map(row => row.jobId));
  for (const [jobId, { pageId }] of state) {
    if (current.has(jobId)) continue;
    try {
      await client.archive(pageId);
      result.archived++;
      result.removed.push(jobId);
    } catch (error) {
      result.failed.push({ jobId, company: '', title: '', message: error.message });
    }
  }
  return result;
}

import { readFile } from 'node:fs/promises';
import { parseEnv } from 'node:util';
import { NotionApplications, syncApplications } from './notion-sync.mjs';
import { fail } from './store/shared.mjs';

// Notion settings live in the project's .env (never in the database), read on each use.
export const notionConfigReader = envFile => async () => {
  let local = {};
  try {
    local = parseEnv(await readFile(envFile, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const env = { ...process.env, ...local };
  return {
    token: env.NOTION_TOKEN || '',
    databaseId: env.NOTION_APPLICATIONS_DATABASE_ID || '',
    autoSync: /^(1|true|yes)$/i.test(env.NOTION_AUTO_SYNC || '')
  };
};

// One-way push of application records; one push at a time, by hand or on a timer.
export class NotionService {
  constructor(store, { config, fetchImpl, interval, logError }) {
    Object.assign(this, { store, config, fetchImpl, logError, syncing: false });
    this.timer =
      interval &&
      setInterval(() => this.autoSync().catch(error => logError('Notion 自动同步失败：' + error.message)), interval);
    this.timer?.unref();
  }
  // Unchanged rows cost no Notion calls beyond the column check.
  async push(owner, config) {
    this.syncing = true;
    try {
      const result = await syncApplications(
        this.store.applications(owner),
        this.store.notionSyncState(owner),
        new NotionApplications({ ...config, fetchImpl: this.fetchImpl })
      );
      this.store.saveNotionSync(owner, result.saved);
      this.store.removeNotionSync(owner, result.removed);
      const { saved, removed, ...summary } = result;
      return summary;
    } finally {
      this.syncing = false;
    }
  }
  // NOTION_AUTO_SYNC=1 in .env: push administrators' records on the timer. Off by default.
  async autoSync() {
    const config = await this.config();
    if (!config.autoSync || !config.token || !config.databaseId || this.syncing) return;
    for (const owner of this.store.adminIds()) {
      const result = await this.push(owner, config);
      if (result.failed.length) this.logError(`Notion 自动同步：${result.failed.length} 条失败`);
    }
  }
  async status(owner, isAdmin) {
    const config = await this.config();
    return {
      configured: Boolean(config.token && config.databaseId),
      autoSync: Boolean(this.timer && config.autoSync),
      canSync: isAdmin,
      ...this.store.notionSyncSummary(owner)
    };
  }
  // One Notion database per machine, so only the administrator pushes to it.
  async syncNow(owner, isAdmin) {
    if (!isAdmin) fail(403, '仅管理员可同步到 Notion');
    const config = await this.config();
    if (!config.token || !config.databaseId)
      fail(409, 'Notion 尚未配置：请在项目 .env 填写 NOTION_TOKEN 和 NOTION_APPLICATIONS_DATABASE_ID');
    if (this.syncing) fail(409, '正在同步，请稍候');
    let summary;
    try {
      summary = await this.push(owner, config);
    } catch (error) {
      fail(502, error.message);
    }
    return { ...summary, ...this.store.notionSyncSummary(owner) };
  }
  close() {
    clearInterval(this.timer);
  }
}

import { randomUUID } from 'node:crypto';
import { fail } from './store/shared.mjs';

// Opening the app again soon after a refresh shows what it read; the button still refreshes.
const OPEN_EVERY = 3600000;
const JUST_NOW = 15000;
// One runner per local workspace service: refreshes when the app is opened or on request.
export class CatalogueRunner {
  constructor(store, { discover }) {
    Object.assign(this, { store, discover });
    this.pending = null;
    store.db.exec(
      'CREATE TABLE IF NOT EXISTS discovery_state (id INTEGER PRIMARY KEY CHECK(id=1), payload TEXT NOT NULL)'
    );
    // Older rows may also carry fields of the removed daily schedule; only runs is read.
    const saved = JSON.parse(
      store.db.prepare('SELECT payload FROM discovery_state WHERE id=1').get()?.payload ?? '{"runs":[]}'
    );
    this.state = { runs: saved.runs };
    for (const run of this.state.runs)
      if (run.status === 'running') {
        run.status = 'interrupted';
        run.finishedAt = new Date(store.now()).toISOString();
      }
    this.persist();
  }
  persist() {
    try {
      this.store.db
        .prepare('INSERT INTO discovery_state VALUES (1,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload')
        .run(JSON.stringify(this.state));
    } catch (error) {
      this.broken = true;
      throw error;
    }
  }
  status() {
    return { broken: Boolean(this.broken), running: Boolean(this.pending), runs: this.state.runs };
  }
  requestRefresh(trigger = 'open') {
    if (!['open', 'manual'].includes(trigger)) fail(400, '刷新来源无效');
    if (this.pending) return { refreshing: true, reused: true };
    const last = this.state.runs.at(-1),
      age = last?.finishedAt ? this.store.now() - Date.parse(last.finishedAt) : Infinity,
      succeeded = ['done', 'partial'].includes(last?.status);
    if (trigger === 'open' ? age < (succeeded ? OPEN_EVERY : JUST_NOW) : succeeded && age < JUST_NOW)
      return { refreshing: false, reused: true };
    this.start(trigger).catch(() => {});
    return { refreshing: true, reused: false };
  }
  start(trigger = 'manual') {
    if (this.broken) fail(503, '运行记录异常，请修复存储后重启');
    if (this.pending) fail(409, '公开列表正在刷新，请稍后查看');
    const now = this.store.now();
    // Reserve synchronously, before network awaits.
    this.pending = Promise.resolve()
      .then(() => this.execute(trigger, now))
      .finally(() => {
        this.pending = null;
      });
    return this.pending;
  }
  async execute(trigger, started) {
    const run = { id: randomUUID(), trigger, startedAt: new Date(started).toISOString(), status: 'running' };
    this.state.runs = [...this.state.runs, run].slice(-100);
    this.persist();
    try {
      const result = await this.discover();
      if (!result.sources?.some(s => s.status === 'complete' || s.status === 'partial'))
        throw Error('所有来源均未成功读取');
      this.store.db.exec('BEGIN IMMEDIATE');
      try {
        const saved = this.store.saveCatalogue(result, { refreshId: run.id });
        Object.assign(run, {
          status: result.sources.every(s => s.status === 'complete') ? 'done' : 'partial',
          count: saved.jobs.length,
          added: saved.refreshBatch.newIds.length,
          sources: result.sources,
          finishedAt: new Date(this.store.now()).toISOString()
        });
        this.persist();
        this.store.db.exec('COMMIT');
        return saved;
      } catch (error) {
        this.store.db.exec('ROLLBACK');
        throw error;
      }
    } catch (error) {
      // Reload committed state so a failed completion transaction cannot claim success.
      this.state = {
        runs: JSON.parse(this.store.db.prepare('SELECT payload FROM discovery_state WHERE id=1').get().payload).runs
      };
      Object.assign(
        this.state.runs.find(r => r.id === run.id),
        { status: 'failed', finishedAt: new Date(this.store.now()).toISOString(), error: '搜索未完成，保留上次结果' }
      );
      this.persist();
      fail(503, '搜索未完成，保留上次结果，可稍后重试');
    }
  }
}

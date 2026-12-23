import { sha256 as digest } from '../hash.mjs';
const reject = (status, message, retryAfter) => {
  throw Object.assign(new Error(message), { status, ...(retryAfter ? { retryAfter } : {}) });
};
// Request limits, kept across restarts. Buckets are stored hashed: never a client IP address or a plain account name.
export class WorkspaceSecurity {
  constructor(store) {
    this.db = store.db;
    this.now = () => store.now();
    // An account disabled by an earlier version stays signed out; a password change moves auth_revision on.
    const columns = this.db.prepare('PRAGMA table_info(users)').all();
    if (!columns.some(c => c.name === 'disabled_at')) this.db.exec('ALTER TABLE users ADD COLUMN disabled_at INTEGER');
    if (!columns.some(c => c.name === 'auth_revision'))
      this.db.exec('ALTER TABLE users ADD COLUMN auth_revision INTEGER NOT NULL DEFAULT 0');
    this.db.exec(`CREATE TABLE IF NOT EXISTS security_limits(bucket TEXT NOT NULL,at INTEGER NOT NULL);
   CREATE INDEX IF NOT EXISTS security_limits_bucket ON security_limits(bucket,at);`);
  }
  reserve(limits) {
    const now = this.now();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('DELETE FROM security_limits WHERE at<=?').run(now - 900000);
      for (const [name, max, window] of limits) {
        const row = this.db
          .prepare('SELECT count(*) n,min(at) first FROM security_limits WHERE bucket=? AND at>?')
          .get(digest(name), now - window);
        if (row.n >= max)
          reject(429, '请求过多，请稍后重试', Math.max(1, Math.ceil((row.first + window - now) / 1000)));
      }
      for (const [name] of limits) this.db.prepare('INSERT INTO security_limits VALUES(?,?)').run(digest(name), now);
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }
  auth(name, source) {
    this.reserve([
      [
        'auth-account:' +
          String(name || '')
            .trim()
            .toLowerCase()
            .slice(0, 40),
        20,
        900000
      ],
      ['auth-source:' + source, 100, 900000],
      ['auth-global', 400, 900000]
    ]);
  }
  resource(owner, kind) {
    const limits = { upload: 30, parse: 30, preview: 120, refresh: 20 };
    this.reserve([
      ['resource:' + kind + ':' + owner, limits[kind], 300000],
      ['resource-global:' + kind, limits[kind] * 10, 300000]
    ]);
  }
}

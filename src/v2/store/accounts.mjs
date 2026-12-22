// Accounts, sessions, passwords and saved preferences.
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { sha256 as hash } from '../../hash.mjs';
import { key, SESSION_MS, fail, credentials } from './shared.mjs';

export class AccountStore {
  registrationOpen() {
    return this.db.prepare("SELECT value FROM settings WHERE name='registration_open'").get().value === 1;
  }
  setRegistration(owner, open) {
    this.security.admin(owner);
    if (typeof open !== 'boolean') fail(400, '注册设置不正确');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare("UPDATE settings SET value=? WHERE name='registration_open'").run(open ? 1 : 0);
      this.security.event(owner, open ? 'registration-opened' : 'registration-closed', 'registration');
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    return { registrationOpen: this.registrationOpen() };
  }
  // Local operator entry point only: never exposed by registration or any HTTP route.
  async createAdmin(input) {
    const { username, password } = credentials(input);
    if (this.db.prepare('SELECT id FROM users WHERE username=?').get(username))
      fail(409, '账号已存在，不覆盖密码或提升原账号权限');
    const salt = randomBytes(16).toString('hex'),
      derived = await key(password, salt),
      id = randomUUID();
    const result = this.db
      .prepare("INSERT OR IGNORE INTO users(id,username,salt,password_hash,role) VALUES (?,?,?,?,'admin')")
      .run(id, username, salt, derived.toString('hex'));
    if (!result.changes) fail(409, '账号已存在，不覆盖密码或提升原账号权限');
    return { id, username, role: 'admin' };
  }
  reserveAuth(username, source = 'local') {
    if (this.authBusy >= 2) throw Object.assign(new Error('登录处理中，请稍后重试'), { status: 429, retryAfter: 2 });
    this.security.auth(username, source);
  }
  async authenticate(input, register = false, source = 'local') {
    this.reserveAuth(input.username, source);
    if (register && !input.invitation && !this.registrationOpen())
      fail(403, '当前已关闭注册，请使用邀请或已有账号登录');
    const { username, password } = credentials(input);
    this.authBusy++;
    try {
      let user = this.db.prepare('SELECT * FROM users WHERE username = ?').get(username);
      const salt = user?.salt ?? randomBytes(16).toString('hex');
      const derived = await key(password, salt);
      const token = randomBytes(32).toString('hex'),
        csrf = randomBytes(32).toString('hex');
      this.db.exec('BEGIN IMMEDIATE');
      try {
        if (register) {
          const invite = input.invitation ? this.security.invitation(input.invitation, username) : null;
          if (!invite && !this.registrationOpen()) fail(403, '当前已关闭注册，请使用邀请或已有账号登录');
          if (user) fail(409, '此账号不可注册，请换一个账号或登录');
          if (this.db.prepare("SELECT count(*) n FROM users WHERE role='member'").get().n >= 30)
            fail(409, '试用名额已满（最多 30 个普通账号）；已有账号请返回登录，或稍后再试。停用账号仍保留名额。');
          user = { id: randomUUID(), username, role: 'member' };
          const result = this.db
            .prepare('INSERT OR IGNORE INTO users(id,username,salt,password_hash) VALUES (?,?,?,?)')
            .run(user.id, username, salt, derived.toString('hex'));
          if (!result.changes) fail(409, '此账号不可注册，请换一个账号或登录');
          if (invite) this.security.consume(invite, user.id);
        } else {
          if (!user || user.disabled_at !== null || !timingSafeEqual(derived, Buffer.from(user.password_hash, 'hex')))
            fail(401, '账号或密码不正确');
          const current = this.db
            .prepare('SELECT password_hash,disabled_at,auth_revision FROM users WHERE id=?')
            .get(user.id);
          if (
            !current ||
            current.disabled_at !== null ||
            current.auth_revision !== user.auth_revision ||
            current.password_hash !== user.password_hash
          )
            fail(401, '账号状态或密码已变化，请重新登录');
        }
        this.db.prepare('DELETE FROM sessions WHERE user_id=? OR expires<=?').run(user.id, this.now());
        this.db
          .prepare('INSERT INTO sessions VALUES (?,?,?,?)')
          .run(hash(token), user.id, csrf, this.now() + SESSION_MS);
        this.db.exec('COMMIT');
      } catch (error) {
        this.db.exec('ROLLBACK');
        throw error;
      }
      return {
        token,
        csrf,
        expires: this.now() + SESSION_MS,
        user: { id: user.id, username: user.username, role: user.role }
      };
    } finally {
      this.authBusy--;
    }
  }
  session(token) {
    if (!/^[a-f0-9]{64}$/.test(token ?? '')) return null;
    return (
      this.db
        .prepare(
          `SELECT s.user_id id, u.username, u.role, s.csrf, s.expires FROM sessions s
      JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires>? AND u.disabled_at IS NULL`
        )
        .get(hash(token), this.now()) ?? null
    );
  }
  logout(token) {
    this.db.prepare('DELETE FROM sessions WHERE token_hash=?').run(hash(token));
  }
  replacePassword(user, salt, derived, token) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (token && this.session(token)?.id !== user.id) fail(401, '会话已失效，请重新登录');
      const changed = this.db
        .prepare('UPDATE users SET salt=?,password_hash=?,auth_revision=auth_revision+1 WHERE id=? AND password_hash=?')
        .run(salt, derived.toString('hex'), user.id, user.password_hash);
      if (!changed.changes) fail(409, '密码已被其他操作更新，请重新登录或重试');
      this.db.prepare('DELETE FROM sessions WHERE user_id=?').run(user.id);
      this.db.prepare('DELETE FROM pdf_reviews WHERE user_id=?').run(user.id);
      this.db.prepare('DELETE FROM account_email_tokens WHERE subject=?').run(user.id);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  async changePassword(token, input) {
    const session = this.session(token);
    if (!session) fail(401, '请重新登录');
    this.reserveAuth(session.username);
    const { password } = credentials({ username: session.username, password: input.newPassword });
    credentials({ username: session.username, password: input.currentPassword });
    if (password !== input.confirmPassword) fail(400, '两次新密码不一致');
    if (password === input.currentPassword) fail(400, '新密码应与当前密码不同');
    this.authBusy++;
    try {
      const user = this.db.prepare('SELECT * FROM users WHERE id=?').get(session.id);
      const current = await key(input.currentPassword, user.salt);
      if (!timingSafeEqual(current, Buffer.from(user.password_hash, 'hex'))) fail(400, '当前密码不正确，密码未修改');
      const salt = randomBytes(16).toString('hex'),
        derived = await key(password, salt);
      this.replacePassword(user, salt, derived, token);
      return { ok: true };
    } finally {
      this.authBusy--;
    }
  }
  // Local filesystem operator only; no HTTP route calls this method.
  async resetPassword(input) {
    const { username, password } = credentials(input);
    const user = this.db.prepare('SELECT * FROM users WHERE username=?').get(username);
    if (!user) fail(404, '账号不存在，未创建新账号');
    const salt = randomBytes(16).toString('hex'),
      derived = await key(password, salt);
    this.replacePassword(user, salt, derived);
    return { username: user.username };
  }
  // Read-only: no screen edits these any more, but saved values still filter postings.
  preferences(owner) {
    return JSON.parse(this.db.prepare('SELECT preferences FROM users WHERE id=?').get(owner).preferences);
  }
  adminIds() {
    return this.db
      .prepare("SELECT id FROM users WHERE role='admin'")
      .all()
      .map(row => row.id);
  }
  usage(owner) {
    const files = this.db
      .prepare('SELECT count(*) count,coalesce(sum(size),0) bytes FROM files WHERE user_id=?')
      .get(owner);
    return {
      files: { ...files, maxCount: 20, maxBytes: 20 * 1024 * 1024 },
      jobs: { count: this.db.prepare('SELECT count(*) n FROM jobs WHERE user_id=?').get(owner).n, maxCount: 500 }
    };
  }
}

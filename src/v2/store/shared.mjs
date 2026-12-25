// Validation and constants used by every part of the store.
import { scrypt } from 'node:crypto';
import { promisify } from 'node:util';
import { torontoDate } from '../../toronto-date.mjs';

const derive = promisify(scrypt);
export const key = (password, salt) => derive(password, salt, 64, { N: 65536, r: 8, p: 2, maxmem: 96 * 1024 * 1024 });
export const SESSION_MS = 8 * 60 * 60 * 1000;
export const FILE_BYTES = 5 * 1024 * 1024;
export function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}
export function textField(value, max, required = false) {
  if (typeof value !== 'string' || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value))
    fail(400, '字段内容或长度不正确');
  const result = value.trim();
  if (required && !result) fail(400, '请填写必填内容');
  return result;
}
export function credentials(input) {
  const username = textField(input.username, 40, true).toLowerCase();
  if (!/^[a-z0-9][a-z0-9_.-]{2,39}$/.test(username)) fail(400, '账号需为 3–40 位英文、数字、点、横线或下划线');
  if (typeof input.password !== 'string' || input.password.length < 12 || input.password.length > 128)
    fail(400, '密码需为 12–128 个字符');
  return { username, password: input.password };
}
export function jobFields(input) {
  const fields = Object.fromEntries(
    ['company', 'title', 'location', 'url', 'notes'].map(name => [
      name,
      textField(
        input[name] ?? '',
        name === 'notes' ? 5000 : name === 'url' ? 2000 : 200,
        ['company', 'title'].includes(name)
      )
    ])
  );
  fields.jd = textField(input.jd ?? '', 60000);
  if (fields.url) {
    let url;
    try {
      url = new URL(fields.url);
    } catch {
      fail(400, '请填写完整的 HTTPS 岗位链接');
    }
    if (url.protocol !== 'https:' || url.username || url.password) fail(400, '岗位链接仅支持无账号信息的 HTTPS 地址');
    fields.url = url.href;
  }
  return fields;
}
export function submissionDate(value, now, timezoneOffset) {
  if (timezoneOffset !== undefined && (!Number.isInteger(timezoneOffset) || Math.abs(timezoneOffset) > 840))
    fail(400, '本地时区偏移不正确');
  const today =
    timezoneOffset === undefined ? torontoDate(now) : new Date(now - timezoneOffset * 60000).toISOString().slice(0, 10);
  const date = textField(value, 10, true);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    !Number.isFinite(Date.parse(date)) ||
    new Date(date).toISOString().slice(0, 10) !== date ||
    date > today
  )
    fail(400, '请填写有效的实际提交日期，不能是未来日期');
  return date;
}
export function requestIdentifier(value) {
  const id = textField(value, 36, true);
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(id))
    fail(400, '操作标识不正确，请刷新后重试');
  return id;
}
// Pages make a new request id whenever the input changes, so a known id is the same click sent twice.
export function repeatedRequest(db, table, owner, requestId) {
  return Boolean(db.prepare(`SELECT 1 FROM ${table} WHERE user_id=? AND request_id=?`).get(owner, requestId));
}

// Links the app creates itself (not a person confirming a match) never count as an explicit official-site match.
export const START_LINK_REASON = '本人从学校职位开始准备',
  PORTAL_LINK_REASON = '学校 Portal 显示已提交，自动建立关联';
export const AUTO_LINK_REASONS = new Set([START_LINK_REASON, PORTAL_LINK_REASON]);
// linkedin.com or a subdomain (www., ca.), any path.
export function isLinkedInUrl(url) {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === 'linkedin.com' || host.endsWith('.linkedin.com');
  } catch {
    return false;
  }
}

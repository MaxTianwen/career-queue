import { $ } from './dom.js';
import { invalidatesViews, viewLoader } from './page-stability.js';

// The signed-in account. epoch grows on every sign-out, so a slow answer for the previous account is dropped.
export const session = { account: null, csrf: '', epoch: 0, busy: false };
let sessionEnded = () => {};
export function onSessionEnd(handler) {
  sessionEnded = handler;
}
export const viewReads = viewLoader();
export const readView = (key, load, options) => viewReads.run(key, load, options);

export async function api(path, { method = 'GET', value, file, kind, signal } = {}) {
  const captured = session.epoch;
  const headers = { 'X-CQ-CSRF': session.csrf };
  if (value) headers['Content-Type'] = 'application/json';
  if (file) {
    headers['Content-Type'] = 'application/octet-stream';
    headers['X-File-Name'] = encodeURIComponent(file.name);
    if (kind) headers['X-File-Kind'] = kind;
  }
  const response = await fetch(path, {
    method,
    headers,
    signal,
    credentials: 'same-origin',
    cache: 'no-store',
    body: file || (value ? JSON.stringify(value) : undefined)
  });
  // A literal JSON null is a valid answer (e.g. no active resume); only an unparseable body is an error.
  const data = await response.json().catch(() => undefined);
  if (captured !== session.epoch) throw new Error('账号已切换，请重试');
  if (!response.ok) {
    if (session.account && [401, 403].includes(response.status)) sessionEnded('会话已结束或账号已切换，请重新登录。');
    throw new Error(data?.error || '请求失败，请重试');
  }
  if (data === undefined) throw new Error('服务响应无法读取，请重试');
  if (invalidatesViews(path, method)) viewReads.invalidate();
  return data;
}
export function setBusy(value) {
  session.busy = value;
  for (const element of document.querySelectorAll('button,input,select,textarea'))
    element.disabled = value || element.dataset.fileDeleteBlocked === 'true' || element.dataset.fileArchived === 'true';
}
// Runs one user action at a time and shows its progress or error in a status line.
export async function action(status, run) {
  if (session.busy) return;
  const captured = session.epoch,
    statusNode = typeof status === 'string' ? $(status) : status;
  setBusy(true);
  statusNode.dataset.state = 'loading';
  statusNode.setAttribute('aria-busy', 'true');
  statusNode.textContent = '处理中…';
  try {
    await run();
  } catch (error) {
    if (captured === session.epoch) {
      statusNode.dataset.state = 'error';
      statusNode.textContent = error.message;
    }
  } finally {
    if (statusNode.dataset.state === 'loading') statusNode.dataset.state = 'success';
    statusNode.removeAttribute('aria-busy');
    setBusy(false);
    const focus = statusNode.dataset.focus;
    delete statusNode.dataset.focus;
    if (focus) $(focus)?.focus();
  }
}
const reading = new WeakMap();
// Loads a page in the background; a failure keeps what is already shown.
export async function backgroundRead(selector, run) {
  const status = $(selector),
    ticket = { epoch: session.epoch };
  reading.set(status, ticket);
  try {
    await run();
    if (ticket.epoch === session.epoch && reading.get(status) === ticket) status.dataset.state = 'success';
  } catch (error) {
    if (ticket.epoch === session.epoch && reading.get(status) === ticket) {
      status.dataset.state = 'error';
      status.textContent = '读取未完成，已有内容保留；可重新切页或手动刷新重试。' + error.message;
    }
  }
}

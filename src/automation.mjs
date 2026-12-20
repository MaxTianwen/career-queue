import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { resolve } from 'node:path';

const exec = promisify(execFile);
export function openclawArgs(root, args = []) {
  return [
    '--require',
    resolve(root, 'scripts/hide-background-windows.cjs'),
    resolve(root, 'private/openclaw-runtime/node_modules/openclaw/openclaw.mjs'),
    ...args
  ];
}
export function openclawEnv(root) {
  // Keep this Gateway separate from any personal OpenClaw account and providers.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) =>
      /^(path|pathext|systemroot|windir|temp|tmp|userprofile|appdata|localappdata|comspec|processor_architecture)$/i.test(
        key
      )
    )
  );
  return {
    ...env,
    OPENCLAW_STATE_DIR: resolve(root, 'private/openclaw-state'),
    OPENCLAW_CONFIG_PATH: resolve(root, 'private/openclaw-state/openclaw.json')
  };
}
export async function openclaw(root, args, { timeout = 45000 } = {}) {
  const { stdout } = await exec(process.execPath, openclawArgs(root, [...args, '--json']), {
    cwd: resolve(root, 'private'),
    env: openclawEnv(root),
    windowsHide: true,
    timeout,
    maxBuffer: 1024 * 1024
  });
  const start = stdout.indexOf('{');
  if (start < 0) throw new Error('OpenClaw 未返回有效状态');
  return JSON.parse(stdout.slice(start));
}
export async function networkAvailable() {
  // Either independent public source responding proves connectivity; HTTP errors are
  // source failures, not evidence that the computer is offline.
  const checks = ['https://raw.githubusercontent.com', 'https://boards-api.greenhouse.io'].map(async url => {
    const response = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(8000) });
    await response.body?.cancel();
    return true;
  });
  try {
    return await Promise.any(checks);
  } catch {
    return false;
  }
}

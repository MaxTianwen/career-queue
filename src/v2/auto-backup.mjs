import { mkdir, readdir, readFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { backupWorkspace } from './backup.mjs';

const PREFIX = 'auto-';
const DAY = 24 * 60 * 60 * 1000;

// Completed backups (manual or automatic) in `dir`, newest first. A folder without a
// readable manifest is an interrupted backup and is ignored.
export async function listBackups(dir) {
  let names;
  try {
    names = await readdir(dir);
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  const backups = [];
  for (const name of names) {
    try {
      const manifest = JSON.parse(await readFile(resolve(dir, name, 'manifest.json'), 'utf8'));
      backups.push({ name, createdAt: manifest.createdAt, auto: name.startsWith(PREFIX) });
    } catch {}
  }
  return backups.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

// Back up when the newest backup is older than a day, then keep only the newest `keep`
// automatic backups. Manual backups are never removed.
export async function autoBackup({ source, dir, keep = 7, now = Date.now() }) {
  const backups = await listBackups(dir);
  if (backups[0] && now - Date.parse(backups[0].createdAt) < DAY) return null;
  await mkdir(dir, { recursive: true });
  const name = PREFIX + new Date(now).toISOString().replaceAll(':', '-');
  await backupWorkspace(source, resolve(dir, name));
  const autos = (await listBackups(dir)).filter(backup => backup.auto);
  for (const old of autos.slice(keep)) await rm(resolve(dir, old.name), { recursive: true });
  return name;
}

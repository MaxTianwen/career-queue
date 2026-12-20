import { writeFile, mkdir, rename } from 'node:fs/promises';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';

export const TIME_ZONE = 'America/Toronto';
export function torontoDay(date) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(date);
}
export function scheduledAt(day) {
  // 09:00 is outside the DST transition hours; calculate the offset on that date.
  const noon = new Date(`${day}T12:00:00Z`);
  const hour = Number(
    new Intl.DateTimeFormat('en-GB', { timeZone: TIME_ZONE, hour: '2-digit', hourCycle: 'h23' }).format(noon)
  );
  return new Date(`${day}T${String(21 - hour).padStart(2, '0')}:00:00Z`).toISOString();
}
export async function atomicJson(path, value) {
  await mkdir(dirname(path), { recursive: true });
  const temp = `${path}.${randomUUID()}.tmp`;
  await writeFile(temp, JSON.stringify(value, null, 2), { flag: 'wx' });
  // Windows antivirus/indexers may briefly hold the destination after a read.
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(temp, path);
      break;
    } catch (e) {
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(e.code) || attempt >= 4) throw e;
      await new Promise(r => setTimeout(r, 50 * (attempt + 1)));
    }
  }
}

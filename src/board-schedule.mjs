// Which Workday boards one refresh reads. A refresh runs every time the app is opened, so asking all of
// them each time is what gets the program rate-limited; they take turns instead.
const HOUR = 3600000;
export const BOARDS_PER_HOUR = 30;
// An employer with a posting already on the list is read about daily, the others every three days.
const WANTED_EVERY = 20 * HOUR;
const OTHER_EVERY = 72 * HOUR;

// `visits` holds when each board was last read, `pauses` which boards answered HTTP 429.
// read: this refresh, most overdue first; paused: asked us to wait; postponed: not their turn yet.
export function planWorkday(boards, { visits = {}, pauses = {}, wanted = new Set(), now }) {
  const lastTry = board => Math.max(visits[board.id] || 0, pauses[board.id]?.lastAttemptAt || 0),
    every = board => (wanted.has(board.tenant) ? WANTED_EVERY : OTHER_EVERY),
    overdue = board => (now - lastTry(board)) / every(board);
  const paused = boards.filter(board => pauses[board.id]?.nextRetryAt > now),
    due = boards
      .filter(board => !paused.includes(board) && now - (visits[board.id] || 0) >= every(board))
      .sort((a, b) => overdue(b) - overdue(a)),
    triedThisHour = boards.filter(board => now - lastTry(board) < HOUR).length,
    read = due.slice(0, Math.max(0, BOARDS_PER_HOUR - triedThisHour)),
    settled = new Set([...paused, ...read]);
  return { read, paused, postponed: boards.filter(board => !settled.has(board)) };
}

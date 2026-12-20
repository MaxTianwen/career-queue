import { dueLabel, stageBadge } from './application-tracker.js';

// Kanban columns. Dragging a card into OA / 面试 / Offer records that stage for today;
// "已结束" has several outcomes, so dropping there opens the follow-up dialog instead.
export const BOARD_COLUMNS = [
  ['submitted', '已提交'],
  ['oa', '测评/OA'],
  ['interview', '面试'],
  ['offer', 'Offer'],
  ['ended', '已结束']
];
const MOVABLE = new Set(['oa', 'interview', 'offer']);
const WEEK_DAYS = 7;

const el = (tag, text, className) => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
};
const daysUntil = (due, today) => Math.round((Date.parse(due.slice(0, 10)) - Date.parse(today)) / 86400000);

export function boardColumn(row) {
  const t = row.tracking;
  if (t.ended) return 'ended';
  return MOVABLE.has(t.stage) ? t.stage : 'submitted';
}

// Open applications with a deadline in the next week (overdue included) or waiting for a follow-up.
export function weekAgenda(rows, today) {
  return rows
    .filter(row => !row.tracking.ended)
    .map(row => {
      const t = row.tracking,
        days = t.due ? daysUntil(t.due, today) : null;
      return { row, days, soon: days !== null && days <= WEEK_DAYS, followUp: Boolean(t.followUp) };
    })
    .filter(item => item.soon || item.followUp)
    .sort((a, b) => (a.soon ? a.days : Infinity) - (b.soon ? b.days : Infinity));
}

function whenText({ row, days, soon }) {
  if (!soon) return '待跟进';
  const label = days < 0 ? `已过期 ${-days} 天` : days === 0 ? '今天截止' : `${days} 天后截止`;
  return `${label} · ${dueLabel(row.tracking.due)}`;
}

export function renderWeek(host, rows, { today, track }) {
  host.replaceChildren();
  const items = weekAgenda(rows, today);
  host.hidden = !items.length;
  if (!items.length) return;
  host.append(el('h2', `本周要做 · ${items.length}`));
  const list = el('ul');
  for (const item of items) {
    const { row } = item,
      entry = el('li'),
      open = el('button', undefined, 'week-item');
    open.type = 'button';
    open.dataset.overdue = String(item.soon && item.days < 0);
    open.append(
      el('strong', `${row.company} · ${row.title}`),
      el('span', whenText(item), 'week-when'),
      ...(row.tracking.nextStep ? [el('span', row.tracking.nextStep, 'week-next')] : [])
    );
    open.addEventListener('click', () => track(row));
    entry.append(open);
    list.append(entry);
  }
  host.append(list);
}

export function renderBoard(host, rows, { today, track, onMove }) {
  host.replaceChildren();
  const byColumn = Object.fromEntries(BOARD_COLUMNS.map(([key]) => [key, []]));
  for (const row of rows) byColumn[boardColumn(row)].push(row);
  for (const [key, label] of BOARD_COLUMNS) {
    const column = el('section', undefined, 'board-column');
    column.dataset.column = key;
    column.setAttribute('aria-label', `${label}：${byColumn[key].length} 条`);
    column.append(el('h3', `${label} · ${byColumn[key].length}`));
    const list = el('div', undefined, 'board-cards');
    for (const row of byColumn[key]) {
      const card = el('button', undefined, 'board-card');
      card.type = 'button';
      card.draggable = true;
      card.dataset.jobId = row.jobId;
      card.append(el('span', row.company, 'board-company'), el('strong', row.title), stageBadge(row, today));
      if (row.tracking.due && !row.tracking.ended)
        card.append(el('span', '截止 ' + dueLabel(row.tracking.due), 'board-due'));
      card.addEventListener('click', () => track(row));
      card.addEventListener('dragstart', event => {
        event.dataTransfer.setData('text/plain', row.jobId);
        event.dataTransfer.effectAllowed = 'move';
      });
      list.append(card);
    }
    column.append(list);
    if (key !== 'submitted') {
      column.addEventListener('dragover', event => {
        event.preventDefault();
        column.dataset.over = 'true';
      });
      column.addEventListener('dragleave', () => delete column.dataset.over);
      column.addEventListener('drop', event => {
        event.preventDefault();
        delete column.dataset.over;
        const row = rows.find(item => item.jobId === event.dataTransfer.getData('text/plain'));
        if (!row || boardColumn(row) === key) return;
        if (MOVABLE.has(key)) onMove(row, key);
        else track(row);
      });
    }
    host.append(column);
  }
}

import test from 'node:test';
import assert from 'node:assert/strict';

// Small DOM stand-in: enough for the board and agenda renderers.
class Node {
  constructor(tag) {
    Object.assign(this, { tagName: tag, children: [], dataset: {}, attributes: {}, listeners: {}, own: '' });
  }
  append(...nodes) {
    this.children.push(...nodes.map(n => (typeof n === 'string' ? Object.assign(new Node('#text'), { own: n }) : n)));
  }
  replaceChildren() {
    this.children = [];
  }
  setAttribute(name, value) {
    this.attributes[name] = value;
  }
  addEventListener(type, fn) {
    this.listeners[type] = fn;
  }
  set textContent(value) {
    this.own = value;
    this.children = [];
  }
  get textContent() {
    return this.own + this.children.map(c => c.textContent).join('');
  }
  all(test) {
    return [...(test(this) ? [this] : []), ...this.children.flatMap(c => c.all(test))];
  }
}
globalThis.document = { createElement: tag => new Node(tag) };
const { boardColumn, weekAgenda, renderBoard, renderWeek, BOARD_COLUMNS } = await import(
  '../web/v2/application-board.js'
);

const today = '2026-10-20';
const row = (jobId, tracking) => ({
  jobId,
  company: 'Synthetic ' + jobId,
  title: 'Intern',
  tracking: { stage: 'submitted', stageLabel: '已提交', ended: false, due: '', nextStep: '', ...tracking }
});
const rows = [
  row('a', {}),
  row('b', { stage: 'interview', stageLabel: '面试', due: '2026-10-22T10:00', nextStep: 'Prepare' }),
  row('c', { stage: 'rejected', stageLabel: '被拒', ended: true, due: '2026-10-21' }),
  row('d', { followUp: true }),
  row('e', { stage: 'oa', stageLabel: '测评/OA', due: '2026-10-18' }),
  row('f', { due: '2026-11-30' })
];

test('cards fall into one column each; ended outcomes share a column', () => {
  assert.deepEqual(rows.map(boardColumn), ['submitted', 'interview', 'ended', 'submitted', 'oa', 'submitted']);
});

test('the week agenda lists overdue and near deadlines first, then follow-ups; ended and far items stay out', () => {
  const items = weekAgenda(rows, today);
  assert.deepEqual(
    items.map(item => [item.row.jobId, item.days]),
    [
      ['e', -2],
      ['b', 2],
      ['d', null]
    ]
  );
  const host = new Node('section');
  const opened = [];
  renderWeek(host, rows, { today, track: r => opened.push(r.jobId) });
  assert.equal(host.hidden, false);
  assert.match(host.textContent, /本周要做 · 3/);
  assert.match(host.textContent, /已过期 2 天/);
  assert.match(host.textContent, /2 天后截止 · 2026-10-22 10:00/);
  const buttons = host.all(n => n.className === 'week-item');
  buttons[1].listeners.click();
  assert.deepEqual(opened, ['b']);
  renderWeek(host, [rows[0]], { today, track() {} });
  assert.equal(host.hidden, true);
});

test('dropping into a stage column records it; ended opens the dialog; same column or submitted does nothing', () => {
  const host = new Node('div'),
    moved = [],
    opened = [];
  renderBoard(host, rows, {
    today,
    track: r => opened.push(r.jobId),
    onMove: (r, stage) => moved.push([r.jobId, stage])
  });
  const columns = Object.fromEntries(host.children.map(c => [c.dataset.column, c]));
  assert.deepEqual(
    Object.keys(columns),
    BOARD_COLUMNS.map(([key]) => key)
  );
  assert.equal(columns.submitted.all(n => n.className === 'board-card').length, 3);
  const drop = (column, jobId) =>
    columns[column].listeners.drop({ preventDefault() {}, dataTransfer: { getData: () => jobId } });
  drop('offer', 'b');
  drop('interview', 'b');
  drop('ended', 'a');
  assert.deepEqual(moved, [['b', 'offer']]);
  assert.deepEqual(opened, ['a']);
  assert.equal(columns.submitted.listeners.drop, undefined);
});

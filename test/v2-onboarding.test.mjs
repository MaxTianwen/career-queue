import test from 'node:test';
import assert from 'node:assert/strict';

class Node {
  constructor(tag) {
    Object.assign(this, { tagName: tag, children: [], dataset: {}, listeners: {}, own: '' });
  }
  append(...nodes) {
    this.children.push(...nodes);
  }
  replaceChildren() {
    this.children = [];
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
  all(match) {
    return [...(match(this) ? [this] : []), ...this.children.flatMap(c => c.all(match))];
  }
}
globalThis.document = { createElement: tag => new Node(tag) };
const { renderOnboarding } = await import('../web/v2/onboarding.js');

const memory = () => {
  const data = new Map();
  return { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, v) };
};

test('the checklist shows progress and offers actions only for unfinished steps', () => {
  const host = new Node('section'),
    calls = [];
  const actions = { baseline: () => calls.push('baseline'), catalogue: () => calls.push('catalogue') };
  renderOnboarding(host, { baseline: false, catalogue: true, prepared: false }, { storage: memory(), actions });
  assert.equal(host.hidden, false);
  assert.match(host.textContent, /开始使用 · 1\/3/);
  const buttons = host.all(n => n.tagName === 'button' && n.textContent !== '不再显示');
  assert.deepEqual(
    buttons.map(b => b.textContent),
    ['去设置']
  );
  buttons[0].listeners.click();
  assert.deepEqual(calls, ['baseline']);
});

test('the checklist hides when everything is done or after it is dismissed', () => {
  const host = new Node('section'),
    storage = memory();
  renderOnboarding(host, { baseline: true, catalogue: true, prepared: true }, { storage, actions: {} });
  assert.equal(host.hidden, true);
  renderOnboarding(host, { baseline: false, catalogue: false, prepared: false }, { storage, actions: {} });
  host.all(n => n.textContent === '不再显示')[0].listeners.click();
  assert.equal(host.hidden, true);
  renderOnboarding(host, { baseline: false, catalogue: false, prepared: false }, { storage, actions: {} });
  assert.equal(host.hidden, true, 'dismissal is remembered');
});

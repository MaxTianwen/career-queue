import test from 'node:test';
import assert from 'node:assert/strict';
import { mountFilters } from '../web/v2/opportunity.js';
import { readView, saveView, mountView } from '../web/v2/opportunity-view.js';

test('view preferences persist only valid display modes and storage denial is harmless', () => {
  const values = new Map(),
    storage = { getItem: k => values.get(k), setItem: (k, v) => values.set(k, v) };
  assert.equal(readView(storage, 'school'), 'cards');
  saveView(storage, 'school', 'table');
  assert.equal(readView(storage, 'school'), 'table');
  assert.equal(readView(storage, 'discovery'), 'cards');
  saveView(storage, 'school', 'invalid');
  assert.equal(readView(storage, 'school'), 'table');
  assert.equal(
    readView(
      {
        getItem() {
          throw Error();
        }
      },
      'school'
    ),
    'cards'
  );
  assert.doesNotThrow(() =>
    saveView(
      {
        setItem() {
          throw Error();
        }
      },
      'school',
      'table'
    )
  );
});

test('school filters omit source and offer about 3, 4, 8, 12 and 16 months', () => {
  const before = [globalThis.document, globalThis.Option];
  class N {
    constructor(tag) {
      this.tag = tag;
      this.children = [];
      this.dataset = {};
      this.value = '';
    }
    setAttribute(k, v) {
      this[k] = v;
    }
    append(...children) {
      this.children.push(...children);
    }
    add(child) {
      this.children.push(child);
    }
    addEventListener() {}
    querySelectorAll() {
      return this.children.flatMap(c =>
        c instanceof N ? [...(['select', 'input'].includes(c.tag) ? [c] : []), ...c.querySelectorAll()] : []
      );
    }
  }
  globalThis.document = { createElement: t => new N(t) };
  globalThis.Option = class {
    constructor(text, value) {
      this.text = text;
      this.value = value;
    }
  };
  try {
    const school = new N('div');
    mountFilters(school, () => {}, { schoolOnly: true });
    assert.equal(
      school.querySelectorAll().some(n => n.name === 'source'),
      false
    );
    assert.deepEqual(
      school
        .querySelectorAll()
        .find(n => n.name === 'months')
        .children.map(n => n.value),
      ['', '3', '4', '8', '12', '16']
    );
  } finally {
    [globalThis.document, globalThis.Option] = before;
  }
});

test('table mode moves the same card nodes and actions in original row order', () => {
  const before = [globalThis.document, globalThis.localStorage];
  class N {
    constructor(tag) {
      this.tag = tag;
      this.children = [];
      this.dataset = {};
      this.events = {};
      this.attrs = {};
      this.className = '';
      this.classList = {
        contains: c => this.className.split(' ').includes(c),
        toggle: (c, on) => {
          this.className = this.className
            .split(' ')
            .filter(x => x !== c)
            .concat(on ? [c] : [])
            .join(' ');
        }
      };
    }
    setAttribute(k, v) {
      this.attrs[k] = v;
    }
    addEventListener(k, v) {
      this.events[k] = v;
    }
    append(...children) {
      for (const c of children) {
        c.remove?.();
        this.children.push(c);
        c.parentNode = this;
      }
    }
    remove() {
      if (this.parentNode) this.parentNode.children = this.parentNode.children.filter(c => c !== this);
      this.parentNode = null;
    }
    querySelector() {
      return null;
    }
    insertBefore(c, target) {
      c.parentNode = this;
      this.children.splice(this.children.indexOf(target), 0, c);
    }
    matches(selector) {
      return selector.split(',').some(s => (s.startsWith('.') ? this.classList.contains(s.slice(1)) : this.tag === s));
    }
  }
  globalThis.document = { createElement: t => new N(t) };
  globalThis.localStorage = { getItem: () => 'table', setItem() {} };
  try {
    const parent = new N('div'),
      list = new N('div');
    parent.append(list);
    const originals = [];
    for (let i = 0; i < 2; i++) {
      const card = new N('article');
      card.className = 'recommendation-card' + (i === 0 ? ' school-opportunity' : '');
      const title = new N('h3'),
        actions = new N('div'),
        button = new N('button');
      actions.className = 'card-actions';
      let clicks = 0;
      button.addEventListener('click', () => clicks++);
      actions.append(button);
      card.append(title, actions);
      list.append(card);
      originals.push({ title, actions, button, clicks: () => clicks });
    }
    mountView(list, 'school', () => {})();
    const table = list.children[0].children[0],
      body = table.children[2];
    assert.equal(body.children.length, 2);
    assert.equal(body.children[0].className, 'school-opportunity');
    for (let i = 0; i < 2; i++) {
      assert.equal(body.children[i].children[0].children[0], originals[i].title);
      assert.equal(body.children[i].children[4].children[0], originals[i].actions);
      originals[i].button.events.click();
      assert.equal(originals[i].clicks(), 1);
    }
    assert.equal(list.children[0].tabIndex, 0);
  } finally {
    [globalThis.document, globalThis.localStorage] = before;
  }
});

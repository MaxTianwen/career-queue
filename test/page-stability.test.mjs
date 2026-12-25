import { requestIdFor } from '../web/v2/dom.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { viewLoader, invalidatesViews, returnGuard, preserveList, viewNavigation } from '../web/v2/page-stability.js';

test('session views coalesce inflight, reuse fresh DOM and refresh after expiry or force', async () => {
  let now = 0,
    calls = 0,
    release;
  const cache = viewLoader({ now: () => now, maxAge: 100 });
  const load = () => {
    calls++;
    return new Promise(r => (release = r));
  };
  const first = cache.run('jobs', load);
  await Promise.resolve();
  assert.equal(cache.run('jobs', load), first);
  release();
  await first;
  await cache.run('jobs', load);
  assert.equal(calls, 1);
  now = 101;
  const stale = cache.run('jobs', load);
  await Promise.resolve();
  assert.equal(calls, 2);
  release();
  await stale;
  const forced = cache.run('jobs', load, { force: true });
  await Promise.resolve();
  assert.equal(calls, 3);
  release();
  await forced;
});

test('writes/logout invalidate late reads and a prior request cannot overwrite a new account view', async () => {
  const cache = viewLoader();
  let oldDone,
    newDone,
    shown = '';
  const old = cache.run('jobs', async current => {
    await new Promise(r => (oldDone = r));
    if (current()) shown = 'old account';
  });
  await Promise.resolve();
  cache.invalidate();
  const fresh = cache.run('jobs', async current => {
    await new Promise(r => (newDone = r));
    if (current()) shown = 'new account';
  });
  await Promise.resolve();
  newDone();
  await fresh;
  oldDone();
  await old;
  assert.equal(shown, 'new account');
});

test('failed background reads preserve existing DOM state and can retry immediately', async () => {
  const cache = viewLoader();
  let shown = 'existing',
    calls = 0;
  await assert.rejects(
    cache.run('jobs', async () => {
      calls++;
      throw Error('offline');
    })
  );
  assert.equal(shown, 'existing');
  await cache.run('jobs', async current => {
    calls++;
    if (current()) shown = 'updated';
  });
  assert.equal(shown, 'updated');
  assert.equal(calls, 2);
});

test('targeted discovery completion invalidates discovery only', async () => {
  const cache = viewLoader();
  let a = 0,
    b = 0;
  await cache.run('discovery', async () => a++);
  await cache.run('school', async () => b++);
  cache.invalidate('discovery');
  await cache.run('discovery', async () => a++);
  await cache.run('school', async () => b++);
  assert.equal(a, 2);
  assert.equal(b, 1);
});

const source = readFileSync(new URL('../web/v2/session.js', import.meta.url), 'utf8'),
  apiSource = source.slice(source.indexOf('async function api('), source.indexOf('export function setBusy(')),
  id = '00000000-0000-4000-8000-000000000001';

function harness() {
  const cache = viewLoader();
  let release;
  const fetch = async path =>
    path === '/api/recommendations'
      ? new Promise(r => (release = () => r({ ok: true, json: async () => ({ jobs: ['synthetic'] }) })))
      : { ok: true, json: async () => ({ ok: true }) };
  const api = new Function(
    'viewReads',
    'fetch',
    'invalidatesViews',
    `const session={epoch:0,csrf:'synthetic',account:{id:'synthetic'}},sessionEnded=()=>{};${apiSource};return {api,logout:()=>{session.epoch++;viewReads.invalidate();}};`
  )(cache, fetch, invalidatesViews);
  return { cache, ...api, release: () => release() };
}

test('actual API passive view preserves pending render and fresh list cache', async () => {
  const f = harness();
  let renders = 0;
  const pending = f.cache.run('discovery', async current => {
    await f.api('/api/recommendations');
    if (current()) renders++;
  });
  await Promise.resolve();
  await f.api('/api/files/' + id + '/view', { method: 'POST', value: {} });
  f.release();
  await pending;
  assert.equal(renders, 1);
  await f.cache.run('discovery', () => {
    renders++;
  });
  assert.equal(renders, 1);
});

test('actual API writes still invalidate pending list results and permit a fresh read', async () => {
  for (const path of [
    '/api/jobs',
    '/api/files/' + id + '/trash',
    '/api/files/' + id + '/restore',
    '/api/files/' + id + '/classify'
  ]) {
    const f = harness();
    let renders = 0;
    const pending = f.cache.run('discovery', async current => {
      await f.api('/api/recommendations');
      if (current()) renders++;
    });
    await Promise.resolve();
    await f.api(path, { method: 'POST', value: {} });
    f.release();
    await pending;
    assert.equal(renders, 0, path);
    await f.cache.run('discovery', () => renders++);
    assert.equal(renders, 1, path);
  }
});

test('account change still rejects pending reads after a passive preview', async () => {
  const f = harness();
  let renders = 0;
  const pending = f.cache.run('discovery', async current => {
    await f.api('/api/recommendations');
    if (current()) renders++;
  });
  await Promise.resolve();
  await f.api('/api/files/' + id + '/view', { method: 'POST', value: {} });
  f.logout();
  f.release();
  await assert.rejects(pending);
  assert.equal(renders, 0);
});

test('only exact passive view POST is exempt; unknown mutations fail closed', () => {
  assert.equal(invalidatesViews('/api/files/' + id + '/view', 'POST'), false);
  for (const path of ['/api/files/' + id + '/view-extra', '/api/files/' + id + '/view?mutate=1', '/api/new-route'])
    assert.equal(invalidatesViews(path, 'POST'), true);
  assert.equal(invalidatesViews('/api/files/' + id + '/view', 'DELETE'), true);
});

test('return from official tab validates only; repeated visibility and stale responses never search or destroy layout', async () => {
  let masks = [],
    checks = 0,
    invalid = 0,
    preview = 0,
    release;
  const g = returnGuard({
    validate: () => {
      checks++;
      return new Promise(r => (release = r));
    },
    mask: x => masks.push(x),
    clearPreview: () => preview++,
    invalid: () => invalid++
  });
  g.hide();
  const p = g.show();
  g.hide();
  release(true);
  await p;
  assert.deepEqual(masks, [true, true]);
  const q = g.show();
  release(true);
  await q;
  assert.deepEqual(masks, [true, true, false]);
  assert.equal(checks, 2);
  assert.equal(invalid, 0);
  assert.equal(preview, 2);
});

test('brief tab switch keeps workspace and preview, re-checks the session; long absence masks and clears', async () => {
  let clock = 0,
    masks = [],
    preview = 0,
    invalid = 0,
    valid = true;
  const g = returnGuard({
    validate: async () => valid,
    mask: x => masks.push(x),
    clearPreview: () => preview++,
    invalid: () => invalid++,
    grace: 600000,
    now: () => clock
  });
  g.leave();
  clock += 599999;
  await g.resume();
  assert.deepEqual(masks, []);
  assert.equal(preview, 0);
  assert.equal(invalid, 0);
  g.leave();
  clock += 1000;
  valid = false;
  await g.resume();
  assert.deepEqual(masks, []);
  assert.equal(invalid, 1);
  valid = true;
  g.leave();
  clock += 600000;
  await g.resume();
  assert.deepEqual(masks, [true, false]);
  assert.equal(preview, 1);
  g.leave();
  clock += 10;
  valid = false;
  const late = g.resume();
  g.leave();
  await late;
  assert.equal(invalid, 1);
});

test('refresh rendering preserves card/table anchor, detail expansion, focused action and horizontal scroll', () => {
  let focus = false,
    scroll;
  const action = {
    focus: options => {
      focus = options.preventScroll;
    }
  };
  const make = (top, opened) => ({
    dataset: { jobId: 'one' },
    getBoundingClientRect: () => ({ top, bottom: top + 100 }),
    querySelectorAll: s => (s === 'details' ? [{ open: opened }] : [action])
  });
  const old = make(20, true),
    next = make(70, false);
  const detail = { open: false };
  next.querySelectorAll = s => (s === 'details' ? [detail] : [action]);
  let cards = [old];
  const frame = { scrollLeft: 150 },
    container = { querySelectorAll: () => cards, querySelector: () => frame },
    active = { closest: () => old };
  old.querySelectorAll = s => (s === 'details' ? [{ open: true }] : [active]);
  preserveList(
    container,
    () => {
      cards = [next];
      frame.scrollLeft = 0;
    },
    { window: { scrollX: 0, scrollY: 800, scrollTo: (x, y) => (scroll = [x, y]) }, document: { activeElement: active } }
  );
  assert.deepEqual(scroll, [0, 850]);
  assert.equal(detail.open, true);
  assert.equal(focus, true);
  assert.equal(frame.scrollLeft, 150);
});

function browser() {
  const entries = [null];
  let index = 0,
    pop;
  const win = {
    scrollX: 0,
    scrollY: 0,
    scrollTo(x, y) {
      this.scrollX = x;
      this.scrollY = y;
    },
    addEventListener(type, fn) {
      pop = fn;
    },
    removeEventListener() {
      pop = null;
    },
    history: {
      scrollRestoration: 'auto',
      replaceState(state) {
        entries[index] = state;
      },
      pushState(state) {
        entries.splice(++index);
        entries[index] = state;
      },
      back() {
        if (index > 0) pop({ state: entries[--index] });
      },
      forward() {
        if (index + 1 < entries.length) pop({ state: entries[++index] });
      }
    }
  };
  return { win, entries };
}

test('view navigation preserves independent scroll, back/forward and does not refetch repeated selection', () => {
  const { win, entries } = browser();
  let shown,
    reads = 0;
  const nav = viewNavigation({
    window: win,
    views: ['discovery', 'files'],
    render: v => {
      shown = v;
      win.scrollY = 0;
    },
    read: () => reads++
  });
  nav.visit('discovery');
  win.scrollY = 700;
  nav.visit('files');
  assert.equal(win.scrollY, 0);
  nav.visit('discovery');
  assert.equal(win.scrollY, 700);
  nav.visit('discovery');
  assert.equal(entries.length, 3);
  win.history.back();
  assert.equal(shown, 'files');
  assert.equal(win.scrollY, 0);
  win.history.back();
  assert.equal(shown, 'discovery');
  assert.equal(win.scrollY, 700);
  win.history.forward();
  assert.equal(shown, 'files');
  assert.equal(reads, 3);
  for (const state of entries) assert.deepEqual(Object.keys(state).sort(), ['cqNavigation', 'cqView']);
  nav.dispose();
  assert.equal(win.history.scrollRestoration, 'auto');
});

test('logout discards all stored positions and old-account history cannot render a prior view', () => {
  const { win } = browser();
  let shown;
  const nav = viewNavigation({ window: win, views: ['discovery', 'files'], render: v => (shown = v) });
  nav.visit('discovery');
  win.scrollY = 800;
  nav.visit('files');
  nav.reset();
  nav.visit('discovery');
  assert.equal(win.scrollY, 0);
  win.history.back();
  assert.equal(shown, 'discovery');
  assert.equal(win.scrollY, 0);
});

test('history restoration moves focus after rendering without changing saved scroll; reset rejects old focus callbacks', () => {
  const { win } = browser(),
    events = [];
  const nav = viewNavigation({
    window: win,
    views: ['applications', 'jobs'],
    render: v => events.push('render:' + v),
    restore: v => events.push('focus:' + v + ':' + win.scrollY),
    read: v => events.push('read:' + v)
  });
  nav.visit('applications');
  win.scrollY = 350;
  nav.visit('jobs');
  win.scrollY = 120;
  events.length = 0;
  win.history.back();
  win.history.forward();
  assert.deepEqual(events, [
    'render:applications',
    'focus:applications:350',
    'read:applications',
    'render:jobs',
    'focus:jobs:120',
    'read:jobs'
  ]);
  events.length = 0;
  nav.visit('jobs');
  assert.deepEqual(events, []);
  nav.reset();
  nav.visit('applications');
  events.length = 0;
  win.history.back();
  assert.deepEqual(events, []);
});

test('a second click sends the same request id; editing the form sends a new one', () => {
  const form = new EventTarget(),
    requestId = requestIdFor(form),
    first = requestId();
  assert.equal(requestId(), first);
  form.dispatchEvent(new Event('input'));
  assert.notEqual(requestId(), first);
});

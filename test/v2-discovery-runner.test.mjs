import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { WorkspaceStore } from '../src/v2/store.mjs';
import { CatalogueRunner } from '../src/v2/discovery-runner.mjs';

function fixture(t) {
  let time = Date.parse('2026-10-05T13:00:00Z'),
    calls = 0,
    failed = false;
  const store = new WorkspaceStore(resolve('output/test-runs', randomUUID(), 'workspace.sqlite'), { now: () => time });
  t.after(() => store.close());
  const options = {
    discover: async () => {
      calls++;
      return {
        jobs: [],
        sources: [{ id: 'test', status: failed ? 'failed' : 'complete' }],
        finishedAt: new Date(time).toISOString()
      };
    }
  };
  const runner = new CatalogueRunner(store, options);
  return {
    store,
    runner,
    options,
    calls: () => calls,
    advance: n => {
      time += n;
    },
    failed: value => {
      failed = value;
    }
  };
}

test('manual refreshes share one lock', async t => {
  const f = fixture(t);
  await f.runner.start('manual');
  assert.equal(f.calls(), 1);
  assert.equal(f.runner.status().runs[0].status, 'done');
  f.advance(60001);
  const pending = f.runner.start('manual');
  assert.throws(() => f.runner.start('manual'), /正在刷新/);
  await pending;
  assert.equal(f.calls(), 2);
});

test('catalogue and completion commit atomically and restart marks interrupted runs', async t => {
  const f = fixture(t),
    before = f.store.catalogue();
  f.store.db.exec(
    "CREATE TRIGGER reject_catalogue BEFORE INSERT ON catalogue BEGIN SELECT RAISE(ABORT, 'synthetic disk failure'); END"
  );
  await assert.rejects(f.runner.start('manual'));
  assert.deepEqual(f.store.catalogue(), before);
  assert.equal(f.runner.status().runs[0].status, 'failed');
  f.runner.state.runs[0].status = 'running';
  f.runner.persist();
  const restored = new CatalogueRunner(f.store, f.options);
  assert.equal(restored.status().runs[0].status, 'interrupted');
});

test('older saved state with schedule fields still loads and keeps its run history', t => {
  const f = fixture(t);
  f.store.db.prepare('UPDATE discovery_state SET payload=? WHERE id=1').run(
    JSON.stringify({
      enabled: true,
      lastSuccessDay: '2026-10-01',
      retryAt: null,
      waiting: null,
      runs: [{ id: 'x', trigger: 'scheduled', startedAt: '2026-10-01T13:00:00Z', status: 'done' }]
    })
  );
  const restored = new CatalogueRunner(f.store, f.options);
  assert.deepEqual(restored.status(), {
    broken: false,
    running: false,
    runs: [{ id: 'x', trigger: 'scheduled', startedAt: '2026-10-01T13:00:00Z', status: 'done' }]
  });
});

test('partial success keeps failed-source cache and storage failure stops further searches', async t => {
  const f = fixture(t);
  f.store.saveCatalogue({
    jobs: [{ id: 'old', source: { id: 'old-source' }, jd: 'old text' }],
    sources: [{ id: 'old-source', status: 'complete' }],
    finishedAt: 'old'
  });
  f.runner.discover = async () => ({
    jobs: [],
    sources: [
      { id: 'new-source', status: 'complete' },
      { id: 'old-source', status: 'failed' }
    ],
    finishedAt: 'new'
  });
  const result = await f.runner.start('manual');
  assert.equal(result.jobs[0].stale, true);
  assert.equal(f.runner.status().runs[0].status, 'partial');
  f.advance(86400000);
  f.store.db.exec(
    "CREATE TRIGGER reject_ledger BEFORE UPDATE ON discovery_state BEGIN SELECT RAISE(ABORT, 'synthetic full disk'); END"
  );
  await assert.rejects(f.runner.start('manual'));
  assert.equal(f.runner.status().broken, true);
  assert.throws(() => f.runner.start('manual'), /运行记录异常/);
});

test('opening refresh is asynchronous and globally coalesced', async t => {
  const f = fixture(t);
  let release,
    calls = 0;
  f.runner.discover = () => {
    calls++;
    return new Promise(resolve => {
      release = () =>
        resolve({
          jobs: [],
          sources: [{ id: 'test', status: 'complete' }],
          finishedAt: new Date(f.store.now()).toISOString()
        });
    });
  };
  assert.deepEqual(f.runner.requestRefresh('open'), { refreshing: true, reused: false });
  assert.equal(f.runner.requestRefresh('manual').reused, true);
  assert.equal(f.runner.requestRefresh('open').reused, true);
  await Promise.resolve();
  assert.equal(calls, 1);
  release();
  await f.runner.pending;
  assert.equal(f.runner.requestRefresh('open').reused, true);
  assert.equal(calls, 1);
  f.advance(3599000);
  assert.equal(f.runner.requestRefresh('open').reused, true, 'opened again within the hour');
  f.advance(1001);
  assert.equal(f.runner.requestRefresh('open').reused, false);
  await Promise.resolve();
  release();
  await f.runner.pending;
  assert.equal(calls, 2);
  assert.throws(() => f.runner.requestRefresh('scheduled'), /刷新来源无效/);
});

test('opening refresh failure preserves cached catalogue and explicit retry succeeds', async t => {
  const f = fixture(t);
  const old = f.store.catalogue();
  f.failed(true);
  f.runner.requestRefresh('open');
  await assert.rejects(f.runner.pending);
  assert.deepEqual(f.store.catalogue(), old);
  assert.equal(f.runner.status().runs.at(-1).status, 'failed');
  assert.equal(f.runner.requestRefresh('open').reused, true);
  f.advance(15001);
  f.runner.requestRefresh('open');
  await assert.rejects(f.runner.pending, undefined, 'a failed refresh is tried again, not after an hour');
  f.failed(false);
  assert.equal(f.runner.requestRefresh('manual').reused, false);
  await f.runner.pending;
  assert.equal(f.runner.status().runs.at(-1).status, 'done');
});

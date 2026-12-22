import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { serviceMonitor } from '../src/background-services.mjs';

async function listenForTest(server) {
  // Windows may allocate a Fetch-reserved ephemeral port (observed: 6666).
  for (let attempt = 0; attempt < 10; attempt++) {
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    try {
      const response = await fetch(`http://127.0.0.1:${server.address().port}/api/health`);
      await response.arrayBuffer();
      return;
    } catch (error) {
      const port = server.address().port;
      await new Promise(r => server.close(r));
      if (error.cause?.message !== 'bad port' || attempt === 9)
        throw new Error(`Test server port ${port}: ${error.message}`, { cause: error });
    }
  }
}

function monitorFixture() {
  let now = 0,
    occupied = false,
    ready = false,
    launches = 0,
    child,
    saved;
  const monitor = serviceMonitor({
    clock: () => now,
    listening: async () => occupied,
    save: async value => {
      saved = structuredClone(value);
    },
    services: [
      {
        name: 'gateway',
        port: 1,
        ready: async () => ready,
        launch: () => {
          launches++;
          child = new EventEmitter();
          return child;
        }
      }
    ]
  });
  return {
    monitor,
    set: values => {
      if ('now' in values) now = values.now;
      if ('occupied' in values) occupied = values.occupied;
      if ('ready' in values) ready = values.ready;
    },
    launches: () => launches,
    child: () => child,
    state: () => saved.services.gateway
  };
}
test('an occupied but unverified port is left alone; healthy existing service is reused', async () => {
  const f = monitorFixture();
  f.set({ occupied: true });
  await f.monitor.check();
  assert.equal(f.state().reason, 'port-unverified');
  assert.equal(f.launches(), 0);
  f.set({ ready: true });
  await f.monitor.check();
  assert.equal(f.state().state, 'ready');
  assert.equal(f.launches(), 0);
});
test('slow startup and concurrent checks do not launch duplicates; readiness and owned-child exit recover', async () => {
  const f = monitorFixture();
  await Promise.all([f.monitor.check(), f.monitor.check(), f.monitor.check()]);
  assert.equal(f.launches(), 1);
  assert.equal(f.state().state, 'starting');
  f.set({ now: 60000, occupied: true });
  await f.monitor.check();
  assert.equal(f.state().state, 'starting');
  assert.equal(f.launches(), 1);
  f.set({ now: 100000 });
  await f.monitor.check();
  assert.equal(f.state().state, 'unavailable');
  assert.equal(f.launches(), 1);
  f.set({ ready: true });
  await f.monitor.check();
  assert.equal(f.state().state, 'ready');
  f.child().emit('exit', 1);
  f.set({ occupied: false, ready: false });
  await Promise.all([f.monitor.check(), f.monitor.check()]);
  assert.equal(f.launches(), 2);
  assert.equal(f.state().state, 'starting');
});
test('a failed spawn is reported and can recover on the next check', async () => {
  let attempts = 0,
    state;
  const monitor = serviceMonitor({
    listening: async () => false,
    save: async s => {
      state = s;
    },
    services: [
      {
        name: 'gateway',
        port: 1,
        ready: async () => false,
        launch: () => {
          if (++attempts === 1) throw new Error('spawn failed');
          return new EventEmitter();
        }
      }
    ]
  });
  await monitor.check();
  assert.equal(state.services.gateway.reason, 'launch-failed');
  await monitor.check();
  assert.equal(state.services.gateway.state, 'starting');
  assert.equal(attempts, 2);
});

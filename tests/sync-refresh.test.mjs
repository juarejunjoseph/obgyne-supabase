import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import test from 'node:test';

const root = new URL('../', import.meta.url);
const workerSource = await readFile(new URL('service-worker.js', root), 'utf8');
const appSource = await readFile(new URL('app.js', root), 'utf8');
const snapshotSource = await readFile(new URL('netlify/functions/sync-snapshot.mjs', root), 'utf8');
const origin = 'https://clinic.example';

function workerHarness({ ok = true, offline = false } = {}) {
  const handlers = {};
  const writes = [];
  const deletes = [];
  let skipWaitingCalls = 0;
  const cache = { addAll: async () => {}, put: async (...args) => writes.push(args) };
  const context = vm.createContext({
    URL, Response, Set,
    self: { location: { origin }, addEventListener: (name, fn) => { handlers[name] = fn; }, skipWaiting() { skipWaitingCalls += 1; return Promise.resolve(); }, clients: { claim() {} } },
    caches: {
      open: async () => cache,
      // Simulate the stale authenticated response already observed in Chrome.
      match: async () => new Response('{"patients":["stale"]}'),
      keys: async () => ['obgyne-portal-simple-cache-v27-0-0-alpha-31', 'obgyne-portal-simple-cache-v27-0-0-alpha-33', 'another-app'],
      delete: async key => { deletes.push(key); }
    },
    fetch: async () => {
      if (offline) throw new Error('offline');
      return new Response('fresh', { status: ok ? 200 : 500 });
    }
  });
  vm.runInContext(workerSource, context);
  return {
    writes, deletes,
    async activateWaitingUpdate() {
      let done;
      handlers.message({ data: { type: 'ACTIVATE_UPDATE' }, waitUntil: promise => { done = promise; } });
      await done;
      return skipWaitingCalls;
    },
    fetch(url, method = 'GET') {
      let response;
      handlers.fetch({ request: { url, method, mode: 'cors' }, respondWith: promise => { response = promise; } });
      return response;
    },
    async activate() {
      let done;
      handlers.activate({ waitUntil: promise => { done = promise; } });
      await done;
    }
  };
}

test('authenticated APIs bypass all offline caches, including stale ping and clinical snapshots', () => {
  const worker = workerHarness();
  for (const path of ['/.netlify/functions/sync-snapshot?mode=ping', '/.netlify/functions/sync-snapshot?mode=clinical', '/.netlify/functions/sync-record', '/local-hub/health', '/unlisted-data.json']) {
    assert.equal(worker.fetch(origin + path), undefined, path);
  }
  assert.equal(worker.writes.length, 0);
});

test('POST and external-origin requests are untouched', () => {
  const worker = workerHarness();
  assert.equal(worker.fetch(origin + '/index.html', 'POST'), undefined);
  assert.equal(worker.fetch('https://other.example/app.js'), undefined);
});

test('application shell still loads offline and caches successful assets', async () => {
  const worker = workerHarness();
  assert.equal(await (await worker.fetch(origin + '/app.js?v=27.0.0-alpha.33')).text(), 'fresh');
  assert.equal(worker.writes.length, 1);
  const offline = workerHarness({ offline: true });
  assert.match(await (await offline.fetch(origin + '/index.html')).text(), /stale/);
});

test('server errors do not replace offline assets', async () => {
  const worker = workerHarness({ ok: false });
  assert.equal((await worker.fetch(origin + '/app.js')).status, 500);
  assert.equal(worker.writes.length, 0);
});

test('upgrade removes the affected old clinic cache and preserves other applications', async () => {
  const worker = workerHarness();
  await worker.activate();
  assert.deepEqual(worker.deletes, ['obgyne-portal-simple-cache-v27-0-0-alpha-31']);
});

test('an installed worker accepts activation from the normal application update flow', async () => {
  const worker = workerHarness();
  assert.equal(await worker.activateWaitingUpdate(), 1);
});

test('manual download merges patients even when unrelated uploads remain queued', async () => {
  const queued = [{ payload: { type: 'inventory_record', data: { id: 'unsent' } } }];
  let downloadArgs;
  const alerts = [];
  const context = vm.createContext({
    navigator: { onLine: true }, isOnlineSyncEnabled: () => true,
    getSyncQueue: () => queued,
    syncPendingRecords: async () => { throw new Error('upload must not block a safe merge'); },
    downloadOnlineRecords: async (...args) => { downloadArgs = args; return { patients: 211, charts: 1, appointments: 0 }; },
    state: { notificationPanelOpen: true }, alert: message => alerts.push(message), console
  });
  const start = appSource.indexOf('async function downloadLatestDataForStaff()');
  const end = appSource.indexOf('async function syncDatabaseNow()', start);
  vm.runInContext(appSource.slice(start, end), context);
  await vm.runInContext('downloadLatestDataForStaff()', context);
  assert.deepEqual(downloadArgs, [false, false, false, false]);
  assert.equal(queued.length, 1);
  assert.match(alerts[0], /merged successfully/);
});

test('all snapshot responses prohibit browser and CDN caching', () => {
  const start = snapshotSource.indexOf('const json =');
  const end = snapshotSource.indexOf('const sha256', start);
  const context = vm.createContext({});
  vm.runInContext(snapshotSource.slice(start, end), context);
  for (const status of [200, 401, 500]) {
    const response = vm.runInContext(`json(${status}, { ok: false })`, context);
    assert.equal(response.headers['Cache-Control'], 'private, no-store, max-age=0');
    assert.equal(response.headers['Netlify-CDN-Cache-Control'], 'no-store');
  }
});

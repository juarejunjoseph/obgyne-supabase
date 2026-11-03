import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import test from 'node:test';

const source = await readFile(new URL('../sync.js', import.meta.url), 'utf8');
const copy = value => JSON.parse(JSON.stringify(value));
const queueKey = 'obgyne_sync_queue_v4';
const pausedKey = 'obgyne_paused_inventory_uploads_v1';

function cloudServer() {
  const patients = new Map();
  const calls = [];
  let revision = 1;
  let failure = null;
  let onUpload = null;
  return {
    patients, calls,
    setFailure(value) { failure = value; },
    setOnUpload(fn) { onUpload = fn; },
    async fetch(path, options = {}) {
      const url = new URL(path, 'https://clinic.example');
      if (url.pathname.endsWith('/sync-record')) {
        const payload = JSON.parse(options.body);
        calls.push(payload);
        if (failure) return new Response(JSON.stringify({ ok: false, error: failure.message }), { status: failure.status });
        if (payload.type === 'inventory_record') return new Response(JSON.stringify({ ok: false, error: 'Unsupported sync payload type: inventory_record' }), { status: 400 });
        if (onUpload) { const fn = onUpload; onUpload = null; await fn(payload); }
        patients.set(payload.data.id, copy(payload.data));
        revision += 1;
        return Response.json({ ok: true, revision: String(revision) });
      }
      if (url.searchParams.get('mode') === 'ping') return Response.json({ ok: true, revision: String(revision), patientCount: patients.size });
      return Response.json({ ok: true, revision: String(revision), patients: [...patients.values()], charts: [], appointments: [], users: [] });
    }
  };
}

function device(cloud, { failArchive = false } = {}) {
  const data = new Map();
  let patients = [], charts = [], appointments = [], id = 0;
  const intervals = [];
  const dotClasses = new Set(['sync-pending-dot']);
  const dot = { title: 'Pending Sync', getAttribute: () => 'patient-7', classList: {
    remove: (...names) => names.forEach(name => dotClasses.delete(name)), add: name => dotClasses.add(name)
  } };
  const context = vm.createContext({
    console: { warn() {}, error() {} }, Date, URL, Response,
    navigator: { onLine: true }, state: { loggedIn: true, view: 'patients' },
    localStorage: { getItem: key => data.get(key) ?? null, setItem: (key, value) => {
      if (failArchive && key === pausedKey) throw new Error('storage full');
      data.set(key, String(value));
    } },
    sessionStorage: { getItem: () => null, setItem() {} },
    document: { hidden: false, activeElement: null, addEventListener() {},
      querySelectorAll: selector => selector === '[data-sync-patient-id]' ? [dot] : [], getElementById: () => null },
    window: { location: { hostname: 'clinic.example', port: '' }, addEventListener() {}, setTimeout: () => 1 },
    setTimeout: () => 1, clearTimeout() {}, clearInterval() {}, setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; },
    getDatabaseConfig: () => ({ enabled: true }), createId: prefix => prefix + '-' + (++id),
    getPatients: () => copy(patients), savePatients: rows => { patients = copy(rows); },
    getCharts: () => copy(charts), saveCharts: rows => { charts = copy(rows); },
    getAppointments: () => copy(appointments), saveAppointments: rows => { appointments = copy(rows); },
    fetch: (...args) => cloud.fetch(...args)
  });
  vm.runInContext(source, context);
  return {
    data, context, dot, dotClasses, intervals,
    run: expression => vm.runInContext(expression, context),
    patients: () => patients,
    queue(payload) {
      if (payload.type === 'patient') patients = [...patients.filter(p => p.id !== payload.data.id), copy(payload.data)];
      context.nextPayload = copy(payload);
      vm.runInContext('addToSyncQueue(nextPayload)', context);
    }
  };
}

const patient = (id, name) => ({ type: 'patient', action: 'save', data: { id, name, syncStatus: 'pending', createdAt: '2026-11-03T10:00:00Z' } });
const inventory = id => ({ type: 'inventory_record', action: 'save', data: { collection: 'MedicineLedger', record: { ledgerId: id, medicineId: 'medicine-1' } } });

test('two independent devices exchange records in both directions through the production sync code', async () => {
  const cloud = cloudServer(), clinic = device(cloud), mac = device(cloud);
  clinic.queue(patient('patient-6', 'testing 6'));
  mac.queue(patient('patient-7', 'testing 7'));
  await Promise.all([clinic.run('autoCloudSync()'), mac.run('autoCloudSync()')]);
  for (const client of [clinic, mac]) {
    await client.run('checkForCloudChanges(true)');
    assert.deepEqual(client.patients().map(p => p.name).sort(), ['testing 6', 'testing 7']);
    assert.equal(client.run('getSyncQueue().length'), 0);
    assert.ok(client.patients().every(p => p.syncStatus === 'synced'));
  }
});

test('unsupported inventory leaves the active queue only after a recovery copy exists; patient upload continues', async () => {
  const cloud = cloudServer(), mac = device(cloud);
  mac.queue(inventory('ledger-1'));
  mac.queue(inventory('ledger-2'));
  mac.queue(patient('patient-7', 'testing 7'));
  const result = await mac.run('syncPendingRecords(false)');
  assert.equal(result.sent, 1);
  assert.equal(result.remaining, 0);
  assert.equal(result.paused, 2);
  assert.equal(mac.run('getPausedInventoryUploads().length'), 2);
  assert.equal(cloud.calls.filter(p => p.type === 'inventory_record').length, 1);
  mac.queue(inventory('ledger-3'));
  assert.equal(mac.run('getSyncQueue().length'), 0);
  assert.equal(mac.run('getPausedInventoryUploads().length'), 3);
  assert.equal(JSON.parse(mac.data.get(pausedKey))[0].payload.data.record.ledgerId, 'ledger-1');
});

test('a full recovery store keeps rejected inventory active rather than losing the item', async () => {
  const mac = device(cloudServer(), { failArchive: true });
  mac.queue(inventory('ledger-1'));
  const result = await mac.run('syncPendingRecords(false)');
  assert.equal(result.remaining, 1);
  assert.equal(result.paused, 0);
  assert.equal(mac.data.has(pausedKey), false);
});

test('network and authorization failures preserve inventory and clinical uploads', async () => {
  for (const status of [401, 503]) {
    const cloud = cloudServer(), mac = device(cloud);
    cloud.setFailure({ status, message: 'temporarily unavailable' });
    mac.queue(inventory('ledger-1'));
    mac.queue(patient('patient-7', 'testing 7'));
    const result = await mac.run('syncPendingRecords(false)');
    assert.equal(result.remaining, 2);
    assert.equal(mac.run('getPausedInventoryUploads().length'), 0);
  }
});

test('successful upload immediately changes the patient confirmation dot without rebuilding the UI', async () => {
  const mac = device(cloudServer());
  mac.queue(patient('patient-7', 'testing 7'));
  await mac.run('syncPendingRecords(false)');
  assert.equal(mac.dot.title, 'Synced');
  assert.equal(mac.dotClasses.has('sync-ok-dot'), true);
  assert.equal(mac.dotClasses.has('sync-pending-dot'), false);
});

test('write acknowledgements do not advance the snapshot cursor past other devices records', async () => {
  const mac = device(cloudServer());
  mac.data.set('obgyne_cloud_revision_v1', 'downloaded-before-write');
  mac.queue(patient('patient-7', 'testing 7'));
  await mac.run('syncPendingRecords(false)');
  assert.equal(mac.data.get('obgyne_cloud_revision_v1'), 'downloaded-before-write');
});

test('watcher retries pending uploads after a temporary server failure', async () => {
  const cloud = cloudServer(), mac = device(cloud);
  mac.run('startCloudChangeWatcher()');
  assert.equal(mac.intervals[0].ms, 3000);
  cloud.setFailure({ status: 503, message: 'temporary outage' });
  mac.queue(patient('patient-7', 'testing 7'));
  await mac.intervals[0].fn();
  assert.equal(mac.run('getSyncQueue().length'), 1);
  cloud.setFailure(null);
  await mac.intervals[0].fn();
  assert.equal(mac.run('getSyncQueue().length'), 0);
  assert.equal(cloud.patients.has('patient-7'), true);
});

test('an edit made during upload stays queued and pending until its own acknowledgement', async () => {
  const cloud = cloudServer(), mac = device(cloud);
  mac.queue(patient('patient-7', 'old version'));
  cloud.setOnUpload(() => mac.queue(patient('patient-7', 'newer local edit')));
  await mac.run('syncPendingRecords(false)');
  assert.equal(mac.run('getSyncQueue().length'), 1);
  assert.equal(mac.patients()[0].name, 'newer local edit');
  assert.equal(mac.patients()[0].syncStatus, 'pending');
  assert.equal(mac.dot.title, 'Pending Sync');
});

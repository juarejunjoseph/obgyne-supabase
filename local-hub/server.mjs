import 'dotenv/config';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const DATA_DIR = path.resolve(ROOT, 'local-hub-data');
const SNAPSHOT_FILE = path.join(DATA_DIR, 'snapshot.json');
const QUEUE_FILE = path.join(DATA_DIR, 'queue.json');

const PORT = Number(process.env.LOCAL_HUB_PORT || 8787);
const HOST = process.env.LOCAL_HUB_HOST || '0.0.0.0';
const NETLIFY_ORIGIN = String(process.env.NETLIFY_ORIGIN || 'https://obgyne-patient-portalv2.netlify.app').replace(/\/+$/, '');
const IMPORT_ADMIN_TOKEN = String(
  process.env.IMPORT_ADMIN_TOKEN ||
  process.env.INITIATE_ADMIN_TOKEN ||
  process.env.Initiate_admin_token ||
  ''
).trim();

fs.mkdirSync(DATA_DIR, { recursive: true });

const readJson = (file, fallback) => {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
};
const writeJson = (file, value) => {
  const temp = file + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(value, null, 2));
  fs.renameSync(temp, file);
};

let snapshot = readJson(SNAPSHOT_FILE, {
  ok: true,
  revision: '',
  patients: [],
  charts: [],
  appointments: [],
  users: [],
  inventory: {},
  deletedPatients: [],
  deletedCharts: [],
  deletedAppointments: []
});
snapshot.deletedPatients = Array.isArray(snapshot.deletedPatients) ? snapshot.deletedPatients : [];
snapshot.deletedCharts = Array.isArray(snapshot.deletedCharts) ? snapshot.deletedCharts : [];
snapshot.deletedAppointments = Array.isArray(snapshot.deletedAppointments) ? snapshot.deletedAppointments : [];
let queue = readJson(QUEUE_FILE, []);
let cloudCookie = '';
let lastCloudOkAt = '';
let lastCloudError = '';
let flushing = false;
const eventClients = new Set();

const sha256 = value => crypto.createHash('sha256').update(String(value || '')).digest('hex');
const localSessionValue = IMPORT_ADMIN_TOKEN ? sha256(IMPORT_ADMIN_TOKEN) : '';

function saveSnapshot() { writeJson(SNAPSHOT_FILE, snapshot); }
function saveQueue() { writeJson(QUEUE_FILE, queue); }

function broadcastLocalChange(reason = 'change') {
  const payload = JSON.stringify({
    type: 'snapshot-changed',
    reason,
    revision: snapshot.revision || '',
    at: new Date().toISOString()
  });
  for (const res of eventClients) {
    try {
      res.write('event: change\n');
      res.write('data: ' + payload + '\n\n');
    } catch (error) {
      eventClients.delete(res);
    }
  }
}

function parseCookies(header='') {
  const out = {};
  for (const part of String(header).split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    out[decodeURIComponent(part.slice(0, idx).trim())] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

function authorized(req) {
  // Fail closed: a missing .env token must NEVER make the sync API public.
  return Boolean(IMPORT_ADMIN_TOKEN && parseCookies(req.headers.cookie || '').obgyne_local_sync_session === localSessionValue);
}

function json(res, status, body, headers={}) {
  res.writeHead(status, { 'content-type':'application/json; charset=utf-8', 'cache-control':'no-store', ...headers });
  res.end(JSON.stringify(body));
}

async function readBody(req) {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  return raw;
}

function upsertById(rows, record) {
  const list = Array.isArray(rows) ? rows.slice() : [];
  const idx = list.findIndex(x => x && x.id === record.id);
  if (idx >= 0) list[idx] = { ...list[idx], ...record };
  else list.push(record);
  return list;
}

function applyPayloadToSnapshot(payload) {
  if (!payload || !payload.type || !payload.data) return;
  const data = payload.data;

  if (payload.type === 'patient' && payload.action === 'save') {
    snapshot.patients = upsertById(snapshot.patients, { ...data, syncStatus:'synced', syncedAt:new Date().toISOString() });
    snapshot.deletedPatients = (snapshot.deletedPatients || []).filter(x => x.id !== data.id);
  }

  if (payload.type === 'patient_delete' && payload.action === 'delete') {
    const deletedAt = new Date().toISOString();
    const relatedChartIds = (snapshot.charts || []).filter(x => x.patientId === data.id).map(x => x.id).filter(Boolean);
    const relatedAppointmentIds = (snapshot.appointments || []).filter(x => x.patientId === data.id).map(x => x.id).filter(Boolean);
    snapshot.patients = (snapshot.patients || []).filter(x => x.id !== data.id);
    snapshot.charts = (snapshot.charts || []).filter(x => x.patientId !== data.id);
    snapshot.appointments = (snapshot.appointments || []).filter(x => x.patientId !== data.id);
    snapshot.deletedPatients = upsertById(snapshot.deletedPatients || [], { id:data.id, deletedAt });
    relatedChartIds.forEach(id => { snapshot.deletedCharts = upsertById(snapshot.deletedCharts || [], { id, deletedAt }); });
    relatedAppointmentIds.forEach(id => { snapshot.deletedAppointments = upsertById(snapshot.deletedAppointments || [], { id, deletedAt }); });
  }

  if (payload.type === 'chart' && payload.action === 'save') {
    snapshot.charts = upsertById(snapshot.charts, { ...data, syncStatus:'synced', syncedAt:new Date().toISOString() });
    snapshot.deletedCharts = (snapshot.deletedCharts || []).filter(x => x.id !== data.id);
  }

  if (payload.type === 'chart_delete' && payload.action === 'delete') {
    snapshot.charts = (snapshot.charts || []).filter(x => x.id !== data.id);
    snapshot.deletedCharts = upsertById(snapshot.deletedCharts || [], { id:data.id, deletedAt:new Date().toISOString() });
  }

  if (payload.type === 'appointment' && payload.action === 'save') {
    snapshot.appointments = upsertById(snapshot.appointments, { ...data, syncStatus:'synced', syncedAt:new Date().toISOString() });
    snapshot.deletedAppointments = (snapshot.deletedAppointments || []).filter(x => x.id !== data.id);
  }

  snapshot.revision = new Date().toISOString();
  saveSnapshot();
  broadcastLocalChange(payload.type || 'record');
}

async function ensureCloudSession() {
  if (cloudCookie) return;
  if (!IMPORT_ADMIN_TOKEN) throw new Error('IMPORT_ADMIN_TOKEN is not configured on the Local Hub.');

  const response = await fetch(NETLIFY_ORIGIN + '/.netlify/functions/sync-snapshot', {
    method:'POST',
    headers:{ 'content-type':'application/json' },
    body:JSON.stringify({ action:'authorize', token:IMPORT_ADMIN_TOKEN })
  });

  if (!response.ok) throw new Error('Cloud authorization failed with HTTP ' + response.status);
  const setCookie = response.headers.get('set-cookie') || '';
  const match = setCookie.match(/obgyne_sync_session=[^;]+/);
  if (!match) throw new Error('Cloud authorization did not return a sync session cookie.');
  cloudCookie = match[0];
}

async function cloudFetch(functionPath, options={}) {
  await ensureCloudSession();
  let response = await fetch(NETLIFY_ORIGIN + functionPath, {
    ...options,
    headers:{ ...(options.headers || {}), Cookie:cloudCookie }
  });
  if (response.status === 401) {
    cloudCookie = '';
    await ensureCloudSession();
    response = await fetch(NETLIFY_ORIGIN + functionPath, {
      ...options,
      headers:{ ...(options.headers || {}), Cookie:cloudCookie }
    });
  }
  return response;
}

async function refreshSnapshot() {
  try {
    const previousRevision = String(snapshot.revision || '');
    const response = await cloudFetch('/.netlify/functions/sync-snapshot?mode=clinical', {
      method:'GET',
      headers:{ Accept:'application/json' }
    });
    const body = await response.json();
    if (!response.ok || !body.ok) throw new Error(body.error || 'Cloud snapshot failed.');

    const previousDeletedPatients = snapshot.deletedPatients || [];
    const previousDeletedCharts = snapshot.deletedCharts || [];
    const previousDeletedAppointments = snapshot.deletedAppointments || [];

    snapshot = body;
    snapshot.deletedPatients = previousDeletedPatients;
    snapshot.deletedCharts = previousDeletedCharts;
    snapshot.deletedAppointments = previousDeletedAppointments;
    snapshot.ok = true;
    saveSnapshot();

    lastCloudOkAt = new Date().toISOString();
    lastCloudError = '';

    const nextRevision = String(snapshot.revision || '');
    if (nextRevision && nextRevision !== previousRevision) {
      broadcastLocalChange('cloud-refresh');
    }

    return true;
  } catch (error) {
    lastCloudError = error.message || String(error);
    return false;
  }
}

async function flushQueue() {
  if (flushing) return { sent:0, remaining:queue.length, busy:true };
  if (!queue.length) return { sent:0, remaining:0, busy:false };

  flushing = true;
  let sent = 0;
  try {
    const remaining = [];
    for (const item of queue) {
      try {
        const response = await cloudFetch('/.netlify/functions/sync-record', {
          method:'POST',
          headers:{ 'content-type':'application/json', Accept:'application/json' },
          body:JSON.stringify(item.payload)
        });
        const body = await response.json().catch(() => ({}));
        if (!response.ok || !body.ok) throw new Error(body.error || 'HTTP ' + response.status);
        sent += 1;
        lastCloudOkAt = new Date().toISOString();
        lastCloudError = '';
      } catch (error) {
        item.lastError = error.message || String(error);
        item.lastTriedAt = new Date().toISOString();
        lastCloudError = item.lastError;
        remaining.push(item);
      }
    }
    queue = remaining;
    saveQueue();
    return { sent, remaining:queue.length, busy:false };
  } finally {
    flushing = false;
  }
}

function safeStaticPath(urlPath) {
  let requested = decodeURIComponent(urlPath.split('?')[0] || '/');
  if (requested === '/') requested = '/index.html';

  const segments = requested.split('/').filter(Boolean);
  const blockedSegments = new Set([
    '.git', 'node_modules', 'local-hub-data', 'local-hub',
    'database', 'scripts', 'netlify'
  ]);

  if (segments.some(segment => segment.startsWith('.') || blockedSegments.has(segment))) {
    return null;
  }

  const target = path.resolve(ROOT, '.' + requested);
  if (!target.startsWith(ROOT)) return null;
  return target;
}

const mime = {
  '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.mjs':'text/javascript; charset=utf-8',
  '.css':'text/css; charset=utf-8', '.json':'application/json; charset=utf-8', '.png':'image/png',
  '.jpg':'image/jpeg', '.jpeg':'image/jpeg', '.svg':'image/svg+xml', '.ico':'image/x-icon',
  '.webmanifest':'application/manifest+json'
};

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');

    if (url.pathname === '/local-hub/events' && req.method === 'GET') {
      res.writeHead(200, {
        'Content-Type':'text/event-stream',
        'Cache-Control':'no-cache, no-transform',
        'Connection':'keep-alive',
        'Access-Control-Allow-Origin':'*'
      });
      res.write('event: ready\n');
      res.write('data: ' + JSON.stringify({ ok:true, revision:snapshot.revision || '' }) + '\n\n');
      eventClients.add(res);
      const heartbeat = setInterval(() => {
        try { res.write(': keepalive\n\n'); } catch (error) {}
      }, 15000);
      req.on('close', () => {
        clearInterval(heartbeat);
        eventClients.delete(res);
      });
      return;
    }

    if (url.pathname === '/health') {
      return json(res, 200, {
        ok:true,
        service:'OB-Gyne Clinic Local Hub',
        version:'27.0.0-alpha.28',
        hubFix:'sync-safe-2026-11-03',
        mode:'clinic-lan',
        queue:queue.length,
        cachedPatients:(snapshot.patients || []).length,
        cachedCharts:(snapshot.charts || []).length,
        lastCloudOkAt,
        lastCloudError,
        tokenConfigured: Boolean(IMPORT_ADMIN_TOKEN),
        cloudAuthorizationReady: Boolean(IMPORT_ADMIN_TOKEN && !lastCloudError)
      });
    }

    if (url.pathname === '/.netlify/functions/sync-snapshot' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)) || '{}');
      if (body.action !== 'authorize') return json(res, 400, { ok:false, error:'Invalid sync action.' });
      if (!IMPORT_ADMIN_TOKEN) return json(res, 503, { ok:false, error:'The Local Hub has no admin token configured. Use Windows Local Hub Control to configure it.' });
      if (String(body.token || '').trim() !== IMPORT_ADMIN_TOKEN) {
        return json(res, 401, { ok:false, error:'The token entered does not match this Local Hub configuration. Open OB-Gyne Local Hub Control and use Reconfigure Sync Token, then try again.' });
      }
      return json(res, 200, { ok:true, authorized:true, localHub:true }, {
        'Set-Cookie':'obgyne_local_sync_session=' + localSessionValue + '; Path=/; Max-Age=31536000; HttpOnly; SameSite=Strict'
      });
    }

    if (url.pathname === '/.netlify/functions/sync-snapshot' && req.method === 'GET') {
      if (!authorized(req)) return json(res, 401, { ok:false, error:'Sync authorization required.' });
      const mode = url.searchParams.get('mode') || 'full';
      if (mode === 'ping') {
        let revision = snapshot.revision || '';
        let patientCount = (snapshot.patients || []).length;
        let cloudPing = false;

        try {
          const response = await cloudFetch('/.netlify/functions/sync-snapshot?mode=ping', {
            method:'GET',
            headers:{ Accept:'application/json' }
          });
          const body = await response.json().catch(() => ({}));
          if (response.ok && body.ok) {
            revision = body.revision || revision;
            patientCount = Number(body.patientCount || patientCount);
            cloudPing = true;
            lastCloudOkAt = new Date().toISOString();
            lastCloudError = '';
          }
        } catch (error) {
          lastCloudError = error.message || String(error);
        }

        return json(res, 200, {
          ok:true,
          revision,
          patientCount,
          localHub:true,
          cloudPing,
          queue:queue.length
        });
      }

      const freshFromSupabase = await refreshSnapshot();
      // Never report a stale cached database as a successful cloud download.
      // Keep the on-disk snapshot and all browser queues unchanged on failure.
      if (!freshFromSupabase) {
        return json(res, 503, {
          ok:false, localHub:true, freshFromSupabase:false,
          error:'Local Hub could not refresh Supabase: ' + (lastCloudError || 'Unknown error') + '. Existing local records were preserved.'
        });
      }

      return json(res, 200, {
        ...snapshot,
        ok:true,
        localHub:true,
        localFirst:false,
        freshFromSupabase,
        localQueue:queue.length
      });
    }

    if (url.pathname === '/.netlify/functions/sync-record' && req.method === 'POST') {
      if (!authorized(req)) return json(res, 401, { ok:false, error:'Sync authorization required.' });
      const payload = JSON.parse((await readBody(req)) || '{}');

      try {
        const response = await cloudFetch('/.netlify/functions/sync-record', {
          method:'POST',
          headers:{ 'content-type':'application/json', Accept:'application/json' },
          body:JSON.stringify(payload)
        });
        const body = await response.json().catch(() => ({}));

        if (!response.ok || !body.ok) {
          return json(res, response.status || 503, {
            ok:false,
            localHub:true,
            cloudSynced:false,
            error:body.error || ('Supabase returned HTTP ' + response.status)
          });
        }

        // Only update the LAN cache after Supabase has accepted the change.
        applyPayloadToSnapshot(payload);
        if (body.revision) snapshot.revision = body.revision;
        saveSnapshot();

        lastCloudOkAt = new Date().toISOString();
        lastCloudError = '';
        broadcastLocalChange('supabase-record-confirmed');

        return json(res, 200, {
          ...body,
          ok:true,
          localHub:true,
          cloudSynced:true,
          queuedLocal:false,
          localQueue:queue.length,
          revision:body.revision || snapshot.revision || '',
          message:'Confirmed in Supabase.'
        });
      } catch (error) {
        lastCloudError = error.message || String(error);
        return json(res, 503, {
          ok:false,
          localHub:true,
          cloudSynced:false,
          error:'Supabase connection failed: ' + lastCloudError
        });
      }
    }

    if (url.pathname === '/local-hub/sync-now' && req.method === 'POST') {
      if (!authorized(req)) return json(res, 401, { ok:false, error:'Sync authorization required.' });

      const before = queue.length;
      const upload = await flushQueue();
      let cloudRefreshed = false;

      if (upload.remaining === 0) {
        cloudRefreshed = await refreshSnapshot();
      }

      broadcastLocalChange('supabase-sync-now');

      return json(res, upload.remaining === 0 ? 200 : 503, {
        ok:upload.remaining === 0,
        localHub:true,
        requested:before,
        uploaded:upload.sent,
        remaining:upload.remaining,
        cloudRefreshed,
        lastCloudOkAt,
        lastCloudError,
        revision:snapshot.revision || ''
      });
    }

    if (url.pathname === '/local-hub/status') {
      if (!authorized(req)) return json(res, 401, { ok:false, error:'Sync authorization required.' });
      return json(res, 200, { ok:true, queue:queue.length, lastCloudOkAt, lastCloudError, patients:(snapshot.patients || []).length, charts:(snapshot.charts || []).length });
    }

    const file = safeStaticPath(url.pathname);
    if (!file || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404, { 'content-type':'text/plain; charset=utf-8' });
      return res.end('Not found');
    }
    const ext = path.extname(file).toLowerCase();
    const noStoreExtensions = new Set(['.html', '.js', '.mjs', '.css', '.json', '.webmanifest']);
    res.writeHead(200, {
      'content-type':mime[ext] || 'application/octet-stream',
      // Local Hub files are served from this PC and are fast. Never let the
      // browser reuse an older JS/CSS build after an administrator update.
      'cache-control':noStoreExtensions.has(ext) ? 'no-store, max-age=0' : 'private, max-age=3600'
    });
    fs.createReadStream(file).pipe(res);
  } catch (error) {
    json(res, 500, { ok:false, error:error.message || String(error) });
  }
});

server.listen(PORT, HOST, async () => {
  console.log('');
  console.log('OB-Gyne Clinic Local Hub');
  console.log('Listening on http://' + HOST + ':' + PORT);
  console.log('Open from this computer: http://localhost:' + PORT);
  console.log('Other clinic devices: use this computer\'s LAN IP, e.g. http://192.168.1.20:' + PORT);
  console.log('');
  await flushQueue();
  if (!queue.length) await refreshSnapshot();
});

// Poll the shared cloud independently of whether a browser is open.
setInterval(async () => {
  try {
    const result = await flushQueue();
    if (!result.remaining) await refreshSnapshot();
  } catch (error) {
    lastCloudError = error.message || String(error);
  }
}, 15000);

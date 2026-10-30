const CLOUD_SYNC_VERSION = '27.0.0-alpha.1';

const SYNC_KEYS = {
  queue: 'obgyne_sync_queue_v4',
  lastSync: 'obgyne_last_sync_v4',
  lastPull: 'obgyne_last_pull_v2',
  cloudRevision: 'obgyne_cloud_revision_v1',
  lastCloudCheck: 'obgyne_last_cloud_check_v1'
};

const SYNC_VISUAL_STATE = { active: false, percent: 0, message: '', detail: '' };

// v19: no blocking sync overlay. Status is shown only in the existing top bar.
function syncProgressMarkup() { return ''; }
function escapeSyncText(value) { return String(value == null ? '' : value); }
function setSyncProgress(percent, message, detail = '') {
  SYNC_VISUAL_STATE.active = true;
  SYNC_VISUAL_STATE.percent = Math.max(0, Math.min(100, Number(percent) || 0));
  SYNC_VISUAL_STATE.message = message || 'Syncing';
  SYNC_VISUAL_STATE.detail = detail || '';
  document.querySelectorAll('[data-sync-live-status]').forEach(node => {
    node.textContent = `${SYNC_VISUAL_STATE.message} ${Math.round(SYNC_VISUAL_STATE.percent)}%`;
    node.classList.add('sync-live');
  });
}
function hideSyncProgress(delay = 500) {
  window.setTimeout(() => {
    SYNC_VISUAL_STATE.active = false;
    document.querySelectorAll('[data-sync-live-status]').forEach(node => {
      node.classList.remove('sync-live');
      node.textContent = `Queue: ${getSyncQueue().length}`;
    });
  }, delay);
}
function completeSyncProgress() { setSyncProgress(100, 'Sync complete'); hideSyncProgress(650); }
function failSyncProgress() { setSyncProgress(100, 'Sync failed'); hideSyncProgress(1200); }


function getSyncQueue() {
  try {
    const value = JSON.parse(localStorage.getItem(SYNC_KEYS.queue) || '[]');
    return Array.isArray(value) ? value : [];
  } catch (error) {
    console.warn('Unable to read sync queue.', error);
    return [];
  }
}

function saveSyncQueue(queue) {
  localStorage.setItem(SYNC_KEYS.queue, JSON.stringify(Array.isArray(queue) ? queue : []));
}

function addToSyncQueue(payload) {
  if (!payload || !payload.type || !payload.data) return;

  const recordId = payload.data.id || (payload.data.record && Object.entries(payload.data.record).find(([k,v]) => (/Id$/.test(k) || ['medicineId','batchId','ledgerId','auditLogId'].includes(k)) && v)?.[1]) || '';
  const queue = getSyncQueue().filter(item => {
    const current = item && item.payload ? item.payload : {};
    const currentId = current.data ? (current.data.id || (current.data.record && Object.entries(current.data.record).find(([k,v]) => (/Id$/.test(k) || ['medicineId','batchId','ledgerId','auditLogId'].includes(k)) && v)?.[1]) || '') : '';
    return !(recordId && current.type === payload.type && currentId === recordId);
  });

  queue.push({
    queueId: createId('QUEUE'),
    payload,
    createdAt: new Date().toISOString()
  });

  saveSyncQueue(queue);
  updateQueueIndicators();
  if (navigator.onLine && isOnlineSyncEnabled()) {
    clearTimeout(window.__obgAutoUploadTimer);
    window.__obgAutoUploadTimer = setTimeout(() => autoCloudSync(), 250);
  }
}

function getAppsScriptUrl() {
  return String(getSettings().appsScriptUrl || '').trim();
}

function isOnlineSyncEnabled() {
  // The legacy Apps Script bridge is intentionally disabled in the SQL migration branch.
  // New PostgreSQL synchronization will use cloud-database.js and a record-level adapter.
  return false;
}

function isCloudDatabaseEnabled() {
  return typeof getDatabaseConfig === 'function' && getDatabaseConfig().enabled === true;
}

function normalizeAppsScriptUrl(url) {
  return String(url || '').trim().replace(/\?.*$/, '').replace(/\/+$/, '');
}

function validateAppsScriptUrl(url) {
  const normalized = normalizeAppsScriptUrl(url);

  if (!normalized) {
    throw new Error('Apps Script Web App URL is missing. Open Settings and paste the deployed URL ending in /exec.');
  }

  if (/script\.googleusercontent\.com/i.test(normalized)) {
    throw new Error('Do not use the temporary googleusercontent URL. Use the permanent Apps Script Web App URL ending in /exec.');
  }

  if (!/^https:\/\/script\.google\.com\/macros\/s\/[^/]+\/exec$/i.test(normalized)) {
    throw new Error('Invalid Apps Script URL. It must look like https://script.google.com/macros/s/.../exec');
  }

  return normalized;
}

async function sendToAppsScript(payload) {
  const url = validateAppsScriptUrl(getAppsScriptUrl());

  await fetch(url, {
    method: 'POST',
    mode: 'no-cors',
    cache: 'no-store',
    redirect: 'follow',
    body: JSON.stringify(payload)
  });

  return true;
}

function markPayloadAsSynced(payload, syncedAt = new Date().toISOString()) {
  if (!payload || !payload.data) return;

  if (payload.type === 'inventory_record' && typeof markInventoryPayloadSynced === 'function') {
    markInventoryPayloadSynced(payload);
    return;
  }

  if (payload.type === 'user' && typeof saveUsers === 'function') {
    const users = getUsers();
    const index = users.findIndex(item => item.id === payload.data.id);
    if (index >= 0) {
      users[index].syncStatus = 'synced';
      users[index].syncedAt = syncedAt;
      saveUsers(users);
    }
    return;
  }

  if (!payload.data.id) return;

  if (payload.type === 'patient') {
    const patients = getPatients();
    const index = patients.findIndex(item => item.id === payload.data.id);
    if (index >= 0) {
      patients[index].syncStatus = 'synced';
      patients[index].syncedAt = syncedAt;
      savePatients(patients);
    }
  }

  if (payload.type === 'chart') {
    const charts = getCharts();
    const index = charts.findIndex(item => item.id === payload.data.id);
    if (index >= 0) {
      charts[index].syncStatus = 'synced';
      charts[index].syncedAt = syncedAt;
      saveCharts(charts);
    }
  }

  if (payload.type === 'appointment') {
    const appointments = getAppointments();
    const index = appointments.findIndex(item => item.id === payload.data.id);
    if (index >= 0) {
      appointments[index].syncStatus = 'synced';
      appointments[index].syncedAt = syncedAt;
      saveAppointments(appointments);
    }
  }
}

async function syncPendingRecords(showAlert = false) {
  if (!navigator.onLine) {
    if (showAlert) alert('Device is offline. Records remain safely queued on this device.');
    return { sent: 0, remaining: getSyncQueue().length };
  }

  if (!isOnlineSyncEnabled()) {
    if (showAlert) alert('Cloud Sync is disabled in Settings.');
    return { sent: 0, remaining: getSyncQueue().length };
  }

  validateAppsScriptUrl(getAppsScriptUrl());

  const queue = getSyncQueue();
  if (!queue.length) {
    if (showAlert) alert('No pending local records to upload.');
    return { sent: 0, remaining: 0 };
  }

  const remaining = [];
  let sent = 0;
  const totalItems = queue.length;
  const standaloneUpload = !window.__fullSyncInProgress;
  if (standaloneUpload) setSyncProgress(5, 'Syncing queued records', `Preparing ${totalItems} record${totalItems === 1 ? '' : 's'} for upload…`);
  const syncedAt = new Date().toISOString();

  for (const item of queue) {
    const currentNumber = sent + remaining.length + 1;
    const basePercent = window.__fullSyncInProgress ? 15 : 8;
    const rangePercent = window.__fullSyncInProgress ? 50 : 84;
    setSyncProgress(basePercent + ((currentNumber - 1) / Math.max(totalItems, 1)) * rangePercent, 'Uploading records', `Record ${currentNumber} of ${totalItems} · ${item.payload && item.payload.type ? item.payload.type.replace(/_/g, ' ') : 'clinical record'}`);
    try {
      await sendToAppsScript(item.payload);
      markPayloadAsSynced(item.payload, syncedAt);
      sent += 1;
      setSyncProgress(basePercent + (currentNumber / Math.max(totalItems, 1)) * rangePercent, 'Uploading records', `${sent} of ${totalItems} uploaded · ${Math.max(totalItems - currentNumber, 0)} remaining`);
    } catch (error) {
      console.error('Upload failed:', error);
      remaining.push(item);
    }
  }

  saveSyncQueue(remaining);
  localStorage.setItem(SYNC_KEYS.lastSync, syncedAt);
  updateQueueIndicators();

  if (typeof render === 'function') render();
  if (standaloneUpload) completeSyncProgress(`Uploaded ${sent}. Remaining in queue: ${remaining.length}.`);
  if (showAlert) alert(`Upload finished. Sent: ${sent}. Remaining: ${remaining.length}.`);

  return { sent, remaining: remaining.length };
}

function normalizeCloudPatient(row) {
  return {
    id: row.id || row.patientId || '',
    name: row.name || '',
    age: row.age || '',
    sex: row.sex || '',
    civilStatus: row.civilStatus || '',
    contact: row.contact || '',
    address: row.address || '',
    referredBy: row.referredBy || '',
    patientStatus: row.patientStatus || '',
    weight: row.weight || '',
    bp: row.bp || '',
    bmi: row.bmi || '',
    occupation: row.occupation || '',
    chiefComplaint: row.chiefComplaint || '',
    hpi: row.hpi || '',
    pmh: Array.isArray(row.pmh) ? row.pmh : [],
    obgyn: row.obgyn || {},
    obScore: row.obScore || {},
    familyHistory: row.familyHistory || {},
    personalSocial: row.personalSocial || {},
    obgynHistory: row.obgynHistory || '',
    familySocial: row.familySocial || '',
    physicalExam: row.physicalExam || '',
    diagnosis: row.diagnosis || '',
    plan: row.plan || '',
    createdAt: row.createdAt || row.updatedAt || row.syncedAt || new Date().toISOString(),
    updatedAt: row.updatedAt || row.syncedAt || new Date().toISOString(),
    syncedAt: row.syncedAt || new Date().toISOString(),
    syncStatus: 'synced'
  };
}

function normalizeCloudChart(row) {
  const data = row.data || {};
  return {
    id: row.id || row.chartId || '',
    patientId: row.patientId || '',
    patientName: row.patientName || '',
    type: row.type || row.documentType || '',
    documentType: row.documentType || row.type || '',
    title: row.title || '',
    data,
    followUpId: row.followUpId || data.followUpId || '',
    visitId: row.visitId || data.visitId || '',
    visitType: row.visitType || data.visitType || '',
    visitDate: row.visitDate || data.visitDate || '',
    createdAt: row.createdAt || row.syncedAt || new Date().toISOString(),
    updatedAt: row.updatedAt || row.createdAt || row.syncedAt || new Date().toISOString(),
    presetId: row.presetId || '',
    presetName: row.presetName || '',
    presetVersion: row.presetVersion || '',
    manuallyModified: Boolean(row.manuallyModified),
    reviewedBy: row.reviewedBy || '',
    reviewedAt: row.reviewedAt || '',
    syncedAt: row.syncedAt || new Date().toISOString(),
    syncStatus: 'synced'
  };
}

function normalizeCloudAppointment(row) {
  return {
    id: row.id || row.appointmentId || '',
    patientId: row.patientId || '',
    patientName: row.patientName || '',
    appointmentDate: row.appointmentDate || '',
    appointmentTime: row.appointmentTime || '',
    type: row.type || 'Follow-up Check-up',
    reason: row.reason || '',
    status: row.status || 'Scheduled',
    remarks: row.remarks || '',
    createdAt: row.createdAt || row.syncedAt || new Date().toISOString(),
    updatedAt: row.updatedAt || row.createdAt || row.syncedAt || new Date().toISOString(),
    syncedAt: row.syncedAt || new Date().toISOString(),
    syncStatus: 'synced'
  };
}

function mergeByNewest(localRows, cloudRows) {
  const records = new Map();

  cloudRows.forEach(record => {
    if (record && record.id) records.set(record.id, record);
  });

  localRows.forEach(local => {
    if (!local || !local.id) return;

    const cloud = records.get(local.id);
    if (!cloud) {
      records.set(local.id, local);
      return;
    }

    const localTime = new Date(local.updatedAt || local.createdAt || 0).getTime();
    const cloudTime = new Date(cloud.updatedAt || cloud.createdAt || cloud.syncedAt || 0).getTime();

    if (local.syncStatus === 'pending' || localTime > cloudTime) {
      records.set(local.id, local);
    }
  });

  return Array.from(records.values()).sort((a, b) => {
    return new Date(b.updatedAt || b.createdAt || 0) - new Date(a.updatedAt || a.createdAt || 0);
  });
}


function mergePatientRecords(localRows, cloudRows) {
  const localMap = new Map((localRows || []).filter(Boolean).map(record => [record.id, record]));
  const cloudMap = new Map((cloudRows || []).filter(Boolean).map(record => [record.id, record]));
  const ids = new Set([...localMap.keys(), ...cloudMap.keys()]);
  const result = [];
  ids.forEach(id => {
    const local = localMap.get(id);
    const cloud = cloudMap.get(id);
    if (!local) return result.push(cloud);
    if (!cloud) return result.push(local);
    const localTime = new Date(local.updatedAt || local.createdAt || 0).getTime();
    const cloudTime = new Date(cloud.updatedAt || cloud.createdAt || cloud.syncedAt || 0).getTime();
    const localWins = local.syncStatus === 'pending' || localTime > cloudTime;
    const winner = localWins ? local : cloud;
    const fallback = localWins ? cloud : local;
    result.push(Object.assign({}, fallback, winner, {
      patientStatus: winner.patientStatus || fallback.patientStatus || '',
      referredBy: winner.referredBy || fallback.referredBy || '',
      createdAt: winner.createdAt || fallback.createdAt || ''
    }));
  });
  return result.sort((a,b) => new Date(b.updatedAt || b.createdAt || 0) - new Date(a.updatedAt || a.createdAt || 0));
}

function requestJsonp(action = 'download', timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    let baseUrl;

    try {
      baseUrl = validateAppsScriptUrl(getAppsScriptUrl());
    } catch (error) {
      reject(error);
      return;
    }

    const callbackName = '__obgCloud_' + Date.now() + '_' + Math.random().toString(36).slice(2);
    const script = document.createElement('script');
    let finished = false;

    const cleanup = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      try { delete window[callbackName]; } catch (error) { window[callbackName] = undefined; }
      if (script.parentNode) script.parentNode.removeChild(script);
    };

    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('Cloud request timed out. Confirm the latest Code.gs is deployed and the URL ends in /exec.'));
    }, timeoutMs);

    window[callbackName] = response => {
      cleanup();

      if (!response || response.success !== true) {
        reject(new Error(response && response.message ? response.message : 'Cloud request failed.'));
        return;
      }

      resolve(response);
    };

    script.onerror = () => {
      cleanup();
      reject(new Error('Apps Script response could not be loaded. Check the /exec URL and Netlify security headers.'));
    };

    const url = new URL(baseUrl);
    url.searchParams.set('action', action);
    url.searchParams.set('callback', callbackName);
    url.searchParams.set('prefix', callbackName);
    url.searchParams.set('_', String(Date.now()));
    script.src = url.toString();
    script.async = true;

    document.head.appendChild(script);
  });
}

async function testCloudConnection(showAlert = true) {
  if (typeof testDatabaseConnection !== 'function') {
    throw new Error('Cloud database configuration module is not loaded.');
  }
  return testDatabaseConnection(showAlert);
}

async function downloadOnlineRecords(showAlert = true, replaceLocal = false, quiet = false) {
  if (!navigator.onLine) throw new Error('Device is offline.');
  if (!isOnlineSyncEnabled()) throw new Error('Cloud Sync is disabled in Settings.');
  try {
    if (!quiet) setSyncProgress(window.__fullSyncInProgress ? 72 : 15, 'Downloading cloud records', 'Requesting the latest Google Sheet data…');
    const result = await requestJsonp('download', quiet ? 45000 : 60000);
    if (!quiet) setSyncProgress(window.__fullSyncInProgress ? 84 : 62, 'Processing cloud records', 'Checking patients, charts, users, and inventory…');
    const cloudPatients = (result.patients || []).map(normalizeCloudPatient).filter(item => item.id);
    const cloudCharts = (result.charts || []).map(normalizeCloudChart).filter(item => item.id);
    const cloudAppointments = (result.appointments || []).map(normalizeCloudAppointment).filter(item => item.id);
    const deletedChartIds = new Set(Array.isArray(result.deletedChartIds) ? result.deletedChartIds : []);
    if (typeof mergeInventoryCloudPayload === 'function') mergeInventoryCloudPayload(result);
    if (typeof mergeCloudUsers === 'function') mergeCloudUsers(result.users || []);
    if (Array.isArray(result.referrals) && typeof saveReferralDirectory === 'function') saveReferralDirectory(result.referrals.map(item => item.name || item.referralName || item.ReferralName || '').filter(Boolean));
    const localCharts = getCharts().filter(chart => !deletedChartIds.has(chart.id));
    savePatients(replaceLocal ? cloudPatients : mergePatientRecords(getPatients(), cloudPatients));
    saveCharts(replaceLocal ? cloudCharts : mergeByNewest(localCharts, cloudCharts));
    saveAppointments(replaceLocal ? cloudAppointments : mergeByNewest(getAppointments(), cloudAppointments));
    localStorage.setItem(SYNC_KEYS.lastPull, new Date().toISOString());
    if (result.revision) localStorage.setItem(SYNC_KEYS.cloudRevision, String(result.revision));
    reconcileLegacySyncStatuses();
    if (!quiet) setSyncProgress(window.__fullSyncInProgress ? 96 : 92, 'Applying downloaded records', `Patients: ${cloudPatients.length} · Charts: ${cloudCharts.length} · Appointments: ${cloudAppointments.length}`);
    if (typeof render === 'function') render();
    if (!quiet && !window.__fullSyncInProgress) completeSyncProgress();
    if (showAlert) alert(`Cloud download complete. Patients: ${cloudPatients.length}. Charts: ${cloudCharts.length}. Appointments: ${cloudAppointments.length}.`);
    return { patients: cloudPatients.length, charts: cloudCharts.length, revision: result.revision || '' };
  } catch (error) {
    console.error('Download failed:', error);
    if (showAlert) alert('Download failed: ' + error.message);
    throw error;
  }
}

async function fullTwoWaySync(showAlert = true) {
  const message = typeof databaseMigrationNotice === 'function'
    ? databaseMigrationNotice()
    : 'SQL migration is in progress. Configure and test the PostgreSQL connection in Settings.';
  if (showAlert) alert(message);
  return { migrationPending: true, queued: getSyncQueue().length };
}

async function autoCloudSync() {
  if (!navigator.onLine || !isOnlineSyncEnabled() || window.__fullSyncInProgress) return;
  try {
    await syncPendingRecords(false);
  } catch (error) {
    console.warn('Background upload skipped:', error);
  }
}


let CLOUD_WATCH_TIMER = null;
let CLOUD_CHECK_IN_PROGRESS = false;

function canRunQuietCloudPull() {
  if (!navigator.onLine || !isOnlineSyncEnabled() || window.__fullSyncInProgress || CLOUD_CHECK_IN_PROGRESS) return false;
  if (document.hidden) return false;
  if (typeof state !== 'undefined' && !state.loggedIn) return false;
  if (typeof state !== 'undefined' && state.view === 'formEditor') return false;
  const modal = document.getElementById('modalMount');
  if (modal && modal.innerHTML.trim()) return false;
  return true;
}

async function checkForCloudChanges(force = false) {
  if (!canRunQuietCloudPull()) return null;
  const now = Date.now();
  const lastCheck = Number(localStorage.getItem(SYNC_KEYS.lastCloudCheck) || 0);
  if (!force && now - lastCheck < 20000) return null;
  CLOUD_CHECK_IN_PROGRESS = true;
  localStorage.setItem(SYNC_KEYS.lastCloudCheck, String(now));
  try {
    const result = await requestJsonp('ping', 20000);
    const cloudRevision = String(result.revision || '');
    const knownRevision = String(localStorage.getItem(SYNC_KEYS.cloudRevision) || '');
    if (!knownRevision || (cloudRevision && cloudRevision !== knownRevision)) {
      return await downloadOnlineRecords(false, false, true);
    }
    return result;
  } catch (error) {
    console.warn('Quiet cloud check skipped:', error.message || error);
    return null;
  } finally {
    CLOUD_CHECK_IN_PROGRESS = false;
  }
}

function startCloudChangeWatcher() {
  if (CLOUD_WATCH_TIMER) clearInterval(CLOUD_WATCH_TIMER);
  CLOUD_WATCH_TIMER = setInterval(() => checkForCloudChanges(false), 30000);
  setTimeout(() => checkForCloudChanges(true), 1200);
}

/*
  Required startup compatibility function.
  It prevents mixed-version deployments from crashing and restores local
  status based on the actual pending queue.
*/
function reconcileLegacySyncStatuses() {
  try {
    const queue = getSyncQueue();
    const pendingPatientIds = new Set();
    const pendingChartIds = new Set();

    queue.forEach(item => {
      const payload = item && item.payload ? item.payload : {};
      const recordId = payload.data && payload.data.id ? payload.data.id : '';
      if (!recordId) return;
      if (payload.type === 'patient') pendingPatientIds.add(recordId);
      if (payload.type === 'chart') pendingChartIds.add(recordId);
    });

    const patients = getPatients().map(patient => {
      if (!patient || !patient.id) return patient;
      const next = { ...patient };

      if (pendingPatientIds.has(next.id)) {
        next.syncStatus = 'pending';
        next.syncedAt = '';
      } else if (!next.syncStatus || next.syncStatus === 'pending') {
        next.syncStatus = next.syncedAt ? 'synced' : (isOnlineSyncEnabled() ? 'pending' : next.syncStatus || 'pending');
      }

      return next;
    });

    const charts = getCharts().map(chart => {
      if (!chart || !chart.id) return chart;
      const next = { ...chart };

      if (pendingChartIds.has(next.id)) {
        next.syncStatus = 'pending';
        next.syncedAt = '';
      } else if (!next.syncStatus || next.syncStatus === 'pending') {
        next.syncStatus = next.syncedAt ? 'synced' : (isOnlineSyncEnabled() ? 'pending' : next.syncStatus || 'pending');
      }

      return next;
    });

    savePatients(patients);
    saveCharts(charts);
    updateQueueIndicators();
  } catch (error) {
    console.warn('Unable to reconcile legacy sync statuses:', error);
  }
}

function updateQueueIndicators() {
  const count = getSyncQueue().length;
  document.querySelectorAll('[data-sync-queue-count]').forEach(element => {
    element.textContent = String(count);
  });
  const progressQueue = document.getElementById('syncProgressQueue');
  if (progressQueue) progressQueue.textContent = String(count);
}

window.addEventListener('online', () => {
  updateQueueIndicators();
  autoCloudSync();
  checkForCloudChanges(true);
});
window.addEventListener('focus', () => checkForCloudChanges(false));
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkForCloudChanges(false); });
startCloudChangeWatcher();

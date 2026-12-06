const CLOUD_SYNC_VERSION = '27.0.0-alpha.33';

const SYNC_KEYS = {
  queue: 'obgyne_sync_queue_v4',
  lastSync: 'obgyne_last_sync_v4',
  lastPull: 'obgyne_last_pull_v2',
  cloudRevision: 'obgyne_cloud_revision_v1',
  lastCloudCheck: 'obgyne_last_cloud_check_v1',
  activity: 'obgyne_sync_activity_v1',
  pausedInventory: 'obgyne_paused_inventory_uploads_v1',
  inventoryUnsupported: 'obgyne_inventory_upload_unsupported_v1'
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
      const pending = getSyncQueue().length;
      if (isRunningFromLocalHub()) {
        node.textContent = navigator.onLine
          ? (pending ? `Local Database: ${pending} pending` : 'Local Database: Connected')
          : 'Local Database: Disconnected';
      } else {
        node.textContent = navigator.onLine
          ? (pending ? `Supabase: ${pending} pending` : 'Supabase: Connected')
          : 'Supabase: Offline';
      }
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

function getSyncActivity() {
  try {
    const rows = JSON.parse(localStorage.getItem(SYNC_KEYS.activity) || '[]');
    return Array.isArray(rows) ? rows : [];
  } catch (error) {
    return [];
  }
}

function getPausedInventoryUploads() {
  const rows = JSON.parse(localStorage.getItem(SYNC_KEYS.pausedInventory) || '[]');
  if (!Array.isArray(rows)) throw new Error('The saved inventory upload list could not be read.');
  return rows;
}

function pauseInventoryUpload(item, reason) {
  const rows = getPausedInventoryUploads();
  // Persist the complete item before removing it from the active queue.
  // If storage fails, the caller keeps it pending instead of losing work.
  if (!rows.some(row => row.queueId === item.queueId && JSON.stringify(row.payload) === JSON.stringify(item.payload))) {
    rows.push({ ...item, pausedAt: new Date().toISOString(), reason });
    localStorage.setItem(SYNC_KEYS.pausedInventory, JSON.stringify(rows));
  }
  addSyncActivity('paused', item.payload, reason + ' Saved on this browser outside the active upload queue.');
}

function exportPausedInventoryUploads() {
  const blob = new Blob([JSON.stringify({ exportedAt: new Date().toISOString(), items: getPausedInventoryUploads() }, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'obgyne-paused-inventory-uploads.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function syncRecordLabel(payload) {
  const data = payload && payload.data ? payload.data : {};
  if (payload && payload.type === 'patient') return data.name || data.id || 'Patient';
  if (payload && payload.type === 'patient_delete') return data.name || data.id || 'Patient delete';
  if (payload && payload.type === 'chart') return data.title || data.documentType || data.type || data.id || 'Clinical document';
  if (payload && payload.type === 'chart_delete') return data.id || 'Clinical document delete';
  if (payload && payload.type === 'appointment') return data.patientName || data.id || 'Appointment';
  if (payload && payload.type === 'inventory_record') {
    const record = data.record || {};
    return record.genericName || record.medicineId || record.batchId || record.ledgerId || data.collection || 'Inventory record';
  }
  return data.id || (payload && payload.type) || 'Sync item';
}

function addSyncActivity(status, payload, message = '') {
  const rows = getSyncActivity();
  rows.unshift({
    id: createId('SYNCLOG'),
    at: new Date().toISOString(),
    status,
    type: payload && payload.type ? payload.type : 'sync',
    action: payload && payload.action ? payload.action : '',
    label: syncRecordLabel(payload),
    message: String(message || '')
  });
  localStorage.setItem(SYNC_KEYS.activity, JSON.stringify(rows.slice(0, 100)));
}

function isLegacySystemMedicationQueueItem(item) {
  const payload = item && item.payload ? item.payload : {};
  if (payload.type !== 'inventory_record' || !payload.data) return false;
  if (payload.data.collection !== 'MedicationLibrary') return false;
  const record = payload.data.record || {};
  const medicineId = String(record.medicineId || '');
  const createdBy = String(record.createdBy || '');
  const updatedBy = String(record.updatedBy || '');
  return /^MED-\d{4}$/.test(medicineId) &&
    ['System','RX Prescription Medicine Library','Doctor-approved Medicine Library'].some(source =>
      createdBy === source || updatedBy === source
    );
}

function isNonOperationalQueueItem(item) {
  const payload = item && item.payload ? item.payload : {};
  return payload.type === 'user' && payload.action === 'login_update';
}

function cleanupLegacySystemQueue() {
  const queue = getSyncQueue();
  const cleaned = queue.filter(item =>
    !isLegacySystemMedicationQueueItem(item) &&
    !isNonOperationalQueueItem(item)
  );
  if (cleaned.length !== queue.length) {
    saveSyncQueue(cleaned);
  }
  return queue.length - cleaned.length;
}

function addToSyncQueue(payload) {
  if (!payload || !payload.type || !payload.data) return;

  if (isRunningFromLocalHub()) {
    try { localStorage.removeItem(SYNC_KEYS.inventoryUnsupported); } catch (e) {}
  }

  if (payload.type === 'inventory_record' && localStorage.getItem(SYNC_KEYS.inventoryUnsupported) === '1') {
    try {
      pauseInventoryUpload({ queueId: createId('QUEUE'), payload, createdAt: new Date().toISOString() }, 'Inventory uploads are unavailable on the server.');
      updateQueueIndicators();
      return;
    } catch (error) {
      console.warn('Inventory upload could not be paused safely; keeping it in the active queue.', error);
    }
  }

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
  addSyncActivity('pending', payload, 'Queued for Supabase sync.');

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
  // The two supported portals proxy all operational requests through their
  // authenticated sync endpoints. Browser-only Supabase URL/anon settings
  // must not silently disable downloading newly-created patient records.
  const host = String(window.location.hostname || '').toLowerCase();
  return isRunningFromLocalHub() ||
    host === 'obgyne-patient-portalv2.netlify.app' ||
    isCloudDatabaseEnabled();
}

function isCloudDatabaseEnabled() {
  return isRunningFromLocalHub() || (typeof getDatabaseConfig === 'function' && getDatabaseConfig().enabled === true);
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

async function sendToSupabaseRecordSync(payload) {
  const response = await fetch('/.netlify/functions/sync-record', {
    method: 'POST',
    cache: 'no-store',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json'
    },
    body: JSON.stringify(payload)
  });

  let result = {};
  try { result = await response.json(); } catch (error) {}

  if (!response.ok || !result.ok) {
    const err = new Error(result.error || ('Record sync returned HTTP ' + response.status));
    err.status = response.status;
    throw err;
  }

  return result;
}

async function forceLocalHubSupabaseSync() {
  if (!isRunningFromLocalHub()) return { ok:true, skipped:true, uploaded:0, remaining:0 };

  const response = await fetch('/local-hub/sync-now', {
    method:'POST',
    cache:'no-store',
    credentials:'include',
    headers:{ Accept:'application/json' }
  });

  let result = {};
  try { result = await response.json(); } catch (error) {}

  if (!response.ok || !result.ok) {
    const err = new Error(result.error || result.lastCloudError || ('Local Hub Supabase sync returned HTTP ' + response.status));
    err.status = response.status;
    err.result = result;
    throw err;
  }

  return result;
}

let ACTIVE_RECORD_UPLOAD = null;
async function syncPendingRecords(showAlert = false) {
  if (ACTIVE_RECORD_UPLOAD) return await ACTIVE_RECORD_UPLOAD;
  ACTIVE_RECORD_UPLOAD = performSyncPendingRecords(showAlert);
  try {
    return await ACTIVE_RECORD_UPLOAD;
  } finally {
    ACTIVE_RECORD_UPLOAD = null;
  }
}

async function performSyncPendingRecords(showAlert = false) {
  if (!navigator.onLine) {
    if (showAlert) alert('Device is offline. Records remain safely queued on this device.');
    return { sent: 0, remaining: getSyncQueue().length };
  }

  if (!isOnlineSyncEnabled()) {
    if (showAlert) alert('Cloud Database is disabled in Settings.');
    return { sent: 0, remaining: getSyncQueue().length };
  }

  cleanupLegacySystemQueue();
  const queue = getSyncQueue();
  if (!queue.length) {
    if (showAlert) alert('No pending local records to upload.');
    return { sent: 0, remaining: 0 };
  }

  const remaining = [];
  let sent = 0;
  let paused = 0;
  const totalItems = queue.length;
  const standaloneUpload = !window.__fullSyncInProgress;

  if (standaloneUpload) {
    setSyncProgress(5, 'Syncing queued records', `Preparing ${totalItems} record${totalItems === 1 ? '' : 's'} for Supabase…`);
  }

  const syncedAt = new Date().toISOString();

  // Preserve queue order so a newly-created patient is uploaded before its chart.
  if (isRunningFromLocalHub()) {
    try { localStorage.removeItem(SYNC_KEYS.inventoryUnsupported); } catch (e) {}
  }
  for (let index = 0; index < queue.length; index += 1) {
    const item = queue[index];
    const currentNumber = index + 1;
    const basePercent = window.__fullSyncInProgress ? 15 : 8;
    const rangePercent = window.__fullSyncInProgress ? 50 : 84;

    setSyncProgress(
      basePercent + ((currentNumber - 1) / Math.max(totalItems, 1)) * rangePercent,
      isRunningFromLocalHub() ? 'Saving to Local Database' : 'Uploading to Supabase',
      `Record ${currentNumber} of ${totalItems} · ${item.payload && item.payload.type ? item.payload.type.replace(/_/g, ' ') : 'clinical record'}`
    );

    try {
      if (item.payload?.type === 'inventory_record' && localStorage.getItem(SYNC_KEYS.inventoryUnsupported) === '1') {
        pauseInventoryUpload(item, 'Inventory uploads are unavailable on the server.');
        paused += 1;
        continue;
      }
      const result = await sendToSupabaseRecordSync(item.payload);

      if (result && result.localHub && result.cloudSynced === false) {
        throw new Error(result.message || 'Saved to Local Hub but Supabase confirmation is still pending.');
      }

      // An edited record may have been re-queued while the old version was
      // in flight. Do not mark that newer local edit as confirmed.
      const newerQueuedVersion = getSyncQueue().some(live =>
        live.queueId !== item.queueId &&
        live.payload?.type === item.payload?.type &&
        live.payload?.data?.id === item.payload?.data?.id
      );
      if (!newerQueuedVersion) markPayloadAsSynced(item.payload, syncedAt);
      // A write acknowledgement is not a downloaded snapshot. Keep the
      // read cursor unchanged so other devices' intervening edits are pulled.
      addSyncActivity('synced', item.payload, result && result.localHub ? 'Confirmed by Supabase through Local Hub.' : 'Synced successfully to Supabase.');
      if (item.payload && item.payload.type === 'chart' && typeof isAdministrator === 'function' && isAdministrator() && typeof toast === 'function') {
        toast('Clinical record confirmed in Supabase. Staff will receive it automatically.', 'success');
      }
      sent += 1;
    } catch (error) {
      if (item.payload?.type === 'inventory_record' && error?.status === 400 &&
          /^Unsupported sync payload type:\s*inventory_record\.?$/i.test(String(error.message || ''))) {
        try {
          pauseInventoryUpload(item, error.message);
          localStorage.setItem(SYNC_KEYS.inventoryUnsupported, '1');
          paused += 1;
          continue;
        } catch (storageError) {
          console.warn('Inventory upload stays pending because its recovery copy could not be saved.', storageError);
        }
      }
      console.error('Supabase record upload failed:', error);
      addSyncActivity('error', item.payload, error && error.message ? error.message : 'Unknown sync error.');
      if (typeof toast === 'function') {
        toast('Local server sync error: ' + (error && error.message ? error.message : 'Unknown error'), 'error');
      }

      // If the device lost its secure sync session, keep this and all later
      // records pending so nothing is silently dropped or reordered.
      if (error && error.status === 401) {
        remaining.push(...queue.slice(index));
        break;
      }

      remaining.push(item);
    }
  }

  // The queue may have received additional records while this upload was
  // awaiting network requests. Preserve those newer entries and any updated
  // replacement for an in-flight record. Never overwrite the live queue with
  // a stale snapshot.
  const processedById = new Map(queue.map(item => [item.queueId, item]));
  const liveQueue = getSyncQueue();
  const failedIds = new Set(remaining.map(item => item.queueId));
  const preserved = liveQueue.filter(item => {
    const processed = processedById.get(item.queueId);
    if (!processed) return true;
    if (failedIds.has(item.queueId)) return true;
    return JSON.stringify(processed.payload) !== JSON.stringify(item.payload);
  });
  // If an upload failed but a concurrent edit replaced the queued record,
  // keep the new version rather than resurrecting an older snapshot.
  const preservedIds = new Set(preserved.map(item => item.queueId));
  const preservedRecords = new Set(preserved.map(item => (item.payload?.type || '') + ':' + (item.payload?.data?.id || '')));
  const missingFailures = remaining.filter(item => !preservedIds.has(item.queueId) &&
    !preservedRecords.has((item.payload?.type || '') + ':' + (item.payload?.data?.id || '')));
  saveSyncQueue([...missingFailures, ...preserved]);
  const pendingCount = getSyncQueue().length;
  localStorage.setItem(SYNC_KEYS.lastSync, syncedAt);
  updateQueueIndicators();

  if (sent > 0) scheduleDeferredCloudRender();

  if (standaloneUpload) {
    if (pendingCount) failSyncProgress();
    else completeSyncProgress();
  }

  if (showAlert) {
    alert(`Upload finished. Sent: ${sent}. Remaining: ${pendingCount}. Inventory paused: ${paused}.`);
  }

  return { sent, remaining: pendingCount, paused };
}

async function authorizeSupabaseSyncSession(showAlert = true, tokenOverride = '') {
  const token = String(tokenOverride || '').trim();
  if (!token) {
    if (showAlert) alert('Enter the Sync Authorization Token in Profile / Settings → Database & Sync.');
    return false;
  }

  const response = await fetch('/.netlify/functions/sync-snapshot', {
    method: 'POST',
    cache: 'no-store',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'authorize', token })
  });

  let result = {};
  try { result = await response.json(); } catch (error) {}

  if (!response.ok || !result.ok) {
    localStorage.removeItem('obgyne_supabase_sync_authorized_v1');
    if (showAlert) alert('Sync authorization failed: ' + (result.error || ('HTTP ' + response.status)));
    return false;
  }

  // Verify the secure HttpOnly cookie was retained.
  const verify = await fetch('/.netlify/functions/sync-snapshot?mode=ping&_=auth', {
    method: 'GET',
    cache: 'no-store',
    credentials: 'include',
    headers: { Accept: 'application/json' }
  });

  if (!verify.ok) {
    localStorage.removeItem('obgyne_supabase_sync_authorized_v1');
    if (showAlert) alert('Authorization was accepted, but this browser did not retain the secure sync session.');
    return false;
  }

  localStorage.setItem('obgyne_supabase_sync_authorized_v1', new Date().toISOString());
  if (showAlert) alert('This device is now authorized for automatic Supabase sync.');
  return true;
}

async function authorizeSupabaseSyncFromSettings() {
  const tokenInput = document.getElementById('set_syncAuthorizationToken');
  const passwordInput = document.getElementById('set_syncAuthorizationPassword');
  const status = document.getElementById('syncAuthorizationStatus');
  const token = tokenInput ? tokenInput.value.trim() : '';
  const password = passwordInput ? passwordInput.value : '';

  const setStatus = (message, type = '') => {
    if (!status) return;
    status.textContent = message;
    status.className = type === 'error' ? 'status-bad' : type === 'success' ? 'status-ok' : 'help-text';
  };

  if (!token) {
    setStatus('Enter the clinic Sync Authorization Token.', 'error');
    alert('Authorization failed: Sync Authorization Token is required.');
    return;
  }

  if (!password) {
    setStatus('Enter your current user password.', 'error');
    alert('Authorization failed: Current user password is required.');
    return;
  }

  if (typeof verifyCurrentUserPassword !== 'function') {
    setStatus('User password verification is unavailable.', 'error');
    alert('Authorization failed: User password verification is unavailable.');
    return;
  }

  const passwordOk = await verifyCurrentUserPassword(password);
  if (!passwordOk) {
    if (passwordInput) {
      passwordInput.value = '';
      passwordInput.focus();
    }
    setStatus('Incorrect user password. Device was not authorized.', 'error');
    alert('Authorization failed: Incorrect user password.');
    return;
  }

  setStatus('Verifying clinic token and authorizing this device…');

  try {
    const ok = await authorizeSupabaseSyncSession(false, token);

    if (!ok) {
      if (tokenInput) {
        tokenInput.value = '';
        tokenInput.focus();
      }
      if (passwordInput) passwordInput.value = '';
      setStatus('Authorization failed. Check the clinic token and try again.', 'error');
      alert('Authorization failed: The clinic Sync Authorization Token was not accepted.');
      return;
    }

    if (tokenInput) tokenInput.value = '';
    if (passwordInput) passwordInput.value = '';

    setStatus('Authorized. Automatic Supabase sync is enabled on this browser.', 'success');
    alert('Device authorized successfully. Automatic Supabase sync is now enabled on this browser.');

    setTimeout(() => {
      if (typeof fullTwoWaySync === 'function') {
        fullTwoWaySync(false).catch(error => {
          console.warn('Initial sync after authorization failed:', error);
          setStatus('Authorized, but the first sync failed: ' + (error.message || 'Unknown error'), 'error');
          alert('Device authorization succeeded, but the first Supabase sync failed: ' + (error.message || 'Unknown error'));
        });
      }
    }, 250);
  } catch (error) {
    if (passwordInput) passwordInput.value = '';
    setStatus('Authorization error: ' + (error.message || 'Unknown error'), 'error');
    alert('Authorization error: ' + (error.message || 'Unknown error'));
  }
}

async function requestSupabaseSnapshot(mode = 'full', allowAuthorize = false) {
  const response = await fetch('/.netlify/functions/sync-snapshot?mode=' + encodeURIComponent(mode), {
    method: 'GET',
    cache: 'no-store',
    credentials: 'include',
    headers: { Accept: 'application/json' }
  });

  let result = {};
  try { result = await response.json(); } catch (error) {}

  if (!response.ok || !result.ok) {
    const err = new Error(result.error || ('Supabase sync returned HTTP ' + response.status));
    err.status = response.status;
    throw err;
  }

  return result;
}

function normalizeCloudPatient(row) {
  return {
    id: row.id || row.patientId || '',
    recordDate: row.recordDate || row.record_date || '',
    name: row.name || '',
    age: row.age ?? '',
    sex: row.sex || '',
    civilStatus: row.civilStatus || row.civil_status || '',
    contact: row.contact || '',
    address: row.address || '',
    referredBy: row.referredBy || row.referred_by || '',
    patientStatus: row.patientStatus || row.patient_status || '',
    weight: row.weight ?? '',
    bp: row.bp || '',
    bmi: row.bmi || '',
    occupation: row.occupation || '',
    chiefComplaint: row.chiefComplaint || row.chief_complaint || '',
    hpi: row.hpi || '',
    pmh: Array.isArray(row.pmh) ? row.pmh : [],
    obgyn: row.obgyn || {},
    obScore: row.obScore || row.ob_score || {},
    familyHistory: row.familyHistory || row.family_history || {},
    personalSocial: row.personalSocial || row.personal_social || {},
    obgynHistory: row.obgynHistory || row.obgyn_history || '',
    familySocial: row.familySocial || row.family_social || '',
    physicalExam: row.physicalExam || row.physical_exam || '',
    diagnosis: row.diagnosis || '',
    plan: row.plan || '',
    createdAt: row.createdAt || row.created_at || row.updatedAt || row.updated_at || new Date().toISOString(),
    updatedAt: row.updatedAt || row.updated_at || row.createdAt || row.created_at || new Date().toISOString(),
    syncedAt: row.syncedAt || row.updatedAt || row.updated_at || new Date().toISOString(),
    syncStatus: 'synced'
  };
}

function normalizeCloudChart(row) {
  const data = row.data || {};
  return {
    id: row.id || row.chartId || '',
    patientId: row.patientId || row.patient_id || '',
    patientName: row.patientName || '',
    type: row.type || row.documentType || row.document_type || '',
    documentType: row.documentType || row.document_type || row.type || '',
    title: row.title || '',
    data,
    followUpId: row.followUpId || row.follow_up_id || data.followUpId || '',
    visitId: row.visitId || row.visit_id || data.visitId || '',
    visitType: row.visitType || data.visitType || '',
    visitDate: row.visitDate || row.visit_date || row.documentDate || row.document_date || data.visitDate || '',
    createdAt: row.createdAt || row.created_at || row.updatedAt || row.updated_at || new Date().toISOString(),
    updatedAt: row.updatedAt || row.updated_at || row.createdAt || row.created_at || new Date().toISOString(),
    presetId: row.presetId || data.selectedPreset || '',
    presetName: row.presetName || data.presetName || '',
    presetVersion: row.presetVersion || data.presetVersion || '',
    manuallyModified: Boolean(row.manuallyModified || data.manuallyModified),
    reviewedBy: row.reviewedBy || row.reviewed_by || data.reviewedBy || '',
    reviewedAt: row.reviewedAt || row.reviewed_at || data.reviewedAt || '',
    syncedAt: row.syncedAt || row.updatedAt || row.updated_at || new Date().toISOString(),
    syncStatus: 'synced'
  };
}

function normalizeCloudAppointment(row) {
  const rawDate = row.appointmentDate || row.appointment_date || '';
  const dateKey = (typeof recordLocalDateKey === 'function' ? recordLocalDateKey(rawDate) : '') || String(rawDate || '').slice(0, 10);
  return {
    id: row.id || row.appointmentId || '',
    patientId: row.patientId || row.patient_id || '',
    patientName: row.patientName || row.requesterName || row.requester_name || '',
    requesterPhone: row.requesterPhone || row.requester_phone || '',
    requesterEmail: row.requesterEmail || row.requester_email || '',
    bookingSource: row.bookingSource || row.booking_source || 'clinic_portal',
    clinicLocation: row.clinicLocation || row.clinic_location || '',
    service: row.service || '',
    appointmentDate: dateKey,
    appointmentTime: row.appointmentTime || row.appointment_time || '',
    type: row.type || row.service || 'Follow-up Check-up',
    reason: row.reason || '',
    status: row.status || 'Scheduled',
    remarks: row.remarks || row.notes || '',
    createdAt: row.createdAt || row.created_at || row.updatedAt || row.updated_at || new Date().toISOString(),
    updatedAt: row.updatedAt || row.updated_at || row.createdAt || row.created_at || new Date().toISOString(),
    syncedAt: row.syncedAt || row.updatedAt || row.updated_at || new Date().toISOString(),
    syncStatus: 'synced'
  };
}

function mergeByNewest(localRows, cloudRows) {
  const records = new Map();
  (cloudRows || []).forEach(record => { if (record && record.id) records.set(record.id, record); });
  (localRows || []).forEach(local => {
    if (!local || !local.id) return;
    const cloud = records.get(local.id);
    if (!cloud) {
      records.set(local.id, local);
      return;
    }
    const localTime = new Date(local.updatedAt || local.createdAt || 0).getTime();
    const cloudTime = new Date(cloud.updatedAt || cloud.createdAt || cloud.syncedAt || 0).getTime();
    // Confirmed Supabase records are authoritative. A browser clock can be
    // ahead of the server and must not hide a newer doctor's consultation.
    // Preserve local edits only while their upload is genuinely queued.
    const queued = getSyncQueue().some(item => item && item.payload && item.payload.type === 'chart' && item.payload.data && item.payload.data.id === local.id);
    if (queued) records.set(local.id, local);
  });
  return Array.from(records.values()).sort((a,b) => new Date(b.updatedAt || b.createdAt || 0) - new Date(a.updatedAt || a.createdAt || 0));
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
    // The cloud is authoritative unless this browser has an actual pending
    // patient upload. Clock skew and stale syncStatus must not mask changes.
    const localWins = getSyncQueue().some(item =>
      item?.payload?.type === 'patient' && item.payload?.data?.id === id
    );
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

async function testCloudConnection(showAlert = true) {
  if (typeof testDatabaseConnection !== 'function') {
    throw new Error('Cloud database configuration module is not loaded.');
  }
  return testDatabaseConnection(showAlert);
}

function confirmedPatientsMissingFromSnapshot(result, localPatients, queue, patientsBeforeDownload = localPatients) {
  // Absence is meaningful only in a complete, successful, fresh cloud read.
  if (!result.ok || result.completeClinicalSnapshot !== true || !Array.isArray(result.patients) ||
      (result.localHub && result.freshFromSupabase !== true)) return [];
  const cloudIds = new Set(result.patients.map(patient => patient.id).filter(Boolean));
  const before = new Map(patientsBeforeDownload.map(patient => [patient.id, patient]));
  const pendingIds = new Set();
  queue.forEach(item => {
    const payload = item.payload || {}, data = payload.data || {};
    if (payload.type === 'patient') pendingIds.add(data.id);
    if (payload.type === 'chart' || payload.type === 'appointment') pendingIds.add(data.patientId);
  });
  return localPatients.filter(patient => patient.id && !cloudIds.has(patient.id) &&
    !pendingIds.has(patient.id) && patient.syncStatus === 'synced' && patient.syncedAt &&
    before.get(patient.id)?.syncStatus === 'synced' &&
    before.get(patient.id)?.syncedAt === patient.syncedAt &&
    before.get(patient.id)?.updatedAt === patient.updatedAt).map(patient => patient.id);
}

async function performDownloadOnlineRecords(showAlert = true, replaceLocal = false, quiet = false, allowAuthorize = false) {
  if (!navigator.onLine) throw new Error('Device is offline.');
  if (!isOnlineSyncEnabled()) throw new Error('Cloud Database is disabled in Settings.');
  try {
    if (!quiet) setSyncProgress(window.__fullSyncInProgress ? 72 : 15, 'Downloading Supabase data', 'Requesting the latest PostgreSQL snapshot…');
    const patientsBeforeDownload = getPatients();
    const result = await requestSupabaseSnapshot('clinical', allowAuthorize);

    if (!quiet) setSyncProgress(window.__fullSyncInProgress ? 84 : 62, 'Processing Supabase data', 'Checking patients, charts, appointments, users, and inventory…');
    const cloudPatients = (result.patients || []).map(normalizeCloudPatient).filter(item => item.id);
    const cloudCharts = (result.charts || []).map(normalizeCloudChart).filter(item => item.id);
    const cloudAppointments = (result.appointments || []).map(normalizeCloudAppointment).filter(item => item.id);

    const deletedPatientIds = new Set((result.deletedPatients || []).map(x => x && x.id).filter(Boolean));
    confirmedPatientsMissingFromSnapshot(result, getPatients(), getSyncQueue(), patientsBeforeDownload).forEach(id => deletedPatientIds.add(id));
    // A queued local deletion must not reappear while waiting for its upload.
    getSyncQueue().filter(item => item.payload?.type === 'patient_delete').forEach(item => deletedPatientIds.add(item.payload.data.id));
    const deletedChartIds = new Set((result.deletedCharts || []).map(x => x && x.id).filter(Boolean));
    const deletedAppointmentIds = new Set((result.deletedAppointments || []).map(x => x && x.id).filter(Boolean));

    if (deletedPatientIds.size) {
      savePatients(getPatients().filter(p => !deletedPatientIds.has(p.id)));
      saveCharts(getCharts().filter(c => !deletedPatientIds.has(c.patientId)));
      saveAppointments(getAppointments().filter(a => !deletedPatientIds.has(a.patientId)));
    }
    if (deletedChartIds.size) {
      saveCharts(getCharts().filter(c => !deletedChartIds.has(c.id)));
    }
    if (deletedAppointmentIds.size) {
      saveAppointments(getAppointments().filter(a => !deletedAppointmentIds.has(a.id)));
    }

    if (result.inventory && typeof mergeInventoryCloudPayload === 'function') mergeInventoryCloudPayload(result);
    if (result.inventory && Array.isArray(result.inventory.TodayDoneStatus)) {
      try {
        const currentDone = JSON.parse(localStorage.getItem('obgyne_today_done_v1') || '{}');
        result.inventory.TodayDoneStatus.forEach(item => {
          if (item && item.date && item.patientId) {
            if (!currentDone[item.date]) currentDone[item.date] = {};
            if (item.done) currentDone[item.date][item.patientId] = true;
            else delete currentDone[item.date][item.patientId];
          }
        });
        localStorage.setItem('obgyne_today_done_v1', JSON.stringify(currentDone));
      } catch (e) {}
    }
    if (typeof mergeCloudUsers === 'function') mergeCloudUsers(result.users || []);

    const activeCloudPatients = cloudPatients.filter(p => !deletedPatientIds.has(p.id));
    const activeCloudCharts = cloudCharts.filter(c => !deletedChartIds.has(c.id) && !deletedPatientIds.has(c.patientId));
    const activeCloudAppointments = cloudAppointments.filter(a => !deletedAppointmentIds.has(a.id) && !deletedPatientIds.has(a.patientId));

    const authoritativeLocalHub = result.localHubAuthoritative === true;
    const queuedChartIds = new Set(getSyncQueue().filter(i => i.payload?.type === 'chart').map(i => i.payload.data?.id).filter(Boolean));
    const queuedApptIds = new Set(getSyncQueue().filter(i => i.payload?.type === 'appointment').map(i => i.payload.data?.id).filter(Boolean));
    const cloudChartIdSet = new Set(activeCloudCharts.map(c => c.id));
    const cloudApptIdSet = new Set(activeCloudAppointments.map(a => a.id));

    const filteredLocalCharts = getCharts().filter(c => {
      if (deletedChartIds.has(c.id) || deletedPatientIds.has(c.patientId)) return false;
      if (authoritativeLocalHub && c.syncStatus === 'synced' && !queuedChartIds.has(c.id) && !cloudChartIdSet.has(c.id)) return false;
      return true;
    });
    const filteredLocalAppts = getAppointments().filter(a => {
      if (deletedAppointmentIds.has(a.id) || deletedPatientIds.has(a.patientId)) return false;
      if (authoritativeLocalHub && a.syncStatus === 'synced' && !queuedApptIds.has(a.id) && !cloudApptIdSet.has(a.id)) return false;
      return true;
    });

    savePatients(replaceLocal ? activeCloudPatients : mergePatientRecords(getPatients().filter(p => !deletedPatientIds.has(p.id)), activeCloudPatients));
    saveCharts(replaceLocal ? activeCloudCharts : mergeByNewest(filteredLocalCharts, activeCloudCharts));
    saveAppointments(replaceLocal ? activeCloudAppointments : mergeByNewest(filteredLocalAppts, activeCloudAppointments));

    localStorage.setItem(SYNC_KEYS.lastPull, new Date().toISOString());
    if (result.revision) localStorage.setItem(SYNC_KEYS.cloudRevision, String(result.revision));
    reconcileLegacySyncStatuses();

    if (!quiet) setSyncProgress(window.__fullSyncInProgress ? 96 : 92, 'Applying Supabase records', `Patients: ${cloudPatients.length} · Charts: ${cloudCharts.length} · Appointments: ${cloudAppointments.length}`);
    if (!quiet) {
      // A manual refresh should visibly update the chart history, but must
      // never discard an in-progress consultation or focused input.
      if (typeof render === 'function' && isUiSafeForBackgroundRender()) render();
      else scheduleDeferredCloudRender();
    } else {
      // Operational Local Hub rule:
      // background cloud synchronization may update localStorage, but it must
      // NEVER rebuild the active staff screen. Re-rendering here interrupts
      // Record Patient, transactions, forms, typing, and print workflows.
      // Fresh synchronized data appears naturally on the next staff-initiated
      // navigation/render without stealing focus from current work.
      scheduleDeferredCloudRender();
    }
    if (typeof buildStaffRecordNotifications === 'function' && typeof showPersistentStaffRecordAttention === 'function') {
      showPersistentStaffRecordAttention(buildStaffRecordNotifications());
    }
    if (!quiet && !window.__fullSyncInProgress) completeSyncProgress();
    if (showAlert) alert(`Supabase sync complete. Patients: ${cloudPatients.length}. Charts: ${cloudCharts.length}. Appointments: ${cloudAppointments.length}.`);
    return { patients: cloudPatients.length, charts: cloudCharts.length, appointments: cloudAppointments.length, revision: result.revision || '' };
  } catch (error) {
    console.error('Supabase download failed:', error);
    if (showAlert) alert('Supabase sync failed: ' + error.message);
    throw error;
  }
}

let CLOUD_DOWNLOAD_PROMISE = null;

async function downloadOnlineRecords(showAlert = true, replaceLocal = false, quiet = false, allowAuthorize = false) {
  if (CLOUD_DOWNLOAD_PROMISE) return await CLOUD_DOWNLOAD_PROMISE;

  CLOUD_DOWNLOAD_PROMISE = performDownloadOnlineRecords(showAlert, replaceLocal, quiet, allowAuthorize);
  try {
    return await CLOUD_DOWNLOAD_PROMISE;
  } finally {
    CLOUD_DOWNLOAD_PROMISE = null;
  }
}

async function hardRefreshFromSupabase(showAlert = true) {
  if (!navigator.onLine) throw new Error('Device is offline.');
  if (!isOnlineSyncEnabled()) throw new Error('Cloud Database is disabled in Settings.');

  window.__fullSyncInProgress = true;
  try {
    setSyncProgress(5, 'Reconnecting to Supabase', 'Preparing a fresh online database download…');

    if (getSyncQueue().length) {
      setSyncProgress(15, 'Uploading pending browser changes', 'Clearing this device queue before replacing shared data…');
      const upload = await syncPendingRecords(false);
      if (upload.remaining) {
        throw new Error('This device still has ' + upload.remaining + ' pending record(s). Complete upload before replacing local data.');
      }
    }

    if (isRunningFromLocalHub()) {
      setSyncProgress(32, 'Synchronizing Local Hub', 'Flushing the Local Hub queue to Supabase before download…');
      const hub = await forceLocalHubSupabaseSync();
      if (hub.remaining) {
        throw new Error('The Local Hub still has ' + hub.remaining + ' pending record(s) for Supabase.');
      }
    }

    localStorage.removeItem(SYNC_KEYS.cloudRevision);
    localStorage.removeItem(SYNC_KEYS.lastCloudCheck);

    setSyncProgress(55, 'Downloading latest Supabase data', 'Fetching all current patients, chart history, prescriptions, appointments, and shared records…');
    const pulled = await downloadOnlineRecords(false, false, false, false);

    if (LOCAL_HUB_EVENT_SOURCE) {
      try { LOCAL_HUB_EVENT_SOURCE.close(); } catch (error) {}
      LOCAL_HUB_EVENT_SOURCE = null;
    }
    if (isRunningFromLocalHub()) startLocalHubEventStream();

    const syncedAt = new Date().toISOString();
    localStorage.setItem(SYNC_KEYS.lastSync, syncedAt);
    completeSyncProgress();

    if (showAlert) {
      alert(
        'Latest Supabase data downloaded successfully.\n\n' +
        'Patients: ' + pulled.patients + '\n' +
        'Chart records: ' + pulled.charts + '\n' +
        'Appointments: ' + pulled.appointments + '\n\n' +
        'This Staff device is now using the latest confirmed online data.'
      );
    }

    return pulled;
  } catch (error) {
    failSyncProgress();
    throw error;
  } finally {
    window.__fullSyncInProgress = false;
  }
}

async function fullTwoWaySync(showAlert = true) {
  if (!navigator.onLine) throw new Error('Device is offline.');
  if (!isOnlineSyncEnabled()) throw new Error('Cloud Database is disabled in Settings.');

  window.__fullSyncInProgress = true;
  try {
    setSyncProgress(5, 'Syncing with Supabase', 'Checking for pending local changes…');

    let uploadResult = { sent: 0, remaining: getSyncQueue().length };
    if (getSyncQueue().length) {
      setSyncProgress(12, 'Uploading browser changes', 'Sending pending records to the Local Hub / Supabase…');
      uploadResult = await syncPendingRecords(false);
    }

    let hubUpload = { uploaded:0, remaining:0, skipped:true };
    if (isRunningFromLocalHub()) {
      setSyncProgress(48, 'Confirming Supabase upload', 'Flushing the Clinic Local Hub queue directly to Supabase…');
      hubUpload = await forceLocalHubSupabaseSync();
      if (hubUpload.remaining) {
        throw new Error('Supabase still has ' + hubUpload.remaining + ' pending Local Hub record(s).');
      }
    }

    setSyncProgress(72, 'Downloading complete Supabase database', 'Loading all current patients, chart history, appointments, users, and shared clinic records…');
    const pulled = await downloadOnlineRecords(false, false, false, showAlert);

    localStorage.setItem(SYNC_KEYS.lastSync, new Date().toISOString());
    completeSyncProgress();

    if (showAlert) {
      alert(
        'Database sync completed.\n\n' +
        'Uploaded local changes: ' + uploadResult.sent + '\n' +
        'Pending local changes: ' + uploadResult.remaining + '\n' +
        'Patients from Supabase: ' + pulled.patients + '\n' +
        'Charts from Supabase: ' + pulled.charts + '\n' +
        'Appointments from Supabase: ' + pulled.appointments
      );
    }

    return { ...pulled, uploaded: uploadResult.sent, pending: uploadResult.remaining, hubUploaded:hubUpload.uploaded || 0, hubPending:hubUpload.remaining || 0 };
  } finally {
    window.__fullSyncInProgress = false;
  }
}

async function autoCloudSync() {
  if (!navigator.onLine || !isOnlineSyncEnabled() || window.__fullSyncInProgress) return;
  try {
    if (getSyncQueue().length) {
      await syncPendingRecords(false);
    }
    await checkForCloudChanges(false);
  } catch (error) {
    console.warn('Background Supabase sync skipped:', error);
  }
}


let CLOUD_WATCH_TIMER = null;
let CLOUD_CHECK_IN_PROGRESS = false;
let LOCAL_HUB_EVENT_SOURCE = null;
let LOCAL_HUB_EVENT_REFRESH_TIMER = null;
let DEFERRED_UI_RENDER_TIMER = null;
let LAST_USER_ACTIVITY_AT = Date.now();

function markLocalHubUserActivity() {
  LAST_USER_ACTIVITY_AT = Date.now();
}

['pointerdown', 'keydown', 'input', 'change'].forEach(eventName => {
  document.addEventListener(eventName, markLocalHubUserActivity, true);
});
window.addEventListener('beforeprint', () => { window.__obgPrintInProgress = true; markLocalHubUserActivity(); });
window.addEventListener('afterprint', () => { window.__obgPrintInProgress = false; markLocalHubUserActivity(); scheduleDeferredCloudRender(); });

function isRunningFromLocalHub() {
  const host = String(window.location.hostname || '').toLowerCase();
  const port = String(window.location.port || '');
  return port === '8780' || port === '8787' || host.endsWith('.local') || host === '127.0.0.1' || host === 'localhost' || /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host);
}

function isUiSafeForBackgroundRender() {
  if (document.hidden || window.__obgPrintInProgress) return false;
  if (typeof state !== 'undefined' && !state.loggedIn) return false;
  if (typeof state !== 'undefined' && state.view === 'formEditor') return false;
  if (Date.now() - LAST_USER_ACTIVITY_AT < 1500) return false;

  const active = document.activeElement;
  if (active && (
    active.matches?.('input, textarea, select') ||
    active.isContentEditable
  )) return false;

  const modal = document.getElementById('modalMount');
  if (modal && modal.innerHTML.trim()) return false;
  return true;
}

function scheduleDeferredCloudRender() {
  window.__obgDeferredUiRender = true;
  clearTimeout(DEFERRED_UI_RENDER_TIMER);
  DEFERRED_UI_RENDER_TIMER = setTimeout(() => {
    if (!window.__obgDeferredUiRender) return;
    const modal = document.getElementById('modalMount');
    if (typeof state !== 'undefined' && state.loggedIn && state.view === 'patients' &&
        !document.hidden && !window.__obgPrintInProgress &&
        !(modal && modal.innerHTML.trim()) && Date.now() - LAST_USER_ACTIVITY_AT >= 1500 &&
        typeof refreshPatientListRows === 'function' && refreshPatientListRows()) {
      window.__obgDeferredUiRender = false;
      return;
    }
    if (!isUiSafeForBackgroundRender()) {
      scheduleDeferredCloudRender();
      return;
    }

    const passiveViews = new Set(['dashboard', 'patients', 'todayPatients', 'patientDetail', 'history', 'appointments', 'inventory', 'physicalCount', 'dispensing']);
    if (typeof state !== 'undefined' && !passiveViews.has(state.view)) return;

    if (typeof render === 'function') render();
    window.__obgDeferredUiRender = false;
  }, 350);
}

function startLocalHubEventStream() {
  if (!isRunningFromLocalHub() || typeof EventSource === 'undefined') return;
  if (LOCAL_HUB_EVENT_SOURCE) {
    try { LOCAL_HUB_EVENT_SOURCE.close(); } catch (error) {}
  }

  try {
    const source = new EventSource('/local-hub/events');
    LOCAL_HUB_EVENT_SOURCE = source;

    source.addEventListener('change', event => {
      clearTimeout(LOCAL_HUB_EVENT_REFRESH_TIMER);

      LOCAL_HUB_EVENT_REFRESH_TIMER = setTimeout(async () => {
        try {
          // Never interrupt login, data entry, modal work, or printing.
          // The regular revision watcher will apply the update as soon as the UI is safe.
          if (!canRunQuietCloudPull()) {
            window.__obgDeferredCloudRefresh = true;
            return;
          }

          await checkForCloudChanges(true);
          window.__obgDeferredCloudRefresh = false;
        } catch (error) {
          console.warn('Shared clinic refresh skipped:', error.message || error);
        }
      }, 120);
    });

    source.onerror = () => {
      // EventSource reconnects automatically. Polling remains as fallback.
    };
  } catch (error) {
    console.warn('Local Hub event stream unavailable:', error.message || error);
  }
}

function canRunQuietCloudPull() {
  if (!navigator.onLine || !isOnlineSyncEnabled() || window.__fullSyncInProgress || CLOUD_CHECK_IN_PROGRESS) return false;
  // Reading the cloud must not depend on whether Staff is typing or has a
  // patient profile open. Only rendering is deferred until the UI is safe.
  return true;
}

async function checkForCloudChanges(force = false) {
  if (!canRunQuietCloudPull()) return null;
  const now = Date.now();
  const lastCheck = Number(localStorage.getItem(SYNC_KEYS.lastCloudCheck) || 0);
  const minimumInterval = 2500;
  if (!force && now - lastCheck < minimumInterval) return null;

  CLOUD_CHECK_IN_PROGRESS = true;
  localStorage.setItem(SYNC_KEYS.lastCloudCheck, String(now));

  try {
    const result = await requestSupabaseSnapshot('ping', false);
    const cloudRevision = String(result.revision || '');
    const knownRevision = String(localStorage.getItem(SYNC_KEYS.cloudRevision) || '');

    // A revision alone cannot prove this browser has the complete patient list.
    // Reconcile periodically even when the revision is unchanged (for example,
    // after an older client uploaded records without updating the revision).
    const lastPullAt = Date.parse(localStorage.getItem(SYNC_KEYS.lastPull) || '') || 0;
    const onlinePortal = !isRunningFromLocalHub();
    // The Local Hub can return a cached revision when its cloud connection
    // recovers; always reconcile on a bounded interval as a safety net.
    const reconciliationDue = Date.now() - lastPullAt > (onlinePortal ? 30000 : 15000);
    const cloudCount = Number(result.patientCount);
    const countMismatch = onlinePortal && Number.isFinite(cloudCount) && cloudCount > getPatients().length;
    // Only the online portal uses count-based recovery. Avoid repeated full
    // downloads caused by offline-only local records or a stale revision.
    const mismatchRetryDue = onlinePortal && Date.now() - lastPullAt > 30000;
    if (!knownRevision || (cloudRevision && cloudRevision !== knownRevision) || reconciliationDue || (countMismatch && mismatchRetryDue)) {
      // Never replace staff-local records with a snapshot. Merge by stable IDs
      // so pending/offline clinical work survives, including on older devices.
      // The quiet pull does not re-render active forms or interrupt typing.
      return await downloadOnlineRecords(false, false, true, false);
    }
    return result;
  } catch (error) {
    if (error && error.status === 401) {
      // Never imply records are synchronized when the server rejected the
      // browser session. Keep the queue intact and show an actionable warning.
      const lastWarning = Number(sessionStorage.getItem('obgyne_sync_auth_warning_at') || 0);
      if (Date.now() - lastWarning > 60000) {
        sessionStorage.setItem('obgyne_sync_auth_warning_at', String(Date.now()));
        if (typeof toast === 'function') {
          toast('Supabase sync paused: this browser needs authorization. Existing records remain saved locally. Ask the clinic administrator to reconnect securely.', 'warning');
        }
      }
      console.warn('Supabase rejected this browser sync session (HTTP 401). No records were downloaded.');
      return null;
    }
    console.warn('Quiet Supabase check skipped:', error.message || error);
    return null;
  } finally {
    CLOUD_CHECK_IN_PROGRESS = false;
  }
}

function startCloudChangeWatcher() {
  if (typeof state !== 'undefined' && !state.loggedIn) return;
  if (CLOUD_WATCH_TIMER) clearInterval(CLOUD_WATCH_TIMER);

  if (isRunningFromLocalHub()) {
    startLocalHubEventStream();
    // Poll every 5s as a fallback alongside /local-hub/events SSE so other clinic devices receive updates immediately.
    CLOUD_WATCH_TIMER = setInterval(() => autoCloudSync(), 5000);
    setTimeout(() => autoCloudSync(), 600);
  } else {
    CLOUD_WATCH_TIMER = setInterval(() => autoCloudSync(), 60000);
    setTimeout(() => autoCloudSync(), 1500);
  }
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
  if (!SYNC_VISUAL_STATE.active) {
    document.querySelectorAll('[data-sync-live-status]').forEach(element => {
      if (isRunningFromLocalHub()) {
        element.textContent = navigator.onLine
          ? (count ? `Local Database: ${count} pending` : 'Local Database: Connected')
          : 'Local Database: Disconnected';
      } else {
        element.textContent = navigator.onLine
          ? (count ? `Supabase: ${count} pending` : 'Supabase: Connected')
          : 'Supabase: Offline';
      }
    });
  }
  const progressQueue = document.getElementById('syncProgressQueue');
  if (progressQueue) progressQueue.textContent = String(count);
  // Update confirmation dots without rebuilding a patient form or stealing focus.
  if (typeof getPatients === 'function') {
    const patients = new Map(getPatients().map(patient => [patient.id, patient]));
    const pendingIds = new Set(getSyncQueue().filter(item => item.payload?.type === 'patient').map(item => item.payload.data?.id));
    document.querySelectorAll('[data-sync-patient-id]').forEach(element => {
      const patient = patients.get(element.getAttribute('data-sync-patient-id'));
      if (!patient) return;
      const status = String(patient.syncStatus || '').toLowerCase();
      const pending = pendingIds.has(patient.id) || /pending|queue/.test(status);
      const failed = /error|fail/.test(status);
      element.classList.remove('sync-ok-dot', 'sync-pending-dot', 'sync-error-dot');
      element.classList.add(failed ? 'sync-error-dot' : pending ? 'sync-pending-dot' : 'sync-ok-dot');
      element.title = failed ? 'Sync Error' : pending ? 'Pending Sync' : 'Synced';
    });
  }
}

cleanupLegacySystemQueue();
updateQueueIndicators();

window.addEventListener('online', () => {
  updateQueueIndicators();
  autoCloudSync();
  checkForCloudChanges(true);
});
window.addEventListener('focus', () => {
  if (window.__obgDeferredCloudRefresh) checkForCloudChanges(true);
  else checkForCloudChanges(false);
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    if (window.__obgDeferredCloudRefresh) checkForCloudChanges(true);
    else checkForCloudChanges(false);
  }
});
// The watcher starts only after an authenticated session is established by app.js.

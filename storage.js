const DB_KEYS = {
  session: 'obgyne_session_v3',
  settings: 'obgyne_settings_v3',
  patients: 'obgyne_patients_v3',
  charts: 'obgyne_charts_v3',
  appointments: 'obgyne_appointments_v1'
};

const DEFAULT_SETTINGS = {
  doctorName: 'RUPHIL MAY A. DUEÑAS, MD, FPOGS',
  doctorTitle: 'Obstetrician-Gynecologist',
  qualification: 'Fellow, Philippine Obstetrical and Gynecological Society',
  services: 'Prenatal Check up, Gyne Check up, Vaccination, Papsmear',
  clinic1: 'MEDICUS DIAGNOSTIC CENTER, Rizal St. | Mon, Tue, Thu, Fri 9:00AM-12:00NN',
  clinic2: 'EHEADZ HEALTHLINK La Hacienda Bldg. | Wed and Sat 9:00AM-12:00NN',
  clinic3: 'ST. ANTHONY HOSPITAL OPD CLUSTER 1 | Thu by appointment',
  affiliations: 'Capiz Doctors Hospital; Capiz Emmanuel Hospital; St. Anthony Hospital',
  licenseNo: '0104969',
  ptrNo: '__________',
  s2No: '__________',

  // v27 SQL migration configuration.
  // Only a public Supabase publishable/anon key may be stored in the browser.
  cloudProvider: 'supabase',
  cloudDatabaseEnabled: false,
  supabaseUrl: '',
  supabaseAnonKey: '',
  realtimeEnabled: true,
  syncMode: 'changes-only',

  // Optional clinic-LAN edge cache. The local hub is not a second source of truth.
  localHubEnabled: false,
  localHubUrl: 'http://obgyne.local:8787',
  preferLocalHub: true
};

function readLocal(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch (error) {
    console.error('readLocal error', key, error);
    return fallback;
  }
}

function writeLocal(key, value) {
  localStorage.setItem(key, JSON.stringify(value));
}

function getSettings() {
  const merged = Object.assign({}, DEFAULT_SETTINGS, readLocal(DB_KEYS.settings, {}));
  const clean = (value) => {
    const v = String(value || '').trim();
    if (!v) return '__________';
    if (v.toLowerCase() === 'admin' || v.toLowerCase() === 'clinic2026') {
      return '__________';
    }
    return v;
  };
  merged.ptrNo = clean(merged.ptrNo);
  merged.s2No = clean(merged.s2No);

  // Do not expose or carry the retired Google Apps Script bridge forward.
  delete merged.appsScriptUrl;
  delete merged.onlineSync;

  return merged;
}

function saveSettings(settings) {
  const next = Object.assign({}, getSettings(), settings);
  delete next.appsScriptUrl;
  delete next.onlineSync;
  writeLocal(DB_KEYS.settings, next);
}

function getPatients() {
  return readLocal(DB_KEYS.patients, []);
}

function savePatients(patients) {
  writeLocal(DB_KEYS.patients, patients);
}

function getCharts() {
  return readLocal(DB_KEYS.charts, []);
}

function saveCharts(charts) {
  writeLocal(DB_KEYS.charts, charts);
}

function getAppointments() {
  return readLocal(DB_KEYS.appointments, []);
}

function saveAppointments(appointments) {
  writeLocal(DB_KEYS.appointments, appointments);
}

function createId(prefix) {
  return prefix + '-' + Date.now() + '-' + Math.random().toString(16).slice(2, 8).toUpperCase();
}

function buildBackupData(options = {}) {
  const sanitizeForCloud = options.sanitizeForCloud === true;
  const settings = Object.assign({}, getSettings());

  if (sanitizeForCloud) {
    delete settings.supabaseAnonKey;
    delete settings.appsScriptUrl;
    delete settings.onlineSync;
    delete settings.password;
  }

  return {
    app: 'OB-Gyne Patient Management Portal',
    version: 'simple-ui-v27.0.0-alpha.11',
    exportedAt: new Date().toISOString(),
    settings,
    patients: getPatients(),
    charts: getCharts(),
    appointments: getAppointments(),
    syncQueue: getSyncQueue(),
    inventory: typeof inventoryBackupData === 'function' ? inventoryBackupData() : null,
    users: typeof getUsers === 'function' ? getUsers() : [],
    currentUser: typeof getCurrentUser === 'function' ? getCurrentUser() : null
  };
}

function exportBackup() {
  const backup = buildBackupData();

  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'obgyne-backup-' + new Date().toISOString().slice(0, 10) + '.json';
  a.click();
  URL.revokeObjectURL(url);
}

function importBackupFile(file, callback) {
  const reader = new FileReader();
  reader.onload = function () {
    try {
      const data = JSON.parse(reader.result);
      if (data.settings) saveSettings(data.settings);
      if (Array.isArray(data.patients)) savePatients(data.patients);
      if (Array.isArray(data.charts)) saveCharts(data.charts);
      if (Array.isArray(data.appointments)) saveAppointments(data.appointments);
      if (Array.isArray(data.syncQueue)) saveSyncQueue(data.syncQueue);
      if (data.inventory && typeof importInventoryBackup === 'function') importInventoryBackup(data.inventory);
      if (Array.isArray(data.users) && typeof saveUsers === 'function') saveUsers(data.users);
      if (data.currentUser && typeof setCurrentUser === 'function') setCurrentUser(data.currentUser);
      callback(true, 'Backup imported successfully.');
    } catch (error) {
      callback(false, error.message);
    }
  };
  reader.readAsText(file);
}

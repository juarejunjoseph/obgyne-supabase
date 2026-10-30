const USER_KEYS = {
  users: 'obgyne_users_v1',
  currentUser: 'obgyne_current_user_v1'
};

const DEFAULT_PERMISSIONS = {
  administrator: ['*'],
  staff: [
    'view_patients','add_patients','edit_patients','generate_forms','delete_chart_records',
    'use_rx','view_inventory','record_deliveries','dispense_medicine','perform_physical_count',
    'view_reports'
  ]
};

async function sha256Text(value) {
  const text = String(value || '');
  if (window.crypto && window.crypto.subtle) {
    const bytes = new TextEncoder().encode(text);
    const digest = await window.crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('');
  }
  // Offline fallback for older browsers. It is only a compatibility fallback, not cryptographic security.
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return 'fallback-' + (hash >>> 0).toString(16);
}

function getUsers() {
  const users = readLocal(USER_KEYS.users, []);
  return Array.isArray(users) ? users : [];
}

function saveUsers(users) {
  writeLocal(USER_KEYS.users, Array.isArray(users) ? users : []);
}

function getCurrentUser() {
  return readLocal(USER_KEYS.currentUser, null);
}

function setCurrentUser(user) {
  if (!user) {
    localStorage.removeItem(USER_KEYS.currentUser);
    return;
  }
  const safe = Object.assign({}, user);
  delete safe.passwordHash;
  delete safe.initialPassword;
  writeLocal(USER_KEYS.currentUser, safe);
}

async function verifyCurrentUserPassword(password) {
  const current = getCurrentUser();
  if (!current || normalizeRole(current.role) !== 'administrator') return false;
  const stored = getUsers().find(user => user.id === current.id || String(user.username || '').toLowerCase() === String(current.username || '').toLowerCase());
  if (!stored || stored.status !== 'Active') return false;
  return stored.passwordHash === await sha256Text(password);
}

function normalizeRole(role) {
  return String(role || 'staff').toLowerCase() === 'administrator' ? 'administrator' : 'staff';
}

function hasPermission(permission) {
  const user = getCurrentUser();
  if (!user || user.status !== 'Active') return false;
  if (normalizeRole(user.role) === 'administrator') return true;
  const permissions = Array.isArray(user.permissions) ? user.permissions : [];
  return permissions.includes('*') || permissions.includes(permission);
}

function isAdministrator() {
  const user = getCurrentUser();
  return !!user && normalizeRole(user.role) === 'administrator';
}

async function initializeUserAccounts() {
  let users = getUsers();
  if (!users.length) {
    const now = new Date().toISOString();
    users = [
      {
        id: 'USR-0001', fullName: 'System Administrator', username: 'admin',
        passwordHash: await sha256Text('clinic2026'), role: 'administrator', status: 'Active',
        permissions: DEFAULT_PERMISSIONS.administrator.slice(), createdAt: now, createdBy: 'SYSTEM',
        updatedAt: now, updatedBy: 'SYSTEM', lastLogin: ''
      },
      {
        id: 'USR-0002', fullName: 'Clinic Staff', username: 'staff',
        passwordHash: await sha256Text('1111'), role: 'staff', status: 'Active',
        permissions: DEFAULT_PERMISSIONS.staff.slice(), createdAt: now, createdBy: 'SYSTEM',
        updatedAt: now, updatedBy: 'SYSTEM', lastLogin: ''
      }
    ];
    saveUsers(users);
  }
  return users;
}

async function authenticateUser(username, password) {
  const normalizedUsername = String(username || '').trim().toLowerCase();
  const passwordHash = await sha256Text(password);
  const users = getUsers();
  const user = users.find(item => String(item.username || '').trim().toLowerCase() === normalizedUsername);
  if (!user || user.status !== 'Active' || user.passwordHash !== passwordHash) return null;
  user.lastLogin = new Date().toISOString();
  user.updatedAt = user.updatedAt || user.lastLogin;
  saveUsers(users);
  setCurrentUser(user);
  // Login timestamps are local session metadata only. Do not send them through
  // the operational Supabase sync queue.
  return user;
}

function nextUserId() {
  const max = getUsers().reduce((value, user) => {
    const match = String(user.id || '').match(/USR-(\d+)/);
    return Math.max(value, match ? Number(match[1]) : 0);
  }, 0);
  return 'USR-' + String(max + 1).padStart(4, '0');
}

function addUserToSyncQueue(user, action = 'save') {
  if (typeof addToSyncQueue !== 'function' || !user) return;
  addToSyncQueue({ type: 'user', action, data: user });
}

async function saveUserAccount(input) {
  if (!isAdministrator()) throw new Error('Administrator access is required.');
  const users = getUsers();
  const current = getCurrentUser();
  const id = input.id || nextUserId();
  const duplicate = users.find(user => user.id !== id && String(user.username).toLowerCase() === String(input.username).toLowerCase());
  if (duplicate) throw new Error('That username is already in use.');
  let user = users.find(item => item.id === id);
  const now = new Date().toISOString();
  if (!user) {
    user = { id, createdAt: now, createdBy: current ? current.username : 'admin', lastLogin: '' };
    users.push(user);
  }
  user.fullName = String(input.fullName || '').trim();
  user.username = String(input.username || '').trim();
  user.role = normalizeRole(input.role);
  user.status = input.status === 'Inactive' ? 'Inactive' : 'Active';
  user.permissions = user.role === 'administrator' ? ['*'] : Array.from(new Set(input.permissions || DEFAULT_PERMISSIONS.staff));
  user.updatedAt = now;
  user.updatedBy = current ? current.username : 'admin';
  if (input.password) user.passwordHash = await sha256Text(input.password);
  if (!user.passwordHash) throw new Error('A password is required for a new account.');
  saveUsers(users);
  addUserToSyncQueue(user, 'save');
  return user;
}

function deactivateUserAccount(id) {
  if (!isAdministrator()) throw new Error('Administrator access is required.');
  const users = getUsers();
  const user = users.find(item => item.id === id);
  if (!user) throw new Error('User account not found.');
  if (user.id === 'USR-0001') throw new Error('The primary Administrator account cannot be deactivated.');
  user.status = user.status === 'Active' ? 'Inactive' : 'Active';
  user.updatedAt = new Date().toISOString();
  user.updatedBy = (getCurrentUser() || {}).username || 'admin';
  saveUsers(users);
  addUserToSyncQueue(user, 'status_change');
  return user;
}

function mergeCloudUsers(cloudUsers) {
  if (!Array.isArray(cloudUsers) || !cloudUsers.length) return;
  const local = getUsers();
  const map = new Map(local.map(user => [user.id, user]));
  cloudUsers.forEach(user => {
    if (!user || !user.id) return;
    const existing = map.get(user.id);
    const localTime = new Date((existing && existing.updatedAt) || 0).getTime();
    const cloudTime = new Date(user.updatedAt || user.syncedAt || 0).getTime();
    if (!existing || cloudTime >= localTime) map.set(user.id, user);
  });
  saveUsers(Array.from(map.values()));
}

function syncAllUserAccounts() {
  if (!isAdministrator()) return;
  getUsers().forEach(function(user) { addUserToSyncQueue(user, 'save'); });
}

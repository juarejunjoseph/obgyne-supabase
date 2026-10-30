import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import pg from 'pg';

const { Client } = pg;

const args = process.argv.slice(2);
const apply = args.includes('--apply');
const backupArg = args.find(arg => !arg.startsWith('--'));

if (!backupArg) {
  console.error('Usage: npm run seed:backup -- ./obgyne-backup-YYYY-MM-DD.json [--apply]');
  process.exit(1);
}

const backupPath = path.resolve(backupArg);
if (!fs.existsSync(backupPath)) {
  console.error('Backup file not found:', backupPath);
  process.exit(1);
}

const backup = JSON.parse(fs.readFileSync(backupPath, 'utf8'));
if (backup.app !== 'OB-Gyne Patient Management Portal') {
  console.error('This file does not look like an OB-Gyne Patient Management Portal backup.');
  process.exit(1);
}

const cleanText = value => value == null ? '' : String(value);
const nullText = value => {
  const text = cleanText(value).trim();
  return text ? text : null;
};
const numeric = value => {
  if (value === '' || value == null) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};
const integer = value => {
  const n = numeric(value);
  return n == null ? null : Math.trunc(n);
};
const dateOnly = value => {
  const text = cleanText(value).trim();
  if (!text) return null;
  const match = text.match(/^\d{4}-\d{2}-\d{2}/);
  return match ? match[0] : null;
};
const timestamp = value => {
  const text = cleanText(value).trim();
  if (!text) return null;
  const d = new Date(text);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};
const jsonValue = value => value == null ? {} : value;
const jsonList = value => Array.isArray(value) ? value : (nullText(value) ? [String(value)] : []);
const parseJsonMaybe = value => {
  if (value == null || value === '') return {};
  if (typeof value === 'object') return value;
  try { return JSON.parse(String(value)); } catch { return { legacyValue: String(value) }; }
};
const latestBySync = rows => rows.slice().sort((a, b) => {
  const ta = Date.parse(a.syncedAt || a.updatedAt || a.createdAt || '') || 0;
  const tb = Date.parse(b.syncedAt || b.updatedAt || b.createdAt || '') || 0;
  if (ta !== tb) return tb - ta;
  return String(b.countItemId || b.id || '').localeCompare(String(a.countItemId || a.id || ''));
})[0];

const patients = (backup.patients || []).map(p => ({
  id: p.id,
  record_date: dateOnly(p.recordDate) || dateOnly(p.createdAt),
  name: p.name || 'Unnamed Patient',
  age: integer(p.age),
  sex: nullText(p.sex),
  civil_status: nullText(p.civilStatus),
  contact: p.contact == null ? null : String(p.contact),
  patient_status: nullText(p.patientStatus),
  referred_by: nullText(p.referredBy),
  address: nullText(p.address),
  weight: numeric(p.weight),
  bp: nullText(p.bp),
  bmi: nullText(p.bmi),
  occupation: nullText(p.occupation),
  chief_complaint: nullText(p.chiefComplaint),
  hpi: nullText(p.hpi),
  pmh: jsonValue(p.pmh || []),
  obgyn: jsonValue(p.obgyn || {}),
  ob_score: jsonValue(p.obScore || {}),
  family_history: jsonValue(p.familyHistory || {}),
  personal_social: jsonValue(p.personalSocial || {}),
  obgyn_history: nullText(p.obgynHistory),
  family_social: nullText(p.familySocial),
  physical_exam: nullText(p.physicalExam),
  diagnosis: nullText(p.diagnosis),
  plan: nullText(p.plan),
  created_at: timestamp(p.createdAt) || timestamp(backup.exportedAt),
  updated_at: timestamp(p.updatedAt) || timestamp(p.createdAt) || timestamp(backup.exportedAt)
}));

const charts = backup.charts || [];
const visitMap = new Map();

for (const chart of charts) {
  const type = chart.type || chart.documentType || '';
  if (!['initialVisit', 'followup'].includes(type)) continue;
  const data = chart.data || {};
  const visitId = chart.visitId || data.visitId || chart.id;
  if (!visitId) continue;
  const visitType = type === 'initialVisit' ? 'initial' : 'followup';
  visitMap.set(visitId, {
    id: visitId,
    patient_id: chart.patientId,
    visit_type: visitType,
    visit_date: dateOnly(chart.visitDate) || dateOnly(data.visitDate) || dateOnly(data.checkupDate) || dateOnly(chart.createdAt),
    patient_snapshot: type === 'initialVisit' ? jsonValue(data.patientSnapshot || {}) : jsonValue(data),
    follow_up_id: nullText(chart.followUpId || data.followUpId),
    status: 'Active',
    created_by: null,
    created_at: timestamp(chart.createdAt) || timestamp(backup.exportedAt),
    updated_at: timestamp(chart.updatedAt) || timestamp(chart.createdAt) || timestamp(backup.exportedAt)
  });
}

for (const chart of charts) {
  const data = chart.data || {};
  const visitId = chart.visitId || data.visitId;
  if (!visitId || visitMap.has(visitId)) continue;
  visitMap.set(visitId, {
    id: visitId,
    patient_id: chart.patientId,
    visit_type: nullText(chart.visitType || data.visitType) || 'visit',
    visit_date: dateOnly(chart.visitDate) || dateOnly(data.visitDate) || dateOnly(chart.createdAt),
    patient_snapshot: {},
    follow_up_id: nullText(chart.followUpId || data.followUpId),
    status: 'Active',
    created_by: null,
    created_at: timestamp(chart.createdAt) || timestamp(backup.exportedAt),
    updated_at: timestamp(chart.updatedAt) || timestamp(chart.createdAt) || timestamp(backup.exportedAt)
  });
}

const visits = Array.from(visitMap.values());

const documentDate = chart => {
  const data = chart.data || {};
  return dateOnly(data.admittingDate) ||
    dateOnly(data.requestDate) ||
    dateOnly(data.checkupDate) ||
    dateOnly(chart.visitDate) ||
    dateOnly(data.visitDate) ||
    dateOnly(chart.createdAt);
};

const clinicalDocuments = charts
  .filter(chart => !['initialVisit', 'followup'].includes(chart.type || chart.documentType || ''))
  .map(chart => {
    const data = chart.data || {};
    return {
      id: chart.id,
      patient_id: chart.patientId,
      visit_id: nullText(chart.visitId || data.visitId),
      follow_up_id: nullText(chart.followUpId || data.followUpId),
      document_type: chart.documentType || chart.type || 'document',
      title: chart.title || '',
      document_date: documentDate(chart),
      data: jsonValue(data),
      reviewed_by: nullText(chart.reviewedBy || data.reviewedBy),
      reviewed_at: timestamp(chart.reviewedAt || data.reviewedAt),
      created_by: null,
      created_at: timestamp(chart.createdAt) || timestamp(backup.exportedAt),
      updated_at: timestamp(chart.updatedAt) || timestamp(chart.createdAt) || timestamp(backup.exportedAt)
    };
  });

const inventory = backup.inventory || {};

const medications = (inventory.MedicationLibrary || []).map(m => ({
  id: m.medicineId,
  source_rx_catalog_id: nullText(m.sourceRxCatalogId),
  generic_name: m.genericName || 'Unknown Medicine',
  brand_name: nullText(m.brandName),
  strength: nullText(m.strength),
  dosage_form: nullText(m.dosageForm),
  route: nullText(m.route),
  category: nullText(m.category),
  packaging_type: nullText(m.packagingType),
  unit: nullText(m.unit),
  units_per_package: Math.max(1, integer(m.unitsPerPackage) || 1),
  manufacturer: nullText(m.manufacturer),
  default_supplier: nullText(m.defaultSupplier),
  barcode: nullText(m.barcode),
  description: nullText(m.description),
  default_sig: jsonList(m.defaultSig),
  default_times: Array.isArray(m.defaultTimes) ? m.defaultTimes : [],
  default_frequency: nullText(m.defaultFrequency),
  default_duration: nullText(m.defaultDuration),
  storage_instructions: nullText(m.storageInstructions),
  inventory_tracking_enabled: !!m.inventoryTrackingEnabled,
  low_stock_threshold: numeric(m.lowStockThreshold) || 0,
  reorder_quantity: numeric(m.reorderQuantity) || 0,
  maximum_stock: numeric(m.maximumStock) || 0,
  expiry_warning_days: integer(m.expiryWarningDays) || 90,
  status: m.status || 'Active',
  created_by: nullText(m.createdBy),
  updated_by: nullText(m.updatedBy),
  created_at: timestamp(m.createdAt) || timestamp(backup.exportedAt),
  updated_at: timestamp(m.updatedAt) || timestamp(m.createdAt) || timestamp(backup.exportedAt)
}));

const medicineBatches = (inventory.MedicineBatches || []).map(b => ({
  id: b.batchId,
  medicine_id: b.medicineId,
  batch_number: nullText(b.batchNumber),
  supplier: nullText(b.supplier),
  invoice_number: nullText(b.invoiceNumber),
  purchase_order_number: nullText(b.purchaseOrderNumber),
  delivery_date: dateOnly(b.deliveryDate),
  manufacturing_date: dateOnly(b.manufacturingDate),
  expiration_date: dateOnly(b.expirationDate),
  package_quantity: numeric(b.packageQuantity) || 0,
  units_per_package: Math.max(1, integer(b.unitsPerPackage) || 1),
  quantity_received: numeric(b.quantityReceived) || 0,
  physical_quantity: numeric(b.physicalQuantity) || 0,
  usable_quantity: numeric(b.usableQuantity) || 0,
  quarantined_quantity: numeric(b.quarantinedQuantity) || 0,
  pending_disposal_quantity: numeric(b.pendingDisposalQuantity) || 0,
  written_off_quantity: numeric(b.writtenOffQuantity) || 0,
  unit_cost: numeric(b.unitCost) || 0,
  total_cost: numeric(b.totalCost) || 0,
  storage_location: nullText(b.storageLocation),
  status: b.status || 'Active',
  created_by: nullText(b.createdBy),
  created_at: timestamp(b.createdAt) || timestamp(backup.exportedAt),
  updated_at: timestamp(b.updatedAt) || timestamp(b.createdAt) || timestamp(backup.exportedAt)
}));

const countSessions = (inventory.PhysicalCountSessions || []).map(s => ({
  id: s.countSessionId,
  count_title: nullText(s.countTitle),
  count_type: nullText(s.countType),
  scope: nullText(s.scope),
  count_date: dateOnly(s.countDate),
  start_time: timestamp(s.startTime),
  end_time: timestamp(s.endTime),
  storage_location: nullText(s.storageLocation),
  lead_auditor: nullText(s.leadAuditor),
  counted_by: nullText(s.countedBy),
  verified_by: nullText(s.verifiedBy),
  approved_by: nullText(s.approvedBy),
  reference_code: nullText(s.referenceCode),
  blind_count_enabled: !!s.blindCountEnabled,
  status: s.status || 'Recorded',
  notes: nullText(s.notes),
  reconciled_at: timestamp(s.reconciledAt),
  reconciled_by: nullText(s.reconciledBy),
  doctor_remarks: nullText(s.doctorRemarks),
  correction_status: nullText(s.correctionStatus),
  correction_date: timestamp(s.correctionDate),
  correction_notes: nullText(s.correctionNotes),
  created_by: nullText(s.createdBy),
  created_at: timestamp(s.createdAt) || timestamp(backup.exportedAt),
  updated_at: timestamp(s.reconciledAt) || timestamp(s.createdAt) || timestamp(backup.exportedAt)
}));

const groupedCountItems = new Map();
for (const item of inventory.PhysicalCountItems || []) {
  const key = String(item.countSessionId || '') + '|' + String(item.medicineId || '');
  if (!groupedCountItems.has(key)) groupedCountItems.set(key, []);
  groupedCountItems.get(key).push(item);
}

const canonicalCountItems = [];
let duplicateCountItemsSkipped = 0;
for (const rows of groupedCountItems.values()) {
  const explicitCanonical = rows.filter(row => row.isDuplicate === false);
  let selected;
  if (explicitCanonical.length) {
    selected = latestBySync(explicitCanonical);
  } else {
    const nonDuplicates = rows.filter(row =>
      row.isDuplicate !== true &&
      String(row.status || '').toLowerCase() !== 'superseded duplicate'
    );
    selected = latestBySync(nonDuplicates.length ? nonDuplicates : rows);
  }
  duplicateCountItemsSkipped += Math.max(0, rows.length - 1);
  canonicalCountItems.push({
    id: selected.countItemId,
    count_session_id: selected.countSessionId,
    medicine_id: selected.medicineId,
    batch_id: nullText(selected.batchId),
    system_quantity: numeric(selected.systemQuantity) || 0,
    first_physical_count: numeric(selected.firstPhysicalCount) || 0,
    recount_quantity: numeric(selected.recountQuantity),
    final_accepted_count: numeric(selected.finalAcceptedCount) || 0,
    difference: numeric(selected.difference) || 0,
    classification: nullText(selected.classification),
    recount_required: !!selected.recountRequired,
    verification_status: nullText(selected.verificationStatus),
    boxes_counted: numeric(selected.boxesCounted) || 0,
    loose_pieces_counted: numeric(selected.loosePiecesCounted) || 0,
    units_per_package: Math.max(1, integer(selected.unitsPerPackage) || 1),
    notes: nullText(selected.notes),
    record_json: parseJsonMaybe(selected.recordJSON),
    status: selected.status || 'Active',
    reconciled_at: timestamp(selected.reconciledAt),
    reconciled_by: nullText(selected.reconciledBy),
    reconciliation_remarks: nullText(selected.reconciliationRemarks),
    is_duplicate: false,
    created_at: timestamp(selected.syncedAt) || timestamp(backup.exportedAt),
    updated_at: timestamp(selected.syncedAt) || timestamp(backup.exportedAt)
  });
}

const adjustments = (inventory.MedicineAdjustments || []).map(a => ({
  id: a.adjustmentId,
  count_session_id: nullText(a.countSessionId),
  medicine_id: a.medicineId,
  batch_id: nullText(a.batchId),
  batch_number: nullText(a.batchNumber),
  system_quantity: numeric(a.systemQuantity) || 0,
  physical_count: numeric(a.physicalCount) || 0,
  difference: numeric(a.difference) || 0,
  adjustment_direction: nullText(a.adjustmentDirection),
  adjustment_quantity: numeric(a.adjustmentQuantity) || 0,
  adjustment_classification: nullText(a.adjustmentClassification),
  auditor_name: nullText(a.auditorName),
  verified_by: nullText(a.verifiedBy),
  approved_by: nullText(a.approvedBy),
  audit_reference_code: nullText(a.auditReferenceCode),
  justification: nullText(a.justification),
  correction_of_adjustment_id: nullText(a.correctionOfAdjustmentId),
  adjustment_date: timestamp(a.adjustmentDate),
  status: a.status || 'Active',
  created_by: nullText(a.createdBy),
  created_at: timestamp(a.createdAt) || timestamp(a.adjustmentDate) || timestamp(backup.exportedAt)
}));

const ledgerTransactions = (inventory.MedicineLedger || []).map(l => ({
  id: l.ledgerId,
  transaction_type: l.transactionType || 'Migrated Ledger Entry',
  transaction_date: timestamp(l.syncedAt) || timestamp(backup.exportedAt),
  medicine_id: l.medicineId,
  batch_id: nullText(l.batchId),
  patient_id: nullText(l.patientId),
  reference_number: nullText(l.referenceNumber),
  source_session_id: null,
  quantity_in: numeric(l.quantityIn) || 0,
  quantity_out: numeric(l.quantityOut) || 0,
  physical_stock_effect: numeric(l.physicalStockEffect) || 0,
  usable_stock_effect: numeric(l.usableStockEffect) || 0,
  running_physical_balance: numeric(l.runningPhysicalBalance),
  running_usable_balance: numeric(l.runningUsableBalance),
  responsible_user: nullText(l.responsibleUser),
  approved_by: nullText(l.auditor),
  reason: nullText(l.reason),
  status: l.status || 'Posted',
  metadata: {
    migratedFrom: 'MedicineLedger',
    legacyTransactionId: l.transactionId || null,
    originalTransactionId: l.originalTransactionId || null,
    medicineLabel: l.medicine || null
  }
}));

const auditEvents = (inventory.InventoryAuditLog || []).map(a => ({
  id: a.auditLogId,
  event_time: timestamp(a.dateTime) || timestamp(a.syncedAt) || timestamp(backup.exportedAt),
  user_id: null,
  user_name: nullText(a.user),
  action: a.action || 'Migrated Audit Event',
  record_type: nullText(a.recordType),
  record_id: nullText(a.recordId),
  previous_value: a.previousValue == null ? null : a.previousValue,
  new_value: a.newValue == null ? null : a.newValue,
  reason: nullText(a.reason),
  device_information: nullText(a.sessionInformation),
  status: a.status || 'Active'
}));

const clinicUsers = (backup.users || []).map(u => ({
  id: u.id,
  auth_user_id: null,
  username: u.username,
  full_name: u.fullName || '',
  role: u.role || 'staff',
  status: u.status || 'Active',
  permissions: Array.isArray(u.permissions) ? u.permissions : [],
  legacy_password_hash: null,
  last_login: timestamp(u.lastLogin),
  created_at: timestamp(u.createdAt) || timestamp(backup.exportedAt),
  updated_at: timestamp(u.updatedAt) || timestamp(u.createdAt) || timestamp(backup.exportedAt)
}));

const safeSettings = { ...(backup.settings || {}) };
for (const key of ['username', 'password', 'appsScriptUrl', 'onlineSync']) delete safeSettings[key];

const clinicSettings = [
  { key: 'doctor_profile', value: safeSettings },
  { key: 'inventory_settings', value: inventory.settings || {} },
  {
    key: 'migration_source',
    value: {
      source: path.basename(backupPath),
      app: backup.app,
      version: backup.version,
      exportedAt: backup.exportedAt,
      duplicatePhysicalCountRowsSkipped: duplicateCountItemsSkipped
    }
  }
];

const plan = {
  patients: patients.length,
  visits: visits.length,
  clinical_documents: clinicalDocuments.length,
  appointments: 0,
  medications: medications.length,
  medicine_batches: medicineBatches.length,
  physical_count_sessions: countSessions.length,
  physical_count_items_raw: (inventory.PhysicalCountItems || []).length,
  physical_count_items_canonical: canonicalCountItems.length,
  physical_count_duplicates_skipped: duplicateCountItemsSkipped,
  inventory_adjustments: adjustments.length,
  inventory_transactions: ledgerTransactions.length,
  audit_events: auditEvents.length,
  clinic_users: clinicUsers.length,
  sync_queue_items: Array.isArray(backup.syncQueue) ? backup.syncQueue.length : 0
};

console.log('\nOB-Gyne Supabase backup seed');
console.log('Source:', path.basename(backupPath));
console.log('Backup version:', backup.version);
console.log('Exported at:', backup.exportedAt);
console.table(plan);

if (!apply) {
  console.log('\nDRY RUN ONLY. No database changes were made.');
  console.log('Run again with --apply after reviewing these counts.');
  process.exit(0);
}

const connectionString = process.env.DATABASE_URL || process.env.SUPABASE_DB_URL;
if (!connectionString) {
  console.error('DATABASE_URL (or SUPABASE_DB_URL) is required for --apply.');
  console.error('Use a Codespaces secret or a local .env file. Never commit the database URL/password.');
  process.exit(1);
}

const safeIdentifier = value => {
  if (!/^[a-z_][a-z0-9_]*$/i.test(value)) throw new Error('Unsafe SQL identifier: ' + value);
  return '"' + value + '"';
};

async function upsertRows(client, table, columns, rows, conflictColumns = ['id'], chunkSize = 100) {
  if (!rows.length) return;
  for (let offset = 0; offset < rows.length; offset += chunkSize) {
    const chunk = rows.slice(offset, offset + chunkSize);
    const params = [];
    const groups = chunk.map((row, rowIndex) => {
      const placeholders = columns.map((column, colIndex) => {
        params.push(row[column] === undefined ? null : row[column]);
        return '$' + (rowIndex * columns.length + colIndex + 1);
      });
      return '(' + placeholders.join(',') + ')';
    });

    const conflict = conflictColumns.map(safeIdentifier).join(',');
    const updateColumns = columns.filter(column => !conflictColumns.includes(column));
    const updateClause = updateColumns.length
      ? ' DO UPDATE SET ' + updateColumns.map(column =>
          safeIdentifier(column) + '=EXCLUDED.' + safeIdentifier(column)
        ).join(',')
      : ' DO NOTHING';

    const sql =
      'INSERT INTO public.' + safeIdentifier(table) +
      ' (' + columns.map(safeIdentifier).join(',') + ') VALUES ' +
      groups.join(',') +
      ' ON CONFLICT (' + conflict + ')' + updateClause;

    await client.query(sql, params);
  }
}

const client = new Client({ connectionString });

try {
  await client.connect();
  console.log('\nConnected to PostgreSQL.');

  await client.query('BEGIN');
  await client.query("SET LOCAL statement_timeout = '0'");

  const supportMigrationPath = path.resolve('database/migrations/002_backup_seed_support.sql');
  if (fs.existsSync(supportMigrationPath)) {
    await client.query(fs.readFileSync(supportMigrationPath, 'utf8'));
  }

  const required = [
    'patients','visits','clinical_documents','medications','medicine_batches',
    'physical_count_sessions','physical_count_items','inventory_transactions',
    'inventory_adjustments','audit_events','clinic_users','clinic_settings','migration_imports'
  ];
  for (const table of required) {
    const check = await client.query('select to_regclass($1) as table_name', ['public.' + table]);
    if (!check.rows[0].table_name) throw new Error('Required table is missing: ' + table);
  }

  await upsertRows(client, 'patients', [
    'id','record_date','name','age','sex','civil_status','contact','patient_status',
    'referred_by','address','weight','bp','bmi','occupation','chief_complaint','hpi',
    'pmh','obgyn','ob_score','family_history','personal_social','obgyn_history',
    'family_social','physical_exam','diagnosis','plan','created_at','updated_at'
  ], patients);

  await upsertRows(client, 'visits', [
    'id','patient_id','visit_type','visit_date','patient_snapshot','follow_up_id',
    'status','created_by','created_at','updated_at'
  ], visits);

  await upsertRows(client, 'clinical_documents', [
    'id','patient_id','visit_id','follow_up_id','document_type','title','document_date',
    'data','reviewed_by','reviewed_at','created_by','created_at','updated_at'
  ], clinicalDocuments);

  await upsertRows(client, 'medications', [
    'id','source_rx_catalog_id','generic_name','brand_name','strength','dosage_form',
    'route','category','packaging_type','unit','units_per_package','manufacturer',
    'default_supplier','barcode','description','default_sig','default_times',
    'default_frequency','default_duration','storage_instructions',
    'inventory_tracking_enabled','low_stock_threshold','reorder_quantity',
    'maximum_stock','expiry_warning_days','status','created_by','updated_by',
    'created_at','updated_at'
  ], medications);

  await upsertRows(client, 'medicine_batches', [
    'id','medicine_id','batch_number','supplier','invoice_number','purchase_order_number',
    'delivery_date','manufacturing_date','expiration_date','package_quantity',
    'units_per_package','quantity_received','physical_quantity','usable_quantity',
    'quarantined_quantity','pending_disposal_quantity','written_off_quantity',
    'unit_cost','total_cost','storage_location','status','created_by','created_at','updated_at'
  ], medicineBatches);

  await upsertRows(client, 'physical_count_sessions', [
    'id','count_title','count_type','scope','count_date','start_time','end_time',
    'storage_location','lead_auditor','counted_by','verified_by','approved_by',
    'reference_code','blind_count_enabled','status','notes','reconciled_at',
    'reconciled_by','doctor_remarks','correction_status','correction_date',
    'correction_notes','created_by','created_at','updated_at'
  ], countSessions);

  await upsertRows(client, 'physical_count_items', [
    'id','count_session_id','medicine_id','batch_id','system_quantity',
    'first_physical_count','recount_quantity','final_accepted_count','difference',
    'classification','recount_required','verification_status','boxes_counted',
    'loose_pieces_counted','units_per_package','notes','record_json','status',
    'reconciled_at','reconciled_by','reconciliation_remarks','is_duplicate',
    'created_at','updated_at'
  ], canonicalCountItems, ['count_session_id','medicine_id']);

  await upsertRows(client, 'inventory_adjustments', [
    'id','count_session_id','medicine_id','batch_id','batch_number','system_quantity',
    'physical_count','difference','adjustment_direction','adjustment_quantity',
    'adjustment_classification','auditor_name','verified_by','approved_by',
    'audit_reference_code','justification','correction_of_adjustment_id',
    'adjustment_date','status','created_by','created_at'
  ], adjustments);

  await upsertRows(client, 'inventory_transactions', [
    'id','transaction_type','transaction_date','medicine_id','batch_id','patient_id',
    'reference_number','source_session_id','quantity_in','quantity_out',
    'physical_stock_effect','usable_stock_effect','running_physical_balance',
    'running_usable_balance','responsible_user','approved_by','reason','status','metadata'
  ], ledgerTransactions);

  await upsertRows(client, 'audit_events', [
    'id','event_time','user_id','user_name','action','record_type','record_id',
    'previous_value','new_value','reason','device_information','status'
  ], auditEvents);

  await upsertRows(client, 'clinic_users', [
    'id','auth_user_id','username','full_name','role','status','permissions',
    'legacy_password_hash','last_login','created_at','updated_at'
  ], clinicUsers);

  await upsertRows(client, 'clinic_settings', ['key','value'], clinicSettings, ['key']);

  await client.query(
    'insert into public.migration_imports (source_name, source_version, exported_at, counts, notes) values ($1,$2,$3,$4,$5)',
    [
      path.basename(backupPath),
      backup.version || null,
      timestamp(backup.exportedAt),
      plan,
      'Imported from portal backup. Legacy plaintext settings credentials, Apps Script URL, sync status fields, and duplicate Physical Count item rows were intentionally not migrated.'
    ]
  );

  await client.query('COMMIT');

  console.log('\nSeed completed successfully.');

  const verifyTables = [
    'patients','visits','clinical_documents','medications','medicine_batches',
    'physical_count_sessions','physical_count_items','inventory_adjustments',
    'inventory_transactions','audit_events','clinic_users'
  ];
  const verification = {};
  for (const table of verifyTables) {
    const result = await client.query('select count(*)::int as count from public.' + safeIdentifier(table));
    verification[table] = result.rows[0].count;
  }
  console.table(verification);

  console.log('\nImportant: appointments were not fabricated because this backup has no top-level appointment collection.');
  console.log('If the old Google Sheet contains appointment records not present in the backup, reconcile those separately after this seed.');
} catch (error) {
  try { await client.query('ROLLBACK'); } catch {}
  console.error('\nSeed failed. Transaction was rolled back.');
  console.error(error && error.message ? error.message : error);
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}

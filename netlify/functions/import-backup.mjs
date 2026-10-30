import { createClient } from '@supabase/supabase-js';

const json = (statusCode, body) => ({
  statusCode,
  headers: { 'content-type': 'application/json; charset=utf-8' },
  body: JSON.stringify(body)
});

const text = value => value == null ? '' : String(value);
const nullable = value => {
  const v = text(value).trim();
  return v ? v : null;
};
const numberOrNull = value => {
  if (value === '' || value == null) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};
const intOrNull = value => {
  const n = numberOrNull(value);
  return n == null ? null : Math.trunc(n);
};
const dateOnly = value => {
  const v = text(value).trim();
  const m = v.match(/^\d{4}-\d{2}-\d{2}/);
  return m ? m[0] : null;
};
const timestamp = value => {
  const v = text(value).trim();
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};
const parseJsonMaybe = value => {
  if (value == null || value === '') return {};
  if (typeof value === 'object') return value;
  try { return JSON.parse(String(value)); } catch { return { legacyValue: String(value) }; }
};
const latestByTime = rows => rows.slice().sort((a,b) => {
  const ta = Date.parse(a.syncedAt || a.updatedAt || a.createdAt || '') || 0;
  const tb = Date.parse(b.syncedAt || b.updatedAt || b.createdAt || '') || 0;
  return tb - ta;
})[0];

function mapBackup(backup) {
  const patients = (backup.patients || []).map(p => ({
    id: p.id,
    record_date: dateOnly(p.recordDate) || dateOnly(p.createdAt),
    name: p.name || 'Unnamed Patient',
    age: intOrNull(p.age),
    sex: nullable(p.sex),
    civil_status: nullable(p.civilStatus),
    contact: p.contact == null ? null : String(p.contact),
    patient_status: nullable(p.patientStatus),
    referred_by: nullable(p.referredBy),
    address: nullable(p.address),
    weight: numberOrNull(p.weight),
    bp: nullable(p.bp),
    bmi: nullable(p.bmi),
    occupation: nullable(p.occupation),
    chief_complaint: nullable(p.chiefComplaint),
    hpi: nullable(p.hpi),
    pmh: Array.isArray(p.pmh) ? p.pmh : [],
    obgyn: p.obgyn || {},
    ob_score: p.obScore || {},
    family_history: p.familyHistory || {},
    personal_social: p.personalSocial || {},
    obgyn_history: nullable(p.obgynHistory),
    family_social: nullable(p.familySocial),
    physical_exam: nullable(p.physicalExam),
    diagnosis: nullable(p.diagnosis),
    plan: nullable(p.plan),
    created_at: timestamp(p.createdAt) || timestamp(backup.exportedAt),
    updated_at: timestamp(p.updatedAt) || timestamp(p.createdAt) || timestamp(backup.exportedAt)
  }));

  const patientIds = new Set(patients.map(p => p.id).filter(Boolean));

  const charts = backup.charts || [];
  const visitMap = new Map();
  let orphanVisitsSkipped = 0;
  let orphanDocumentsSkipped = 0;
  let orphanAppointmentsSkipped = 0;

  for (const chart of charts) {
    const type = chart.type || chart.documentType || '';
    if (!['initialVisit','followup'].includes(type)) continue;
    const data = chart.data || {};
    const visitId = chart.visitId || data.visitId || chart.id;
    if (!visitId || !chart.patientId) continue;
    if (!patientIds.has(chart.patientId)) {
      orphanVisitsSkipped += 1;
      continue;
    }
    visitMap.set(visitId, {
      id: visitId,
      patient_id: chart.patientId,
      visit_type: type === 'initialVisit' ? 'initial' : 'followup',
      visit_date: dateOnly(chart.visitDate) || dateOnly(data.visitDate) || dateOnly(data.checkupDate) || dateOnly(chart.createdAt),
      patient_snapshot: type === 'initialVisit' ? (data.patientSnapshot || data || {}) : (data || {}),
      follow_up_id: nullable(chart.followUpId || data.followUpId),
      status: 'Active',
      created_by: null,
      created_at: timestamp(chart.createdAt) || timestamp(backup.exportedAt),
      updated_at: timestamp(chart.updatedAt) || timestamp(chart.createdAt) || timestamp(backup.exportedAt)
    });
  }

  for (const chart of charts) {
    const data = chart.data || {};
    const visitId = chart.visitId || data.visitId;
    if (!visitId || visitMap.has(visitId) || !chart.patientId) continue;
    if (!patientIds.has(chart.patientId)) {
      orphanVisitsSkipped += 1;
      continue;
    }
    visitMap.set(visitId, {
      id: visitId,
      patient_id: chart.patientId,
      visit_type: nullable(chart.visitType || data.visitType) || 'visit',
      visit_date: dateOnly(chart.visitDate) || dateOnly(data.visitDate) || dateOnly(chart.createdAt),
      patient_snapshot: {},
      follow_up_id: nullable(chart.followUpId || data.followUpId),
      status: 'Active',
      created_by: null,
      created_at: timestamp(chart.createdAt) || timestamp(backup.exportedAt),
      updated_at: timestamp(chart.updatedAt) || timestamp(chart.createdAt) || timestamp(backup.exportedAt)
    });
  }

  const visits = [...visitMap.values()].filter(v => v.visit_date);

  const clinicalDocuments = charts
    .filter(chart => !['initialVisit','followup'].includes(chart.type || chart.documentType || ''))
    .map(chart => {
      const data = chart.data || {};
      return {
        id: chart.id,
        patient_id: chart.patientId,
        visit_id: nullable(chart.visitId || data.visitId),
        follow_up_id: nullable(chart.followUpId || data.followUpId),
        document_type: chart.documentType || chart.type || 'document',
        title: chart.title || '',
        document_date: dateOnly(data.admittingDate) || dateOnly(data.requestDate) || dateOnly(data.checkupDate) || dateOnly(chart.visitDate) || dateOnly(data.visitDate) || dateOnly(chart.createdAt),
        data,
        reviewed_by: nullable(chart.reviewedBy || data.reviewedBy),
        reviewed_at: timestamp(chart.reviewedAt || data.reviewedAt),
        created_by: null,
        created_at: timestamp(chart.createdAt) || timestamp(backup.exportedAt),
        updated_at: timestamp(chart.updatedAt) || timestamp(chart.createdAt) || timestamp(backup.exportedAt)
      };
    })
    .filter(d => {
      if (!d.id || !d.patient_id) return false;
      if (!patientIds.has(d.patient_id)) {
        orphanDocumentsSkipped += 1;
        return false;
      }
      if (d.visit_id && !visitMap.has(d.visit_id)) d.visit_id = null;
      return true;
    });

  const appointments = (backup.appointments || []).map(a => ({
    id: a.id,
    patient_id: a.patientId,
    appointment_date: dateOnly(a.appointmentDate),
    appointment_time: nullable(a.appointmentTime),
    status: a.status || 'Scheduled',
    reason: nullable(a.reason || a.type),
    notes: nullable(a.remarks || a.notes),
    created_by: nullable(a.createdBy),
    created_at: timestamp(a.createdAt) || timestamp(backup.exportedAt),
    updated_at: timestamp(a.updatedAt) || timestamp(a.createdAt) || timestamp(backup.exportedAt)
  })).filter(a => {
    if (!a.id || !a.patient_id || !a.appointment_date) return false;
    if (!patientIds.has(a.patient_id)) {
      orphanAppointmentsSkipped += 1;
      return false;
    }
    return true;
  });

  const inventory = backup.inventory || {};

  const medications = (inventory.MedicationLibrary || []).map(m => ({
    id: m.medicineId,
    source_rx_catalog_id: nullable(m.sourceRxCatalogId),
    generic_name: m.genericName || 'Unknown Medicine',
    brand_name: nullable(m.brandName),
    strength: nullable(m.strength),
    dosage_form: nullable(m.dosageForm),
    route: nullable(m.route),
    category: nullable(m.category),
    packaging_type: nullable(m.packagingType),
    unit: nullable(m.unit),
    units_per_package: Math.max(1, intOrNull(m.unitsPerPackage) || 1),
    manufacturer: nullable(m.manufacturer),
    default_supplier: nullable(m.defaultSupplier),
    barcode: nullable(m.barcode),
    description: nullable(m.description),
    default_sig: Array.isArray(m.defaultSig) ? m.defaultSig : (nullable(m.defaultSig) ? [String(m.defaultSig)] : []),
    default_times: Array.isArray(m.defaultTimes) ? m.defaultTimes : [],
    default_frequency: nullable(m.defaultFrequency),
    default_duration: nullable(m.defaultDuration),
    storage_instructions: nullable(m.storageInstructions),
    inventory_tracking_enabled: !!m.inventoryTrackingEnabled,
    low_stock_threshold: numberOrNull(m.lowStockThreshold) || 0,
    reorder_quantity: numberOrNull(m.reorderQuantity) || 0,
    maximum_stock: numberOrNull(m.maximumStock) || 0,
    expiry_warning_days: intOrNull(m.expiryWarningDays) || 90,
    status: m.status || 'Active',
    created_by: nullable(m.createdBy),
    updated_by: nullable(m.updatedBy),
    created_at: timestamp(m.createdAt) || timestamp(backup.exportedAt),
    updated_at: timestamp(m.updatedAt) || timestamp(m.createdAt) || timestamp(backup.exportedAt)
  })).filter(m => m.id);

  const medicineBatches = (inventory.MedicineBatches || []).map(b => ({
    id: b.batchId,
    medicine_id: b.medicineId,
    batch_number: nullable(b.batchNumber),
    supplier: nullable(b.supplier),
    invoice_number: nullable(b.invoiceNumber),
    purchase_order_number: nullable(b.purchaseOrderNumber),
    delivery_date: dateOnly(b.deliveryDate),
    manufacturing_date: dateOnly(b.manufacturingDate),
    expiration_date: dateOnly(b.expirationDate),
    package_quantity: numberOrNull(b.packageQuantity) || 0,
    units_per_package: Math.max(1, intOrNull(b.unitsPerPackage) || 1),
    quantity_received: numberOrNull(b.quantityReceived) || 0,
    physical_quantity: numberOrNull(b.physicalQuantity) || 0,
    usable_quantity: numberOrNull(b.usableQuantity) || 0,
    quarantined_quantity: numberOrNull(b.quarantinedQuantity) || 0,
    pending_disposal_quantity: numberOrNull(b.pendingDisposalQuantity) || 0,
    written_off_quantity: numberOrNull(b.writtenOffQuantity) || 0,
    unit_cost: numberOrNull(b.unitCost) || 0,
    total_cost: numberOrNull(b.totalCost) || 0,
    storage_location: nullable(b.storageLocation),
    status: b.status || 'Active',
    created_by: nullable(b.createdBy),
    created_at: timestamp(b.createdAt) || timestamp(backup.exportedAt),
    updated_at: timestamp(b.updatedAt) || timestamp(b.createdAt) || timestamp(backup.exportedAt)
  })).filter(b => b.id && b.medicine_id);

  const countSessions = (inventory.PhysicalCountSessions || []).map(s => ({
    id: s.countSessionId,
    count_title: nullable(s.countTitle),
    count_type: nullable(s.countType),
    scope: nullable(s.scope),
    count_date: dateOnly(s.countDate),
    start_time: timestamp(s.startTime),
    end_time: timestamp(s.endTime),
    storage_location: nullable(s.storageLocation),
    lead_auditor: nullable(s.leadAuditor),
    counted_by: nullable(s.countedBy),
    verified_by: nullable(s.verifiedBy),
    approved_by: nullable(s.approvedBy),
    reference_code: nullable(s.referenceCode),
    blind_count_enabled: !!s.blindCountEnabled,
    status: s.status || 'Recorded',
    notes: nullable(s.notes),
    reconciled_at: timestamp(s.reconciledAt),
    reconciled_by: nullable(s.reconciledBy),
    doctor_remarks: nullable(s.doctorRemarks),
    correction_status: nullable(s.correctionStatus),
    correction_date: timestamp(s.correctionDate),
    correction_notes: nullable(s.correctionNotes),
    created_by: nullable(s.createdBy),
    created_at: timestamp(s.createdAt) || timestamp(backup.exportedAt),
    updated_at: timestamp(s.reconciledAt) || timestamp(s.createdAt) || timestamp(backup.exportedAt)
  })).filter(s => s.id && s.count_date);

  const grouped = new Map();
  for (const item of inventory.PhysicalCountItems || []) {
    const key = String(item.countSessionId || '') + '|' + String(item.medicineId || '');
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(item);
  }
  const physicalCountItems = [];
  let duplicatePhysicalCountRowsSkipped = 0;
  for (const rows of grouped.values()) {
    const canonical = rows.filter(r => r.isDuplicate === false);
    const candidates = canonical.length ? canonical : rows.filter(r => r.isDuplicate !== true && String(r.status || '').toLowerCase() !== 'superseded duplicate');
    const selected = latestByTime(candidates.length ? candidates : rows);
    if (!selected) continue;
    duplicatePhysicalCountRowsSkipped += Math.max(0, rows.length - 1);
    physicalCountItems.push({
      id: selected.countItemId,
      count_session_id: selected.countSessionId,
      medicine_id: selected.medicineId,
      batch_id: nullable(selected.batchId),
      system_quantity: numberOrNull(selected.systemQuantity) || 0,
      first_physical_count: numberOrNull(selected.firstPhysicalCount) || 0,
      recount_quantity: numberOrNull(selected.recountQuantity),
      final_accepted_count: numberOrNull(selected.finalAcceptedCount) || 0,
      difference: numberOrNull(selected.difference) || 0,
      classification: nullable(selected.classification),
      recount_required: !!selected.recountRequired,
      verification_status: nullable(selected.verificationStatus),
      boxes_counted: numberOrNull(selected.boxesCounted) || 0,
      loose_pieces_counted: numberOrNull(selected.loosePiecesCounted) || 0,
      units_per_package: Math.max(1, intOrNull(selected.unitsPerPackage) || 1),
      notes: nullable(selected.notes),
      record_json: parseJsonMaybe(selected.recordJSON),
      status: selected.status || 'Active',
      reconciled_at: timestamp(selected.reconciledAt),
      reconciled_by: nullable(selected.reconciledBy),
      reconciliation_remarks: nullable(selected.reconciliationRemarks),
      is_duplicate: false,
      created_at: timestamp(selected.syncedAt) || timestamp(backup.exportedAt),
      updated_at: timestamp(selected.syncedAt) || timestamp(backup.exportedAt)
    });
  }

  const inventoryAdjustments = (inventory.MedicineAdjustments || []).map(a => ({
    id: a.adjustmentId,
    count_session_id: nullable(a.countSessionId),
    medicine_id: a.medicineId,
    batch_id: nullable(a.batchId),
    batch_number: nullable(a.batchNumber),
    system_quantity: numberOrNull(a.systemQuantity) || 0,
    physical_count: numberOrNull(a.physicalCount) || 0,
    difference: numberOrNull(a.difference) || 0,
    adjustment_direction: nullable(a.adjustmentDirection),
    adjustment_quantity: numberOrNull(a.adjustmentQuantity) || 0,
    adjustment_classification: nullable(a.adjustmentClassification),
    auditor_name: nullable(a.auditorName),
    verified_by: nullable(a.verifiedBy),
    approved_by: nullable(a.approvedBy),
    audit_reference_code: nullable(a.auditReferenceCode),
    justification: nullable(a.justification),
    correction_of_adjustment_id: nullable(a.correctionOfAdjustmentId),
    adjustment_date: timestamp(a.adjustmentDate),
    status: a.status || 'Active',
    created_by: nullable(a.createdBy),
    created_at: timestamp(a.createdAt) || timestamp(a.adjustmentDate) || timestamp(backup.exportedAt)
  })).filter(a => a.id && a.medicine_id);

  const inventoryTransactions = (inventory.MedicineLedger || []).map(l => ({
    id: l.ledgerId,
    transaction_type: l.transactionType || 'Migrated Ledger Entry',
    transaction_date: timestamp(l.syncedAt) || timestamp(backup.exportedAt),
    medicine_id: l.medicineId,
    batch_id: nullable(l.batchId),
    patient_id: nullable(l.patientId),
    reference_number: nullable(l.referenceNumber),
    source_session_id: null,
    quantity_in: numberOrNull(l.quantityIn) || 0,
    quantity_out: numberOrNull(l.quantityOut) || 0,
    physical_stock_effect: numberOrNull(l.physicalStockEffect) || 0,
    usable_stock_effect: numberOrNull(l.usableStockEffect) || 0,
    running_physical_balance: numberOrNull(l.runningPhysicalBalance),
    running_usable_balance: numberOrNull(l.runningUsableBalance),
    responsible_user: nullable(l.responsibleUser),
    approved_by: nullable(l.auditor),
    reason: nullable(l.reason),
    status: l.status || 'Posted',
    metadata: {
      migratedFrom: 'MedicineLedger',
      legacyTransactionId: l.transactionId || null,
      originalTransactionId: l.originalTransactionId || null,
      medicineLabel: l.medicine || null
    }
  })).filter(l => l.id && l.medicine_id);

  const auditEvents = (inventory.InventoryAuditLog || []).map(a => ({
    id: a.auditLogId,
    event_time: timestamp(a.dateTime) || timestamp(a.syncedAt) || timestamp(backup.exportedAt),
    user_id: null,
    user_name: nullable(a.user),
    action: a.action || 'Migrated Audit Event',
    record_type: nullable(a.recordType),
    record_id: nullable(a.recordId),
    previous_value: a.previousValue == null ? null : a.previousValue,
    new_value: a.newValue == null ? null : a.newValue,
    reason: nullable(a.reason),
    device_information: nullable(a.sessionInformation),
    status: a.status || 'Active'
  })).filter(a => a.id);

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
  })).filter(u => u.id && u.username);

  const safeSettings = { ...(backup.settings || {}) };
  for (const key of ['username','password','appsScriptUrl','onlineSync','supabaseAnonKey']) delete safeSettings[key];

  const clinicSettings = [
    { key: 'doctor_profile', value: safeSettings },
    { key: 'inventory_settings', value: inventory.settings || {} },
    { key: 'migration_source', value: {
      app: backup.app,
      version: backup.version,
      exportedAt: backup.exportedAt,
      duplicatePhysicalCountRowsSkipped
    }}
  ];

  return {
    patients, visits, clinicalDocuments, appointments, medications, medicineBatches,
    countSessions, physicalCountItems, inventoryAdjustments, inventoryTransactions,
    auditEvents, clinicUsers, clinicSettings, duplicatePhysicalCountRowsSkipped,
    orphanVisitsSkipped, orphanDocumentsSkipped, orphanAppointmentsSkipped
  };
}

async function upsertInChunks(supabase, table, rows, onConflict = 'id', chunkSize = 100) {
  if (!rows.length) return 0;
  let total = 0;
  for (let i = 0; i < rows.length; i += chunkSize) {
    const chunk = rows.slice(i, i + chunkSize);
    const { error } = await supabase.from(table).upsert(chunk, { onConflict, ignoreDuplicates: false });
    if (error) throw new Error(table + ': ' + error.message);
    total += chunk.length;
  }
  return total;
}

export async function handler(event) {
  if (event.httpMethod !== 'POST') {
    return json(405, { ok: false, error: 'POST required.' });
  }

  const expectedToken = String(process.env.IMPORT_ADMIN_TOKEN || '').trim();
  const suppliedToken = String(event.headers['x-import-token'] || event.headers['X-Import-Token'] || '').trim();

  if (!expectedToken) {
    return json(500, {
      ok: false,
      error: 'IMPORT_ADMIN_TOKEN is not available to the deployed Netlify Function. Save the environment variable and redeploy the site.'
    });
  }

  if (suppliedToken !== expectedToken) {
    return json(401, {
      ok: false,
      error: 'Invalid migration authorization token. Re-copy the exact IMPORT_ADMIN_TOKEN value from Netlify, then redeploy if the variable was recently changed.'
    });
  }

  const supabaseUrl = process.env.SUPABASE_URL || '';
  const secretKey = process.env.SUPABASE_SECRET_KEY || '';
  if (!supabaseUrl || !secretKey) {
    return json(500, { ok: false, error: 'Netlify server environment is missing SUPABASE_URL or SUPABASE_SECRET_KEY.' });
  }

  let backup;
  try {
    backup = JSON.parse(event.body || '{}');
  } catch {
    return json(400, { ok: false, error: 'Invalid JSON payload.' });
  }

  if (backup.app !== 'OB-Gyne Patient Management Portal') {
    return json(400, { ok: false, error: 'Invalid OB-Gyne backup payload.' });
  }

  try {
    const data = mapBackup(backup);
    const supabase = createClient(supabaseUrl, secretKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
    });

    const counts = {};

    counts.patients = await upsertInChunks(supabase, 'patients', data.patients);
    counts.visits = await upsertInChunks(supabase, 'visits', data.visits);
    counts.clinical_documents = await upsertInChunks(supabase, 'clinical_documents', data.clinicalDocuments);
    counts.appointments = await upsertInChunks(supabase, 'appointments', data.appointments);
    try {
      counts.medications = await upsertInChunks(supabase, 'medications', data.medications);
    } catch (error) {
      const message = String(error && error.message ? error.message : error);
      if (/Could not find the '(source_rx_catalog_id|default_frequency|default_duration|updated_by)' column/i.test(message)) {
        const legacyMedications = data.medications.map(row => {
          const copy = { ...row };
          delete copy.source_rx_catalog_id;
          delete copy.default_frequency;
          delete copy.default_duration;
          delete copy.updated_by;
          return copy;
        });
        counts.medications = await upsertInChunks(supabase, 'medications', legacyMedications);
      } else {
        throw error;
      }
    }

    try {
      counts.medicine_batches = await upsertInChunks(supabase, 'medicine_batches', data.medicineBatches);
    } catch (error) {
      const message = String(error && error.message ? error.message : error);
      if (/Could not find the '(package_quantity|units_per_package)' column/i.test(message)) {
        const legacyBatches = data.medicineBatches.map(row => {
          const copy = { ...row };
          delete copy.package_quantity;
          delete copy.units_per_package;
          return copy;
        });
        counts.medicine_batches = await upsertInChunks(supabase, 'medicine_batches', legacyBatches);
      } else {
        throw error;
      }
    }
    counts.physical_count_sessions = await upsertInChunks(supabase, 'physical_count_sessions', data.countSessions);
    counts.physical_count_items = await upsertInChunks(supabase, 'physical_count_items', data.physicalCountItems, 'count_session_id,medicine_id');
    counts.inventory_adjustments = await upsertInChunks(supabase, 'inventory_adjustments', data.inventoryAdjustments);
    counts.inventory_transactions = await upsertInChunks(supabase, 'inventory_transactions', data.inventoryTransactions);
    counts.audit_events = await upsertInChunks(supabase, 'audit_events', data.auditEvents);
    counts.clinic_users = await upsertInChunks(supabase, 'clinic_users', data.clinicUsers);
    counts.clinic_settings = await upsertInChunks(supabase, 'clinic_settings', data.clinicSettings, 'key');

    const { error: importLogError } = await supabase.from('migration_imports').insert({
      source_name: 'portal-local-import',
      source_version: backup.version || null,
      exported_at: timestamp(backup.exportedAt),
      counts,
      notes: 'Administrator initiated import from restored local portal data. Duplicate Physical Count rows skipped: ' + data.duplicatePhysicalCountRowsSkipped +
        '; orphan visits skipped: ' + data.orphanVisitsSkipped +
        '; orphan clinical documents skipped: ' + data.orphanDocumentsSkipped +
        '; orphan appointments skipped: ' + data.orphanAppointmentsSkipped
    });
    if (importLogError) throw new Error('migration_imports: ' + importLogError.message);

    return json(200, {
      ok: true,
      counts,
      duplicatePhysicalCountRowsSkipped: data.duplicatePhysicalCountRowsSkipped,
      orphanVisitsSkipped: data.orphanVisitsSkipped,
      orphanDocumentsSkipped: data.orphanDocumentsSkipped,
      orphanAppointmentsSkipped: data.orphanAppointmentsSkipped,
      message: 'Imported local portal data to Supabase successfully.'
    });
  } catch (error) {
    console.error('Supabase backup import failed:', error);
    return json(500, { ok: false, error: error?.message || 'Import failed.' });
  }
}

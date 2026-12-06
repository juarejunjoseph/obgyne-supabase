import { createClient } from '@supabase/supabase-js';
import { createHash, timingSafeEqual } from 'node:crypto';

const json = (statusCode, body, extraHeaders = {}) => ({
  statusCode,
  headers: {
    'content-type': 'application/json; charset=utf-8',
    'Cache-Control': 'private, no-store, max-age=0',
    'Netlify-CDN-Cache-Control': 'no-store',
    ...extraHeaders
  },
  body: JSON.stringify(body)
});

const sha256 = value => createHash('sha256').update(String(value || '')).digest('hex');

function parseCookies(header = '') {
  const out = {};
  String(header).split(';').forEach(part => {
    const i = part.indexOf('=');
    if (i < 0) return;
    out[decodeURIComponent(part.slice(0, i).trim())] = decodeURIComponent(part.slice(i + 1).trim());
  });
  return out;
}

function safeEqual(a, b) {
  const aa = Buffer.from(String(a || ''));
  const bb = Buffer.from(String(b || ''));
  return aa.length === bb.length && timingSafeEqual(aa, bb);
}

function snakeToPatient(row) {
  return {
    id: row.id,
    recordDate: row.record_date || '',
    name: row.name || '',
    age: row.age ?? '',
    sex: row.sex || '',
    civilStatus: row.civil_status || '',
    contact: row.contact || '',
    patientStatus: row.patient_status || '',
    referredBy: row.referred_by || '',
    address: row.address || '',
    weight: row.weight ?? '',
    bp: row.bp || '',
    bmi: row.bmi || '',
    occupation: row.occupation || '',
    chiefComplaint: row.chief_complaint || '',
    hpi: row.hpi || '',
    pmh: row.pmh || [],
    obgyn: row.obgyn || {},
    obScore: row.ob_score || {},
    familyHistory: row.family_history || {},
    personalSocial: row.personal_social || {},
    obgynHistory: row.obgyn_history || '',
    familySocial: row.family_social || '',
    physicalExam: row.physical_exam || '',
    diagnosis: row.diagnosis || '',
    plan: row.plan || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    syncedAt: row.updated_at,
    syncStatus: 'synced'
  };
}

function visitToChart(row) {
  const snapshot = row.patient_snapshot || {};
  const saved = snapshot.__obgyneChart || null;
  const data = saved && saved.data ? saved.data : snapshot;
  const isInitial = row.visit_type === 'initial';
  return {
    id: saved && saved.id ? saved.id : row.id,
    patientId: row.patient_id,
    patientName: saved && saved.patientName ? saved.patientName : '',
    type: saved && saved.type ? saved.type : (isInitial ? 'initialVisit' : 'followup'),
    documentType: saved && saved.documentType ? saved.documentType : (isInitial ? 'initialVisit' : 'followup'),
    title: saved && saved.title ? saved.title : (isInitial ? 'Initial Visit' : 'Follow-up Check-up'),
    data,
    followUpId: (saved && saved.followUpId) || row.follow_up_id || '',
    visitId: (saved && saved.visitId) || row.id,
    visitType: (saved && saved.visitType) || row.visit_type || '',
    visitDate: (saved && saved.visitDate) || row.visit_date || '',
    createdAt: (saved && saved.createdAt) || row.created_at,
    updatedAt: (saved && saved.updatedAt) || row.updated_at,
    syncedAt: row.updated_at,
    syncStatus: 'synced'
  };
}

function documentToChart(row) {
  const data = row.data || {};
  return {
    id: row.id,
    patientId: row.patient_id,
    patientName: '',
    type: row.document_type || 'document',
    documentType: row.document_type || 'document',
    title: row.title || '',
    data,
    followUpId: row.follow_up_id || '',
    visitId: row.visit_id || data.visitId || '',
    visitType: data.visitType || '',
    visitDate: row.document_date || data.visitDate || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    presetId: data.selectedPreset || data.presetId || '',
    presetName: data.presetName || '',
    presetVersion: data.presetVersion || '',
    manuallyModified: !!data.manuallyModified,
    reviewedBy: row.reviewed_by || data.reviewedBy || '',
    reviewedAt: row.reviewed_at || data.reviewedAt || '',
    syncedAt: row.updated_at,
    syncStatus: 'synced'
  };
}

function appointmentToLocal(row) {
  return {
    id: row.id,
    patientId: row.patient_id,
    patientName: row.requester_name || '',
    requesterPhone: row.requester_phone || '',
    requesterEmail: row.requester_email || '',
    bookingSource: row.booking_source || 'clinic_portal',
    clinicLocation: row.clinic_location || '',
    service: row.service || '',
    appointmentDate: String(row.appointment_date || '').slice(0, 10),
    appointmentTime: row.appointment_time || '',
    type: row.service || 'Follow-up Check-up',
    reason: row.reason || '',
    status: row.status || 'Scheduled',
    remarks: row.notes || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    syncedAt: row.updated_at,
    syncStatus: 'synced'
  };
}

function medicationToLocal(row) {
  return {
    medicineId: row.id,
    sourceRxCatalogId: row.source_rx_catalog_id || '',
    genericName: row.generic_name || '',
    brandName: row.brand_name || '',
    strength: row.strength || '',
    dosageForm: row.dosage_form || '',
    route: row.route || '',
    category: row.category || '',
    packagingType: row.packaging_type || '',
    unit: row.unit || '',
    unitsPerPackage: Number(row.units_per_package || 1),
    manufacturer: row.manufacturer || '',
    defaultSupplier: row.default_supplier || '',
    barcode: row.barcode || '',
    description: row.description || '',
    defaultSig: row.default_sig || '',
    defaultTimes: row.default_times || [],
    defaultFrequency: row.default_frequency || '',
    defaultDuration: row.default_duration || '',
    storageInstructions: row.storage_instructions || '',
    inventoryTrackingEnabled: !!row.inventory_tracking_enabled,
    lowStockThreshold: Number(row.low_stock_threshold || 0),
    reorderQuantity: Number(row.reorder_quantity || 0),
    maximumStock: Number(row.maximum_stock || 0),
    expiryWarningDays: Number(row.expiry_warning_days || 90),
    status: row.status || 'Active',
    createdBy: row.created_by || '',
    updatedBy: row.updated_by || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    syncedAt: row.updated_at,
    syncStatus: 'synced'
  };
}

function batchToLocal(row) {
  return {
    batchId: row.id,
    medicineId: row.medicine_id,
    batchNumber: row.batch_number || '',
    supplier: row.supplier || '',
    invoiceNumber: row.invoice_number || '',
    purchaseOrderNumber: row.purchase_order_number || '',
    deliveryDate: row.delivery_date || '',
    manufacturingDate: row.manufacturing_date || '',
    expirationDate: row.expiration_date || '',
    packageQuantity: Number(row.package_quantity || 0),
    unitsPerPackage: Number(row.units_per_package || 1),
    quantityReceived: Number(row.quantity_received || 0),
    physicalQuantity: Number(row.physical_quantity || 0),
    usableQuantity: Number(row.usable_quantity || 0),
    quarantinedQuantity: Number(row.quarantined_quantity || 0),
    pendingDisposalQuantity: Number(row.pending_disposal_quantity || 0),
    writtenOffQuantity: Number(row.written_off_quantity || 0),
    unitCost: Number(row.unit_cost || 0),
    totalCost: Number(row.total_cost || 0),
    storageLocation: row.storage_location || '',
    status: row.status || 'Active',
    createdBy: row.created_by || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    syncedAt: row.updated_at,
    syncStatus: 'synced'
  };
}

function countSessionToLocal(row) {
  return {
    countSessionId: row.id,
    countTitle: row.count_title || '',
    countType: row.count_type || '',
    scope: row.scope || '',
    countDate: row.count_date || '',
    startTime: row.start_time || '',
    endTime: row.end_time || '',
    storageLocation: row.storage_location || '',
    leadAuditor: row.lead_auditor || '',
    countedBy: row.counted_by || '',
    verifiedBy: row.verified_by || '',
    approvedBy: row.approved_by || '',
    referenceCode: row.reference_code || '',
    blindCountEnabled: !!row.blind_count_enabled,
    status: row.status || '',
    notes: row.notes || '',
    reconciledAt: row.reconciled_at || '',
    reconciledBy: row.reconciled_by || '',
    doctorRemarks: row.doctor_remarks || '',
    correctionStatus: row.correction_status || '',
    correctionDate: row.correction_date || '',
    correctionNotes: row.correction_notes || '',
    createdBy: row.created_by || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    syncedAt: row.updated_at,
    syncStatus: 'synced'
  };
}

function countItemToLocal(row) {
  return {
    countItemId: row.id,
    countSessionId: row.count_session_id,
    medicineId: row.medicine_id,
    batchId: row.batch_id || '',
    systemQuantity: Number(row.system_quantity || 0),
    firstPhysicalCount: Number(row.first_physical_count || 0),
    recountQuantity: row.recount_quantity ?? '',
    finalAcceptedCount: Number(row.final_accepted_count || 0),
    difference: Number(row.difference || 0),
    classification: row.classification || '',
    recountRequired: !!row.recount_required,
    verificationStatus: row.verification_status || '',
    boxesCounted: Number(row.boxes_counted || 0),
    loosePiecesCounted: Number(row.loose_pieces_counted || 0),
    unitsPerPackage: Number(row.units_per_package || 1),
    notes: row.notes || '',
    recordJSON: JSON.stringify(row.record_json || {}),
    status: row.status || 'Active',
    reconciledAt: row.reconciled_at || '',
    reconciledBy: row.reconciled_by || '',
    reconciliationRemarks: row.reconciliation_remarks || '',
    isDuplicate: !!row.is_duplicate,
    syncedAt: row.updated_at,
    syncStatus: 'synced'
  };
}

function adjustmentToLocal(row) {
  return {
    adjustmentId: row.id,
    countSessionId: row.count_session_id || '',
    medicineId: row.medicine_id,
    batchId: row.batch_id || '',
    batchNumber: row.batch_number || '',
    systemQuantity: Number(row.system_quantity || 0),
    physicalCount: Number(row.physical_count || 0),
    difference: Number(row.difference || 0),
    adjustmentDirection: row.adjustment_direction || '',
    adjustmentQuantity: Number(row.adjustment_quantity || 0),
    adjustmentClassification: row.adjustment_classification || '',
    auditorName: row.auditor_name || '',
    verifiedBy: row.verified_by || '',
    approvedBy: row.approved_by || '',
    auditReferenceCode: row.audit_reference_code || '',
    justification: row.justification || '',
    correctionOfAdjustmentId: row.correction_of_adjustment_id || '',
    adjustmentDate: row.adjustment_date || '',
    status: row.status || 'Active',
    createdBy: row.created_by || '',
    createdAt: row.created_at,
    syncedAt: row.created_at,
    syncStatus: 'synced'
  };
}

function ledgerToLocal(row) {
  return {
    ledgerId: row.id,
    transactionType: row.transaction_type || '',
    medicineId: row.medicine_id,
    batchId: row.batch_id || '',
    patientId: row.patient_id || '',
    referenceNumber: row.reference_number || '',
    quantityIn: Number(row.quantity_in || 0),
    quantityOut: Number(row.quantity_out || 0),
    physicalStockEffect: Number(row.physical_stock_effect || 0),
    usableStockEffect: Number(row.usable_stock_effect || 0),
    runningPhysicalBalance: row.running_physical_balance ?? '',
    runningUsableBalance: row.running_usable_balance ?? '',
    responsibleUser: row.responsible_user || '',
    auditor: row.approved_by || '',
    reason: row.reason || '',
    status: row.status || 'Posted',
    syncedAt: row.transaction_date || row.created_at,
    syncStatus: 'synced'
  };
}

function auditToLocal(row) {
  return {
    auditLogId: row.id,
    dateTime: row.event_time,
    user: row.user_name || '',
    action: row.action || '',
    recordType: row.record_type || '',
    recordId: row.record_id || '',
    previousValue: row.previous_value,
    newValue: row.new_value,
    reason: row.reason || '',
    sessionInformation: row.device_information || '',
    status: row.status || 'Active',
    syncedAt: row.event_time,
    syncStatus: 'synced'
  };
}

async function rows(supabase, table, columns = '*') {
  const pageSize = 500;
  const all = [];

  for (let from = 0; ; from += pageSize) {
    const to = from + pageSize - 1;
    const { data, error } = await supabase
      .from(table)
      .select(columns)
      .order('id', { ascending: true })
      .range(from, to);

    if (error) throw new Error(table + ': ' + error.message);
    const page = data || [];
    all.push(...page);
    if (page.length < pageSize) break;
  }

  return all;
}

async function readSyncRevision(supabase) {
  const { data, error } = await supabase
    .from('clinic_settings')
    .select('value,updated_at')
    .eq('key', 'sync_revision')
    .maybeSingle();

  if (error) throw new Error('clinic_settings: ' + error.message);
  if (!data) return '';
  return String((data.value && data.value.revision) || data.updated_at || '');
}

async function writeSyncRevision(supabase, revision) {
  const value = { revision: String(revision || ''), initializedAt: new Date().toISOString() };
  const { error } = await supabase
    .from('clinic_settings')
    .upsert({ key:'sync_revision', value, updated_at:new Date().toISOString() }, { onConflict:'key' });

  if (error) throw new Error('clinic_settings: ' + error.message);
  return value.revision;
}

async function latestUpdatedAt(supabase, table) {
  const { data, error } = await supabase
    .from(table)
    .select('updated_at')
    .order('updated_at', { ascending:false })
    .limit(1);

  if (error) throw new Error(table + ': ' + error.message);
  return data && data[0] && data[0].updated_at ? data[0].updated_at : '';
}

async function bootstrapRevision(supabase) {
  const current = await readSyncRevision(supabase);
  if (current) return current;

  const latest = (
    await Promise.all([
      latestUpdatedAt(supabase, 'patients'),
      latestUpdatedAt(supabase, 'clinical_documents'),
      latestUpdatedAt(supabase, 'visits'),
      latestUpdatedAt(supabase, 'appointments')
    ])
  ).filter(Boolean).sort().pop() || 'bootstrap';

  return writeSyncRevision(supabase, latest);
}

export async function handler(event) {
  const importToken = String(process.env.IMPORT_ADMIN_TOKEN || '').trim();
  const supabaseUrl = process.env.SUPABASE_URL || '';
  const secretKey = process.env.SUPABASE_SECRET_KEY || '';
  if (!importToken || !supabaseUrl || !secretKey) {
    return json(500, { ok: false, error: 'Sync server environment is incomplete.' });
  }

  const expectedSession = sha256(importToken);
  const cookies = parseCookies(event.headers.cookie || event.headers.Cookie || '');
  const suppliedSession = cookies.obgyne_sync_session || '';

  if (event.httpMethod === 'POST') {
    let body = {};
    try { body = JSON.parse(event.body || '{}'); } catch {}
    if (body.action !== 'authorize') return json(400, { ok: false, error: 'Invalid sync action.' });
    const suppliedToken = String(body.token || '').trim();
    if (!safeEqual(suppliedToken, importToken)) {
      return json(401, { ok: false, error: 'Invalid sync authorization token.' });
    }
    return json(200, { ok: true, authorized: true }, {
      'Set-Cookie': 'obgyne_sync_session=' + expectedSession + '; Path=/; Max-Age=2592000; HttpOnly; Secure; SameSite=Strict'
    });
  }

  if (event.httpMethod !== 'GET') return json(405, { ok: false, error: 'GET or POST required.' });
  if (!safeEqual(suppliedSession, expectedSession)) {
    return json(401, { ok: false, error: 'Sync authorization required.' });
  }

  const supabase = createClient(supabaseUrl, secretKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
  });

  try {
    const mode = new URLSearchParams(event.rawQuery || '').get('mode') || 'full';
    const revision = await bootstrapRevision(supabase);

    if (mode === 'ping') {
      const { count, error: countError } = await supabase
        .from('patients')
        .select('id', { count:'exact', head:true });
      if (countError) throw new Error('patients: ' + countError.message);

      return json(200, {
        ok:true,
        revision,
        patientCount:Number(count || 0),
        checkedAt:new Date().toISOString()
      });
    }

    const clinicalOnly = mode === 'clinical';

    const [
      patientRows,
      documentRows,
      visitRows,
      appointmentRows,
      userRows
    ] = await Promise.all([
      rows(supabase, 'patients'),
      rows(supabase, 'clinical_documents'),
      rows(supabase, 'visits'),
      rows(supabase, 'appointments'),
      rows(supabase, 'clinic_users')
    ]);

    let medicationRows = [];
    let batchRows = [];
    let countSessionRows = [];
    let countItemRows = [];
    let adjustmentRows = [];
    let ledgerRows = [];
    let auditRows = [];

    if (!clinicalOnly) {
      [
        medicationRows,
        batchRows,
        countSessionRows,
        countItemRows,
        adjustmentRows,
        ledgerRows,
        auditRows
      ] = await Promise.all([
        rows(supabase, 'medications'),
        rows(supabase, 'medicine_batches'),
        rows(supabase, 'physical_count_sessions'),
        rows(supabase, 'physical_count_items'),
        rows(supabase, 'inventory_adjustments'),
        rows(supabase, 'inventory_transactions'),
        rows(supabase, 'audit_events')
      ]);
    }

    const charts = [
      ...visitRows.map(visitToChart),
      ...documentRows.map(documentToChart)
    ];

    const patientNameById = new Map(patientRows.map(r => [r.id, r.name || '']));
    charts.forEach(c => { c.patientName = patientNameById.get(c.patientId) || ''; });
    const appointments = appointmentRows.map(appointmentToLocal);
    appointments.forEach(a => { a.patientName = patientNameById.get(a.patientId) || a.patientName || ''; });

    const payload = {
      ok: true,
      completeClinicalSnapshot: true,
      revision,
      patients: patientRows.map(snakeToPatient),
      charts,
      appointments,
      users: userRows.map(u => ({
        id: u.id,
        fullName: u.full_name || '',
        username: u.username || '',
        role: u.role || 'staff',
        status: u.status || 'Active',
        permissions: u.permissions || [],
        lastLogin: u.last_login || '',
        createdAt: u.created_at,
        updatedAt: u.updated_at,
        syncStatus: 'synced',
        syncedAt: u.updated_at
      })),
      ...(clinicalOnly ? {} : {
        inventory: {
          MedicationLibrary: medicationRows.map(medicationToLocal),
          MedicineBatches: batchRows.map(batchToLocal),
          PhysicalCountSessions: countSessionRows.map(countSessionToLocal),
          PhysicalCountItems: countItemRows.map(countItemToLocal),
          MedicineAdjustments: adjustmentRows.map(adjustmentToLocal),
          MedicineLedger: ledgerRows.map(ledgerToLocal),
          InventoryAuditLog: auditRows.map(auditToLocal)
        }
      })
    };

    return json(200, payload);
  } catch (error) {
    console.error('Supabase snapshot sync failed:', error);
    return json(500, { ok: false, error: error?.message || 'Sync failed.' });
  }
}

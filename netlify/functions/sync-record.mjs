import { createClient } from '@supabase/supabase-js';
import { createHash, timingSafeEqual } from 'node:crypto';

const json = (statusCode, body) => ({
  statusCode,
  headers: { 'content-type': 'application/json; charset=utf-8' },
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

const nullable = value => {
  const v = value == null ? '' : String(value).trim();
  return v ? v : null;
};

const numberOrNull = value => {
  if (value === '' || value == null) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

const dateOnly = value => {
  const v = value == null ? '' : String(value);
  const m = v.match(/^\d{4}-\d{2}-\d{2}/);
  return m ? m[0] : null;
};

const timestamp = value => {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

function mapPatient(p) {
  return {
    id: p.id,
    record_date: dateOnly(p.recordDate) || dateOnly(p.createdAt),
    name: p.name || 'Unnamed Patient',
    age: numberOrNull(p.age),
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
    created_at: timestamp(p.createdAt) || new Date().toISOString(),
    updated_at: timestamp(p.updatedAt) || new Date().toISOString()
  };
}

function mapAppointment(a) {
  return {
    id: a.id,
    patient_id: a.patientId,
    appointment_date: dateOnly(a.appointmentDate),
    appointment_time: nullable(a.appointmentTime),
    status: a.status || 'Scheduled',
    reason: nullable(a.reason || a.type),
    notes: nullable(a.remarks || a.notes),
    created_by: nullable(a.createdBy),
    created_at: timestamp(a.createdAt) || new Date().toISOString(),
    updated_at: timestamp(a.updatedAt) || new Date().toISOString()
  };
}

function mapVisitFromChart(chart) {
  const data = chart.data || {};
  const visitId = chart.visitId || data.visitId;
  if (!visitId || !chart.patientId) return null;
  const rawType = chart.visitType || data.visitType || '';
  const visitType = rawType === 'initial' || chart.type === 'initialVisit'
    ? 'initial'
    : rawType === 'followup' || chart.type === 'followup'
      ? 'followup'
      : 'visit';
  return {
    id: visitId,
    patient_id: chart.patientId,
    visit_type: visitType,
    visit_date: dateOnly(chart.visitDate) || dateOnly(data.visitDate) || dateOnly(data.checkupDate) || dateOnly(chart.createdAt) || dateOnly(new Date().toISOString()),
    // Store the complete visit chart in the existing JSONB column so the
    // receiving browser can reconstruct follow-ups without losing notes.
    // Keep legacy initial-visit snapshot fields for older consumers.
    patient_snapshot: {
      ...(chart.type === 'initialVisit' ? (data.patientSnapshot || data || {}) : {}),
      __obgyneChart: {
        id: chart.id,
        type: chart.type,
        documentType: chart.documentType || chart.type,
        title: chart.title || '',
        data,
        patientName: chart.patientName || '',
        visitId: chart.visitId || data.visitId || '',
        followUpId: chart.followUpId || data.followUpId || '',
        visitType: chart.visitType || data.visitType || '',
        visitDate: chart.visitDate || data.visitDate || '',
        createdAt: chart.createdAt || '',
        updatedAt: chart.updatedAt || ''
      }
    },
    follow_up_id: nullable(chart.followUpId || data.followUpId),
    status: 'Active',
    created_by: null,
    created_at: timestamp(chart.createdAt) || new Date().toISOString(),
    updated_at: timestamp(chart.updatedAt) || new Date().toISOString()
  };
}

function mapClinicalDocument(chart) {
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
    created_at: timestamp(chart.createdAt) || new Date().toISOString(),
    updated_at: timestamp(chart.updatedAt) || new Date().toISOString()
  };
}

async function upsertOne(supabase, table, row, onConflict = 'id') {
  const { error } = await supabase.from(table).upsert(row, { onConflict, ignoreDuplicates: false });
  if (error) throw new Error(table + ': ' + error.message);
}

async function bumpSyncRevision(supabase, payload) {
  const revision = [
    new Date().toISOString(),
    payload && payload.type ? payload.type : 'record',
    payload && payload.action ? payload.action : 'save',
    payload && payload.data && payload.data.id ? payload.data.id : ''
  ].join('|');

  const { error } = await supabase
    .from('clinic_settings')
    .upsert({
      key:'sync_revision',
      value:{
        revision,
        changedAt:new Date().toISOString(),
        type:payload && payload.type ? payload.type : 'record',
        action:payload && payload.action ? payload.action : 'save',
        recordId:payload && payload.data && payload.data.id ? payload.data.id : ''
      },
      updated_at:new Date().toISOString()
    }, { onConflict:'key' });

  if (error) throw new Error('clinic_settings: ' + error.message);
  return revision;
}

async function successResponse(supabase, payload, extra = {}) {
  const revision = await bumpSyncRevision(supabase, payload);
  return json(200, {
    ok:true,
    type:payload.type,
    id:payload.data && payload.data.id ? payload.data.id : '',
    revision,
    ...extra
  });
}

export async function handler(event) {
  if (event.httpMethod !== 'POST') return json(405, { ok: false, error: 'POST required.' });

  const importToken = String(process.env.IMPORT_ADMIN_TOKEN || '').trim();
  const supabaseUrl = process.env.SUPABASE_URL || '';
  const secretKey = process.env.SUPABASE_SECRET_KEY || '';
  if (!importToken || !supabaseUrl || !secretKey) {
    return json(500, { ok: false, error: 'Sync server environment is incomplete.' });
  }

  const expectedSession = sha256(importToken);
  const cookies = parseCookies(event.headers.cookie || event.headers.Cookie || '');
  const suppliedSession = cookies.obgyne_sync_session || '';
  if (!safeEqual(suppliedSession, expectedSession)) {
    return json(401, { ok: false, error: 'Sync authorization required.' });
  }

  let payload;
  try { payload = JSON.parse(event.body || '{}'); }
  catch { return json(400, { ok: false, error: 'Invalid JSON payload.' }); }

  if (!payload || !payload.type || !payload.data) {
    return json(400, { ok: false, error: 'Invalid sync payload.' });
  }

  const supabase = createClient(supabaseUrl, secretKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
  });

  try {
    if (payload.type === 'patient' && payload.action === 'save') {
      await upsertOne(supabase, 'patients', mapPatient(payload.data));
      return await successResponse(supabase, payload);
    }

    if (payload.type === 'appointment' && payload.action === 'save') {
      await upsertOne(supabase, 'appointments', mapAppointment(payload.data));
      return await successResponse(supabase, payload);
    }

    if (payload.type === 'patient_delete' && payload.action === 'delete') {
      const id = payload.data.id;
      if (!id) return json(400, { ok: false, error: 'Missing patient id.' });

      // Delete dependent clinical rows explicitly for predictable behavior,
      // then remove the patient. Inventory transactions keep history because
      // their patient_id foreign key is ON DELETE SET NULL.
      const { error: docsError } = await supabase.from('clinical_documents').delete().eq('patient_id', id);
      if (docsError) throw new Error('clinical_documents: ' + docsError.message);

      const { error: appointmentsError } = await supabase.from('appointments').delete().eq('patient_id', id);
      if (appointmentsError) throw new Error('appointments: ' + appointmentsError.message);

      const { error: visitsError } = await supabase.from('visits').delete().eq('patient_id', id);
      if (visitsError) throw new Error('visits: ' + visitsError.message);

      const { error: patientError } = await supabase.from('patients').delete().eq('id', id);
      if (patientError) throw new Error('patients: ' + patientError.message);

      return await successResponse(supabase, payload);
    }


    if (payload.type === 'chart' && payload.action === 'save') {
      const chart = payload.data;

      // Ensure the parent patient exists before visit/document writes.
      const { data: patientExists, error: patientCheckError } = await supabase
        .from('patients')
        .select('id')
        .eq('id', chart.patientId)
        .maybeSingle();
      if (patientCheckError) throw new Error('patients: ' + patientCheckError.message);
      if (!patientExists) {
        return json(409, { ok: false, error: 'Patient must sync before the clinical document.' });
      }

      const isVisitChart = chart.type === 'initialVisit' || chart.type === 'followup';
      const visit = mapVisitFromChart(chart);
      if (visit) {
        if (isVisitChart) {
          // Only a visit chart can replace the visit's full clinical snapshot.
          await upsertOne(supabase, 'visits', visit);
        } else {
          // Lab/RX/other documents may reference the same visit, but must
          // never overwrite its consultation notes with an empty snapshot.
          const { data: existingVisit, error: visitCheckError } = await supabase
            .from('visits').select('id').eq('id', visit.id).maybeSingle();
          if (visitCheckError) throw new Error('visits: ' + visitCheckError.message);
          if (!existingVisit) await upsertOne(supabase, 'visits', visit);
        }
      }

      if (isVisitChart) {
        return await successResponse(supabase, payload, { visitOnly:true });
      }

      await upsertOne(supabase, 'clinical_documents', mapClinicalDocument(chart));
      return await successResponse(supabase, payload);
    }

    if (payload.type === 'chart_delete' && payload.action === 'delete') {
      const id = payload.data.id;
      if (!id) return json(400, { ok: false, error: 'Missing chart id.' });

      const { error: docError } = await supabase.from('clinical_documents').delete().eq('id', id);
      if (docError) throw new Error('clinical_documents: ' + docError.message);

      const { error: visitError } = await supabase.from('visits').delete().eq('id', id);
      if (visitError) throw new Error('visits: ' + visitError.message);

      return await successResponse(supabase, payload);
    }

    return json(400, { ok: false, error: 'Unsupported sync payload type: ' + payload.type });
  } catch (error) {
    console.error('Record sync failed:', error);
    return json(500, { ok: false, error: error?.message || 'Record sync failed.' });
  }
}

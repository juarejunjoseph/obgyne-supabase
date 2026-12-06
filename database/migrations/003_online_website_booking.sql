-- Non-destructive additive migration for OB-GYNE-WEBSITE <-> Supabase <-> Clinic Portal integration
-- Safe to run multiple times on existing databases.

ALTER TABLE public.appointments
  ALTER COLUMN patient_id DROP NOT NULL;

ALTER TABLE public.appointments
  ADD COLUMN IF NOT EXISTS requester_name text,
  ADD COLUMN IF NOT EXISTS requester_age integer,
  ADD COLUMN IF NOT EXISTS requester_sex text,
  ADD COLUMN IF NOT EXISTS requester_civil_status text,
  ADD COLUMN IF NOT EXISTS requester_phone text,
  ADD COLUMN IF NOT EXISTS requester_email text,
  ADD COLUMN IF NOT EXISTS requester_address text,
  ADD COLUMN IF NOT EXISTS requester_referred_by text,
  ADD COLUMN IF NOT EXISTS clinic_location text,
  ADD COLUMN IF NOT EXISTS service text,
  ADD COLUMN IF NOT EXISTS booking_source text NOT NULL DEFAULT 'clinic',
  ADD COLUMN IF NOT EXISTS reviewed_by text,
  ADD COLUMN IF NOT EXISTS reviewed_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_synced_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_appointments_source_status_date
  ON public.appointments (booking_source, status, appointment_date);

-- Seed default website booking settings row if absent
INSERT INTO public.clinic_settings (key, value)
VALUES (
  'website_booking_settings',
  '{"announcement":"","doctorOnline":false,"availabilityOverrides":{},"closures":[]}'::jsonb
)
ON CONFLICT (key) DO NOTHING;

-- Atomic online booking function: links existing patient (by name + phone) or creates a new patient,
-- then inserts the appointment with status = 'Online Booked' so it appears in Today's Patients and Control Center.
CREATE OR REPLACE FUNCTION public.submit_online_booking(
  p_appointment_id text,
  p_patient_name text,
  p_age integer,
  p_sex text,
  p_civil_status text,
  p_phone text,
  p_email text,
  p_address text,
  p_referred_by text,
  p_service text,
  p_clinic_location text,
  p_requested_date date,
  p_requested_time time,
  p_entry_date date
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_patient_id text;
  v_clean_name text := upper(trim(coalesce(p_patient_name, '')));
  v_clean_phone text := trim(coalesce(p_phone, ''));
BEGIN
  IF v_clean_name = '' OR p_requested_date IS NULL OR p_requested_time IS NULL THEN
    RAISE EXCEPTION 'Missing required booking fields';
  END IF;

  -- Prevent double-booking of the same clinic date & time
  IF EXISTS (
    SELECT 1 FROM public.appointments a
    WHERE a.deleted_at IS NULL
      AND a.appointment_date = p_requested_date
      AND a.appointment_time = p_requested_time
      AND coalesce(a.clinic_location, '') = coalesce(p_clinic_location, '')
      AND lower(a.status) IN ('pending', 'pending online', 'online booked', 'scheduled', 'accepted', 'checked_in', 'in_consultation', 'completed')
  ) THEN
    RAISE EXCEPTION 'SLOT_UNAVAILABLE';
  END IF;

  -- Reuse existing non-deleted patient matching name + contact, if any
  SELECT p.id INTO v_patient_id
  FROM public.patients p
  WHERE p.deleted_at IS NULL
    AND upper(trim(p.name)) = v_clean_name
    AND regexp_replace(coalesce(p.contact, ''), '\D', '', 'g') = regexp_replace(v_clean_phone, '\D', '', 'g')
  ORDER BY p.created_at ASC
  LIMIT 1;

  IF v_patient_id IS NULL THEN
    v_patient_id := 'PAT-' || replace(gen_random_uuid()::text, '-', '');
    INSERT INTO public.patients (
      id, record_date, name, age, sex, civil_status, contact,
      patient_status, referred_by, address, chief_complaint,
      created_at, updated_at
    ) VALUES (
      v_patient_id,
      coalesce(p_entry_date, p_requested_date),
      v_clean_name,
      p_age,
      p_sex,
      p_civil_status,
      v_clean_phone,
      'Online Booking',
      nullif(upper(trim(coalesce(p_referred_by, ''))), ''),
      upper(trim(coalesce(p_address, ''))),
      p_service,
      now(),
      now()
    );
  END IF;

  INSERT INTO public.appointments (
    id, patient_id, appointment_date, appointment_time, status,
    reason, notes, created_by,
    requester_name, requester_age, requester_sex, requester_civil_status,
    requester_phone, requester_email, requester_address, requester_referred_by,
    clinic_location, service, booking_source, created_at, updated_at
  ) VALUES (
    p_appointment_id,
    v_patient_id,
    p_requested_date,
    p_requested_time,
    'Online Booked',
    p_service,
    'Online website booking (' || coalesce(p_clinic_location, 'Clinic') || ')',
    'website',
    v_clean_name,
    p_age,
    p_sex,
    p_civil_status,
    v_clean_phone,
    nullif(trim(coalesce(p_email, '')), ''),
    upper(trim(coalesce(p_address, ''))),
    nullif(upper(trim(coalesce(p_referred_by, ''))), ''),
    p_clinic_location,
    p_service,
    'website',
    now(),
    now()
  );

  RETURN jsonb_build_object(
    'id', p_appointment_id,
    'patientId', v_patient_id,
    'status', 'Online Booked',
    'requestedDate', p_requested_date,
    'requestedTime', to_char(p_requested_time, 'HH24:MI')
  );
END;
$$;

GRANT USAGE ON SCHEMA public TO service_role;
GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO service_role;
GRANT EXECUTE ON FUNCTION public.submit_online_booking(text, text, integer, text, text, text, text, text, text, text, text, date, time, date) TO service_role;

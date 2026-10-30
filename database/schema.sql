-- OB-Gyne Patient Portal
-- PostgreSQL / Supabase migration schema
-- Version: 27.0.0-alpha.1
--
-- SECURITY:
-- Row Level Security is enabled below, but this migration intentionally
-- creates NO permissive anonymous policies. Configure Supabase Auth and
-- role-based policies before exposing clinical data to production clients.

create extension if not exists pgcrypto;

create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create table if not exists public.clinic_users (
  id text primary key,
  auth_user_id uuid unique,
  username text unique not null,
  full_name text not null default '',
  role text not null default 'staff',
  status text not null default 'Active',
  permissions jsonb not null default '[]'::jsonb,
  legacy_password_hash text,
  last_login timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.patients (
  id text primary key,
  record_date date,
  name text not null,
  age integer,
  sex text,
  civil_status text,
  contact text,
  patient_status text,
  referred_by text,
  address text,
  weight numeric,
  bp text,
  bmi text,
  occupation text,
  chief_complaint text,
  hpi text,
  pmh jsonb not null default '[]'::jsonb,
  obgyn jsonb not null default '{}'::jsonb,
  ob_score jsonb not null default '{}'::jsonb,
  family_history jsonb not null default '{}'::jsonb,
  personal_social jsonb not null default '{}'::jsonb,
  obgyn_history text,
  family_social text,
  physical_exam text,
  diagnosis text,
  plan text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  row_version bigint not null default 1
);

create index if not exists patients_name_idx on public.patients (lower(name));
create index if not exists patients_updated_at_idx on public.patients (updated_at);
create index if not exists patients_record_date_idx on public.patients (record_date);

create table if not exists public.visits (
  id text primary key,
  patient_id text not null references public.patients(id) on delete cascade,
  visit_type text not null,
  visit_date date not null,
  patient_snapshot jsonb not null default '{}'::jsonb,
  follow_up_id text,
  status text not null default 'Active',
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  row_version bigint not null default 1
);

create index if not exists visits_patient_date_idx on public.visits (patient_id, visit_date desc);
create index if not exists visits_updated_at_idx on public.visits (updated_at);

create table if not exists public.clinical_documents (
  id text primary key,
  patient_id text not null references public.patients(id) on delete cascade,
  visit_id text references public.visits(id) on delete set null,
  follow_up_id text,
  document_type text not null,
  title text not null default '',
  document_date date,
  data jsonb not null default '{}'::jsonb,
  reviewed_by text,
  reviewed_at timestamptz,
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  row_version bigint not null default 1
);

create index if not exists clinical_documents_patient_idx on public.clinical_documents (patient_id, created_at desc);
create index if not exists clinical_documents_visit_idx on public.clinical_documents (visit_id);
create index if not exists clinical_documents_updated_at_idx on public.clinical_documents (updated_at);

create table if not exists public.appointments (
  id text primary key,
  patient_id text not null references public.patients(id) on delete cascade,
  appointment_date date not null,
  appointment_time time,
  status text not null default 'Scheduled',
  reason text,
  notes text,
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  row_version bigint not null default 1
);

create index if not exists appointments_date_idx on public.appointments (appointment_date, appointment_time);
create index if not exists appointments_patient_idx on public.appointments (patient_id);

create table if not exists public.medications (
  id text primary key,
  generic_name text not null,
  brand_name text,
  strength text,
  dosage_form text,
  route text,
  category text,
  packaging_type text,
  unit text,
  units_per_package integer not null default 1 check (units_per_package > 0),
  manufacturer text,
  default_supplier text,
  barcode text,
  description text,
  default_sig jsonb not null default '[]'::jsonb,
  default_times jsonb not null default '[]'::jsonb,
  storage_instructions text,
  inventory_tracking_enabled boolean not null default false,
  low_stock_threshold numeric not null default 0,
  reorder_quantity numeric not null default 0,
  maximum_stock numeric not null default 0,
  expiry_warning_days integer not null default 90,
  status text not null default 'Active',
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  row_version bigint not null default 1
);

create index if not exists medications_name_idx on public.medications (lower(generic_name), lower(coalesce(brand_name,'')));
create index if not exists medications_updated_at_idx on public.medications (updated_at);

create table if not exists public.medicine_batches (
  id text primary key,
  medicine_id text not null references public.medications(id) on delete restrict,
  batch_number text,
  supplier text,
  invoice_number text,
  purchase_order_number text,
  delivery_date date,
  manufacturing_date date,
  expiration_date date,
  quantity_received numeric not null default 0,
  physical_quantity numeric not null default 0,
  usable_quantity numeric not null default 0,
  quarantined_quantity numeric not null default 0,
  pending_disposal_quantity numeric not null default 0,
  written_off_quantity numeric not null default 0,
  unit_cost numeric not null default 0,
  total_cost numeric not null default 0,
  storage_location text,
  status text not null default 'Active',
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  row_version bigint not null default 1
);

create index if not exists medicine_batches_medicine_idx on public.medicine_batches (medicine_id);
create index if not exists medicine_batches_expiry_idx on public.medicine_batches (expiration_date);

create table if not exists public.physical_count_sessions (
  id text primary key,
  count_title text,
  count_type text,
  scope text,
  count_date date not null,
  start_time timestamptz,
  end_time timestamptz,
  storage_location text,
  lead_auditor text,
  counted_by text,
  verified_by text,
  approved_by text,
  reference_code text,
  blind_count_enabled boolean not null default false,
  status text not null,
  notes text,
  reconciled_at timestamptz,
  reconciled_by text,
  doctor_remarks text,
  correction_status text,
  correction_date timestamptz,
  correction_notes text,
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  row_version bigint not null default 1
);

create index if not exists physical_count_sessions_date_idx on public.physical_count_sessions (count_date desc);

create table if not exists public.physical_count_items (
  id text primary key,
  count_session_id text not null references public.physical_count_sessions(id) on delete cascade,
  medicine_id text not null references public.medications(id) on delete restrict,
  batch_id text,
  system_quantity numeric not null default 0,
  first_physical_count numeric not null default 0,
  recount_quantity numeric,
  final_accepted_count numeric not null default 0,
  difference numeric not null default 0,
  classification text,
  recount_required boolean not null default false,
  verification_status text,
  boxes_counted numeric not null default 0,
  loose_pieces_counted numeric not null default 0,
  units_per_package integer not null default 1,
  notes text,
  record_json jsonb not null default '{}'::jsonb,
  status text not null default 'Active',
  reconciled_at timestamptz,
  reconciled_by text,
  reconciliation_remarks text,
  is_duplicate boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  row_version bigint not null default 1,
  unique (count_session_id, medicine_id)
);

create index if not exists physical_count_items_session_idx on public.physical_count_items (count_session_id);
create index if not exists physical_count_items_medicine_idx on public.physical_count_items (medicine_id);

create table if not exists public.inventory_transactions (
  id text primary key,
  transaction_type text not null,
  transaction_date timestamptz not null default now(),
  medicine_id text not null references public.medications(id) on delete restrict,
  batch_id text references public.medicine_batches(id) on delete set null,
  patient_id text references public.patients(id) on delete set null,
  reference_number text,
  source_session_id text,
  quantity_in numeric not null default 0,
  quantity_out numeric not null default 0,
  physical_stock_effect numeric not null default 0,
  usable_stock_effect numeric not null default 0,
  running_physical_balance numeric,
  running_usable_balance numeric,
  responsible_user text,
  approved_by text,
  reason text,
  status text not null default 'Posted',
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists inventory_transactions_medicine_date_idx on public.inventory_transactions (medicine_id, transaction_date desc);
create unique index if not exists inventory_transactions_session_unique_idx
  on public.inventory_transactions (source_session_id, medicine_id, transaction_type)
  where source_session_id is not null;

create table if not exists public.audit_events (
  id text primary key,
  event_time timestamptz not null default now(),
  user_id text,
  user_name text,
  action text not null,
  record_type text,
  record_id text,
  previous_value jsonb,
  new_value jsonb,
  reason text,
  device_information text,
  status text not null default 'Active'
);

create index if not exists audit_events_record_idx on public.audit_events (record_type, record_id);
create index if not exists audit_events_time_idx on public.audit_events (event_time desc);

create table if not exists public.clinic_settings (
  key text primary key,
  value jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

-- Keep row_version monotonic for change/conflict checks.
create or replace function public.bump_row_version()
returns trigger
language plpgsql
as $$
begin
  new.row_version = coalesce(old.row_version, 0) + 1;
  new.updated_at = now();
  return new;
end;
$$;

do $$
declare
  table_name text;
begin
  foreach table_name in array array[
    'patients','visits','clinical_documents','appointments','medications',
    'medicine_batches','physical_count_sessions','physical_count_items'
  ]
  loop
    execute format('drop trigger if exists %I_row_version on public.%I', table_name, table_name);
    execute format(
      'create trigger %I_row_version before update on public.%I for each row execute function public.bump_row_version()',
      table_name, table_name
    );
  end loop;
end $$;

drop trigger if exists clinic_users_updated_at on public.clinic_users;
create trigger clinic_users_updated_at
before update on public.clinic_users
for each row execute function public.set_updated_at();

drop trigger if exists clinic_settings_updated_at on public.clinic_settings;
create trigger clinic_settings_updated_at
before update on public.clinic_settings
for each row execute function public.set_updated_at();

-- RLS: enabled with no anonymous policies. Add authenticated Doctor/Secretary
-- policies only after Supabase Auth migration and testing.
alter table public.clinic_users enable row level security;
alter table public.patients enable row level security;
alter table public.visits enable row level security;
alter table public.clinical_documents enable row level security;
alter table public.appointments enable row level security;
alter table public.medications enable row level security;
alter table public.medicine_batches enable row level security;
alter table public.physical_count_sessions enable row level security;
alter table public.physical_count_items enable row level security;
alter table public.inventory_transactions enable row level security;
alter table public.audit_events enable row level security;
alter table public.clinic_settings enable row level security;

-- Realtime publication. If a table is already present in the publication,
-- Supabase/PostgreSQL may report that it already exists; that is harmless
-- during manual setup and the duplicate statement can be skipped.
alter publication supabase_realtime add table public.patients;
alter publication supabase_realtime add table public.visits;
alter publication supabase_realtime add table public.clinical_documents;
alter publication supabase_realtime add table public.appointments;
alter publication supabase_realtime add table public.medications;
alter publication supabase_realtime add table public.medicine_batches;
alter publication supabase_realtime add table public.physical_count_sessions;
alter publication supabase_realtime add table public.physical_count_items;
alter publication supabase_realtime add table public.inventory_transactions;

-- Backup seed support for v27 migration
-- Safe to run after database/schema.sql.

alter table public.medications
  add column if not exists source_rx_catalog_id text,
  add column if not exists default_frequency text,
  add column if not exists default_duration text,
  add column if not exists updated_by text;

alter table public.medicine_batches
  add column if not exists package_quantity numeric not null default 0,
  add column if not exists units_per_package integer not null default 1 check (units_per_package > 0);

create table if not exists public.inventory_adjustments (
  id text primary key,
  count_session_id text references public.physical_count_sessions(id) on delete set null,
  medicine_id text not null references public.medications(id) on delete restrict,
  batch_id text references public.medicine_batches(id) on delete set null,
  batch_number text,
  system_quantity numeric not null default 0,
  physical_count numeric not null default 0,
  difference numeric not null default 0,
  adjustment_direction text,
  adjustment_quantity numeric not null default 0,
  adjustment_classification text,
  auditor_name text,
  verified_by text,
  approved_by text,
  audit_reference_code text,
  justification text,
  correction_of_adjustment_id text,
  adjustment_date timestamptz,
  status text not null default 'Active',
  created_by text,
  created_at timestamptz not null default now()
);

create index if not exists inventory_adjustments_medicine_idx
  on public.inventory_adjustments (medicine_id, adjustment_date desc);

create index if not exists inventory_adjustments_session_idx
  on public.inventory_adjustments (count_session_id);

create table if not exists public.migration_imports (
  id uuid primary key default gen_random_uuid(),
  source_name text not null,
  source_version text,
  exported_at timestamptz,
  imported_at timestamptz not null default now(),
  counts jsonb not null default '{}'::jsonb,
  notes text
);

alter table public.inventory_adjustments enable row level security;
alter table public.migration_imports enable row level security;

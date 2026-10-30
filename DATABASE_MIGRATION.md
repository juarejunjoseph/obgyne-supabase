# OB-Gyne Portal — PostgreSQL Migration

Branch: `migration/sql-database-config`  
Migration version: `27.0.0-alpha.1`

## Purpose

This branch begins the migration away from the Google Apps Script + Google Sheets synchronization bridge.

The target architecture is:

```text
Netlify PWA
   |
   | HTTPS / Realtime
   v
Supabase PostgreSQL
   ^
   |
Optional Clinic Wi-Fi Hub
obgyne.local:8787
   |
SQLite edge cache (later phase)
```

Supabase PostgreSQL is the cloud source of truth. The optional clinic hub is a cache/edge service, not a second independent master database.

## What changed in Phase 1

- Removed the Apps Script URL from the Settings UI.
- Retired `appsScriptUrl` and `onlineSync` from persisted Settings.
- Added Supabase PostgreSQL configuration:
  - Cloud provider
  - Supabase Project URL
  - Supabase Publishable / anon key
  - Cloud Database enabled
  - Realtime enabled
  - Changed-records-only sync strategy
- Added optional Local Clinic Hub configuration:
  - Hub URL
  - Enable Local Hub
  - Prefer Local Hub on clinic Wi-Fi
- Added cloud and local-hub connection tests.
- Disabled automatic legacy Apps Script synchronization.
- Disabled destructive legacy Google Sheet reset behavior.
- Added initial PostgreSQL schema under `database/schema.sql`.
- Updated portal/cache version to `27.0.0-alpha.1`.

## Important: not production-ready yet

This branch is a migration branch.

Do not switch the clinic production deployment to this branch until the record-level PostgreSQL sync adapter and data import have been completed and tested.

The current application still creates its existing local pending queue for transactions. Because legacy Apps Script upload is disabled, those queued changes will remain local until the PostgreSQL adapter is implemented.

## Settings configuration

Open:

`Profile / Settings → Database & Sync`

### Cloud Database Provider

Use:

`Supabase PostgreSQL`

### Supabase Project URL

Example:

`https://YOUR_PROJECT.supabase.co`

### Supabase Publishable / anon Key

Use only the browser-safe public key from the Supabase project.

Do **not** use:

- PostgreSQL database password
- `sb_secret_*` key
- service-role key
- backend administrative secret

### Realtime Updates

Keep enabled for the Doctor MacBook ↔ Secretary PC workflow.

Realtime is used as a change notification. The application should still fetch the authoritative changed row after receiving an event.

### Sync Strategy

Use:

`Changed records only`

The new system should never download the complete patient/chart/inventory database on every sync.

## Optional Local Clinic Hub

Recommended future address:

`http://obgyne.local:8787`

The web app should check this known service. It should not scan the clinic network.

Future hub responsibilities:

- Local SQLite cache
- Local API
- Local outbox
- Incremental cloud synchronization
- Fast Doctor-to-Secretary transfer while both are on clinic Wi-Fi
- Cloud fallback when the local hub is unavailable

## SQL design

The initial schema includes:

- `clinic_users`
- `patients`
- `visits`
- `clinical_documents`
- `appointments`
- `medications`
- `medicine_batches`
- `physical_count_sessions`
- `physical_count_items`
- `inventory_transactions`
- `audit_events`
- `clinic_settings`

Existing application IDs remain text IDs so the current records can be migrated without changing their identity.

## Security

Row Level Security is enabled by the schema.

No permissive anonymous clinical-data policies are created in Phase 1.

Before production data access is enabled:

1. Migrate Doctor and Secretary accounts to Supabase Auth.
2. Link authenticated users to `clinic_users.auth_user_id`.
3. Create role-based RLS policies.
4. Test Doctor and Secretary permissions.
5. Never place a service-role key in Netlify/browser code.

## Next implementation phases

### Phase 2 — Data importer

Create an importer for the existing portal backup JSON:

- patients → `patients`
- Initial/follow-up containers → `visits`
- chart records → `clinical_documents`
- appointments → `appointments`
- medicine library → `medications`
- batches → `medicine_batches`
- Physical Count sessions/items → corresponding SQL tables
- important inventory ledger/audit events → SQL

Do not migrate temporary sync metadata as clinical/business data.

### Phase 3 — Record-level data adapter

Replace local Apps Script calls with a PostgreSQL data adapter.

Required operations:

- fetch patient list summary
- fetch one patient
- fetch visits for one patient
- fetch documents for one visit
- upsert one changed patient
- upsert one changed visit/document
- fetch changed records since last sync
- upsert inventory transaction
- upsert Physical Count session/items
- handle deletes with tombstone/deleted_at where auditability requires it

### Phase 4 — Realtime

Subscribe to important changed tables.

Doctor saves:
- patient
- visit
- clinical document
- appointment

Secretary receives notification and fetches only that changed row.

### Phase 5 — Local IndexedDB optimization

Keep locally only:

- patient index/cache
- recently opened patient records
- recently opened clinical documents
- medicine master/cache
- current inventory summary
- pending unsynchronized writes
- last synchronization cursor/version

Do not keep unlimited:

- completed sync history
- status logs
- login UI logs
- repeated report-generation UI events
- duplicate cloud snapshots

### Phase 6 — Optional clinic hub

Create a small local Node.js service + SQLite database.

Health endpoint:

`GET http://obgyne.local:8787/health`

The PWA can prefer the local hub when reachable and fall back to Supabase when it is unavailable.

## Migration safety rule

Until Phase 2/3 are complete:

- keep the current production branch unchanged
- continue creating backups
- do not delete the Apps Script/Google Sheets production database
- test SQL migration with copied data first

Only cut over after Doctor and Secretary workflows have passed side-by-side testing.

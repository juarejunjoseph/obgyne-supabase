# Seed Supabase from an OB-Gyne Portal Backup

This importer migrates a downloaded portal backup JSON into the Supabase PostgreSQL schema.

## Safety rules

- Keep the backup JSON **out of Git**. The repository `.gitignore` already excludes `obgyne-backup-*.json`.
- Use a **rotated/current** database password.
- Prefer a GitHub Codespaces secret named `DATABASE_URL`.
- Do not put the PostgreSQL connection string in browser code or Netlify frontend JavaScript.
- The importer defaults to a **dry run** and writes nothing unless `--apply` is supplied.

## Recommended source

Use the newest downloaded system backup as the primary migration source.

The importer intentionally does not migrate:

- the old plaintext Settings password
- the Apps Script URL
- `onlineSync`
- per-record `syncStatus` / `syncedAt` flags as business data
- duplicate Physical Count rows

The old Google Sheet should be kept temporarily as a reconciliation/fallback source until the migration has been verified.

## 1. Put the backup in the Codespace

Example:

```text
/workspaces/obgyne-supabase/obgyne-backup-2026-10-30(1).json
```

Do not run `git add` on the backup.

## 2. Configure the database connection

Preferred: create a Codespaces secret named:

```text
DATABASE_URL
```

Its value is the PostgreSQL connection string from Supabase **Connect** using your current rotated password.

If the direct connection cannot be reached from the Codespace, use the Supabase Session Pooler connection string instead.

For a temporary local Codespace test, a `.env` file is also supported:

```env
DATABASE_URL="postgresql://..."
```

`.env` is gitignored.

## 3. Install the importer dependencies

```bash
npm install
```

## 4. Dry-run the backup first

```bash
npm run seed:backup -- "./obgyne-backup-2026-10-30(1).json"
```

This prints migration counts and makes **no database changes**.

Review the counts before continuing.

## 5. Apply the import

```bash
npm run seed:backup -- "./obgyne-backup-2026-10-30(1).json" --apply
```

The importer uses a PostgreSQL transaction. If an import step fails, the transaction is rolled back.

It also automatically applies:

```text
database/migrations/002_backup_seed_support.sql
```

before inserting data.

## Data mapping

- `patients` → `patients`
- Initial Visit + Follow-up containers → `visits`
- Other chart records → `clinical_documents`
- `MedicationLibrary` → `medications`
- `MedicineBatches` → `medicine_batches`
- `PhysicalCountSessions` → `physical_count_sessions`
- canonical `PhysicalCountItems` → `physical_count_items`
- `MedicineAdjustments` → `inventory_adjustments`
- `MedicineLedger` → `inventory_transactions`
- `InventoryAuditLog` → `audit_events`
- safe user profile data → `clinic_users`
- doctor/inventory settings → `clinic_settings`

## Physical Count duplicate protection

The historical backup may contain several rows for one:

```text
Count Session + Medicine
```

The importer writes only **one canonical row** for each pair.

Selection priority:

1. an explicitly marked non-duplicate row
2. otherwise the latest non-duplicate candidate
3. otherwise the latest row

This avoids migrating the old duplicate Physical Count posting problem into SQL.

## Appointments

The current backup format does not contain a top-level appointment collection.

The importer therefore does **not fabricate appointment rows**.

If appointment data exists in the old Google Sheet but not in the backup, reconcile/import it separately after the backup seed.

## After import

Verify in Supabase Table Editor:

- patients
- visits
- clinical_documents
- medications
- medicine_batches
- physical_count_sessions
- physical_count_items
- inventory_adjustments
- inventory_transactions
- audit_events
- clinic_users

Also inspect `migration_imports`; it stores the backup source name, version, export timestamp, and imported counts.

Do not delete the old Google Sheet yet. Keep it until patient/chart/inventory counts and representative records have been compared successfully.

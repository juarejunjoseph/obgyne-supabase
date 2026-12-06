# Supabase Test Deployment

This repository is the safe SQL-migration copy of the OB-Gyne Patient Management Portal.

## Important

Do not upload real patient data until authentication, Row Level Security policies, and the new record-level sync adapter have been completed and tested.

The current migration build can save/test the Supabase connection settings, but the full patient/inventory PostgreSQL adapter is still under development.

## 1. Create the Supabase project

1. Sign in to Supabase.
2. Create a new project.
3. Suggested name: `obgyne-portal-test`.
4. Choose the region closest to the clinic.
5. Generate a strong database password and store it in your password manager.
6. Do not place that database password in this GitHub repository or in the Netlify frontend.

## 2. Create the database schema

In the Supabase Dashboard:

1. Open **SQL Editor**.
2. Create a new query.
3. Open `database/schema.sql` from this repository.
4. Paste the SQL into the editor.
5. Run the query.
6. Confirm the tables were created in **Table Editor**.

Expected core tables:

- clinic_users
- patients
- visits
- clinical_documents
- appointments
- medications
- medicine_batches
- physical_count_sessions
- physical_count_items
- inventory_transactions
- audit_events
- clinic_settings

Row Level Security is enabled. The schema intentionally does not create open anonymous access to clinical data.

## 3. Get the browser-safe connection values

Use the project **Connect** dialog or **Settings → API Keys**.

Copy only:

- Project URL: `https://YOUR_PROJECT.supabase.co`
- Publishable key: `sb_publishable_...`

Do not put these in the browser:

- database password
- `sb_secret_...`
- legacy service-role key

The publishable key is safe to ship to the browser only when Row Level Security is correctly configured.

## 4. Deploy the frontend to Netlify

In Netlify:

1. Select **Add new project**.
2. Select **Import an existing project**.
3. Choose GitHub.
4. Select `juarejunjoseph/obgyne-supabase`.
5. Branch: `main`.
6. This is a static site; use the repository's existing Netlify configuration.
7. Publish the site.

Every later push to `main` will trigger a new Netlify deployment.

## 5. Configure the migration build

Open the new Netlify test site.

Go to:

`Profile / Settings → Database & Sync`

Enter:

- Cloud Database Provider: Supabase PostgreSQL
- Supabase Project URL
- Supabase Publishable key
- Enable Cloud Database: ON
- Enable Realtime Updates: ON
- Sync Strategy: Changed records only

Keep **Local Clinic Hub** OFF for the first cloud test.

Select **Save Database Configuration** and then **Test Cloud Database**.

## 6. What this test proves

A successful connection test proves:

- the Netlify-hosted browser can reach Supabase
- the Project URL is correct
- the publishable key is accepted

It does not yet mean clinical records are syncing to PostgreSQL.

The next implementation phase will replace the old Apps Script transaction handling with record-level Supabase operations.

## 7. Local Clinic Hub - later phase

After the cloud SQL workflow is stable, the optional clinic LAN hub can be added at:

`http://obgyne.local:8787`

Planned responsibilities:

- local SQLite cache
- local outbox
- fast Doctor-to-Secretary LAN updates
- incremental synchronization to Supabase
- automatic cloud fallback when the hub is unavailable

Do not enable Local Clinic Hub until that service has been implemented.

## Security checklist

- [ ] New Netlify test site is separate from production.
- [ ] Old Google Sheets/Apps Script production database has not been deleted.
- [ ] No patient backup JSON is committed to GitHub.
- [ ] No database password is committed to GitHub.
- [ ] No Supabase secret/service-role key is committed to GitHub.
- [ ] RLS remains enabled.
- [ ] Test data only is used until Supabase Auth/RLS policies are completed.

## 8. Website Booking Integration Migration (`003_online_website_booking.sql`)

To share appointments and clinic announcements with `OB-GYNE-WEBSITE` and the Local Server Control Center:

1. Open Supabase Dashboard → **SQL Editor**.
2. Run `database/migrations/003_online_website_booking.sql` (non-destructive, idempotent).
3. Ensure server-side environment variables are set only in server/Netlify settings (never in browser JS):
   - `SUPABASE_URL`
   - `SUPABASE_SERVICE_ROLE_KEY`
4. Online bookings from the public website are stored directly in `public.appointments` (status `Online Booked`) alongside a linked `public.patients` record and displayed automatically in **Today's Patients** and **Appointments**.

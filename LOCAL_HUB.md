# Clinic Local Hub

The Clinic Local Hub lets the Doctor's MacBook and the Secretary's PC use the same portal over the clinic Wi-Fi, even if internet access becomes temporarily unavailable.

## What it does

- Serves the OB-Gyne portal on the clinic LAN at port 8787.
- Provides the same sync endpoints used by the portal.
- Keeps a local cached copy of the latest Supabase snapshot.
- Keeps an on-disk local queue when Supabase is temporarily unreachable.
- Applies patient/chart/appointment changes to the local cache immediately so another clinic device can see them.
- Automatically retries queued changes and refreshes from Supabase every 15 seconds when internet returns.

Supabase remains the cloud source of truth.

## One-time setup on the clinic host computer

Choose one computer that stays on while the clinic is operating. This can be the Secretary PC or another clinic computer.

1. Clone or update this repository.
2. Install dependencies:

```bash
npm install
```

3. Create a local `.env` file in the project root:

```env
IMPORT_ADMIN_TOKEN=THE_SAME_IMPORT_ADMIN_TOKEN_USED_IN_NETLIFY
NETLIFY_ORIGIN=https://obgyne-patient-portalv2.netlify.app
LOCAL_HUB_PORT=8787
LOCAL_HUB_HOST=0.0.0.0
```

Do not commit the `.env` file.

4. Start the Local Hub:

```bash
npm run local-hub
```

The terminal will show:

```text
OB-Gyne Clinic Local Hub
Listening on http://0.0.0.0:8787
Open from this computer: http://localhost:8787
Other clinic devices: use this computer's LAN IP, e.g. http://192.168.1.20:8787
```

## Find the clinic host IP address

### Windows

```powershell
ipconfig
```

Look for the active Wi-Fi adapter's IPv4 Address, for example:

```text
192.168.1.20
```

### macOS

```bash
ipconfig getifaddr en0
```

If Wi-Fi uses a different interface, use:

```bash
ifconfig
```

## Open the local portal

If the clinic host IP is `192.168.1.20`, both devices should open:

```text
http://192.168.1.20:8787
```

Use this local address during clinic operations when you want MacBook-to-PC LAN sharing.

## Portal Settings

In Profile / Settings → Database & Sync:

- Enable Local Clinic Hub
- Prefer Local Hub on Clinic Wi-Fi
- Set Local Clinic Hub URL to the clinic host address, for example:

```text
http://192.168.1.20:8787
```

Then open the Local Portal and use **Test Local Hub**.

Do not expect the HTTPS Netlify portal to reliably fetch an HTTP LAN address; modern browsers may block that as mixed content. Open the local portal directly instead.

## Offline behavior

When Supabase is reachable:

```text
Doctor/Secretary → Local Hub → Supabase
```

If internet fails:

```text
Doctor/Secretary → Local Hub cache + local queue
```

When internet returns:

```text
Local Hub queue → Supabase
Supabase snapshot → Local Hub cache
```

The Local Hub runtime data is stored in:

```text
local-hub-data/
```

This directory is excluded from Git and must never be committed.

## Important

The current Local Hub cache applies shared patient, clinical chart/document, and appointment changes immediately. Other modules continue to use the same portal cache and Supabase migration path while their record-level LAN routing is completed.

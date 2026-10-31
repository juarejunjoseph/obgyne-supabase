const CLOUD_DATABASE_CONFIG_VERSION = '27.0.0-alpha.28';

function getCloudProvider() {
  return String((getSettings().cloudProvider || 'supabase')).trim().toLowerCase();
}

function getDatabaseConfig() {
  const s = getSettings();
  return {
    provider: String(s.cloudProvider || 'supabase').trim().toLowerCase(),
    enabled: s.cloudDatabaseEnabled === true,
    projectUrl: String(s.supabaseUrl || '').trim().replace(/\/+$/, ''),
    publicKey: String(s.supabaseAnonKey || '').trim(),
    realtimeEnabled: s.realtimeEnabled !== false,
    syncMode: String(s.syncMode || 'changes-only').trim(),
    localHubEnabled: s.localHubEnabled === true,
    localHubUrl: String(s.localHubUrl || 'http://obgyne.local:8787').trim().replace(/\/+$/, ''),
    preferLocalHub: s.preferLocalHub !== false
  };
}

function validateSupabaseConfig(config = getDatabaseConfig()) {
  if (config.provider !== 'supabase') {
    throw new Error('This migration build currently supports Supabase PostgreSQL.');
  }

  if (!config.projectUrl) {
    throw new Error('Supabase Project URL is required.');
  }

  let parsed;
  try {
    parsed = new URL(config.projectUrl);
  } catch (error) {
    throw new Error('Supabase Project URL is invalid.');
  }

  if (parsed.protocol !== 'https:') {
    throw new Error('Supabase Project URL must use HTTPS.');
  }

  if (!config.publicKey) {
    throw new Error('Supabase Publishable / anon key is required.');
  }

  if (/^sb_secret_/i.test(config.publicKey) || /service[_-]?role/i.test(config.publicKey)) {
    throw new Error('Do not place a Supabase secret/service-role key in the browser. Use only the public publishable/anon key.');
  }

  return config;
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 10000) {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, Object.assign({}, options, { signal: controller.signal }));
  } finally {
    window.clearTimeout(timer);
  }
}

async function testDatabaseConnection(showAlert = true) {
  try {
    const config = validateSupabaseConfig();
    const response = await fetchWithTimeout(
      config.projectUrl + '/rest/v1/patients?select=id&limit=1',
      {
        method: 'GET',
        cache: 'no-store',
        headers: {
          apikey: config.publicKey,
          Accept: 'application/json'
        }
      },
      12000
    );

    if (!response.ok) {
      const message = await response.text().catch(() => '');
      throw new Error('Supabase responded with HTTP ' + response.status + (message ? ': ' + message.slice(0, 180) : '.'));
    }

    if (showAlert) {
      alert('Cloud database connection successful. Supabase PostgreSQL is reachable.');
    }

    return { success: true, provider: 'supabase', status: response.status };
  } catch (error) {
    console.error('Cloud database connection failed:', error);
    let message = error && error.message ? error.message : 'Unknown error';
    if (message === 'Failed to fetch' || error instanceof TypeError) {
      message = 'Browser could not reach Supabase. Check the Netlify Content-Security-Policy, the Project URL, internet/DNS access, and then redeploy the latest main branch.';
    }
    if (showAlert) alert('Cloud database connection failed: ' + message);
    throw error;
  }
}

function validateLocalHubUrl(value) {
  const raw = String(value || '').trim().replace(/\/+$/, '');
  if (!raw) throw new Error('Local Clinic Hub URL is required when the local hub is enabled.');

  let parsed;
  try {
    parsed = new URL(raw);
  } catch (error) {
    throw new Error('Local Clinic Hub URL is invalid.');
  }

  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error('Local Clinic Hub URL must use HTTP or HTTPS.');
  }

  return raw;
}

async function testLocalHubConnection(showAlert = true) {
  try {
    const config = getDatabaseConfig();
    const hubUrl = validateLocalHubUrl(config.localHubUrl);
    const currentIsHttps = window.location.protocol === 'https:';
    const hubIsHttp = /^http:\/\//i.test(hubUrl);
    const sameHubOrigin = window.location.origin === hubUrl;

    if (currentIsHttps && hubIsHttp && !sameHubOrigin) {
      const message = 'The Netlify portal uses HTTPS, so the browser may block a direct HTTP clinic-LAN test. Open the Local Portal first at ' + hubUrl + ' and run Test Local Hub there.';
      if (showAlert) alert(message);
      return { success: false, mixedContent: true, url: hubUrl, message };
    }

    const healthUrl = sameHubOrigin ? '/health' : hubUrl + '/health';
    const response = await fetchWithTimeout(
      healthUrl,
      { method: 'GET', cache: 'no-store', headers: { Accept: 'application/json' } },
      5000
    );

    if (!response.ok) throw new Error('Local hub responded with HTTP ' + response.status + '.');

    let details = {};
    try { details = await response.json(); } catch (error) {}

    if (showAlert) {
      alert(
        'Local Clinic Hub connection successful.\n\n' +
        'Cached patients: ' + (details.cachedPatients ?? '-') + '\n' +
        'Cached charts: ' + (details.cachedCharts ?? '-') + '\n' +
        'Local pending queue: ' + (details.queue ?? 0)
      );
    }
    return { success: true, url: hubUrl, details };
  } catch (error) {
    console.warn('Local Clinic Hub connection failed:', error);
    let message = error && error.message ? error.message : 'Unknown error';
    if (message === 'Failed to fetch' || error instanceof TypeError) {
      message = 'No Local Hub service was reached. Start it on the clinic host computer with "npm run local-hub", then open the portal using that computer\'s clinic-Wi-Fi IP address on port 8787.';
    }
    if (showAlert) alert('Local Clinic Hub connection failed: ' + message);
    throw error;
  }
}

function openLocalHubPortal() {
  try {
    const hubUrl = validateLocalHubUrl(getDatabaseConfig().localHubUrl);
    window.open(hubUrl, '_blank', 'noopener');
  } catch (error) {
    alert(error.message || 'Local Clinic Hub URL is invalid.');
  }
}

async function detectPreferredDataTransport() {
  const config = getDatabaseConfig();

  if (config.localHubEnabled && config.preferLocalHub) {
    try {
      await testLocalHubConnection(false);
      return { type: 'local-hub', baseUrl: config.localHubUrl };
    } catch (error) {
      console.info('Local Clinic Hub unavailable; cloud database will be used when configured.');
    }
  }

  if (config.enabled) {
    validateSupabaseConfig(config);
    return { type: 'supabase', baseUrl: config.projectUrl };
  }

  return { type: 'local-only', baseUrl: '' };
}

function databaseMigrationNotice() {
  return 'SQL migration configuration is active. Record-by-record PostgreSQL sync will be enabled after the database schema/import step.';
}

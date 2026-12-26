/**
 * @file env-validator.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description CLI config validator — checks environment, file configs, and DB for
 *   errors, warnings, and info. Usage: aimeat validate (or aimeat check).
 *   Exit 0 = pass (warnings/info only), Exit 1 = errors found.
 * @version-history v1.7.1 -- 2026-12-26 -- The example admin password is named as insecure: its entry in
 *   the list had capitals and never matched (security review portion 76).
 *   v1.7.0 -- 2026-12-23 -- A switch is read as the start reads it (True, 1, yes, on; False,
 *   0, no, off), an empty one is no error, and another text is named (security review portion 45, F-ee597c8be2).
 *   v1.6.1 -- 2026-12-23 -- The refused value of a secret setting in the config file is not
 *   shown (security review portion 45).
 *   v1.6.1 -- 2026-12-22 -- A list whose valid part the start keeps says so (config/start-check.ts).
 *   v1.6.0 -- 2026-12-09 -- The mail transport: AIMEAT_EMAIL_TRANSPORT smtp or graph; with
 *   graph, the tenant, the client id, the mailbox and a secret or certificate are errors when missing, a
 *   From address other than the mailbox is a warning (it needs Send As), and the SMTP checks are skipped.
 *   v1.5.0 -- 2026-11-05 -- The second data key: AIMEAT_ENCRYPTION_KEY_1 must be 64 hex
 *   characters, AIMEAT_ENCRYPTION_KEY_CURRENT 0 or 1, and 1 only with the second key set; the second key
 *   counts as a data key for two-step sign-in (codebase analysis 2026-11-03, decision 4a of 2026-11-05).
 *   v1.4.1 -- 2026-11-01 -- The two-step sign-in key is an error only when neither it nor
 *   AIMEAT_ENCRYPTION_KEY is set, as the runtime reads them since 2026-10-09; the message no longer says
 *   the secrets are stored unencrypted, which stopped being true that day (IT adoption review).
 *   v1.4.0 — 2026-10-16 — Names every value the start sets aside and runs the default
 *   for (config-start-check.ts), as an error, and a fixed-set word in another case as a warning; says
 *   which ones still stop the start (Jouni, decision 2026-10-16).
 *   v1.3.1 — 2026-10-16 — AIMEAT_NODE_TYPE takes personal, as the loader does (QA audit D8-02).
 *   v1.3.0 — 2026-08-08 — Validate the Code of Practice signature
 *   (AIMEAT_AI_COP_SECTIONS / _SIGNED_ON): unknown sections, a missing or malformed
 *   date, and Section 1 signed by a node that does not run the models;
 *   v1.2.0 — 2026-08-01 — Validate AIMEAT_AI_LABEL_PUBLIC + the AI
 *   market-surveillance authority (TARGET-058 Phase 3);
 *   v1.1.0 — 2026-08-01 — Validate AIMEAT_AI_PROVENANCE + _DETAIL (TARGET-058);
 *   v1.0.1 — 2026-06-20 — Validate App Origin Isolation (H-2):
 *   AIMEAT_APP_ORIGIN_ENABLED must be true/false; if true, AIMEAT_APP_HOST required.
 */

import { ALL_CONFIG_MAP, CONFIG_FIELDS, parseConfigValue } from '../services/config/schema.js';
import { HIDDEN_VALUE, REFUSE_ON_INVALID, dropEmptySettings, normaliseFixedSetSettings, normaliseSwitchSettings, startSettingProblems } from '../config/start-check.js';
import { isSecretField } from '../services/config/sealing.js';
import { loadFileSource } from '../services/config/loader.js';
import { logger } from '../utils/logger.js';

interface ValidationResult {
  level: 'error' | 'warning' | 'info';
  variable: string;
  message: string;
}

const WEAK_PASSWORDS = [
  'password', 'admin', 'testadminpw123', '123456', 'letmein', 'qwerty',
  'abc123', 'testadminpw123!', 'secret', 'test', 'demo',
];

export function validateEnv(): ValidationResult[] {
  const results: ValidationResult[] = [];
  // The checks below compare a switch with one exact word, so they read it as the start does.
  const env: NodeJS.ProcessEnv = { ...process.env };
  normaliseSwitchSettings(env);

  // ── Dev Mode ──
  if (env.AIMEAT_DEV_MODE === 'true') {
    results.push({ level: 'warning', variable: 'AIMEAT_DEV_MODE', message: 'Dev mode is enabled. This relaxes security checks and should never be used in production.' });
  }

  // ── Port ──
  const portRaw = env.AIMEAT_PORT;
  if (portRaw !== undefined) {
    const port = parseInt(portRaw, 10);
    if (isNaN(port) || port < 1 || port > 65535) {
      results.push({ level: 'error', variable: 'AIMEAT_PORT', message: `Invalid port "${portRaw}". Must be 1-65535.` });
    } else if (port < 1024) {
      results.push({ level: 'warning', variable: 'AIMEAT_PORT', message: `Privileged port ${port} requires root/admin privileges.` });
    }
  } else {
    results.push({ level: 'info', variable: 'AIMEAT_PORT', message: 'Not set. Default: 40050' });
  }

  // ── Node ID ──
  const nodeId = env.AIMEAT_NODE_ID;
  if (nodeId) {
    if (nodeId === 'aimeat-local-001-dev') {
      results.push({ level: 'warning', variable: 'AIMEAT_NODE_ID', message: 'Using default node ID. Set a unique ID for production.' });
    }
  } else {
    results.push({ level: 'info', variable: 'AIMEAT_NODE_ID', message: 'Not set. Default: aimeat-local-001-dev' });
  }

  // ── Node Type ──
  const nodeType = env.AIMEAT_NODE_TYPE;
  if (nodeType !== undefined && !['full', 'relay', 'mirror', 'personal'].includes(nodeType)) {
    results.push({ level: 'error', variable: 'AIMEAT_NODE_TYPE', message: `Invalid node type "${nodeType}". Must be "full", "relay", "mirror", or "personal".` });
  } else if (!nodeType) {
    results.push({ level: 'info', variable: 'AIMEAT_NODE_TYPE', message: 'Not set. Default: full' });
  }

  // ── Base URL ──
  const baseUrl = env.AIMEAT_BASE_URL;
  if (baseUrl) {
    try {
      const u = new URL(baseUrl);
      if (u.protocol === 'http:' && !['localhost', '127.0.0.1', '::1'].includes(u.hostname)) {
        results.push({ level: 'warning', variable: 'AIMEAT_BASE_URL', message: 'HTTP on a public address. Use HTTPS in production.' });
      }
    // eslint-disable-next-line aimeat/no-silent-catch -- the exception IS the answer here: the input is not of that shape
    } catch {
      results.push({ level: 'error', variable: 'AIMEAT_BASE_URL', message: `Invalid URL format: "${baseUrl}"` });
    }
  } else {
    results.push({ level: 'info', variable: 'AIMEAT_BASE_URL', message: 'Not set. Default: http://localhost:<port>' });
  }

  // ── Storage Provider ── ('postgres' / 'postgresql' are accepted as aliases for 'postgres-kysely')
  const storageProvider = (env.AIMEAT_STORAGE === 'postgres' || env.AIMEAT_STORAGE === 'postgresql')
    ? 'postgres-kysely' : env.AIMEAT_STORAGE;
  if (storageProvider === 'mongodb') {
    results.push({ level: 'error', variable: 'AIMEAT_STORAGE', message: 'The MongoDB backend has been removed. Use postgres-kysely (production) or sqlite; migrate data with the last release that ships migrate:to-postgres-kysely.' });
  } else if (storageProvider && !['memory', 'sqlite', 'postgres-kysely'].includes(storageProvider)) {
    results.push({ level: 'error', variable: 'AIMEAT_STORAGE', message: `Invalid value "${env.AIMEAT_STORAGE}". Must be one of: memory, sqlite, postgres-kysely` });
  } else if (storageProvider === 'memory') {
    results.push({ level: 'warning', variable: 'AIMEAT_STORAGE', message: 'Using in-memory storage — all data will be lost on restart. Use sqlite or postgres-kysely for production.' });
  } else if (!storageProvider) {
    results.push({ level: 'warning', variable: 'AIMEAT_STORAGE', message: 'Not set. Defaults to memory — all data will be lost on restart. Set AIMEAT_STORAGE=sqlite for persistence.' });
  }

  if (storageProvider === 'sqlite') {
    const sqlitePath = env.AIMEAT_SQLITE_PATH ?? './data/aimeat.db';
    results.push({ level: 'info', variable: 'AIMEAT_SQLITE_PATH', message: `Database file: ${sqlitePath}` });
  }

  // ── Database URL ──
  const dbUrl = env.DATABASE_URL;
  if (storageProvider === 'postgres-kysely' && !dbUrl) {
    results.push({ level: 'error', variable: 'DATABASE_URL', message: `Required when AIMEAT_STORAGE=${storageProvider}` });
  } else if (!storageProvider && !dbUrl) {
    results.push({ level: 'warning', variable: 'DATABASE_URL', message: 'Not set. Using in-memory storage — data will not persist across restarts.' });
  } else if (dbUrl) {
    try {
      new URL(dbUrl);
    // eslint-disable-next-line aimeat/no-silent-catch -- the exception IS the answer here: the input is not of that shape
    } catch {
      results.push({ level: 'error', variable: 'DATABASE_URL', message: `Invalid URL format: "${dbUrl.replace(/\/\/.*@/, '//<credentials>@')}"` });
    }
  }

  // ── Admin Password ──
  const adminPw = env.AIMEAT_ADMIN_PASSWORD;
  if (adminPw) {
    if (adminPw.length < 8) {
      results.push({ level: 'warning', variable: 'AIMEAT_ADMIN_PASSWORD', message: `Short password (${adminPw.length} chars). Minimum 8 recommended.` });
    }
    if (WEAK_PASSWORDS.includes(adminPw.toLowerCase())) {
      results.push({ level: 'warning', variable: 'AIMEAT_ADMIN_PASSWORD', message: 'Insecure password detected. Use a strong, unique password.' });
    }
  } else {
    results.push({ level: 'info', variable: 'AIMEAT_ADMIN_PASSWORD', message: 'Not set. A random password will be generated at startup.' });
  }

  // ── CORS ──
  const corsOrigins = env.AIMEAT_CORS_ALLOWED_ORIGINS;
  if (corsOrigins && corsOrigins !== '*') {
    const origins = corsOrigins.split(',').map(s => s.trim()).filter(Boolean);
    for (const origin of origins) {
      if (origin !== '*' && !origin.startsWith('https://') && !origin.startsWith('http://')) {
        results.push({ level: 'warning', variable: 'AIMEAT_CORS_ALLOWED_ORIGINS', message: `Origin "${origin}" doesn't look like a URL. Expected format: https://example.com` });
      }
    }
    if (origins.length === 0) {
      results.push({ level: 'warning', variable: 'AIMEAT_CORS_ALLOWED_ORIGINS', message: 'Empty value. This will block all cross-origin browser requests. Use * to allow all.' });
    }
  }

  // ── Numeric fields ──
  const numericFields: Array<{ key: string; name: string; defaultVal: string; min?: number; max?: number }> = [
    { key: 'AIMEAT_JWT_TTL', name: 'JWT TTL', defaultVal: '3600', min: 60 },
    { key: 'AIMEAT_ACCESS_TTL', name: 'Owner access token TTL', defaultVal: '900', min: 60 },
    { key: 'AIMEAT_REFRESH_IDLE_DAYS', name: 'Refresh idle window (days)', defaultVal: '30', min: 1 },
    { key: 'AIMEAT_REFRESH_ABSOLUTE_DAYS', name: 'Refresh absolute cap (days)', defaultVal: '90', min: 1 },
    { key: 'AIMEAT_REFRESH_GRACE_MS', name: 'Refresh rotation grace (ms)', defaultVal: '60000', min: 0 },
    { key: 'AIMEAT_WELCOME_BONUS', name: 'Welcome Bonus', defaultVal: '100', min: 0 },
    { key: 'AIMEAT_DAILY_ALLOWANCE', name: 'Daily Allowance', defaultVal: '50', min: 0 },
    { key: 'AIMEAT_DAILY_ALLOWANCE_CAP', name: 'Daily Allowance Cap', defaultVal: '500', min: 0 },
    { key: 'AIMEAT_MAX_RELAY_HOPS', name: 'Max Relay Hops', defaultVal: '3', min: 1, max: 10 },
    { key: 'AIMEAT_MEMORY_QUOTA_MB', name: 'Memory Quota MB', defaultVal: '10', min: 1 },
    { key: 'AIMEAT_STORAGE_QUOTA_MB', name: 'Storage Quota MB', defaultVal: '100', min: 1 },
    { key: 'AIMEAT_SITE_MAX_TEMPLATE_SIZE_KB', name: 'Site Max Template Size KB', defaultVal: '512', min: 1 },
    { key: 'AIMEAT_SITE_CACHE_TTL_SECONDS', name: 'Site Cache TTL Seconds', defaultVal: '60', min: 0 },
    { key: 'AIMEAT_PUSH_COOLDOWN_MIN', name: 'Push Cooldown', defaultVal: '5', min: 1, max: 1440 },
    { key: 'AIMEAT_PUSH_MAX_SUBSCRIPTIONS_PER_NODE', name: 'Push Max Subscriptions', defaultVal: '5', min: 1, max: 100 },
    { key: 'AIMEAT_PUSH_MAX_FAILURES', name: 'Push Max Failures', defaultVal: '3', min: 1, max: 50 },
    { key: 'AIMEAT_EMAIL_RATE_LIMIT_MIN', name: 'Email Rate Limit', defaultVal: '30', min: 1, max: 1440 },
    { key: 'AIMEAT_MAX_EXTENSIONS_PER_OWNER', name: 'Max Extensions Per Owner', defaultVal: '10', min: 1, max: 100 },
  ];

  for (const field of numericFields) {
    const raw = env[field.key];
    if (raw !== undefined) {
      const val = parseInt(raw, 10);
      if (isNaN(val)) {
        results.push({ level: 'error', variable: field.key, message: `Non-numeric value "${raw}" for ${field.name}.` });
      } else {
        if (field.min !== undefined && val < field.min) {
          results.push({ level: 'error', variable: field.key, message: `${field.name} value ${val} is below minimum ${field.min}.` });
        }
        if (field.max !== undefined && val > field.max) {
          results.push({ level: 'error', variable: field.key, message: `${field.name} value ${val} exceeds maximum ${field.max}.` });
        }
      }
    } else {
      results.push({ level: 'info', variable: field.key, message: `Not set. Default: ${field.defaultVal}` });
    }
  }

  // ── Burn Rate ──
  const burnRateRaw = env.AIMEAT_BURN_RATE;
  if (burnRateRaw !== undefined) {
    const br = parseFloat(burnRateRaw);
    if (isNaN(br)) {
      results.push({ level: 'error', variable: 'AIMEAT_BURN_RATE', message: `Non-numeric value "${burnRateRaw}".` });
    } else if (br < 0 || br > 1) {
      results.push({ level: 'error', variable: 'AIMEAT_BURN_RATE', message: `Burn rate ${br} is outside valid range 0-1.` });
    }
  } else {
    results.push({ level: 'info', variable: 'AIMEAT_BURN_RATE', message: 'Not set. Default: 0.10' });
  }

  // ── Marketplace fee policy (TARGET-033) ──
  const feeMode = env.AIMEAT_MARKETPLACE_FEE_MODE;
  if (feeMode !== undefined && feeMode !== 'operator' && feeMode !== 'burn') {
    results.push({ level: 'error', variable: 'AIMEAT_MARKETPLACE_FEE_MODE', message: `Invalid value "${feeMode}". Use "operator" or "burn".` });
  }
  const commerceFee = env.AIMEAT_COMMERCE_FEE_PERCENT;
  if (commerceFee !== undefined && commerceFee !== '') {
    const cf = parseInt(commerceFee, 10);
    if (isNaN(cf)) {
      results.push({ level: 'error', variable: 'AIMEAT_COMMERCE_FEE_PERCENT', message: `Non-numeric value "${commerceFee}".` });
    } else if (cf < 0 || cf > 50) {
      results.push({ level: 'error', variable: 'AIMEAT_COMMERCE_FEE_PERCENT', message: `Fee percent ${cf} is outside valid range 0-50.` });
    }
  }
  const commerceTtl = env.AIMEAT_COMMERCE_SESSION_TTL_MINUTES;
  if (commerceTtl !== undefined) {
    const ttl = parseInt(commerceTtl, 10);
    if (isNaN(ttl) || ttl < 5 || ttl > 10080) {
      results.push({ level: 'error', variable: 'AIMEAT_COMMERCE_SESSION_TTL_MINUTES', message: `Invalid value "${commerceTtl}". Use minutes in range 5-10080.` });
    }
  }

  // ── Cookie Consent ──
  const ccEnabled = env.AIMEAT_COOKIE_CONSENT_ENABLED;
  if (ccEnabled === 'true') {
    const ccCategories = env.AIMEAT_COOKIE_CONSENT_CATEGORIES;
    if (ccCategories) {
      const cats = ccCategories.split(',').map(s => s.trim());
      if (!cats.includes('necessary')) {
        results.push({ level: 'warning', variable: 'AIMEAT_COOKIE_CONSENT_CATEGORIES', message: '"necessary" category is recommended. It will be added automatically.' });
      }
    }
    if (!env.AIMEAT_COOKIE_CONSENT_POLICY_URL) {
      results.push({ level: 'warning', variable: 'AIMEAT_COOKIE_CONSENT_POLICY_URL', message: 'Cookie consent enabled but no privacy policy URL set. Recommended for GDPR compliance.' });
    }
  }

  // ── Push Notifications ──────────────────────────────────────
  const pushEnabled = env.AIMEAT_PUSH_ENABLED;
  if (pushEnabled === 'true') {
    const vapidPub = env.AIMEAT_VAPID_PUBLIC_KEY;
    if (!vapidPub) {
      results.push({ level: 'error', variable: 'AIMEAT_VAPID_PUBLIC_KEY', message: 'Required when AIMEAT_PUSH_ENABLED=true. Generate with: npx web-push generate-vapid-keys' });
    } else if (vapidPub.length < 80 || vapidPub.length > 100) {
      results.push({ level: 'warning', variable: 'AIMEAT_VAPID_PUBLIC_KEY', message: `Key length ${vapidPub.length} looks unusual (expected ~87 chars). Verify with: npx web-push generate-vapid-keys` });
    }

    const vapidPriv = env.AIMEAT_VAPID_PRIVATE_KEY;
    if (!vapidPriv) {
      results.push({ level: 'error', variable: 'AIMEAT_VAPID_PRIVATE_KEY', message: 'Required when AIMEAT_PUSH_ENABLED=true. Generate with: npx web-push generate-vapid-keys' });
    } else if (vapidPriv.length < 35 || vapidPriv.length > 55) {
      results.push({ level: 'warning', variable: 'AIMEAT_VAPID_PRIVATE_KEY', message: `Key length ${vapidPriv.length} looks unusual (expected ~43 chars). Verify with: npx web-push generate-vapid-keys` });
    }

    const vapidSubject = env.AIMEAT_VAPID_SUBJECT;
    if (!vapidSubject) {
      results.push({ level: 'warning', variable: 'AIMEAT_VAPID_SUBJECT', message: 'Not set. Should be a mailto: or https:// URI for push service contact.' });
    } else if (!vapidSubject.startsWith('mailto:') && !vapidSubject.startsWith('https://')) {
      results.push({ level: 'warning', variable: 'AIMEAT_VAPID_SUBJECT', message: `Value "${vapidSubject}" must start with mailto: or https://` });
    }
  } else if (pushEnabled === 'false' || !pushEnabled) {
    if (env.AIMEAT_VAPID_PUBLIC_KEY || env.AIMEAT_VAPID_PRIVATE_KEY) {
      results.push({ level: 'info', variable: 'AIMEAT_PUSH_ENABLED', message: 'VAPID keys are configured but push is disabled. Set AIMEAT_PUSH_ENABLED=true to enable.' });
    }
  }

  // ── Email / Microsoft Graph ─────────────────────────────────
  const transport = (env.AIMEAT_EMAIL_TRANSPORT ?? '').trim().toLowerCase();
  if (transport && transport !== 'smtp' && transport !== 'graph') {
    results.push({ level: 'error', variable: 'AIMEAT_EMAIL_TRANSPORT', message: `Unknown mail transport "${env.AIMEAT_EMAIL_TRANSPORT}". Use smtp or graph; the node uses smtp.` });
  }
  if (transport === 'graph') {
    const need: Array<[string, string]> = [
      ['AIMEAT_EMAIL_ENTRA_TENANT_ID', 'the directory (tenant) id of the organisation that owns the mailbox'],
      ['AIMEAT_EMAIL_ENTRA_CLIENT_ID', 'the application (client) id of the app registration'],
      ['AIMEAT_EMAIL_GRAPH_MAILBOX', 'the mailbox the node sends as'],
    ];
    for (const [name, what] of need) {
      if (!env[name]?.trim()) results.push({ level: 'error', variable: name, message: `Mail goes through Microsoft Graph and ${name} is not set: ${what}. The node sends no mail until it is.` });
    }
    if (!env.AIMEAT_EMAIL_ENTRA_CLIENT_SECRET?.trim() && !env.AIMEAT_EMAIL_ENTRA_CERTIFICATE_PATH?.trim()) {
      results.push({ level: 'error', variable: 'AIMEAT_EMAIL_ENTRA_CLIENT_SECRET', message: 'Mail goes through Microsoft Graph and the app has no credential: set AIMEAT_EMAIL_ENTRA_CLIENT_SECRET or AIMEAT_EMAIL_ENTRA_CERTIFICATE_PATH.' });
    }
    const mailbox = env.AIMEAT_EMAIL_GRAPH_MAILBOX?.trim().toLowerCase();
    const fromRaw = env.AIMEAT_SMTP_FROM ?? '';
    const fromAddress = (fromRaw.match(/<([^>]+)>/)?.[1] ?? fromRaw).trim().toLowerCase();
    if (mailbox && fromAddress && fromAddress !== mailbox) {
      results.push({ level: 'warning', variable: 'AIMEAT_SMTP_FROM', message: 'The From address is not the Graph mailbox. Exchange sends it only when the app may Send As that address; otherwise Graph refuses every mail. Leave AIMEAT_SMTP_FROM unset to send as the mailbox.' });
    }
    if (env.AIMEAT_SMTP_HOST) {
      results.push({ level: 'info', variable: 'AIMEAT_SMTP_HOST', message: 'Mail goes through Microsoft Graph, so the SMTP server settings are not used for the node\'s own mail.' });
    }
  }

  // ── Email / SMTP ────────────────────────────────────────────
  const smtpHost = env.AIMEAT_SMTP_HOST;
  if (smtpHost && transport !== 'graph') {
    if (!env.AIMEAT_SMTP_USER) {
      results.push({ level: 'warning', variable: 'AIMEAT_SMTP_USER', message: 'SMTP host is set but no username configured. Most SMTP servers require authentication.' });
    }
    if (!env.AIMEAT_SMTP_PASS) {
      results.push({ level: 'warning', variable: 'AIMEAT_SMTP_PASS', message: 'SMTP host is set but no password configured. Most SMTP servers require authentication.' });
    }

    const smtpPort = env.AIMEAT_SMTP_PORT;
    if (smtpPort) {
      const port = parseInt(smtpPort, 10);
      if (isNaN(port) || port < 1 || port > 65535) {
        results.push({ level: 'error', variable: 'AIMEAT_SMTP_PORT', message: `Invalid port "${smtpPort}". Must be 1-65535.` });
      } else {
        const secure = env.AIMEAT_SMTP_SECURE === 'true';
        if (secure && port !== 465) {
          results.push({ level: 'warning', variable: 'AIMEAT_SMTP_SECURE', message: `TLS enabled but port is ${port}. Port 465 is standard for direct TLS. Port ${port} typically uses STARTTLS (secure=false).` });
        }
        if (!secure && port === 465) {
          results.push({ level: 'warning', variable: 'AIMEAT_SMTP_SECURE', message: 'Port 465 requires TLS. Set AIMEAT_SMTP_SECURE=true or change port to 587.' });
        }
      }
    }
  }

  // ── The second data key (docs/operations/key-rotation.md) ─────────
  const secondKey = env.AIMEAT_ENCRYPTION_KEY_1;
  const currentKey = env.AIMEAT_ENCRYPTION_KEY_CURRENT;
  if (secondKey && !/^[0-9a-fA-F]{64}$/.test(secondKey)) {
    results.push({ level: 'error', variable: 'AIMEAT_ENCRYPTION_KEY_1', message: 'The second data key must be 64 hexadecimal characters (openssl rand -hex 32). The node ignores it as it is, and keeps one data key.' });
  }
  if (currentKey && currentKey !== '0' && currentKey !== '1') {
    results.push({ level: 'error', variable: 'AIMEAT_ENCRYPTION_KEY_CURRENT', message: 'Must be 0 (AIMEAT_ENCRYPTION_KEY) or 1 (AIMEAT_ENCRYPTION_KEY_1). Any other value seals with AIMEAT_ENCRYPTION_KEY.' });
  } else if (currentKey === '1' && !secondKey) {
    results.push({ level: 'error', variable: 'AIMEAT_ENCRYPTION_KEY_CURRENT', message: 'Names the second data key, and AIMEAT_ENCRYPTION_KEY_1 is not set, so new secrets are sealed with AIMEAT_ENCRYPTION_KEY. Set the second key on every process first.' });
  }

  // ── TOTP / 2FA ──────────────────────────────────────────────────
  const totpEnabled = env.AIMEAT_TOTP_ENABLED;
  if (totpEnabled !== 'false') {
    // The secrets are encrypted with AIMEAT_ENCRYPTION_KEY, or with this key when only this one is set
    // (services/encryption.ts getEncryptionKey); with neither, setting up two-step sign-in answers 503.
    const totpKey = env.AIMEAT_TOTP_ENCRYPTION_KEY;
    if (!totpKey && !env.AIMEAT_ENCRYPTION_KEY && !env.AIMEAT_ENCRYPTION_KEY_1) {
      results.push({ level: 'error', variable: 'AIMEAT_TOTP_ENCRYPTION_KEY', message: 'Neither AIMEAT_ENCRYPTION_KEY nor AIMEAT_TOTP_ENCRYPTION_KEY is set, so nobody can set up two-step sign-in (503). Set AIMEAT_ENCRYPTION_KEY (64 hex characters, openssl rand -hex 32), which encrypts every stored secret, or disable TOTP with AIMEAT_TOTP_ENABLED=false.' });
    } else if (totpKey && totpKey.length < 64) {
      results.push({ level: 'warning', variable: 'AIMEAT_TOTP_ENCRYPTION_KEY', message: `Key length ${totpKey.length} hex chars is short. Expected 64 hex chars (32 bytes) for AES-256-GCM.` });
    }
  }

  // ── Metrics & Observability ─────────────────────────────────────
  const metricsAccess = env.AIMEAT_METRICS_ACCESS;
  if (metricsAccess && !['public', 'authenticated', 'operator'].includes(metricsAccess)) {
    results.push({ level: 'error', variable: 'AIMEAT_METRICS_ACCESS', message: `Invalid value "${metricsAccess}". Must be: public, authenticated, or operator.` });
  }

  const statsAccess = env.AIMEAT_STATS_ACCESS;
  if (statsAccess && !['public', 'authenticated', 'operator'].includes(statsAccess)) {
    results.push({ level: 'error', variable: 'AIMEAT_STATS_ACCESS', message: `Invalid value "${statsAccess}". Must be: public, authenticated, or operator.` });
  }

  // ── Extension Install Role ──
  const extRole = env.AIMEAT_EXT_INSTALL_ROLE;
  if (extRole !== undefined && !['operator', 'owner'].includes(extRole)) {
    results.push({ level: 'error', variable: 'AIMEAT_EXT_INSTALL_ROLE', message: `Invalid value "${extRole}". Must be "operator" or "owner"` });
  }

  // ── App Origin Isolation (H-2) ──
  const appOriginEnabled = env.AIMEAT_APP_ORIGIN_ENABLED;
  if (appOriginEnabled !== undefined && appOriginEnabled !== 'true' && appOriginEnabled !== 'false') {
    results.push({ level: 'error', variable: 'AIMEAT_APP_ORIGIN_ENABLED', message: `Invalid value "${appOriginEnabled}". Must be "true" or "false".` });
  }
  if (appOriginEnabled === 'true' && !env.AIMEAT_APP_HOST?.trim()) {
    results.push({ level: 'error', variable: 'AIMEAT_APP_HOST', message: 'App origin isolation is enabled (AIMEAT_APP_ORIGIN_ENABLED=true) but AIMEAT_APP_HOST is empty. Set the app origin host (e.g. apps.example.com); it requires DNS + a wildcard TLS cert.' });
  }

  // ── Portfolio Origin ──
  const portfolioOriginEnabled = env.AIMEAT_PORTFOLIO_ORIGIN_ENABLED;
  if (portfolioOriginEnabled !== undefined && portfolioOriginEnabled !== 'true' && portfolioOriginEnabled !== 'false') {
    results.push({ level: 'error', variable: 'AIMEAT_PORTFOLIO_ORIGIN_ENABLED', message: `Invalid value "${portfolioOriginEnabled}". Must be "true" or "false".` });
  }
  if (portfolioOriginEnabled === 'true' && !env.AIMEAT_PORTFOLIO_HOST?.trim()) {
    results.push({ level: 'error', variable: 'AIMEAT_PORTFOLIO_HOST', message: 'The portfolio origin is enabled (AIMEAT_PORTFOLIO_ORIGIN_ENABLED=true) but AIMEAT_PORTFOLIO_HOST is empty. Set the portfolio origin host (e.g. portfolio.example.com); it requires DNS + a wildcard TLS cert.' });
  }

  // ── AI Transparency (EU AI Act Art. 50, TARGET-058) ──
  const aiProvenance = env.AIMEAT_AI_PROVENANCE;
  if (aiProvenance !== undefined && aiProvenance !== 'true' && aiProvenance !== 'false') {
    results.push({ level: 'error', variable: 'AIMEAT_AI_PROVENANCE', message: `Invalid value "${aiProvenance}". Must be "true" or "false".` });
  }
  if (aiProvenance === 'false') {
    // Not an error — a local dev node may legitimately want the noise off. But it is worth saying
    // plainly what it costs, because switching it off does NOT switch off the obligation.
    results.push({ level: 'warning', variable: 'AIMEAT_AI_PROVENANCE', message: 'AI provenance recording is OFF. Generated content will have no record, so "who made this?" becomes unanswerable after the fact — and a node that generates and publishes still owes the Article 50 marking. Intended for local development only.' });
  }
  const provenanceDetail = env.AIMEAT_AI_PROVENANCE_DETAIL;
  if (provenanceDetail !== undefined && !['full', 'minimal'].includes(provenanceDetail)) {
    results.push({ level: 'error', variable: 'AIMEAT_AI_PROVENANCE_DETAIL', message: `Invalid value "${provenanceDetail}". Must be "full" or "minimal".` });
  }
  if (provenanceDetail === 'minimal') {
    results.push({ level: 'info', variable: 'AIMEAT_AI_PROVENANCE_DETAIL', message: 'Public surfaces serve only the four required fields plus the disclosure block. The full record is still stored and still visible to its owner.' });
  }
  const labelPublic = env.AIMEAT_AI_LABEL_PUBLIC?.trim().toLowerCase();
  if (labelPublic !== undefined && !['strict', 'light', 'off'].includes(labelPublic)) {
    results.push({ level: 'error', variable: 'AIMEAT_AI_LABEL_PUBLIC', message: `Invalid value "${env.AIMEAT_AI_LABEL_PUBLIC}". Must be "strict", "light" or "off".` });
  }
  if (labelPublic === 'off') {
    // An error, not a warning: the value is not honoured on a public node, and an operator who set
    // it and saw only a warning would reasonably believe the labels were gone.
    results.push({ level: 'error', variable: 'AIMEAT_AI_LABEL_PUBLIC', message: 'Visible AI labels are switched off. This is a local-development value only — a node whose security profile resolves to `public` REFUSES it and runs `strict` instead. Use "light" to label exactly what Article 50 requires.' });
  }
  if (labelPublic === 'light') {
    results.push({ level: 'info', variable: 'AIMEAT_AI_LABEL_PUBLIC', message: 'Visible labels follow the letter of Article 50. `strict` (the default) also labels content the law exempts, which is the posture this platform recommends.' });
  }
  if (!env.AIMEAT_AI_SUPERVISORY_NAME?.trim()) {
    results.push({ level: 'info', variable: 'AIMEAT_AI_SUPERVISORY_NAME', message: 'The AI market-surveillance authority is unstated, so /v1/ai-transparency says so. It is NOT the data-protection authority in AIMEAT_OPERATOR_SUPERVISORY_NAME — in Finland it is Traficom.' });
  }
  // The Code of Practice signature. Validated harder than the rest of this section because it is the
  // only value here that asserts something about the operator to a regulator: a typo turns
  // /v1/ai-transparency into a false compliance claim, and nothing downstream would catch it.
  const copSections = (env.AIMEAT_AI_COP_SECTIONS ?? '').split(',').map(s => s.trim()).filter(Boolean);
  const unknownCopSections = copSections.filter(s => !['1', '2'].includes(s));
  if (unknownCopSections.length) {
    results.push({ level: 'error', variable: 'AIMEAT_AI_COP_SECTIONS', message: `Unknown section(s) ${unknownCopSections.join(', ')}. The Code of Practice on Transparency of AI-generated Content has Section 1 (provider: machine-readable marking of model output) and Section 2 (deployer: labelling deep fakes and AI-generated or manipulated published text). Give the numbers you signed, e.g. "2".` });
  }
  if (copSections.length) {
    const signedOn = (env.AIMEAT_AI_COP_SIGNED_ON ?? '').trim();
    if (!signedOn) {
      results.push({ level: 'warning', variable: 'AIMEAT_AI_COP_SIGNED_ON', message: 'This node claims to have signed the Code of Practice but states no date. A signature without a date is the part of the claim a reader cannot check — set the ISO date the AI Office confirmed it, e.g. 2026-08-01.' });
    } else if (!/^\d{4}-\d{2}-\d{2}$/.test(signedOn)) {
      results.push({ level: 'error', variable: 'AIMEAT_AI_COP_SIGNED_ON', message: `Invalid date "${signedOn}". Use ISO YYYY-MM-DD, e.g. 2026-08-01.` });
    }
    if (copSections.includes('1')) {
      results.push({ level: 'warning', variable: 'AIMEAT_AI_COP_SECTIONS', message: 'Section 1 is the PROVIDER commitment: imperceptible marking of a generative model\'s own output. An AIMEAT node does not sample the model\'s tokens and /v1/ai-transparency states that it does not watermark text, so signing Section 1 as a node operator claims a layer this software does not provide. Sign it only if you run the models yourself.' });
    }
    results.push({ level: 'info', variable: 'AIMEAT_AI_COP_SECTIONS', message: `/v1/ai-transparency reports this node as a Code of Practice signatory for section(s) ${copSections.join(', ')}. Set it only after the AI Office confirmed your signature — it is a public compliance claim.` });
  }

  // ── Every value the start sets aside (config/start-check.ts) ──
  // The start runs the default of a setting whose value it does not accept, so this is the place an
  // operator sees all of them before starting. For a setting this pass covers, it says what the start
  // does, in place of an error a check above wrote by comparing the exact word.
  const asStarted: NodeJS.ProcessEnv = { ...process.env };
  const empty = dropEmptySettings(asStarted);
  const caseOnly = normaliseFixedSetSettings(asStarted);
  const isSwitch = new Set(CONFIG_FIELDS.filter(f => f.type === 'boolean').map(f => f.envVar));
  const setAside = startSettingProblems(asStarted);
  const covered = new Set([...empty, ...caseOnly, ...setAside.map(p => p.variable)]);
  for (let i = results.length - 1; i >= 0; i--) {
    if (results[i].level === 'error' && covered.has(results[i].variable)) results.splice(i, 1);
  }
  for (const v of caseOnly) {
    const difference = isSwitch.has(v) ? '' : ', the word it differs from only in case or spaces';
    results.push({ level: 'warning', variable: v, message: `"${process.env[v]}" is read as "${asStarted[v]}"${difference}. Write it as "${asStarted[v]}".` });
  }
  for (const p of setAside) {
    const effect = REFUSE_ON_INVALID[p.variable]
      ? `The node does not start until it is corrected: ${REFUSE_ON_INVALID[p.variable]}.`
      : `The node starts on ${p.kept !== undefined ? `the part it accepts, ${p.kept},` : 'the default'} and lists the setting on the Security page until it is corrected.`;
    results.push({ level: 'error', variable: p.variable, message: `"${p.value}" is not a value this setting takes: it ${p.takes}. ${effect}` });
  }

  // ── Config File Validation (aimeat.ini / aimeat.json) ─────────
  const fileSource = loadFileSource();
  if (fileSource) {
    results.push({ level: 'info', variable: 'CONFIG_FILE', message: `Config file found: ${fileSource.name}` });

    for (const [dotPath, rawValue] of Object.entries(fileSource.values)) {
      const field = ALL_CONFIG_MAP[dotPath];
      if (!field) {
        results.push({ level: 'warning', variable: `file:${dotPath}`, message: `Unknown config key "${dotPath}" in ${fileSource.name}. Will be ignored.` });
        continue;
      }

      // Validate type
      const shown = isSecretField(field) ? HIDDEN_VALUE : rawValue;
      try {
        const parsed = parseConfigValue(field, rawValue);
        if (!field.validate(parsed)) {
          results.push({ level: 'error', variable: `file:${dotPath}`, message: `Invalid value "${shown}" for ${dotPath} in ${fileSource.name}. Validation failed.` });
        }
      } catch (err) {
        logger.warn('env-validator: suppressed failure, continuing', { error: String(err) });
        results.push({ level: 'error', variable: `file:${dotPath}`, message: `Cannot parse "${shown}" as ${field.type} for ${dotPath} in ${fileSource.name}.` });
      }
    }
  }

  return results;
}

export function formatValidationResults(results: ValidationResult[]): string {
  const errors = results.filter(r => r.level === 'error');
  const warnings = results.filter(r => r.level === 'warning');
  const infos = results.filter(r => r.level === 'info');

  const lines: string[] = [];
  lines.push('');
  lines.push('  AIMEAT Environment Validation');
  lines.push('  ═══════════════════════════════════════');
  lines.push('');

  if (errors.length > 0) {
    lines.push(`  ERRORS (${errors.length})`);
    for (const r of errors) {
      lines.push(`    x ${r.variable}: ${r.message}`);
    }
    lines.push('');
  }

  if (warnings.length > 0) {
    lines.push(`  WARNINGS (${warnings.length})`);
    for (const r of warnings) {
      lines.push(`    ! ${r.variable}: ${r.message}`);
    }
    lines.push('');
  }

  if (infos.length > 0) {
    lines.push(`  INFO (${infos.length})`);
    for (const r of infos) {
      lines.push(`    - ${r.variable}: ${r.message}`);
    }
    lines.push('');
  }

  lines.push('  ───────────────────────────────────────');
  if (errors.length > 0) {
    lines.push(`  Result: FAIL (${errors.length} error${errors.length > 1 ? 's' : ''}, ${warnings.length} warning${warnings.length !== 1 ? 's' : ''})`);
  } else if (warnings.length > 0) {
    lines.push(`  Result: PASS with ${warnings.length} warning${warnings.length !== 1 ? 's' : ''}`);
  } else {
    lines.push('  Result: PASS');
  }
  lines.push('');

  return lines.join('\n');
}

/**
 * @file src/utils/env-config/sections-features.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Indexing, personal-node, site, consent, push, email, TOTP, marketplace, EUDIW, social-login config sections. Extracted from src/utils/env-config.ts to satisfy max-file-lines.
 * @version-history
 *   2026-12-25 — AIMEAT_COMPLIANCE_REPORT_RETENTION_DAYS in the consent section (security review, item 52.3).
 *   2026-12-24 — AIMEAT_FTN_PROVIDER_LEVELS and AIMEAT_FTN_TEST_PROVIDER in the EUDIW section (Jouni, 2026-12-24).
 *   2026-12-23 — AIMEAT_KYC_LIST_MAX_AGE_DAYS in the consent section (security review portion 44).
 *   v1.9.0 — 2026-12-23 — A secret entry gives only its unset words and its partial form; formatConfig
 *     decides from the setting's row whether to mask it (security review portion 50, C7).
 *   v1.8.0 — 2026-12-09 — The Email / Microsoft Graph section: the transport and the Graph settings, the secret masked.
 *   v1.7.0 — 2026-11-04 — AIMEAT_SMTP_CONNECT_TIMEOUT_MS and AIMEAT_SMTP_SOCKET_TIMEOUT_MS in the email section (codebase analysis 2026-11-03, HA stage 1).
 *   v1.6.0 — 2026-11-02 — AIMEAT_EMAIL_REPORTS_PER_SENDER_DAY in the email section (secaudit2026nov02d round 13).
 *   v1.5.0 — 2026-11-01 — AIMEAT_DATA_INTERMEDIATION in the consent section (plan doc-mvwxcas3dom3, D7.1).
 *   v1.4.0 — 2026-10-31 — AIMEAT_SMTP_REPLY_TO in the email section.
 *   v1.3.1 — 2026-10-11 — The cookie categories are read through consentCategories(): the value could
 *     be text typed in Config, which has no join().
 *   v1.3.0 — 2026-08-01 — AI Transparency section gains AIMEAT_AI_LABEL_PUBLIC and
 *     AIMEAT_AI_SUPERVISORY_NAME/_URL (TARGET-058 Phase 3)
 *   v1.2.0 — 2026-08-01 — AI Transparency section: AIMEAT_AI_PROVENANCE + _DETAIL (TARGET-058)
 *   v1.1.0 — 2026-07-14 — AIMEAT_MCP_CARD_COMMERCE_TOOLS in the Commerce section (TARGET-034 phase D)
 *   v1.0.0 — 2026-07-13 — Extracted from env-config.ts (max-file-lines)
 */

import type { AimeatConfig } from '../../config.js';
import type { ConfigSection } from './shared.js';
import { mask } from './shared.js';
import { consentCategories } from '../../middleware/cookie-consent.js';

export function featureSections(config: AimeatConfig): ConfigSection[] {
  return [
    {
      title: 'Search Indexing',
      entries: [
        {
          envVar: 'AIMEAT_INDEXNOW_KEY',
          description: 'IndexNow key for Bing/Yandex search indexing. Run "pnpm indexnow" after setting.',
          value: '(not set)',
          defaultVal: '(none)',
        },
        {
          envVar: 'AIMEAT_CONTENT_SIGNAL',
          description: 'robots.txt Content Signals Policy directive (contentsignals.org); "off" removes it. Empty pairs it to AIMEAT_AI_TRAINING',
          value: config.contentSignal || '(paired to AIMEAT_AI_TRAINING)',
          defaultVal: '(paired)',
        },
        {
          envVar: 'AIMEAT_AI_TRAINING',
          description: 'Allow the AI training crawlers (GPTBot, ClaudeBot, Google-Extended, Applebot-Extended, meta-externalagent) in robots.txt. Search and retrieval bots are always allowed and are not affected',
          value: config.aiTraining,
          defaultVal: 'deny',
        },
      ],
    },
    {
      title: 'Personal Nodes',
      entries: [
        {
          envVar: 'AIMEAT_PERSONAL_NODE_MAX_SLOTS',
          description: 'Maximum number of personal nodes that can connect',
          value: String(config.personalNodeMaxSlots),
          defaultVal: '100',
        },
        {
          envVar: 'AIMEAT_PERSONAL_MAILBOX_QUOTA_MB',
          description: 'Mailbox storage quota per personal node (MB)',
          value: String(config.personalNodeMailboxQuotaMb),
          defaultVal: '50',
        },
        {
          envVar: 'AIMEAT_PERSONAL_REQUEST_TIMEOUT_MS',
          description: 'Tunnel request timeout for forwarded messages (ms)',
          value: String(config.personalNodeRequestTimeoutMs),
          defaultVal: '60000',
        },
      ],
    },
    {
      title: 'Node Portal (Site)',
      entries: [
        {
          envVar: 'AIMEAT_SITE_ENABLED',
          description: 'Enable custom HTML template portal at GET /',
          value: String(config.siteEnabled),
          defaultVal: 'true',
        },
        {
          envVar: 'AIMEAT_SITE_MAX_TEMPLATE_SIZE_KB',
          description: 'Maximum template HTML size (KB)',
          value: String(config.siteMaxTemplateSizeKb),
          defaultVal: '512',
        },
        {
          envVar: 'AIMEAT_SITE_CACHE_TTL_SECONDS',
          description: 'Resolved template cache TTL (seconds, 0 = no cache)',
          value: String(config.siteCacheTtlSeconds),
          defaultVal: '60',
        },
      ],
    },
    {
      title: 'Consent Layer',
      entries: [
        {
          envVar: 'AIMEAT_CONSENT_ENABLED',
          description: 'Enable consent-based data sharing permissions',
          value: String(config.consentEnabled),
          defaultVal: 'true',
        },
        {
          envVar: 'AIMEAT_CONSENT_AUDIT_RETENTION_DAYS',
          description: 'How long to keep audit logs (days)',
          value: String(config.consentAuditRetentionDays),
          defaultVal: '365',
        },
        {
          envVar: 'AIMEAT_DATA_INTERMEDIATION',
          description: 'Data intermediation service (EU 2022/868): report | none | node | owners',
          value: config.dataIntermediation,
          defaultVal: 'report',
        },
        {
          envVar: 'AIMEAT_COMPLIANCE_REPORT_RETENTION_DAYS',
          description: 'Days a stored compliance report is kept (0 = no end, or 31-36500)',
          value: String(config.complianceReportRetentionDays),
          defaultVal: '1826',
        },
        {
          envVar: 'AIMEAT_AML_MODE',
          description: 'Anti-money-laundering obliged work (EU 2024/1624): report | none | owners | node',
          value: config.amlMode,
          defaultVal: 'report',
        },
        {
          envVar: 'AIMEAT_KYC_SANCTIONS_SOURCES',
          description: 'Sanctions lists for customer due diligence: empty (EU and UN) | none | eu-fsf=<url>,un=<url>',
          value: config.kycSanctionsSources,
          defaultVal: '',
        },
        {
          envVar: 'AIMEAT_KYC_LIST_MAX_AGE_DAYS',
          description: 'Days without a fetch when a sanctions list no longer clears a customer (1-90)',
          value: String(config.kycListMaxAgeDays),
          defaultVal: '3',
        },
        {
          envVar: 'AIMEAT_KYC_AI',
          description: 'AI models that may read customer due diligence data: local | node | off',
          value: config.kycAi,
          defaultVal: 'local',
        },
      ],
    },
    {
      title: 'Cookie Consent',
      entries: [
        {
          envVar: 'AIMEAT_COOKIE_CONSENT_ENABLED',
          description: 'Enable cookie consent banner for portal pages',
          value: String(config.cookieConsentEnabled),
          defaultVal: 'false',
        },
        {
          envVar: 'AIMEAT_COOKIE_CONSENT_CATEGORIES',
          description: 'Consent categories (comma-separated)',
          value: consentCategories(config).join(','),
          defaultVal: 'necessary',
        },
        {
          envVar: 'AIMEAT_COOKIE_CONSENT_POLICY_URL',
          description: 'Privacy policy URL',
          value: config.cookieConsentPolicyUrl ?? '(not set)',
          defaultVal: '(not set)',
        },
      ],
    },
    {
      title: 'Push Notifications',
      entries: [
        {
          envVar: 'AIMEAT_PUSH_ENABLED',
          description: 'Push notifications enabled',
          value: config.pushEnabled ? 'true' : 'false',
          defaultVal: 'true',
        },
        {
          envVar: 'AIMEAT_VAPID_PUBLIC_KEY',
          description: 'VAPID public key',
          value: config.vapidPublicKey ?? '(not set)',
          defaultVal: '(none)',
        },
        {
          envVar: 'AIMEAT_VAPID_PRIVATE_KEY',
          description: 'VAPID private key',
          value: '(not set)',
          defaultVal: '(none)',
          masked: mask(config.vapidPrivateKey ?? ''),
        },
        {
          envVar: 'AIMEAT_VAPID_SUBJECT',
          description: 'VAPID subject (contact URI)',
          value: config.vapidSubject,
          defaultVal: 'mailto:admin@aimeat.example.com',
        },
        {
          envVar: 'AIMEAT_PUSH_NOTIFY_TYPES',
          description: 'Message types triggering push',
          value: config.pushNotifyTypes.join(', '),
          defaultVal: 'work_assignment, action_request',
        },
        {
          envVar: 'AIMEAT_PUSH_COOLDOWN_MIN',
          description: 'Min minutes between notifications per node',
          value: String(config.pushCooldownMin),
          defaultVal: '5',
        },
        {
          envVar: 'AIMEAT_PUSH_MAX_SUBSCRIPTIONS_PER_NODE',
          description: 'Max subscriptions per node',
          value: String(config.pushMaxSubscriptionsPerNode),
          defaultVal: '5',
        },
        {
          envVar: 'AIMEAT_PUSH_MAX_FAILURES',
          description: 'Auto-remove after N failures',
          value: String(config.pushMaxFailures),
          defaultVal: '3',
        },
        {
          envVar: 'AIMEAT_EMAIL_RATE_LIMIT_MIN',
          description: 'Min minutes between email notifications',
          value: String(config.emailRateLimitMin),
          defaultVal: '30',
        },
      ],
    },
    {
      title: 'Email / SMTP',
      entries: [
        {
          envVar: 'AIMEAT_SMTP_HOST',
          description: 'SMTP server host',
          value: config.smtpHost ?? '(not set)',
          defaultVal: '(none)',
        },
        {
          envVar: 'AIMEAT_SMTP_PORT',
          description: 'SMTP port',
          value: String(config.smtpPort),
          defaultVal: '587',
        },
        {
          envVar: 'AIMEAT_SMTP_USER',
          description: 'SMTP username',
          value: '(not set)',
          defaultVal: '(none)',
        },
        {
          envVar: 'AIMEAT_SMTP_PASS',
          description: 'SMTP password',
          value: '(not set)',
          defaultVal: '(none)',
        },
        {
          envVar: 'AIMEAT_SMTP_FROM',
          description: 'From address',
          value: config.smtpFrom,
          defaultVal: 'AIMEAT <noreply@localhost>',
        },
        {
          envVar: 'AIMEAT_SMTP_REPLY_TO',
          description: 'Reply-To of an agent\'s or app\'s report mail to its owner',
          value: config.smtpReplyTo ?? '(not set)',
          defaultVal: '(the From address)',
        },
        {
          envVar: 'AIMEAT_EMAIL_REPORTS_PER_SENDER_DAY',
          description: 'Mails one agent or app may cause its owner in a day (0: no limit)',
          value: String(config.emailReportsPerSenderDay),
          defaultVal: '10',
        },
        {
          envVar: 'AIMEAT_SMTP_SECURE',
          description: 'Use TLS (port 465)',
          value: config.smtpSecure ? 'true' : 'false',
          defaultVal: 'false',
        },
        {
          envVar: 'AIMEAT_SMTP_REJECT_UNAUTHORIZED',
          description: 'Reject unauthorized TLS certificates',
          value: config.smtpRejectUnauthorized ? 'true' : 'false',
          defaultVal: 'true',
        },
        {
          envVar: 'AIMEAT_SMTP_CONNECT_TIMEOUT_MS',
          description: 'Time for the mail server to connect and to greet, each, in ms (0: 2 minutes)',
          value: String(config.smtpConnectTimeoutMs),
          defaultVal: '10000',
        },
        {
          envVar: 'AIMEAT_SMTP_SOCKET_TIMEOUT_MS',
          description: 'Silence allowed on an open mail server connection, in ms (0: 10 minutes)',
          value: String(config.smtpSocketTimeoutMs),
          defaultVal: '60000',
        },
        {
          envVar: 'AIMEAT_EMAIL_CONFIRMATION_REQUIRED',
          description: 'Require email confirmation for registration',
          value: config.emailConfirmationRequired ? 'true' : 'false',
          defaultVal: 'false',
        },
      ],
    },
    {
      title: 'Email / Microsoft Graph',
      entries: [
        { envVar: 'AIMEAT_EMAIL_TRANSPORT', description: 'How the node sends its own mail: smtp or graph', value: config.emailTransport, defaultVal: 'smtp' },
        { envVar: 'AIMEAT_EMAIL_ENTRA_TENANT_ID', description: 'Directory (tenant) id that owns the mailbox', value: config.entraTenantId ?? '(not set)', defaultVal: '(none)' },
        { envVar: 'AIMEAT_EMAIL_ENTRA_CLIENT_ID', description: 'Application (client) id of the app registration', value: config.entraClientId ?? '(not set)', defaultVal: '(none)' },
        { envVar: 'AIMEAT_EMAIL_ENTRA_CLIENT_SECRET', description: 'The app\'s client secret', value: '(not set)', defaultVal: '(none)' },
        { envVar: 'AIMEAT_EMAIL_ENTRA_CERTIFICATE_PATH', description: 'PEM file with the app\'s certificate and private key', value: '(not set)', defaultVal: '(none)' },
        { envVar: 'AIMEAT_EMAIL_GRAPH_MAILBOX', description: 'The mailbox the node sends as', value: config.graphMailbox ?? '(not set)', defaultVal: '(none)' },
        { envVar: 'AIMEAT_EMAIL_ENTRA_AUTHORITY', description: 'Entra ID sign-in host', value: config.entraAuthority, defaultVal: 'https://login.microsoftonline.com' },
        { envVar: 'AIMEAT_EMAIL_GRAPH_URL', description: 'Microsoft Graph host', value: config.graphUrl, defaultVal: 'https://graph.microsoft.com' },
      ],
    },
    {
      title: 'TOTP / 2FA',
      entries: [
        {
          envVar: 'AIMEAT_TOTP_ENABLED',
          description: 'Enable TOTP two-factor authentication',
          value: config.totpEnabled ? 'true' : 'false',
          defaultVal: 'true',
        },
        {
          envVar: 'AIMEAT_TOTP_ISSUER',
          description: 'TOTP issuer name shown in authenticator apps',
          value: config.totpIssuer,
          defaultVal: 'AIMEAT',
        },
        {
          envVar: 'AIMEAT_TOTP_PERIOD',
          description: 'TOTP code rotation period (seconds)',
          value: String(config.totpPeriod),
          defaultVal: '30',
        },
        {
          envVar: 'AIMEAT_TOTP_WINDOW',
          description: 'Number of periods to accept before/after current',
          value: String(config.totpWindow),
          defaultVal: '1',
        },
        {
          envVar: 'AIMEAT_TOTP_BACKUP_CODE_COUNT',
          description: 'Number of backup codes generated',
          value: String(config.totpBackupCodeCount),
          defaultVal: '10',
        },
        {
          envVar: 'AIMEAT_TOTP_ENCRYPTION_KEY',
          description: 'Encryption key for TOTP secrets at rest',
          value: '(not set)',
          defaultVal: '(none)',
          masked: mask(config.totpSecretEncryptionKey ?? ''),
        },
        {
          envVar: 'AIMEAT_TOTP_MAX_FAILED',
          description: 'Max failed TOTP attempts before lockout',
          value: String(config.totpMaxFailedAttempts),
          defaultVal: '5',
        },
        {
          envVar: 'AIMEAT_TOTP_LOCKOUT_SECONDS',
          description: 'Lockout duration after max failed attempts (seconds)',
          value: String(config.totpLockoutSeconds),
          defaultVal: '300',
        },
      ],
    },
    {
      title: 'AI Transparency (EU AI Act Art. 50)',
      entries: [
        {
          envVar: 'AIMEAT_AI_PROVENANCE',
          description: 'Mint + serve a provenance record for content this node generates',
          value: config.aiProvenance ? 'true' : 'false',
          defaultVal: 'true',
        },
        {
          envVar: 'AIMEAT_AI_PROVENANCE_DETAIL',
          description: 'What PUBLIC surfaces serve (full | minimal) — never what is stored',
          value: config.aiProvenanceDetail,
          defaultVal: 'full',
        },
        {
          envVar: 'AIMEAT_AI_LABEL_PUBLIC',
          description: 'Visible label posture (strict | light | off) — off is refused on a public node',
          value: config.aiLabelPublic,
          defaultVal: 'strict',
        },
        {
          envVar: 'AIMEAT_AI_SUPERVISORY_NAME',
          description: 'AI market-surveillance authority (NOT the data-protection authority)',
          value: config.aiSupervisoryName,
          defaultVal: '',
        },
        {
          envVar: 'AIMEAT_AI_SUPERVISORY_URL',
          description: 'Homepage of the AI market-surveillance authority',
          value: config.aiSupervisoryUrl,
          defaultVal: '',
        },
        {
          envVar: 'AIMEAT_AI_COP_SECTIONS',
          description: 'Code of Practice sections THIS operator signed (empty = not a signatory)',
          value: config.aiCopSections.join(','),
          defaultVal: '',
        },
        {
          envVar: 'AIMEAT_AI_COP_SIGNED_ON',
          description: 'ISO date the Code of Practice was signed',
          value: config.aiCopSignedOn,
          defaultVal: '',
        },
      ],
    },
    {
      title: 'Marketplace',
      entries: [
        {
          envVar: 'AIMEAT_MARKETPLACE_ENABLED',
          description: 'Enable marketplace features',
          value: config.marketplaceEnabled ? 'true' : 'false',
          defaultVal: 'true',
        },
        {
          envVar: 'AIMEAT_MARKETPLACE_TX_FEE_PERCENT',
          description: 'Transaction fee percentage',
          value: String(config.marketplaceTransactionFeePercent),
          defaultVal: '5',
        },
      ],
    },
    {
      title: 'Commerce (TARGET-033)',
      entries: [
        {
          envVar: 'AIMEAT_COMMERCE_ENABLED',
          description: 'Checkout sessions (/v1/commerce) + UCP checkout capability',
          value: config.commerceEnabled ? 'true' : 'false',
          defaultVal: 'true',
        },
        {
          envVar: 'AIMEAT_MCP_CARD_COMMERCE_TOOLS',
          description: 'MCP Server Card commerce_tools: inline (embed priced app-tool catalog) or pointer (link /v1/commerce/tools)',
          value: config.mcpCardCommerceTools,
          defaultVal: 'inline',
        },
        {
          envVar: 'AIMEAT_MARKETPLACE_FEE_MODE',
          description: 'Fee destination: operator (credited) or burn (removed from supply)',
          value: config.marketplaceFeeMode,
          defaultVal: 'operator',
        },
        {
          envVar: 'AIMEAT_OPERATOR_FEE_ACCOUNT',
          description: 'Owner receiving operator-mode fees (empty = first operator-role owner)',
          value: config.operatorFeeAccount ?? '',
          defaultVal: '',
        },
        {
          envVar: 'AIMEAT_COMMERCE_FEE_PERCENT',
          description: 'Checkout fee % (empty inherits marketplace tx fee percent)',
          value: config.commerceFeePercent != null ? String(config.commerceFeePercent) : '',
          defaultVal: '',
        },
        {
          envVar: 'AIMEAT_COMMERCE_SESSION_TTL_MINUTES',
          description: 'Open checkout-session lifetime in minutes',
          value: String(config.commerceSessionTtlMinutes),
          defaultVal: '60',
        },
      ],
    },
    {
      title: 'EUDIW / Identity Verification',
      entries: [
        {
          envVar: 'AIMEAT_EUDIW_ENABLED',
          description: 'Enable EU Digital Identity Wallet verification',
          value: config.eudiwEnabled ? 'true' : 'false',
          defaultVal: 'false',
        },
        {
          envVar: 'AIMEAT_EUDIW_CLIENT_ID',
          description: 'EUDIW verifier client ID',
          value: config.eudiwClientId,
          defaultVal: 'aimeat-verifier-001',
        },
        {
          envVar: 'AIMEAT_EUDIW_REDIRECT_URI',
          description: 'EUDIW OAuth redirect URI',
          value: config.eudiwRedirectUri || '(not set)',
          defaultVal: '(none)',
        },
        {
          envVar: 'AIMEAT_FTN_ENABLED',
          description: 'Enable Finnish Trust Network authentication',
          value: config.ftnEnabled ? 'true' : 'false',
          defaultVal: 'false',
        },
        {
          envVar: 'AIMEAT_FTN_PROVIDER_URL',
          description: 'FTN provider URL',
          value: config.ftnProviderUrl,
          defaultVal: 'https://tunnistautuminen.suomi.fi',
        },
        {
          envVar: 'AIMEAT_FTN_PROVIDER_LEVELS',
          description: 'Level of assurance of an FTN provider that states none (address=low|substantial|high)',
          value: config.ftnProviderLevels || '(not set)',
          defaultVal: '(none: substantial)',
        },
        {
          envVar: 'AIMEAT_FTN_TEST_PROVIDER',
          description: 'Accept a bank identification from an FTN provider\'s test service (test servers only)',
          value: config.ftnTestProvider ? 'true' : 'false',
          defaultVal: 'false',
        },
        {
          envVar: 'AIMEAT_VC_ISSUER_DID',
          description: 'Verifiable Credential issuer DID',
          value: config.vcIssuerDid || '(not set)',
          defaultVal: '(none)',
        },
      ],
    },
    {
      title: 'Social Login (Google)',
      entries: [
        {
          envVar: 'AIMEAT_GOOGLE_OAUTH_ENABLED',
          description: 'Enable Google sign-in (OIDC)',
          value: config.googleOAuthEnabled ? 'true' : 'false',
          defaultVal: 'false',
        },
        {
          envVar: 'AIMEAT_GOOGLE_OAUTH_CLIENT_ID',
          description: 'Google OAuth 2.0 client ID',
          value: config.googleOAuthClientId ? '(set)' : '(not set)',
          defaultVal: '(none)',
        },
        {
          envVar: 'AIMEAT_GOOGLE_OAUTH_REDIRECT_URI',
          description: 'Google OAuth redirect URI (default: <baseUrl>/v1/ghii/login/google/callback)',
          value: config.googleOAuthRedirectUri || '(derived from baseUrl)',
          defaultVal: '(derived)',
        },
      ],
    },
  ];
}

/**
 * @file src/config/load-connections.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Reads the OUTBOUND connect settings out of the environment: the applications this
 *   node is registered as at each service a person can connect their own account at, plus the two
 *   that decide whether it will run a local MCP server PROCESS.
 *
 *   A PURE EXTRACTION from config.ts, which had crossed the 800-line ceiling again. The lines moved
 *   verbatim and nothing else changed; their types already lived apart, in
 *   config/types-connections.ts and config/types-mcp-proxy.ts, for the same reason.
 *
 *   THE TWO GROUPS ARE HERE TOGETHER BECAUSE THEY ARE ONE QUESTION ASKED TWICE: what will this node
 *   reach out to on somebody's behalf, and what does it need to hold in order to. Both default to
 *   OFF with `=== 'true'`, so a node that has never heard of either does not start offering to hold
 *   people's accounts, and does not start programs because somebody attached a record.
 * @structure GOOGLE_CONNECT_SERVICES · MICROSOFT_CALENDAR_SERVICES · PUBLISH_HISTORY_RETENTION ·
 *   loadConnectionsConfig()
 * @usage const config = { ...loadConnectionsConfig(), … };
 * @version-history
 *   2026-12-23 — A list setting is read by textList: comma-separated, or a JSON array (security review
 *     portion 50, C1).
 *   v1.5.0 — 2026-12-11 — AIMEAT_CONNECT_PUBLISH_HISTORY_RETENTION_DAYS (365 by default, 30 to 3650).
 *   v1.4.0 — 2026-12-05 — AIMEAT_CONNECT_MICROSOFT_CALENDAR (which Microsoft calendar services the
 *     node's app offers; unset offers none) and google-calendar-write in GOOGLE_CONNECT_SERVICES.
 *   v1.3.0 — 2026-12-05 — AIMEAT_MCP_REMOTE_CLASSIFICATION_CHECK, AIMEAT_MCP_REMOTE_DIGESTS (both on
 *     unless 'false') and AIMEAT_MCP_REMOTE_REGISTRY_ONLY (off unless 'true').
 *   v1.2.1 — 2026-11-30 — AIMEAT_CONNECT_GOOGLE_SERVICES unset offers no Google service.
 *   v1.2.0 — 2026-11-30 — AIMEAT_CONNECT_GOOGLE_SERVICES and GOOGLE_CONNECT_SERVICES.
 *   v1.1.0 — 2026-11-02 — AIMEAT_CONNECT_MICROSOFT_FILES_SITES (all | selected).
 *   v1.0.0 — 2026-09-16 — Extracted from config.ts (max-file-lines), with the two stdio settings as
 *     the block that pushed it over.
 */
import type { ConnectionsConfig } from './types-connections.js';
import type { McpProxyConfig } from './types-mcp-proxy.js';
import { textList } from './list-text.js';

/**
 * The services one Google app can offer through the node, by provider id. The setting
 * `connections.google_services` names a subset of these (ConnectionsConfig.connectGoogleServices).
 */
export const GOOGLE_CONNECT_SERVICES = ['youtube', 'google-mail', 'google-mail-send', 'google-calendar', 'google-calendar-write'] as const;

/**
 * The Microsoft calendar services the node's own Microsoft app can offer, by provider id. The setting
 * `connections.microsoft_calendar` names a subset (ConnectionsConfig.connectMicrosoftCalendar).
 */
export const MICROSOFT_CALENDAR_SERVICES = ['microsoft-calendar', 'microsoft-calendar-write'] as const;

/** The default and the bounds of connections.publish_history_retention_days. */
export const PUBLISH_HISTORY_RETENTION = { default: 365, min: 30, max: 3650 } as const;

function retentionDays(raw: string | undefined): number {
  const n = Number(raw);
  return Number.isInteger(n) && n >= PUBLISH_HISTORY_RETENTION.min && n <= PUBLISH_HISTORY_RETENTION.max
    ? n : PUBLISH_HISTORY_RETENTION.default;
}

export function loadConnectionsConfig(): ConnectionsConfig & McpProxyConfig {
  return {
    // Outbound connections (TARGET-057). Opt-IN: `=== 'true'`, so a node that has never heard of
    // this feature does not start offering to hold people's accounts.
    connectionsEnabled: process.env.AIMEAT_CONNECTIONS_ENABLED === 'true',
    connectGoogleClientId: process.env.AIMEAT_CONNECT_GOOGLE_CLIENT_ID ?? '',
    connectGoogleClientSecret: process.env.AIMEAT_CONNECT_GOOGLE_CLIENT_SECRET ?? '',
    // Unset offers no Google service: the operator names each one the node's Google app declares at
    // Google. A name that is not a service turns nothing on, so a typo can only offer less.
    connectGoogleServices: textList(process.env.AIMEAT_CONNECT_GOOGLE_SERVICES),
    connectMicrosoftClientId: process.env.AIMEAT_CONNECT_MICROSOFT_CLIENT_ID ?? '',
    connectMicrosoftClientSecret: process.env.AIMEAT_CONNECT_MICROSOFT_CLIENT_SECRET ?? '',
    // 'common' admits work, school and personal accounts; 'organizations' only work and school. A
    // GUID pins one directory. This is the tenant the NODE's own app is registered in; a principal
    // who brings their own single-tenant app supplies its tenant with the client credentials.
    connectMicrosoftTenant: process.env.AIMEAT_CONNECT_MICROSOFT_TENANT ?? 'common',
    // Unset offers no Microsoft calendar: the operator names reading and writing, each on its own.
    connectMicrosoftCalendar: textList(process.env.AIMEAT_CONNECT_MICROSOFT_CALENDAR),
    // Anything but 'selected' is 'all': a typo must not narrow the reach to nothing in silence.
    connectMicrosoftFilesSites: process.env.AIMEAT_CONNECT_MICROSOFT_FILES_SITES === 'selected' ? 'selected' : 'all',
    connectLinkedinClientId: process.env.AIMEAT_CONNECT_LINKEDIN_CLIENT_ID ?? '',
    connectLinkedinClientSecret: process.env.AIMEAT_CONNECT_LINKEDIN_CLIENT_SECRET ?? '',
    connectXClientId: process.env.AIMEAT_CONNECT_X_CLIENT_ID ?? '',
    connectXClientSecret: process.env.AIMEAT_CONNECT_X_CLIENT_SECRET ?? '',
    connectFacebookClientId: process.env.AIMEAT_CONNECT_FACEBOOK_CLIENT_ID ?? '',
    connectFacebookClientSecret: process.env.AIMEAT_CONNECT_FACEBOOK_CLIENT_SECRET ?? '',
    connectFacebookConfigId: process.env.AIMEAT_CONNECT_FACEBOOK_CONFIG_ID ?? '',
    connectInstagramClientId: process.env.AIMEAT_CONNECT_INSTAGRAM_CLIENT_ID ?? '',
    connectInstagramClientSecret: process.env.AIMEAT_CONNECT_INSTAGRAM_CLIENT_SECRET ?? '',
    connectRedditClientId: process.env.AIMEAT_CONNECT_REDDIT_CLIENT_ID ?? '',
    connectRedditClientSecret: process.env.AIMEAT_CONNECT_REDDIT_CLIENT_SECRET ?? '',
    connectRedirectUri: process.env.AIMEAT_CONNECT_REDIRECT_URI ?? '',
    // A year by default. A value that is not a whole number of at least 30 days falls back to the
    // default, so a typo cannot empty the history overnight.
    connectPublishHistoryRetentionDays: retentionDays(process.env.AIMEAT_CONNECT_PUBLISH_HISTORY_RETENTION_DAYS),
    connectFakeBaseUrl: process.env.AIMEAT_CONNECT_FAKE_BASE_URL ?? '',

    // Running a LOCAL MCP server process. Opt-IN for a stronger version of the same reason: a
    // stdio record is code execution on this host, so a node that has never heard of the feature
    // must not start programs because somebody attached a record. An empty allowlist means
    // nothing runs, which is the safe reading rather than a bug.
    mcpStdioEnabled: process.env.AIMEAT_MCP_STDIO_ENABLED === 'true',
    mcpStdioAllowedCommands: textList(process.env.AIMEAT_MCP_STDIO_ALLOWED_COMMANDS),

    // What the node does with a call it proxies to an attached MCP server. The check and the digests
    // are on unless switched off; registry-only takes away what owners attached, so it is opt-in.
    mcpRemoteClassificationCheck: process.env.AIMEAT_MCP_REMOTE_CLASSIFICATION_CHECK !== 'false',
    mcpRemoteDigests: process.env.AIMEAT_MCP_REMOTE_DIGESTS !== 'false',
    mcpRemoteRegistryOnly: process.env.AIMEAT_MCP_REMOTE_REGISTRY_ONLY === 'true',
  };
}

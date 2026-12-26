/**
 * @file src/utils/env-config/sections-platform.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Realtime, load-balancer, extensions, generator, app-origin, cortex, portfolio, agent-scope, moderation, setup, consul, metrics config sections. Extracted from src/utils/env-config.ts to satisfy max-file-lines.
 * @version-history
 *   2026-12-26 — AIMEAT_PROTECT_ACCOUNT_NAMES (consumer accounts phase 4).
 *   v1.1.9 — 2026-12-26 — AIMEAT_CORTEX_PRIVATE_PARTS (off).
 *   v1.1.8 — 2026-12-25 — AIMEAT_MAX_CORTEX_PER_OWNER; it, AIMEAT_CORTEX_MAX_INSTALLED and
 *     AIMEAT_EXT_MAX_INSTALLED default to -1, automatic.
 *   2026-12-25 — AIMEAT_EXT_COMPONENT_NAMES (default shared) in the extensions section.
 *   v1.1.7 — 2026-12-23 — A secret entry gives its unset words and its partial form only; formatConfig
 *     masks by the setting's row (security review portion 50, C7).
 *   v1.1.6 — 2026-12-23 — AIMEAT_MSC_CENTRAL_URL's description says when the node contacts a Central.
 *   v1.1.5 — 2026-12-21 — AIMEAT_EXT_MAX_INSTALLED defaults to 500 and AIMEAT_MAX_EXTENSIONS_PER_OWNER to 100.
 *   v1.1.4 — 2026-11-07 — AIMEAT_MSC_CENTRAL_URL (default none) in the extensions section.
 *   v1.1.3 — 2026-11-06 — AIMEAT_EXT_ZIP_MAX_FILES (default 1000) in the extensions section.
 *   v1.1.2 — 2026-10-16 — The stated defaults of AIMEAT_EXT_INSTALL_ROLE (owner), AIMEAT_APP_ORIGIN_ENABLED (on for a public profile) and AIMEAT_DEFAULT_AGENT_SCOPES say what the loader does (QA audit D8-04).
 *   v1.1.1 — 2026-10-10 — The static TURN pair says it is removed in 4.0.0 (secaudit 2026-10-10 I2/I12/I13/I23).
 *   v1.1.0 — 2026-10-09 — AIMEAT_TURN_SECRET and AIMEAT_TURN_TTL_SECONDS; the static TURN pair is marked deprecated.
 *   v1.0.0 — 2026-07-13 — Extracted from env-config.ts (max-file-lines)
 */

import { SHIPPED_DEFAULT_AGENT_SCOPES, type AimeatConfig } from '../../config.js';
import type { ConfigSection } from './shared.js';
import { mask } from './shared.js';

export function platformSections(config: AimeatConfig): ConfigSection[] {
  return [
    {
      title: 'Realtime P2P',
      entries: [
        {
          envVar: 'AIMEAT_REALTIME_ENABLED',
          description: 'Enable realtime P2P signaling (WebRTC)',
          value: config.realtimeEnabled ? 'true' : 'false',
          defaultVal: 'true',
        },
        {
          envVar: 'AIMEAT_REALTIME_MAX_ROOMS',
          description: 'Maximum concurrent rooms',
          value: String(config.realtimeMaxRooms),
          defaultVal: '100',
        },
        {
          envVar: 'AIMEAT_REALTIME_MAX_PEERS_PER_ROOM',
          description: 'Maximum peers per room',
          value: String(config.realtimeMaxPeersPerRoom),
          defaultVal: '20',
        },
        {
          envVar: 'AIMEAT_REALTIME_ROOM_IDLE_TIMEOUT_MS',
          description: 'Room idle timeout (ms)',
          value: String(config.realtimeRoomIdleTimeoutMs),
          defaultVal: '3600000',
        },
        {
          envVar: 'AIMEAT_REALTIME_MAX_MESSAGE_SIZE',
          description: 'Maximum signaling message size (bytes)',
          value: String(config.realtimeMaxMessageSizeBytes),
          defaultVal: '16384',
        },
        {
          envVar: 'AIMEAT_REALTIME_RATE_LIMIT',
          description: 'Signaling messages per second per peer',
          value: String(config.realtimeRateLimitPerSecond),
          defaultVal: '50',
        },
        {
          envVar: 'AIMEAT_STUN_SERVERS',
          description: 'STUN server URLs (comma-separated)',
          value: config.stunServers.join(', '),
          defaultVal: 'stun:stun.l.google.com:19302',
        },
        {
          envVar: 'AIMEAT_TURN_SERVER',
          description: 'TURN relay server URL',
          value: config.turnServer ?? '(not set)',
          defaultVal: '(none)',
        },
        {
          envVar: 'AIMEAT_TURN_SECRET',
          description: 'TURN shared secret (coturn static-auth-secret); clients receive an expiring credential derived from it',
          value: '(not set)',
          defaultVal: '(none)',
        },
        {
          envVar: 'AIMEAT_TURN_TTL_SECONDS',
          description: 'Lifetime of a derived TURN credential in seconds',
          value: String(config.turnTtlSeconds),
          defaultVal: '3600',
        },
        {
          envVar: 'AIMEAT_TURN_USERNAME',
          description: 'TURN server username (deprecated, removed in 4.0.0: use AIMEAT_TURN_SECRET)',
          value: '(not set)',
          defaultVal: '(none)',
        },
        {
          envVar: 'AIMEAT_TURN_CREDENTIAL',
          description: 'TURN server credential (deprecated, removed in 4.0.0: use AIMEAT_TURN_SECRET)',
          value: '(not set)',
          defaultVal: '(none)',
        },
      ],
    },
    {
      title: 'Site Load Balancer',
      entries: [
        {
          envVar: 'AIMEAT_SITE_LB_ENABLED',
          description: 'Enable site template load balancing from origin',
          value: config.siteLbEnabled ? 'true' : 'false',
          defaultVal: 'false',
        },
        {
          envVar: 'AIMEAT_SITE_LB_ORIGIN_URL',
          description: 'Origin node URL to sync templates from',
          value: config.siteLbOriginUrl ?? '(not set)',
          defaultVal: '(none)',
        },
        {
          envVar: 'AIMEAT_SITE_LB_SYNC_INTERVAL_MIN',
          description: 'Sync interval (minutes)',
          value: String(config.siteLbSyncIntervalMin),
          defaultVal: '30',
        },
        {
          envVar: 'AIMEAT_SITE_LB_SYNC_ON_STARTUP',
          description: 'Sync template on node startup',
          value: config.siteLbSyncOnStartup ? 'true' : 'false',
          defaultVal: 'true',
        },
      ],
    },
    {
      title: 'Node Extensions (Sandboxed)',
      entries: [
        {
          envVar: 'AIMEAT_EXTENSIONS_ENABLED',
          description: 'Enable sandboxed extension system',
          value: config.extensionsEnabled ? 'true' : 'false',
          defaultVal: 'true',
        },
        {
          envVar: 'AIMEAT_EXT_MAX_MEMORY_MB',
          description: 'Max memory per extension isolate (MB)',
          value: String(config.extensionMaxMemoryMb),
          defaultVal: '64',
        },
        {
          envVar: 'AIMEAT_EXT_TIMEOUT_MS',
          description: 'Extension execution timeout (ms)',
          value: String(config.extensionTimeoutMs),
          defaultVal: '5000',
        },
        {
          envVar: 'AIMEAT_EXT_MAX_API_CALLS',
          description: 'Max API calls per extension invocation',
          value: String(config.extensionMaxApiCalls),
          defaultVal: '500',
        },
        {
          envVar: 'AIMEAT_EXT_MAX_CODE_SIZE_KB',
          description: 'Max extension code size (KB)',
          value: String(config.extensionMaxCodeSizeKb),
          defaultVal: '256',
        },
        {
          envVar: 'AIMEAT_EXT_ZIP_MAX_FILES',
          description: 'Max files in one extension or cortex ZIP, manifest included',
          value: String(config.extensionZipMaxFiles),
          defaultVal: '1000',
        },
        {
          envVar: 'AIMEAT_MSC_CENTRAL_URL',
          description: 'A Microservices Central the app-building guidance points builders at when an app outgrows an extension; the node contacts it only for an app (its extension calls a service, the node reads a service\'s roles)',
          value: config.microservicesCentralUrl || '(none)',
          defaultVal: '(none)',
        },
        {
          envVar: 'AIMEAT_EXT_MAX_INSTALLED',
          description: 'Max extensions people install on the node; -1 = accounts x AIMEAT_MAX_EXTENSIONS_PER_OWNER, at least 500; 0 = no new installs',
          value: String(config.extensionMaxInstalled),
          defaultVal: '-1',
        },
        {
          envVar: 'AIMEAT_EXT_INSTALL_ROLE',
          description: 'Role required to install extensions (operator | owner). A public node should run operator.',
          value: config.extInstallRole,
          defaultVal: 'owner',
        },
        {
          envVar: 'AIMEAT_EXT_COMPONENT_NAMES',
          description: 'Name of a new extension or cortex: shared (the plain name when free, else <owner>/<name>) or own (plain names belong to the operator)',
          value: config.extensionComponentNames,
          defaultVal: 'shared',
        },
        {
          envVar: 'AIMEAT_MAX_EXTENSIONS_PER_OWNER',
          description: 'Max extensions per owner when owner-role installs enabled',
          value: String(config.maxExtensionsPerOwner),
          defaultVal: '100',
        },
      ],
    },
    {
      title: 'App Origin Isolation (H-2)',
      entries: [
        {
          envVar: 'AIMEAT_APP_ORIGIN_ENABLED',
          description: 'Serve user apps from a separate *.apps.<domain> origin to isolate them from the operator session. Requires DNS + wildcard TLS. On by default when AIMEAT_SECURITY_PROFILE is public.',
          value: config.appOriginEnabled ? 'true' : 'false',
          defaultVal: config.securityProfile === 'public' ? 'true' : 'false',
        },
        {
          envVar: 'AIMEAT_APP_HOST',
          description: 'App origin host (e.g. apps.example.com) used when app origin isolation is enabled.',
          value: config.appHost,
          defaultVal: '',
        },
        {
          envVar: 'AIMEAT_PORTFOLIO_ORIGIN_ENABLED',
          description: 'Serve published portfolios standalone at <username>.portfolio.<domain>. Requires DNS + wildcard TLS.',
          value: config.portfolioOriginEnabled ? 'true' : 'false',
          defaultVal: 'false',
        },
        {
          envVar: 'AIMEAT_PORTFOLIO_HOST',
          description: 'Portfolio origin host (e.g. portfolio.example.com) used when the portfolio origin is enabled.',
          value: config.portfolioHost,
          defaultVal: '',
        },
      ],
    },
    {
      title: 'Cortex Extensions (Manifest-based)',
      entries: [
        {
          envVar: 'AIMEAT_CORTEX_ENABLED',
          description: 'Enable Cortex extension system',
          value: config.cortexEnabled ? 'true' : 'false',
          defaultVal: 'true',
        },
        {
          envVar: 'AIMEAT_CORTEX_MAX_INSTALLED',
          description: 'Max Cortex extensions people install on the node; -1 = accounts x AIMEAT_MAX_CORTEX_PER_OWNER, at least 50; 0 = no new installs',
          value: String(config.cortexMaxInstalled),
          defaultVal: '-1',
        },
        {
          envVar: 'AIMEAT_MAX_CORTEX_PER_OWNER',
          description: 'Max Cortex extensions per owner; -1 = 100, or no limit when AIMEAT_CORTEX_MAX_INSTALLED is set; does not bind the operator',
          value: String(config.maxCortexPerOwner),
          defaultVal: '-1',
        },
        {
          envVar: 'AIMEAT_CORTEX_PRIVATE_PARTS',
          description: 'What a private Cortex extension makes is visible to its own account only (extensions installed from then on)',
          value: config.cortexPrivateParts ? 'true' : 'false',
          defaultVal: 'false',
        },
        {
          envVar: 'AIMEAT_CORTEX_MAX_LIB_SIZE_KB',
          description: 'Max Cortex library size (KB)',
          value: String(config.cortexMaxLibSizeKb),
          defaultVal: '512',
        },
      ],
    },
    {
      title: 'Portfolio',
      entries: [
        {
          envVar: 'AIMEAT_PORTFOLIO',
          description: 'Enable portfolio feature',
          value: config.portfolioEnabled ? 'true' : 'false',
          defaultVal: 'true',
        },
        {
          envVar: 'AIMEAT_PORTFOLIO_MAX_SIZE_KB',
          description: 'Max portfolio size (KB)',
          value: String(config.portfolioMaxSizeKb),
          defaultVal: '512',
        },
        {
          envVar: 'AIMEAT_PORTFOLIO_MAX_IMAGES',
          description: 'Max portfolio images',
          value: String(config.portfolioMaxImages),
          defaultVal: '20',
        },
      ],
    },
    {
      title: 'Scoped Agent Capabilities',
      entries: [
        {
          envVar: 'AIMEAT_DEFAULT_AGENT_SCOPES',
          description: 'Default scopes granted to new agents',
          value: config.defaultAgentScopes.join(', '),
          defaultVal: SHIPPED_DEFAULT_AGENT_SCOPES.split(',').join(', '),
        },
        {
          envVar: 'AIMEAT_MAX_AGENT_SCOPES',
          description: 'Maximum allowed scopes (* = unlimited)',
          value: config.maxAgentScopes.join(', '),
          defaultVal: '*',
        },
        {
          envVar: 'AIMEAT_REGISTRATION_MODE',
          description: 'Who may get a new account: open, oauth (identity-provider sign-in or invitation), invite (member invitations only), provisioned (only the administration makes accounts), or closed',
          value: config.registrationMode,
          defaultVal: 'open',
        },
        {
          envVar: 'AIMEAT_PROTECT_ACCOUNT_NAMES',
          description: 'A new account cannot take a name that looks like this service, or the name of a deleted account',
          value: String(config.protectAccountNames),
          defaultVal: 'false',
        },
        {
          envVar: 'AIMEAT_MEMBERS_SEE_EACH_OTHER',
          description: 'Company node: every person of this node is in every other person\'s contacts, and a first message between them needs no approval',
          value: String(config.membersSeeEachOther),
          defaultVal: 'false',
        },
      ],
    },
    {
      title: 'Content Moderation',
      entries: [
        {
          envVar: 'AIMEAT_AUTO_HIDE_THRESHOLD',
          description: 'Flag count threshold to auto-hide content',
          value: String(config.autoHideThreshold),
          defaultVal: '5',
        },
      ],
    },
    {
      title: 'Setup Wizard',
      entries: [
        {
          envVar: 'AIMEAT_SETUP_ALLOWED_IPS',
          description: 'IPs allowed to access the setup wizard (comma-separated)',
          value: '(all)',
          defaultVal: '(all)',
        },
      ],
    },
    {
      title: 'Consul (Fleet Management)',
      entries: [
        {
          envVar: 'AIMEAT_CONSUL_ENABLED',
          description: 'Enable Consul config provider',
          value: config.consulEnabled ? 'true' : 'false',
          defaultVal: 'false',
        },
        {
          envVar: 'AIMEAT_CONSUL_URL',
          description: 'Consul agent URL',
          value: config.consulUrl,
          defaultVal: 'http://localhost:8500',
        },
        {
          envVar: 'AIMEAT_CONSUL_PREFIX',
          description: 'Consul KV prefix for config',
          value: config.consulPrefix,
          defaultVal: 'aimeat/config',
        },
        {
          envVar: 'AIMEAT_CONSUL_TOKEN',
          description: 'Consul ACL token',
          value: '(not set)',
          defaultVal: '(none)',
          masked: mask(config.consulToken ?? ''),
        },
        {
          envVar: 'AIMEAT_CONSUL_WATCH_INTERVAL',
          description: 'Config watch polling interval (seconds)',
          value: String(config.consulWatchIntervalSeconds),
          defaultVal: '30',
        },
        {
          envVar: 'AIMEAT_CONSUL_DATACENTER',
          description: 'Consul datacenter',
          value: config.consulDatacenter || '(default)',
          defaultVal: '(default)',
        },
      ],
    },
    {
      title: 'Metrics & Observability',
      entries: [
        {
          envVar: 'AIMEAT_STATS_ENABLED',
          description: 'Enable stats endpoint (GET /v1/stats)',
          value: config.statsEnabled ? 'true' : 'false',
          defaultVal: 'true',
        },
        {
          envVar: 'AIMEAT_STATS_ACCESS',
          description: 'Stats access level (public | authenticated | operator)',
          value: config.statsAccess,
          defaultVal: 'public',
        },
        {
          envVar: 'AIMEAT_METRICS_ENABLED',
          description: 'Enable Prometheus metrics endpoint (GET /v1/metrics)',
          value: config.metricsEnabled ? 'true' : 'false',
          defaultVal: 'false',
        },
        {
          envVar: 'AIMEAT_METRICS_ACCESS',
          description: 'Metrics access level (public | authenticated | operator)',
          value: config.metricsAccess,
          defaultVal: 'operator',
        },
      ],
    },
  ];
}

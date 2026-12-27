/**
 * @file src/config/node-limits.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator settings that keep one account's use of what the node shares from reaching
 *   every other account: unused MCP client registrations, the email form of device authorization,
 *   the per-app labels a removed app holds, and the private SMTP hosts a company may send through.
 *   Its own file because config.ts and config-types.ts are at the line ceiling. Each limit has a
 *   value that turns it off (0, or false), and each is a row in services/config/internal/schema-node-limits.ts,
 *   so it is set from the Config tab or through chat (PUT /v1/admin/config).
 * @structure NodeLimitsConfig · nodeLimitsDefaults()
 * @usage
 *   import { nodeLimitsDefaults } from './node-limits.js';
 *   const config = { ...nodeLimitsDefaults(), ... };
 * @version-history
 *   2026-12-26 — maxCompaniesPerOwner (100): the most companies one account has (security review portion 79).
 *   2026-12-26 — cortexPrivateParts (off): the parts of a cortex take its visibility (Jouni, 2026-12-25).
 *   2026-12-25 — maxCortexPerOwner (-1, automatic): the most cortexes one account installs (Jouni, 2026-12-25).
 *   2026-12-24 — reuseCatalogues: the open data catalogues a material search asks (content reuse).
 *   2026-12-23 — federationCatalogueMaxPerPeer, federationReplicasMaxPerPeer, federationReplicatesPerMinute
 *     and federationBroadcastsPerHour: what one linked node may leave here (security review portion 48).
 *   2026-12-23 — A list setting is read by textList: comma-separated, or a JSON array (security review
 *     portion 50, C1).
 *   2026-12-23 — scheduleMaxInputKb (256): the size of what one schedule stores (security review portion 40).
 *   2026-12-20 — appVersionKeep (50) and appVersionMaxAgeDays (0, no age limit): how long an app's
 *     published versions are kept (services/app/version-retention.ts, wish-sovellusten-versiohistorian-s-ilytys).
 *   2026-12-14 — exportTurnMinutes: one export job's time limit in the node's export queue, after which
 *     it yields to a waiting job (decision of 2026-12-14 on the M4 security review's fair queue).
 *   2026-12-04 — realtimeVisitorRooms and realtimeVisitorJoinsPerMinute: a room its creator opened to
 *     visitors who are not signed in (wish-reaaliaikahuoneen-luoja-saa-avata-huoneen-kirjautumattomille).
 *   2026-12-24 — backupDir: where the server's own backups are kept.
 *   2026-11-26 — exportDir, exportKeepDays, exportVolumeMb, exportMaxDiskGb: the owner data export as a
 *     background job (wish-owner-data-export-as-a-chosen-parts-background-job).
 *   2026-11-25 — mcpToolAnswerChars: the size of one tool answer is a setting, default 250 000.
 *   2026-12-11 — mcpListenStreamsPerPrincipal, mcpListenStreamsPerOwner and mcpListenStreamsTotal
 *     (secaudit2026nov23 round 1, mcp/modern-endpoint.ts:serve:listen-stre).
 *   2026-11-08 — mcpLegacySessionsPerOwner (secaudit2026nov08 round 14, mcp-legacy-session-node-cap-evicts-other-owners).
 *   2026-11-04 — dbRequestStatementMs (codebase analysis 2026-11-03, item C8), mcpLegacySessionsPerPrincipal
 *     and mcpLegacySessionsTotal (item C5).
 *   2026-10-31 — scheduleMaxPerOwner, scheduleMinIntervalSeconds and realtimeRoomsPerOwner
 *     (secaudit2026oct31w2 round 10, f-2026aug-dos-ratelimit-2 and -3).
 *   2026-10-29 — federationResolveMaxPeers (secaudit2026oct26 round 8c, federation-03).
 *   2026-10-29 — federationPeeringRequestDays (secaudit2026oct26 round 8c, federation-06).
 *   v1.4.0 — 2026-10-27 — federationIntroductionsPerHour (secaudit2026oct26, unbounded pending peering requests).
 *   2026-10-27 — realtimeEchatMaxRooms and realtimeMaxDocsPerRoom (secaudit2026oct26,
 *     anonymous-room-cap-exhaustion and yjsSnapshots:unbounded).
 *   v1.4.0 — 2026-10-27 — appRendersAtOnce (secaudit2026oct26, on-demand-render-no-node-slot-or-deadline).
 *   v1.3.0 — 2026-10-25 — appHeldLabelDays and appHeldLabelsPerOwner (secaudit2026oct22, app-label-recycled-after-delete).
 *   v1.2.0 — 2026-10-25 — companySmtpPrivateHosts (secaudit2026oct22, sendAsCompany:smtp-host-address-class).
 *   v1.1.0 — 2026-10-25 — deviceAuthEmailLimit and deviceAuthEmailMax (secaudit2026oct22,
 *     device-authorize-email-owner-oracle).
 *   v1.0.0 — 2026-10-25 — Initial (secaudit2026oct22): mcpUnusedClientDays.
 */
import { textList } from './list-text.js';

/** Declared here, not picked from AimeatConfig, so this file imports no config type (config/decide.ts gives the reason). */
export interface NodeLimitsConfig {
  /**
   * Days after which a dynamically registered MCP OAuth client (POST /v1/mcp/register) that holds no
   * refresh token and no remembered approval is deleted by the daily core job mcp-client-cleanup.
   * AIMEAT_MCP_UNUSED_CLIENT_DAYS, default 30; 0 keeps every registration.
   */
  mcpUnusedClientDays: number;
  /**
   * Whether the email form of device authorization (POST /v1/agents/device-authorize with `owner`
   * an email address) is counted per network address. AIMEAT_DEVICE_AUTHORIZE_EMAIL_LIMIT, default
   * on; off is no limit. The account-name form is never counted.
   */
  deviceAuthEmailLimit: boolean;
  /** How many email-form requests one network address may make in 10 minutes while the limit is on.
   *  AIMEAT_DEVICE_AUTHORIZE_EMAIL_MAX, default 20 (the contacts lookup allowance per account). */
  deviceAuthEmailMax: number;
  /**
   * The mail servers a company may send through although they are on a private network: host names,
   * addresses, or networks in CIDR form (`mail.internal`, `10.0.5.7`, `10.0.5.0/24`). A company's SMTP
   * host outside public address space and outside this list is refused (services/company/
   * smtp-host-check.ts). Loopback stays allowed on a node in local mode. AIMEAT_COMPANY_SMTP_PRIVATE_HOSTS,
   * comma separated, default empty.
   */
  companySmtpPrivateHosts: string[];
  /**
   * The open data catalogues a material search asks beside the AIMEAT nodes (services/reuse/internal/catalogues.ts):
   * `avoindata` (avoindata.suomi.fi) and `europa` (data.europa.eu). Only the words of the search leave
   * this node. AIMEAT_REUSE_CATALOGUES, comma separated, default both; set and empty asks none.
   */
  reuseCatalogues: string[];
  /**
   * Days a removed app's own address (its per-app label) stays held for its owner before the daily
   * core job held-label-release releases it for anyone (services/subdomain/held-app-labels.ts).
   * AIMEAT_APP_HELD_LABEL_DAYS, default 90; 0 holds it until the operator releases it.
   */
  appHeldLabelDays: number;
  /**
   * The most held addresses one owner keeps; past it the one held longest is released first.
   * AIMEAT_APP_HELD_LABELS_PER_OWNER, default 20; 0 is no limit.
   */
  appHeldLabelsPerOwner: number;
  /**
   * The newest published versions of each app the node keeps; older ones are removed after a publish
   * and by the daily core job app-version-retention (services/app/version-retention.ts). The live, the
   * first, the Design Book kept version and every single-licence version always stay. AIMEAT_APP_VERSION_KEEP, default 50; 0 keeps all.
   */
  appVersionKeep: number;
  /**
   * Days a published version of an app is kept; older ones are removed the same way, with the same
   * versions always kept. AIMEAT_APP_VERSION_MAX_AGE_DAYS, default 0, which is no age limit.
   */
  appVersionMaxAgeDays: number;
  /**
   * Introductions that end in a pending peering request, per network address and hour
   * (POST /v1/federation/peer/introduce takes no sign-in). AIMEAT_FEDERATION_INTRODUCTIONS_PER_HOUR,
   * default 30; 0 is no limit (secaudit2026oct26).
   */
  federationIntroductionsPerHour: number;
  /**
   * Days a peering request another node left here (an introduction) waits for the operator's answer;
   * past it the request expires and is deleted. AIMEAT_FEDERATION_PEERING_REQUEST_DAYS, default 30;
   * 0 is never (secaudit2026oct26 round 8c).
   */
  federationPeeringRequestDays: number;
  /**
   * The most peers one GET /v1/federation/resolve/:gaii asks, for an identity that names no node this
   * node knows (that route takes no sign-in). AIMEAT_FEDERATION_RESOLVE_MAX_PEERS, default 500, above
   * any real peer count; 0 is no limit (secaudit2026oct26 round 8c).
   */
  federationResolveMaxPeers: number;
  /**
   * The most catalogue entries this node keeps of one linked node: the actions of a peer's catalogue
   * sync, and apart from them the entries of a genesis peer. Past it a new entry is not stored and the
   * answer says which. AIMEAT_FEDERATION_CATALOGUE_MAX_PER_PEER, default 5000, far above what one node
   * publishes; 0 is no limit (security review portion 48).
   */
  federationCatalogueMaxPerPeer: number;
  /**
   * The most memory copies this node keeps of one linked node. Past it a NEW copy is refused; a copy
   * that is here is still updated and removed. AIMEAT_FEDERATION_REPLICAS_MAX_PER_PEER, default 50000,
   * fifty accounts at the default of 1000 keys each; 0 is no limit (security review portion 48).
   */
  federationReplicasMaxPerPeer: number;
  /**
   * The memory copies one linked node may send in a minute. AIMEAT_FEDERATION_REPLICATES_PER_MINUTE,
   * default 6000, a hundred a second: the sender sends one at a time and waits for each answer. 0 is no
   * limit (security review portion 48).
   */
  federationReplicatesPerMinute: number;
  /**
   * The broadcasts one linked node may send in an hour. Each one is stored once for every person here.
   * AIMEAT_FEDERATION_BROADCASTS_PER_HOUR, default 60; 0 is no limit (security review portion 48).
   */
  federationBroadcastsPerHour: number;
  /**
   * The most rooms anonymous echat visitors may hold open together, inside realtime.max_rooms, so
   * visitors without an account cannot take every room the node's apps use.
   * AIMEAT_REALTIME_ECHAT_MAX_ROOMS, default 50; 0 is no separate limit.
   */
  realtimeEchatMaxRooms: number;
  /**
   * The most shared documents one realtime room keeps the latest state of for late joiners
   * (services/realtime/internal/yjs.ts). AIMEAT_REALTIME_MAX_DOCS_PER_ROOM, default 64; 0 is no limit.
   */
  realtimeMaxDocsPerRoom: number;
  /**
   * On-demand renders (an app screenshot asked for now, a Design Book bench) running at once on the
   * node, each holding a headless browser (services/headless/slots.ts). AIMEAT_APP_RENDERS_AT_ONCE,
   * default 4; 0 is no limit.
   */
  appRendersAtOnce: number;
  /**
   * The most schedules one owner keeps, their agents' and apps' included (services/schedule-record/load-limits.ts).
   * AIMEAT_SCHEDULE_MAX_PER_OWNER, default 1000; 0 is no limit. Schedules that exist stay; the limit
   * decides only the next one (secaudit2026oct31w2 round 10).
   */
  scheduleMaxPerOwner: number;
  /**
   * The most cortexes one account installs, package installs included (services/quota/install-quotas.ts).
   * AIMEAT_MAX_CORTEX_PER_OWNER, default -1, automatic: 100, and no limit per account where the operator
   * set the node-wide number. A number set is the limit as it is; 0 leaves installing to an operator's
   * account, which it never binds. An account already past it keeps what it has: only one more new
   * install is refused.
   */
  maxCortexPerOwner: number;
  /**
   * The most companies one account has (services/company/company-service.ts createCompany).
   * AIMEAT_MAX_COMPANIES_PER_OWNER, default 100; 0 is no limit. Companies that exist stay; the limit
   * decides only the next one.
   */
  maxCompaniesPerOwner: number;
  /**
   * The parts of a cortex installed from now on take its visibility (services/cortex/parts.ts).
   * AIMEAT_CORTEX_PRIVATE_PARTS, default false: they are public whatever the cortex says, because the
   * visitors of an app may read them. A cortex installed while it was off keeps its public parts until
   * its account sets the visibility.
   */
  cortexPrivateParts: boolean;
  /**
   * The shortest gap, in seconds, between two runs of a schedule made or re-timed from now on.
   * AIMEAT_SCHEDULE_MIN_INTERVAL_SECONDS, default 60, so every per-minute schedule keeps working; 0 is
   * no limit. A schedule that exists keeps its time (secaudit2026oct31w2 round 10).
   */
  scheduleMinIntervalSeconds: number;
  /**
   * The most kB one schedule stores as its input, prompt and run limits (services/schedule-record/load-limits.ts).
   * AIMEAT_SCHEDULE_MAX_INPUT_KB, default 256; 0 is no limit. A schedule stored over it goes on working
   * and can be paused, made smaller or deleted (security review portion 40, F-5ec6a6c37e).
   */
  scheduleMaxInputKb: number;
  /**
   * The most realtime rooms one owner holds open together, their agents' included, inside
   * realtime.max_rooms. AIMEAT_REALTIME_ROOMS_PER_OWNER, default 50; 0 is no separate limit
   * (secaudit2026oct31w2 round 10).
   */
  realtimeRoomsPerOwner: number;
  /**
   * May the creator of a realtime room open that one room to visitors who are not signed in
   * (open_to_visitors on POST /v1/realtime/rooms)? AIMEAT_REALTIME_VISITOR_ROOMS, default false, so a
   * node admits no connection without a credential until its operator turns this on. It is read at
   * each upgrade: turned off, no new visitor joins, and the visitors already in a room stay until
   * they leave. A node that shows its content to signed-in accounts only admits no visitor either way.
   */
  realtimeVisitorRooms: boolean;
  /**
   * Connections without a credential one network address may open to visitor rooms per minute.
   * AIMEAT_REALTIME_VISITOR_JOINS_PER_MINUTE, default 120, because the phones of one hall share one
   * address; 0 is no limit. A room's own max_peers and the message limits hold besides.
   */
  realtimeVisitorJoinsPerMinute: number;
  /**
   * The PostgreSQL statement limit, in milliseconds, for a statement made while an HTTP request is
   * being answered (utils/request-context.ts onRequestPath). AIMEAT_DB_REQUEST_STATEMENT_MS, default
   * 120000, which is the pool's own limit (storage/providers/postgres-kysely/pool-limits.ts), so
   * nothing changes until an operator sets another value; 0 is no limit. Jobs, sweeps and work a
   * request left running keep the pool's limit. SQLite has no statement limit (codebase analysis
   * 2026-11-03, item C8).
   */
  dbRequestStatementMs: number;
  /**
   * The most 2025-era MCP sessions one principal keeps open (mcp/legacy-sessions.ts). Past it, a new
   * session closes that principal's least recently used one, whose client re-initializes, as after
   * the idle limit. AIMEAT_MCP_LEGACY_SESSIONS_PER_PRINCIPAL, default 100; 0 is no limit (codebase
   * analysis 2026-11-03, item C5).
   */
  mcpLegacySessionsPerPrincipal: number;
  /**
   * The most 2025-era MCP sessions one account's principals keep open together (the owner and all of
   * their agents). Past it, a new session closes that account's least recently used one.
   * AIMEAT_MCP_LEGACY_SESSIONS_PER_OWNER, default 300; 0 is no limit (secaudit2026nov08 round 14).
   */
  mcpLegacySessionsPerOwner: number;
  /**
   * The most 2025-era MCP sessions the node keeps open in all. Past it, a new session closes the least
   * recently used one of the account holding the most sessions. AIMEAT_MCP_LEGACY_SESSIONS_TOTAL,
   * default 1000; 0 is no limit (codebase analysis 2026-11-03, item C5; secaudit2026nov08 round 14).
   */
  mcpLegacySessionsTotal: number;
  /**
   * The most MCP 2026-07-28 listen streams one principal keeps open (mcp/listen-stream-caps.ts). Each
   * holds an McpServer, about 2.3 MB. Past it, a new stream closes that principal's oldest one, whose
   * client opens a new one. AIMEAT_MCP_LISTEN_STREAMS_PER_PRINCIPAL, default 10; 0 is no limit
   * (secaudit2026nov23 round 1).
   */
  mcpListenStreamsPerPrincipal: number;
  /**
   * The most MCP 2026-07-28 listen streams one account's principals keep open together. Past it, a new
   * stream closes that account's oldest one. AIMEAT_MCP_LISTEN_STREAMS_PER_OWNER, default 30; 0 is no
   * limit (secaudit2026nov23 round 1).
   */
  mcpListenStreamsPerOwner: number;
  /**
   * The most MCP 2026-07-28 listen streams the process keeps open in all. Past it, a new stream closes
   * the oldest one of the account holding the most. AIMEAT_MCP_LISTEN_STREAMS_TOTAL, default 500; 0 is
   * no limit (secaudit2026nov23 round 1).
   */
  mcpListenStreamsTotal: number;
  /**
   * Characters of text one tool answer may hold (models/answer-budget.ts): a batch of records stops
   * at it, the usage report counts the answers over it, and every tool declares it to the client so
   * Claude Code passes an answer of that size to the model as text. AIMEAT_MCP_TOOL_ANSWER_CHARS,
   * default 250000; 0 is no limit.
   */
  mcpToolAnswerChars: number;
  /**
   * The folder the owner data export writes its ZIP volumes into (services/owner-export/), one folder
   * per account under it. On the data disk, never the system temp folder: an export can be gigabytes.
   * AIMEAT_EXPORT_DIR, default ./data/exports under the working directory.
   */
  exportDir: string;
  /** The folder the server's own backups are kept in (services/node-backup/). AIMEAT_BACKUP_DIR,
   *  default ./data/backups under the working directory. */
  backupDir: string;
  /** Days a finished export waits for its download before the hourly sweep removes it.
   *  AIMEAT_EXPORT_KEEP_DAYS, default 7, 1 to 90. */
  exportKeepDays: number;
  /** The most bytes one ZIP volume of an export holds, in megabytes; a larger export is several volumes,
   *  so one broken download costs one volume. AIMEAT_EXPORT_VOLUME_MB, default 1024, 16 to 4096. */
  exportVolumeMb: number;
  /** The most disk all exports waiting for their download take together, in gigabytes. An export whose
   *  estimate does not fit is refused before it starts. AIMEAT_EXPORT_MAX_DISK_GB, default 50; 0 is no
   *  limit (the free disk is still checked). */
  exportMaxDiskGb: number;
  /** Minutes one export job runs before it yields the node's one export slot to a waiting job and goes
   *  to the back of the queue (services/owner-export/runner.ts); a job alone in the queue keeps running.
   *  AIMEAT_EXPORT_TURN_MINUTES, default 15, 0 to 1440; 0 is no limit. */
  exportTurnMinutes: number;
}

/** A whole number from the environment, or the default when it is unset or not a whole number of 0 or more. */
function wholeOr(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return raw !== undefined && raw.trim() !== '' && Number.isInteger(n) && n >= 0 ? n : fallback;
}

export function nodeLimitsDefaults(env: NodeJS.ProcessEnv = process.env): NodeLimitsConfig {
  return {
    mcpUnusedClientDays: wholeOr(env.AIMEAT_MCP_UNUSED_CLIENT_DAYS, 30),
    deviceAuthEmailLimit: env.AIMEAT_DEVICE_AUTHORIZE_EMAIL_LIMIT !== 'false',
    deviceAuthEmailMax: Math.max(1, wholeOr(env.AIMEAT_DEVICE_AUTHORIZE_EMAIL_MAX, 20)),
    companySmtpPrivateHosts: textList(env.AIMEAT_COMPANY_SMTP_PRIVATE_HOSTS),
    reuseCatalogues: env.AIMEAT_REUSE_CATALOGUES === undefined ? ['avoindata', 'europa'] : textList(env.AIMEAT_REUSE_CATALOGUES),
    appHeldLabelDays: wholeOr(env.AIMEAT_APP_HELD_LABEL_DAYS, 90),
    appHeldLabelsPerOwner: wholeOr(env.AIMEAT_APP_HELD_LABELS_PER_OWNER, 20),
    appVersionKeep: wholeOr(env.AIMEAT_APP_VERSION_KEEP, 50),
    appVersionMaxAgeDays: wholeOr(env.AIMEAT_APP_VERSION_MAX_AGE_DAYS, 0),
    federationIntroductionsPerHour: wholeOr(env.AIMEAT_FEDERATION_INTRODUCTIONS_PER_HOUR, 30),
    federationPeeringRequestDays: wholeOr(env.AIMEAT_FEDERATION_PEERING_REQUEST_DAYS, 30),
    federationResolveMaxPeers: wholeOr(env.AIMEAT_FEDERATION_RESOLVE_MAX_PEERS, 500),
    federationCatalogueMaxPerPeer: wholeOr(env.AIMEAT_FEDERATION_CATALOGUE_MAX_PER_PEER, 5000),
    federationReplicasMaxPerPeer: wholeOr(env.AIMEAT_FEDERATION_REPLICAS_MAX_PER_PEER, 50_000),
    federationReplicatesPerMinute: wholeOr(env.AIMEAT_FEDERATION_REPLICATES_PER_MINUTE, 6000),
    federationBroadcastsPerHour: wholeOr(env.AIMEAT_FEDERATION_BROADCASTS_PER_HOUR, 60),
    realtimeEchatMaxRooms: wholeOr(env.AIMEAT_REALTIME_ECHAT_MAX_ROOMS, 50),
    realtimeMaxDocsPerRoom: wholeOr(env.AIMEAT_REALTIME_MAX_DOCS_PER_ROOM, 64),
    appRendersAtOnce: wholeOr(env.AIMEAT_APP_RENDERS_AT_ONCE, 4),
    scheduleMaxPerOwner: wholeOr(env.AIMEAT_SCHEDULE_MAX_PER_OWNER, 1000),
    maxCortexPerOwner: wholeOr(env.AIMEAT_MAX_CORTEX_PER_OWNER, -1),
    maxCompaniesPerOwner: wholeOr(env.AIMEAT_MAX_COMPANIES_PER_OWNER, 100),
    cortexPrivateParts: env.AIMEAT_CORTEX_PRIVATE_PARTS === 'true',
    scheduleMinIntervalSeconds: wholeOr(env.AIMEAT_SCHEDULE_MIN_INTERVAL_SECONDS, 60),
    scheduleMaxInputKb: wholeOr(env.AIMEAT_SCHEDULE_MAX_INPUT_KB, 256),
    realtimeRoomsPerOwner: wholeOr(env.AIMEAT_REALTIME_ROOMS_PER_OWNER, 50),
    realtimeVisitorRooms: env.AIMEAT_REALTIME_VISITOR_ROOMS === 'true',
    realtimeVisitorJoinsPerMinute: wholeOr(env.AIMEAT_REALTIME_VISITOR_JOINS_PER_MINUTE, 120),
    dbRequestStatementMs: wholeOr(env.AIMEAT_DB_REQUEST_STATEMENT_MS, 120_000),
    mcpLegacySessionsPerPrincipal: wholeOr(env.AIMEAT_MCP_LEGACY_SESSIONS_PER_PRINCIPAL, 100),
    mcpLegacySessionsPerOwner: wholeOr(env.AIMEAT_MCP_LEGACY_SESSIONS_PER_OWNER, 300),
    mcpLegacySessionsTotal: wholeOr(env.AIMEAT_MCP_LEGACY_SESSIONS_TOTAL, 1000),
    mcpListenStreamsPerPrincipal: wholeOr(env.AIMEAT_MCP_LISTEN_STREAMS_PER_PRINCIPAL, 10),
    mcpListenStreamsPerOwner: wholeOr(env.AIMEAT_MCP_LISTEN_STREAMS_PER_OWNER, 30),
    mcpListenStreamsTotal: wholeOr(env.AIMEAT_MCP_LISTEN_STREAMS_TOTAL, 500),
    mcpToolAnswerChars: wholeOr(env.AIMEAT_MCP_TOOL_ANSWER_CHARS, 250_000),
    backupDir: (env.AIMEAT_BACKUP_DIR ?? '').trim() || './data/backups',
    exportDir: (env.AIMEAT_EXPORT_DIR ?? '').trim() || './data/exports',
    exportKeepDays: Math.min(90, Math.max(1, wholeOr(env.AIMEAT_EXPORT_KEEP_DAYS, 7))),
    exportVolumeMb: Math.min(4096, Math.max(16, wholeOr(env.AIMEAT_EXPORT_VOLUME_MB, 1024))),
    exportMaxDiskGb: wholeOr(env.AIMEAT_EXPORT_MAX_DISK_GB, 50),
    exportTurnMinutes: Math.min(1440, wholeOr(env.AIMEAT_EXPORT_TURN_MINUTES, 15)),
  };
}

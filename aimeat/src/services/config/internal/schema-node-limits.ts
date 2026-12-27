/**
 * @file src/services/config/internal/schema-node-limits.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The config rows of the limits in config/node-limits.ts. Its own file because
 *   config-schema.ts is at the line ceiling; spread into the schema after the MCP rows. Every row is
 *   mutable, so the operator changes it from the Config tab or through chat (PUT /v1/admin/config),
 *   and every limit has the value that turns it off.
 * @structure NODE_LIMITS_CONFIG_FIELDS
 * @usage import { NODE_LIMITS_CONFIG_FIELDS } from './schema-node-limits.js';
 * @version-history
 *   2026-12-26 — cortex.private_parts (off) (Jouni, 2026-12-25).
 *   2026-12-26 — companies.max_per_owner (100, 0 = no limit) (security review portion 79, F-848f8aaf49).
 *   2026-12-25 — cortex.max_per_owner (-1, automatic) (Jouni, 2026-12-25).
 *   2026-12-24 — reuse.catalogues (content reuse).
 *   2026-12-23 — federation.catalogue_max_per_peer, federation.replicas_max_per_peer,
 *     federation.replicates_per_minute and federation.broadcasts_per_hour (security review portion 48).
 *   2026-12-23 — schedules.max_input_kb (security review portion 40, F-5ec6a6c37e).
 *   2026-12-20 — apps.version_keep (50) and apps.version_max_age_days (0): how long an app's published
 *     versions are kept (services/app/version-retention.ts).
 *   2026-12-14 — storage.export_turn_minutes: one export job's time limit while another job waits.
 *   2026-12-11 — realtime.echat_max_rooms counts every echat room: an account of the node now joins
 *     one with its sign-in, into a room made the same way as an anonymous one.
 *   2026-12-11 — mcp.listen_streams_per_principal, mcp.listen_streams_per_owner and
 *     mcp.listen_streams_total (secaudit2026nov23 round 1).
 *   2026-12-04 — realtime.visitor_rooms and realtime.visitor_joins_per_minute.
 *   2026-12-24 — storage.backup_dir.
 *   2026-11-26 — storage.export_dir, storage.export_keep_days, storage.export_volume_mb and
 *     storage.export_max_disk_gb (wish-owner-data-export-as-a-chosen-parts-background-job).
 *   2026-11-25 — mcp.tool_answer_chars.
 *   2026-11-08 — mcp.legacy_sessions_per_owner (secaudit2026nov08 round 14).
 *   2026-11-04 — storage.request_statement_ms (codebase analysis 2026-11-03, item C8),
 *     mcp.legacy_sessions_per_principal and mcp.legacy_sessions_total (item C5).
 *   2026-10-31 — schedules.max_per_owner, schedules.min_interval_seconds and realtime.rooms_per_owner
 *     (secaudit2026oct31w2 round 10, f-2026aug-dos-ratelimit-2 and -3).
 *   2026-10-29 — federation.resolve_max_peers (secaudit2026oct26 round 8c, federation-03).
 *   2026-10-29 — federation.peering_request_days (secaudit2026oct26 round 8c, federation-06).
 *   v1.4.0 — 2026-10-27 — federation.introductions_per_hour (secaudit2026oct26, unbounded pending peering requests).
 *   2026-10-27 — realtime.echat_max_rooms and realtime.max_docs_per_room (secaudit2026oct26).
 *   v1.4.0 — 2026-10-27 — apps.renders_at_once (secaudit2026oct26, on-demand-render-no-node-slot-or-deadline).
 *   v1.3.0 — 2026-10-25 — apps.held_label_days and apps.held_labels_per_owner (secaudit2026oct22,
 *     app-label-recycled-after-delete).
 *   v1.2.0 — 2026-10-25 — email.company_smtp_private_hosts (secaudit2026oct22, sendAsCompany:smtp-host-address-class).
 *   v1.1.0 — 2026-10-25 — auth.device_authorize_email_limit and auth.device_authorize_email_max
 *     (secaudit2026oct22, device-authorize-email-owner-oracle).
 *   v1.0.0 — 2026-10-25 — Initial (secaudit2026oct22): mcp.unused_client_days.
 */
import type { NodeLimitsConfig } from '../../../config/node-limits.js';
import { CATALOGUES } from '../../reuse/contract.js';
import type { ConfigFieldShape } from '../field-def.js';

/** A whole number of 0 or more, where 0 turns the limit off. */
const wholeOrOff = (v: unknown): boolean => typeof v === 'number' && Number.isInteger(v) && v >= 0;

export const NODE_LIMITS_CONFIG_FIELDS: ConfigFieldShape<keyof NodeLimitsConfig>[] = [
  { key: 'mcpUnusedClientDays', dotPath: 'mcp.unused_client_days', envVar: 'AIMEAT_MCP_UNUSED_CLIENT_DAYS', type: 'number', validate: wholeOrOff, immutable: false,
    description: 'Days after which an MCP client registration that no sign-in finished (no refresh token, no remembered approval) is deleted by the daily cleanup. A client that is in use is never deleted. 0 keeps every registration',
    range: '0-3650' },
  { key: 'deviceAuthEmailLimit', dotPath: 'auth.device_authorize_email_limit', envVar: 'AIMEAT_DEVICE_AUTHORIZE_EMAIL_LIMIT', type: 'boolean', validate: v => typeof v === 'boolean', immutable: false,
    description: 'Count the email form of an agent connection (an account named by its email address) per network address, so nobody can test many addresses for an account here. Off is no limit. The account-name form is never counted' },
  { key: 'deviceAuthEmailMax', dotPath: 'auth.device_authorize_email_max', envVar: 'AIMEAT_DEVICE_AUTHORIZE_EMAIL_MAX', type: 'number', validate: v => typeof v === 'number' && Number.isInteger(v) && v >= 1, immutable: false,
    description: 'Email-form agent connections one network address may start in 10 minutes while the limit is on',
    range: '1-1000' },
  { key: 'companySmtpPrivateHosts', dotPath: 'email.company_smtp_private_hosts', envVar: 'AIMEAT_COMPANY_SMTP_PRIVATE_HOSTS', type: 'object', list: true,
    validate: v => Array.isArray(v) && v.every(s => typeof s === 'string' && s.trim() !== '' && !s.includes(',') && s.length <= 253), immutable: false,
    description: 'Mail servers on a private network that a company may send through: host names, addresses or networks (10.0.5.0/24), one per line (comma separated in the environment). Any other private address is refused. Empty: public mail servers only, and loopback on a local node' },
  { key: 'reuseCatalogues', dotPath: 'reuse.catalogues', envVar: 'AIMEAT_REUSE_CATALOGUES', type: 'object', list: true,
    validate: v => Array.isArray(v) && v.every(s => (CATALOGUES as readonly unknown[]).includes(s)), immutable: false,
    description: 'Open data catalogues a search for material also asks: avoindata (avoindata.suomi.fi) and europa (data.europa.eu), one per line (comma separated in the environment). Only the words of the search are sent there, no account and no name of this node. Empty: no catalogue is asked' },
  { key: 'appHeldLabelDays', dotPath: 'apps.held_label_days', envVar: 'AIMEAT_APP_HELD_LABEL_DAYS', type: 'number', validate: wholeOrOff, immutable: false,
    description: 'Days a removed app\'s own address stays held for its owner, so no other owner\'s app is served where its visitors\' browser data is. Then the daily job releases it. 0 holds it until you release it on the Subdomains page',
    range: '0-3650' },
  { key: 'appHeldLabelsPerOwner', dotPath: 'apps.held_labels_per_owner', envVar: 'AIMEAT_APP_HELD_LABELS_PER_OWNER', type: 'number', validate: wholeOrOff, immutable: false,
    description: 'The most held addresses of removed apps one owner keeps; past it the one held longest is released first. 0 = no limit',
    range: '0-10000' },
  { key: 'appVersionKeep', dotPath: 'apps.version_keep', envVar: 'AIMEAT_APP_VERSION_KEEP', type: 'number', validate: wholeOrOff, immutable: false,
    description: 'The newest published versions of each app that are kept. Older ones are removed after the next publish and by the daily job at 04:23. The live version, the first version, the version its owner kept for the Design Book and every version bought with a single licence always stay. 0 keeps every version',
    range: '0-100000' },
  { key: 'appVersionMaxAgeDays', dotPath: 'apps.version_max_age_days', envVar: 'AIMEAT_APP_VERSION_MAX_AGE_DAYS', type: 'number', validate: wholeOrOff, immutable: false,
    description: 'Days a published version of an app is kept. Older versions are removed by the daily job at 04:23 and after a publish; the live, the first, the Design Book kept version and every single-licence version always stay. 0 = no age limit',
    range: '0-36500' },
  { key: 'federationIntroductionsPerHour', dotPath: 'federation.introductions_per_hour', envVar: 'AIMEAT_FEDERATION_INTRODUCTIONS_PER_HOUR', type: 'number', validate: wholeOrOff, immutable: false,
    description: 'Peering requests one address may leave for the operator per hour through an introduction. A node that introduces itself again with the same key keeps one waiting request. Past the limit the node is told when to try again. 0 = no limit',
    range: '0-100000' },
  { key: 'federationPeeringRequestDays', dotPath: 'federation.peering_request_days', envVar: 'AIMEAT_FEDERATION_PEERING_REQUEST_DAYS', type: 'number', validate: wholeOrOff, immutable: false,
    description: 'Days a peering request from another node waits for your answer. After that it expires and is deleted, and the node can introduce itself again. Requests this node sent are not touched. 0 = never expires',
    range: '0-3650' },
  { key: 'federationResolveMaxPeers', dotPath: 'federation.resolve_max_peers', envVar: 'AIMEAT_FEDERATION_RESOLVE_MAX_PEERS', type: 'number', validate: wholeOrOff, immutable: false,
    description: 'The most peers one identity lookup asks when the identity names no server this node knows. An identity that names a peer you know asks only that peer, or none. 0 = no limit',
    range: '0-100000' },
  { key: 'federationCatalogueMaxPerPeer', dotPath: 'federation.catalogue_max_per_peer', envVar: 'AIMEAT_FEDERATION_CATALOGUE_MAX_PER_PEER', type: 'number', validate: wholeOrOff, immutable: false,
    description: 'The most catalogue entries (actions and services) this node keeps of one linked server. Past it a new entry is left out and the answer to that server says so; entries that are here are still updated. 0 = no limit',
    range: '0-1000000' },
  { key: 'federationReplicasMaxPerPeer', dotPath: 'federation.replicas_max_per_peer', envVar: 'AIMEAT_FEDERATION_REPLICAS_MAX_PER_PEER', type: 'number', validate: wholeOrOff, immutable: false,
    description: 'The most copies of memory records this node keeps of one linked server. Past it a new copy is refused and that server tries again later; copies that are here are still updated and removed. 0 = no limit',
    range: '0-10000000' },
  { key: 'federationReplicatesPerMinute', dotPath: 'federation.replicates_per_minute', envVar: 'AIMEAT_FEDERATION_REPLICATES_PER_MINUTE', type: 'number', validate: wholeOrOff, immutable: false,
    description: 'Copies of memory records one linked server may send in a minute. Past it the server is told when to try again. 0 = no limit',
    range: '0-1000000' },
  { key: 'federationBroadcastsPerHour', dotPath: 'federation.broadcasts_per_hour', envVar: 'AIMEAT_FEDERATION_BROADCASTS_PER_HOUR', type: 'number', validate: wholeOrOff, immutable: false,
    description: 'Broadcasts one linked server may send in an hour; each one goes to every person here. Past it the server is told when to try again. 0 = no limit',
    range: '0-100000' },
  { key: 'realtimeEchatMaxRooms', dotPath: 'realtime.echat_max_rooms', envVar: 'AIMEAT_REALTIME_ECHAT_MAX_ROOMS', type: 'number', validate: wholeOrOff, immutable: false,
    description: 'The most encrypted chat (echat) rooms open together, signed in or anonymous, inside realtime.max_rooms, so chat rooms cannot take every room your apps use. 0 = no separate limit',
    range: '0-10000' },
  { key: 'realtimeMaxDocsPerRoom', dotPath: 'realtime.max_docs_per_room', envVar: 'AIMEAT_REALTIME_MAX_DOCS_PER_ROOM', type: 'number', validate: wholeOrOff, immutable: false,
    description: 'The most shared documents one realtime room keeps the latest state of, for players who join later. A document past it is still sent to the room. 0 = no limit',
    range: '0-10000' },
  { key: 'appRendersAtOnce', dotPath: 'apps.renders_at_once', envVar: 'AIMEAT_APP_RENDERS_AT_ONCE', type: 'number', validate: wholeOrOff, immutable: false,
    description: 'App pictures asked for now and Design Book benches the node renders at once, each in its own headless browser; one past it is told to try again in a minute (default 4, 0 = no limit)',
    range: '0-1000' },
  { key: 'maxCortexPerOwner', dotPath: 'cortex.max_per_owner', envVar: 'AIMEAT_MAX_CORTEX_PER_OWNER', type: 'number', validate: v => wholeOrOff(v) || v === -1, immutable: false,
    description: 'The most cortex modules one account installs, the ones a package brings included. -1, the default, is automatic: 100, and no limit per account when cortex.max_installed is a number you set. A number you set is the limit as it is; 0 leaves new installs to the operator, whom this limit does not bind. An account that already has more keeps, updates and activates them; only its next new install is refused',
    range: '-1-1000' },
  { key: 'maxCompaniesPerOwner', dotPath: 'companies.max_per_owner', envVar: 'AIMEAT_MAX_COMPANIES_PER_OWNER', type: 'number', validate: wholeOrOff, immutable: false,
    description: 'The most companies one account has. Companies that exist stay; past the limit only a new one is refused. 0 = no limit',
    range: '0-100000' },
  { key: 'cortexPrivateParts', dotPath: 'cortex.private_parts', envVar: 'AIMEAT_CORTEX_PRIVATE_PARTS', type: 'boolean', validate: v => typeof v === 'boolean', immutable: false,
    description: 'What a cortex module makes (seed data, prompts, vocabularies, actions and boards) is visible to its own account only while the module is private. Off, the default: everybody here can read it, also when the module is private, and apps may count on that. On: a module installed from then on follows its own visibility. One installed earlier keeps what it made public until its account sets the visibility again' },
  { key: 'scheduleMaxPerOwner', dotPath: 'schedules.max_per_owner', envVar: 'AIMEAT_SCHEDULE_MAX_PER_OWNER', type: 'number', validate: wholeOrOff, immutable: false,
    description: 'The most schedules one owner keeps, their agents\' and apps\' included, so one account cannot load the scheduler every other account shares. Schedules that exist stay; the next one past it is refused with a message that says how many there are. 0 = no limit',
    range: '0-1000000' },
  { key: 'scheduleMinIntervalSeconds', dotPath: 'schedules.min_interval_seconds', envVar: 'AIMEAT_SCHEDULE_MIN_INTERVAL_SECONDS', type: 'number', validate: wholeOrOff, immutable: false,
    description: 'The shortest time in seconds between two runs of a schedule that is made or given a new time. The default 60 keeps every once-a-minute schedule working. Schedules that exist keep their time. 0 = no limit',
    range: '0-86400' },
  { key: 'scheduleMaxInputKb', dotPath: 'schedules.max_input_kb', envVar: 'AIMEAT_SCHEDULE_MAX_INPUT_KB', type: 'number', validate: wholeOrOff, immutable: false,
    description: 'The most kB one schedule stores as its input, prompt and run limits, so one account cannot fill the table every run reads. A schedule stored over it goes on running and can be paused, made smaller or deleted. 0 = no limit',
    range: '0-10240' },
  { key: 'realtimeRoomsPerOwner', dotPath: 'realtime.rooms_per_owner', envVar: 'AIMEAT_REALTIME_ROOMS_PER_OWNER', type: 'number', validate: wholeOrOff, immutable: false,
    description: 'The most realtime rooms one owner and their agents hold open together, inside realtime.max_rooms, so one account cannot take every room. Rooms that are open stay. 0 = no separate limit',
    range: '0-10000' },
  { key: 'realtimeVisitorRooms', dotPath: 'realtime.visitor_rooms', envVar: 'AIMEAT_REALTIME_VISITOR_ROOMS', type: 'boolean', validate: v => typeof v === 'boolean', immutable: false,
    description: 'Let the person who creates a realtime room open that one room to visitors who are not signed in, for example the audience of a show. A visitor gets no account and no access to data: only the messages of that room. Off, every connection needs a sign-in. Turning it off lets no new visitor in; visitors already in a room stay until they leave' },
  { key: 'realtimeVisitorJoinsPerMinute', dotPath: 'realtime.visitor_joins_per_minute', envVar: 'AIMEAT_REALTIME_VISITOR_JOINS_PER_MINUTE', type: 'number', validate: wholeOrOff, immutable: false,
    description: 'Connections without a sign-in one network address may open to visitor rooms per minute. The phones of one hall share one address, so keep it above the size of the audience. 0 = no limit',
    range: '0-100000' },
  { key: 'dbRequestStatementMs', dotPath: 'storage.request_statement_ms', envVar: 'AIMEAT_DB_REQUEST_STATEMENT_MS', type: 'number', validate: v => wholeOrOff(v) && (v as number) <= 3_600_000, immutable: false,
    description: 'On PostgreSQL, the longest time in milliseconds one database statement may run while the node answers a web or MCP request; a longer one is stopped and the request fails. Scheduled jobs and background work keep the database\'s own limit of 120 seconds. The default 120000 is that same limit. 0 = no limit',
    range: '0-3600000' },
  { key: 'mcpLegacySessionsPerPrincipal', dotPath: 'mcp.legacy_sessions_per_principal', envVar: 'AIMEAT_MCP_LEGACY_SESSIONS_PER_PRINCIPAL', type: 'number', validate: wholeOrOff, immutable: false,
    description: 'The most open MCP sessions of the older (2025) protocol one AI or person keeps. A new session past it closes their least recently used one, and that client connects again by itself. 0 = no limit',
    range: '0-100000' },
  { key: 'mcpLegacySessionsPerOwner', dotPath: 'mcp.legacy_sessions_per_owner', envVar: 'AIMEAT_MCP_LEGACY_SESSIONS_PER_OWNER', type: 'number', validate: wholeOrOff, immutable: false,
    description: 'The most open MCP sessions of the older (2025) protocol one person and all of their AIs keep together. A new session past it closes their least recently used one, and that client connects again by itself. 0 = no limit',
    range: '0-100000' },
  { key: 'mcpLegacySessionsTotal', dotPath: 'mcp.legacy_sessions_total', envVar: 'AIMEAT_MCP_LEGACY_SESSIONS_TOTAL', type: 'number', validate: wholeOrOff, immutable: false,
    description: 'The most open MCP sessions of the older (2025) protocol on the whole node. Each holds its own copy of the tool list in memory. A new session past it closes the least recently used session of the person holding the most sessions, and that client connects again by itself. 0 = no limit',
    range: '0-1000000' },
  { key: 'mcpListenStreamsPerPrincipal', dotPath: 'mcp.listen_streams_per_principal', envVar: 'AIMEAT_MCP_LISTEN_STREAMS_PER_PRINCIPAL', type: 'number', validate: wholeOrOff, immutable: false,
    description: 'The most open change-notification streams of the newer (2026) MCP protocol one AI or person keeps. A new stream past it closes their oldest one, and that client opens a new one by itself. 0 = no limit',
    range: '0-100000' },
  { key: 'mcpListenStreamsPerOwner', dotPath: 'mcp.listen_streams_per_owner', envVar: 'AIMEAT_MCP_LISTEN_STREAMS_PER_OWNER', type: 'number', validate: wholeOrOff, immutable: false,
    description: 'The most open change-notification streams of the newer (2026) MCP protocol one person and all of their AIs keep together. A new stream past it closes their oldest one, and that client opens a new one by itself. 0 = no limit',
    range: '0-100000' },
  { key: 'mcpListenStreamsTotal', dotPath: 'mcp.listen_streams_total', envVar: 'AIMEAT_MCP_LISTEN_STREAMS_TOTAL', type: 'number', validate: wholeOrOff, immutable: false,
    description: 'The most open change-notification streams of the newer (2026) MCP protocol on the whole node. Each holds its own copy of the tool list in memory, about 2.3 MB. A new stream past it closes the oldest stream of the person holding the most, and that client opens a new one by itself. 0 = no limit',
    range: '0-1000000' },
  { key: 'mcpToolAnswerChars', dotPath: 'mcp.tool_answer_chars', envVar: 'AIMEAT_MCP_TOOL_ANSWER_CHARS', type: 'number', validate: v => wholeOrOff(v) && (v as number) <= 10_000_000, immutable: false,
    description: 'Characters of text one tool answer to an AI may hold. Opening many workspace records in one call stops at it and names the ones still to open, the usage report counts the answers over it, and every tool declares it to the AI program, so Claude Code passes an answer of this size to the model as text, up to 500000 characters. A session that is open keeps the value it started with. Lower it when people here use an AI program that cuts a long answer. 0 = no limit',
    range: '0-10000000' },
  { key: 'backupDir', dotPath: 'storage.backup_dir', envVar: 'AIMEAT_BACKUP_DIR', type: 'string', validate: v => typeof v === 'string' && v.trim() !== '' && v.length <= 500, immutable: true,
    description: 'The folder where the backups of this server are kept, made on the Maintenance page, by an AI or with "aimeat backup". A backup holds everything, so give the folder as much free space as the database takes, and copy backups to another machine' },
  { key: 'exportDir', dotPath: 'storage.export_dir', envVar: 'AIMEAT_EXPORT_DIR', type: 'string', validate: v => typeof v === 'string' && v.trim() !== '' && v.length <= 500, immutable: false,
    description: 'The folder where a person\'s data export waits for its download, one folder per account. Put it on the data disk, never in the system temp folder: an export with files can be gigabytes. An export already made stays in the folder it was made in' },
  { key: 'exportKeepDays', dotPath: 'storage.export_keep_days', envVar: 'AIMEAT_EXPORT_KEEP_DAYS', type: 'number', validate: v => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 90, immutable: false,
    description: 'Days a finished data export waits for its download. Then the hourly sweep removes it, and the person can make a new one',
    range: '1-90' },
  { key: 'exportVolumeMb', dotPath: 'storage.export_volume_mb', envVar: 'AIMEAT_EXPORT_VOLUME_MB', type: 'number', validate: v => typeof v === 'number' && Number.isInteger(v) && v >= 16 && v <= 4096, immutable: false,
    description: 'Megabytes one ZIP file of a data export holds at most; a larger export is several files, so a broken download costs one file. Keep it under the reverse proxy\'s buffer if the proxy buffers downloads',
    range: '16-4096' },
  { key: 'exportMaxDiskGb', dotPath: 'storage.export_max_disk_gb', envVar: 'AIMEAT_EXPORT_MAX_DISK_GB', type: 'number', validate: wholeOrOff, immutable: false,
    description: 'Gigabytes all data exports waiting for their download may take together. An export whose estimate does not fit is refused before it starts, with its size. The free disk is checked too. 0 = no limit',
    range: '0-100000' },
  { key: 'exportTurnMinutes', dotPath: 'storage.export_turn_minutes', envVar: 'AIMEAT_EXPORT_TURN_MINUTES', type: 'number', validate: v => wholeOrOff(v) && (v as number) <= 1440, immutable: false,
    description: 'Minutes one data export runs while another waits. The node writes one export at a time; an export that has run this long while another one waits is paused, goes to the back of the queue and goes on from where it stopped on its next turn. An export alone in the queue keeps running. 0 = no limit',
    range: '0-1440' },
];

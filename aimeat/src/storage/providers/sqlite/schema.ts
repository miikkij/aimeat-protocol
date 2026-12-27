/**
 * @file sqlite/schema.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description SQLite schema bootstrap + in-place migrations for all AIMEAT storage
 *   entities. One CREATE TABLE/INDEX exec block (idempotent via IF NOT EXISTS) followed
 *   by additive ALTER TABLE migrations (safeAddColumn) for databases that predate newer
 *   columns. Runs on every SqliteStorage construction.
 * @structure initializeSchema(db): (1) one big db.exec() of CREATE TABLE/INDEX IF NOT
 *   EXISTS — applies in full only to a fresh DB; (2) safeAddColumn() ALTERs for upgrades.
 *   Indexes on columns that are added by an ALTER must be created AFTER that ALTER (not in
 *   block 1), or upgrades crash with "no such column" before the ALTER runs.
 * @usage initializeSchema(db) from sqlite/index.ts constructor.
 * @version-history
 *   2026-12-28 — flags.reporterCouldRead (migration 0209; security review portion 85, A-9).
 *   2026-12-28 — organism_memberships.addedDirectly (migration 0208; security review portion 85, D-1).
 *   2026-12-27 — owners.readOnlyAt, readOnlyBy and readOnlyReason (migration 0210).
 *   2026-12-26 — schemas.bytes and account_schema_locks.bytes, the size of a schema lock (migration 0205).
 *   2026-12-26 — app_grants.endedByOwnerAt (migration 0202; Jouni, 2026-12-26).
 *   2026-12-26 — packages.archivedFrom and template_listings.proposedEdit (migration 0200; security review
 *     portion 63).
 *   2026-12-25 — One subscription of an identity on a board and one membership of a person in an organism,
 *     and the page files of migration 0103 made the owner's once instead of at every start
 *     (repos/start-repairs.ts; security review portion 61b, F-7cc6533253 and F-c2a7edaf2e).
 *   2026-12-25 — The first value of direct_messages.ownerReadAt is set only in the start that adds the
 *     column, and the provider_clients rebuild moved to schema-rebuilds.ts, in one transaction (security
 *     review portion 59, F-2b1fda1034 and F-2cc8d274ab).
 *   2026-12-24 — push_subscriptions.sessionId (migration 0185; security review, item 32.1).
 *   2026-12-24 — outbound_contacts.unsubscribedAt, resubscribedAt and senderOptOutAt (migration 0184).
 *   2026-12-24 — idx_agent_tasks_work, and the tasks of requesters erased earlier take the pseudonym (migration 0183).
 *     The fill of the full-text indexes moved to schema-memory-search.ts unchanged.
 *   2026-12-24 — idx_work_across, the work with another server (migration 0182).
 *   2026-12-24 — work.deliveredAt, when the provider delivered (migration 0181).
 *   2026-12-23 — federation_peers.depeerGraceEnd and reachedPublicAt (migration 0180).
 *   2026-12-22 — finance_vouchers indexed by the payment they name (migration 0178).
 *   2026-12-23 — trusted_issuers.credentialTypes (migration 0178).
 *   2026-12-23 — companies.vatStatus (migration 0177).
 *   2026-12-23 — outbound_contacts.mailedAt (migration 0175).
 *   2026-12-22 — outbound_contacts.optOutBy and removedAt, outbound_messages.companyId (migration 0174).
 *   2026-12-25 — The publish_attempts columns moved to schema-columns-publish.ts (max-file-lines).
 *   2026-12-22 — The peer columns moved to schema-columns-peers.ts unchanged (max-file-lines).
 *   2026-12-22 — board_subscriptions.appGrantId and failureCount, and the reply index of board_posts (migration 0173).
 *   2026-12-22 — push_subscriptions.failureCount, failingSince and registeredBy (migration 0171).
 *   2026-12-26 — company_smtp.allowUnprotected (migration 0196).
 *   2026-12-20 — company_smtp.authMethod, entraTenantId and entraClientId (migration 0170).
 *   2026-12-16 — agent_v2_push_configs.registeredBy and registeredCredentialIssuedAt (migration 0169).
 *   2026-12-15 — oauth_refresh_tokens.grantId, indexed (migration 0168).
 *   2026-12-14 — One debit row per outbound settlement: settleOutOncePerTrackingCode (migration 0166).
 *   2026-12-15 — work.federation, work between two servers (migration 0167).
 *   2026-12-14 — work.deliveryMetadata, what the provider adds about a delivery (migration 0165).
 *   2026-12-13 — knowledge_reviews.subjectGaii, with the stored reviews bound to their package once
 *     (schema-knowledge-reviews.ts, migration 0164).
 *   2026-12-13 — app_grants.approvedByPat and oauth_refresh_tokens.approvedByPat (migration 0163); agents and ecosystem_apps get theirs in
 *     schema-columns-agents.ts.
 *   2026-12-13 — personal_access_tokens.parentId (migration 0162).
 *   2026-12-05 — companies.einvoiceAccountId and einvoiceAccountKeyEnc (migration 0146).
 *   2026-12-05 — package_instances.setInstall and dependencyInstances (migration 0145).
 *   2026-12-05 — companies.verification and companies.signatories (migration 0148).
 *   2026-12-05 — sso_connections.mcpAccess (migration 0150).
 *   2026-12-05 — companies.peppolId (migration 0144).
 *   2026-11-29 — organisms.joinApps (migration 0139).
 *   2026-11-27 — A package an earlier erasure left with its author's released name takes the
 *     pseudonym its authorGhii already holds (migration 0138, secaudit2026nov26).
 *   2026-11-19 — finance_vouchers.paymentMethod and its partial index (migration 0133).
 *   2026-11-12 — organisms.accessRequests and join_requests.via (migration 0129).
 *   2026-10-29 — One ledger row per federation settlement (schema-settlement-once.ts, migration 0122).
 *   2026-10-29 — storage_files.blobRef (migration 0121); the storage_files utf8Verified and
 *     aiProvenanceId lines move to schema-columns-files.ts unchanged (max-file-lines).
 *   2026-10-25 — subdomain_sites.heldSince (migration 0119, secaudit2026oct22).
 *   2026-10-25 — subdomain_sites.origin (migration 0116, secaudit2026oct22).
 *   2026-10-18 — companies.frontPageAccess (migration 0106).
 *   2026-12-03 — federation_peers and genesis_peers pqPublicKey and pqPinnedAt (migration 0141).
 *   2026-10-17 — direct_messages.sentByAgent and sentByAgentName (migration 0105).
 *   2026-10-15 — memory.searchValues: the FTS triggers index the scalar values to six levels without field names, the PostgreSQL rule; rows that predate it are filled at start (schema-memory-search.ts, feature-list audit #52).
 *   2026-10-11 — agents.stoppedAt and agents.stoppedBy: an agent can be stopped (migration 0101 says
 *     why). The agents table's column block from the push layer to the v2 identity moves to
 *     schema-columns-agents.ts unchanged (max-file-lines).
 *   2026-10-10 — federation_peers.deliveryProofAt and genesis_peers.deliveryProofAt (migration 0100).
 *   2026-10-09 — The extension_instances and secrets column block moves to schema-columns-extensions.ts
 *     unchanged (max-file-lines), and gains secrets.hostBinding (migration 0099).
 *   2026-10-08 — work.aiProvenanceId and agent_v2_tasks.aiProvenanceId (migration 0098).
 *   2026-10-08 — storage_files.aiProvenanceId and its index (migration 0096).
 *   2026-10-04 — The scheduler's column block moves to schema-columns-scheduler.ts unchanged
 *     (max-file-lines), and gains scheduled_jobs.lastFireAt (migration 0093).
 *   2026-10-02 — agent_tasks.startPolicy, agents.taskStart: how a task starts (migration 0092 says why).
 *   2026-09-26 — The move to the GHII is the half of migration 0086, on positive evidence only; the
 *     half of 0085 no longer runs (schema-identity-backfill.ts).
 *   2026-09-26 — The move to the GHII runs once for each database, as its Postgres migration does,
 *     and records that it ran (schema-identity-backfill.ts).
 *   2026-11-24 — usage_calls(.archive).answerChars and usage_rollup.answerCharsSum/.answerCharsMax/
 *     .answersOverBudget for existing databases (migration 0137).
 *   2026-09-26 — Actions a person published and the work on them move to the GHII
 *     (schema-identity-backfill.ts, migration 0085).
 *   2026-09-26 — app_grants.ownerAddedScopes (migration 0084): the words the owner added by hand.
 *   2026-09-25 — federation_peers.relayClaim/.lastClaimedRelayAt/.lastUnclaimedRelayAt (migration
 *     0083): a peer's own relay-claim setting, and when it last relayed with a claim and without.
 *   2026-09-23 — ai_decisions.provider/.providerKind and their index (decision providers)
 *   2026-09-20 — ai_decisions.rule/.ruleVersion/.outcome/.keyScope and their two indexes
 *     (migration 0080): the decision rule that ran and whose key paid.
 *   2026-09-16 — secrets.hosts (migration 0078): the hosts a vault secret may be sent to.
 *   2026-08-30 — boards.rules (migration 0057): the board's own rules as JSON.
 *   v1.12.0 — 2026-08-22 — direct_messages.ownerReadAt plus its backfill: inbound copies inherit
 *     readAt so today's badge is unchanged, everything else is stamped seen so the whole history
 *     does not light up at once.
 *   v1.11.0 — 2026-08-14 — Usage telemetry: agent_usage_event.appId/.surface for existing databases,
 *     plus the fold's (ts, id) cursor index. Tables themselves are in schema-tables-4.
 *   v1.10.0 — 2026-08-13 — agents.registeredBy for existing databases too.
 *   v1.9.0 — 2026-08-13 — agents.consoleUrl, so an existing database gets the column too.
 *   v1.8.0 — 2026-08-13 — Two more index-before-ALTER crashes, both moved here from block 1: the
 *     provider_clients pair (reported from a self-hosted node upgrading 2.7.0 -> 3.0.0, which could
 *     not boot: "no such column: principal") and idx_ghii_emailHash, which had the same shape and
 *     had not bitten anyone yet. Both are created after the migration that adds their column.
 *   v1.7.0 — 2026-08-11 — push_subscriptions re-keyed to (ownerName, endpoint) by table rebuild, so
 *     an owner's second device joins the first rather than evicting it (audit H-8). The rebuild is
 *     gated on PRAGMA table_info, like the invitations one. Mirrors Postgres migration 0032.
 *   v1.6.0 — 2026-08-01 — AI provenance visibility follows the content (TARGET-058 Phase 2): the
 *     `ai_provenance.visibility` column is gone, `apps.aiProvenanceId` joins `memory.aiProvenanceId`
 *     as the second link carrier, and both link columns are indexed AFTER their safeAddColumn.
 *     Mirrors Postgres 0018. An upgraded database keeps a now-unread `visibility` column with its
 *     'private' default, which nothing writes and nothing reads.
 *   v1.5.0 — 2026-08-01 — AI provenance (TARGET-058): the addressable `ai_provenance` table (in
 *     schema-tables-3) plus the attached `memory.aiProvenanceId` column. Mirrors Postgres 0017.
 *   v1.0.0 — pre-2026-06 — Initial SQLite schema bootstrap + migrations
 *   v1.0.1 — 2026-06-21 — Fix self-host upgrade crash: move idx_ghii_googleSub creation
 *     to after safeAddColumn('ghiis','googleSub') so upgraded DBs index a column that
 *     exists (was in block 1 → "no such column: googleSub" crash loop on 1.25→1.27).
 *   v1.1.0 — 2026-06-26 — Organism archive: memory.archived/archivedAt/archivedBy/archivedRoot +
 *     organisms.archived/At/By; partial index on the active set; FTS SPLIT (live memory_fts =
 *     active rows only, archived rows in memory_archive_fts, trigger-routed by archived).
 *   v1.2.0 — 2026-07-13 — Split DDL into schema-tables-1/2/3.ts (max-file-lines); pure
 *     extraction — table/index creation order and every SQL string are unchanged.
 *   v1.4.0 — 2026-07-31 — One-live-commission-per-(agent, fingerprint): agent_tasks.dedupeKey +
 *     a partial unique index over the open statuses, so a reload or a second tab cannot queue the
 *     same agent run twice. Mirrors Postgres migration 0016.
 *   v1.3.0 — 2026-07-25 — One-live-grant-per-(owner, app): dedupe app_grants (revoke every
 *     stale duplicate) then enforce it with a partial unique index. Mirrors Postgres
 *     migration 0012. Dedupe must precede the index or boot crashes on existing data.
 *   v1.5.0 — 2026-10-12 — apps.community: a parked app listed to signed-in members only. Mirrors
 *     Postgres migration 0102.
 *   v1.6.0 — 2026-10-17 — Stored portfolio and company pages become the owner's files (visibility
 *     'owner'); their origin serves them from storage. Mirrors Postgres migration 0103.
 *   v1.7.0 — 2026-10-17 — apps.access: who may open the app (NULL anyone, 'signed-in',
 *     'organism:<id>'). Mirrors Postgres migration 0104.
 */
import type Database from 'better-sqlite3';
import { applySchemaTables1 } from './schema-tables-1.js';
import { applySchemaTables2 } from './schema-tables-2.js';
import { applySchemaTables3 } from './schema-tables-3.js';
import { applySchemaTables4 } from './schema-tables-4.js';
import { splitPushSubscriptionsPerDevice, relaxPushLastUsedAt, relaxInvitationsOrganismId, relaxProviderClientsInstance } from './schema-rebuilds.js';
import { moveActionsAndWorkToFullIdentity } from './schema-identity-backfill.js';
import { renameErasedRequestersInTasks } from './repos/work-texts.js';
import { nameErasedInGallery } from './repos/gallery-names.js';
import { makePageFilesPrivateOnce, oneRowEach } from './repos/start-repairs.js';
import { settleOncePerTrackingCode, settleOutOncePerTrackingCode } from './schema-settlement-once.js';
import { bindKnowledgeReviewsToSubject } from './schema-knowledge-reviews.js';
import { backfillMemorySearchValues, fillMemorySearchIndexes } from './schema-memory-search.js';
import { applySchedulerColumns } from './schema-columns-scheduler.js';
import { applyExtensionColumns } from './schema-columns-extensions.js';
import { applyAgentRuntimeColumns } from './schema-columns-agents.js';
import { applyFileColumns } from './schema-columns-files.js';
import { applyPeerColumns } from './schema-columns-peers.js';
import { applyPublishColumns } from './schema-columns-publish.js';
import { applyMemoryColumns } from './schema-columns-memory.js';

export function initializeSchema(db: Database.Database): void {
  // CREATE TABLE/INDEX DDL, applied in numeric order (same order as the original single
  // exec block — the split is a pure extraction; no SQL string or ordering changed).
  applySchemaTables1(db);
  applySchemaTables2(db);
  applySchemaTables3(db);
  applySchemaTables4(db);

  // ── Schema migrations for existing databases ──
  // ALTER TABLE ADD COLUMN is idempotent-safe: if the column exists, it throws
  // "duplicate column name" which we catch and ignore.
  const safeAddColumn = (table: string, column: string, type: string) => {
    try {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
    } catch (err) {
      // "duplicate column name" is the expected, idempotent case. Anything else (a missing table, a
      // locked database, a bad type) is a real schema failure, and swallowing it here meant the node
      // booted with a column the code assumes exists — surfacing far away as a query error.
      const message = (err as Error).message ?? '';
      if (!/duplicate column name/i.test(message)) {
        throw new Error(`schema migration failed: ALTER TABLE ${table} ADD COLUMN ${column} ${type} — ${message}`, { cause: err });
      }
    }
  };

  // Organism member-roster visibility (privacy fix 2026-07-03: rosters were world-readable).
  safeAddColumn('organisms', 'memberVisibility', 'TEXT');
  safeAddColumn('organisms', 'agentAccess', 'TEXT');
  // Why a moderator decided a flag so (0207), and the two lists services/moderation/withheld.ts reads every few seconds.
  safeAddColumn('flags', 'reviewNote', 'TEXT');
  safeAddColumn('flags', 'reviewedAs', 'TEXT');
  safeAddColumn('flags', 'contentOwner', 'TEXT');
  safeAddColumn('flags', 'reporterCouldRead', 'INTEGER');
  db.exec(`CREATE INDEX IF NOT EXISTS idx_flags_actioned ON flags(targetType, targetId) WHERE status = 'actioned'`);
  // Asking for access from a refusal page (mirrors Postgres migration 0129): the organism's switch,
  // and the app or page a join request was asked from.
  safeAddColumn('organisms', 'accessRequests', 'TEXT');
  safeAddColumn('join_requests', 'via', 'TEXT');
  // The apps that may bring their signed-in person into the organism (mirrors Postgres migration 0139).
  safeAddColumn('organisms', 'joinApps', 'TEXT');
  // Ownership split in two (mirrors Postgres migration 0038): `createdBy` is history and never moves,
  // `owners` is the authority and is plural. `creatorGhii` used to be both, so a handover rewrote who
  // made the organism, and a single owner had no way back once that account went unreachable. Both
  // backfill from creatorGhii below — the only answer the node ever recorded.
  safeAddColumn('organisms', 'createdBy', 'TEXT');
  safeAddColumn('organisms', 'owners', 'TEXT');
  db.exec(`UPDATE organisms SET createdBy = creatorGhii WHERE createdBy IS NULL`);
  db.exec(`UPDATE organisms SET owners = json_array(creatorGhii) WHERE owners IS NULL OR owners = '' OR owners = '[]'`);
  // Who made the call, beside whose balance moved — see WalletTransaction.initiatorGaii.
  safeAddColumn('wallet_transactions', 'initiatorGaii', 'TEXT');
  // What a granted app may spend of its owner's money, and what it has spent so far.
  safeAddColumn('app_grants', 'spendCapMorsels', 'INTEGER');
  safeAddColumn('app_grants', 'spentMorsels', 'INTEGER NOT NULL DEFAULT 0');
  // The owner narrowed this grant by hand; the boot-time vocabulary migration leaves it alone (0069).
  safeAddColumn('app_grants', 'scopesFixedAt', 'TEXT');
  // The words the owner added to this grant by hand (a JSON list), which the narrowing to the app's
  // own declaration keeps until the owner takes them away (0084).
  safeAddColumn('app_grants', 'ownerAddedScopes', 'TEXT');
  // The personal access token whose session approved this grant, or NULL; revoking that token
  // revokes the grant (0163; services/owner/pat-approvals.ts).
  safeAddColumn('app_grants', 'approvedByPat', 'TEXT');
  // When the owner themselves ended the whole grant, or NULL (0202; services/app/own-app-consent.ts).
  safeAddColumn('app_grants', 'endedByOwnerAt', 'TEXT');
  // The same for an MCP client's refresh token, when a token's session gave the consent (0163).
  safeAddColumn('oauth_refresh_tokens', 'approvedByPat', 'TEXT');
  // The MCP OAuth grant a refresh token belongs to, kept across its rotations, or NULL on a row from
  // before it; indexed after the ALTER (0168; services/mcp/oauth-grant-lineage.ts).
  safeAddColumn('oauth_refresh_tokens', 'grantId', 'TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS idx_oauth_refresh_tokens_grantId ON oauth_refresh_tokens(grantId)');
  // Who registered a delivery target and when that credential was issued, NULL on an older row (0169;
  // services/agent/credential-cut.ts).
  safeAddColumn('agent_v2_push_configs', 'registeredBy', 'TEXT');
  safeAddColumn('agent_v2_push_configs', 'registeredCredentialIssuedAt', 'TEXT');
  // A company's sending identity signed in with an Entra app registration (XOAUTH2); NULL authMethod
  // is the password, as on every older row (0170; services/company/company-smtp.ts).
  safeAddColumn('company_smtp', 'authMethod', 'TEXT');
  safeAddColumn('company_smtp', 'entraTenantId', 'TEXT');
  safeAddColumn('company_smtp', 'entraClientId', 'TEXT');
  // The owner's choice to send a password without a protected connection (0196).
  safeAddColumn('company_smtp', 'allowUnprotected', 'INTEGER NOT NULL DEFAULT 0');

  // Owner session refresh tokens — add columns to existing sessions tables, then
  // index the lookup columns (must run AFTER the ALTERs so the columns exist).
  // See docs/plans/2026-06-03-owner-session-refresh-tokens-plan.md
  safeAddColumn('sessions', 'refreshTokenHash', 'TEXT');
  safeAddColumn('sessions', 'prevTokenHash', 'TEXT');
  safeAddColumn('sessions', 'prevValidUntil', 'TEXT');
  safeAddColumn('sessions', 'lastUsedAt', 'TEXT');
  safeAddColumn('sessions', 'idleExpiresAt', 'TEXT');
  safeAddColumn('sessions', 'absoluteExpiresAt', 'TEXT');
  safeAddColumn('sessions', 'deviceLabel', 'TEXT');
  safeAddColumn('sessions', 'userAgent', 'TEXT');
  // The newer token a same-browser recovery skipped (services/owner/session.ts; postgres 0160).
  safeAddColumn('sessions', 'skippedTokenHash', 'TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS idx_sessions_refreshTokenHash ON sessions(refreshTokenHash)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_sessions_prevTokenHash ON sessions(prevTokenHash)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_sessions_skippedTokenHash ON sessions(skippedTokenHash)');
  // The token whose session made a personal access token, so a revoke reaches it (postgres 0162).
  safeAddColumn('personal_access_tokens', 'parentId', 'TEXT');

  // Direct-message subject threads — add to existing tables (no index needed: threads are grouped by
  // the already-indexed conversationId; subject is only stored + displayed). Fresh DBs get it inline.
  safeAddColumn('direct_messages', 'subject', 'TEXT');
  // Interactive messages (federated AskUserQuestion) — the question spec / the human's answers as JSON.
  // No index needed (read alongside the row, grouped by the already-indexed conversationId). Fresh DBs
  // get it inline above.
  safeAddColumn('direct_messages', 'interactive', 'TEXT');
  // Broadcast / send-to-many: groups the per-recipient copies + marks announcements (non-respondable).
  safeAddColumn('direct_messages', 'broadcastId', 'TEXT');
  safeAddColumn('direct_messages', 'respondable', 'INTEGER');
  // What KIND of message this is when it is not a person writing to a person: 'system-fault' is the
  // node reporting its own failure, which an operator triages differently from a question.
  safeAddColumn('direct_messages', 'kind', 'TEXT');

  // Phase 2 CORS — GHII-level allowed origins
  safeAddColumn('ghiis', 'allowedOrigins', 'TEXT');
  // TARGET-057: the pending-authorization payload for outbound connections. Mirrors Postgres 0023.
  safeAddColumn('verification_nonces', 'payload', 'TEXT');

  // Phase 3 CORS — Agent-level allowed origins
  safeAddColumn('agents', 'allowedOrigins', 'TEXT');

  // Phase 4 CORS — Memory-level allowed origins
  safeAddColumn('memory', 'allowedOrigins', 'TEXT');

  // Trackable memory versioning — opt-in flag; previous versions of a trackable key are appended to
  // the memory_history table (created in the DDL above) on overwrite. Default 0 → no behaviour change
  // for existing keys. No index needed on this column (filter happens at write time, not query time).
  safeAddColumn('memory', 'trackable', 'INTEGER NOT NULL DEFAULT 0');

  // Per-row value byte size — cached so the memory total-size quota sums it DB-side instead of loading
  // every record and re-serialising its value on each write (that load-all was O(N) per write /
  // O(N²) per bulk import). Set on every setMemory; backfilled once here for pre-existing rows so the
  // quota is exact on upgraded DBs (LENGTH(CAST(value AS BLOB)) = the UTF-8 byte length of the stored
  // JSON, which is exactly what the quota used to compute). No index needed (only SUM()'d per owner).
  safeAddColumn('memory', 'byteSize', 'INTEGER NOT NULL DEFAULT 0');
  db.prepare('UPDATE memory SET byteSize = LENGTH(CAST(value AS BLOB)) WHERE byteSize = 0').run();

  // Organism archive — read-only soft-archive flag. Archived rows are excluded from the bulk read/
  // search primitives by default (drop out of AI materials) yet stay resolvable by key and findable
  // via archive search. archivedRoot records WHICH container's archival flagged the row, so unarchiving
  // that container restores only its own cascade (smart restore). The partial index for the active
  // working set is created AFTER these ALTERs (see below) per the index-ordering rule.
  safeAddColumn('memory', 'archived', 'INTEGER NOT NULL DEFAULT 0');
  safeAddColumn('memory', 'archivedAt', 'TEXT');
  safeAddColumn('memory', 'archivedBy', 'TEXT');
  safeAddColumn('memory', 'archivedRoot', 'TEXT');
  // The bin. A deleted record keeps its row until the grace window passes, so a delete made by
  // mistake can be taken back; the sweeper is what finally removes it. Deliberately NOT the archive
  // columns above — archived means kept and out of the way, deleted means on its way out.
  safeAddColumn('memory', 'deletedAt', 'TEXT');
  safeAddColumn('memory', 'deletedBy', 'TEXT');
  safeAddColumn('organisms', 'archived', 'INTEGER NOT NULL DEFAULT 0');
  safeAddColumn('organisms', 'archivedAt', 'TEXT');
  safeAddColumn('organisms', 'archivedBy', 'TEXT');

  // MCP session tracking — agent and OAuth client binding
  safeAddColumn('chat_instances', 'agentGaii', 'TEXT');
  safeAddColumn('chat_instances', 'mcpClientId', 'TEXT');

  // Single-balance migration — per-agent daily spend limit
  safeAddColumn('agents', 'dailySpendLimit', 'REAL DEFAULT NULL');

  // Task deliverable memory key — link a completed task to its output entry
  safeAddColumn('agent_tasks', 'deliverableKey', 'TEXT');
  // Quality tab — per-context task rating (JSON: AgentTaskRating)
  safeAddColumn('agent_tasks', 'rating', 'TEXT');
  // Tasks-tab triage bucket: 'kept' | 'archived' | NULL (default/auto)
  safeAddColumn('agent_tasks', 'triage', 'TEXT');
  // Ecosystem-app automation provenance/routing (B5/B6): JSON
  // { recipeId, app, organism?, email?, requireApproval? } | NULL
  safeAddColumn('agent_tasks', 'automation', 'TEXT');
  // One-live-commission-per-(agent, fingerprint). The browser-side guard collapses repeat clicks in
  // one tab, but a reload or a second tab starts a fresh page with an empty in-flight map — so the
  // same job could still be queued twice, and each duplicate is a real agent run the owner pays for.
  // The partial UNIQUE index covers only OPEN statuses, so once a task finishes (or stalls) the same
  // work is commissionable again. Created AFTER the ALTER per the index-ordering rule; no dedupe
  // pass is needed first because every pre-existing row has dedupeKey = NULL (outside the index).
  safeAddColumn('agent_tasks', 'dedupeKey', 'TEXT');

  // Who ORDERED the task, as opposed to agentGaii who receives it. Without it the party that
  // placed a commission could not read it back. See migration 0037.
  safeAddColumn('agent_tasks', 'createdBy', 'TEXT');
  safeAddColumn('agent_tasks', 'startPolicy', 'TEXT');
  safeAddColumn('agents', 'taskStart', 'TEXT');
  // An agent can be stopped and started again (migration 0101 says why).
  safeAddColumn('agents', 'stoppedAt', 'TEXT');
  safeAddColumn('agents', 'stoppedBy', 'TEXT');
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS ux_agent_tasks_live_dedupe ON agent_tasks(agentGaii, dedupeKey)
           WHERE dedupeKey IS NOT NULL AND status IN ('draft','queued','revision_requested','active','paused')`);

  // Package instance status rename: 'active' -> 'installed'
  db.exec("UPDATE package_instances SET status = 'installed' WHERE status = 'active'");

  // An erasure before 2026-11-27 left the author's released name in packages.author beside the
  // pseudonym in authorGhii, so the next holder of the name was the author (migration 0138 says why).
  // The pseudonym in authorGhii is the evidence; the author takes it. Idempotent.
  db.exec("UPDATE packages SET author = authorGhii WHERE authorGhii LIKE 'erased:%' AND author NOT LIKE 'erased:%'");

  // The peers of the federation: policy, uptime, versions and pinned keys.
  applyPeerColumns(safeAddColumn);

  // The `contact` tier (federation's floor: messages and nothing else) needs words for three doors
  // that had none, so they could be refused. DEFAULT 1 is deliberate: every peer that exists today
  // could message, broadcast and settle, and an upgrade must not quietly take that away.
  safeAddColumn('federation_peers', 'allowMessaging', 'INTEGER NOT NULL DEFAULT 1');
  safeAddColumn('federation_peers', 'allowBroadcast', 'INTEGER NOT NULL DEFAULT 1');
  safeAddColumn('federation_peers', 'allowSettlement', 'INTEGER NOT NULL DEFAULT 1');
  // Which peer answers this node's support@operators. DEFAULT 0: a migration must never invent
  // somebody's support routing.
  safeAddColumn('federation_peers', 'supportUpstream', 'INTEGER NOT NULL DEFAULT 0');
  // A support thread that arrived from a peer keeps the one party who lives on the other node, so
  // the answer has somewhere to go. NOT a participant: membership stays node-local.
  safeAddColumn('conversations', 'remote', 'TEXT');
  // Group chat: people invited to a thread who have not answered yet. NULL is "nobody".
  safeAddColumn('conversations', 'invited', 'TEXT');
  // The tier a peering request was APPROVED at. Without it the key-exchange auto-add re-admits a
  // de-peered contact link at 'member', because the approved request outlives the peer row.
  safeAddColumn('peering_requests', 'tier', 'TEXT');

  // Federation Mesh Phase 1 — per-record federation opt-in
  safeAddColumn('actions', 'federate', 'INTEGER NOT NULL DEFAULT 0');
  safeAddColumn('agents', 'federate', 'INTEGER NOT NULL DEFAULT 0');
  safeAddColumn('boards', 'federate', 'INTEGER NOT NULL DEFAULT 0');
  safeAddColumn('boards', 'rules', 'TEXT');   // migration 0057: the board's own rules, JSON
  // The app grant behind a board subscription, its failed calls in a row, and the index the reply
  // list reads. Mirrors Postgres migration 0173.
  safeAddColumn('board_subscriptions', 'appGrantId', 'TEXT');
  safeAddColumn('board_subscriptions', 'failureCount', 'INTEGER NOT NULL DEFAULT 0');
  db.exec('CREATE INDEX IF NOT EXISTS idx_board_posts_reply ON board_posts (boardId, replyTo, createdAt)');
  safeAddColumn('storage_files', 'federate', 'INTEGER NOT NULL DEFAULT 0');

  // Security audit — per-account password brute-force protection
  safeAddColumn('ghiis', 'passwordFailedAttempts', 'INTEGER DEFAULT 0');
  safeAddColumn('ghiis', 'passwordLockedUntil', 'TEXT');

  // Social login — Google OIDC subject for account linking. The index must be
  // created here, AFTER the ALTER, so it works on upgraded databases where the
  // ghiis table predates the column (a fresh DB has it inline in CREATE TABLE).
  // Creating it inside the main schema-exec block crashed self-host upgrades with
  // "no such column: googleSub" before the ALTER below could run.
  safeAddColumn('ghiis', 'googleSub', 'TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS idx_ghii_googleSub ON ghiis(googleSub)');

  // Social login — generic external-identity map (JSON: { providerId: subject }) for Casdoor,
  // Entra, and any future OIDC provider. No index: the ghiis table holds only human owners
  // (small), and lookups use json_extract; google still uses the indexed googleSub mirror.
  // Added AFTER the ALTERs above for the same upgrade-safety reason as googleSub.
  safeAddColumn('ghiis', 'externalIdentities', 'TEXT');
  // How this person's dates and numbers are written, and which clock they read. Separate from
  // `locale`, which is the LANGUAGE and also picks the language of their email. Null means follow
  // the reader's browser, so an upgraded database behaves exactly as it did.
  safeAddColumn('ghiis', 'region', 'TEXT');
  safeAddColumn('ghiis', 'timezone', 'TEXT');

  // One-email-per-account-per-node invariant — a partial UNIQUE index makes a duplicate emailHash
  // impossible at the DB (email-or-handle connect + the email→owner resolver rely on this). The dedupe
  // + index below reference emailHash + emailVerifiedAt, so guarantee both columns exist first (a very
  // old upgraded ghiis table predates emailVerifiedAt) — safeAddColumn is a no-op when already present.
  safeAddColumn('ghiis', 'emailHash', 'TEXT');
  safeAddColumn('ghiis', 'emailVerifiedAt', 'TEXT');
  // Dedupe FIRST (a would-be duplicate would make the CREATE UNIQUE INDEX throw and crash boot): keep the
  // best row per hash — verified beats unverified, oldest wins the tie — and null the losers' pointer.
  db.exec(`UPDATE ghiis SET emailHash = NULL
           WHERE emailHash IS NOT NULL
             AND ghii NOT IN (
               SELECT ghii FROM (
                 SELECT ghii, ROW_NUMBER() OVER (
                   PARTITION BY emailHash
                   ORDER BY (emailVerifiedAt IS NOT NULL) DESC, createdAt ASC, ghii ASC
                 ) AS rn
                 FROM ghiis WHERE emailHash IS NOT NULL
               ) ranked WHERE ranked.rn = 1
             )`);
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS ux_ghii_emailHash ON ghiis(emailHash) WHERE emailHash IS NOT NULL');
  // The plain lookup index on the same column, here rather than in block 1 for the reason above:
  // a ghiis table old enough to predate emailHash would be indexed on a column it does not have.
  db.exec('CREATE INDEX IF NOT EXISTS idx_ghii_emailHash ON ghiis(emailHash)');

  // One-live-grant-per-(owner, app) invariant. The authorization_code exchange used to INSERT
  // unconditionally while the silent SSO bridge upserted, so every pass through the consent flow
  // (which auto-approves an own app with no visible prompt) stacked another row: one account reached
  // 86 grants with the same app listed many times. Worse than untidy — only the newest row keeps a
  // live refresh hash, so the stale ones sat at revoked=0 and the Access tab presented dead grants as
  // active access. Dedupe FIRST (a duplicate would make CREATE UNIQUE INDEX throw and crash boot):
  // per (owner, app) keep the freshest live row (most recently used, then most recently created) and
  // revoke the losers exactly the way DELETE /v1/app-grants/:id does — revoked + refresh hash nulled.
  db.exec(`UPDATE app_grants SET revoked = 1, refreshTokenHash = NULL
           WHERE revoked = 0
             AND grantId NOT IN (
               SELECT grantId FROM (
                 SELECT grantId, ROW_NUMBER() OVER (
                   PARTITION BY owner, app
                   ORDER BY lastUsedAt DESC, createdAt DESC, grantId DESC
                 ) AS rn
                 FROM app_grants WHERE revoked = 0
               ) ranked WHERE ranked.rn = 1
             )`);
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS ux_app_grants_owner_app ON app_grants(owner, app) WHERE revoked = 0');

  // Organism archive — partial index over the ACTIVE working set only. Keeps the live owner/prefix
  // scans (the AI-material reads) physically small as archived rows accumulate. Created AFTER the
  // safeAddColumn('memory','archived') ALTER above, or upgraded DBs crash with "no such column".
  db.exec('CREATE INDEX IF NOT EXISTS idx_memory_active ON memory(ownerGaii, key) WHERE archived = 0');
  // The sweeper asks one question — which rows have been in the bin longer than the window — and it
  // asks it across every owner. Without this it is a full scan of the memory table on a timer.
  db.exec('CREATE INDEX IF NOT EXISTS idx_memory_deleted ON memory(deletedAt) WHERE deletedAt IS NOT NULL');
  db.exec('CREATE INDEX IF NOT EXISTS idx_memory_archived_root ON memory(archivedRoot) WHERE archived = 1');
  // Owner-AGNOSTIC key-prefix lookups (listAllMemory: workspace-access, write-guards, publish, catalogue)
  // filter by `key LIKE 'prefix%'` with no ownerGaii, so the (ownerGaii,key) index above can't serve them.
  // A key-led index makes those prefix scans index-backed. Mirrors @@index([key]) on the Prisma backends.
  db.exec('CREATE INDEX IF NOT EXISTS idx_memory_key ON memory(key)');

  // Security audit — per-peer federation auth policy
  safeAddColumn('federation_peers', 'allowFederatedAuth', 'INTEGER NOT NULL DEFAULT 0');
  safeAddColumn('federation_peers', 'federationAuthScopes', "TEXT NOT NULL DEFAULT ''");

  // Agent Dashboard Phase 1 — sharing group references + agent capabilities/activity
  safeAddColumn('memory', 'groupId', 'TEXT');
  safeAddColumn('storage_files', 'groupId', 'TEXT');
  // Workspace-scoped visibility tier (files reach parity with memory): "<org>/<ws>" whose members may read.
  safeAddColumn('memory', 'workspaceRef', 'TEXT');
  safeAddColumn('storage_files', 'workspaceRef', 'TEXT');
  safeAddColumn('agents', 'technicalCapabilities', "TEXT DEFAULT '[]'");
  safeAddColumn('agents', 'domainCapabilities', "TEXT DEFAULT '[]'");
  safeAddColumn('agents', 'activityStats', "TEXT DEFAULT '{}'");
  safeAddColumn('agents', 'modulesLoaded', "TEXT DEFAULT '[]'");
  safeAddColumn('agents', 'agentLimitations', "TEXT DEFAULT '[]'");
  safeAddColumn('agents', 'languages', "TEXT DEFAULT '[]'");
  safeAddColumn('extensions', 'createdByAgent', 'TEXT');

  // AI provenance, ATTACHED half (TARGET-058) — the ai_provenance row describing how this value was
  // produced. Mirrors Postgres migration 0017. NULL = unstated, never "human-written".
  safeAddColumn('memory', 'aiProvenanceId', 'TEXT');
  // The same attached half for apps: an app an agent published without declaring anything is
  // stamped by the node (Mint-3). Mirrors Postgres migration 0018.
  safeAddColumn('apps', 'aiProvenanceId', 'TEXT');
  // A direct message is the one surface where AI-written text is DELIVERED to a named person rather
  // than published for whoever comes along, so the recipient's copy has to be able to say how it was
  // made. Both mailbox copies carry the same id — the statement is about the bytes, not about whose
  // row it is. Mirrors Postgres migration 0019.
  safeAddColumn('direct_messages', 'aiProvenanceId', 'TEXT');

  // Has the mailbox's OWNER looked at this row? `readAt` cannot answer it: a group thread puts an
  // agent's sent copy in its OWNER's mailbox, and the RECIPIENT reading it stamps readAt there. An
  // unread count keyed on readAt was therefore cleared by somebody else's reading. Backfill keeps
  // today's badge exactly: inbound copies inherit readAt, everything else is stamped seen so the
  // whole history does not light up at once. ONLY in the start that adds the column, as migration 0043
  // runs once: a message the person has not opened holds NULL, and filling it at every start marked it seen.
  if (!(db.prepare("PRAGMA table_info('direct_messages')").all() as Array<{ name: string }>).some(c => c.name === 'ownerReadAt')) {
    db.transaction(() => {
      safeAddColumn('direct_messages', 'ownerReadAt', 'TEXT');
      db.exec("UPDATE direct_messages SET ownerReadAt = readAt WHERE direction = 'inbound'");
      db.exec("UPDATE direct_messages SET ownerReadAt = createdAt WHERE direction <> 'inbound'");
    })();
  }
  // The agent that sent a message in its owner's name, and its name as the owner sees it. NULL =
  // the sender wrote it themself, or the sending node did not say. Mirrors Postgres migration 0105.
  safeAddColumn('direct_messages', 'sentByAgent', 'TEXT');
  safeAddColumn('direct_messages', 'sentByAgentName', 'TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS idx_direct_messages_owner_unread ON direct_messages(ownerGhii, conversationId) WHERE ownerReadAt IS NULL');
  // A board post/reply and an agent message were stamped from Phase 4 onward with nowhere to keep
  // the id, so the record was findable by content hash and a label could not be rendered FROM the
  // item. Mirrors Postgres migration 0020. A public board's posts also join PUBLICLY_LINKED above;
  // an agent message stays private, like a direct message.
  safeAddColumn('board_posts', 'aiProvenanceId', 'TEXT');
  safeAddColumn('agent_messages', 'aiProvenanceId', 'TEXT');
  // The other direction: which provenance record a metered LLM call produced, so "what did this
  // money buy?" is one join rather than a guess.
  safeAddColumn('agent_usage_event', 'provenanceId', 'TEXT');
  // Provenance VISIBILITY FOLLOWS THE CONTENT (TARGET-058 Phase 2): resolving a record asks whether
  // any item pointing at it is public, so both link columns are indexed. AFTER the safeAddColumn
  // calls above — an index on a column an upgraded database has not gained yet is a boot crash.
  db.exec(`CREATE INDEX IF NOT EXISTS idx_memory_ai_provenance ON memory(aiProvenanceId);`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_apps_ai_provenance ON apps(aiProvenanceId);`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_board_posts_ai_provenance ON board_posts(aiProvenanceId);`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_boards_visibility ON boards(visibility);`);

  // Governance Phase C — budget limits on agent directives
  safeAddColumn('agent_directives', 'budgetLimits', 'TEXT');

  // Agent Scheduler columns, and the claimed cron fire (schema-columns-scheduler.ts).
  applySchedulerColumns(safeAddColumn);

  // The agents table's columns from the push layer to the v2 identity (schema-columns-agents.ts).
  applyAgentRuntimeColumns(safeAddColumn);

  // device_auth.mode -- mode the CLI passed to /v1/agents/device-authorize.
  // verify-route reads this when the owner approves, and propagates it to
  // storage.createAgent so the new agent ends up with the right server-side
  // mode. Without this column the mode silently dropped, the agent was always
  // created as 'interactive', and Hello Integration ran the full 13 steps even
  // when the operator clearly asked for task-runner.
  safeAddColumn('device_auth', 'mode', "TEXT DEFAULT 'interactive'");

  // device_auth.requestedScopes -- the scope list the AGENT asked for in its device-authorize call,
  // as JSON. `scopes` on the same row is what the owner's approval GRANTED, which is a different
  // claim and is why this is a second column rather than a reuse. The request used to be read only
  // by same-owner auto-approval and dropped for everyone else, so the consent card had nothing to
  // show and an approval naming no scopes fell back to the node default: an agent that asked for
  // task:read/task:write was connected with memory:delete instead and could take no work at all.
  // Same failure shape as `mode` above, one field over.
  safeAddColumn('device_auth', 'requestedScopes', 'TEXT');

  // Ecosystem-app automation — persist the app's declared capabilities + automation
  // hints (JSON) so an owner can schedule an `eco-capability` job that names a real
  // capability. Additive/nullable; existing eco rows read back unchanged.
  safeAddColumn('eco_auth', 'capabilities', 'TEXT');
  safeAddColumn('eco_auth', 'automation', 'TEXT');
  safeAddColumn('ecosystem_apps', 'capabilities', 'TEXT');
  safeAddColumn('ecosystem_apps', 'automation', 'TEXT');

  // Ecosystem-app SETUP guide — the app's OWN bilingual Markdown setup guide ({ fi, en }), stored as
  // a JSON column and rendered to the owner in the app card. Additive/nullable; old eco rows have
  // none and the portal shows a graceful "re-connect to load one" fallback.
  safeAddColumn('eco_auth', 'setup', 'TEXT');
  safeAddColumn('ecosystem_apps', 'setup', 'TEXT');

  // Parked-app state: hides an app from the public catalogue/gallery/search while it
  // stays usable by its owner. Additive/nullable-default; pre-existing apps are published (0).
  safeAddColumn('apps', 'parked', 'INTEGER NOT NULL DEFAULT 0');
  safeAddColumn('apps', 'operatorHidden', 'INTEGER NOT NULL DEFAULT 0');
  safeAddColumn('apps', 'operatorHiddenBy', 'TEXT');
  safeAddColumn('apps', 'operatorHiddenAt', 'TEXT');
  safeAddColumn('apps', 'operatorHideReason', 'TEXT');
  safeAddColumn('apps', 'operatorSeoBlocked', 'INTEGER NOT NULL DEFAULT 0');
  safeAddColumn('apps', 'operatorSeoBlockedBy', 'TEXT');
  safeAddColumn('apps', 'operatorSeoBlockedAt', 'TEXT');
  safeAddColumn('apps', 'operatorSeoBlockReason', 'TEXT');
  // Fork-permission state: when 1, outsiders may fork the app; 0 (default) = only the
  // owner/their agents/operators may. Additive/nullable-default; pre-existing apps are
  // NOT forkable by outsiders (0), matching the new default.
  safeAddColumn('apps', 'forkable', 'INTEGER NOT NULL DEFAULT 0');
  // Community listing: a parked app listed to signed-in members only. Pre-existing apps are 0, so
  // a parked app stays owner-only. Mirrors Postgres 0102.
  safeAddColumn('apps', 'community', 'INTEGER NOT NULL DEFAULT 0');
  // Who may open the app: NULL anyone, 'signed-in', 'organism:<id>' or 'owner'. Mirrors Postgres 0104.
  safeAddColumn('apps', 'access', 'TEXT');
  makePageFilesPrivateOnce(db); // the portfolio and company page files (Postgres 0103)

  // Provisioned-code invitations — a second invitation type whose account is created at MINT time
  // and whose emailed code IS the account password. `type` discriminates it from the existing
  // magic-link invites ('link'); `provisionedOwner` links back to the created account so a cancel
  // (or expiry sweep) can delete it. idx_invitations_invitedBy backs the per-inviter quota count
  // (invitedBy is an original column, so the index is upgrade-safe here). Additive/nullable;
  // existing invitations read back as type='link', provisionedOwner=NULL.
  safeAddColumn('invitations', 'type', "TEXT NOT NULL DEFAULT 'link'");
  safeAddColumn('invitations', 'provisionedOwner', 'TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS idx_invitations_invitedBy ON invitations(invitedBy)');

  // Return target — an inviter-pinned, allowlisted app/node URL the link invitee is redirected to
  // after accepting (e.g. back into the Experience Center admin app, already signed in). Additive/
  // nullable; existing invitations read back as returnUrl=NULL (→ default profile redirect).
  safeAddColumn('invitations', 'returnUrl', 'TEXT');
  // Per-variant extras. The registration invite (agent door) stores the AI's self-report
  // (model/vendor/client) beside the server's own observation (ip/userAgent/at) here.
  safeAddColumn('invitations', 'meta', 'TEXT');
  // A push subscription belongs to a device, not to a person: rebuild an older push_subscriptions,
  // whose only key was ownerName. Mirrors Postgres migration 0032.
  splitPushSubscriptionsPerDevice(db);

  // lastUsedAt says when a device last ACCEPTED something, and NULL when it never has. It used to be
  // written by the subscribe upsert too, so a fresh timestamp proved nothing. Mirrors Postgres
  // migration 0074.
  relaxPushLastUsedAt(db);

  // Which app's own origin a device subscribed from, NULL for the node's own pages. An installed app
  // is a separate origin and therefore a separate endpoint, and what arrives on it wears that app's
  // face. Mirrors Postgres migration 0075.
  safeAddColumn('push_subscriptions', 'appId', 'TEXT');
  // Failed sends in a row and the registering agent or outside app. Mirrors Postgres migration 0171.
  safeAddColumn('push_subscriptions', 'failureCount', 'INTEGER NOT NULL DEFAULT 0');
  safeAddColumn('push_subscriptions', 'failingSince', 'TEXT');
  safeAddColumn('push_subscriptions', 'registeredBy', 'TEXT');
  safeAddColumn('push_subscriptions', 'registeredCredentialIssuedAt', 'TEXT');
  // The sign-in a person's own browser registered it with. Mirrors Postgres migration 0185.
  safeAddColumn('push_subscriptions', 'sessionId', 'TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS idx_push_subscriptions_endpoint ON push_subscriptions (endpoint)');

  // organismId became NULLable when the node-level registration invite joined this table.
  // SQLite cannot drop a NOT NULL constraint with ALTER, and an upgraded database keeps it —
  // harmless, because every row it refuses is one this node would only write on a FRESH
  // database; a self-hosted upgrade that wants the agent door recreates the table below.
  relaxInvitationsOrganismId(db);

  // Name-invite parity with email invites — workspace grants chosen at invite time, applied on
  // accept (JSON array [{ws, role}]). Additive/nullable; existing memberships read back unchanged.
  safeAddColumn('organism_memberships', 'invitedWorkspaces', 'TEXT');
  // 1 on a membership made by a direct add (mirrors Postgres 0208); NULL on an existing one.
  safeAddColumn('organism_memberships', 'addedDirectly', 'INTEGER');

  // Contacts (address book) — provenance of a contact row: 'message' = created reactively by the
  // first-contact DM gate; 'saved' = explicitly added via the contacts API. Existing rows read
  // back as 'message' (they all came from the gate).
  safeAddColumn('contact_consents', 'origin', "TEXT NOT NULL DEFAULT 'message'");

  // The outbound recipient registry is also the ADDRESS-BOOK entry for a person the node does not
  // have (TARGET-063, mirrors Postgres 0041). emailHash is the promotion join key — the same hash
  // GHII carries, so someone who verifies that address later is found without a second copy of the
  // address existing anywhere queryable. links/relation are the owner's own knowledge of the
  // person and mean nothing to the send path. Existing rows read back with an EMPTY hash, and an
  // empty hash never promotes (the lookup refuses it) — the pre-existing behaviour, not a
  // regression. The index comes after the column, or it indexes something that does not exist yet.
  safeAddColumn('outbound_contacts', 'emailHash', "TEXT NOT NULL DEFAULT ''");
  safeAddColumn('outbound_contacts', 'links', "TEXT NOT NULL DEFAULT '[]'");
  safeAddColumn('outbound_contacts', 'relation', 'TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS idx_outbound_contacts_emailhash ON outbound_contacts(emailHash) WHERE ghii IS NULL');

  // ── Outbound connections: a principal may bring their OWN app (TARGET-057) ──
  //
  // Which client minted a token. A token can only be renewed by the client that issued it, so a
  // connection made with a principal's own app has to remember whose app that was. Without it such
  // a connection authorises perfectly and then dies on its first refresh with an invalid_grant that
  // names nothing, hours later, looking exactly like a revoked account. NULL = the node's client.
  safeAddColumn('connections', 'providerClientId', 'TEXT');

  // ── Usage telemetry (mirrors Postgres 0036) ──
  // Two dimensions onto the LLM ledger. Without appId, /v1/ai/complete cannot write into the same
  // ledger as agent telemetry, which is why app-side model and provider reporting had no data
  // behind it rather than merely no UI. agent_usage_daily is deliberately NOT widened: it is the
  // live budget counter, and its composite PRIMARY KEY cannot take a new column by ALTER anyway.
  safeAddColumn('agent_usage_event', 'appId', "TEXT NOT NULL DEFAULT ''");
  safeAddColumn('agent_usage_event', 'surface', "TEXT NOT NULL DEFAULT ''");
  // Where a model call was processed and the highest classification of the stored content it was
  // given (the privacy proof; mirrors Postgres 0149), for a database made before 2026-12-05. The
  // archive carries both, so a call moved there keeps what was recorded of it.
  safeAddColumn('agent_usage_event', 'region', "TEXT NOT NULL DEFAULT ''");
  safeAddColumn('agent_usage_event', 'labelRank', 'INTEGER');
  safeAddColumn('agent_usage_event_archive', 'region', "TEXT NOT NULL DEFAULT ''");
  safeAddColumn('agent_usage_event_archive', 'labelRank', 'INTEGER');
  // The size of a call's answer, and its sum, maximum and over-budget count in the rollup (mirrors
  // Postgres 0137), for a database made before 2026-11-24.
  safeAddColumn('usage_calls', 'answerChars', 'INTEGER NOT NULL DEFAULT 0');
  safeAddColumn('usage_calls_archive', 'answerChars', 'INTEGER NOT NULL DEFAULT 0');
  safeAddColumn('usage_rollup', 'answerCharsSum', 'INTEGER NOT NULL DEFAULT 0');
  safeAddColumn('usage_rollup', 'answerCharsMax', 'INTEGER NOT NULL DEFAULT 0');
  safeAddColumn('usage_rollup', 'answersOverBudget', 'INTEGER NOT NULL DEFAULT 0');

  // ── Owner lifecycle (mirrors Postgres 0047, BR-04) ──
  // The first "account exists but cannot act" state: deactivation flag, who set it, and the SSO
  // connection that manages the account's lifecycle over SCIM. Index AFTER the ALTERs, and partial,
  // because unmanaged accounts are the common case.
  safeAddColumn('owners', 'disabledAt', 'TEXT');
  safeAddColumn('owners', 'disabledBy', 'TEXT');
  safeAddColumn('owners', 'managedBy', 'TEXT');
  // The read-only state of an account (mirrors Postgres 0210).
  safeAddColumn('owners', 'readOnlyAt', 'TEXT');
  safeAddColumn('owners', 'readOnlyBy', 'TEXT');
  safeAddColumn('owners', 'readOnlyReason', 'TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS idx_owners_managed_by ON owners(managedBy) WHERE managedBy IS NOT NULL;');
  // The fold's cursor. Both columns predate this change, so it could live in block 1 — it sits here
  // next to the ALTERs it belongs with, which costs nothing and keeps the change readable in one place.
  db.exec('CREATE INDEX IF NOT EXISTS idx_agent_usage_event_cursor ON agent_usage_event(ts, id);');

  // instance may be NULL since a principal can bring a client of their own (schema-rebuilds.ts).
  relaxProviderClientsInstance(db);
  safeAddColumn('provider_clients', 'principal', 'TEXT');
  // Which directory a principal's own Microsoft app lives in. Added after the rebuild, not in it: the rebuild
  // only runs on a database old enough to still have instance NOT NULL, so a database that
  // already went through it would otherwise never get this column. Mirrors Postgres 0053.
  safeAddColumn('provider_clients', 'tenant', 'TEXT');

  // Indexes AFTER the columns exist, in both branches. A partial index on (provider, instance) so
  // that principal rows -- which carry no instance -- do not collapse into one row per provider,
  // and one client per principal per provider so a second replaces the first rather than leaving
  // two rows and a coin toss over which one a refresh uses.
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_provider_clients_key
      ON provider_clients(provider, instance) WHERE instance IS NOT NULL AND principal IS NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_provider_clients_principal
      ON provider_clients(provider, principal) WHERE principal IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_connections_provider_client
      ON connections(providerClientId) WHERE providerClientId IS NOT NULL;
  `);

  // Which company sent an outbound message (TARGET-072). The NEW-database column is in
  // schema-tables-4.ts; this is the same column for a database that already exists, and BOTH are
  // needed — a column added in only one of the two places boots fine on one road and throws
  // "no such column" on the other. The index comes after the column, in the same block, because
  // an index created before its column has taken down the boot here twice.
  safeAddColumn('outbound_messages', 'organismId', 'TEXT');
  // Who pressed send. Mirrors Postgres 0054.
  safeAddColumn('outbound_messages', 'sentBy', 'TEXT');
  // The company by id (the daily limit counts by it), who made an opt-out, and the row a removed
  // contact leaves for its marks. Mirrors Postgres 0174, where the reasons stand.
  safeAddColumn('outbound_messages', 'companyId', 'TEXT');
  safeAddColumn('outbound_contacts', 'optOutBy', 'TEXT');
  safeAddColumn('outbound_contacts', 'removedAt', 'TEXT');
  // When a mail to the contact last started. Mirrors Postgres 0175.
  safeAddColumn('outbound_contacts', 'mailedAt', 'TEXT');
  // When the recipient last unsubscribed, and last took it back. Mirrors Postgres 0184.
  safeAddColumn('outbound_contacts', 'unsubscribedAt', 'TEXT');
  safeAddColumn('outbound_contacts', 'resubscribedAt', 'TEXT');
  // The sender's own opt-out while the recipient's is in force. Mirrors Postgres 0184.
  safeAddColumn('outbound_contacts', 'senderOptOutAt', 'TEXT');
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_outbound_messages_company
      ON outbound_messages(ownerGhii, organismId, createdAt);
    CREATE INDEX IF NOT EXISTS idx_outbound_messages_companyid ON outbound_messages(ownerGhii, companyId, createdAt) WHERE companyId IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_outbound_contacts_removed ON outbound_contacts(ownerGhii, emailHash) WHERE removedAt IS NOT NULL;
  `);

  // Where a package came from, when it was pulled off another node: the source, the instant its
  // signature says it was published there, and the key that signature was checked against. One JSON
  // column rather than eight scalars, because nothing queries inside it. Mirrors Postgres 0070.
  safeAddColumn('packages', 'upstream', 'TEXT');
  // The status an archived version had, and a listing's edit that waits for an operator. Mirrors Postgres 0200.
  safeAddColumn('packages', 'archivedFrom', 'TEXT');
  safeAddColumn('template_listings', 'proposedEdit', 'TEXT');

  // A managed install takes its code and layout from the package and refuses local edits; an
  // editable one is every install made before this column existed. `forkedAt` is when the owner
  // turned a managed install into their own editable copy. Mirrors Postgres 0087.
  safeAddColumn('package_instances', 'mode', "TEXT DEFAULT 'editable'");
  safeAddColumn('package_instances', 'forkedAt', 'TEXT');
  // Whether the daily package check updates the install by itself. Mirrors Postgres 0088.
  safeAddColumn('package_instances', 'autoUpdate', 'INTEGER NOT NULL DEFAULT 0');
  // The set install a package belongs to, and the copy of each package it names in expects.packages
  // that it uses (a JSON object; package-dependencies.ts). Mirrors Postgres 0145.
  safeAddColumn('package_instances', 'setInstall', 'TEXT');
  safeAddColumn('package_instances', 'dependencyInstances', 'TEXT');

  applyPublishColumns(db, safeAddColumn); // publish_attempts.post and .caption (Postgres 0186 and 0187)

  // The language a person chose to be written to in. Postgres has had this column since the feature
  // shipped; SQLite never did, and `upsertNotificationPreferences` returned the CALLER's object, so
  // the write looked like it took and every push and email from a SQLite node went out in English
  // whatever the owner had picked. Review item 5.3, 2026-09-06.
  safeAddColumn('notification_preferences', 'locale', 'TEXT');

  // extension_instances.createdByAgent/.translations, and the vault's hosts and hostBinding columns
  // (Postgres 0078 and 0099), in schema-columns-extensions.ts.
  applyExtensionColumns(safeAddColumn);

  // Decision rules: which rule ran, at which version, what its bands made of the answers, and whose
  // key paid. Columns rather than document fields, because the quality view counts by them. The
  // index goes here and not in schema-tables-3.ts: a database made before the column would fail on
  // an index that names it. Mirrors Postgres 0080.
  safeAddColumn('ai_decisions', 'rule', 'TEXT');
  safeAddColumn('ai_decisions', 'ruleVersion', 'INTEGER');
  safeAddColumn('ai_decisions', 'outcome', 'TEXT');
  safeAddColumn('ai_decisions', 'keyScope', 'TEXT');
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_ai_decisions_rule ON ai_decisions(ownerGhii, rule, createdAt);
    CREATE INDEX IF NOT EXISTS idx_ai_decisions_principal ON ai_decisions(ownerGhii, principal, createdAt);
  `);
  // Decision providers: which one answered, and whether it ran on this machine. Older rows read as
  // 'typesafe' and 'hosted', which is what they were. Mirrors Postgres 0081.
  safeAddColumn('ai_decisions', 'provider', 'TEXT');
  safeAddColumn('ai_decisions', 'providerKind', 'TEXT');
  // The AI-provenance record of a company's current description. Mirrors Postgres 0095.
  safeAddColumn('companies', 'descriptionProvenanceId', 'TEXT');
  // Who may open a company's front page: NULL anyone, 'signed-in' or 'organism:<id>'. Mirrors Postgres 0106.
  safeAddColumn('companies', 'frontPageAccess', 'TEXT');
  // A company's Peppol participant id (scheme, colon, identifier). Mirrors Postgres 0144.
  safeAddColumn('companies', 'peppolId', 'TEXT');
  // Whether a company is in the VAT register; NULL when its owner has not said. Mirrors Postgres 0177.
  safeAddColumn('companies', 'vatStatus', 'TEXT');
  // A company's own account at the e-invoice operator: the account id, and its key as ciphertext. Mirrors Postgres 0146.
  safeAddColumn('companies', 'einvoiceAccountId', 'TEXT');
  safeAddColumn('companies', 'einvoiceAccountKeyEnc', 'TEXT');
  // A company's register checks and its signatories, each one JSON document. Mirrors Postgres 0148.
  safeAddColumn('companies', 'verification', 'TEXT');
  safeAddColumn('companies', 'signatories', 'TEXT');
  // The issuer the MCP token endpoint trusts for an SSO connection, as JSON. Mirrors Postgres 0150.
  safeAddColumn('sso_connections', 'mcpAccess', 'TEXT');
  // One issuer belongs to one connection, and the token endpoint reads the connection by it. After
  // the ALTER above, because the index names the column it adds.
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_sso_connections_mcp_issuer
    ON sso_connections(json_extract(mcpAccess, '$.issuer')) WHERE mcpAccess IS NOT NULL`);
  // storage_files: the UTF-8 verdict, the AI-provenance record and the object reference (schema-columns-files.ts).
  applyFileColumns(safeAddColumn, sql => db.exec(sql));
  // memory: the app whose grant wrote the value (schema-columns-memory.ts).
  applyMemoryColumns(safeAddColumn, sql => db.exec(sql));
  // The size of a schema lock (storage/schema-lock-size.ts); NULL on an older row, whose text is measured.
  // Mirrors Postgres 0205.
  safeAddColumn('schemas', 'bytes', 'INTEGER');
  safeAddColumn('account_schema_locks', 'bytes', 'INTEGER');
  // Who chose a subdomain label, 'operator' or 'publisher'; NULL until classified. Mirrors Postgres 0116.
  safeAddColumn('subdomain_sites', 'origin', 'TEXT');
  // When the app a label served went away, so the label is held (ISO text); NULL otherwise. Mirrors Postgres 0117.
  safeAddColumn('subdomain_sites', 'heldSince', 'TEXT');
  // The AI-provenance record of delivered work and a settled v2 task. Mirrors Postgres 0098.
  safeAddColumn('work', 'aiProvenanceId', 'TEXT');
  safeAddColumn('agent_v2_tasks', 'aiProvenanceId', 'TEXT');
  // What the provider adds about a delivery (JSON text); NULL when none was sent. Mirrors Postgres 0165.
  safeAddColumn('work', 'deliveryMetadata', 'TEXT');
  // Work between two servers (JSON text): this side, the other server, the route, the signed steps.
  // NULL when both parties are on this server. Mirrors Postgres 0167.
  safeAddColumn('work', 'federation', 'TEXT');
  // Work with another server, for the reads that look only at it (listWorkToForget each minute). Mirrors Postgres 0182.
  db.exec('CREATE INDEX IF NOT EXISTS idx_work_across ON work(createdAt) WHERE federation IS NOT NULL;');
  // The task made from a work item, found by its tracking code when the requester is erased. Mirrors Postgres 0183.
  db.exec('CREATE INDEX IF NOT EXISTS idx_agent_tasks_work ON agent_tasks(workTrackingCode) WHERE workTrackingCode IS NOT NULL;');
  // When the provider delivered (ISO text); NULL when not delivered, or delivered earlier. Mirrors Postgres 0181.
  safeAddColumn('work', 'deliveredAt', 'TEXT');
  // How a voucher's money moved ('cash', 'card', 'transfer', 'other'); NULL when nobody recorded it. Mirrors Postgres 0133.
  safeAddColumn('finance_vouchers', 'paymentMethod', 'TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS idx_finance_vouchers_payment_method ON finance_vouchers(paymentMethod, date) WHERE paymentMethod IS NOT NULL;');
  // Whose books a voucher and a fiscal year are in, when the account has several companies; NULL in an
  // organism's shared books and in the person's own. Mirrors Postgres 0176.
  safeAddColumn('finance_vouchers', 'companyId', 'TEXT');
  safeAddColumn('finance_fiscal_years', 'companyId', 'TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS idx_finance_vouchers_company_date ON finance_vouchers(ownerGhii, companyId, date) WHERE companyId IS NOT NULL;');
  // The vouchers of one payment (commerce/sale-income.ts). Mirrors Postgres 0178.
  db.exec('CREATE INDEX IF NOT EXISTS idx_finance_vouchers_tracking ON finance_vouchers(ownerGhii, trackingCode) WHERE trackingCode IS NOT NULL;');
  // Which of a trusted issuer's credentials prove who a person is (JSON list); NULL accepts all. Mirrors Postgres 0178.
  safeAddColumn('trusted_issuers', 'credentialTypes', 'TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS idx_ai_decisions_provider ON ai_decisions(ownerGhii, provider, createdAt);');

  // ── Memory full-text search (Tier-1 librarian retrieval) ──
  // FTS5 is built into better-sqlite3 — no dependency. A standalone virtual table mirrors the
  // searchable text of every memory row (key + JSON value + tags), keyed by memory.rowid. AFTER
  // INSERT/UPDATE/DELETE triggers keep it in sync SYNCHRONOUSLY, so a just-captured note is
  // immediately findable (the librarian "capture → ask" loop tolerates no indexing lag). Search
  // uses `memory_fts MATCH ?` joined back to memory by rowid, ranked by bm25.
  // See docs/internal/design-organism-notebook-and-librarian.md §4 (Tier 1).
  //
  // ARCHIVE SPLIT: the live index `memory_fts` holds ONLY active rows; archived rows live in a
  // parallel `memory_archive_fts`. So a normal librarian search (over memory_fts) never even scans
  // archived content — the working set is physically smaller — while "archive search" runs against
  // memory_archive_fts. The triggers route each row by `new.archived`; archiving a row (an UPDATE
  // setting archived=1) moves its FTS entry from the live index to the archive index automatically.
  // The triggers are DROPped + recreated (not IF NOT EXISTS) so upgraded DBs that already carry the
  // pre-split single-table triggers pick up the archive-aware bodies.
  //
  // THE INDEXED VALUE IS `searchValues`, the scalar values to six levels without field names, which is
  // the PostgreSQL rule (storage/search-text.ts, feature-list audit #52). The raw JSON is the fallback
  // only for a row that has no searchValues yet; backfillMemorySearchValues below fills those.
  safeAddColumn('memory', 'searchValues', 'TEXT');
  db.exec(`
    CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(
      key, value, tags,
      tokenize = 'unicode61 remove_diacritics 2'
    );
    CREATE VIRTUAL TABLE IF NOT EXISTS memory_archive_fts USING fts5(
      key, value, tags,
      tokenize = 'unicode61 remove_diacritics 2'
    );

    DROP TRIGGER IF EXISTS memory_fts_ai;
    DROP TRIGGER IF EXISTS memory_fts_ad;
    DROP TRIGGER IF EXISTS memory_fts_au;

    CREATE TRIGGER memory_fts_ai AFTER INSERT ON memory BEGIN
      INSERT INTO memory_fts(rowid, key, value, tags)
      SELECT new.rowid, new.key, COALESCE(new.searchValues, new.value, ''), COALESCE(new.tags, '') WHERE new.archived = 0;
      INSERT INTO memory_archive_fts(rowid, key, value, tags)
      SELECT new.rowid, new.key, COALESCE(new.searchValues, new.value, ''), COALESCE(new.tags, '') WHERE new.archived = 1;
    END;
    CREATE TRIGGER memory_fts_ad AFTER DELETE ON memory BEGIN
      DELETE FROM memory_fts WHERE rowid = old.rowid;
      DELETE FROM memory_archive_fts WHERE rowid = old.rowid;
    END;
    CREATE TRIGGER memory_fts_au AFTER UPDATE ON memory BEGIN
      DELETE FROM memory_fts WHERE rowid = old.rowid;
      DELETE FROM memory_archive_fts WHERE rowid = old.rowid;
      INSERT INTO memory_fts(rowid, key, value, tags)
      SELECT new.rowid, new.key, COALESCE(new.searchValues, new.value, ''), COALESCE(new.tags, '') WHERE new.archived = 0;
      INSERT INTO memory_archive_fts(rowid, key, value, tags)
      SELECT new.rowid, new.key, COALESCE(new.searchValues, new.value, ''), COALESCE(new.tags, '') WHERE new.archived = 1;
    END;
  `);
  // Rows written before searchValues existed get it now; the update trigger re-indexes each one.
  backfillMemorySearchValues(db);
  fillMemorySearchIndexes(db);
  // Ledger, action and work rows move from the bare account name to the GHII on evidence, once (Postgres 0086);
  // then one ledger row per federation settlement (Postgres 0122), after the move has renamed rows.
  moveActionsAndWorkToFullIdentity(db);
  // Tasks made from the work of requesters erased before the erasure reached them (Postgres 0183).
  renameErasedRequestersInTasks(db);
  nameErasedInGallery(db); // names left in the template gallery by earlier erasures (Postgres 0193)
  oneRowEach(db); // the unique keys Postgres 0001 has on board subscriptions and organism memberships
  settleOncePerTrackingCode(db);
  // One debit row per outbound settlement (Postgres 0166).
  settleOutOncePerTrackingCode(db);
  // knowledge_reviews.subjectGaii, and the stored reviews bound to their package once (Postgres 0164).
  bindKnowledgeReviewsToSubject(db);
}


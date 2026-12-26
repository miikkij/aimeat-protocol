/**
 * @file service-init.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Server bootstrap step that initializes runtime services after
 *   storage is ready: scheduler + core job handlers, federation heartbeat/peer
 *   recovery, directory indexing, personal-node tunnels, anonymous mode, mailbox
 *   push, and one-shot data seeding/hygiene jobs (profile/CSM/knowledge/prompt/
 *   cortex seeds, legacy app ownerName normalization).
 * @structure initializeServices() — wires all of the above and returns the
 *   shared service handles consumed by route mounting.
 * @usage const services = await initializeServices(config, storage);
 * @version-history
 *   2026-12-26 — removeLeftVersionsOnce: the earlier versions whose record is gone (security review portion 59).
 *   2026-12-25 — sealStoredAgentSecrets(), after the node listens: the secrets of agent webhooks and delivery
 *     targets stored in clear are sealed (security review portion 61b, F-7edfe092d0).
 *   2026-12-25 — The node context gets the extension runner (extensionRun) first, for an extension that
 *     serves as an AI provider; the import it replaces closed an import cycle.
 *   2026-12-25 — settleNamesLeftOnce: the names older account erasures left in other people's records
 *     (security review portion 59).
 *   2026-12-25 — removeOrphanDelegations: a delegation whose channel was disconnected goes at the start
 *     (security review portion 54).
 *   2026-12-24 — startHomeLinks: a person's own computer joins this node, or this node joins one.
 *   2026-12-22 — The personal-node notices send mail through the node's mail service (security review
 *     portion 37, F-d9df1b509d).
 *   2026-12-23 — keepPublicAddresses(): which peers were reached at a public address is kept with their
 *     rows (services/federation/peer-address.ts; security review portion 46).
 *   2026-12-23 — The network round also sends again a handover, or the answer to one, that the partner hub
 *     did not take (services/federation/network/handover-ask.ts; security review portion 47).
 *   2026-12-24 — The files of a restored backup go back into their file store after the node listens.
 *   2026-12-17 — The daily package-renewals job sends again the revokes of refunded purchases the repository
 *     did not take (package-place-refund.ts retryPendingRevokes; secaudit portion 28, F-bb31c4a63c), and gives
 *     the offers an earlier erasure left under a released name the pseudonym (scrubOffersOfErasedAuthors, F-88fbe66a7a).
 *   2026-12-16 — An hourly round closes an outsider's account after its last day (federation phase D.1).
 *   2026-12-16 — The network round withdraws a person's own node whose person or rule is gone (federation phase C.1).
 *   2026-12-16 — The network sync runs what the hub kept for this node (federation phase B.4, relay-receive.ts heldReceiver).
 *   2026-12-15 — The node context's mcpSessions closer (mcp/session-registry.ts), so a credential cut made
 *     in a service closes the agent's open MCP sessions (coherence C4).
 *   2026-12-15 — The network sync round also reads the anchors' vouches, at most once an hour (federation phase 5.5).
 *   2026-12-14 — The hourly home-move round (services/identity/move-home.ts moveRound, federation phase 4).
 *   2026-12-13 — registerForwarding and registerMembershipNotices: forwarded tool calls and the membership
 *     map (federation phase 3).
 *   2026-12-13 — registerAccountNoticePeers: account changes reach the peers that hold member accounts.
 *   2026-12-13 — The network sync round every five minutes (services/federation/network/member.ts).
 *   2026-12-12 — startTaskPush(): a runnable agent task reaches the agent's v2 push targets (services/agent/task-push.ts).
 *   2026-12-11 — The daily package-renewals also clears the places' old purchase records (package-place-purchase.ts).
 *   2026-12-11 — startSupportUpstreamLink(): the support upstream the settings name is linked at start, not awaited.
 *   2026-12-10 — useUsageLimits(config.rateLimits): the per-account limiters read this node's usage limit settings.
 *   2026-12-04 — The daily package-peer-cleanup also writes every package grant again from the AIMEAT groups.
 *     The daily package-upstream-check tells the operators about the private packages the default
 *     repository serves this AIMEAT, and runs with federation off when a default repository is set.
 *   2026-11-26 — scheduleOwnerExports: the data export queue and its hourly sweep (services/owner-export/runner.ts).
 *   2026-11-24 — After the stored peers load, the Core FED-16 step names the peers whose sign-in checks
 *     stopped, from the same rows (services/federation/signin-permission-step.ts).
 *   2026-11-14 — The hourly team-end sweep (services/team/expiry.ts): temporary members and team end days.
 *   2026-11-07 — seedCsmTemplates is imported from services/csm/seed.ts, where it moved unchanged.
 *   2026-11-05 — resumeReencryptAtBoot: a data key re-encrypt job left running is taken up again
 *     (codebase analysis 2026-11-03, decision 4a of 2026-11-05).
 *   2026-11-04 — The mail service, scheduler, workflow engine, AI job service and connector tunnel manager go into the node
 *     context (services/node-context.ts provideNodeService) at the same points the five set*Active* handles were set
 *     (codebase analysis 2026-11-03, item D-i).
 *   2026-11-04 — The federation book, the memory bin, the lapsed memberships, the AI-disclosure sweep and both notification
 *     sweeps run in one node process per round (services/process-lease.ts claimedSweep; codebase analysis 2026-11-03,
 *     item HA 2.7). One process runs each of them exactly as before.
 *   2026-11-04 — The event bus between the node's processes starts last (./bus-relay-start.ts), and a stored peer row becomes the in-memory peer through services/federation-peer-reload.ts peerInfoFromRow, moved there unchanged (codebase analysis 2026-11-03, HA stage 2, e2-bus).
 *   2026-11-04 — setupAnonymousIdentity moved unchanged to ./anonymous-identity.ts (800-line limit after the HA stage 1 merge).
 *   2026-11-04 — createEmailService gets storage, so mail retries go through the stored outbox (codebase analysis 2026-11-03, HA 1.5).
 *   2026-11-04 — The maintenance state is services/maintenance-cache.ts: re-read from storage, so a CLI stop reaches the running node (codebase analysis 2026-11-03, item A8). The boot seeding runs under the boot lock (./boot-seed-lock.ts; HA stage 1).
 *   2026-11-01 — The schedule kinds handed to the Scheduler moved to ./schedule-kinds.ts, which adds dataproduct (plan doc-mvwxcas3dom3, D9.5).
 *   2026-10-29 — The peer registry is made with peerRegistry(config.nodeId), so gatePeer refuses this node's own id at every door (secaudit2026oct26 round 8c).
 *   2026-10-27 — A stored peer with this node's own id is not loaded into the peer registry, with a log line (secaudit2026oct26).
 *   2026-10-25 — refreshOpenings: the apps open to the internet on a closed node load at start (services/internet-opening/). scheduleGoalSweep: the agent goals' minute sweep (services/goals/goals-sweep.ts). seedBundledCortexes gets the node id, for the incident a shipped cortex name held by another account opens (secaudit2026oct22).
 *   2026-10-24 — scheduleAgreementSweep: the hourly reminders, lapsed notices and signing reads of the
 *     data processing agreements (services/compliance-agreements-gaps.ts, plan doc-mvmr4i2wdk0p D4).
 *   2026-10-23 — flagOrphanPeerApprovalsOnce after the peer registry loads, with its node ids: the approved
 *     peering requests no peer stands behind go to the Security page (secaudit2026oct22).
 *   2026-10-22 — setStepMemoryWrite(writeMemoryRecord): a workflow step's answer to an `organism.*` key
 *     is written through the shared memory write (services/workflow/step-write.ts; secaudit 2026-10, r66).
 *   2026-10-21 — The once-only keep steps (keepAppExtensionSchedulesOnce and the scope chain through
 *     keepOnDoneForAppsOnce) moved unchanged to once-only-keep-steps.ts (max-file-lines), and the
 *     whole of it is awaited before the node serves requests.
 *   2026-10-21 — keepDatapackageReadForAppsOnce(): an app that reads data packages keeps storage:read (secaudit 2026-10 v41).
 *   2026-10-21 — keepOnDoneForAppsOnce(): a published app whose AI jobs bind on_done keeps ext:invoke
 *     (services/app-on-done-keep-migration.ts, secaudit 2026-10).
 *   2026-10-21 — keepAppExtensionSchedulesOnce(), awaited before the scheduler starts: an app's extension
 *     schedule made before the kind asked ext:invoke keeps firing (services/schedule-extension-keep.ts).
 *   2026-10-20 — registerVisitorPeers(peers): the live peer registry is filed for the credential check,
 *     which ends a visitor's session when its home peer is removed or restricted (auth/visitor-peer.ts).
 *   2026-10-20 — keepStorageReadForAppsOnce(), chained after the third scope step: the published apps
 *     that read /v1/pub keep storage:read (services/app-storage-read-keep-migration.ts).
 *   2026-10-20 — registerDirectoryNotifier(): the member-directory refresh is reachable from the
 *     services and jobs that change who belongs in it (secaudit 2026-10,
 *     consent-write:revoke-directory-refresh-optional).
 *   2026-10-18 — Core handler subscription-renewals (commerce/subscriptions.ts; Comicland v3 A-5).
 *   2026-10-16 — Caught errors are logged with errorFields(err), so the line carries the message and the stack instead of {} (QA audit E1-04).
 *   v1.22.0 — 2026-10-13 — migrateRestScopeKeepWorkingOnce(), chained after migrateAgentReadGrantOnce: on the
 *     first start as 4.0.x, every word the 4.0.0 scope gates check goes to the agents and approved
 *     ecosystem apps that existed before the start (services/rest-scope-keep-working-migration.ts).
 *   v1.21.0 — 2026-10-12 — migrateAgentReadGrantOnce(), chained after migrateRestScopeGatesOnce: once per
 *     node, agent:read goes to every existing agent and approved ecosystem app.
 *   v1.20.0 — 2026-10-12 — migrateRestScopeGatesOnce(), chained after migrateToolScopeWordsOnce: once per
 *     node, the new word of the REST scope gates (packages:read) goes to every existing agent and
 *     approved ecosystem app (services/rest-scope-gates-migration.ts).
 *   v1.19.0 — 2026-10-09 — sealPlaintextTotpSecrets() and sealPlaintextConfigSecrets() at boot: TOTP
 *     secrets and secret Config rows stored in plain text are encrypted when the node has a key
 *     (secrets audit 2026-10-09, S4).
 *   v1.18.0 — 2026-10-09 — sealLegacyTransportSecrets() and removeDeletedAgentsConnections() at boot,
 *     after the extension secrets are bound (secrets audit 2026-10-09, chapter 2).
 *   v1.17.0 — 2026-10-09 — bindLegacyExtensionSecrets() at boot, awaited before the shipped
 *     extensions are seeded (secrets audit 2026-10-09, 1.1).
 *   v1.17.0 — 2026-10-10 — startConnectorRegistry(): connectors are recorded as they connect and
 *     disconnect.
 *   v1.16.0 — 2026-10-08 — startPendingEnrolment(): a connector connecting gets the offer for its
 *     owner's approved agents that have no key yet (services/agent-pending-enrolment.ts).
 *   v1.15.0 — 2026-10-02 — migrateImplicitFreeModelOnce(): once per node, the free router a key-only
 *     save wrote as the owner's chat model is cleared (services/openrouter-settings-migration.ts).
 *   v1.0.0 — pre-2026-06 — Initial service bootstrap extraction
 *   v1.1.0 — 2026-06-05 — Run storage.normalizeAppOwnerNames() at startup to
 *     reunite agent-published apps with the owner's "Published Apps".
 *   v1.2.0 — 2026-06-09 — Chain storage.mergeForkedAppBuckets() after the
 *     ownerName normalization to consolidate forked ownerGaii app buckets.
 *   v1.3.0 — 2026-09-06 — seedBuiltinExtensions(): the extensions the node ships are installed and
 *     switched on at boot, and updated when the build moves past what is stored. Nothing was
 *     seeded here before, so an extension a feature depends on arrived only if somebody uploaded
 *     it — which for a living document's hooks means the feature did not exist on a fresh node.
 *   v1.4.0 — 2026-09-16 — sealStoredPspRecords(): encrypts the Stripe secrets of seller records
 *     written before they were stored sealed (commerce/psp-secrets.ts).
 *   v1.15.0 — 2026-10-06 — migrateToolScopeWordsOnce(): once per node, agents approved before the
 *     2026-10-06 MCP tool scope words keep their workspace read and send-as-owner tools
 *     (services/tool-scope-words-migration.ts).
 *   v1.14.0 — 2026-09-30 — migrateScopeVocabulary gets the node id: its agent half runs once per node
 *     and widens only agents approved before the words had names.
 *   v1.7.0 — 2026-09-25 — migrateOperatorAdminOnce(), chained after the scope vocabulary: once per
 *     node, the operator's full-access agents get operator:admin (services/operator-admin-migration.ts).
 *   v1.6.0 — 2026-09-26 — migrateMailReadConsent(): once per node, the owners whose apps held
 *     connections:use beside a mailbox this node can read get one notice with a button per app
 *     (services/mail-read-consent.ts).
 *   v1.5.0 — 2026-09-25 — A persisted peer comes back with its own relay-claim setting and its last
 *     claimed and unclaimed relay times.
 *   v1.8.2 — 2026-09-26 — normalizeAppOwnerNames gets this node's id and strips only its own suffix,
 *     so a visitor's app is never folded into the local namesake's (secaudit 2026-09, A6-4).
 *   v1.8.1 — 2026-09-26 — The same comment: the agents' buttons let each agent read again, as the
 *     apps' do. No code changed here.
 *   v1.8.0 — 2026-09-26 — The comment at migrateMailReadConsent() says it tells owners about their
 *     agents too. No code changed here.
 *   v1.10.0 — 2026-09-28 — loadCatalog() (awaited): the model catalogue into the process cache, the
 *     seed written for any type the node has no record of (System 2 plan, V4).
 *   v1.9.0 — 2026-09-26 — After the Design Book seed, noticeFailingComponents(): a proposer whose stored
 *     component no longer passes the bench this build runs is told once (design-book/component-notice.ts).
 *   v1.10.0 — 2026-09-27 — migrateAppToolsKeysOnce(): once per node, app tool manifests move to the
 *     app's filename key (services/app-tools-key.ts).
 *   v1.10.1 — 2026-09-26 — Anonymous mode is switched on for this node's id (auth/node-auth.ts).
 *   v1.11.0 — 2026-09-28 — The `package-upstream-check` core handler, registered after the peers load
 *     (services/packages/peer/package-upstream-refresh.ts).
 *   v1.12.0 — 2026-09-28 — The install set named by AIMEAT_INSTALL_SET is applied after the peers load
 *     (services/install-set-startup.ts).
 *   v1.15.0 — 2026-10-02 — The two task-start one-time changes (services/task-start-migrations.ts):
 *     basic agents nobody has set start on their own, app grants with memory:delete get memory:purge.
 *   v1.14.0 — 2026-10-02 — The `package-peer-cleanup` core handler, on a package repository
 *     (services/packages/peer/package-peer-limits.ts).
 *   v1.13.0 — 2026-10-02 — The `package-renewals` core handler, after the peers load
 *     (services/packages/sale/package-renewals.ts).
 *   v1.13.0 — 2026-09-29 — The `refinery` schedule kind's executor is registered on the scheduler
 *     (services/refinery/scheduled-job.ts), which the scheduler cannot import without a cycle.
 *   v1.13.1 — 2026-09-29 — The daily package check also runs with package federation off when an
 *     applied install set names a repository (services/install-set-trust.ts).
 */
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { loadMaintenanceCache, type MaintenanceCache } from '../services/maintenance-cache.js';
import { holdBootLock } from './boot-seed-lock.js';
import type { PeerInfo } from '../services/federation.js';
import type { ServiceSummary } from '../utils/service-summary.js';
import { setupAnonymousIdentity } from './anonymous-identity.js';
import { registerVisitorPeers } from '../auth/visitor-peer.js';
import { startHeartbeatJob, setOnPeerRecovery, peerRegistry } from '../services/federation.js';
import { startScreenshotAutoCapture } from '../services/screenshot-capture.js';
import { presence } from '../services/presence.js';
import { assembleBook, pullBook } from '../services/federation/book.js';
import { performKeyExchange } from '../routes/federation.js';
import { TunnelManager } from '../services/personal-tunnel.js';
import { ConnectTunnelManager } from '../services/connect-tunnel.js';
import { startPendingEnrolment } from '../services/agent/pending-enrolment.js';
import { startConnectorRegistry } from '../services/connector/registry.js';
import { seedProfileSchemas } from '../services/profile-schemas.js';
import { seedCsmTemplates } from '../services/csm/seed.js';
import { seedManifestSchema } from '../services/manifest-schema.js';
import { seedTemplateBundles } from '../services/template-bundles.js';
import { seedKnowledgeTemplates } from '../services/knowledge.js';
import { seedDesignBook } from '../services/design-book/lifecycle.js';
import { noticeFailingComponents } from '../services/design-book/component-notice.js';
import { seedSystemPrompts } from '../services/prompts/seeder.js';
import { loadCatalog } from '../services/ai/catalog/store.js';
import { seedBundledCortexes } from '../services/cortex/seeder.js';
import { seedBuiltinExtensions } from '../services/builtin-extension-seeder.js';
import { seedExamplePackages } from '../services/packages/compose/package-seeder.js';
import { migrateScopeVocabulary } from '../services/scope/vocabulary-migration.js';
import { migrateMailReadConsent } from '../services/mail-read-consent.js';
import { migrateBasicAgentsTaskStartOnce, grantPurgeToAppGrantsOnce } from '../services/task/start-migrations.js';
import { migrateImplicitFreeModelOnce } from '../services/openrouter-settings-migration.js';
import { runOnceOnlyKeepSteps } from './once-only-keep-steps.js';
import { nameClosedSignInPeersOnce } from '../services/federation/signin-permission-step.js';
import { flagOrphanPeerApprovalsOnce } from '../services/federation/orphan-approvals.js';
import { peerInfoFromRow } from '../services/federation/peer-reload.js';
import { keepPublicAddresses } from '../services/federation/peer-address.js';
import { startNodeBusRelay } from './bus-relay-start.js';
import { startHomeLinks } from '../services/home-link/start.js';
import { migrateOperatorAdminOnce } from '../services/operator/admin-migration.js';
import { migrateAppToolsKeysOnce } from '../services/app/tools-key.js';
import { sealStoredPspRecords } from '../commerce/psp-secrets.js';
import { seedBuiltinSkills } from '../services/skill/seeds.js';
import { DirectoryService, registerDirectoryNotifier } from '../services/directory.js';
import { RealtimeManager } from '../services/realtime/manager.js';
import { MailboxNotificationService } from '../services/mailbox-notification.js';
import { Scheduler } from '../services/scheduler.js';
import { WorkflowEngine } from '../services/workflow/engine.js';
import { setStepMemoryWrite } from '../services/workflow/step-write.js';
import { writeMemoryRecord } from '../services/memory/write.js';
import { AiJobService } from '../services/ai-jobs/index.js';
import { createEmailService } from '../services/email.js';
import { provideNodeService } from '../services/node/context.js';
import { useUsageLimits } from '../config/usage-limits.js';
import { enqueueCatalogueSync } from '../services/catalogue-sync.js';
import { initializeNode } from '../auth/node-keys.js';
import { logger } from '../utils/logger.js';
import { claimedSweep } from '../services/process-lease.js';
import { errorFields } from '../utils/error-fields.js';
import { sweepLapsedMemberships } from '../services/app/member-sweep.js';
import { sweepTeamEnds } from '../services/team/expiry.js';
import { sweepMemoryBin } from '../services/memory-bin-sweep.js';
import { sweepUndisclosedPublicContent } from '../services/ai/disclosure-sweep.js';
import { scheduleAgreementSweep } from '../services/compliance/agreements-gaps.js';
import { scheduleGoalSweep } from '../services/goals/goals-sweep.js';
import { schedulePermissionSweep } from '../services/ai-permission/ending.js';
import { startTaskPush } from '../services/agent/task-push.js';
import { sealStoredAgentSecrets } from '../services/agent/outbound-secrets.js';
import { scheduleOwnerExports } from '../services/owner-export/runner.js';
import { sweepHeldPushes, sweepNotificationDigests } from '../services/notifications/sweeps.js';
import { getNotifyPushService } from '../services/notify.js';
import { registerCoreHandlers } from '../services/core-jobs.js';
import { refreshOpenings } from '../services/internet-opening/opening-registry.js';
import { refreshAppDomains } from '../services/app-domains/registry.js';
import { startAgentStop } from '../services/agent/stop-drill.js';
import { registerScheduleKinds } from './schedule-kinds.js';
import { registerAiFunctions } from './ai-functions.js';
import { bindLegacyExtensionSecrets } from '../services/extension/secrets.js';
import { runExtensionActionAsSystem } from '../services/extension/system-run.js';
import { sealLegacyTransportSecrets } from '../services/mcp-client/transport-secrets.js';
import { removeDeletedAgentsConnections, removeOrphanDelegations } from '../services/connections/agent-orphans.js';
import { getEncryptionKey } from '../services/encryption.js';
import { sealPlaintextTotpSecrets } from '../services/totp.js';
import { sealPlaintextConfigSecrets } from '../services/config/at-rest-rows.js';
import { resumeReencryptAtBoot } from '../services/key-reencrypt/job.js';
import { returnFiles, waitingFiles } from '../services/node-backup/files.js';
import { queueAfterListen } from './after-listen.js';
import { settleNamesLeftOnce } from '../services/owner/names-left-once.js';
import { removeLeftVersionsOnce } from '../services/memory-versions/left-versions-once.js';
import { syncMemberships } from '../services/federation/network/member.js';
import { heldReceiver } from '../services/federation/network/relay-receive.js';
import { sweepOwnNodes } from '../services/federation/network/own-nodes.js';
import { tellRefusals } from '../services/federation/network/agreement-hub.js';
import { tellHandovers } from '../services/federation/network/handover-ask.js';
import { closeEndedExternals } from '../services/account/external-round.js';
import { syncAgreementLinks } from '../services/federation/network/agreement-member.js';
import { followHandovers } from '../services/federation/network/agreement-handover.js';
import { syncAnchors } from '../services/federation/anchor/operations.js';
import { moveRound } from '../services/identity/move-home.js';
import { announceKeyMoves } from '../services/identity/move-key.js';
import { syncAllNetworkGroups } from '../services/federation/network/distribution.js';
import { registerAccountNoticePeers } from '../services/federation/member-account/notice.js';
import { registerForwarding } from '../services/federation/member-act/forward.js';
import { registerMembershipNotices } from '../services/federation/member-act/memberships.js';
import { closeMcpSessionsForGaii } from '../mcp/session-registry.js';

export interface ServiceInitResult {
  maintenance: MaintenanceCache;
  directoryService: DirectoryService;
  peers: Map<string, PeerInfo>;
  networkDirectory: Map<string, ServiceSummary>;
  realtimeManager: RealtimeManager | null;
  tunnelManager: TunnelManager | null;
  connectTunnelManager: ConnectTunnelManager | null;
  mailboxNotificationService: MailboxNotificationService | null;
  scheduler: Scheduler;
  workflowEngine: WorkflowEngine;
  aiJobService: AiJobService;
}

/**
 * Initialize all services: scheduler, federation, directory, personal nodes,
 * anonymous mode, seeding, and more.
 */
export async function initializeServices(
  config: AimeatConfig,
  storage: Storage,
): Promise<ServiceInitResult> {
  // Before the first await, so no AI call can start without it (services/ai/internal/extension-provider.ts).
  provideNodeService('extensionRun', runExtensionActionAsSystem);
  // The usage limits the per-account limiters read without a config in hand (config/usage-limits.ts):
  // the tiers of this node's config, which a saved setting changes in place.
  useUsageLimits(config.rateLimits);
  // Maintenance mode: read at boot, set by the operator's switch, and re-read from storage so a stop
  // the CLI or another process made reaches this one (services/maintenance-cache.ts).
  const maintenance = await loadMaintenanceCache(storage);

  // Initialize node keys asynchronously
  initializeNode(config, storage);

  // The boot seeding below runs under the boot lock: a second process starting now waits (PostgreSQL).
  const bootSeeds = await holdBootLock(storage);
  // Anonymous mode: auto-create anonymous owner + agent if not already present
  if (config.anonymousMode) {
    await setupAnonymousIdentity(config, storage);
  }

  // Internal Scheduler System — centralized cron-based job scheduler
  // With storage, a mail whose first attempt failed keeps its retries in the stored outbox (services/outbox.ts).
  // Each service goes into the node context (services/node/context.ts) as it is made, in this order.
  const emailService = createEmailService(config, storage);
  provideNodeService('email', emailService);
  const scheduler = new Scheduler(config, storage, emailService);
  provideNodeService('scheduler', scheduler);

  // Agent Workflows engine — the deterministic run loop; advanced by the scheduler (kind 'workflow'),
  // task-terminal events (agent-tasks route), and its own watchdog sweep.
  const workflowEngine = new WorkflowEngine(config, storage);
  provideNodeService('workflow', workflowEngine);
  // A step's answer to an `organism.*` key goes through the shared memory write (step-write.ts),
  // handed in here because memory-write.ts imports the engine.
  setStepMemoryWrite(writeMemoryRecord);

  // AI jobs — a background model call with a handle. Constructed here rather than per request
  // because the QUEUE is process-wide: the routes, the MCP tools and the sandbox's ctx.ai must all
  // be talking to the same wait line, or each of them enforces its own idea of "full".
  const aiJobService = new AiJobService(config, storage, emailService);
  provideNodeService('aiJobs', aiJobService);

  // Register core job handlers
  registerCoreHandlers(scheduler, config, storage);
  // The apps open to the internet on a closed node, loaded before the first request asks the gate.
  void refreshOpenings({ storage, config });
  // The apps' own addresses this node answers, loaded before the first request asks the Host.
  void refreshAppDomains({ storage, config });
  // The stops that reach wider than one agent (the node's, a shared place's, an owner's stop-all):
  // bound before the first start decision reads them, followed across processes, drills ended at their time.
  await startAgentStop({ storage, config });
  // The refinery, ai and dataproduct kinds (./schedule-kinds.ts).
  registerScheduleKinds(scheduler, storage, config);
  // ctx.ai.fn and the schedule kind `function` (./ai-functions.ts).
  registerAiFunctions(scheduler, storage, config);

  // Seed standardized profile schemas — Phase 0.4
  bootSeeds.track(seedProfileSchemas(storage, `system@${config.nodeId}`)
    .then(count => { if (count > 0) logger.info(`Seeded ${count} profile schemas`); })
    .catch(err => logger.error('Failed to seed profile schemas', errorFields(err))));

  // Seed CSM template schemas from docs/csm-examples/ — Phase 0.2
  bootSeeds.track(seedCsmTemplates(storage, `system@${config.nodeId}`)
    .then(count => { if (count > 0) logger.info(`Seeded ${count} CSM schemas`); })
    .catch(err => logger.error('Failed to seed CSM schemas', errorFields(err))));

  // Seed the generic manifest-format schema (organism.*.meta.manifest) — Phase 3
  bootSeeds.track(seedManifestSchema(storage, `system@${config.nodeId}`)
    .then(count => { if (count > 0) logger.info('Seeded manifest-format schema'); })
    .catch(err => logger.error('Failed to seed manifest schema', errorFields(err))));

  // Seed organism template bundles (project object-type CSMs) globally — Phase 3
  bootSeeds.track(seedTemplateBundles(storage, `system@${config.nodeId}`)
    .then(count => { if (count > 0) logger.info(`Seeded ${count} template-bundle CSMs`); })
    .catch(err => logger.error('Failed to seed template bundles', errorFields(err))));

  // Seed the Design Book's first published parts: the six leiskat, benched like any proposal —
  // a fresh node's Book is never an empty shelf (TARGET-074 phase 5). Then the bench this build
  // runs reads every stored component again, and a proposer whose part no longer passes is told
  // once: a deploy is what changes the bench.
  bootSeeds.track(seedDesignBook(storage, config)
    .catch(err => logger.error('Failed to seed the Design Book', errorFields(err)))
    .then(() => noticeFailingComponents(storage, config))
    .catch(err => logger.error('Failed to bench the Design Book\'s stored components again', errorFields(err))));

  // Seed knowledge packager prompt templates
  bootSeeds.track(seedKnowledgeTemplates(storage, `system@${config.nodeId}`)
    .then(() => logger.info('Knowledge prompt templates seeded'))
    .catch(err => logger.error('Failed to seed knowledge templates', errorFields(err))));

  // AWAITED, unlike the seeders around it, and for the same reason setupAnonymousIdentity above is:
  // a request can arrive for this the moment the port opens. `GET /v1/prompts/playbook/:id` and
  // `GET /v1/prompts/:tier` are PUBLIC and read the managed record, so while this was
  // fire-and-forget a freshly booted node answered 404 for every documented playbook until the
  // seed happened to land. Measured as a flake rather than reasoned about:
  // `e2e-businesslauncher` failed 2 of 3 runs on 2026-09-07 with "Expected 200, got 404" and passed
  // the third, which is what a race looks like from the outside. Every other seeder here backs
  // something no first request needs.
  await seedSystemPrompts(storage)
    .catch(err => logger.error('Failed to seed system prompts', { error: String(err) }));

  // The model catalogue (System 2 plan V4): read into the process cache, the seed written for any
  // type the node has no record of. AWAITED, because the first AI call prices from it; it is seven
  // reads, and loadCatalog never throws.
  await loadCatalog(storage, config);

  // Extension secrets written before 2026-10-09 are rewritten bound to their extension and field
  // (services/extension/secrets.ts). AWAITED and before the shipped extensions are seeded: from now
  // on the sandbox opens only a bound value, and the seed's carry-forward must see the new form.
  // Idempotent; a value that does not open is left as it is; never throws.
  await bindLegacyExtensionSecrets(storage, getEncryptionKey(config));
  // A remote MCP server's stdio env and transport headers written before 2026-10-09 are sealed, and
  // the outside-account connections of agents deleted before that date are removed (secrets audit
  // 2026-10-09, chapter 2). Both act on positive evidence only, are idempotent and never throw.
  await sealLegacyTransportSecrets(storage, getEncryptionKey(config));
  await removeDeletedAgentsConnections(storage, config.nodeId);
  await removeOrphanDelegations(storage, config.nodeId);

  // Secrets stored in plain text before 2026-10-09 are encrypted when the node has a key: TOTP
  // secrets (services/totp.ts) and secret Config rows (services/config/at-rest-rows.ts). Each acts only
  // on a value it can prove is plain, reads its rewrite back first, and never throws.
  await sealPlaintextTotpSecrets(storage, config);
  await sealPlaintextConfigSecrets(storage, config);
  // A data key re-encrypt job a stopped process left running is taken up again (services/key-reencrypt/
  // job.ts). Not awaited; on a node with one data key it reads nothing.
  resumeReencryptAtBoot(storage, config);
  // What the node sends to an agent's own receivers, stored in clear before 2026-12-25, is sealed. Idempotent.
  queueAfterListen('secrets of agent webhooks and delivery targets', () => sealStoredAgentSecrets(storage, config));
  // The files of a restored backup go back into their file store once the node listens (services/node-backup/files.ts).
  if (waitingFiles(config) > 0) queueAfterListen('files of a restored backup', () => returnFiles({ storage, config }));

  // Bring the built-in node-scope skills into step with this build. A skill edited on THIS node is
  // left alone and named in the log; an untouched one follows the repo. Before 2026-08-25 this was
  // create-if-missing, which could not tell those two apart and so never updated anything.
  //
  // AWAITED since 2026-09-18, for the reason the prompts above are. Agents are told to list the
  // skills first, tool descriptions point at skills by name, and the public index is cached: on a
  // fresh node the first request cached whatever had landed so far. With 25 skills the seed won
  // that race; the six conversation skills made it 31, and on Postgres the index then came back
  // with exactly 20 entries and no aimeat-node-guide (e2e-skills 27b, two runs of two). On a node
  // that is already seeded this is two reads per skill.
  await seedBuiltinSkills(storage, config)
    .then(r => {
      const moved = r.created + r.updated + r.adopted;
      if (moved > 0) logger.info(`Built-in skills: ${r.created} created, ${r.updated} updated, ${r.adopted} adopted, ${r.unchanged} already current`);
      if (r.removed.length > 0) logger.info(`Built-in skills retired in this build and removed from this node: ${r.removed.join(', ')}`);
      if (r.diverged.length > 0) logger.info(`Built-in skills edited on this node, left as they are: ${r.diverged.join(', ')}`);
    })
    .catch(err => logger.error('Failed to seed built-in skills', { error: String(err) }));

  // Auto-install bundled cortex extensions (aimeat-ui-*, aimeat-canvas, aimeat-charts)
  bootSeeds.track(seedBundledCortexes(storage, `system@${config.nodeId}`, { nodeId: config.nodeId })
    .then(count => { if (count > 0) logger.info(`Auto-installed ${count} bundled cortex extensions`); })
    .catch(err => logger.error('Failed to seed bundled cortexes', { error: String(err) })));

  // The extensions the node SHIPS (living-hooks, vocab-finto). Installed and switched on when
  // missing, updated in place when this build is newer, and every value an owner set is carried
  // across the update. NOT awaited, deliberately: boot must not wait on it, and a node whose
  // shipped extensions have not landed yet still answers every other door.
  bootSeeds.track(seedBuiltinExtensions(storage, config, scheduler)
    .then(r => {
      if (r.installed.length) logger.info(`Built-in extensions installed: ${r.installed.join(', ')}`);
      if (r.updated.length) logger.info(`Built-in extensions updated: ${r.updated.join(', ')}`);
      if (r.refused.length) logger.error(`Built-in extensions NOT available: ${r.refused.join(', ')}`);
    })
    .catch(err => logger.error('Failed to seed built-in extensions', { error: String(err) })));

  // Auto-seed bundled example packages (digital-signage, aimeat-iam, …) into the catalog so
  // every user can install them without an operator running `aimeat seed`. Idempotent.
  // A node with AIMEAT_SEED_EXAMPLE_PACKAGES=false (a package repository) publishes none and withdraws
  // the ones it published before.
  bootSeeds.track(seedExamplePackages(storage, `system@${config.nodeId}`, { seed: config.seedExamplePackages })
    .then(count => { if (count > 0) logger.info(`Example packages: ${count} ${config.seedExamplePackages ? 'published' : 'withdrawn'}`); })
    .catch(err => logger.error('Failed to seed example packages', { error: String(err) })));

  // Grandfather existing principals onto the scope words added 2026-08-10. An MCP tool with a scope
  // entry is REMOVED from an agent that lacks it, and those 73 tools had no entry until now, so
  // without this every agent connected before today would silently lose them. BOTH families: an app
  // grant is the principal requireScope actually stops, so a word that reaches only agents leaves
  // the tightening that bites live apps exactly as dangerous as it was. Idempotent.
  //
  // Then, once per node, the operator's full-access agents get operator:admin and keep the admin
  // tools (services/operator/admin-migration.ts). Chained AFTER the vocabulary, never beside it: both
  // rewrite an agent's whole scope list, and side by side one could write over the other.
  bootSeeds.track(migrateScopeVocabulary(storage, config.nodeId)
    .then(({ agents, appGrants }) => {
      if (agents > 0 || appGrants > 0) {
        logger.info(`Scope vocabulary: grandfathered ${agents} agent(s) and ${appGrants} app grant(s)`);
      }
    })
    .catch(err => logger.error('Failed to migrate scope vocabulary', { error: String(err) }))
    .then(() => migrateOperatorAdminOnce(storage, config))
    .then(({ ran, granted }) => {
      if (ran && granted.length > 0) {
        logger.info(`operator:admin: given to ${granted.reduce((n, g) => n + g.agents.length, 0)} full-access agent(s) of ${granted.length} operator account(s)`);
      }
    })
    .catch(err => logger.error('Failed to give operator:admin to the operator\'s full-access agents; the next boot tries again', { error: String(err) })));

  // Reading a connected mailbox took its own word on 2026-09-24, and no existing grant was given it.
  // Once per node, each owner whose apps held connections:use beside a mailbox this node can read is
  // told so in one notice, with a button per app that lets it read again, and each owner whose agents
  // held it by name beside a mailbox of their own in another, with a button per agent that does the
  // same. The marker it leaves keeps it from repeating.
  bootSeeds.track(migrateMailReadConsent(storage, config)
    .catch(err => logger.error('Failed to send the mail read notice', { error: String(err) })));

  // The task-start rulings of 2026-10-02, once per node each (services/task/start-migrations.ts): the
  // basic agents nobody has set start their tasks by themselves, and each owner is told once; an app
  // grant that held memory:delete keeps deleting its records now that that takes memory:purge.
  bootSeeds.track(migrateBasicAgentsTaskStartOnce(storage, config)
    .catch(err => logger.error('Failed to switch the basic agents to start on their own; the next boot tries again', { error: String(err) })));
  bootSeeds.track(grantPurgeToAppGrantsOnce(storage, config.nodeId)
    .catch(err => logger.error('Failed to give memory:purge to app grants; the next boot tries again', { error: String(err) })));
  // The own-key model ruling of 2026-10-02 (services/openrouter-settings-migration.ts): the free
  // router a key-only save wrote as the owner's model is cleared, so the node's default applies.
  bootSeeds.track(migrateImplicitFreeModelOnce(storage, config.nodeId)
    .catch(err => logger.error('Failed to clear the implicit free model from AI settings; the next boot tries again', { error: String(err) })));
  // The once-only keep steps: older app extension schedules keep firing, and the agents, ecosystem
  // apps and published apps keep the scope words they used before each word was asked
  // (server-bootstrap/once-only-keep-steps.ts).
  await runOnceOnlyKeepSteps(storage, config);
  // The names that account erasures before 2026-12-25 left in other people's contacts, marks, labels,
  // approvals and help questions (services/owner/names-left-once.ts). In pages, after the node listens.
  queueAfterListen('names of erased accounts', () => settleNamesLeftOnce(storage, config));
  // The earlier versions of records that are gone, once (services/memory-versions/left-versions-once.ts).
  queueAfterListen('versions of deleted records', () => removeLeftVersionsOnce(storage, config));

  // Encrypt the payment secrets of every seller record written before they were stored sealed.
  // Until this runs, a plain Stripe key is readable through the generic memory doors
  // (commerce/psp-secrets.ts). Idempotent.
  bootSeeds.track(sealStoredPspRecords(storage, config)
    .then(count => { if (count > 0) logger.info(`Encrypted the payment secrets of ${count} seller record(s)`); })
    .catch(err => logger.error('Failed to encrypt stored payment secrets', { error: String(err) })));

  // Once per node, an app tool manifest written under a name that is not its app's filename moves to
  // the filename key, so both app catalogues show it (services/app/tools-key.ts).
  bootSeeds.track(migrateAppToolsKeysOnce(storage, config)
    .then(({ ran, moved, left }) => {
      if (ran && (moved.length || left.length)) logger.info(`App tool manifests: ${moved.length} carried over to the app filename, ${left.length} left for the owner`);
    })
    .catch(err => logger.error('Failed to carry app tool manifests over to the app filename; the next boot tries again', { error: String(err) })));

  // Data hygiene: legacy publish paths stored app ownerName as the full GHII
  // (owner@node). The catalog "my apps" filter and the by-owner-name delete
  // sweep both key on the bare name, so those rows were stranded as
  // unmanageable "community" apps. Normalize them to the bare owner name (idempotent). Only this
  // node's own suffix is stripped: a visitor's home name stays whole, or it names the local namesake.
  bootSeeds.track(storage.normalizeAppOwnerNames(config.nodeId)
    .then(count => { if (count > 0) logger.info(`Normalized ${count} legacy app ownerName row(s) to bare owner names`); })
    // After ownerName is bare, fold any ownerGaii buckets the same owner forked
    // across identity forms (dashboard bare name vs MCP/PAT full GHII) into one
    // canonical record so publishes from any identity update the same app.
    .then(() => storage.mergeForkedAppBuckets())
    .then(count => { if (count && count > 0) logger.info(`Merged ${count} forked app bucket row(s) into canonical owner buckets`); })
    .catch(err => logger.error('Failed to normalize/merge app owner buckets', { error: String(err) })));
  bootSeeds.done();

  // Directory service — Phase 1.4 (indexes GHII profiles for local + thematic search)
  const directoryService = new DirectoryService(config, storage);
  // The one refresh every write that changes who is listed calls (services/directory.ts). A
  // federation consent granted, revoked or expired reaches the index through this, whichever door
  // or background job ran it; before, only the REST consent route passed a callback.
  registerDirectoryNotifier(() => directoryService.notifyChange());
  directoryService.rebuildIndex()
    .then(() => logger.info('Directory index built'))
    .catch(err => logger.error('Failed to build directory index', { error: String(err) }));

  const peers = peerRegistry<PeerInfo>(config.nodeId);   // shared between routes and heartbeat; gatePeer reads this node's id from it
  // Network directory — aggregated service summaries from federation peers
  const networkDirectory = new Map<string, ServiceSummary>();
  // Load persisted peers from storage. A row under this node's own id is not loaded: such a peer would speak for every person here (secaudit2026oct26).
  try {
    const savedPeers = await storage.listFederationPeers();
    for (const sp of savedPeers) {
      if (sp.nodeId === config.nodeId) { logger.warn('A stored federation peer has this node\'s own id; it is not loaded, and the row stays in storage', { nodeId: sp.nodeId }); continue; }
      peers.set(sp.nodeId, peerInfoFromRow(sp));
    }
    if (savedPeers.length > 0) {
      logger.info(`Loaded ${savedPeers.length} persisted federation peers`);
    }
    // The peers whose sign-in checks stopped under Core FED-16 are named on the Security page, once, from the rows read above.
    await nameClosedSignInPeersOnce(storage, config, savedPeers)
      .catch(err => logger.error('Failed to name the peers whose sign-in checks stopped; the next boot tries again', { error: String(err) }));
  } catch (err) {
    logger.error('Failed to load persisted peers', { error: String(err) });
  }
  keepPublicAddresses(storage, peers);
  // The credential check reads this live registry on every visitor request, so a peer the operator
  // removes or restricts ends its visitors' sessions at once (auth/visitor-peer.ts).
  registerVisitorPeers(peers, config.nodeId);
  // Once per node: the approved peering requests no peer stands behind are named on the Security page,
  // none changed (services/federation/orphan-approvals.ts). Reads the registry loaded just above.
  await flagOrphanPeerApprovalsOnce(storage, config, peers.keys())
    .catch(err => logger.error('Failed to look for approved peering requests without a peer; the next boot tries again', { error: String(err) }));
  // The node that answers this node's support, linked from the settings with no operator step; not
  // awaited, because a start never waits on another node (services/federation/support-upstream.ts).
  void import('../services/federation/support-upstream.js')
    .then(({ startSupportUpstreamLink, registerSupportPeers }) => {
      // The header bar's Support item reads the live registry, not the table (supportKind).
      registerSupportPeers(peers, config.nodeId);
      return startSupportUpstreamLink({ config, storage, peers });
    })
    .catch(err => logger.error('The support upstream link did not start; the next boot tries again', { error: String(err) }));
  // A person's account erased, closed or opened again here is told to the peers that may hold their
  // member account (services/federation/member-account/notice.ts).
  registerAccountNoticePeers({ storage, config, peers }, config.nodeId);
  // A tool call of a person of this node goes to another node where they have a member account, and a
  // member account's organisms here are told to its person's home (services/federation/member-act/).
  registerForwarding({ storage, config, peers }, config.nodeId);
  registerMembershipNotices({ storage, config, peers });

  // The daily package update check needs the peers, so its handler is registered here rather than
  // with the other core handlers above (services/packages/peer/package-upstream-refresh.ts).
  scheduler.registerCoreHandler('package-upstream-check', async () => {
    // The private packages the default repository serves this AIMEAT: what is new, ending or ended is
    // told to the operators (services/packages/distribution/distribution-notices.ts).
    const { checkDistributedPackages, defaultRepository } = await import('../services/packages/catalogue/default-repository.js');
    const repo = defaultRepository(config);
    if (repo) await checkDistributedPackages({ storage, config });
    // With federation off, the repository an install set named, and the default repository, are still
    // checked (install-set-trust.ts; package-pull.ts passes a copy from the default repository).
    if (!config.packageFederationEnabled && !repo) {
      const { installSetRepositories } = await import('../services/install/set-trust.js');
      if ((await installSetRepositories(storage)).size === 0) return;
    }
    const { refreshInstalledPackages } = await import('../services/packages/peer/package-upstream-refresh.js');
    const outcomes = await refreshInstalledPackages({ storage, config, peers }, {}, { notify: true });
    const moved = outcomes.filter(o => o.pulled || o.result === 'updated' || o.result === 'notified').length;
    if (moved > 0) logger.info(`Package update check: ${moved} of ${outcomes.length} installs moved or were told`);
  });

  // Automatic renewals of the package update services this node sold: they reach the repository by
  // the signed seller request, so the handler needs the peers too (services/packages/sale/package-renewals.ts).
  scheduler.registerCoreHandler('package-renewals', async () => {
    const { runAutoRenewals } = await import('../services/packages/sale/package-renewals.js');
    const outcomes = await runAutoRenewals({ storage, config, peers });
    if (outcomes.length > 0) logger.info(`Package renewals: ${outcomes.filter(o => o.result === 'renewed').length} renewed, ${outcomes.filter(o => o.result === 'failed').length} failed`);
    // The places' purchases past their day, and finished ones after 30 days (package-place-purchase.ts).
    const { sweepPlacePurchases } = await import('../services/packages/sale/package-place-purchase.js');
    const swept = await sweepPlacePurchases(storage).catch(err => { logger.warn('Package renewals: old place purchases were not cleared', { error: String(err) }); return 0; });
    if (swept > 0) logger.info(`Package place purchases: ${swept} old purchase records cleared`);
    // A refunded purchase whose revoke the repository did not take is sent again (package-place-refund.ts).
    const { retryPendingRevokes } = await import('../services/packages/sale/package-place-refund.js');
    const revoked = await retryPendingRevokes({ storage, config, peers });
    if (revoked > 0) logger.info(`Package refunds: ${revoked} pending revokes taken by the repository`);
    // An offer an earlier erasure left under the released name takes the pseudonym (package-erasure.ts).
    const { scrubOffersOfErasedAuthors } = await import('../services/packages/sale/package-erasure.js');
    const scrubbed = await scrubOffersOfErasedAuthors(storage).catch(err => { logger.warn('Package offers: erased authors\' offers were not cleared', { error: String(err) }); return 0; });
    if (scrubbed > 0) logger.info(`Package offers: ${scrubbed} offers of erased authors took the pseudonym`);
  });

  // Subscriptions to an extension's plans renewed on the kept card (commerce/subscriptions.ts).
  scheduler.registerCoreHandler('subscription-renewals', async () => {
    const { runSubscriptionRenewals } = await import('../commerce/subscriptions.js');
    const outcomes = await runSubscriptionRenewals(storage, config);
    if (outcomes.length > 0) logger.info(`Subscription renewals: ${outcomes.filter(o => o.result === 'renewed').length} renewed, ${outcomes.filter(o => o.result === 'failed').length} failed`);
  });

  // Unused packages-only peers removed, on a package repository (services/packages/peer/package-peer-limits.ts).
  scheduler.registerCoreHandler('package-peer-cleanup', async () => {
    if (!config.packageRepository) return;
    const { cleanupPackagePeers } = await import('../services/packages/peer/package-peer-limits.js');
    const removed = await cleanupPackagePeers({ storage, config, peers });
    if (removed.length > 0) logger.info(`Package peer cleanup: removed ${removed.length} unused packages-only peer(s): ${removed.join(', ')}`);
    // Every grant written again from the AIMEAT groups: an end of updates a group change wrote before a
    // stop reaches the grants here (services/packages/distribution/distribution-grants.ts).
    const { reconcileAllGrants } = await import('../services/packages/distribution/distribution-grants.js');
    await reconcileAllGrants(storage);
  });

  // The install set a new customer node applies at start-up (AIMEAT_INSTALL_SET). It needs the peers
  // to reach the repository, so it runs here; not awaited, so a slow repository never holds the boot.
  if (config.installSetPath) {
    void import('../services/install/set-startup.js')
      .then(({ applyStartupInstallSet }) => applyStartupInstallSet({ storage, config, peers, scheduler }))
      .catch(err => logger.error('[install-set] start-up apply did not run', { error: String(err) }));
  }

  // Start federation heartbeat job (signed heartbeats with catalogue hash, jittered scheduling)
  startHeartbeatJob(config, storage, peers, networkDirectory);

  // Node-internal auto-screenshot job — backfills app thumbnails with no token/operator action
  // (no-op unless config.screenshotAutoCapture is on; self-disables if no browser is available).
  startScreenshotAutoCapture(config, storage);

  // Presence tracker — local online state (from SSE) + federated remote cache, with a
  // change-driven push loop (≤1/min) to active peers. Reads always resolve locally.
  presence.init(config, storage, peers);

  // Federation book — the primary (genesis/anchor, no genesisUrl) assembles the book of operator
  // GHIIs + resources from its peers' node-cards; leaf nodes mirror it by pulling from their genesis.
  // Runs on a low-frequency timer; manual rebuild/pull endpoints exist too.
  if (config.crossFederationEnabled !== false) {
    const isPrimary = !config.genesisUrl;
    const BOOK_INTERVAL_MS = 120_000;
    // One process per round, as every sweep below (services/process-lease.ts claimSweepTick).
    const tick = claimedSweep(storage, config, 'federation-book', BOOK_INTERVAL_MS, () => {
      if (isPrimary) {
        assembleBook(config, storage, peers).catch(err => logger.warn('Federation directory assembly failed', { error: String(err) }));
      } else {
        pullBook(config, storage, peers).then(r => {
          if (r.applied) logger.info('Federation directory mirrored from genesis', { version: r.book_version });
        }).catch(err => logger.warn('Federation directory pull failed', { error: String(err) }));
      }
    });
    setTimeout(tick, 15_000); // initial run shortly after boot
    setInterval(tick, BOOK_INTERVAL_MS);

    // Networks this node belongs to: the rules and revocations that moved, relations whose credential
    // was withdrawn or expired, and this node's own credential renewed (services/federation/network/member.ts).
    const NETWORK_SYNC_MS = 300_000;
    const networkTick = claimedSweep(storage, config, 'federation-network-sync', NETWORK_SYNC_MS, () => {
      syncMemberships({ storage, config, peers, receiveHeld: heldReceiver({ storage, config, peers }) })
        .then(() => syncAgreementLinks({ storage, config, peers }))
        .then(() => followHandovers({ storage, config, peers }))
        // The anchors' vouches, at most once an hour (services/federation/anchor/operations.ts, phase 5.5).
        .then(() => syncAnchors({ storage, config, peers }))
        .catch(err => logger.warn('Network sync failed', { error: String(err) }));
      // On the hub: each network's AIMEAT group follows its live members, so an expired one leaves it
      // (services/federation/network/distribution.ts, federation phase 3).
      syncAllNetworkGroups({ storage, config, peers }).catch(err => logger.warn('Network group sync failed', { error: String(err) }));
      // On the hub: a person's own node goes when their account closes, their home node leaves or the
      // rule stops allowing it (services/federation/network/own-nodes.ts, federation phase C.1).
      sweepOwnNodes({ storage, config, peers }).catch(err => logger.warn('Own node round failed', { error: String(err) }));
      // On the hub: a refused agreement whose proposer did not answer is told to it again (agreement-hub.ts).
      tellRefusals({ storage, config }).catch(err => logger.warn('Telling refused agreements failed', { error: String(err) }));
      // On the hub: a handover, or the answer to one, that the partner did not take is sent again (handover-ask.ts).
      tellHandovers({ storage, config }).catch(err => logger.warn('Telling handovers failed', { error: String(err) }));
    });
    setTimeout(networkTick, 20_000);
    // process-local: nothing; each process ticks, and claimedSweep lets one of them run the round.
    setInterval(networkTick, NETWORK_SYNC_MS);
  }

  // Home moves this node is the old home of: a request nobody confirmed in seven days goes, a
  // confirmed move the new home has not taken is sent again, moved records past 30 days are removed
  // (services/identity/move-home.ts, federation phase 4).
  {
    const MOVE_ROUND_MS = 3_600_000;
    const moveTick = claimedSweep(storage, config, 'identity-move-round', MOVE_ROUND_MS, () => {
      moveRound({ storage, config, peers })
        .then(() => announceKeyMoves({ storage, config, peers }))
        .catch(err => logger.warn('Move round failed', { error: String(err) }));
    });
    setTimeout(moveTick, 60_000);
    // process-local: nothing; each process ticks, and claimedSweep lets one of them run the round.
    setInterval(moveTick, MOVE_ROUND_MS);
  }

  // An outsider's account closes after its last day (services/account/external-round.ts, federation phase D.1).
  {
    const EXTERNAL_ROUND_MS = 3_600_000;
    const externalTick = claimedSweep(storage, config, 'external-account-round', EXTERNAL_ROUND_MS, () => {
      closeEndedExternals(storage).catch(err => logger.warn('Outsider round failed', { error: String(err) }));
    });
    setTimeout(externalTick, 90_000);
    // process-local: nothing; each process ticks, and claimedSweep lets one of them run the round.
    setInterval(externalTick, EXTERNAL_ROUND_MS);
  }

  // Take the free access back when an app membership term runs out. Access itself already stops on
  // the clock — a lapsed member is refused on their next call — but the EXCHANGE grants have to be
  // withdrawn by something, and until they are, somebody the provider stopped selling to is still
  // calling on the provider's money. Hourly is fine: the money leak is bounded by the interval, and
  // the access leak does not exist.
  // The bin. A deleted memory record is undoable for `memoryDeleteGraceDays` and then genuinely
  // gone, and this is the half that makes the second clause true. Hourly is right for a window
  // measured in days: nothing is kept meaningfully longer than promised, and the query is one
  // indexed range scan over the small set that is in the bin at all.
  {
    const BIN_SWEEP_MS = 3_600_000;
    const binSweep = claimedSweep(storage, config, 'memory-bin', BIN_SWEEP_MS, () => { void sweepMemoryBin(storage, config); });
    setTimeout(binSweep, 60_000);   // once after boot, so a restart closes anything overdue
    setInterval(binSweep, BIN_SWEEP_MS);
  }

  {
    const SWEEP_INTERVAL_MS = 3_600_000;
    const sweep = claimedSweep(storage, config, 'app-member-lapse', SWEEP_INTERVAL_MS, () => {
      sweepLapsedMemberships(storage, config)
        .catch(err => logger.warn('app-member sweep failed', { error: String(err) }));
    });
    setTimeout(sweep, 45_000); // once shortly after boot, so a restart closes anything overdue
    setInterval(sweep, SWEEP_INTERVAL_MS);
  }

  {
    // Team setup T17: a temporary member leaves on their day, a project team is archived on its
    // last day, and the leads are told a week before (services/team/expiry.ts).
    const TEAM_END_SWEEP_MS = 3_600_000;
    const teamEnds = claimedSweep(storage, config, 'team-ends', TEAM_END_SWEEP_MS, () => {
      sweepTeamEnds(storage, config)
        .catch(err => logger.warn('team end sweep failed', { error: String(err) }));
    });
    setTimeout(teamEnds, 50_000);
    // process-local: nothing; each process ticks, and claimedSweep lets one of them run the sweep.
    setInterval(teamEnds, TEAM_END_SWEEP_MS);
  }

  // TARGET-058: the mechanism that catches the case nobody thought of. Every other gate in that
  // programme protects a path somebody has already considered; this one asks the database whether
  // any publicly readable item exists that a model wrote, nobody reviewed, and nothing labelled —
  // and tells the account that published it. Phases 4, 5 and 6 each found a door that had been
  // missed, so looking for the OUTCOME rather than for a known route is what keeps working when the
  // next door appears. Six-hourly: the window is two days, so nothing falls between sweeps, and a
  // person who publishes a lot is told once rather than nagged.
  {
    const DISCLOSURE_SWEEP_MS = 6 * 3_600_000;
    const disclosureSweep = claimedSweep(storage, config, 'ai-disclosure', DISCLOSURE_SWEEP_MS, () => {
      sweepUndisclosedPublicContent(storage, config)
        .catch(err => logger.warn('ai-disclosure sweep failed', { error: String(err) }));
    });
    setTimeout(disclosureSweep, 90_000);
    setInterval(disclosureSweep, DISCLOSURE_SWEEP_MS);
  }

  // The clocks of the data processing agreements (plan doc-mvmr4i2wdk0p, D4): the counterparty's
  // reminders, a lapsed change notice turned into the version in force, and the AIMEAT signing
  // requests read so a version signed in the signing app comes into force without anyone opening it.
  // Hourly: the shortest clock is a day.
  scheduleAgreementSweep({ storage, config });
  scheduleGoalSweep({ storage, config });
  schedulePermissionSweep({ storage, config }); // tells the managers before a permission to use AI ends, and when it has
  // A runnable agent task reaches the agent's v2 push targets as well as its tunnel.
  startTaskPush(storage, config);
  // The data export queue, one export at a time on the node, and the hourly removal of expired ones.
  scheduleOwnerExports({ storage, config });

  // Notifications the owner asked to be held or folded (services/notifications/sweeps.ts): every
  // five minutes, the pushes held during quiet hours go out as one when the window has just ended;
  // every hour, an owner who asked for a digest gets one email for what stayed unread. Both read
  // only owners who wrote a settings record, so a node where nobody did runs them for nothing.
  {
    const HELD_MS = 5 * 60_000;
    const held = claimedSweep(storage, config, 'notification-held', HELD_MS, () => {
      sweepHeldPushes(storage, config, getNotifyPushService(), 6)
        .catch(err => logger.warn('notification held-push sweep failed', { error: String(err) }));
    });
    setTimeout(held, 60_000);
    setInterval(held, HELD_MS);
    const digest = claimedSweep(storage, config, 'notification-digest', 3_600_000, () => {
      sweepNotificationDigests(storage, config)
        .catch(err => logger.warn('notification digest sweep failed', { error: String(err) }));
    });
    setTimeout(digest, 120_000);
    setInterval(digest, 3_600_000);
  }

  // A.4: Wire peer recovery to key exchange + future full sync
  setOnPeerRecovery((peerId: string) => {
    const peer = peers.get(peerId);
    if (!peer) return;

    // Re-exchange keys with the recovered peer
    performKeyExchange(peer.url, config, storage, peer.nodeId, peer.publicKey || undefined)
      .then(result => {
        if (result.success) {
          logger.info(`Key exchange completed after recovery of peer ${peer.nodeId}`);
        } else {
          logger.warn(`Key exchange failed after recovery of peer ${peer.nodeId}: ${result.error}`);
        }
      })
      .catch(err => {
        logger.error(`Key exchange error after recovery of peer ${peer.nodeId}`, {
          error: err instanceof Error ? err.message : String(err),
        });
      });

    // Phase B: Queue full catalogue sync for recovered peer
    enqueueCatalogueSync(peerId, config, storage)
      .then(() => logger.info(`Full catalogue sync queued for recovered peer ${peer.nodeId}`))
      .catch(err => logger.warn(`Failed to queue sync for recovered peer ${peer.nodeId}`, {
        error: err instanceof Error ? err.message : String(err),
      }));
  });

  // Realtime manager forward-declaration (initialized after route mounting)
  const realtimeManager: RealtimeManager | null = null;

  // Personal Node tunnel manager (operator-side)
  let tunnelManager: TunnelManager | null = null;
  if (config.personalNodesEnabled && config.nodeType === 'full') {
    tunnelManager = new TunnelManager(config, storage);
    tunnelManager.startHeartbeatMonitor();
    logger.info('Personal node support enabled', { maxSlots: config.personalNodeMaxSlots });
  }

  // The open MCP sessions of this process, closed by principal from a service's credential cut
  // (services/node/context.ts mcpSessions; services/key-credentials.ts).
  provideNodeService('mcpSessions', { closeForGaii: (principal: string) => { closeMcpSessionsForGaii(principal); } });

  // Connector Forward Tunnel manager — one persistent WS per agent identity for
  // forward API calls + realtime reverse delivery. Decoupled from personal nodes.
  let connectTunnelManager: ConnectTunnelManager | null = null;
  if (config.connectTunnelEnabled) {
    connectTunnelManager = new ConnectTunnelManager(config, storage);
    connectTunnelManager.startHeartbeatMonitor();
    provideNodeService('tunnel', connectTunnelManager);
    // An agent approved while the owner's connector was down gets its key when the connector connects.
    startPendingEnrolment({ config, storage });
    // Each connector is recorded for its owner as it connects and disconnects (services/connector/registry.ts).
    startConnectorRegistry({ config, storage });
    logger.info('Connector forward tunnel enabled');
  }

  // Mailbox push notification service (REQ-007)
  let mailboxNotificationService: MailboxNotificationService | null = null;
  if (config.personalNodesEnabled && config.pushEnabled && config.vapidPublicKey && config.vapidPrivateKey) {
    mailboxNotificationService = new MailboxNotificationService(config, storage, emailService);
    logger.info('Mailbox push notification service initialized');
  }

  // Wire notification service to tunnel manager for cooldown clearing on reconnect (REQ-007)
  if (tunnelManager && mailboxNotificationService) {
    tunnelManager.setNotificationService(mailboxNotificationService);
  }

  // The home computers of this node's people, and this node's own link when it is one (services/home-link/).
  await startHomeLinks({ config, storage, peers });

  // The event bus between this node's processes, with the registries above (PostgreSQL only).
  await startNodeBusRelay({ storage, config, peers, maintenance });

  return {
    maintenance,
    directoryService,
    peers,
    networkDirectory,
    realtimeManager,
    tunnelManager,
    connectTunnelManager,
    mailboxNotificationService,
    scheduler,
    workflowEngine,
    aiJobService,
  };
}

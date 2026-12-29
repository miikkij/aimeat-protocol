/**
 * @file src/storage/interface.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Central storage contract for the node: the record type definitions
 *   (owners, agents, memory, and every other domain entity) plus the `Storage`
 *   interface every backend (SQLite, MongoDB, PostgreSQL) must implement. Adding a
 *   data type/field here means updating all backends (see storage-sync guide).
 *
 * @structure
 *   - Re-exports of every record/value type from ./types/* (moved out to satisfy max-file-lines);
 *     each `import … from '../storage/interface.js'` still resolves unchanged
 *   - Storage interface: the full CRUD surface aggregated from the per-domain repositories
 *
 * @version-history
 *   2026-12-29 — Re-exports types/execution-log.ts, moved out of organisms-federation.ts (max-file-lines).
 *   2026-12-26 — Re-exports types/schema-locks.ts, moved out of types/apps.ts (max-file-lines).
 *   2026-12-25 — AccountHoldRepository: a write that holds its accounts against their erasure
 *     (./account-hold.ts; security review portion 58).
 *   2026-12-25 — Re-exports types/approvals.ts (PendingApprovalRecord, moved out of organisms-federation.ts).
 *   2026-12-25 — Re-exports types/app-purchases.ts, moved out of types/apps.ts (max-file-lines).
 *   2026-12-25 — ErasedAppRemainsRepository: what removed apps left in accounts erased earlier
 *     (security review, decisions of portions 53 and 54).
 *   2026-12-23 — FederationMoneyPage is exported beside OwnerUsagePage (security review portion 47).
 *   2026-12-13 — OwnerUsagePage is exported with UsageFoldCursor (the account export's usage pages).
 *   2026-12-08 — AppSpaceStatsRepository: what an app's own space holds, for the surfaces (types/app-space-stats.ts).
 *   2026-12-08 — AppOrganismRepository: an organism's app (types/app-organism.ts).
 *   2026-12-08 — AppMoveRepository: moving an app to another owner (types/app-moves.ts).
 *   2026-12-08 — AppRowRepository: the rows an app's users append in its own space (types/app-rows.ts).
 *   2026-12-08 — WorkflowRunRepository: workflow runs and their run log, in their own tables
 *     (types/workflow-runs.ts).
 *   2026-12-05 — MemoryHolderRepository: giving memory rows to another holder, for workspace content
 *     that stays when its writer's account is erased or the writer leaves.
 *   2026-12-08 — AppIdentityRepository: an app's stable id, in its own table (types/app-identity.ts).
 *   2026-12-05 — QuoteRepository: sales quotes, in their own table (models/quote-schemas.ts).
 *   2026-12-04 — PackageDistributionRepository: AIMEAT groups on a package repository, in their own
 *     tables (types/package-distribution.ts).
 *   2026-12-01 — AppDomainRepository: an app's own domains, in their own table (types/app-domains.ts).
 *   2026-11-20 — ValueRepository: what happened to the records an AI made, per record and per day
 *     (types/value.ts).
 *   2026-11-15 — AppPartyRepository: an app's own users and what they keep in it, in their own tables
 *     (types/app-parties.ts).
 *   2026-11-14 — HelpRepository: Ask someone who knows, its participants, questions and routes
 *     (types/help.ts).
 *   2026-11-14 — SecretShareRepository: secret shares and requests, their events, named people and
 *     the browsers' end-to-end device keys (types/secret-shares.ts).
 *   2026-11-05 — SealedColumnRepository: the data key's re-encrypt job reads every sealed column a
 *     page at a time and writes a resealed value only over the value it read (codebase analysis
 *     2026-11-03, decision 4a of 2026-11-05).
 *   2026-11-04 — bootLock() is a transaction-scoped advisory lock, held by a transaction left open
 *     until the release, so it holds through a connection pooler (codebase analysis 2026-11-03, item
 *     HA stage 3).
 *   2026-11-04 — busWire(): the line the event bus of a node's processes talk over (PostgreSQL only;
 *     codebase analysis 2026-11-03, HA stage 2, e2-bus).
 *   2026-11-04 — EphemeralClaimRepository: short-lived values and window counters every process of a
 *     node sees (codebase analysis 2026-11-03, high-availability stage 2).
 *   2026-11-04 — MemoryShapeRepository: memory reads by the shape of the key or the value, filtered in
 *     SQL (codebase analysis 2026-11-03, item C7).
 *   v1.11.0 — 2026-11-04 — bootLock(): the lock two booting processes of one node take in turn
 *     (PostgreSQL only; codebase analysis 2026-11-03, HA stage 1).
 *   v1.10.0 — 2026-10-16 — savepoint(): a tolerant step inside a transaction that undoes only its
 *     own writes when it fails, so a caught failure no longer turns the COMMIT into a ROLLBACK on
 *     PostgreSQL (QA audit E6-01).
 *   v1.9.0 — 2026-09-29 — ClassificationAuditRepository joins the Storage composite: the
 *     classification audit log (TARGET-082 V4).
 *   v1.8.0 — 2026-09-29 — ContentLabelRepository joins the Storage composite: classification labels
 *     (TARGET-082).
 *   v1.7.1 — 2026-09-28 — Re-exports types/packages.ts, moved out of types/apps.ts (max-file-lines).
 *   v1.7.0 — 2026-09-26 — HeldAccountNameRepository joins the Storage composite: the record of what
 *     the move to the full identity left for the operator, and the operator's decision on one name.
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 *   v1.1.0 — 2026-07-13 — Moved record/type declarations into ./types/* and re-exported them
 *     (max-file-lines); Storage interface + repository wiring stay here
 *   v1.6.0 — 2026-09-19 — AiDecisionRepository joins the Storage composite (TARGET-080, AIMEAT.decide).
 *   v1.5.0 — 2026-09-09 — MarketplaceRepository and AgentTelemetryRepository leave the composite:
 *     every method in them had no caller (the marketplace never got a writer; telemetry moved to the
 *     in-process ring in services/activity/telemetry-buffer.ts). Tables stay.
 *   v1.4.0 — 2026-09-06 — SecretRepository joins the Storage composite: a credential the owner
 *     stores must be readable by nobody, including its owner, which a namespace whose contract is
 *     "the owner can read this back" cannot express.
 *   v1.3.0 — 2026-09-04 — PasskeyRepository joins the Storage composite: a WebAuthn credential is
 *     looked up before anyone is signed in, so it cannot live in the person's own memory namespace.
 *   v1.2.0 — 2026-09-03 — DependencyRepository and ComponentVersionRepository join the Storage composite; their types re-exported.
 */

// ── Re-exported record/type declarations ───────────────────────────
// The record/type definitions were moved into ./types/* to satisfy max-file-lines.
// They are re-exported here so every existing `import … from '../storage/interface.js'`
// keeps resolving unchanged. The Storage interface itself stays below.
export * from './types/common.js';
export * from './types/identity.js';
export * from './types/auth.js';
export * from './types/commerce.js';
export * from './types/apps.js';
export * from './types/app-purchases.js';
export * from './types/app-gates.js';
export * from './types/schema-locks.js';
export * from './types/packages.js';
export * from './types/organisms-federation.js';
export * from './types/execution-log.js';
export * from './types/approvals.js';
// The knowledge-package types, extracted from the module above on 2026-10-20 at the 800-line limit.
// Re-exported here so every consumer keeps reading them from this one place.
export * from './types/knowledge.js';
export * from './types/dependencies.js';
export * from './types/component-versions.js';
export * from './types/passkeys.js';
export * from './types/secrets.js';
export * from './types/agents-messaging.js';
export * from './types/agent-v2-messaging.js';
export * from './types/agent-v2-tasks.js';
export * from './types/ai-provenance.js';
export * from './types/app-parties.js';
export * from './types/app-domains.js';
export * from './types/app-identity.js';
export * from './types/app-rows.js';
export * from './types/app-moves.js';
export * from './types/app-organism.js';
export * from './types/app-space-stats.js';
export * from './types/package-distribution.js';
export * from './types/ai-decisions.js';
export * from './types/content-labels.js';
export * from './types/classification-audit.js';
export * from './types/usage.js';
export * from './types/account-events.js';
export * from './types/workspace-rows.js';
export * from './types/sso.js';
export * from './types/workflow-runs.js';
export * from './types/held-names.js';
export * from './types/value.js';

// ── Domain Repository Interfaces ────────────────────────────────────
import type { BusWire } from './bus-wire.js';
import type { AccountHoldRepository } from './account-hold.js';
import type { OwnerRepository } from './repositories/owner.repository.js';
import type { AgentRepository } from './repositories/agent.repository.js';
import type { EcosystemAppRepository } from './repositories/ecosystem-app.repository.js';
import type { MemoryRepository } from './repositories/memory.repository.js';
import type { MemoryTallyRepository } from './repositories/memory-tally.repository.js';
import type { ValueRepository } from './repositories/value.repository.js';
import type { MemoryShapeRepository } from './repositories/memory-shape.repository.js';
import type { MemoryHolderRepository } from './repositories/memory-holder.repository.js';
import type { ActionRepository } from './repositories/action.repository.js';
import type { WorkRepository } from './repositories/work.repository.js';
import type { WalletRepository } from './repositories/wallet.repository.js';
import type { BoardRepository } from './repositories/board.repository.js';
import type { OtkRepository } from './repositories/otk.repository.js';
import type { DisputeRepository } from './repositories/dispute.repository.js';
import type { FileRepository } from './repositories/file.repository.js';
import type { IdentityRepository } from './repositories/identity.repository.js';
import type { SchemaRepository } from './repositories/schema.repository.js';
import type { ConsentRepository } from './repositories/consent.repository.js';
import type { CatalogueRepository } from './repositories/catalogue.repository.js';
import type { ModerationRepository } from './repositories/moderation.repository.js';
import type { OrganismRepository } from './repositories/organism.repository.js';
import type { FederationRepository } from './repositories/federation.repository.js';
import type { NodeRepository } from './repositories/node.repository.js';
import type { NotificationRepository } from './repositories/notification.repository.js';
import type { AuthRepository } from './repositories/auth.repository.js';
import type { SessionRepository } from './repositories/session.repository.js';
import type { PatRepository } from './repositories/pat.repository.js';
import type { AppRepository } from './repositories/app.repository.js';
import type { AppMarketplaceRepository } from './repositories/app-marketplace.repository.js';
import type { SubdomainSiteRepository } from './repositories/subdomain-site.repository.js';
import type { AppGrantRepository } from './repositories/app-grant.repository.js';
import type { ConfigRepository } from './repositories/config.repository.js';
import type { NotificationTemplateRepository } from './repositories/notification-template.repository.js';
import type { KnowledgeRepository } from './repositories/knowledge.repository.js';
import type { SchedulerRepository } from './repositories/scheduler.repository.js';
import type { ExtensionInstanceRepository } from './repositories/extension-instance.repository.js';
import type { DependencyRepository } from './repositories/dependency.repository.js';
import type { ComponentVersionRepository } from './repositories/component-version.repository.js';
import type { PasskeyRepository } from './repositories/passkey.repository.js';
import type { SecretRepository } from './repositories/secret.repository.js';
import type { ReplicationQueueRepository } from './repositories/replication-queue.repository.js';
import type { DeviceAuthRepository } from './repositories/device-auth.repository.js';
import type { AgentEnrolmentRepository } from './repositories/agent-enrolment.repository.js';
import type { AgentV2MessagingRepository } from './repositories/agent-v2-messaging.repository.js';
import type { AgentV2TasksRepository } from './repositories/agent-v2-tasks.repository.js';
import type { OAuthRepository } from './repositories/oauth.repository.js';
import type { SystemPromptRepository } from './repositories/system-prompt.repository.js';
import type { PackageRepository } from './repositories/package.repository.js';
import type { TemplateListingRepository } from './repositories/template-listing.repository.js';
import type { PackageInstanceRepository } from './repositories/package-instance.repository.js';
import type { CapabilityRepository } from './repositories/capability.repository.js';
import type { StatsRepository } from './repositories/stats.repository.js';
export type { StorageStatsSnapshot } from './repositories/stats.repository.js';
import type { AgentTaskRepository } from './repositories/agent-task.repository.js';
import type { AgentDirectivesRepository } from './repositories/agent-directives.repository.js';
import type { SharingGroupRepository } from './repositories/sharing-group.repository.js';
import type { AgentActivityRepository } from './repositories/agent-activity.repository.js';
import type { AgentUsageRepository } from './repositories/agent-usage.repository.js';
import type { UsageRepository } from './repositories/usage.repository.js';
import type { AccountEventRepository } from './repositories/account-event.repository.js';
import type { WorkspaceRowRepository } from './repositories/workspace-row.repository.js';
export type { UsageFoldCursor, OwnerUsagePage, FederationMoneyPage } from './repositories/usage.repository.js';
import type { AgentMessageRepository } from './repositories/agent-message.repository.js';
import type { DirectMessageRepository } from './repositories/direct-message.repository.js';
import type { AgentWebhookRepository } from './repositories/agent-webhook.repository.js';
import type { AgentOnboardingRepository } from './repositories/agent-onboarding.repository.js';
import type { InvitationRepository } from './repositories/invitation.repository.js';
import type { AiProvenanceRepository } from './repositories/ai-provenance.repository.js';
import type { AiDecisionRepository } from './repositories/ai-decisions.repository.js';
import type { ContentLabelRepository } from './repositories/content-labels.repository.js';
import type { ClassificationAuditRepository } from './repositories/classification-audit.repository.js';
import type { ConnectionRepository } from './repositories/connection.repository.js';
import type { FinanceRepository } from './repositories/finance.repository.js';
import type { OutboundRepository } from './repositories/outbound.repository.js';
import type { CompanyRepository } from './repositories/company.repository.js';
import type { SsoConnectionRepository } from './repositories/sso-connection.repository.js';
import type { McpServerRepository } from './repositories/mcp-server.repository.js';
import type { HeldAccountNameRepository } from './repositories/held-names.repository.js';
import type { ErasedAppRemainsRepository } from './repositories/erased-app-remains.repository.js';
import type { EphemeralClaimRepository } from './repositories/ephemeral-claim.repository.js';
import type { SealedColumnRepository } from './repositories/sealed-column.repository.js';
import type { SecretShareRepository } from './repositories/secret-share.repository.js';
import type { HelpRepository } from './repositories/help.repository.js';
import type { AppPartyRepository } from './repositories/app-party.repository.js';
import type { AppDomainRepository } from './repositories/app-domain.repository.js';
import type { AppIdentityRepository } from './repositories/app-identity.repository.js';
import type { AppRowRepository } from './repositories/app-row.repository.js';
import type { AppMoveRepository } from './repositories/app-move.repository.js';
import type { AppOrganismRepository } from './repositories/app-organism.repository.js';
import type { AppSpaceStatsRepository } from './repositories/app-space-stats.repository.js';
import type { PackageDistributionRepository } from './repositories/package-distribution.repository.js';
import type { QuoteRepository } from './repositories/quote.repository.js';
import type { WorkflowRunRepository } from './repositories/workflow-run.repository.js';

export interface Storage extends
  OwnerRepository, AccountHoldRepository, AgentRepository, MemoryRepository, MemoryTallyRepository, MemoryShapeRepository, MemoryHolderRepository, ValueRepository,
  ActionRepository, WorkRepository, WalletRepository,
  BoardRepository, OtkRepository, DisputeRepository,
  FileRepository, IdentityRepository,
  SchemaRepository, ConsentRepository, CatalogueRepository,
  ModerationRepository, OrganismRepository,
  FederationRepository, NodeRepository, NotificationRepository,
  AuthRepository, SessionRepository, PatRepository,
  AppRepository, AppMarketplaceRepository, SubdomainSiteRepository, AppGrantRepository, ConfigRepository,
  NotificationTemplateRepository,
  KnowledgeRepository, SchedulerRepository,
  ExtensionInstanceRepository, ReplicationQueueRepository, DependencyRepository, ComponentVersionRepository,
  PasskeyRepository,
  SecretRepository,
  DeviceAuthRepository,
  AgentEnrolmentRepository,
  AgentV2MessagingRepository,
  AgentV2TasksRepository,
  EcosystemAppRepository,
  OAuthRepository, SystemPromptRepository,
  PackageRepository, TemplateListingRepository, PackageInstanceRepository,
  CapabilityRepository,
  AgentTaskRepository, AgentDirectivesRepository, SharingGroupRepository, AgentActivityRepository,
  AgentUsageRepository,
  UsageRepository,
  AccountEventRepository,
  WorkspaceRowRepository,
  AgentMessageRepository,
  DirectMessageRepository,
  AgentWebhookRepository,
  AgentOnboardingRepository,
  InvitationRepository,
  AiProvenanceRepository,
  AiDecisionRepository,
  ContentLabelRepository,
  ClassificationAuditRepository,
  ConnectionRepository,
  FinanceRepository,
  OutboundRepository,
  CompanyRepository,
  SsoConnectionRepository,
  McpServerRepository,
  HeldAccountNameRepository,
  ErasedAppRemainsRepository,
  EphemeralClaimRepository,
  SealedColumnRepository,
  SecretShareRepository,
  HelpRepository,
  AppPartyRepository,
  AppDomainRepository,
  AppIdentityRepository,
  AppRowRepository,
  AppMoveRepository,
  AppOrganismRepository,
  AppSpaceStatsRepository,
  PackageDistributionRepository,
  QuoteRepository,
  WorkflowRunRepository,
  StatsRepository {
  /**
   * Run `fn` inside ONE database transaction: every storage call made underneath it commits together
   * or not at all. Binding is ambient — the ordinary `storage.setX()` calls inside `fn` join the open
   * transaction without being handed anything — so an existing multi-step operation becomes atomic by
   * being wrapped, with no change to the calls themselves.
   *
   * WHERE IT BELONGS. In the service function that owns a whole operation, which is the same place
   * REST and MCP both call. Not in a route (two doors would each need their own), and not around a
   * single write (one write is already atomic).
   *
   * THE CONTRACT, and it is load-bearing on SQLite. Inside `fn`, do storage calls and nothing else:
   * no HTTP, no file I/O, no AI calls, no long waits. SQLite runs the whole process on one connection,
   * so an open transaction is process-wide; the implementation serialises transactions and makes other
   * async writes wait, but a callback that parks on the network holds every other writer for that long.
   * Postgres takes its own pooled connection and does not have this constraint — write to the stricter
   * one, since SQLite is the desktop's only backend and the local default.
   *
   * NESTING joins rather than nests: calling `transaction()` inside an open one runs `fn` in the
   * transaction already open, so a service function is safe to call from another one.
   *
   * `againOnDeadlock`: when PostgreSQL ends the transaction to break a deadlock with another one, run
   * `fn` again, at most four times. Only for a `fn` whose effects outside the database a second run
   * repeats without harm; without it the caller gets the error. An inner call leaves it to the outer.
   *
   * @example
   * await storage.transaction(async () => {
   *   await storage.debitBalance(buyer, price);
   *   await storage.addTransaction(ledgerRow);
   *   await storage.setMemory(provenanceRecord);
   * });
   */
  transaction<T>(fn: () => Promise<T>, opts?: { againOnDeadlock?: boolean }): Promise<T>;

  /**
   * Run `fn` as a TOLERANT STEP inside the open transaction: when `fn` throws, its own writes are
   * undone (ROLLBACK TO SAVEPOINT) and the transaction stays usable for the steps after it; when it
   * succeeds, its writes stay part of the transaction. Outside a transaction it simply runs `fn`.
   *
   * WHY IT EXISTS. A step that catches its own error inside `transaction()` does not leave the
   * transaction usable on PostgreSQL: the first statement the database rejects marks the whole
   * transaction failed, every later statement is refused, and the final COMMIT is executed as a
   * ROLLBACK without an error. So a caught failure in step 3 silently undid steps 1 and 2 and every
   * step after it (QA audit E6-01). SQLite keeps going after a failed statement, which is why only
   * production could show it. A caller that catches a step's error and carries on wraps that step
   * in `savepoint()`; the error still reaches the caller's catch.
   */
  savepoint<T>(fn: () => Promise<T>): Promise<T>;

  /**
   * Take the node's BOOT LOCK and answer the function that gives it back. Two processes of one node
   * on one database that start together hold it in turn: each migrates under it (the provider does
   * that itself) and seeds under it (server-bootstrap/service-init.ts), so neither seeds while the
   * other does. PostgreSQL only: a transaction-scoped advisory lock in a transaction left open on a
   * connection of its own until the release (never a session lock, which a pooler loses). A provider with
   * one process per database (SQLite, memory) has none, and the caller goes on without it.
   */
  bootLock?(): Promise<() => Promise<void>>;

  /**
   * The line the event bus of this node's processes talk over (./bus-wire.ts), a new one per call.
   * PostgreSQL only: NOTIFY to send, a LISTEN connection of its own to receive. A provider with one
   * process per database (SQLite, memory) has none, and the bus stays in its process
   * (services/process/bus-relay.ts).
   */
  busWire?(): BusWire;
}

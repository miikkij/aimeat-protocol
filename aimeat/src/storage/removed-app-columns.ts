/**
 * @file src/storage/removed-app-columns.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where an ecosystem app its owner removed can still be named. A removal keeps what the app
 *   stored, and the app then has no record to list it by, so an account deletion finds the identity
 *   (`eco:<app>#<owner>@<node>`) in the columns that hold one. The account name is released afterwards,
 *   and what is left under it would pass to an app of the next holder.
 *
 *   One list for both providers: every identity column the per-identity cascade deletes by
 *   (postgres-kysely methods/identity-erasure.ts cascadeDeleteIdentityData, sqlite
 *   methods/owner-cascade.ts cascadeDeleteAgentData), then the columns the account deletion settles
 *   beside it (erased-account-records.ts). A table added to a cascade is added here;
 *   test/unit/removed-app-columns.test.ts reads both cascades and says which one is missing.
 *
 * @structure IdentityColumn · CASCADE_IDENTITY_COLUMNS · REMOVED_APP_COLUMNS · isAppIdentityOf(id, owner, nodeId)
 * @usage for (const c of REMOVED_APP_COLUMNS) select(c.pg, c.column);
 * @version-history
 *   v1.1.0 — 2026-12-25 — isAppIdentityOf, for the clean-up of accounts erased earlier (security review,
 *     decisions of portions 53 and 54).
 *   v1.0.0 — 2026-12-25 — Initial. The lookups read five tables, and what a removed app wrote on a board
 *     stayed (security review portion 54, change-prover).
 */
import { ERASED_ACCOUNT_RECORDS } from './erased-account-records.js';

export interface IdentityColumn {
  /** The table name on Postgres. */
  pg: string;
  /** The same table on SQLite. */
  sqlite: string;
  /** The identity column. */
  column: string;
  /** Its name on SQLite, when it differs. */
  sqliteColumn?: string;
}

/** Every identity column the per-identity cascade deletes by, in the cascade's order. */
export const CASCADE_IDENTITY_COLUMNS: readonly IdentityColumn[] = [
  { pg: 'Memory', sqlite: 'memory', column: 'ownerGaii' },
  { pg: 'MemoryTotals', sqlite: 'memory_totals', column: 'ownerGaii' },
  { pg: 'MemoryWriteTally', sqlite: 'memory_write_tally', column: 'ownerGaii' },
  { pg: 'MemoryFamilyTally', sqlite: 'memory_family_tally', column: 'ownerGaii' },
  { pg: 'ValueKey', sqlite: 'value_keys', column: 'ownerGaii' },
  { pg: 'ValueDaily', sqlite: 'value_daily', column: 'ownerGhii' },
  { pg: 'DataDaily', sqlite: 'data_daily', column: 'ownerGhii' },
  { pg: 'MemoryVersion', sqlite: 'memory_history', column: 'ownerGaii' },
  { pg: 'Action', sqlite: 'actions', column: 'providerGaii' },
  { pg: 'Transaction', sqlite: 'wallet_transactions', column: 'gaii' },
  { pg: 'BoardPost', sqlite: 'board_posts', column: 'authorGaii' },
  { pg: 'BoardSubscription', sqlite: 'board_subscriptions', column: 'gaii' },
  { pg: 'Board', sqlite: 'boards', column: 'ownerGaii' },
  { pg: 'ConsentAudit', sqlite: 'consent_audit', column: 'ownerGaii' },
  { pg: 'Consent', sqlite: 'consents', column: 'ownerGaii' },
  { pg: 'StorageFile', sqlite: 'storage_files', column: 'ownerGaii' },
  { pg: 'Flag', sqlite: 'flags', column: 'flaggedBy' },
  { pg: 'EscrowHold', sqlite: 'escrow_holds', column: 'fromGaii' },
  { pg: 'Otk', sqlite: 'otks', column: 'ownerGaii' },
  { pg: 'OAuthRefreshToken', sqlite: 'oauth_refresh_tokens', column: 'gaii' },
  { pg: 'OAuthApproval', sqlite: 'oauth_approvals', column: 'gaii' },
  { pg: 'AgentTask', sqlite: 'agent_tasks', column: 'agentGaii' },
  { pg: 'AgentDirective', sqlite: 'agent_directives', column: 'agentGaii' },
  { pg: 'AgentActivity', sqlite: 'agent_activity', column: 'agentGaii' },
  { pg: 'AgentMessage', sqlite: 'agent_messages', column: 'agentGaii' },
  { pg: 'TelemetryEvent', sqlite: 'telemetry_events', column: 'agentGaii' },
  { pg: 'WebhookDeliveryLog', sqlite: 'webhook_delivery_log', column: 'agentGaii' },
  { pg: 'AgentOnboarding', sqlite: 'agent_onboarding', column: 'agentGaii' },
  { pg: 'OwnerAgentDefault', sqlite: 'owner_agent_defaults', column: 'ownerGaii' },
  { pg: 'AgentUsageEvent', sqlite: 'agent_usage_event', column: 'agentGaii' },
  { pg: 'AgentUsageEvent', sqlite: 'agent_usage_event', column: 'ownerGhii' },
  { pg: 'AgentUsageEventArchive', sqlite: 'agent_usage_event_archive', column: 'agentGaii' },
  { pg: 'AgentUsageEventArchive', sqlite: 'agent_usage_event_archive', column: 'ownerGhii' },
  { pg: 'AgentUsageDaily', sqlite: 'agent_usage_daily', column: 'agentGaii' },
  { pg: 'AgentUsageDaily', sqlite: 'agent_usage_daily', column: 'ownerGhii' },
  { pg: 'AiDecision', sqlite: 'ai_decisions', column: 'ownerGhii' },
  { pg: 'AiDecision', sqlite: 'ai_decisions', column: 'principal' },
  { pg: 'ContentLabel', sqlite: 'content_labels', column: 'ownerGaii' },
  { pg: 'ClassificationAudit', sqlite: 'classification_audit', column: 'ownerGaii' },
  { pg: 'KnowledgeLink', sqlite: 'knowledge_links', column: 'ownerGaii' },
  { pg: 'KnowledgeLink', sqlite: 'knowledge_links', column: 'linkedBy', sqliteColumn: 'linked_by' },
  { pg: 'GroupShare', sqlite: 'group_shares', column: 'ownerGaii' },
  { pg: 'SharingGroup', sqlite: 'sharing_groups', column: 'ownerGaii' },
  { pg: 'Secret', sqlite: 'secrets', column: 'ownerGaii' },
  { pg: 'Connection', sqlite: 'connections', column: 'principal' },
  { pg: 'ProviderClient', sqlite: 'provider_clients', column: 'principal' },
];

/** Is `id` the identity `eco:<app>#<owner>@<nodeId>` of an app of exactly this account? */
export function isAppIdentityOf(id: string, owner: string, nodeId: string): boolean {
  const end = `#${owner}@${nodeId}`;
  return id.startsWith('eco:') && id.endsWith(end) && id.length > 4 + end.length && !id.slice(4, -end.length).includes('#');
}

/** Every column an account deletion looks for a removed app in. */
export const REMOVED_APP_COLUMNS: readonly IdentityColumn[] = [
  ...CASCADE_IDENTITY_COLUMNS,
  // As the reader of somebody else's classified content: that row stays, under the pseudonym.
  { pg: 'ClassificationAudit', sqlite: 'classification_audit', column: 'reader' },
  ...ERASED_ACCOUNT_RECORDS.map(({ pg, sqlite, column }) => ({ pg, sqlite, column })),
];

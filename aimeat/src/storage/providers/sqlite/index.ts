/**
 * @file sqlite/index.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description SQLite Storage implementation (better-sqlite3) of the full Storage
 *   interface. Synchronous prepared statements; schema created/migrated on
 *   construction via initializeSchema(). Backs `:memory:`, dev, and personal nodes.
 * @structure SqliteStorage class holds the fields, constructor and close(); every
 *   domain method group lives in ./methods/<group>.ts as an exported object literal
 *   (method shorthand, `this: SqliteStorage`) and is merged onto the prototype via
 *   Object.assign. The `interface SqliteStorage extends Storage, SqliteInternals`
 *   declaration merge tells the type-checker the class has every method the merge
 *   supplies at runtime. Split out of one 7.2k-line file to satisfy max-file-lines.
 *   Each methods file carries the name of its postgres-kysely/methods twin and the same method set,
 *   held by `pnpm check:storage-file-parity`.
 * @usage new SqliteStorage(dbPath) — dbPath may be ':memory:' or a file path.
 * @version-history
 *   2026-12-26 — The SQL function aimeat_column_number, the number a workspace row's index column holds as
 *     text (security review portion 59, decision D7).
 *   2026-12-25 — Every asynchronous method but the named reads waits for another request's open transaction
 *     (transaction-guard.ts). The guard named the writes by their first word, and a spend, a take or a
 *     claim did not wait (security review portion 58, coherence C6).
 *   2026-12-25 — accountHoldMethods bound (withAccounts, holdAccountForErasure; security review portion 58).
 *   2026-12-25 — The SQL function aimeat_lower, the lower case of every letter (security review portion 60).
 *   2026-12-25 — erasedAppRemainsMethods bound (security review, decisions of portions 53 and 54; no new table).
 *   2026-12-22 — agentProfileMethods bound (updateAgentProfileIf; no new table).
 *   2026-12-23 — Work started inside a transaction that runs after its end is outside it: it waits for an
 *     open transaction like any other write, and opens one of its own. It counted as inside (transaction-binding.ts).
 *   2026-12-16 — AIMEAT_SQLITE_REVERSE_UNORDERED=1 turns on reverse_unordered_selects, for a test
 *     run that finds a query relying on an order it has no ORDER BY for (pitfall review 2026-12-16).
 *   2026-12-10 — Every write transaction begins IMMEDIATE: storage.transaction() and the default call
 *     of db.transaction(fn). A DEFERRED one failed with "database is locked" when another connection
 *     committed between its first read and its first write (nightly sweep, e2e-production-size).
 *   2026-12-08 — appSpaceStatsMethods bound (what an app's own space holds; schema-app-space-reads.ts).
 *   2026-12-08 — appOrganismMethods bound (an organism's app; schema-app-organism.ts).
 *   2026-12-08 — appMoveMethods bound (moving an app; schema-app-moves.ts).
 *   2026-12-08 — appRowMethods bound (app_rows; schema-app-rows.ts).
 *   2026-12-08 — appIdentityMethods bound (app_identity; schema-app-identity.ts).
 *   2026-12-08 — workflowRunMethods bound (workflow_runs, workflow_run_events; schema-workflow-runs.ts).
 *   2026-12-05 — memoryHolderMethods bound (reassignMemoryOwner; no new table).
 *   2026-12-05 — quoteMethods bound (finance_quotes; schema-quotes.ts).
 *   2026-12-04 — packageDistributionMethods bound (package_distribution_*; schema-package-distribution.ts).
 *   2026-12-01 — appDomainMethods bound (app_domains; schema-app-domains.ts).
 *   2026-11-20 — valueMethods bound (value_keys, value_daily; schema-value.ts).
 *   2026-11-15 — appPartyMethods bound (app_parties, app_party_data; schema-app-parties.ts).
 *   2026-11-14 — helpMethods bound (help_participants, help_questions, help_routes; schema-help.ts).
 *   2026-11-14 — secretShareMethods bound (secret_shares, secret_share_events, secret_share_members,
 *     vault_device_keys; schema-secret-shares.ts).
 *   2026-11-05 — sealedColumnMethods bound (the data key's re-encrypt job; codebase analysis
 *     2026-11-03, decision 4a of 2026-11-05).
 *   2026-11-04 — ephemeralClaimMethods bound (ephemeral_claim; codebase analysis 2026-11-03,
 *     high-availability stage 2).
 *   2026-11-04 — The kept memory totals (schema-memory-totals.ts) after initializeSchema (codebase
 *     analysis 2026-11-03, item C3).
 *   2026-11-04 — The memory query indexes (schema-memory-indexes.ts) after initializeSchema
 *     (codebase analysis 2026-11-03, item C6).
 *   2026-10-16 — chunkedUploads is the shared ChunkedUploadStore (QA audit F05b-02).
 *   v1.15.0 — 2026-10-16 — savepoint(): a tolerant step inside a transaction (QA audit E6-01).
 *   v1.14.0 — 2026-10-05 — The method groups are wired from files named after their
 *     postgres-kysely/methods twins; consentMethods is bound directly now that governance.ts, which
 *     spread it, is gone (secaudit 2026-10, M8).
 *   v1.0.0 — pre-2026-06 — Initial SQLite storage implementation
 *   v1.1.0 — 2026-06-05 — Add normalizeAppOwnerNames() to strip the legacy
 *     `@node` suffix from app ownerName values (bare-name normalization).
 *   v1.2.0 — 2026-06-09 — Add mergeForkedAppBuckets() to consolidate ownerGaii
 *     buckets forked across an owner's identity forms into one canonical bucket.
 *   v1.3.0 — 2026-06-12 — Add subdomain_sites CRUD (operator-managed
 *     subdomain → published-app/redirect mappings).
 *   v1.3.1 — 2026-06-19 — Security (CR-1): reject negative/non-finite amounts in
 *     debitBalance/creditBalance/creditBalanceCapped/transferBalance to prevent
 *     negative-amount morsel minting (0 still allowed — free/0-cost work escrow).
 *   v1.4.0 — 2026-06-20 — Add app_grants CRUD (owner-issued app authorizations →
 *     agent tokens; refresh-hash lookup, list-by-owner, rotate/revoke).
 *   v1.6.0 — 2026-08-11 — Storage.transaction(): BEGIN/COMMIT/ROLLBACK, transactions serialised
 *     against each other, and an async-context guard so a write started outside an open
 *     transaction waits rather than landing inside it. SQLite gives the process one connection,
 *     so without the guard another request's write would be discarded by somebody else's rollback.
 *   v1.5.0 — 2026-07-13 — Split the method bodies into ./methods/<group>.ts modules
 *     (prototype-assignment + interface-merge) so every file is ≤800 lines; bodies
 *     are byte-identical, `db`/`chunkedUploads` widened to public for the groups.
 *   v1.13.0 — 2026-09-29 — classificationAuditMethods bound (TARGET-082 V4, the classification audit log).
 *   v1.12.0 — 2026-09-29 — contentLabelMethods bound (TARGET-082, classification labels).
 *   v1.11.0 — 2026-09-26 — heldNameMethods bound (what the move to the full identity left for the
 *     operator).
 *   v1.10.0 — 2026-09-19 — aiDecisionMethods bound (TARGET-080, AIMEAT.decide).
 *   v1.9.0 — 2026-09-06 — secretMethods bound (the owner's secrets vault).
 *   v1.8.0 — 2026-09-04 — passkeyMethods bound.
 *   v1.7.0 — 2026-09-03 — dependencyMethods and componentVersionMethods bound.
 */
import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Storage } from '../../interface.js';
import { ChunkedUploadStore } from '../../chunked-upload-store.js';
import { TransactionBinding } from '../../transaction-binding.js';
import { initializeSchema } from './schema.js';
import { applyMemoryQueryIndexes } from './schema-memory-indexes.js';
import { applyMemoryTotals } from './schema-memory-totals.js';
import { guardOpenTransaction } from './transaction-guard.js';

import type { SqliteInternals } from './methods/internal.js';
import { accountEventMethods } from './methods/account-events.js';
import { actionMethods } from './methods/actions.js';
import { agentEnrolmentMethods } from './methods/agent-enrolment.js';
import { agentDirectiveMethods, agentActivityMethods, agentWebhookMethods, sharingGroupMethods } from './methods/agent-misc.js';
import { agentMessageMethods, disputeMethods, invitationMethods } from './methods/agent-msg-dispute-invite.js';
import { agentOnboardingMethods } from './methods/agent-onboarding.js';
import { agentProfileMethods } from './methods/agent-profile.js';
import { agentTaskMethods } from './methods/agent-tasks.js';
import { agentUsageMethods } from './methods/agent-usage.js';
import { agentV2MessagingMethods } from './methods/agent-v2-messaging.js';
import { agentV2TasksMethods } from './methods/agent-v2-tasks.js';
import { aiDecisionMethods } from './methods/ai-decisions.js';
import { aiProvenanceMethods } from './methods/ai-provenance.js';
import { appGrantMethods } from './methods/app-grants.js';
import { appPurchaseMethods } from './methods/app-purchases.js';
import { appMethods } from './methods/apps.js';
import { boardMethods } from './methods/boards.js';
import { capabilityMethods } from './methods/capabilities.js';
import { catalogueMethods } from './methods/catalogue.js';
import { classificationAuditMethods } from './methods/classification-audit.js';
import { companyMethods } from './methods/companies.js';
import { componentVersionMethods } from './methods/component-versions.js';
import { connectionMethods } from './methods/connections.js';
import { consentMethods } from './methods/consent.js';
import { contentLabelMethods } from './methods/content-labels.js';
import { dependencyMethods } from './methods/dependencies.js';
import { deviceAuthMethods } from './methods/device-auth.js';
import { directMessageMethods } from './methods/direct-message.js';
import { ecosystemMethods } from './methods/ecosystem.js';
import { federationMethods } from './methods/federation.js';
import { fileMethods } from './methods/files.js';
import { financeMethods } from './methods/finance.js';
import { heldNameMethods } from './methods/held-names.js';
import { accountHoldMethods } from './methods/account-hold.js';
import { ephemeralClaimMethods } from './methods/ephemeral-claims.js';
import { erasedAppRemainsMethods } from './methods/erased-app-remains.js';
import { sealedColumnMethods } from './methods/sealed-columns.js';
import { secretShareMethods } from './methods/secret-shares.js';
import { helpMethods } from './methods/help.js';
import { appPartyMethods } from './methods/app-parties.js';
import { appDomainMethods } from './methods/app-domains.js';
import { appIdentityMethods } from './methods/app-identity.js';
import { appRowMethods } from './methods/app-rows.js';
import { appMoveMethods } from './methods/app-moves.js';
import { appOrganismMethods } from './methods/app-organism.js';
import { appSpaceStatsMethods } from './methods/app-space-stats.js';
import { packageDistributionMethods } from './methods/package-distribution.js';
import { quoteMethods } from './methods/quotes.js';
import { workflowRunMethods } from './methods/workflow-runs.js';
import { identityMethods } from './methods/identity.js';
import { identityExtraMethods } from './methods/identity-extras.js';
import { knowledgeMethods } from './methods/knowledge.js';
import { mcpServerMethods } from './methods/mcp-servers.js';
import { memoryMethods } from './methods/memory.js';
import { memoryTallyMethods } from './methods/memory-tally.js';
import { valueMethods } from './methods/value.js';
import { memoryShapeMethods } from './methods/memory-shape.js';
import { memoryHolderMethods } from './methods/memory-holder.js';
import { moderationMethods } from './methods/moderation.js';
import { nodeExtEscrowMethods } from './methods/node-ext-escrow.js';
import { nodeInfraMethods } from './methods/node-infra.js';
import { notificationMethods } from './methods/notifications.js';
import { oauthMethods } from './methods/oauth.js';
import { organismMethods } from './methods/organisms.js';
import { otkMethods } from './methods/otk.js';
import { outboundMethods } from './methods/outbound.js';
import { cascadeMethods } from './methods/owner-cascade.js';
import { packageMethods } from './methods/packages.js';
import { passkeyMethods } from './methods/passkeys.js';
import { patMethods } from './methods/pat.js';
import { scheduleMethods } from './methods/schedules.js';
import { schemaMethods } from './methods/schema.js';
import { secretMethods } from './methods/secrets.js';
import { sessionMethods } from './methods/sessions.js';
import { ssoConnectionMethods } from './methods/sso-connections.js';
import { subdomainSiteMethods } from './methods/subdomain-sites.js';
import { systemMethods } from './methods/system.js';
import { systemPromptMethods, replicationQueueMethods } from './methods/system-extras.js';
import { templateListingMethods } from './methods/template-listings.js';
import { usageMethods } from './methods/usage.js';
import { walletMethods } from './methods/wallet.js';
import { workMethods } from './methods/work.js';
import { workspaceRowMethods } from './methods/workspace-rows.js';
import { columnNumber } from './repos/workspace-row-aggregate.js';

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging -- intentional class+interface merge: the interface below declares the methods Object.assign installs on the prototype.
export class SqliteStorage {
  db: Database.Database;
  chunkedUploads = new ChunkedUploadStore();

  /**
   * How many transactions are open or queued on this instance. SQLite gives the whole process ONE
   * connection, so a transaction here is process-wide. Zero is what lets a call skip the wait
   * (transaction-guard.ts); whether a call is INSIDE the open one is `insideTransaction`'s answer.
   */
  private pendingTransactions = 0;
  /**
   * Marks the async context of an open transaction, so a write can tell whether it is a step OF the
   * transaction or a bystander that merely started while one was open. A global flag cannot: both
   * run in the same process on the same connection (storage/transaction-binding.ts).
   */
  private readonly tx = new TransactionBinding<true>();
  /**
   * Transactions run one at a time. Without this two concurrent operations would interleave their
   * statements inside a single BEGIN and one ROLLBACK would discard the other's work.
   */
  private txQueue: Promise<unknown> = Promise.resolve();

  constructor(dbPath: string) {
    mkdirSync(dirname(dbPath), { recursive: true });
    this.db = new Database(dbPath);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('busy_timeout = 5000');
    // A write transaction takes the write lock when it begins. better-sqlite3's db.transaction(fn)
    // begins DEFERRED by default: the first read fixes a WAL snapshot, and when another connection on
    // the same file commits before the first write, SQLite refuses that write at once with "database
    // is locked" (SQLITE_BUSY_SNAPSHOT), without the busy_timeout wait. IMMEDIATE waits for the lock
    // instead. With one connection nothing changes; a nested call is still a savepoint (better-sqlite3
    // checks inTransaction for every mode). .deferred() stays available on the returned function.
    // Proved by test/unit/sqlite-write-transaction-lock.test.ts.
    const makeTransaction = this.db.transaction.bind(this.db);
    this.db.transaction = ((fn: Parameters<typeof makeTransaction>[0]) => makeTransaction(fn).immediate) as typeof this.db.transaction;
    this.db.pragma('foreign_keys = ON');
    // SQLite's own lower() folds A to Z only; PostgreSQL's folds Å, Ä and Ö too.
    this.db.function('aimeat_lower', { deterministic: true }, (v: unknown) => (v === null ? null : String(v).toLowerCase()));
    this.db.function('aimeat_column_number', { deterministic: true }, columnNumber);
    // A test lane only (docs/pitfalls.md §7): SQLite then returns a query with no ORDER BY in the
    // reverse of its usual order, which is how SQLite's own documentation says to find code that
    // depends on an order it was never promised. PostgreSQL promises none either, and a pick of "the
    // first row" answered differently on the two backends twice (a password reset that refused the
    // newest code; a hook binding a second owner could take). Never set on a running node.
    if (process.env.AIMEAT_SQLITE_REVERSE_UNORDERED === '1') this.db.pragma('reverse_unordered_selects = ON');
    initializeSchema(this.db);
    applyMemoryQueryIndexes(this.db);
    applyMemoryTotals(this.db);
  }

  /**
   * True when the CALLER is running inside this instance's open transaction. The async-context
   * marker, not the counter, is what distinguishes "a step of the transaction" from "another
   * request that happens to be running while it is open" — and only the second one must wait.
   */
  get insideTransaction(): boolean {
    return this.tx.current() === true;
  }

  /** True while a transaction is open or queued on this instance, whoever began it. */
  get transactionPending(): boolean {
    return this.pendingTransactions > 0;
  }

  /** Resolves when no transaction is open. Awaited by every async method but the reads, from outside one. */
  waitForNoTransaction(): Promise<unknown> {
    return this.txQueue;
  }

  /**
   * Run `fn` in one transaction. Nested calls join the open one. See the contract on
   * `Storage.transaction`; the SQLite-specific part of it is enforced here rather than trusted:
   * transactions are serialised against each other, and transaction-guard.ts makes an async write
   * started outside the transaction wait until it commits instead of landing inside it.
   */
  async transaction<T>(fn: () => Promise<T>): Promise<T> {
    if (this.insideTransaction) return this.tx.join(fn);
    const run = async (): Promise<T> => {
      // IMMEDIATE: the write lock is taken here, not at the first write (see the constructor).
      this.db.exec('BEGIN IMMEDIATE');
      try {
        const out = await this.tx.run(true, fn);
        this.db.exec('COMMIT');
        return out;
      } catch (err) {
        // A ROLLBACK that itself fails means the BEGIN never took, so there is nothing to undo. The
        // caller's error below is the real one and must not be replaced by this one.
        // eslint-disable-next-line aimeat/no-silent-catch -- see above: nothing was open to roll back
        try { this.db.exec('ROLLBACK'); } catch { /* nothing was open */ }
        throw err;
      }
    };
    // Queue behind any transaction already running, whether it succeeded or threw. It counts from here,
    // and not from its BEGIN, so a write called in between does not run half before it and half in it.
    this.pendingTransactions += 1;
    const ended = (): void => { this.pendingTransactions -= 1; };
    const mine = this.txQueue.then(run, run);
    this.txQueue = mine.then(ended, ended);
    return mine;
  }

  /**
   * A tolerant step inside the open transaction (see `Storage.savepoint`). SQLite does not abort a
   * transaction on a failed statement the way PostgreSQL does, but a step that failed half-way would
   * otherwise keep its first writes; the savepoint gives both providers the same outcome: the failed
   * step leaves nothing, the steps around it commit.
   */
  async savepoint<T>(fn: () => Promise<T>): Promise<T> {
    if (!this.insideTransaction) return fn();
    const name = `aimeat_sp_${++this.savepointSeq}`;
    this.db.exec(`SAVEPOINT ${name}`);
    try {
      const out = await this.tx.join(fn);
      this.db.exec(`RELEASE SAVEPOINT ${name}`);
      return out;
    } catch (err) {
      this.db.exec(`ROLLBACK TO SAVEPOINT ${name}`);
      this.db.exec(`RELEASE SAVEPOINT ${name}`);
      throw err;
    }
  }

  /** Counter for savepoint names; a name only has to be unique within one open transaction. */
  private savepointSeq = 0;

  /** Close the database connection */
  close(): void {
    this.db.close();
  }
}

// Declaration merge: the class value provides fields + constructor + close();
// Object.assign below installs every Storage/internal method on the prototype at
// runtime, and this interface tells the type-checker they exist.
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging -- see note above; runtime methods come from the prototype merge, not the class body.
export interface SqliteStorage extends Storage, SqliteInternals {}

Object.assign(
  SqliteStorage.prototype,
  accountEventMethods,
  actionMethods,
  agentEnrolmentMethods,
  agentDirectiveMethods,
  agentActivityMethods,
  agentWebhookMethods,
  sharingGroupMethods,
  agentMessageMethods,
  disputeMethods,
  invitationMethods,
  agentOnboardingMethods,
  agentProfileMethods,
  agentTaskMethods,
  agentUsageMethods,
  agentV2MessagingMethods,
  agentV2TasksMethods,
  aiDecisionMethods,
  aiProvenanceMethods,
  appGrantMethods,
  appPurchaseMethods,
  appMethods,
  boardMethods,
  capabilityMethods,
  catalogueMethods,
  classificationAuditMethods,
  companyMethods,
  componentVersionMethods,
  connectionMethods,
  consentMethods,
  contentLabelMethods,
  dependencyMethods,
  deviceAuthMethods,
  directMessageMethods,
  ecosystemMethods,
  federationMethods,
  fileMethods,
  financeMethods,
  heldNameMethods,
  accountHoldMethods,
  ephemeralClaimMethods,
  erasedAppRemainsMethods,
  sealedColumnMethods,
  secretShareMethods,
  helpMethods,
  appPartyMethods,
  appDomainMethods,
  appIdentityMethods,
  appRowMethods,
  appMoveMethods,
  appOrganismMethods,
  appSpaceStatsMethods,
  packageDistributionMethods,
  quoteMethods,
  workflowRunMethods,
  identityMethods,
  identityExtraMethods,
  knowledgeMethods,
  mcpServerMethods,
  memoryMethods,
  memoryTallyMethods,
  valueMethods,
  memoryShapeMethods,
  memoryHolderMethods,
  moderationMethods,
  nodeExtEscrowMethods,
  nodeInfraMethods,
  notificationMethods,
  oauthMethods,
  organismMethods,
  otkMethods,
  outboundMethods,
  cascadeMethods,
  packageMethods,
  passkeyMethods,
  patMethods,
  scheduleMethods,
  schemaMethods,
  secretMethods,
  sessionMethods,
  ssoConnectionMethods,
  subdomainSiteMethods,
  systemMethods,
  systemPromptMethods,
  replicationQueueMethods,
  templateListingMethods,
  usageMethods,
  walletMethods,
  workMethods,
  workspaceRowMethods,
);

// Applied after the merge so it wraps every method group, including any added later.
guardOpenTransaction(SqliteStorage.prototype as unknown as Record<string, unknown>);

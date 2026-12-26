/**
 * @file src/storage/providers/postgres-kysely/index.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description PostgreSQL + Kysely storage provider — the Prisma-free backend chosen by the Phase-4
 *   benchmark (dev-organism doc-s4hgvp5 / doc-ve32ack). Mirrors the SQLite provider's shape: a class
 *   holding the Kysely instance + pg pool, a `ready` promise that runs the SQL migrations on first boot,
 *   and a declaration-merge (`interface … extends Storage`) plus a runtime `Object.assign(prototype, …)`
 *   of per-domain method groups. Domains are filled in incrementally (build+verify order in the plan);
 *   a not-yet-implemented method is absent from the prototype and throws when called — its E2E suite
 *   stays red until that domain lands. Memory is the first domain (graduated from the Phase-4 adapter).
 * @structure
 *   - class PostgresKyselyStorage: rootDb + db getter + transaction() + pool + ready + close
 *   - interface PostgresKyselyStorage extends Storage, PgKyselyInternals (declaration merge)
 *   - Object.assign(prototype, memoryMethods, …future groups)
 * @version-history
 *   2026-12-25 — The pool has TCP keepalive, and keeps its UTC session when DATABASE_URL has options of its own.
 *   2026-12-25 — accountHoldMethods bound (withAccounts, holdAccountForErasure; security review portion 58).
 *   2026-12-27 — _writeMemoryRow takes the flag count of a record in the bin (security review portion 72, 72-3).
 *   2026-12-25 — _writeMemoryRow answers null when the row changed after the read (F-3002f45591).
 *   2026-12-25 — erasedAppRemainsMethods bound (security review, decisions of portions 53 and 54; no new table).
 *   2026-12-22 — agentProfileMethods bound (updateAgentProfileIf; no new table).
 *   2026-12-23 — Work started inside a transaction that runs after its end uses the pool, and may open a
 *     transaction of its own. It inherited the ended one and every call failed (transaction-binding.ts).
 *   2026-12-22 — transaction() runs again after a lost deadlock when its caller asks (security review portion 32).
 *   2026-12-08 — appSpaceStatsMethods bound (what an app's own space holds; migration 0159).
 *   2026-12-08 — appOrganismMethods bound (an organism's app; migration 0158).
 *   2026-12-08 — appMoveMethods bound (moving an app; migration 0157).
 *   2026-12-08 — appRowMethods bound (AppRow; migration 0156).
 *   2026-12-08 — appIdentityMethods bound (AppIdentity; migration 0153).
 *   2026-12-08 — workflowRunMethods bound (WorkflowRun, WorkflowRunEvent; migration 0152).
 *   2026-12-05 — memoryHolderMethods bound (reassignMemoryOwner; no new table).
 *   2026-12-05 — quoteMethods bound (FinanceQuote; migration 0147).
 *   2026-12-04 — packageDistributionMethods bound (PackageDistribution*, PackageServed; migration 0143).
 *   2026-12-01 — appDomainMethods bound (AppDomain; migration 0140).
 *   2026-11-20 — valueMethods bound (ValueKey, ValueDaily; migration 0135), and dataDailyMethods
 *     (DataDaily; migration 0136).
 *   2026-11-15 — appPartyMethods bound (AppParty, AppPartyData; migration 0132).
 *   2026-11-14 — helpMethods bound (HelpParticipant, HelpQuestion, HelpRoute; migration 0131).
 *   2026-11-14 — secretShareMethods bound (SecretShare, SecretShareEvent, SecretShareMember,
 *     VaultDeviceKey; migration 0130).
 *   2026-11-04 — A query-builder read outside a transaction that met a lost connection (class 08,
 *     57P01-57P03) or 40001 is tried once more, and a lost connection leaves the pool (./read-retry.ts;
 *     codebase analysis 2026-11-03, item HA stage 3).
 *   2026-11-04 — busWire(): NOTIFY and a LISTEN connection of its own for the event bus between this
 *     node's processes (./bus-wire.ts; codebase analysis 2026-11-03, HA stage 2, e2-bus).
 *   2026-11-05 — sealedColumnMethods bound (the data key's re-encrypt job; codebase analysis
 *     2026-11-03, decision 4a of 2026-11-05).
 *   2026-11-04 — ephemeralClaimMethods bound (EphemeralClaim, migration 0126; codebase analysis
 *     2026-11-03, high-availability stage 2).
 *   2026-11-04 — The migrations run under the boot lock, and bootLock() takes it for the boot seeding
 *     (migrate.ts takeBootLock; codebase analysis 2026-11-03, HA stage 1).
 *   2026-11-04 — _rawMemory answers MemoryWriteProbe, the three columns setMemory decides with
 *     (codebase analysis 2026-11-03, item C3).
 *   2026-11-04 — requestStatementLimit: the pool gives a statement made while a request is answered
 *     the request-path limit (./pool-limits.ts applyRequestStatementLimit), the pool's own by default
 *     (codebase analysis 2026-11-03, item C8).
 *   2026-10-25 — Zoneless timestamps are UTC on any host: Date parameters are sent in UTC, a zoneless
 *     value is read as UTC, and the session zone is UTC (./utc-timestamps.ts). A time written inside
 *     the autumn fold hour had read back one hour early on a host east of UTC (secaudit2026oct22).
 *   v1.11.0 — 2026-10-16 — The pool has time limits (connection wait, statement, lock, idle in
 *     transaction) and logs a connection wait that hit its limit (QA audit E6-07); savepoint() for
 *     a tolerant step inside a transaction (QA audit E6-01).
 *   2026-10-16 — chunkedUploads is the shared ChunkedUploadStore, which honours the session expiry (QA audit F05b-02).
 *   v1.0.0 — 2026-07-15 — Phase 5: provider skeleton + migration runner + memory domain.
 *   v1.1.0 — 2026-08-11 — Storage.transaction(): `db` becomes a getter over an AsyncLocalStorage-
 *     bound transaction, so every existing `this.db` call joins an open one without being changed.
 *   v1.11.0 — 2026-10-16 — `ready` reads the server version first and warns below the supported range (server-version.ts; QA audit D8-12).
 *   v1.10.0 — 2026-10-10 — The pool and its clients have `error` listeners: a connection that ends
 *     while idle or in use is logged and its query rejects. Without them the event was an uncaught
 *     exception and the node process exited.
 *   v1.9.0 — 2026-09-29 — classificationAuditMethods bound (TARGET-082 V4, the classification audit log).
 *   v1.8.0 — 2026-09-29 — contentLabelMethods bound (TARGET-082, classification labels).
 *   v1.7.0 — 2026-09-26 — heldNameMethods bound (what migration 0086 left for the operator).
 *   v1.6.0 — 2026-09-19 — aiDecisionMethods bound (TARGET-080, AIMEAT.decide).
 *   v1.5.0 — 2026-09-09 — marketplaceMethods unbound and its module deleted: no caller.
 *   v1.4.0 — 2026-09-06 — secretMethods bound (the owner's secrets vault).
 *   v1.3.0 — 2026-09-04 — passkeyMethods bound.
 *   v1.2.0 — 2026-09-03 — dependencyMethods and componentVersionMethods bound.
 */
import { Kysely, PostgresDialect, sql } from 'kysely';
import pg from 'pg';
import { KEEPALIVE, POOL_LIMITS, logPoolWaitTimeouts, applyRequestStatementLimit, type PoolLimits, type RequestStatementLimit } from './pool-limits.js';
import { useUtcInputDates, utcSession, utcTypeParsers } from './utc-timestamps.js';
import type { MemoryRecord, Storage } from '../../interface.js';
import { ChunkedUploadStore } from '../../chunked-upload-store.js';
import { TransactionBinding } from '../../transaction-binding.js';
import type { DB } from './db-types.js';
import { runMigrationsLocked, takeBootLock } from './migrate.js';
import { createPgBusWire } from './bus-wire.js';
import { dropLostConnections, lostDeadlock, withReadRetry } from './read-retry.js';
import type { BusWire } from '../../bus-wire.js';
import { checkServerVersion } from './server-version.js';
import { logger } from '../../../utils/logger.js';
import { memoryMethods, type MemoryWriteProbe } from './methods/memory.js';
import { systemMethods } from './methods/system.js';
import { identityMethods } from './methods/identity.js';
import { walletMethods } from './methods/wallet.js';
import { sessionMethods } from './methods/sessions.js';
import { schemaMethods } from './methods/schema.js';
import { agentOnboardingMethods } from './methods/agent-onboarding.js';
import { agentProfileMethods } from './methods/agent-profile.js';
import { fileMethods } from './methods/files.js';
import { organismMethods } from './methods/organisms.js';
import { boardMethods } from './methods/boards.js';
import { consentMethods } from './methods/consent.js';
import { workMethods } from './methods/work.js';
import { deviceAuthMethods } from './methods/device-auth.js';
import { agentEnrolmentMethods } from './methods/agent-enrolment.js';
import { agentV2MessagingMethods } from './methods/agent-v2-messaging.js';
import { agentV2TasksMethods } from './methods/agent-v2-tasks.js';
import { actionMethods } from './methods/actions.js';
import { scheduleMethods } from './methods/schedules.js';
import { agentTaskMethods } from './methods/agent-tasks.js';
import { agentUsageMethods } from './methods/agent-usage.js';
import { aiProvenanceMethods } from './methods/ai-provenance.js';
import { aiDecisionMethods } from './methods/ai-decisions.js';
import { contentLabelMethods } from './methods/content-labels.js';
import { classificationAuditMethods } from './methods/classification-audit.js';
import { connectionMethods } from './methods/connections.js';
import { mcpServerMethods } from './methods/mcp-servers.js';
import { financeMethods } from './methods/finance.js';
import { outboundMethods } from './methods/outbound.js';
import { companyMethods } from './methods/companies.js';
import { usageMethods } from './methods/usage.js';
import { accountEventMethods } from './methods/account-events.js';
import { workspaceRowMethods } from './methods/workspace-rows.js';
import { memoryTallyMethods } from './methods/memory-tally.js';
import { valueMethods, dataDailyMethods } from './methods/value.js';
import { memoryShapeMethods } from './methods/memory-shape.js';
import { memoryHolderMethods } from './methods/memory-holder.js';
import { ssoConnectionMethods } from './methods/sso-connections.js';
import { capabilityMethods } from './methods/capabilities.js';
import { knowledgeMethods } from './methods/knowledge.js';
import { appMethods } from './methods/apps.js';
import { appGrantMethods } from './methods/app-grants.js';
import { appPurchaseMethods } from './methods/app-purchases.js';
import { oauthMethods } from './methods/oauth.js';
import { ecosystemMethods } from './methods/ecosystem.js';
import { patMethods } from './methods/pat.js';
import { otkMethods } from './methods/otk.js';
import { federationMethods } from './methods/federation.js';
import { directMessageMethods } from './methods/direct-message.js';
import { moderationMethods } from './methods/moderation.js';
import { catalogueMethods } from './methods/catalogue.js';
import { subdomainSiteMethods } from './methods/subdomain-sites.js';
import { notificationMethods } from './methods/notifications.js';
import { agentMessageMethods, disputeMethods, invitationMethods } from './methods/agent-msg-dispute-invite.js';
import { nodeInfraMethods } from './methods/node-infra.js';
import { nodeExtEscrowMethods } from './methods/node-ext-escrow.js';
import { packageMethods } from './methods/packages.js';
import { templateListingMethods } from './methods/template-listings.js';
import { agentDirectiveMethods, agentActivityMethods, agentWebhookMethods, sharingGroupMethods } from './methods/agent-misc.js';
import { identityExtraMethods } from './methods/identity-extras.js';
import { systemPromptMethods, replicationQueueMethods } from './methods/system-extras.js';
import { dependencyMethods } from './methods/dependencies.js';
import { componentVersionMethods } from './methods/component-versions.js';
import { passkeyMethods } from './methods/passkeys.js';
import { secretMethods } from './methods/secrets.js';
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

/** Internal helpers the method groups call on `this` but that are NOT part of the public Storage API. */
interface PgKyselyInternals {
  _rawMemory(ownerGaii: string, key: string): Promise<MemoryWriteProbe | null>;
  _writeMemoryRow(record: MemoryRecord, existing: MemoryRecord | MemoryWriteProbe | null, binnedFlags?: number): Promise<MemoryRecord | null>;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging -- intentional class+interface merge: the interface below declares the methods Object.assign installs on the prototype.
export class PostgresKyselyStorage {
  /** The pooled root handle. Use `db` instead: it returns the open transaction when there is one. */
  readonly rootDb: Kysely<DB>;
  readonly pool: pg.Pool;
  /** Resolves once the schema migrations have been applied — awaited by the storage factory. */
  readonly ready: Promise<void>;
  /** Transient chunked-upload sessions (never persisted), one expiry rule with SQLite (storage/chunked-upload-store.ts). */
  readonly chunkedUploads = new ChunkedUploadStore();
  /** The request-path statement limit (./pool-limits.ts); config-init points `ms` at the node's config. */
  readonly requestStatementLimit: RequestStatementLimit;
  /** The database this storage opened, for the event bus's listening connection (busWire). */
  private readonly connectionString: string;
  /**
   * The transaction open for the current async context, if any (storage/transaction-binding.ts). Every
   * method reads the handle through the `db` getter below, so a call made inside `transaction()` joins
   * that transaction without being handed anything — which is what lets an existing multi-step
   * operation become atomic by being wrapped, instead of by threading a `tx` argument through 783
   * call sites.
   */
  private readonly trx = new TransactionBinding<Kysely<DB>>();

  constructor(connectionString: string, limits: PoolLimits = POOL_LIMITS) {
    this.connectionString = connectionString;
    // TIME LIMITS (QA audit E6-07). Without them a database that stops answering, or twenty
    // connections held by slow statements, made every request, the health probe and the operator's
    // fault report wait with no end and no log line. A refused connection already failed fast; a
    // STALLED one did not. connectionTimeoutMillis bounds the wait for a pooled connection, and the
    // three server settings bound one statement, one lock wait and a transaction left open while
    // idle. The values are generous on purpose: they end a stall, not a heavy export.
    // Zoneless timestamps hold UTC wall time on any host (./utc-timestamps.ts): UTC on the way in,
    // on the way out, and in the session.
    useUtcInputDates();
    this.pool = new pg.Pool({
      ...utcSession(connectionString),
      ...KEEPALIVE,
      types: utcTypeParsers,
      max: limits.maxConnections,
      connectionTimeoutMillis: limits.connectionWaitMs,
      statement_timeout: limits.statementMs,
      lock_timeout: limits.lockMs,
      idle_in_transaction_session_timeout: limits.idleInTransactionMs,
    });
    logPoolWaitTimeouts(this.pool, limits.connectionWaitMs);
    // A request being answered may get a statement limit of its own (storage.request_statement_ms).
    // Until the node points it at its config, and while it equals the pool's, nothing is sent.
    this.requestStatementLimit = { ms: () => limits.statementMs };
    applyRequestStatementLimit(this.pool, limits.statementMs, this.requestStatementLimit);
    // A CONNECTION THAT ENDS MUST NOT END THE PROCESS. node-postgres emits `error` on a client
    // whose socket ends, and an EventEmitter `error` with no listener is thrown as an uncaught
    // exception. The pool only listens while a client is idle, and it re-emits what it hears on
    // itself. With neither listener here, every way a connection can end took the node down: the
    // database restarting, a network reset, or the database dropping a connection over a statement
    // it would not take (measured 2026-10-10: a 700 MB file in one INSERT, "read ECONNRESET").
    // The query that was running on the connection still rejects, through the driver, and its
    // caller answers for it; these listeners only keep the event from reaching the process.
    this.pool.on('error', (err) => {
      logger.warn('postgres: an idle connection ended', { error: String(err) });
    });
    this.pool.on('connect', (client) => {
      client.on('error', (err) => {
        logger.warn('postgres: a connection ended while in use; its query has been rejected', { error: String(err) });
      });
    });
    // A READ THAT MET A LOST CONNECTION IS TRIED ONCE MORE (./read-retry.ts): a failover or a
    // restart of the database fails the statements in flight, and a read can be asked again. A
    // write, a raw statement and anything inside a transaction fail to the caller as before; the
    // lost connection leaves the pool instead of going back to it.
    dropLostConnections(this.pool);
    this.rootDb = new Kysely<DB>({
      dialect: withReadRetry(new PostgresDialect({ pool: this.pool }), (info) => {
        logger.warn('postgres: a read met a lost connection and was asked once more', { reason: info.reason, code: info.code, error: info.error });
      }),
    });
    // Under the boot lock: a second process booting at the same time waits, then finds the files applied.
    this.ready = checkServerVersion(this.pool).then(() => runMigrationsLocked(this.pool));
  }

  /**
   * Take the boot lock for the boot seeding (server-bootstrap/service-init.ts), so two processes
   * that start together seed one after the other. See the contract on `Storage.bootLock`.
   */
  bootLock(): Promise<() => Promise<void>> {
    return takeBootLock(this.pool);
  }

  /** The event-bus line between this node's processes (./bus-wire.ts). See the contract on `Storage.busWire`. */
  busWire(): BusWire {
    return createPgBusWire(this.pool, this.connectionString);
  }

  /** The handle every method uses: the transaction bound to this async context, else the pool. */
  get db(): Kysely<DB> {
    return this.trx.current() ?? this.rootDb;
  }

  /**
   * Run `fn` in one transaction on a dedicated pooled connection. Nested calls join the open
   * transaction rather than opening a second one, so a service function stays safe to call from
   * another. See the contract on `Storage.transaction`.
   */
  async transaction<T>(fn: () => Promise<T>, opts?: { againOnDeadlock?: boolean }): Promise<T> {
    if (this.trx.current()) return this.trx.join(fn);
    for (let left = opts?.againOnDeadlock ? 4 : 0; ; left--) {
      try {
        return await this.rootDb.transaction().execute(trx => this.trx.run(trx, fn));
      } catch (err) {
        if (!left || !lostDeadlock(err)) throw err;
        logger.info('postgres: a transaction lost a deadlock and runs again', { left });
        // The other transaction goes on now; a short uneven wait keeps the two from meeting again.
        await new Promise(resolve => setTimeout(resolve, 20 + Math.random() * 80));
      }
    }
  }

  /**
   * A tolerant step: SAVEPOINT before `fn`, RELEASE after it, ROLLBACK TO SAVEPOINT when it throws,
   * so a statement the database rejects inside `fn` does not mark the whole transaction failed. See
   * the contract on `Storage.savepoint`. Outside a transaction every statement commits on its own,
   * so there is nothing to isolate and `fn` runs as it is.
   */
  async savepoint<T>(fn: () => Promise<T>): Promise<T> {
    const trx = this.trx.current();
    if (!trx) return fn();
    const name = `aimeat_sp_${++this.savepointSeq}`;
    await sql.raw(`SAVEPOINT ${name}`).execute(trx);
    try {
      const out = await this.trx.join(fn);
      await sql.raw(`RELEASE SAVEPOINT ${name}`).execute(trx);
      return out;
    } catch (err) {
      await sql.raw(`ROLLBACK TO SAVEPOINT ${name}`).execute(trx);
      await sql.raw(`RELEASE SAVEPOINT ${name}`).execute(trx);
      throw err;
    }
  }

  /** Counter for savepoint names; a name only has to be unique within one open transaction. */
  private savepointSeq = 0;

  async close(): Promise<void> {
    await this.rootDb.destroy();   // ends the pool too
  }
}

// Declaration merge: the class gains the whole Storage surface at the type level (the prototype is filled
// domain by domain below). Unimplemented methods exist in the type but throw at runtime until assigned.
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging -- see note above; runtime methods come from the prototype merge, not the class body.
export interface PostgresKyselyStorage extends Storage, PgKyselyInternals {}

Object.assign(
  PostgresKyselyStorage.prototype,
  memoryMethods,
  systemMethods,
  dependencyMethods,
  componentVersionMethods,
  passkeyMethods,
  secretMethods,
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
  walletMethods,
  sessionMethods,
  schemaMethods,
  agentOnboardingMethods,
  agentProfileMethods,
  fileMethods,
  organismMethods,
  boardMethods,
  consentMethods,
  workMethods,
  deviceAuthMethods,
  agentEnrolmentMethods,
  agentV2MessagingMethods,
  agentV2TasksMethods,
  actionMethods,
  scheduleMethods,
  agentTaskMethods,
  agentUsageMethods,
  aiProvenanceMethods,
  aiDecisionMethods,
  contentLabelMethods,
  classificationAuditMethods,
  connectionMethods,
  mcpServerMethods,
  financeMethods,
  outboundMethods,
  companyMethods,
  usageMethods,
  accountEventMethods,
  workspaceRowMethods,
  memoryTallyMethods,
  valueMethods,
  dataDailyMethods,
  memoryShapeMethods,
  memoryHolderMethods,
  ssoConnectionMethods,
  capabilityMethods,
  knowledgeMethods,
  appMethods,
  appGrantMethods,
  appPurchaseMethods,
  oauthMethods,
  ecosystemMethods,
  patMethods,
  otkMethods,
  federationMethods,
  directMessageMethods,
  moderationMethods,
  catalogueMethods,
  subdomainSiteMethods,
  notificationMethods,
  agentMessageMethods,
  disputeMethods,
  invitationMethods,
  nodeInfraMethods,
  nodeExtEscrowMethods,
  packageMethods,
  templateListingMethods,
  agentDirectiveMethods,
  agentActivityMethods,
  agentWebhookMethods,
  sharingGroupMethods,
  identityExtraMethods,
  systemPromptMethods,
  replicationQueueMethods,
);

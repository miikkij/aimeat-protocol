/**
 * @file src/storage/repositories/connection.repository.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Repository interface for outbound connections, delegations and publish attempts
 *   (TARGET-057, aimeat-connect). The store holds a principal's credential for an EXTERNAL service
 *   so that no app, extension or log ever has to.
 *
 *   Three things here are load-bearing and are stated as contracts rather than left to callers:
 *
 *   1. NO METHOD APPLIES AUTHORIZATION. Every read returns whatever matches; the route compares
 *      `principal` against resolveIdentity() and returns an IDENTICAL 404 for "absent" and "not
 *      yours". Same contract as the provenance repository.
 *   2. THE CREDENTIAL IS CIPHERTEXT ON THE WAY IN AND OUT. This layer never encrypts or decrypts —
 *      services/connections does. A repository that decrypted would put plaintext in every query
 *      result whether the caller wanted it or not.
 *   3. openPublishAttempt() IS THE IDEMPOTENCY GATE and must be atomic. It is the reason a retry
 *      racing a slow success does not publish twice.
 * @structure
 *   - createConnection / getConnection / findConnection / listConnections
 *   - updateConnectionCredential / setConnectionStatus / touchConnectionOk / deleteConnection
 *   - claimConnectionRefresh / releaseConnectionRefresh — the single-flight pair
 *   - upsertDelegation / getDelegation / findDelegation / listDelegations / setDelegationEnabled
 *   - openPublishAttempt / getPublishAttempt / updatePublishAttempt / listPublishAttempts
 *   - reopenPublishAttempt / endWaitingAttempt — the atomic claim of a waiting attempt, and its end
 *   - countPublishAttempts — the per-user cap and the shared daily quota, counted in SQL
 *   - deletePublishAttemptsBefore — the retention sweep of finished attempts and their metrics
 * @usage
 *   import type { ConnectionRepository } from './repositories/connection.repository.js';
 * @version-history
 *   2027-01-02 — deleteDelegation: a channel permission whose app is gone goes alone.
 *   v1.6.0 — 2026-12-25 — A waiting attempt holds its post; endWaitingAttempt; channelOwner narrows a
 *     list to the posts that go to one person's accounts (security review, decisions of portions 53 and 54).
 *   v1.5.0 — 2026-12-25 — unconfirmStaleAttempts: what stayed in flight becomes `unconfirmed`, and
 *     reopenPublishAttempt no longer takes such a row (security review, decisions of portions 53 and 54).
 *   v1.4.0 — 2026-12-25 — Security review portion 54: a renewal and a status change may name the
 *     credential they were made from; deleteConnection takes the channel's delegations with it;
 *     counting by the person behind a publisher; setAsideUnconfirmedAttempt.
 *   v1.3.0 — 2026-12-11 — deletePublishAttemptsBefore: finished attempts and their metric samples
 *     are kept for connections.publish_history_retention_days, not for ever.
 *   v1.2.1 — 2026-12-06 — updateConnectionCredential takes the client that minted the credential, so a
 *     reconnect through the owner's own app records it.
 *   v1.2.0 — 2026-08-08 — reopenPublishAttempt: an attempt that published nothing must not lock its
 *     own message out forever. The key is derived from the message, so one failure was permanent.
 *   v1.1.0 — 2026-08-02 — countPublishAttempts accepts SEVERAL connection ids: a provider's daily
 *     allowance belongs to the APP registration rather than to one account, so counting a single
 *     connection answers a question nobody asked (YouTube's six uploads are per Google project).
 *   v1.0.0 — 2026-08-02 — TARGET-057 Phase 1.
 */
import type {
  ConnectionRecord, ConnectionStatus, DelegationRecord,
  PublishAttempt, NewPublishAttempt, PublishStatus, ProviderClientRecord, PublishMetricSample, WaitingPost,
} from '../../models/connection-schemas.js';

/** Narrowing for a listing. All fields optional; omitted means "any". */
export interface ConnectionQuery {
  principal?: string;
  provider?: string;
  mode?: 'personal' | 'shared';
  status?: ConnectionStatus;
}

/** Narrowing for the counters. `since` is an ISO timestamp; the window is half-open [since, now). */
export interface PublishAttemptQuery {
  publisher?: string;
  /**
   * The person (a GHII) and every agent and ecosystem app of theirs (`name#<ghii>`). A cap given to
   * one person counts this, or each agent of theirs would have the whole cap again.
   */
  publisherOwner?: string;
  /**
   * One connection, or several. Several because a provider's daily allowance is usually per APP
   * rather than per account: YouTube's 10 000 units belong to the Google project, so counting one
   * connection's uploads answers a question nobody asked and lets three accounts on the same client
   * accept eighteen videos when six will go through.
   */
  connectionId?: string | string[];
  delegationId?: string;
  /**
   * The person (a GHII) whose account the post goes to: a connection of theirs, or of an agent or an
   * ecosystem app of theirs. One statement, so what waits for a person is read without their agents.
   */
  channelOwner?: string;
  status?: PublishStatus | PublishStatus[];
  since?: string;
}

export interface ConnectionRepository {
  createConnection(row: ConnectionRecord): Promise<void>;

  /** By node-local id. Applies NO authorization — see the file header. */
  getConnection(id: string): Promise<ConnectionRecord | undefined>;

  /**
   * The dedupe lookup: this principal's connection to this exact external account. `instance`
   * participates because the same account name at two Mastodon instances is two accounts.
   */
  findConnection(
    principal: string, provider: string, externalId: string, instance: string | null,
  ): Promise<ConnectionRecord | undefined>;

  listConnections(query?: ConnectionQuery): Promise<ConnectionRecord[]>;

  /**
   * Replace the stored credential after a refresh or a re-authorisation. Takes ciphertext.
   * Clears `lastError` and sets status back to `active`, because a successful token exchange is
   * exactly the evidence that whatever was wrong no longer is.
   *
   * `renewalOf` is the ciphertext a renewal read before it asked the provider. With it the write
   * applies only while that is still the stored credential, because a person may connect the account
   * again while a renewal waits, and their new sign-in must stand. Answers false when it did not.
   */
  updateConnectionCredential(
    id: string, credential: string, expiresAt: string | null, scopes?: string[],
    /** The client that minted this credential (null: the node's own). Undefined keeps the stored one. */
    providerClientId?: string | null,
    renewalOf?: string,
  ): Promise<boolean>;

  /**
   * Move to `needs_reauth` or `revoked`, recording a reason the owner can act on. `judgedOn` is the
   * ciphertext the verdict is about: with it the status changes only while that credential is still
   * the stored one. Answers false when it did not apply.
   */
  setConnectionStatus(id: string, status: ConnectionStatus, error?: string | null, judgedOn?: string): Promise<boolean>;

  /** Record that a call through this connection just worked. */
  touchConnectionOk(id: string): Promise<void>;

  /**
   * Remove one connection and the delegations over it, in one transaction. A delegation that stayed
   * would hold its (app id, action) pair for ever, and the channel connected again could not give it.
   */
  deleteConnection(id: string): Promise<void>;

  /**
   * Erase every connection one principal holds, and the delegations hanging off them. Returns how
   * many connections went.
   *
   * WHY THIS IS ONE CALL AND NOT A LOOP IN THE CALLER. It exists for account erasure, where leaving
   * a row behind is not an untidy leftover but a live credential: a connection stores a sealed
   * refresh token for somebody's mailbox, it is addressed by the GHII string, and a deleted
   * username is released for reuse — so a surviving row would hand the next person to register that
   * name the previous person's inbox. The delegations have no foreign key onto the connection, so
   * deleting one without the other leaves an app pointed at a connection that no longer exists.
   */
  deleteConnectionsByPrincipal(principal: string): Promise<number>;

  /**
   * SINGLE-FLIGHT REFRESH, claim half. Returns true only to the caller that won the claim; every
   * other concurrent caller gets false and must wait for the winner rather than refresh too.
   *
   * This exists because several providers invalidate the old refresh token as part of issuing a new
   * one. Two concurrent publishes on one connection therefore produce one working token and one
   * connection wrongly parked in `needs_reauth` — a failure caused entirely by our own concurrency,
   * with nothing wrong at the provider.
   *
   * `staleAfterMs` releases a claim whose holder died mid-refresh, so a crash cannot wedge a
   * connection permanently.
   */
  claimConnectionRefresh(id: string, staleAfterMs: number): Promise<boolean>;

  /** Release a claim taken by claimConnectionRefresh(), win or lose. */
  releaseConnectionRefresh(id: string): Promise<void>;

  /** One delegation per (connection, app, action) — writing the same triple replaces it. */
  upsertDelegation(row: DelegationRecord): Promise<void>;

  getDelegation(id: string): Promise<DelegationRecord | undefined>;

  /** The call path's lookup: "may this app perform this action, and over which connection?" */
  findDelegation(appId: string, action: string): Promise<DelegationRecord | undefined>;

  /** For the owner's panel: everything delegated over one connection. */
  listDelegations(connectionId?: string): Promise<DelegationRecord[]>;

  /** The one-gesture stop. Halts every publisher on this delegation at once. */
  setDelegationEnabled(id: string, enabled: boolean): Promise<void>;

  /** Remove one delegation; the connection stays. False when there is none. */
  deleteDelegation(id: string): Promise<boolean>;

  /**
   * THE IDEMPOTENCY GATE. Insert the attempt if `idempotencyKey` is new and return it; if the key
   * already exists, return the EXISTING row and write nothing.
   *
   * Must be atomic (an upsert on the unique key, not read-then-write). A read-then-write leaves the
   * exact window this method exists to close: two callers both see "no such key" and both publish.
   *
   * The caller distinguishes the two outcomes by comparing `row.id` with the id it passed.
   */
  openPublishAttempt(row: NewPublishAttempt): Promise<PublishAttempt>;

  /**
   * Claim an attempt that ended without publishing anything, so the same message can be sent again.
   *
   * WITHOUT THIS, ONE FAILURE IS PERMANENT. The idempotency key is derived from the message, so a
   * caption that failed once collides with its own dead row forever: every retry is answered
   * "already sent" and points at an attempt that reached nobody. The guard exists to prevent a
   * DOUBLE post, and a row that published nothing cannot become one.
   *
   * Atomic, and conditional on the row still being in a state this may claim — two people pressing
   * send at the same moment still produce exactly one publish, because only one UPDATE matches.
   * Returns the reopened row, or undefined when the row was not claimable (already reopened by
   * somebody else, still in flight, or actually published).
   *
   * `createdAt` moves to now: the counters read it, and a second try belongs to the window it is
   * sent in, not to the one its first try failed in.
   *
   * `post` is what a row that waits again is sent from later. Without it the row holds none, which is
   * right for one that is being sent now: the caller has read it.
   */
  reopenPublishAttempt(
    id: string, status: PublishStatus, claimable: PublishStatus[], post?: WaitingPost,
  ): Promise<PublishAttempt | undefined>;

  /**
   * End the wait of a `held` or `queued` attempt without sending it: `refused` (the channel owner's
   * no) or `failed` (it can no longer be sent), with the reason. The post it held is removed with the
   * same statement. Conditional like the claim above, so an answer and a send exclude each other.
   */
  endWaitingAttempt(id: string, status: 'refused' | 'failed', error: string): Promise<PublishAttempt | undefined>;

  /**
   * Turn every attempt that is still `in_flight` and was last updated before `before` into
   * `unconfirmed`, with `error` as its reason, and answer those rows. With `id`, that one only.
   * `createdAt` stays: it is when the request may have left. One conditional UPDATE, so an attempt
   * that is finished in the same moment keeps the outcome it was given.
   */
  unconfirmStaleAttempts(before: string, error: string, id?: string): Promise<PublishAttempt[]>;

  /**
   * Free the idempotency key of an `unconfirmed` attempt so its message can be sent again as a NEW
   * attempt, because the caller asked for that. The row keeps its status, its address and its place
   * in the history and the counters: it may be public, and a second send does not change that.
   * One conditional UPDATE, so of two callers exactly one is told true.
   */
  setAsideUnconfirmedAttempt(id: string): Promise<boolean>;

  getPublishAttempt(id: string): Promise<PublishAttempt | undefined>;

  updatePublishAttempt(
    id: string, patch: Partial<Pick<PublishAttempt, 'status' | 'externalRef' | 'error'>>,
  ): Promise<void>;

  listPublishAttempts(query?: PublishAttemptQuery): Promise<PublishAttempt[]>;

  /**
   * Counted in SQL, because both callers are gates rather than displays: the per-user cap on a
   * delegation, and the shared daily quota for a provider whose allowance is per project rather
   * than per user. Paging rows in to count them would make the ceiling mean "in the first page".
   */
  countPublishAttempts(query: PublishAttemptQuery): Promise<number>;

  /**
   * The retention sweep: delete every attempt whose status is done, failed, rejected, unconfirmed or refused and that was
   * last updated before `before`, with its metric samples. An attempt still in flight, held or queued
   * stays, because it has not finished. Returns how many attempts went.
   */
  deletePublishAttemptsBefore(before: string): Promise<number>;

  /**
   * Remember the client registration this node holds at one provider instance, or return the
   * registration that already exists.
   *
   * Insert-if-new and read back, for the same reason openPublishAttempt() is: two users arriving
   * from the same Mastodon instance at the same moment must converge on ONE registration. A
   * check-then-insert would let both register, and the loser's credentials would be orphaned at the
   * instance with nothing pointing at them.
   *
   * `clientSecret` is ciphertext on the way in and out. This layer never encrypts.
   */
  upsertProviderClient(row: ProviderClientRecord): Promise<ProviderClientRecord>;

  /** The registration for one (provider, instance), or undefined if this node has never registered. */
  getProviderClient(provider: string, instance: string): Promise<ProviderClientRecord | undefined>;

  /**
   * A principal's OWN client for a provider, if they brought one. Scoped to the principal by the
   * query rather than by a check afterwards: a lookup that can return someone else's row and is
   * then filtered is a lookup that leaks the day someone forgets the filter.
   */
  getPrincipalProviderClient(
    provider: string, principal: string,
  ): Promise<ProviderClientRecord | undefined>;

  /**
   * By id, for the refresh path: a connection remembers which client minted it and must renew with
   * that one. Returns undefined if the row is gone, which the caller treats as needs_reauth rather
   * than silently falling back to the node's client and producing an unreadable invalid_grant.
   */
  getProviderClientById(id: string): Promise<ProviderClientRecord | undefined>;

  /** Append one reading. Append-only on purpose: a series that can be edited is not a record. */
  addPublishMetric(row: PublishMetricSample): Promise<void>;

  /** The newest sample for each of these attempts, in one query rather than N. */
  latestPublishMetrics(attemptIds: string[]): Promise<Map<string, PublishMetricSample>>;

  /** The whole series for one attempt, oldest first, so a curve can be drawn. */
  listPublishMetrics(attemptId: string): Promise<PublishMetricSample[]>;

  /** Store or replace a principal's own client. One per principal per provider. */
  upsertPrincipalProviderClient(row: ProviderClientRecord): Promise<ProviderClientRecord>;

  /** Every client this principal brought. Secrets included; the route projects them away. */
  listPrincipalProviderClients(principal: string): Promise<ProviderClientRecord[]>;

  /** Returns false when there was nothing to delete, so absent and not-yours answer alike. */
  deletePrincipalProviderClient(provider: string, principal: string): Promise<boolean>;

  /** How many of this principal's connections were minted by a given client. */
  countConnectionsByProviderClient(providerClientId: string): Promise<number>;
}

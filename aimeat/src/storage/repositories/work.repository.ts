/**
 * @file src/storage/repositories/work.repository.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Storage interface segment for work items (escrow/paid work between agents) — the
 *   contract every backend implements to create, fetch, update, and list work records by provider or
 *   requester GAII (identified by tracking code).
 *
 * @structure
 *   - WorkRepository: interface with createWork/getWork/updateWork plus provider/requester/all listings
 *
 * @version-history
 *   2026-12-24 — listWorkToForget, setWorkForgetAsk and forgetWorkParty: an erased person's name in finished work
 *     another server holds (Jouni, 2026-12-24).
 *   2026-12-23 — listUnsettledWorkNodes: the servers a round of settlements proposes to, without a cap of rows
 *     (security review portion 47). appendWorkStep brings no name or words of an erased party back.
 *   v1.4.0 — 2026-12-15 — reopenWorkSettlement: a refund after the settlement goes into the next one as a correction.
 *   v1.3.0 — 2026-12-15 — listUnsettledFederatedWork and markWorkSettled: the daily settlement of work between two servers (federation phase 5.4).
 *   v1.2.0 — 2026-12-15 — appendWorkStep: one signed step of work between two servers added to the row in one
 *     write, so two steps arriving at once both stay (federation phase 5.3).
 *   v1.1.0 — 2026-10-25 — transitionWorkStatus: the conditional status move that settles or returns an
 *     escrow once under concurrent calls (secaudit2026oct22, work-status-transition-without-cas).
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 */
import type { SignedWorkStep, WorkFederation, WorkForgetAsk, WorkForgetResult, WorkRecord, WorkToForget } from '../interface.js';

export interface WorkRepository {
  createWork(work: WorkRecord): Promise<WorkRecord>;
  getWork(trackingCode: string): Promise<WorkRecord | null>;
  updateWork(trackingCode: string, updates: Partial<WorkRecord>): Promise<WorkRecord | null>;
  /**
   * Move a work item to `to` only while its status is one of `from`, in one conditional UPDATE, and
   * answer whether this call moved it. The status is the item's version for the escrow: the call
   * that moves it is the one that settles or returns the escrow, and a concurrent call that read the
   * same status gets false. Inside storage.transaction the row stays locked until commit.
   */
  transitionWorkStatus(trackingCode: string, from: readonly string[], to: string, updatedAt: string): Promise<boolean>;
  /**
   * Add one signed step to the `federation.steps` of a work item between two servers, in one write, so
   * two steps stored at the same moment both stay. `route`, when given, sets how the steps travel in
   * the same write. False when the item has no `federation`, and when this server's party of the item was
   * erased and the step would bring that person's name or words back (erased-party.ts erasedPartyTraceIn).
   */
  appendWorkStep(trackingCode: string, step: SignedWorkStep, route?: Pick<WorkFederation, 'via' | 'network' | 'agreement'>): Promise<boolean>;
  /**
   * Work with another server in one of `statuses` that no daily settlement took in yet, with
   * `peerNode` when given (federation phase 5.4). At most 5000 rows, oldest first.
   */
  listUnsettledFederatedWork(statuses: readonly string[], peerNode?: string, limit?: number): Promise<WorkRecord[]>;
  /** Each other server with work in one of `statuses` that no daily settlement took in yet, once. */
  listUnsettledWorkNodes(statuses: readonly string[]): Promise<string[]>;
  /** Mark work with another server as taken in by settlement `settlementId`, once: false when it was already. */
  markWorkSettled(trackingCode: string, settlementId: string): Promise<boolean>;
  /**
   * Take a settled item out of its settlement again after a dispute gave part of its toll back: its
   * settlement id moves to `settledBefore`, so the next settlement carries the refund as a correction.
   * False when it was not settled.
   */
  reopenWorkSettlement(trackingCode: string): Promise<boolean>;
  /**
   * Finished work with another server whose party here was erased and which that server has not
   * confirmed yet, oldest first. With `dueAt` only what is to be asked by then, without what was given up.
   */
  listWorkToForget(opts?: { dueAt?: string; limit?: number }): Promise<WorkToForget[]>;
  /** Record on these items how the asking stands, in one write that leaves the rest of `federation` as it is. */
  setWorkForgetAsk(trackingCodes: readonly string[], ask: WorkForgetAsk): Promise<number>;
  /**
   * Put `pseudonym` in place of the person of server `peerNode` on finished work items this server holds
   * with that server, on their disputes, on the ledger and usage lines and the agent task of the same
   * item, and take out the signed steps that name the parties. An item of another server, or one this
   * server does not hold, is left as it is and not reported; an open item is left as it is and returned in
   * `open`. Asked again it changes nothing. In one transaction.
   */
  forgetWorkParty(trackingCodes: readonly string[], peerNode: string, pseudonym: string): Promise<WorkForgetResult>;
  listWorkByProvider(gaii: string): Promise<WorkRecord[]>;
  listWorkByRequester(gaii: string): Promise<WorkRecord[]>;
  listAllWork(limit?: number): Promise<WorkRecord[]>;
  /** Count work rows across MANY providers whose status is in `statuses`, in ONE query — batches the
   *  owner-agents fan-out the Home dashboard / work inbox would otherwise run as one query per agent. */
  countPendingWorkByProviders(providerGaiis: string[], statuses: string[]): Promise<number>;
  /** All work rows for MANY providers in ONE `providerGaii IN (…)` query (batches GET /v1/work/inbox). */
  listWorkByProviders(providerGaiis: string[]): Promise<WorkRecord[]>;
  /** All work rows for MANY requesters in ONE `requesterGaii IN (…)` query (batches GET /v1/work/sent). */
  listWorkByRequesters(requesterGaiis: string[]): Promise<WorkRecord[]>;
}

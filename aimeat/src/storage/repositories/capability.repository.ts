/**
 * @file src/storage/repositories/capability.repository.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Storage repository interface for agent capabilities: CRUD, listing/filtering,
 *   invocation stats, execution logs, operator overrides, and trust/vouch tracking. Each
 *   backend (SQLite/MongoDB/PostgreSQL) implements this contract.
 *
 * @structure
 *   - CapabilityRepository: create/get/update/delete + list/lookup by owner/source
 *   - stats & logs: incrementCapabilityStats, addCapabilityLog, listCapabilityLogs
 *   - governance: setCapabilityOverride, add/remove/countCapabilityVouches
 *
 *   - an account's use: listCapabilityLogsOfAccount, listCapabilityVouchesOfAccount,
 *     deleteCapabilityUseOfAccount, and the log's age-out deleteCapabilityLogsBefore
 *
 * @version-history
 *   2026-12-22 — An account's calls and vouches can be read for its export and removed at its erasure, and
 *     deleteCapabilityLogsBefore is back with a caller: the nightly retention of the call log
 *     (services/capabilities/log-prune.ts). getCapabilityBySourceRef names which row it answers.
 *     incrementCapabilityStats takes lastErrorReported.
 *   2026-11-04 — getCapabilitiesBySourceRefs: many source refs in one read, for the capability scan
 *     (codebase analysis 2026-11-03, item C7).
 *   v1.2.0 — 2026-09-09 — deleteCapabilityLogsBefore and setCapabilityTrust deleted: no caller
 *     outside their own unit test (the vouch rows refresh the trust blob themselves).
 *   v1.1.0 — 2026-08-28 — Vouches become ROWS, not a counter. increment/decrementVouchCount only
 *     rewrote a number in the trust blob: the vouches table sat unread and unwritten since it was
 *     created, so one caller could vouch any number of times, the comment was silently dropped,
 *     and "who vouched" was unanswerable. add/remove are keyed per voucher (the table's PK does
 *     the dedup) and the count is derived from the rows.
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 */
import type { CapabilityRecord, CapabilityLogEntry, CapabilityOverride, CapabilityFilter } from '../interface.js';

export interface CapabilityRepository {
  createCapability(record: CapabilityRecord): Promise<CapabilityRecord>;
  getCapability(id: string): Promise<CapabilityRecord | null>;
  updateCapability(id: string, updates: Partial<CapabilityRecord>): Promise<CapabilityRecord | null>;
  deleteCapability(id: string): Promise<boolean>;

  listCapabilities(filters: CapabilityFilter): Promise<{ capabilities: CapabilityRecord[]; total: number }>;
  listCapabilitiesByOwner(ownerGhii: string): Promise<CapabilityRecord[]>;
  /**
   * Every row of one account: those under its own GHII and those one of its agents or apps made, which
   * are stored under that identity (`<name>#<ghii>`), a removed agent's included. For the account's
   * erasure and export.
   */
  listCapabilitiesOfAccount(ghii: string): Promise<CapabilityRecord[]>;
  /**
   * The row of a source ref. Two rows may name one source (a person's own entry in front of an
   * extension action): the node's own row, whose id is the ref, is answered first, then the oldest.
   */
  getCapabilityBySourceRef(sourceRef: string): Promise<CapabilityRecord | null>;
  /**
   * Every row whose source ref is one of `sourceRefs`, in one read; the rows of one ref in the order
   * getCapabilityBySourceRef answers by. A ref no row holds is
   * absent. The capability scan reads its refs this way instead of one getCapabilityBySourceRef each.
   */
  getCapabilitiesBySourceRefs(sourceRefs: string[]): Promise<CapabilityRecord[]>;
  listCapabilitiesBySourceType(sourceType: string): Promise<CapabilityRecord[]>;

  /** A new `lastError` replaces the stored one and its `lastErrorReported` mark; without one both stay. */
  incrementCapabilityStats(id: string, delta: {
    success: number; error: number; totalMs: number; lastError?: string; lastErrorReported?: boolean;
  }): Promise<void>;

  addCapabilityLog(entry: CapabilityLogEntry): Promise<void>;
  listCapabilityLogs(capabilityId: string, filters: {
    status?: 'success' | 'error';
    page?: number;
    perPage?: number;
  }): Promise<{ logs: CapabilityLogEntry[]; total: number }>;

  setCapabilityOverride(id: string, override: CapabilityOverride | null): Promise<void>;
  /** One vouch per voucher: a second add by the same GHII is a no-op and answers false. */
  addCapabilityVouch(capabilityId: string, userGhii: string, comment?: string): Promise<boolean>;
  /** Removes THIS voucher's vouch only; answers false when they had none to remove. */
  removeCapabilityVouch(capabilityId: string, userGhii: string): Promise<boolean>;
  countCapabilityVouches(capabilityId: string): Promise<number>;

  /**
   * The calls the account made, in any capability, newest first. The account is its own GHII and every
   * identity under it (`<name>#<ghii>`: agents and ecosystem apps, removed ones included).
   */
  listCapabilityLogsOfAccount(ghii: string, opts: { limit: number; offset: number }): Promise<CapabilityLogEntry[]>;
  /** The vouches the account gave, by the same reading of the account, oldest first. */
  listCapabilityVouchesOfAccount(ghii: string): Promise<CapabilityVouchEntry[]>;
  /**
   * Remove both for an erased account, and refresh the vouch count of each capability a vouch left.
   * The capabilities stay, with their call counts.
   */
  deleteCapabilityUseOfAccount(ghii: string): Promise<{ logs: number; vouches: number }>;
  /** Remove the call log rows older than `before` (ISO time), for every capability. */
  deleteCapabilityLogsBefore(before: string): Promise<number>;
}

/** One vouch as it is stored: who, for which capability, with which words. */
export interface CapabilityVouchEntry {
  capabilityId: string;
  userGhii: string;
  comment: string | null;
  createdAt: string;
}

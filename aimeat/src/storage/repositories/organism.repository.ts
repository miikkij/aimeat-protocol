/**
 * @file src/storage/repositories/organism.repository.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Storage repository interface for organisms and their membership graph:
 *   organism CRUD/listing, memberships, join requests, reputation, and the Phase 4
 *   pending-approval (gate) primitive. Each backend implements this contract.
 *
 * @structure
 *   - OrganismRepository: organism + membership + join-request + reputation operations
 *   - PendingApproval methods: create/get/list/update plus listOverduePendingApprovals
 *
 * @version-history
 *   2026-12-13 — listJoinRequestsOfAccount: the requests an account made, for its data export (the
 *     rows eraseJoinRequestsOfAccount deletes).
 *   2026-12-11 — changeOrganismAdmins: one name in or out of the admins list atomically (secaudit
 *     unitreview 2026-12-10, F-b0c9c9fdcd).
 *   2026-11-26 — listJoinRequestsForOrgs: the join requests of many organisms in one query (the list
 *     of what waits for a person asks for every organism the person runs).
 *   2026-11-09 — organismNames: many organisms' names in one query (the Data Wallet read 51 whole
 *     records one at a time for their names).
 *   2026-11-04 — listPendingApprovalsForOrgs is required: both providers implement it (codebase
 *     analysis 2026-11-03, item D-e).
 *   v1.2.0 — 2026-09-09 — getOrganismReputation deleted: no caller (services/organism-reputation.ts
 *     computes and writes, and nothing reads the stored row).
 *   v1.1.0 — 2026-07-16 — Add listPendingApprovalsForOrgs batch primitive (Phase 3 fan-out→IN).
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 */
import type { ArchiveFilter, OrganismRecord, OrganismMembershipRecord, JoinRequestRecord, OrganismReputationRecord, PendingApprovalRecord } from '../interface.js';

export interface OrganismRepository {
  createOrganism(record: OrganismRecord): Promise<OrganismRecord>;
  getOrganism(id: string): Promise<OrganismRecord | null>;
  /** The names of these organisms, by id, in ONE query; an id with no organism is absent. */
  organismNames(ids: readonly string[]): Promise<Record<string, string>>;
  listOrganisms(opts?: { type?: string; city?: string; interest?: string; visibility?: string; member?: string; page?: number; perPage?: number; archived?: ArchiveFilter }): Promise<OrganismRecord[]>;
  updateOrganism(id: string, updates: Partial<OrganismRecord>): Promise<OrganismRecord | null>;
  /** One name in (`add`) or out (`remove`) of the admins list, atomically; the list after it, or null. */
  changeOrganismAdmins(id: string, change: { add?: string; remove?: string }): Promise<string[] | null>;
  deleteOrganism(id: string): Promise<boolean>;
  createMembership(record: OrganismMembershipRecord): Promise<OrganismMembershipRecord>;
  getMembership(organismId: string, ghii: string): Promise<OrganismMembershipRecord | null>;
  listMembers(organismId: string, opts?: { role?: string; status?: string }): Promise<OrganismMembershipRecord[]>;
  listMembershipsByGhii(ghii: string): Promise<OrganismMembershipRecord[]>;
  updateMembership(id: string, updates: Partial<OrganismMembershipRecord>): Promise<OrganismMembershipRecord | null>;
  deleteMembership(id: string): Promise<boolean>;
  createJoinRequest(record: JoinRequestRecord): Promise<JoinRequestRecord>;
  getJoinRequest(id: string): Promise<JoinRequestRecord | null>;
  listJoinRequests(organismId: string, opts?: { status?: string }): Promise<JoinRequestRecord[]>;
  /**
   * Join requests for MANY organisms in ONE query, oldest first, at most `limit` rows in all, keyed
   * by organismId (an organism with none is absent). The list of what waits for a person reads it
   * on every page, for every organism the person runs, so it must not be one query per organism.
   */
  listJoinRequestsForOrgs(organismIds: string[], opts: { status?: string; limit: number }): Promise<Record<string, JoinRequestRecord[]>>;
  updateJoinRequest(id: string, updates: Partial<JoinRequestRecord>): Promise<JoinRequestRecord | null>;
  /**
   * An erased account's join requests: every request the account made is deleted, and its name is
   * taken off the requests it decided for other people. `spellings` are the forms a row may name the
   * account by (the bare account name and the GHII). Answers how many requests were deleted.
   */
  eraseJoinRequestsOfAccount(spellings: readonly string[]): Promise<number>;
  /**
   * The join requests an account made, oldest first, a page at a time: the rows
   * eraseJoinRequestsOfAccount deletes, read by the same `spellings`, for the account's data export
   * (services/owner-export/).
   */
  listJoinRequestsOfAccount(spellings: readonly string[], page: { limit: number; offset?: number }): Promise<JoinRequestRecord[]>;
  setOrganismReputation(record: OrganismReputationRecord): Promise<OrganismReputationRecord>;
  // Phase 4 — Gate primitive (PendingApproval)
  createPendingApproval(record: PendingApprovalRecord): Promise<PendingApprovalRecord>;
  getPendingApproval(id: string): Promise<PendingApprovalRecord | null>;
  listPendingApprovals(organismId: string, opts?: { status?: string }): Promise<PendingApprovalRecord[]>;
  /**
   * BULK PRIMITIVE (Phase 3) — pending approvals for MANY organisms in ONE `organismId IN (…)` query,
   * grouped by organism. Backs the "Waiting for you" home aggregate, which called listPendingApprovals
   * once per member organism. Keyed by organismId (an org with none is absent).
   */
  listPendingApprovalsForOrgs(organismIds: string[], opts?: { status?: string }): Promise<Record<string, PendingApprovalRecord[]>>;
  updatePendingApproval(id: string, updates: Partial<PendingApprovalRecord>): Promise<PendingApprovalRecord | null>;
  listOverduePendingApprovals(nowIso: string): Promise<PendingApprovalRecord[]>;
}

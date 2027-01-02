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
 *   2027-01-02 — organismJoinApps and changeOrganismJoinApp: an app that is gone or moved in every joinApps list.
 *   2026-12-28 — activateInvitedMembership takes addedDirectly (security review portion 85, D-1).
 *   2026-12-28 — leaveOutWithheld asks every owner, not the first one (security review portion 85, B-2 and C-3).
 *   2026-12-27 — listOrganisms takes leaveOutWithheld (consumer accounts phase 5).
 *   2026-12-26 — getOrganismsByIds: many organisms in one query (security review U4-16).
 *   2026-12-26 — listOpenApprovalsOfAccount: the undecided questions of an account, for its data export
 *     (security review portion 59).
 *   2026-12-25 — changeOrganismAgents: agents on and off the agent list atomically (security review portion
 *     58, coherence C3).
 *   2026-12-25 — updatePendingApproval takes `expect`: the write only while the stored approval still is
 *     what the caller read (security review portion 59, F-cb62d9abe3).
 *   2026-12-23 — deleteInvitedMembershipsOf takes sentUpTo (security review portion 37).
 *   2026-12-22 — activateInvitedMembership: a named invitation becomes a membership only while it is
 *     still an invitation. deleteInvitedMembershipsOf: the named invitations an account sent, for its
 *     erasure (security review portion 37).
 *   2026-12-14 — addOrganismMemberName and removeOrganismMemberName: one name onto or off the member
 *     list atomically, so two membership changes at the same moment both stay. addOrganismOwnerName
 *     and removeOrganismOwnerName do the same for the owner list, and the removal never leaves an
 *     organism without an owner.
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
import type { ArchiveFilter, OrganismRecord, OrganismMembershipRecord, JoinRequestRecord, OrganismReputationRecord, PendingApprovalExpect, PendingApprovalRecord, PendingApprovalUpdate } from '../interface.js';
import type { OrganismAgentChange, OrganismAgentList } from '../organism-agent-list.js';

export interface OrganismRepository {
  createOrganism(record: OrganismRecord): Promise<OrganismRecord>;
  getOrganism(id: string): Promise<OrganismRecord | null>;
  /** These organisms in ONE query, in no promised order; an id with no organism is absent. */
  getOrganismsByIds(ids: readonly string[]): Promise<OrganismRecord[]>;
  /** The names of these organisms, by id, in ONE query; an id with no organism is absent. */
  organismNames(ids: readonly string[]): Promise<Record<string, string>>;
  /** `leaveOutWithheld`: without the organisms whose every owner is closed and those decided against (storage/withheld-state.ts). */
  listOrganisms(opts?: { leaveOutWithheld?: boolean; type?: string; city?: string; interest?: string; visibility?: string; member?: string; page?: number; perPage?: number; archived?: ArchiveFilter }): Promise<OrganismRecord[]>;
  updateOrganism(id: string, updates: Partial<OrganismRecord>): Promise<OrganismRecord | null>;
  /** Every app some organism names in joinApps (`owner/filename`), once each. */
  organismJoinApps(): Promise<string[]>;
  /** The app `from` out of every organism's joinApps, or under its new name `to`; how many lists changed. */
  changeOrganismJoinApp(from: string, to: string | null): Promise<number>;
  /** One name in (`add`) or out (`remove`) of the admins list, atomically; the list after it, or null. */
  changeOrganismAdmins(id: string, change: { add?: string; remove?: string }): Promise<string[] | null>;
  /**
   * Agents on (`add`) or off (`remove`, `removeOfOwner`) the agent list as it is stored at the write, so
   * two changes at the same moment both stay. Every writer of `agentGaiis` uses it, never updateOrganism
   * with a list read earlier. `updatedAt` moves only when the list changed. Null: no such organism.
   */
  changeOrganismAgents(id: string, change: OrganismAgentChange): Promise<OrganismAgentList | null>;
  /**
   * One name onto the organism's member list (and, with `admin`, onto its admins list), in one
   * atomic change, so a membership change made at the same moment stays. A name already on a list
   * stays where it is. Answers the organism after the change, null when there is no such organism.
   * Every writer of the member list uses this or removeOrganismMemberName, never a whole list from
   * a copy it read earlier.
   */
  addOrganismMemberName(id: string, name: string, opts?: { admin?: boolean }): Promise<OrganismRecord | null>;
  /**
   * One name off the organism's member list and off its admins list, in one atomic change. A name
   * on neither list changes nothing. Answers the organism after the change, null when there is no
   * such organism.
   */
  removeOrganismMemberName(id: string, name: string): Promise<OrganismRecord | null>;
  /**
   * One name onto the organism's owner list, in one atomic change: the name also goes onto the member
   * list (unless `member` is false, for the erasure pseudonym, which is nobody) and off the admins
   * list, because an owner is a member and not an admin. A name already an owner stays where it is.
   * A record whose owner list is empty counts its `creatorGhii` as its one owner, as organismOwners()
   * does. Answers the organism after the change, null when there is no such organism.
   */
  addOrganismOwnerName(id: string, name: string, opts?: { member?: boolean }): Promise<OrganismRecord | null>;
  /**
   * One name off the organism's owner list, in one atomic change, and only while another owner
   * remains: a removal that would leave no owner changes nothing, also when two removals run at
   * once, so the answer still lists the name. `creatorGhii` follows the first remaining owner. With
   * `keepAsAdmin` the name goes onto the admins list in the same change. Answers the organism after
   * the change, null when there is no such organism.
   */
  removeOrganismOwnerName(id: string, name: string, opts?: { keepAsAdmin?: boolean }): Promise<OrganismRecord | null>;
  deleteOrganism(id: string): Promise<boolean>;
  createMembership(record: OrganismMembershipRecord): Promise<OrganismMembershipRecord>;
  getMembership(organismId: string, ghii: string): Promise<OrganismMembershipRecord | null>;
  listMembers(organismId: string, opts?: { role?: string; status?: string }): Promise<OrganismMembershipRecord[]>;
  listMembershipsByGhii(ghii: string): Promise<OrganismMembershipRecord[]>;
  updateMembership(id: string, updates: Partial<OrganismMembershipRecord>): Promise<OrganismMembershipRecord | null>;
  /**
   * A named invitation (status 'invited') becomes an active membership, in one statement and only
   * while it is still an invitation: one withdrawn, answered or blocked meanwhile changes nothing and
   * answers null. The grants chosen at invite time come off the row; the caller applies them.
   * `addedDirectly`: a direct add took the place of the invitation, which the person had not answered.
   */
  activateInvitedMembership(id: string, to: { joinedAt: string; role: OrganismMembershipRecord['role']; invitedBy?: string; addedDirectly?: boolean }): Promise<OrganismMembershipRecord | null>;
  /**
   * Delete every named invitation (status 'invited') that one of `inviters` sent, in every organism.
   * Answers the deleted rows. An erased account's invitations end with it. `sentUpTo`: only those sent
   * up to that time.
   */
  deleteInvitedMembershipsOf(inviters: string[], sentUpTo?: string): Promise<OrganismMembershipRecord[]>;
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
  /**
   * The approvals an account and its agents and outside apps asked for that nobody has decided, in every
   * organism, oldest first, a page at a time: the rows the account's erasure deletes, read by the same
   * identities (storage/erased-party.ts partyIdentities), for its data export (services/owner-export/).
   */
  listOpenApprovalsOfAccount(account: { name: string; ghiis: string[] }, page: { limit: number; offset?: number }): Promise<PendingApprovalRecord[]>;
  /**
   * Write the given fields of one approval and answer it as it is stored after. With `expect` the write
   * happens only while the stored row still is what `expect` names, tested in the statement itself: a
   * decision names `status: 'pending'`, so of two decisions one is stored, and a writer that changes the
   * arguments names the ones it read. Null when nothing was written: no such row, or another write
   * came first.
   */
  updatePendingApproval(id: string, updates: PendingApprovalUpdate, expect?: PendingApprovalExpect): Promise<PendingApprovalRecord | null>;
  listOverduePendingApprovals(nowIso: string): Promise<PendingApprovalRecord[]>;
}

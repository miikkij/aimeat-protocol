/**
 * @file src/storage/providers/sqlite/methods/organisms.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description SQLite methods for the domain of postgres-kysely/methods/organisms.ts (organismMethods), so a
 *   fix in one provider finds its twin by file name. Bodies moved verbatim from the files named in the
 *   version history; bound to SqliteStorage via the prototype merge in ../index.ts.
 * @structure organismMethods
 * @usage Object.assign(SqliteStorage.prototype, organismMethods) in ../index.ts
 * @version-history
 *   2027-01-02 — organismJoinApps, changeOrganismJoinApp.
 *   2026-12-28 — A membership holds addedDirectly (migration 0208; security review portion 85, D-1).
 *   2026-12-28 — listOrganisms' leaveOutWithheld leaves an organism out when every owner is closed, not when
 *     the first one is (security review portion 85, B-2 and C-3).
 *   2026-12-27 — listOrganisms takes leaveOutWithheld (consumer accounts phase 5).
 *   2026-12-26 — listOrganisms reads one page of a list without a city, interest or member filter with LIMIT
 *     and OFFSET, in one order; getOrganismsByIds reads many organisms in one query (security review U4-16).
 *   2026-12-26 — listOrganisms' city and interest filters pass a stored value that is not text
 *     (storage/organism-filter.ts; security review portion 63, F-32d4d91399).
 *   2026-12-26 — listOpenApprovalsOfAccount: the undecided questions of an account, for its data export
 *     (security review portion 59).
 *   2026-12-25 — updateJoinRequest and updatePendingApproval read the row they write with no await between
 *     them (security review portion 58, coherence C6). changeOrganismAgents: agents on and off the agent
 *     list as it is stored (C3).
 *   2026-12-25 — updatePendingApproval writes only while the row is what `expect` names (security review
 *     portion 59, F-cb62d9abe3).
 *   2026-12-23 — deleteInvitedMembershipsOf takes sentUpTo (security review portion 37).
 *   2026-12-22 — activateInvitedMembership: an invitation becomes a membership only while it is one
 *     deleteInvitedMembershipsOf: the named invitations an erased account sent
 *     (security review portion 37).
 *   2026-12-14 — addOrganismMemberName and removeOrganismMemberName: one name onto or off the member
 *     list (and the admins list) in one transaction, so two membership changes at once both stay.
 *     addOrganismOwnerName and removeOrganismOwnerName do the same for the owner list; the removal
 *     refuses one that would leave no owner, also when two run at once.
 *     updateOrganism reads the row with nothing awaited before its write, so it no longer writes a
 *     member list changed meanwhile back to the one it read.
 *   2026-12-13 — A membership change (create, update, delete, the organism's delete) is handed to
 *     storage/membership-change.ts after the write (federation phase 3, as the PostgreSQL twin).
 *   2026-12-13 — listJoinRequestsOfAccount: the requests an account made, for its data export.
 *   v1.6.0 — 2026-12-11 — changeOrganismAdmins: one name in or out of the admins list in one
 *     transaction (secaudit unitreview 2026-12-10, F-b0c9c9fdcd).
 *   v1.5.0 — 2026-11-29 — organisms.joinApps (migration 0139): a JSON array in a TEXT column, read by
 *     storage/join-request-via.ts parseJoinApps.
 *   v1.4.0 — 2026-11-26 — listJoinRequestsForOrgs: join requests for many organisms in one query.
 *   v1.3.0 — 2026-11-12 — organisms.accessRequests and join_requests.via (migration 0129): read and
 *     written; `via` is a JSON object in a TEXT column, read by storage/join-request-via.ts.
 *   v1.2.0 — 2026-11-11 — deleteOrganism also removes the organism's workspace rows and their
 *     revisions, its invitations and its pending approvals, which nothing could reach afterwards.
 *   v1.1.0 — 2026-11-09 — organismNames: many organisms' names in one query.
 *   v1.0.0 — 2026-10-05 — createOrganism, getOrganism, listOrganisms, updateOrganism, deleteOrganism,
 *     deserializeOrganism moved here from governance.ts; 20 methods (createMembership, getMembership,
 *     listMembers, …) moved here from community.ts so the file mirrors postgres-kysely/methods/organisms.ts
 *     (secaudit 2026-10, M8).
 */
import { isDeepStrictEqual } from 'node:util';
import type {
  ArchiveFilter, OrganismRecord, OrganismMembershipRecord, JoinRequestRecord, PendingApprovalExpect, PendingApprovalRecord,
  PendingApprovalUpdate, OrganismReputationRecord,
} from '../../../interface.js';
import type { SqliteStorage } from '../index.js';
import { logger } from '../../../../utils/logger.js';
import * as revisionRepo from '../repos/workspace-row-revisions.js';
import { parseJoinRequestVia, parseJoinApps, joinAppsWithout } from '../../../join-request-via.js';
import { changedAgentList, type OrganismAgentChange, type OrganismAgentList } from '../../../organism-agent-list.js';
import { membershipChanged } from '../../../membership-change.js';
import { organismSqlPage, sameText } from '../../../organism-filter.js';
import { partyIdentities } from '../../../erased-party.js';
import { withheldForSql } from '../../../withheld-state.js';

/** A JSON value as the column gives it back: without its undefined fields, and null when there is none. */
function asStored(value: unknown): unknown {
  return value === undefined ? null : JSON.parse(JSON.stringify(value));
}

/** The owner list in SQL, with the fallback parseOwners reads. */
const OWNERS_SQL = "CASE WHEN json_valid(owners) AND json_array_length(owners) > 0 THEN owners ELSE json_array(creatorGhii) END";

/** The organism `owners` JSON array, or the single owner the row had before the column existed. */
function parseOwners(raw: unknown, creatorGhii: string): string[] {
  if (typeof raw !== 'string' || !raw) return [creatorGhii];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    // Narrowing to the creator is the safe direction, so the value stays. What did not stay is the
    // silence: this returned exactly what the "column did not exist" path above returns, so a
    // CORRUPT owners column and an old row were indistinguishable, and an organism could quietly
    // lose its co-owners with nothing to read.
    logger.warn('Organism owners column does not parse; falling back to the creator alone', {
      creatorGhii, error: e instanceof Error ? e.message : String(e),
    });
    return [creatorGhii];
  }
  if (Array.isArray(parsed) && parsed.length) return parsed.filter((x): x is string => typeof x === 'string');
  return [creatorGhii];
}

export const organismMethods = {

  // ══════════════════════════════════════════════════════════
  // ── Organisms ──
  // ══════════════════════════════════════════════════════════

  async createOrganism(this: SqliteStorage, record: OrganismRecord): Promise<OrganismRecord> {
    this.db.prepare(
      `INSERT INTO organisms (id, name, description, type, location, interests, creatorGhii, createdBy, owners, admins,
       members, agentGaiis, boardId, joinPolicy, maxMembers, visibility, memberVisibility, agentAccess, accessRequests, joinApps, moderationConfig,
       memoryNamespace, semantic, createdAt, updatedAt, archived, archivedAt, archivedBy)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      record.id, record.name, record.description, record.type,
      record.location ? JSON.stringify(record.location) : null,
      JSON.stringify(record.interests), record.creatorGhii,
      record.createdBy ?? record.creatorGhii,
      JSON.stringify(record.owners?.length ? record.owners : [record.creatorGhii]),
      JSON.stringify(record.admins), JSON.stringify(record.members),
      JSON.stringify(record.agentGaiis), record.boardId,
      record.joinPolicy, record.maxMembers, record.visibility,
      record.memberVisibility ?? null,
      record.agentAccess ?? null,
      record.accessRequests ?? null,
      record.joinApps?.length ? JSON.stringify(record.joinApps) : null,
      JSON.stringify(record.moderationConfig), record.memoryNamespace,
      record.semantic ? JSON.stringify(record.semantic) : null,
      record.createdAt, record.updatedAt,
      record.archived ? 1 : 0, record.archivedAt ?? null, record.archivedBy ?? null,
    );
    return record;
  },

  async getOrganism(this: SqliteStorage, id: string): Promise<OrganismRecord | null> {
    const row = this.db.prepare('SELECT * FROM organisms WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return row ? this.deserializeOrganism(row) : null;
  },

  async getOrganismsByIds(this: SqliteStorage, ids: readonly string[]): Promise<OrganismRecord[]> {
    if (ids.length === 0) return [];
    const rows = this.db.prepare(`SELECT * FROM organisms WHERE id IN (${ids.map(() => '?').join(',')})`)
      .all(...ids) as Record<string, unknown>[];
    return rows.map(r => this.deserializeOrganism(r));
  },

  async organismNames(this: SqliteStorage, ids: readonly string[]): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    if (ids.length === 0) return out;
    const rows = this.db.prepare(`SELECT id, name FROM organisms WHERE id IN (${ids.map(() => '?').join(',')})`)
      .all(...ids) as { id: string; name: string }[];
    for (const r of rows) out[r.id] = r.name;
    return out;
  },

  async listOrganisms(this: SqliteStorage, opts?: { leaveOutWithheld?: boolean; type?: string; city?: string; interest?: string; visibility?: string; member?: string; page?: number; perPage?: number; archived?: ArchiveFilter }): Promise<OrganismRecord[]> {
    const page = opts?.page ?? 1;
    // Member-scoped queries return ALL matches by default (an owner's membership set is naturally bounded);
    // never silently truncate to a page, which drops the owner's oldest organisms from "My Organisms" once
    // they belong to more than one page. Only browse/discovery (no member filter) page-caps by default.
    const perPage = opts?.perPage ?? (opts?.member ? Number.MAX_SAFE_INTEGER : 20);

    const gone = opts?.leaveOutWithheld ? withheldForSql('organism') : null;
    // Organisms made at the same moment keep one order, so no page repeats a row and none is left out.
    const sqlPage = organismSqlPage(opts, page, perPage);
    if (sqlPage) {
      const where: string[] = [];
      const params: unknown[] = [];
      if (opts?.archived === 'exclude') where.push('archived = 0');
      else if (opts?.archived === 'only') where.push('archived != 0');
      if (opts?.type) { where.push('type = ?'); params.push(opts.type); }
      if (opts?.visibility) { where.push('visibility = ?'); params.push(opts.visibility); }
      if (gone) {
        // One owner whose account is open keeps it: the rule of services/place/withheld.ts organismWithheld.
        where.push(`EXISTS (SELECT 1 FROM json_each(${OWNERS_SQL}) WHERE value NOT IN (SELECT value FROM json_each(?)))`, 'id NOT IN (SELECT value FROM json_each(?))');
        params.push(JSON.stringify(gone.accounts), JSON.stringify(gone.ids));
      }
      const paged = this.db.prepare(
        `SELECT * FROM organisms${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY createdAt DESC, rowid LIMIT ? OFFSET ?`,
      ).all(...params, sqlPage.limit, sqlPage.offset) as Record<string, unknown>[];
      return paged.map(r => this.deserializeOrganism(r));
    }

    const rows = this.db.prepare('SELECT * FROM organisms ORDER BY createdAt DESC, rowid').all() as Record<string, unknown>[];
    let results = rows.map(r => this.deserializeOrganism(r));

    // Archive filter (default 'include' — preserve legacy behaviour; callers that browse/discover pass
    // 'exclude' so archived organisms drop out; 'only' powers an "Archived" view).
    if (opts?.archived === 'exclude') results = results.filter(o => !o.archived);
    else if (opts?.archived === 'only') results = results.filter(o => !!o.archived);
    if (opts?.type) results = results.filter(o => o.type === opts.type);
    if (opts?.city) results = results.filter(o => sameText(o.location?.city, opts.city!));
    if (opts?.interest) results = results.filter(o => o.interests.some(i => sameText(i, opts.interest!)));
    if (opts?.member) results = results.filter(o => o.members.includes(opts.member!));
    if (opts?.visibility) results = results.filter(o => o.visibility === opts.visibility);
    if (gone) results = results.filter(o => !o.owners.every(n => gone.accounts.includes(n)) && !gone.ids.includes(o.id));

    const start = (page - 1) * perPage;
    return results.slice(start, start + perPage);
  },

  async updateOrganism(this: SqliteStorage, id: string, updates: Partial<OrganismRecord>): Promise<OrganismRecord | null> {
    // The row is read and written back with nothing awaited between: this writes every column, so a
    // pause after the read let a member list change made by addOrganismMemberName or
    // removeOrganismMemberName meanwhile be written over with the list read before it.
    const row = this.db.prepare('SELECT * FROM organisms WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!row) return null;
    const existing = this.deserializeOrganism(row);
    const updated = { ...existing, ...updates, id: existing.id };
    this.db.prepare(
      `UPDATE organisms SET name = ?, description = ?, type = ?, location = ?, interests = ?,
       creatorGhii = ?, createdBy = ?, owners = ?, admins = ?, members = ?, agentGaiis = ?, boardId = ?,
       joinPolicy = ?, maxMembers = ?, visibility = ?, memberVisibility = ?, agentAccess = ?, accessRequests = ?, joinApps = ?, moderationConfig = ?,
       memoryNamespace = ?, semantic = ?, createdAt = ?, updatedAt = ?,
       archived = ?, archivedAt = ?, archivedBy = ? WHERE id = ?`
    ).run(
      updated.name, updated.description, updated.type,
      updated.location ? JSON.stringify(updated.location) : null,
      JSON.stringify(updated.interests), updated.creatorGhii,
      updated.createdBy ?? updated.creatorGhii,
      JSON.stringify(updated.owners?.length ? updated.owners : [updated.creatorGhii]),
      JSON.stringify(updated.admins), JSON.stringify(updated.members),
      JSON.stringify(updated.agentGaiis), updated.boardId,
      updated.joinPolicy, updated.maxMembers, updated.visibility,
      updated.memberVisibility ?? null,
      updated.agentAccess ?? null,
      updated.accessRequests ?? null,
      updated.joinApps?.length ? JSON.stringify(updated.joinApps) : null,
      JSON.stringify(updated.moderationConfig), updated.memoryNamespace,
      updated.semantic ? JSON.stringify(updated.semantic) : null,
      updated.createdAt, updated.updatedAt,
      updated.archived ? 1 : 0, updated.archivedAt ?? null, updated.archivedBy ?? null, id,
    );
    return updated;
  },

  /** @see OrganismRepository.organismJoinApps */
  async organismJoinApps(this: SqliteStorage): Promise<string[]> {
    const rows = this.db.prepare('SELECT joinApps FROM organisms WHERE joinApps IS NOT NULL').all() as Array<{ joinApps: string }>;
    return [...new Set(rows.flatMap(r => parseJoinApps(r.joinApps) ?? []))];
  },
  /** @see OrganismRepository.changeOrganismJoinApp */
  async changeOrganismJoinApp(this: SqliteStorage, from: string, to: string | null): Promise<number> {
    return this.db.transaction((): number => {
      let changed = 0;
      for (const r of this.db.prepare('SELECT id, joinApps FROM organisms WHERE joinApps IS NOT NULL').all() as Array<{ id: string; joinApps: string }>) {
        const next = joinAppsWithout(r.joinApps, from, to);
        if (next === undefined) continue;
        this.db.prepare('UPDATE organisms SET joinApps = ?, updatedAt = ? WHERE id = ?').run(next, new Date().toISOString(), r.id);
        changed++;
      }
      return changed;
    })();
  },

  /**
   * Add or remove one name in the organism's admins list. The read and the write run in one
   * synchronous transaction with nothing awaited between them, so two changes at the same moment both
   * land, as the PostgreSQL twin's single statement does (secaudit unitreview 2026-12-10, F-b0c9c9fdcd).
   */
  async changeOrganismAdmins(this: SqliteStorage, id: string, change: { add?: string; remove?: string }): Promise<string[] | null> {
    const txn = this.db.transaction((): string[] | null => {
      const row = this.db.prepare('SELECT admins FROM organisms WHERE id = ?').get(id) as { admins: string | null } | undefined;
      if (!row) return null;
      let list = (JSON.parse(row.admins || '[]') as string[]);
      if (change.remove !== undefined) list = list.filter(a => a !== change.remove);
      if (change.add !== undefined) list = [...list.filter(a => a !== change.add), change.add];
      this.db.prepare('UPDATE organisms SET admins = ?, updatedAt = ? WHERE id = ?').run(JSON.stringify(list), new Date().toISOString(), id);
      return list;
    });
    return txn();
  },

  /** @see OrganismRepository.changeOrganismAgents */
  async changeOrganismAgents(this: SqliteStorage, id: string, change: OrganismAgentChange): Promise<OrganismAgentList | null> {
    const txn = this.db.transaction((): OrganismAgentList | null => {
      const row = this.db.prepare('SELECT agentGaiis FROM organisms WHERE id = ?').get(id) as { agentGaiis: string | null } | undefined;
      if (!row) return null;
      const before = JSON.parse(row.agentGaiis || '[]') as string[];
      const next = changedAgentList(before, change);
      if (next.removed.length || next.agentGaiis.length !== before.length) {
        this.db.prepare('UPDATE organisms SET agentGaiis = ?, updatedAt = ? WHERE id = ?').run(JSON.stringify(next.agentGaiis), new Date().toISOString(), id);
      }
      return next;
    });
    return txn();
  },

  /**
   * One name onto the member list (and, with `admin`, onto the admins list). The read and the write
   * run in one synchronous transaction with nothing awaited between them, so a membership change
   * made at the same moment stays, as the PostgreSQL twin's single statement does. A name already
   * there stays in place, and `updatedAt` moves only when a list changed.
   */
  async addOrganismMemberName(this: SqliteStorage, id: string, name: string, opts?: { admin?: boolean }): Promise<OrganismRecord | null> {
    const txn = this.db.transaction((): OrganismRecord | null => {
      const row = this.db.prepare('SELECT members, admins FROM organisms WHERE id = ?').get(id) as { members: string | null; admins: string | null } | undefined;
      if (!row) return null;
      const members = JSON.parse(row.members || '[]') as string[];
      const admins = JSON.parse(row.admins || '[]') as string[];
      const addMember = !members.includes(name);
      const addAdmin = !!opts?.admin && !admins.includes(name);
      if (addMember || addAdmin) {
        this.db.prepare('UPDATE organisms SET members = ?, admins = ?, updatedAt = ? WHERE id = ?').run(
          JSON.stringify(addMember ? [...members, name] : members), JSON.stringify(addAdmin ? [...admins, name] : admins),
          new Date().toISOString(), id,
        );
      }
      return this.deserializeOrganism(this.db.prepare('SELECT * FROM organisms WHERE id = ?').get(id) as Record<string, unknown>);
    });
    return txn();
  },

  /** One name off the member list and the admins list, in one synchronous transaction as above. */
  async removeOrganismMemberName(this: SqliteStorage, id: string, name: string): Promise<OrganismRecord | null> {
    const txn = this.db.transaction((): OrganismRecord | null => {
      const row = this.db.prepare('SELECT members, admins FROM organisms WHERE id = ?').get(id) as { members: string | null; admins: string | null } | undefined;
      if (!row) return null;
      const members = JSON.parse(row.members || '[]') as string[];
      const admins = JSON.parse(row.admins || '[]') as string[];
      if (members.includes(name) || admins.includes(name)) {
        this.db.prepare('UPDATE organisms SET members = ?, admins = ?, updatedAt = ? WHERE id = ?').run(
          JSON.stringify(members.filter(m => m !== name)), JSON.stringify(admins.filter(a => a !== name)),
          new Date().toISOString(), id,
        );
      }
      return this.deserializeOrganism(this.db.prepare('SELECT * FROM organisms WHERE id = ?').get(id) as Record<string, unknown>);
    });
    return txn();
  },

  /**
   * One name onto the owner list, onto the member list (unless `member` is false) and off the admins
   * list, in one synchronous transaction as above. An empty owner list counts `creatorGhii` as its
   * one owner (parseOwners). `updatedAt` moves only when a list changed.
   */
  async addOrganismOwnerName(this: SqliteStorage, id: string, name: string, opts?: { member?: boolean }): Promise<OrganismRecord | null> {
    const txn = this.db.transaction((): OrganismRecord | null => {
      const row = this.db.prepare('SELECT owners, creatorGhii, members, admins FROM organisms WHERE id = ?').get(id) as
        { owners: string | null; creatorGhii: string; members: string | null; admins: string | null } | undefined;
      if (!row) return null;
      const owners = parseOwners(row.owners, row.creatorGhii);
      const members = JSON.parse(row.members || '[]') as string[];
      const admins = JSON.parse(row.admins || '[]') as string[];
      const addOwner = !owners.includes(name);
      const addMember = opts?.member !== false && !members.includes(name);
      const dropAdmin = admins.includes(name);
      if (addOwner || addMember || dropAdmin) {
        const nextOwners = addOwner ? [...owners, name] : owners;
        this.db.prepare('UPDATE organisms SET owners = ?, creatorGhii = ?, members = ?, admins = ?, updatedAt = ? WHERE id = ?').run(
          JSON.stringify(nextOwners), nextOwners[0], JSON.stringify(addMember ? [...members, name] : members),
          JSON.stringify(admins.filter(a => a !== name)), new Date().toISOString(), id,
        );
      }
      return this.deserializeOrganism(this.db.prepare('SELECT * FROM organisms WHERE id = ?').get(id) as Record<string, unknown>);
    });
    return txn();
  },

  /**
   * One name off the owner list while another owner remains, in one synchronous transaction: the
   * check and the write run with nothing awaited between them, so of two removals that would
   * together leave no owner, the second changes nothing, as the PostgreSQL twin's condition does.
   * `creatorGhii` follows the first remaining owner; `keepAsAdmin` seats the name as an admin.
   */
  async removeOrganismOwnerName(this: SqliteStorage, id: string, name: string, opts?: { keepAsAdmin?: boolean }): Promise<OrganismRecord | null> {
    const txn = this.db.transaction((): OrganismRecord | null => {
      const row = this.db.prepare('SELECT owners, creatorGhii, admins FROM organisms WHERE id = ?').get(id) as
        { owners: string | null; creatorGhii: string; admins: string | null } | undefined;
      if (!row) return null;
      const owners = parseOwners(row.owners, row.creatorGhii);
      const rest = owners.filter(o => o !== name);
      if (owners.includes(name) && rest.length > 0) {
        const admins = JSON.parse(row.admins || '[]') as string[];
        this.db.prepare('UPDATE organisms SET owners = ?, creatorGhii = ?, admins = ?, updatedAt = ? WHERE id = ?').run(
          JSON.stringify(rest), rest[0], JSON.stringify(opts?.keepAsAdmin ? [...admins.filter(a => a !== name), name] : admins),
          new Date().toISOString(), id,
        );
      }
      return this.deserializeOrganism(this.db.prepare('SELECT * FROM organisms WHERE id = ?').get(id) as Record<string, unknown>);
    });
    return txn();
  },

  async deleteOrganism(this: SqliteStorage, id: string): Promise<boolean> {
    // The members whose membership ends with the organism, told after the delete (membership-change.ts).
    const members = (this.db.prepare('SELECT ghii FROM organism_memberships WHERE organismId = ?').all(id) as { ghii: string }[]).map(m => m.ghii);
    const txn = this.db.transaction(() => {
      // Get the organism to find its boardId and memoryNamespace
      const org = this.db.prepare('SELECT boardId, memoryNamespace FROM organisms WHERE id = ?').get(id) as { boardId: string; memoryNamespace: string } | undefined;

      // Cascade: delete memberships and join requests
      this.db.prepare('DELETE FROM organism_memberships WHERE organismId = ?').run(id);
      this.db.prepare('DELETE FROM join_requests WHERE organismId = ?').run(id);

      // Cascade: delete organism reputation
      this.db.prepare('DELETE FROM organism_reputations WHERE organismId = ?').run(id);

      if (org) {
        // Cascade: delete the organism's board and its posts/subscriptions
        this.db.prepare('DELETE FROM board_posts WHERE boardId = ?').run(org.boardId);
        this.db.prepare('DELETE FROM board_subscriptions WHERE boardId = ?').run(org.boardId);
        this.db.prepare('DELETE FROM boards WHERE id = ?').run(org.boardId);

        // Cascade: delete ALL content under the organism's key namespace, across every owner. The
        // workspace records/documents/meta are keyed `organism.{id}.…` but OWNED by the member who
        // wrote them (creator GHII, a contributor's GAII), NOT by `memoryNamespace` — so a
        // delete-by-ownerGaii left them orphaned (and still searchable via the FTS index). Delete by
        // key prefix instead; the memory_fts AFTER DELETE trigger clears the search index in step.
        const orgKey = `organism.${id}`;
        const orgPrefix = `organism.${id}.%`;
        this.db.prepare('DELETE FROM memory WHERE key = ? OR key LIKE ?').run(orgKey, orgPrefix);
        this.db.prepare('DELETE FROM memory_history WHERE key = ? OR key LIKE ?').run(orgKey, orgPrefix);
        this.db.prepare('DELETE FROM schemas WHERE keyPattern = ? OR keyPattern LIKE ?').run(orgKey, orgPrefix);
      }
      // The classification labels on the organism's content go with it (TARGET-082).
      this.db.prepare('DELETE FROM content_labels WHERE scope = ?').run(`organism:${id}`);
      // So does the classification audit log of that content (TARGET-082 V4).
      this.db.prepare('DELETE FROM classification_audit WHERE scope = ?').run(`organism:${id}`);
      // The rows of its workspaces' row spaces and their kept revisions, its invitations (each holds
      // the invitee's email) and its pending approvals. Every route that reaches them needs the
      // organism or its workspace manifest, so once those go nothing could read or delete them
      // (found on an organisation node, 2026-11-10). The finance tables and outbound_messages keep
      // their organismId: bookkeeping and sent mail have retention duties of their own.
      revisionRepo.deleteWorkspaceRowsOf(this.db, id);
      this.db.prepare('DELETE FROM invitations WHERE organismId = ?').run(id);
      this.db.prepare('DELETE FROM pending_approvals WHERE organismId = ?').run(id);

      const result = this.db.prepare('DELETE FROM organisms WHERE id = ?').run(id);
      return result.changes > 0;
    });
    const deleted = txn();
    for (const ghii of members) membershipChanged(this, ghii);
    return deleted;
  },

  /** owners is a JSON array column added after the fact: absent, empty or malformed all mean
   *  "whatever creatorGhii said", which is the only owner such a row ever had. */
  deserializeOrganism(this: SqliteStorage, row: Record<string, unknown>): OrganismRecord {
    const record: OrganismRecord = {
      id: row.id as string,
      name: row.name as string,
      description: row.description as string,
      type: row.type as OrganismRecord['type'],
      interests: JSON.parse(row.interests as string) as string[],
      creatorGhii: row.creatorGhii as string,
      // Rows written before the ownership split carry neither column; creatorGhii was the only answer
      // the node had, so it is the fallback for both (schema.ts backfills the same way on boot).
      createdBy: (row.createdBy as string | null) ?? (row.creatorGhii as string),
      owners: parseOwners(row.owners, row.creatorGhii as string),
      admins: JSON.parse(row.admins as string) as string[],
      members: JSON.parse(row.members as string) as string[],
      agentGaiis: JSON.parse(row.agentGaiis as string) as string[],
      boardId: row.boardId as string,
      joinPolicy: row.joinPolicy as OrganismRecord['joinPolicy'],
      maxMembers: row.maxMembers as number,
      visibility: row.visibility as OrganismRecord['visibility'],
      memberVisibility: (row.memberVisibility as OrganismRecord['memberVisibility'] | null) ?? undefined,
      agentAccess: (row.agentAccess as OrganismRecord['agentAccess'] | null) ?? undefined,
      accessRequests: (row.accessRequests as OrganismRecord['accessRequests'] | null) ?? undefined,
      moderationConfig: JSON.parse(row.moderationConfig as string),
      memoryNamespace: row.memoryNamespace as string,
      createdAt: row.createdAt as string,
      updatedAt: row.updatedAt as string,
    };
    if (row.location) record.location = JSON.parse(row.location as string);
    if (row.semantic) record.semantic = JSON.parse(row.semantic as string);
    if (row.archived) record.archived = true;
    if (row.archivedAt) record.archivedAt = row.archivedAt as string;
    if (row.archivedBy) record.archivedBy = row.archivedBy as string;
    const joinApps = parseJoinApps(row.joinApps);
    if (joinApps) record.joinApps = joinApps;
    return record;
  },
  // ── Memberships ──
  // ══════════════════════════════════════════════════════════

  async createMembership(this: SqliteStorage, record: OrganismMembershipRecord): Promise<OrganismMembershipRecord> {
    this.db.prepare(
      `INSERT INTO organism_memberships (id, organismId, ghii, role, status, joinedAt, invitedBy, invitedWorkspaces, addedDirectly)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      record.id, record.organismId, record.ghii, record.role,
      record.status, record.joinedAt, record.invitedBy ?? null,
      record.invitedWorkspaces?.length ? JSON.stringify(record.invitedWorkspaces) : null, record.addedDirectly ? 1 : null,
    );
    membershipChanged(this, record.ghii);
    return record;
  },

  async getMembership(this: SqliteStorage, organismId: string, ghii: string): Promise<OrganismMembershipRecord | null> {
    const row = this.db.prepare('SELECT * FROM organism_memberships WHERE organismId = ? AND ghii = ?').get(organismId, ghii) as Record<string, unknown> | undefined;
    return row ? this.deserializeMembership(row) : null;
  },

  async listMembers(this: SqliteStorage, organismId: string, opts?: { role?: string; status?: string }): Promise<OrganismMembershipRecord[]> {
    let sql = 'SELECT * FROM organism_memberships WHERE organismId = ?';
    const params: unknown[] = [organismId];
    if (opts?.role) { sql += ' AND role = ?'; params.push(opts.role); }
    if (opts?.status) { sql += ' AND status = ?'; params.push(opts.status); }
    const rows = this.db.prepare(sql).all(...params) as Record<string, unknown>[];
    return rows.map(r => this.deserializeMembership(r));
  },

  async listMembershipsByGhii(this: SqliteStorage, ghii: string): Promise<OrganismMembershipRecord[]> {
    const rows = this.db.prepare('SELECT * FROM organism_memberships WHERE ghii = ?').all(ghii) as Record<string, unknown>[];
    return rows.map(r => this.deserializeMembership(r));
  },

  async updateMembership(this: SqliteStorage, id: string, updates: Partial<OrganismMembershipRecord>): Promise<OrganismMembershipRecord | null> {
    const row = this.db.prepare('SELECT * FROM organism_memberships WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!row) return null;
    const existing = this.deserializeMembership(row);
    const updated = { ...existing, ...updates, id: existing.id };
    if (!updated.addedDirectly) delete updated.addedDirectly;
    this.db.prepare(
      `UPDATE organism_memberships SET organismId = ?, ghii = ?, role = ?, status = ?, joinedAt = ?, invitedBy = ?, invitedWorkspaces = ?, addedDirectly = ? WHERE id = ?`
    ).run(
      updated.organismId, updated.ghii, updated.role, updated.status,
      updated.joinedAt, updated.invitedBy ?? null,
      updated.invitedWorkspaces?.length ? JSON.stringify(updated.invitedWorkspaces) : null, updated.addedDirectly ? 1 : null, id,
    );
    membershipChanged(this, updated.ghii);
    return updated;
  },

  async activateInvitedMembership(this: SqliteStorage, id: string, to: { joinedAt: string; role: OrganismMembershipRecord['role']; invitedBy?: string; addedDirectly?: boolean }): Promise<OrganismMembershipRecord | null> {
    const row = this.db.prepare(
      `UPDATE organism_memberships SET status = 'active', joinedAt = ?, role = ?, invitedBy = COALESCE(?, invitedBy), invitedWorkspaces = NULL, addedDirectly = ?
         WHERE id = ? AND status = 'invited' RETURNING *`
    ).get(to.joinedAt, to.role, to.invitedBy ?? null, to.addedDirectly ? 1 : null, id) as Record<string, unknown> | undefined;
    if (!row) return null;
    const active = this.deserializeMembership(row);
    membershipChanged(this, active.ghii);
    return active;
  },

  async deleteInvitedMembershipsOf(this: SqliteStorage, inviters: string[], sentUpTo?: string): Promise<OrganismMembershipRecord[]> {
    if (inviters.length === 0) return [];
    const rows = (this.db.prepare(
      `DELETE FROM organism_memberships WHERE status = 'invited' AND invitedBy IN (${inviters.map(() => '?').join(', ')})${sentUpTo ? ' AND julianday(joinedAt) <= julianday(?)' : ''} RETURNING *`
    ).all(...inviters, ...(sentUpTo ? [sentUpTo] : [])) as Record<string, unknown>[]).map(r => this.deserializeMembership(r));
    for (const row of rows) membershipChanged(this, row.ghii);
    return rows;
  },

  async deleteMembership(this: SqliteStorage, id: string): Promise<boolean> {
    const row = this.db.prepare('SELECT ghii FROM organism_memberships WHERE id = ?').get(id) as { ghii: string } | undefined;
    const result = this.db.prepare('DELETE FROM organism_memberships WHERE id = ?').run(id);
    if (result.changes > 0) membershipChanged(this, row?.ghii);
    return result.changes > 0;
  },

  deserializeMembership(this: SqliteStorage, row: Record<string, unknown>): OrganismMembershipRecord {
    const record: OrganismMembershipRecord = {
      id: row.id as string,
      organismId: row.organismId as string,
      ghii: row.ghii as string,
      role: row.role as OrganismMembershipRecord['role'],
      status: row.status as OrganismMembershipRecord['status'],
      joinedAt: row.joinedAt as string,
    };
    if (row.invitedBy) record.invitedBy = row.invitedBy as string;
    if (row.addedDirectly) record.addedDirectly = true;
    if (row.invitedWorkspaces) {
      try {
        record.invitedWorkspaces = JSON.parse(row.invitedWorkspaces as string);
      } catch (err) {
        // Dropping this silently means an invite that grants NO workspaces looks like an invite
        // that was never meant to grant any. Name the row instead.
        logger.warn('Membership row has malformed invitedWorkspaces JSON; the invite grants no workspaces', { id: row.id, error: (err as Error).message });
      }
    }
    return record;
  },

  // ══════════════════════════════════════════════════════════
  // ── Join Requests ──
  // ══════════════════════════════════════════════════════════

  async createJoinRequest(this: SqliteStorage, record: JoinRequestRecord): Promise<JoinRequestRecord> {
    this.db.prepare(
      `INSERT INTO join_requests (id, organismId, ghii, message, status, reviewedBy, createdAt, reviewedAt, via)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      record.id, record.organismId, record.ghii, record.message ?? null,
      record.status, record.reviewedBy ?? null, record.createdAt, record.reviewedAt ?? null,
      record.via ? JSON.stringify(record.via) : null,
    );
    return record;
  },

  async getJoinRequest(this: SqliteStorage, id: string): Promise<JoinRequestRecord | null> {
    const row = this.db.prepare('SELECT * FROM join_requests WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return row ? this.deserializeJoinRequest(row) : null;
  },

  async listJoinRequests(this: SqliteStorage, organismId: string, opts?: { status?: string }): Promise<JoinRequestRecord[]> {
    let sql = 'SELECT * FROM join_requests WHERE organismId = ?';
    const params: unknown[] = [organismId];
    if (opts?.status) { sql += ' AND status = ?'; params.push(opts.status); }
    const rows = this.db.prepare(sql).all(...params) as Record<string, unknown>[];
    return rows.map(r => this.deserializeJoinRequest(r));
  },

  // Join requests for MANY organisms in ONE `organismId IN (…)` query, grouped by organism.
  async listJoinRequestsForOrgs(this: SqliteStorage, organismIds: string[], opts: { status?: string; limit: number }): Promise<Record<string, JoinRequestRecord[]>> {
    if (organismIds.length === 0) return {};
    const ph = organismIds.map(() => '?').join(',');
    let sql = `SELECT * FROM join_requests WHERE organismId IN (${ph})`;
    const params: unknown[] = [...organismIds];
    if (opts.status) { sql += ' AND status = ?'; params.push(opts.status); }
    sql += ' ORDER BY createdAt ASC LIMIT ?';
    params.push(Math.max(1, Math.trunc(opts.limit)));
    const rows = this.db.prepare(sql).all(...params) as Record<string, unknown>[];
    const out: Record<string, JoinRequestRecord[]> = {};
    for (const r of rows) { const rec = this.deserializeJoinRequest(r); (out[rec.organismId] ??= []).push(rec); }
    return out;
  },

  async updateJoinRequest(this: SqliteStorage, id: string, updates: Partial<JoinRequestRecord>): Promise<JoinRequestRecord | null> {
    // Read and written with no await between them: every column is written (see updateOrganism).
    const row = this.db.prepare('SELECT * FROM join_requests WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!row) return null;
    const existing = this.deserializeJoinRequest(row);
    const updated = { ...existing, ...updates, id: existing.id };
    this.db.prepare(
      `UPDATE join_requests SET organismId = ?, ghii = ?, message = ?, status = ?,
       reviewedBy = ?, createdAt = ?, reviewedAt = ? WHERE id = ?`
    ).run(
      updated.organismId, updated.ghii, updated.message ?? null,
      updated.status, updated.reviewedBy ?? null,
      updated.createdAt, updated.reviewedAt ?? null, id,
    );
    return updated;
  },

  async eraseJoinRequestsOfAccount(this: SqliteStorage, spellings: readonly string[]): Promise<number> {
    if (spellings.length === 0) return 0;
    const marks = spellings.map(() => '?').join(', ');
    this.db.prepare(`UPDATE join_requests SET reviewedBy = NULL WHERE reviewedBy IN (${marks})`).run(...spellings);
    return this.db.prepare(`DELETE FROM join_requests WHERE ghii IN (${marks})`).run(...spellings).changes;
  },

  async listJoinRequestsOfAccount(this: SqliteStorage, spellings: readonly string[], page: { limit: number; offset?: number }): Promise<JoinRequestRecord[]> {
    if (spellings.length === 0) return [];
    const marks = spellings.map(() => '?').join(', ');
    const rows = this.db.prepare(`SELECT * FROM join_requests WHERE ghii IN (${marks}) ORDER BY createdAt ASC, id ASC LIMIT ? OFFSET ?`)
      .all(...spellings, Math.min(Math.max(page.limit, 1), 1000), Math.max(page.offset ?? 0, 0)) as Record<string, unknown>[];
    return rows.map(r => this.deserializeJoinRequest(r));
  },

  deserializeJoinRequest(this: SqliteStorage, row: Record<string, unknown>): JoinRequestRecord {
    const record: JoinRequestRecord = {
      id: row.id as string,
      organismId: row.organismId as string,
      ghii: row.ghii as string,
      status: row.status as JoinRequestRecord['status'],
      createdAt: row.createdAt as string,
    };
    if (row.message) record.message = row.message as string;
    if (row.reviewedBy) record.reviewedBy = row.reviewedBy as string;
    if (row.reviewedAt) record.reviewedAt = row.reviewedAt as string;
    const via = parseJoinRequestVia(row.via);
    if (via) record.via = via;
    return record;
  },

  // ══════════════════════════════════════════════════════════
  // ── Pending Approvals (Phase 4 — Gate primitive) ──
  // ══════════════════════════════════════════════════════════

  async createPendingApproval(this: SqliteStorage, record: PendingApprovalRecord): Promise<PendingApprovalRecord> {
    this.db.prepare(
      `INSERT INTO pending_approvals (id, organismId, flowGateId, stageId, actor, action, arguments,
         risk, approverRole, prompt, status, decidedBy, decidedAt, resolutionNote, deadline, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      record.id, record.organismId, record.flowGateId ?? null, record.stageId ?? null,
      record.actor, record.action, record.arguments !== undefined ? JSON.stringify(record.arguments) : null,
      record.risk, record.approverRole, record.prompt ?? null, record.status,
      record.decidedBy ?? null, record.decidedAt ?? null, record.resolutionNote ?? null,
      record.deadline ?? null, record.createdAt, record.updatedAt,
    );
    return record;
  },

  async getPendingApproval(this: SqliteStorage, id: string): Promise<PendingApprovalRecord | null> {
    const row = this.db.prepare('SELECT * FROM pending_approvals WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return row ? this.deserializePendingApproval(row) : null;
  },

  async listPendingApprovals(this: SqliteStorage, organismId: string, opts?: { status?: string }): Promise<PendingApprovalRecord[]> {
    let sql = 'SELECT * FROM pending_approvals WHERE organismId = ?';
    const params: unknown[] = [organismId];
    if (opts?.status) { sql += ' AND status = ?'; params.push(opts.status); }
    sql += ' ORDER BY createdAt DESC';
    const rows = this.db.prepare(sql).all(...params) as Record<string, unknown>[];
    return rows.map(r => this.deserializePendingApproval(r));
  },

  // BULK (Phase 3) — pending approvals for MANY organisms in ONE `organismId IN (…)` query, grouped by org.
  async listPendingApprovalsForOrgs(this: SqliteStorage, organismIds: string[], opts?: { status?: string }): Promise<Record<string, PendingApprovalRecord[]>> {
    if (organismIds.length === 0) return {};
    const ph = organismIds.map(() => '?').join(',');
    let sql = `SELECT * FROM pending_approvals WHERE organismId IN (${ph})`;
    const params: unknown[] = [...organismIds];
    if (opts?.status) { sql += ' AND status = ?'; params.push(opts.status); }
    sql += ' ORDER BY createdAt DESC';
    const rows = this.db.prepare(sql).all(...params) as Record<string, unknown>[];
    const out: Record<string, PendingApprovalRecord[]> = {};
    for (const r of rows) { const rec = this.deserializePendingApproval(r); (out[rec.organismId] ??= []).push(rec); }
    return out;
  },

  async listOpenApprovalsOfAccount(this: SqliteStorage, account: { name: string; ghiis: string[] }, page: { limit: number; offset?: number }): Promise<PendingApprovalRecord[]> {
    const { exact, suffixPatterns } = partyIdentities(account.name, account.ghiis);
    const mine = [`actor IN (${exact.map(() => '?').join(', ')})`, ...suffixPatterns.map(() => `actor LIKE ? ESCAPE '\\'`)].join(' OR ');
    const rows = this.db.prepare(`SELECT * FROM pending_approvals WHERE status = 'pending' AND (${mine}) ORDER BY createdAt ASC, id ASC LIMIT ? OFFSET ?`)
      .all(...exact, ...suffixPatterns, Math.min(Math.max(page.limit, 1), 1000), Math.max(page.offset ?? 0, 0)) as Record<string, unknown>[];
    return rows.map(r => this.deserializePendingApproval(r));
  },

  async updatePendingApproval(this: SqliteStorage, id: string, updates: PendingApprovalUpdate, expect?: PendingApprovalExpect): Promise<PendingApprovalRecord | null> {
    // The read, the test of `expect` and the write are one run of synchronous statements, so no other
    // write comes between them.
    const row = this.db.prepare('SELECT * FROM pending_approvals WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!row) return null;
    const existing = this.deserializePendingApproval(row);
    if (expect?.status !== undefined && existing.status !== expect.status) return null;
    if (expect && 'arguments' in expect && !isDeepStrictEqual(existing.arguments ?? null, asStored(expect.arguments))) return null;
    // A field given as undefined is not written, as on PostgreSQL; null takes the field off.
    const given = Object.fromEntries(Object.entries(updates).filter(([, v]) => v !== undefined));
    const updated = { ...existing, ...given, id: existing.id } as PendingApprovalUpdate & PendingApprovalRecord;
    this.db.prepare(
      `UPDATE pending_approvals SET organismId = ?, flowGateId = ?, stageId = ?, actor = ?, action = ?,
         arguments = ?, risk = ?, approverRole = ?, prompt = ?, status = ?, decidedBy = ?, decidedAt = ?,
         resolutionNote = ?, deadline = ?, createdAt = ?, updatedAt = ? WHERE id = ?`
    ).run(
      updated.organismId, updated.flowGateId ?? null, updated.stageId ?? null, updated.actor, updated.action,
      updated.arguments !== undefined ? JSON.stringify(updated.arguments) : null, updated.risk, updated.approverRole,
      updated.prompt ?? null, updated.status, updated.decidedBy ?? null, updated.decidedAt ?? null,
      updated.resolutionNote ?? null, updated.deadline ?? null, updated.createdAt, updated.updatedAt, id,
    );
    return this.deserializePendingApproval(this.db.prepare('SELECT * FROM pending_approvals WHERE id = ?').get(id) as Record<string, unknown>);
  },

  async listOverduePendingApprovals(this: SqliteStorage, nowIso: string): Promise<PendingApprovalRecord[]> {
    const rows = this.db.prepare(
      `SELECT * FROM pending_approvals WHERE status = 'pending' AND deadline IS NOT NULL AND deadline < ?`
    ).all(nowIso) as Record<string, unknown>[];
    return rows.map(r => this.deserializePendingApproval(r));
  },

  deserializePendingApproval(this: SqliteStorage, row: Record<string, unknown>): PendingApprovalRecord {
    const record: PendingApprovalRecord = {
      id: row.id as string,
      organismId: row.organismId as string,
      actor: row.actor as string,
      action: row.action as string,
      risk: row.risk as PendingApprovalRecord['risk'],
      approverRole: row.approverRole as PendingApprovalRecord['approverRole'],
      status: row.status as PendingApprovalRecord['status'],
      createdAt: row.createdAt as string,
      updatedAt: row.updatedAt as string,
    };
    if (row.flowGateId) record.flowGateId = row.flowGateId as string;
    if (row.stageId) record.stageId = row.stageId as string;
    if (row.arguments) record.arguments = JSON.parse(row.arguments as string);
    if (row.prompt) record.prompt = row.prompt as string;
    if (row.decidedBy) record.decidedBy = row.decidedBy as string;
    if (row.decidedAt) record.decidedAt = row.decidedAt as string;
    if (row.resolutionNote) record.resolutionNote = row.resolutionNote as string;
    if (row.deadline) record.deadline = row.deadline as string;
    return record;
  },

  // ══════════════════════════════════════════════════════════
  // ── Organism Reputation ──
  // ══════════════════════════════════════════════════════════

  async setOrganismReputation(this: SqliteStorage, record: OrganismReputationRecord): Promise<OrganismReputationRecord> {
    this.db.prepare(
      `INSERT OR REPLACE INTO organism_reputations (organismId, score, breakdown, calculatedAt)
       VALUES (?, ?, ?, ?)`
    ).run(
      record.organismId, record.score,
      JSON.stringify(record.breakdown), record.calculatedAt,
    );
    return record;
  },
};

/**
 * @file src/storage/providers/postgres-kysely/methods/organisms.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Organism / workspace governance domain for the Postgres+Kysely backend: organisms,
 *   memberships, join requests, pending approvals (the Gate primitive), and reputation. Translated 1:1
 *   from the Prisma implementation against the same tables. deleteOrganism cascades to memberships /
 *   join-requests / reputation / board rows / all `organism.{id}.*` memory + versions + schema locks.
 * @version-history
 *   2027-01-02 — organismJoinApps, changeOrganismJoinApp.
 *   2026-12-30 — A value goes to jsonb through jsonText (json-text.ts).
 *   2026-12-28 — A membership holds addedDirectly (migration 0208; security review portion 85, D-1).
 *   2026-12-28 — listOrganisms' leaveOutWithheld leaves an organism out when every owner is closed, not when
 *     the first one is (security review portion 85, B-2 and C-3).
 *   2026-12-27 — A list has an order of its own: a row written again moved in it.
 *   2026-12-27 — listOrganisms takes leaveOutWithheld (consumer accounts phase 5).
 *   2026-12-26 — listOrganisms reads one page of a list without a city, interest or member filter with LIMIT
 *     and OFFSET, in one order; getOrganismsByIds reads many organisms in one query (security review U4-16).
 *   2026-12-26 — listOrganisms' city and interest filters pass a stored value that is not text
 *     (storage/organism-filter.ts; security review portion 63, F-32d4d91399).
 *   2026-12-26 — updatePendingApproval writes the prompt too, as SQLite does (security review portion 62).
 *   2026-12-26 — listOpenApprovalsOfAccount: the undecided questions of an account, for its data export
 *     (security review portion 59).
 *   2026-12-25 — changeOrganismAgents: agents on and off the agent list under the row's lock (security review
 *     portion 58, coherence C3).
 *   2026-12-25 — updatePendingApproval writes only while the row is what `expect` names (security review
 *     portion 59, F-cb62d9abe3).
 *   2026-12-23 — deleteInvitedMembershipsOf takes sentUpTo (security review portion 37).
 *   2026-12-22 — activateInvitedMembership: an invitation becomes a membership only while it is one.
 *     deleteInvitedMembershipsOf: the named invitations an erased account sent. updateMembership
 *     writes joinedAt and invitedBy, as the SQLite twin does (security review portion 37).
 *   2026-12-22 — deleteOrganism locks the board first and deletes it before its posts, the order every board delete has
 *     (board-threads.ts) (security review portion 32).
 *   2026-12-14 — addOrganismMemberName and removeOrganismMemberName: one name onto or off the member
 *     list (and the admins list) in one statement, so two membership changes at once both stay.
 *     addOrganismOwnerName and removeOrganismOwnerName do the same for the owner list; the removal's
 *     condition refuses one that would leave no owner, also when two run at once.
 *   2026-12-13 — A membership change (create, update, delete, the organism's delete) is handed to
 *     storage/membership-change.ts after the write (federation phase 3, as the SQLite twin).
 *   2026-12-13 — listJoinRequestsOfAccount: the requests an account made, for its data export.
 *   v1.12.0 — 2026-12-11 — changeOrganismAdmins: one name in or out of the admins list in one
 *     statement (secaudit unitreview 2026-12-10, F-b0c9c9fdcd).
 *   v1.11.0 — 2026-11-29 — Organism.joinApps (migration 0139): a JSON array in a TEXT column, read by
 *     storage/join-request-via.ts parseJoinApps.
 *   v1.10.0 — 2026-11-12 — Organism.accessRequests and JoinRequest.via (migration 0129): read and
 *     written; `via` is a JSON object in a TEXT column, read by storage/join-request-via.ts.
 *   v1.9.0 — 2026-11-11 — deleteOrganism also removes the organism's workspace rows and their
 *     revisions, its invitations and its pending approvals, which nothing could reach afterwards.
 *   v1.9.0 — 2026-11-26 — listJoinRequestsForOrgs: join requests for many organisms in one query.
 *   v1.8.0 — 2026-11-09 — organismNames: many organisms' names in one query.
 *   v1.7.0 — 2026-10-16 — deleteOrganism runs in one transaction, lets every statement's error fail
 *     the call, and answers whether the organism row went, as the SQLite twin does (QA audit D4-10, E6-05).
 *   v1.6.0 — 2026-09-29 — deleteOrganism removes the classification audit log of the organism's content.
 *   v1.5.0 — 2026-09-29 — deleteOrganism removes the classification labels of the organism's content.
 *   v1.4.0 — 2026-09-09 — getOrganismReputation deleted: no caller.
 *   v1.3.0 — 2026-07-23 — listOrganisms member-scoped queries return ALL matches (no default 20-item page cap);
 *     fixes an owner's oldest organisms silently dropping out of "My Organisms" past 20 memberships.
 *   v1.2.0 — 2026-07-16 — Memberships carry invitedWorkspaces (jsonb, migration 0006): ws grants chosen at invite time.
 *   v1.1.0 — 2026-07-16 — Add listPendingApprovalsForOrgs batch (Phase 3): pending approvals for many orgs
 *     in one organismId-IN query.
 *   v1.0.0 — 2026-07-15 — Phase 5: organism governance on Postgres+Kysely.
 */
import { jsonText } from '../json-text.js';
import { sql, type Selectable } from 'kysely';
import type {
  ArchiveFilter, JoinRequestRecord, OrganismMembershipRecord, OrganismRecord,
  OrganismReputationRecord, PendingApprovalExpect, PendingApprovalRecord, PendingApprovalUpdate,
} from '../../../interface.js';
import type { JoinRequest, Organism, OrganismMembership, PendingApproval } from '../db-types.js';
import type { PostgresKyselyStorage } from '../index.js';
import { jsonb, dbError } from '../helpers.js';
import { lockBoardDb } from './board-threads.js';
import { parseJoinRequestVia, parseJoinApps, joinAppsWithout } from '../../../join-request-via.js';
import { changedAgentList, type OrganismAgentChange, type OrganismAgentList } from '../../../organism-agent-list.js';
import { membershipChanged } from '../../../membership-change.js';
import { organismSqlPage, sameText } from '../../../organism-filter.js';
import { partyIdentities } from '../../../erased-party.js';
import { withheldForSql } from '../../../withheld-state.js';

const iso = (t: Date | string): string => (t instanceof Date ? t : new Date(t)).toISOString();
const isoOpt = (t: Date | string | null | undefined): string | undefined => (t == null ? undefined : iso(t));

function toOrg(r: Selectable<Organism>): OrganismRecord {
  return {
    id: r.id, name: r.name, description: r.description, type: r.type as OrganismRecord['type'], location: (r.location ?? undefined) as OrganismRecord['location'],
    interests: r.interests ?? [], creatorGhii: r.creatorGhii,
    // Rows written before migration 0038 carry neither column. `creatorGhii` was the only answer the
    // node had then, so it is the honest fallback for both — and for `createdBy` it is the honest
    // answer only where no handover ever happened, which is why the migration backfills rather than
    // leaving the read to guess forever.
    createdBy: r.createdBy ?? r.creatorGhii,
    owners: (r.owners?.length ? r.owners : [r.creatorGhii]),
    admins: r.admins ?? [], members: r.members ?? [], agentGaiis: r.agentGaiis ?? [],
    boardId: r.boardId, joinPolicy: r.joinPolicy as OrganismRecord['joinPolicy'], maxMembers: r.maxMembers,
    visibility: r.visibility as OrganismRecord['visibility'], memberVisibility: (r.memberVisibility ?? undefined) as OrganismRecord['memberVisibility'],
    agentAccess: (r.agentAccess ?? undefined) as OrganismRecord['agentAccess'],
    accessRequests: (r.accessRequests ?? undefined) as OrganismRecord['accessRequests'],
    ...(parseJoinApps(r.joinApps) ? { joinApps: parseJoinApps(r.joinApps) } : {}),
    moderationConfig: r.moderationConfig as OrganismRecord['moderationConfig'], memoryNamespace: r.memoryNamespace,
    semantic: (r.semantic ?? undefined) as OrganismRecord['semantic'], archived: r.archived ? true : undefined,
    archivedAt: isoOpt(r.archivedAt), archivedBy: r.archivedBy ?? undefined, createdAt: iso(r.createdAt), updatedAt: iso(r.updatedAt),
  };
}
/** The owner list in SQL, with the fallback toOrg reads: an empty list counts `creatorGhii` as its one owner. */
function ownersOf() {
  return sql<string[]>`(CASE WHEN cardinality(coalesce(${sql.ref('owners')}, '{}'::text[])) > 0 THEN ${sql.ref('owners')} ELSE ARRAY[${sql.ref('creatorGhii')}]::text[] END)`;
}
function toMember(r: Selectable<OrganismMembership>): OrganismMembershipRecord {
  return {
    id: r.id, organismId: r.organismId, ghii: r.ghii, role: r.role as OrganismMembershipRecord['role'], status: r.status as OrganismMembershipRecord['status'], joinedAt: iso(r.joinedAt), invitedBy: r.invitedBy ?? undefined,
    ...(r.addedDirectly ? { addedDirectly: true } : {}),
    invitedWorkspaces: (r.invitedWorkspaces ?? undefined) as OrganismMembershipRecord['invitedWorkspaces'],
  };
}
function toJoin(r: Selectable<JoinRequest>): JoinRequestRecord {
  const via = parseJoinRequestVia(r.via);
  return { id: r.id, organismId: r.organismId, ghii: r.ghii, message: r.message ?? undefined, status: r.status as JoinRequestRecord['status'], reviewedBy: r.reviewedBy ?? undefined, createdAt: iso(r.createdAt), reviewedAt: isoOpt(r.reviewedAt), ...(via ? { via } : {}) };
}
function toApproval(r: Selectable<PendingApproval>): PendingApprovalRecord {
  return {
    id: r.id, organismId: r.organismId, flowGateId: r.flowGateId ?? undefined, stageId: r.stageId ?? undefined,
    actor: r.actor, action: r.action, arguments: (r.arguments ?? undefined) as PendingApprovalRecord['arguments'], risk: r.risk as PendingApprovalRecord['risk'],
    approverRole: r.approverRole as PendingApprovalRecord['approverRole'], prompt: r.prompt ?? undefined, status: r.status as PendingApprovalRecord['status'],
    decidedBy: r.decidedBy ?? undefined, decidedAt: isoOpt(r.decidedAt), resolutionNote: r.resolutionNote ?? undefined,
    deadline: isoOpt(r.deadline), createdAt: iso(r.createdAt), updatedAt: iso(r.updatedAt),
  };
}

export const organismMethods = {
  async createOrganism(this: PostgresKyselyStorage, r: OrganismRecord): Promise<OrganismRecord> {
    await this.db.insertInto('Organism').values({
      id: r.id, name: r.name, description: r.description, type: r.type, location: jsonb(r.location ?? null), interests: r.interests,
      creatorGhii: r.creatorGhii, createdBy: r.createdBy ?? r.creatorGhii,
      owners: r.owners?.length ? r.owners : [r.creatorGhii],
      admins: r.admins, members: r.members, agentGaiis: r.agentGaiis, boardId: r.boardId,
      joinPolicy: r.joinPolicy, maxMembers: r.maxMembers, visibility: r.visibility, memberVisibility: r.memberVisibility ?? null,
      agentAccess: r.agentAccess ?? null,
      accessRequests: r.accessRequests ?? null,
      joinApps: r.joinApps?.length ? jsonText(r.joinApps) : null,
      moderationConfig: jsonb(r.moderationConfig), memoryNamespace: r.memoryNamespace, semantic: jsonb(r.semantic ?? null),
      archived: r.archived ?? false, archivedAt: r.archivedAt ? new Date(r.archivedAt) : null, archivedBy: r.archivedBy ?? null,
      createdAt: new Date(r.createdAt), updatedAt: new Date(r.updatedAt ?? r.createdAt),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any).execute();
    return r;
  },
  async getOrganism(this: PostgresKyselyStorage, id: string): Promise<OrganismRecord | null> {
    const r = await this.db.selectFrom('Organism').selectAll().where('id', '=', id).executeTakeFirst();
    return r ? toOrg(r) : null;
  },
  async getOrganismsByIds(this: PostgresKyselyStorage, ids: readonly string[]): Promise<OrganismRecord[]> {
    if (ids.length === 0) return [];
    return (await this.db.selectFrom('Organism').selectAll().where('id', 'in', [...ids]).execute()).map(toOrg);
  },
  async organismNames(this: PostgresKyselyStorage, ids: readonly string[]): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    if (ids.length === 0) return out;
    const rows = await this.db.selectFrom('Organism').select(['id', 'name']).where('id', 'in', [...ids]).execute();
    for (const r of rows) out[r.id] = r.name;
    return out;
  },
  async listOrganisms(this: PostgresKyselyStorage, opts?: { leaveOutWithheld?: boolean; type?: string; city?: string; interest?: string; visibility?: string; member?: string; page?: number; perPage?: number; archived?: ArchiveFilter }): Promise<OrganismRecord[]> {
    // A member-scoped query is naturally bounded (an owner belongs to a finite set of organisms), so it
    // must return ALL matches by default — never silently truncate to a page, which would drop the owner's
    // oldest organisms out of their "My Organisms" list once they belong to more than a page. Only
    // browse/discovery queries (no member filter) page-cap by default.
    const page = opts?.page ?? 1, perPage = opts?.perPage ?? (opts?.member ? Number.MAX_SAFE_INTEGER : 20);
    let q = this.db.selectFrom('Organism').selectAll();
    if (opts?.type) q = q.where('type', '=', opts.type);
    if (opts?.visibility) q = q.where('visibility', '=', opts.visibility);
    if (opts?.archived === 'exclude') q = q.where('archived', '=', false);
    else if (opts?.archived === 'only') q = q.where('archived', '=', true);
    if (opts?.leaveOutWithheld) {
      const { accounts, ids } = withheldForSql('organism');
      // One owner whose account is open keeps it: the rule of services/place/withheld.ts organismWithheld.
      if (accounts.length) q = q.where(sql<boolean>`NOT (${ownersOf()} <@ ${accounts}::text[])`);
      if (ids.length) q = q.where(sql<boolean>`"id" <> ALL(${ids}::text[])`);
    }
    // Organisms made at the same moment keep one order, so no page repeats a row and none is left out.
    q = q.orderBy('createdAt', 'desc').orderBy('id');
    const sqlPage = organismSqlPage(opts, page, perPage);
    if (sqlPage) return (await q.limit(sqlPage.limit).offset(sqlPage.offset).execute()).map(toOrg);
    let results = (await q.execute()).map(toOrg);
    if (opts?.city) results = results.filter(o => sameText(o.location?.city, opts.city!));
    if (opts?.interest) results = results.filter(o => o.interests.some(i => sameText(i, opts.interest!)));
    if (opts?.member) results = results.filter(o => o.members.includes(opts.member!));
    return results.slice((page - 1) * perPage, (page - 1) * perPage + perPage);
  },
  async updateOrganism(this: PostgresKyselyStorage, id: string, updates: Partial<OrganismRecord>): Promise<OrganismRecord | null> {
    try {
      const data: Record<string, unknown> = { ...updates };
      delete data.id;
      if ('location' in data) data.location = jsonb(data.location ?? null);
      if ('moderationConfig' in data) data.moderationConfig = jsonb(data.moderationConfig);
      if ('semantic' in data) data.semantic = jsonb(data.semantic ?? null);
      if ('joinApps' in data) data.joinApps = Array.isArray(data.joinApps) && data.joinApps.length ? jsonText(data.joinApps) : null;
      if (typeof data.createdAt === 'string') data.createdAt = new Date(data.createdAt);
      if (typeof data.updatedAt === 'string') data.updatedAt = new Date(data.updatedAt);
      if (typeof data.archivedAt === 'string') data.archivedAt = new Date(data.archivedAt);
      const rows = await this.db.updateTable('Organism').set(data as never).where('id', '=', id).returningAll().execute();
      return rows[0] ? toOrg(rows[0]) : null;
    } catch (err) { throw dbError('updateOrganism', err); }
  },
  /** @see OrganismRepository.organismJoinApps */
  async organismJoinApps(this: PostgresKyselyStorage): Promise<string[]> {
    const rows = await this.db.selectFrom('Organism').select('joinApps').where('joinApps', 'is not', null).execute();
    return [...new Set(rows.flatMap(r => parseJoinApps(r.joinApps) ?? []))];
  },
  /** @see OrganismRepository.changeOrganismJoinApp */
  async changeOrganismJoinApp(this: PostgresKyselyStorage, from: string, to: string | null): Promise<number> {
    return this.transaction(async () => {
      // The rows are locked for the read, in one order, so a list changed meanwhile is not put back.
      const rows = await this.db.selectFrom('Organism').select(['id', 'joinApps']).where('joinApps', 'is not', null)
        .orderBy('id').forNoKeyUpdate().execute();
      let changed = 0;
      for (const r of rows) {
        const next = joinAppsWithout(r.joinApps, from, to);
        if (next === undefined) continue;
        await this.db.updateTable('Organism').set({ joinApps: next, updatedAt: new Date() }).where('id', '=', r.id).execute();
        changed++;
      }
      return changed;
    });
  },
  /**
   * Add or remove one name in the organism's admins list in ONE statement, so two changes at the same
   * moment both land. A read, a change and a write of the whole list let the later write put back the
   * list it had read, and a demoted admin stayed on it (secaudit unitreview 2026-12-10, F-b0c9c9fdcd).
   * Answers the list after the change, null when there is no such organism.
   */
  async changeOrganismAdmins(this: PostgresKyselyStorage, id: string, change: { add?: string; remove?: string }): Promise<string[] | null> {
    try {
      let list = sql<string[]>`coalesce(admins, '{}'::text[])`;
      if (change.remove !== undefined) list = sql<string[]>`array_remove(${list}, ${change.remove}::text)`;
      if (change.add !== undefined) list = sql<string[]>`array_append(array_remove(${list}, ${change.add}::text), ${change.add}::text)`;
      const rows = await this.db.updateTable('Organism').set({ admins: list, updatedAt: new Date() } as never)
        .where('id', '=', id).returning('admins').execute();
      return rows[0] ? (rows[0].admins ?? []) : null;
    } catch (err) { throw dbError('changeOrganismAdmins', err); }
  },
  /** @see OrganismRepository.changeOrganismAgents */
  async changeOrganismAgents(this: PostgresKyselyStorage, id: string, change: OrganismAgentChange): Promise<OrganismAgentList | null> {
    // The row is locked for the read, so a second change waits and starts from what this one wrote.
    return this.transaction(async () => {
      const row = await this.db.selectFrom('Organism').select('agentGaiis').where('id', '=', id).forNoKeyUpdate().executeTakeFirst();
      if (!row) return null;
      const before = row.agentGaiis ?? [];
      const next = changedAgentList(before, change);
      if (next.removed.length || next.agentGaiis.length !== before.length) {
        await this.db.updateTable('Organism').set({ agentGaiis: next.agentGaiis, updatedAt: new Date() }).where('id', '=', id).execute();
      }
      return next;
    });
  },
  /**
   * One name onto the member list (and, with `admin`, onto the admins list) in ONE statement. Each
   * writer of the member list wrote the whole list from the organism it had read earlier, so of two
   * changes at the same moment the later one put back the list it had read and the other was lost.
   * The statement reads the lists as they are when it runs. A name already there stays in place, and
   * `updatedAt` moves only when a list changed. Null when there is no such organism.
   */
  async addOrganismMemberName(this: PostgresKyselyStorage, id: string, name: string, opts?: { admin?: boolean }): Promise<OrganismRecord | null> {
    try {
      const has = (col: 'members' | 'admins') => sql<boolean>`(${name}::text = ANY(coalesce(${sql.ref(col)}, '{}'::text[])))`;
      const added = (col: 'members' | 'admins') =>
        sql<string[]>`CASE WHEN ${has(col)} THEN ${sql.ref(col)} ELSE array_append(coalesce(${sql.ref(col)}, '{}'::text[]), ${name}::text) END`;
      const changed = opts?.admin ? sql<boolean>`(NOT ${has('members')} OR NOT ${has('admins')})` : sql<boolean>`(NOT ${has('members')})`;
      const set: Record<string, unknown> = {
        members: added('members'),
        updatedAt: sql`CASE WHEN ${changed} THEN ${new Date()} ELSE ${sql.ref('updatedAt')} END`,
      };
      if (opts?.admin) set.admins = added('admins');
      const rows = await this.db.updateTable('Organism').set(set as never).where('id', '=', id).returningAll().execute();
      return rows[0] ? toOrg(rows[0]) : null;
    } catch (err) { throw dbError('addOrganismMemberName', err); }
  },
  /**
   * One name off the member list and the admins list in ONE statement, for the reason
   * addOrganismMemberName gives. A name on neither list changes nothing, `updatedAt` included.
   * Null when there is no such organism.
   */
  async removeOrganismMemberName(this: PostgresKyselyStorage, id: string, name: string): Promise<OrganismRecord | null> {
    try {
      const has = (col: 'members' | 'admins') => sql<boolean>`(${name}::text = ANY(coalesce(${sql.ref(col)}, '{}'::text[])))`;
      const rows = await this.db.updateTable('Organism').set({
        members: sql<string[]>`array_remove(coalesce(${sql.ref('members')}, '{}'::text[]), ${name}::text)`,
        admins: sql<string[]>`array_remove(coalesce(${sql.ref('admins')}, '{}'::text[]), ${name}::text)`,
        updatedAt: sql`CASE WHEN ${has('members')} OR ${has('admins')} THEN ${new Date()} ELSE ${sql.ref('updatedAt')} END`,
      } as never).where('id', '=', id).returningAll().execute();
      return rows[0] ? toOrg(rows[0]) : null;
    } catch (err) { throw dbError('removeOrganismMemberName', err); }
  },
  /**
   * One name onto the owner list in ONE statement, onto the member list (unless `member` is false)
   * and off the admins list in the same statement, for the reason addOrganismMemberName gives. An
   * empty owner list counts `creatorGhii` as its one owner. `updatedAt` moves only when a list
   * changed. Null when there is no such organism.
   */
  async addOrganismOwnerName(this: PostgresKyselyStorage, id: string, name: string, opts?: { member?: boolean }): Promise<OrganismRecord | null> {
    try {
      const seat = opts?.member !== false;
      const owners = ownersOf();
      const isOwner = sql<boolean>`(${name}::text = ANY(${owners}))`;
      const isMember = sql<boolean>`(${name}::text = ANY(coalesce(${sql.ref('members')}, '{}'::text[])))`;
      const isAdmin = sql<boolean>`(${name}::text = ANY(coalesce(${sql.ref('admins')}, '{}'::text[])))`;
      const changed = seat ? sql<boolean>`(NOT ${isOwner} OR NOT ${isMember} OR ${isAdmin})` : sql<boolean>`(NOT ${isOwner} OR ${isAdmin})`;
      const set: Record<string, unknown> = {
        owners: sql<string[]>`CASE WHEN ${isOwner} THEN ${owners} ELSE array_append(${owners}, ${name}::text) END`,
        admins: sql<string[]>`array_remove(coalesce(${sql.ref('admins')}, '{}'::text[]), ${name}::text)`,
        updatedAt: sql`CASE WHEN ${changed} THEN ${new Date()} ELSE ${sql.ref('updatedAt')} END`,
      };
      if (seat) set.members = sql<string[]>`CASE WHEN ${isMember} THEN ${sql.ref('members')} ELSE array_append(coalesce(${sql.ref('members')}, '{}'::text[]), ${name}::text) END`;
      const rows = await this.db.updateTable('Organism').set(set as never).where('id', '=', id).returningAll().execute();
      return rows[0] ? toOrg(rows[0]) : null;
    } catch (err) { throw dbError('addOrganismOwnerName', err); }
  },
  /**
   * One name off the owner list in ONE statement whose condition holds the last-owner rule: the row
   * changes only while the name is an owner and another owner remains. A second removal at the same
   * moment waits for the first one's row lock and then reads the row the first one wrote, so of two
   * removals that would together leave no owner, the second changes nothing. `creatorGhii` follows
   * the first remaining owner; `keepAsAdmin` seats the name as an admin in the same statement. When
   * nothing changed, the answer is the organism as it is. Null when there is no such organism.
   */
  async removeOrganismOwnerName(this: PostgresKyselyStorage, id: string, name: string, opts?: { keepAsAdmin?: boolean }): Promise<OrganismRecord | null> {
    try {
      const owners = ownersOf();
      const rest = sql<string[]>`array_remove(${owners}, ${name}::text)`;
      const set: Record<string, unknown> = {
        owners: rest,
        creatorGhii: sql<string>`(${rest})[1]`,
        updatedAt: new Date(),
      };
      if (opts?.keepAsAdmin) {
        set.admins = sql<string[]>`array_append(array_remove(coalesce(${sql.ref('admins')}, '{}'::text[]), ${name}::text), ${name}::text)`;
      }
      const rows = await this.db.updateTable('Organism').set(set as never).where('id', '=', id)
        .where(sql<boolean>`${name}::text = ANY(${owners})`)
        .where(sql<boolean>`cardinality(${rest}) > 0`)
        .returningAll().execute();
      if (rows[0]) return toOrg(rows[0]);
      const row = await this.db.selectFrom('Organism').selectAll().where('id', '=', id).executeTakeFirst();
      return row ? toOrg(row) : null;
    } catch (err) { throw dbError('removeOrganismOwnerName', err); }
  },
  /**
   * The whole cascade in ONE transaction, with no step allowed to fail on its own, and true only when
   * the organism row went: the same outcome as the SQLite twin. It was a read and twelve separate
   * statements, four of which only warned when they failed, and it answered true whatever happened,
   * so a failure in the middle left an organism without members, or a board and its posts behind an
   * organism reported deleted (QA audit D4-10, E6-05).
   */
  async deleteOrganism(this: PostgresKyselyStorage, id: string): Promise<boolean> {
    // The members whose membership ends with the organism, told after the delete (membership-change.ts).
    const members = (await this.db.selectFrom('OrganismMembership').select('ghii').where('organismId', '=', id).execute()).map(m => m.ghii);
    const deleted = await this.transaction(async () => {
      const org = await this.db.selectFrom('Organism').select('boardId').where('id', '=', id).executeTakeFirst();
      // The board first: an account erasure holds its boards before it changes a membership.
      if (org?.boardId) await lockBoardDb(this.db, org.boardId);
      await this.db.deleteFrom('OrganismMembership').where('organismId', '=', id).execute();
      await this.db.deleteFrom('JoinRequest').where('organismId', '=', id).execute();
      await this.db.deleteFrom('OrganismReputation').where('organismId', '=', id).execute();
      if (org) {
        if (org.boardId) {
          await this.db.deleteFrom('Board').where('boardId', '=', org.boardId).execute();
          await this.db.deleteFrom('BoardPost').where('boardId', '=', org.boardId).execute();
          await this.db.deleteFrom('BoardSubscription').where('boardId', '=', org.boardId).execute();
        }
        // The organism's content under its key namespace, across every owner (as the SQLite twin).
        const orgKey = `organism.${id}`;
        for (const tbl of ['Memory', 'MemoryVersion'] as const) {
          await this.db.deleteFrom(tbl).where(eb => eb.or([eb('key', '=', orgKey), eb('key', 'like', `${orgKey}.%`)])).execute();
        }
        await this.db.deleteFrom('SchemaLock').where(eb => eb.or([eb('keyPattern', '=', orgKey), eb('keyPattern', 'like', `${orgKey}.%`)])).execute();
      }
      // The classification labels on the organism's content go with it (TARGET-082).
      await this.db.deleteFrom('ContentLabel').where('scope', '=', `organism:${id}`).execute();
      // So does the classification audit log of that content (TARGET-082 V4).
      await this.db.deleteFrom('ClassificationAudit').where('scope', '=', `organism:${id}`).execute();
      // The rows of its workspaces' row spaces and their kept revisions, its invitations (each holds
      // the invitee's email) and its pending approvals, which nothing could reach once the organism
      // is gone (as the SQLite twin). Finance and OutboundMessage keep their organismId on purpose.
      await this.db.deleteFrom('WorkspaceRow').where('organismId', '=', id).execute();
      await this.db.deleteFrom('WorkspaceRowRevision').where('organismId', '=', id).execute();
      await this.db.deleteFrom('Invitation').where('organismId', '=', id).execute();
      await this.db.deleteFrom('PendingApproval').where('organismId', '=', id).execute();
      const res = await this.db.deleteFrom('Organism').where('id', '=', id).executeTakeFirst();
      return Number(res.numDeletedRows ?? 0) > 0;
    }, { againOnDeadlock: true });
    for (const ghii of members) membershipChanged(this, ghii);
    return deleted;
  },

  async createMembership(this: PostgresKyselyStorage, r: OrganismMembershipRecord): Promise<OrganismMembershipRecord> {
    await this.db.insertInto('OrganismMembership').values({ id: r.id, organismId: r.organismId, ghii: r.ghii, role: r.role, status: r.status, joinedAt: new Date(r.joinedAt), invitedBy: r.invitedBy ?? null, addedDirectly: r.addedDirectly || null, invitedWorkspaces: jsonb(r.invitedWorkspaces?.length ? r.invitedWorkspaces : null) as never }).execute();
    membershipChanged(this, r.ghii);
    return r;
  },
  async getMembership(this: PostgresKyselyStorage, organismId: string, ghii: string): Promise<OrganismMembershipRecord | null> {
    const r = await this.db.selectFrom('OrganismMembership').selectAll().where('organismId', '=', organismId).where('ghii', '=', ghii).executeTakeFirst();
    return r ? toMember(r) : null;
  },
  async listMembers(this: PostgresKyselyStorage, organismId: string, opts?: { role?: string; status?: string }): Promise<OrganismMembershipRecord[]> {
    let q = this.db.selectFrom('OrganismMembership').selectAll().where('organismId', '=', organismId);
    if (opts?.role) q = q.where('role', '=', opts.role);
    if (opts?.status) q = q.where('status', '=', opts.status);
    return (await q.orderBy('joinedAt').orderBy('id').execute()).map(toMember);
  },
  async listMembershipsByGhii(this: PostgresKyselyStorage, ghii: string): Promise<OrganismMembershipRecord[]> {
    return (await this.db.selectFrom('OrganismMembership').selectAll().where('ghii', '=', ghii).orderBy('joinedAt').orderBy('id').execute()).map(toMember);
  },
  async updateMembership(this: PostgresKyselyStorage, id: string, updates: Partial<OrganismMembershipRecord>): Promise<OrganismMembershipRecord | null> {
    const data: Record<string, unknown> = {};
    if (updates.role) data.role = updates.role;
    if (updates.status) data.status = updates.status;
    if (updates.joinedAt) data.joinedAt = new Date(updates.joinedAt);
    if (updates.invitedBy) data.invitedBy = updates.invitedBy;
    if ('addedDirectly' in updates) data.addedDirectly = updates.addedDirectly || null;
    if ('invitedWorkspaces' in updates) data.invitedWorkspaces = jsonb(updates.invitedWorkspaces?.length ? updates.invitedWorkspaces : null);
    if (Object.keys(data).length === 0) { const r = await this.db.selectFrom('OrganismMembership').selectAll().where('id', '=', id).executeTakeFirst(); return r ? toMember(r) : null; }
    const rows = await this.db.updateTable('OrganismMembership').set(data as never).where('id', '=', id).returningAll().execute();
    if (rows[0]) membershipChanged(this, rows[0].ghii);
    return rows[0] ? toMember(rows[0]) : null;
  },
  async activateInvitedMembership(this: PostgresKyselyStorage, id: string, to: { joinedAt: string; role: OrganismMembershipRecord['role']; invitedBy?: string; addedDirectly?: boolean }): Promise<OrganismMembershipRecord | null> {
    const rows = await this.db.updateTable('OrganismMembership')
      .set({ status: 'active', joinedAt: new Date(to.joinedAt), role: to.role, invitedWorkspaces: null, addedDirectly: to.addedDirectly || null, ...(to.invitedBy ? { invitedBy: to.invitedBy } : {}) })
      .where('id', '=', id).where('status', '=', 'invited').returningAll().execute();
    if (rows[0]) membershipChanged(this, rows[0].ghii);
    return rows[0] ? toMember(rows[0]) : null;
  },
  async deleteInvitedMembershipsOf(this: PostgresKyselyStorage, inviters: string[], sentUpTo?: string): Promise<OrganismMembershipRecord[]> {
    if (inviters.length === 0) return [];
    const rows = await this.db.deleteFrom('OrganismMembership').where('status', '=', 'invited').where('invitedBy', 'in', inviters)
      .$if(!!sentUpTo, q => q.where('joinedAt', '<=', new Date(sentUpTo!))).returningAll().execute();
    for (const row of rows) membershipChanged(this, row.ghii);
    return rows.map(toMember);
  },
  async deleteMembership(this: PostgresKyselyStorage, id: string): Promise<boolean> {
    const rows = await this.db.deleteFrom('OrganismMembership').where('id', '=', id).returning('ghii').execute();
    for (const row of rows) membershipChanged(this, row.ghii);
    return rows.length > 0;
  },

  async createJoinRequest(this: PostgresKyselyStorage, r: JoinRequestRecord): Promise<JoinRequestRecord> {
    await this.db.insertInto('JoinRequest').values({ id: r.id, organismId: r.organismId, ghii: r.ghii, message: r.message ?? null, status: r.status, reviewedBy: r.reviewedBy ?? null, createdAt: new Date(r.createdAt), reviewedAt: r.reviewedAt ? new Date(r.reviewedAt) : null, via: r.via ? jsonText(r.via) : null }).execute();
    return r;
  },
  async getJoinRequest(this: PostgresKyselyStorage, id: string): Promise<JoinRequestRecord | null> {
    const r = await this.db.selectFrom('JoinRequest').selectAll().where('id', '=', id).executeTakeFirst();
    return r ? toJoin(r) : null;
  },
  async listJoinRequests(this: PostgresKyselyStorage, organismId: string, opts?: { status?: string }): Promise<JoinRequestRecord[]> {
    let q = this.db.selectFrom('JoinRequest').selectAll().where('organismId', '=', organismId);
    if (opts?.status) q = q.where('status', '=', opts.status);
    return (await q.orderBy('createdAt').orderBy('id').execute()).map(toJoin);
  },
  async listJoinRequestsForOrgs(this: PostgresKyselyStorage, organismIds: string[], opts: { status?: string; limit: number }): Promise<Record<string, JoinRequestRecord[]>> {
    if (organismIds.length === 0) return {};
    let q = this.db.selectFrom('JoinRequest').selectAll().where('organismId', 'in', organismIds);
    if (opts.status) q = q.where('status', '=', opts.status);
    const out: Record<string, JoinRequestRecord[]> = {};
    for (const r of await q.orderBy('createdAt', 'asc').limit(Math.max(1, Math.trunc(opts.limit))).execute()) (out[r.organismId] ??= []).push(toJoin(r));
    return out;
  },
  async updateJoinRequest(this: PostgresKyselyStorage, id: string, updates: Partial<JoinRequestRecord>): Promise<JoinRequestRecord | null> {
    const data: Record<string, unknown> = {};
    if (updates.status) data.status = updates.status;
    if (updates.reviewedBy) data.reviewedBy = updates.reviewedBy;
    if (updates.reviewedAt) data.reviewedAt = new Date(updates.reviewedAt);
    const rows = await this.db.updateTable('JoinRequest').set(data as never).where('id', '=', id).returningAll().execute();
    return rows[0] ? toJoin(rows[0]) : null;
  },

  async eraseJoinRequestsOfAccount(this: PostgresKyselyStorage, spellings: readonly string[]): Promise<number> {
    if (spellings.length === 0) return 0;
    await this.db.updateTable('JoinRequest').set({ reviewedBy: null }).where('reviewedBy', 'in', [...spellings]).execute();
    const r = await this.db.deleteFrom('JoinRequest').where('ghii', 'in', [...spellings]).executeTakeFirst();
    return Number(r.numDeletedRows ?? 0);
  },
  async listJoinRequestsOfAccount(this: PostgresKyselyStorage, spellings: readonly string[], page: { limit: number; offset?: number }): Promise<JoinRequestRecord[]> {
    if (spellings.length === 0) return [];
    return (await this.db.selectFrom('JoinRequest').selectAll().where('ghii', 'in', [...spellings])
      .orderBy('createdAt', 'asc').orderBy('id', 'asc')
      .limit(Math.min(Math.max(page.limit, 1), 1000)).offset(Math.max(page.offset ?? 0, 0)).execute()).map(toJoin);
  },

  async setOrganismReputation(this: PostgresKyselyStorage, r: OrganismReputationRecord): Promise<OrganismReputationRecord> {
    const shared = { score: r.score, breakdown: jsonb(r.breakdown), calculatedAt: new Date(r.calculatedAt) };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await this.db.insertInto('OrganismReputation').values({ organismId: r.organismId, ...shared } as any)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .onConflict(oc => oc.column('organismId').doUpdateSet(shared as any)).execute();
    return r;
  },
  async createPendingApproval(this: PostgresKyselyStorage, r: PendingApprovalRecord): Promise<PendingApprovalRecord> {
    await this.db.insertInto('PendingApproval').values({
      id: r.id, organismId: r.organismId, flowGateId: r.flowGateId ?? null, stageId: r.stageId ?? null, actor: r.actor, action: r.action,
      arguments: jsonb(r.arguments ?? null), risk: r.risk, approverRole: r.approverRole, prompt: r.prompt ?? null, status: r.status,
      decidedBy: r.decidedBy ?? null, decidedAt: r.decidedAt ? new Date(r.decidedAt) : null, resolutionNote: r.resolutionNote ?? null,
      deadline: r.deadline ? new Date(r.deadline) : null, createdAt: new Date(r.createdAt), updatedAt: new Date(r.updatedAt),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any).execute();
    return r;
  },
  async getPendingApproval(this: PostgresKyselyStorage, id: string): Promise<PendingApprovalRecord | null> {
    const r = await this.db.selectFrom('PendingApproval').selectAll().where('id', '=', id).executeTakeFirst();
    return r ? toApproval(r) : null;
  },
  async listPendingApprovals(this: PostgresKyselyStorage, organismId: string, opts?: { status?: string }): Promise<PendingApprovalRecord[]> {
    let q = this.db.selectFrom('PendingApproval').selectAll().where('organismId', '=', organismId);
    if (opts?.status) q = q.where('status', '=', opts.status);
    return (await q.orderBy('createdAt', 'desc').execute()).map(toApproval);
  },
  // BULK (Phase 3) — pending approvals for MANY organisms in ONE `organismId IN (…)` query, grouped by org.
  async listPendingApprovalsForOrgs(this: PostgresKyselyStorage, organismIds: string[], opts?: { status?: string }): Promise<Record<string, PendingApprovalRecord[]>> {
    if (organismIds.length === 0) return {};
    let q = this.db.selectFrom('PendingApproval').selectAll().where('organismId', 'in', organismIds);
    if (opts?.status) q = q.where('status', '=', opts.status);
    const out: Record<string, PendingApprovalRecord[]> = {};
    for (const r of await q.orderBy('createdAt', 'desc').execute()) (out[r.organismId] ??= []).push(toApproval(r));
    return out;
  },
  async listOpenApprovalsOfAccount(this: PostgresKyselyStorage, account: { name: string; ghiis: string[] }, page: { limit: number; offset?: number }): Promise<PendingApprovalRecord[]> {
    const { exact, suffixPatterns } = partyIdentities(account.name, account.ghiis);
    return (await this.db.selectFrom('PendingApproval').selectAll().where('status', '=', 'pending')
      .where(sql<boolean>`("actor" = ANY(${exact}::text[]) OR "actor" LIKE ANY(${suffixPatterns}::text[]))`)
      .orderBy('createdAt', 'asc').orderBy('id', 'asc')
      .limit(Math.min(Math.max(page.limit, 1), 1000)).offset(Math.max(page.offset ?? 0, 0)).execute()).map(toApproval);
  },
  async updatePendingApproval(this: PostgresKyselyStorage, id: string, updates: PendingApprovalUpdate, expect?: PendingApprovalExpect): Promise<PendingApprovalRecord | null> {
    const data: Record<string, unknown> = {};
    if (updates.status !== undefined) data.status = updates.status;
    if (updates.decidedBy !== undefined) data.decidedBy = updates.decidedBy;
    if (updates.decidedAt !== undefined) data.decidedAt = updates.decidedAt ? new Date(updates.decidedAt) : null;
    if (updates.resolutionNote !== undefined) data.resolutionNote = updates.resolutionNote;
    if (updates.arguments !== undefined) data.arguments = jsonb(updates.arguments ?? null);
    if (updates.prompt !== undefined) data.prompt = updates.prompt;
    if (updates.deadline !== undefined) data.deadline = updates.deadline ? new Date(updates.deadline) : null;
    data.updatedAt = updates.updatedAt ? new Date(updates.updatedAt) : new Date();
    let q = this.db.updateTable('PendingApproval').set(data as never).where('id', '=', id);
    // Tested in the UPDATE: a second writer waits for the row and then finds what the first one stored.
    if (expect?.status !== undefined) q = q.where('status', '=', expect.status);
    // An approval filed without arguments holds SQL NULL, one written back without them JSON null.
    if (expect && 'arguments' in expect) q = q.where(sql<boolean>`COALESCE("arguments", 'null'::jsonb) = ${jsonb(expect.arguments ?? null)}`);
    const rows = await q.returningAll().execute();
    return rows[0] ? toApproval(rows[0]) : null;
  },
  async listOverduePendingApprovals(this: PostgresKyselyStorage, nowIso: string): Promise<PendingApprovalRecord[]> {
    const rows = await this.db.selectFrom('PendingApproval').selectAll().where('status', '=', 'pending')
      .where('deadline', 'is not', null).where('deadline', '<', new Date(nowIso)).orderBy('createdAt').orderBy('id').execute();
    return rows.map(toApproval);
  },
};

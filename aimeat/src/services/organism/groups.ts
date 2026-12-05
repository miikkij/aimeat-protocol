/**
 * @file src/services/organism/groups.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The groups of an organism: a named set of its members ("Finance supervisors"). A role
 *   and an organisation unit are both just names of groups. A step of a workspace workflow may name a
 *   group as the doer of a question (services/workflow/team-groups.ts).
 *
 *   STORAGE. One organism meta record, `organism.{id}.meta.groups`, value `{ groups: [...] }`. Like
 *   the organism's other meta records, each creator or admin who saves writes their own copy, and the
 *   copy that counts is the newest one whose writer is a creator or admin now
 *   (record-helpers.ts readOrganismMetaValue). A save reads that copy, changes it and writes the
 *   caller's own copy on its version (record-cas.ts updateRecord).
 *
 *   WHO MAY. Every active member of the organism (or an agent of one) reads the groups; the creator
 *   or an admin saves and deletes one, in person or through an agent holding organism:write (the
 *   route and the MCP tool ask the word). A visitor from another node is no member here. Only an
 *   active member is put in a group, and a member who leaves or is banned stops counting without a
 *   write: every read answers the members who are active now.
 *
 *   GET, PUT and DELETE /v1/organisms/:id/groups[/:groupId] (routes/organisms/groups.ts) and the MCP
 *   tools aimeat_organism_groups, aimeat_organism_group_save and aimeat_organism_group_delete
 *   (mcp/organism-groups.ts) call these functions.
 * @structure OrganismGroup · GROUPS_MAX · GROUP_MEMBERS_MAX · readGroupsNow · findGroupNow · groupMembersNow ·
 *   listOrganismGroups · saveOrganismGroup · deleteOrganismGroup
 * @usage const out = await saveOrganismGroup({ storage, config }, caller, orgId, groupId, req.body);
 * @version-history
 *   v1.0.0 -- 2026-12-05 -- Initial.
 */
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import type { CallerContext } from '../caller-context.js';
import { readOrganismMetaValue } from './record-helpers.js';
import { memberRoleOf } from '../workspace/share.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';
import { GROUP_ID_RE } from '../../models/workflow-doer.js';
import { localAccountName } from '../../utils/gaii.js';

type Deps = { storage: Storage; config: AimeatConfig };

export interface OrganismGroup {
  id: string;
  name: string;
  description?: string;
  /** Account names of members of the organism. A read answers only those who are active now. */
  members: string[];
  updatedAt: string;
  /** The account name of the creator or admin who saved it last. */
  updatedBy: string;
}

export type GroupRefusal = { ok: false; status: number; code: string; message: string; details?: Record<string, unknown> };
export type GroupResult<T> = { ok: true; data: T } | GroupRefusal;

export const GROUPS_MAX = 200;
export const GROUP_MEMBERS_MAX = 500;
const NAME_MAX = 120;
const DESCRIPTION_MAX = 1000;
const ACCOUNT_RE = /^[a-z0-9][a-z0-9_.-]{0,99}$/i;
const META_REL = 'meta.groups';

const refuse = (status: number, code: string, message: string, details?: Record<string, unknown>): GroupRefusal =>
  ({ ok: false, status, code, message, ...(details ? { details } : {}) });

const keyOf = (orgId: string): string => `organism.${orgId}.${META_REL}`;

/** The groups as stored: a list of well-formed entries; anything else in the record is dropped. */
function parseGroups(v: unknown): OrganismGroup[] {
  const list = (v as { groups?: unknown } | null)?.groups;
  if (!Array.isArray(list)) return [];
  return list.filter((g): g is OrganismGroup => !!g && typeof g === 'object'
    && typeof (g as OrganismGroup).id === 'string' && typeof (g as OrganismGroup).name === 'string'
    && Array.isArray((g as OrganismGroup).members));
}

/** The groups of the copy that counts, as stored (members not yet narrowed to the active ones). */
async function readStoredGroups(storage: Storage, orgId: string): Promise<OrganismGroup[]> {
  return parseGroups(await readOrganismMetaValue(storage, orgId, META_REL));
}

/** The account names of the organism's active members. */
async function activeMembers(storage: Storage, orgId: string): Promise<Set<string>> {
  const rows = await storage.listMembers(orgId, { status: 'active' });
  // The account name, as getMembership takes it; an identity of another node stays whole and so
  // never matches a local account name.
  return new Set(rows.map(m => localAccountName(m.ghii)).filter(Boolean));
}

/** Every group of the organism, each with the members who are active members now. */
export async function readGroupsNow(storage: Storage, orgId: string): Promise<OrganismGroup[]> {
  const groups = await readStoredGroups(storage, orgId);
  if (groups.length === 0) return [];
  const active = await activeMembers(storage, orgId);
  return groups.map(g => ({ ...g, members: g.members.filter(m => active.has(m)) }));
}

/** One group with its active members now, or null when the organism has no such group. */
export async function findGroupNow(storage: Storage, orgId: string, groupId: string): Promise<OrganismGroup | null> {
  return (await readGroupsNow(storage, orgId)).find(g => g.id === groupId) ?? null;
}

/** The account names of a group's members who are active members of the organism now; [] for no such group. */
export async function groupMembersNow(storage: Storage, orgId: string, groupId: string): Promise<string[]> {
  return (await findGroupNow(storage, orgId, groupId))?.members ?? [];
}

/** The caller's role in the organism, or the refusal the other organism routes give. */
async function standing(storage: Storage, who: CallerContext, orgId: string): Promise<{ ok: true; role: string } | GroupRefusal> {
  if (who.visitor) return refuse(403, 'ACCESS_DENIED', 'A session from another node is not a member of this organism.');
  const organism = await storage.getOrganism(orgId);
  if (!organism) return refuse(404, 'NOT_FOUND', 'Organism not found');
  const role = await memberRoleOf(storage, organism, orgId, { sub: who.auth.sub, owner: who.owner });
  if (!role) return refuse(403, 'ACCESS_DENIED', 'Not an active member of this organism');
  return { ok: true, role };
}

const managerOnly = (): GroupRefusal =>
  refuse(403, 'ACCESS_DENIED', 'The groups of an organism are saved and deleted by its creator or an admin.');

/** GET /v1/organisms/:id/groups: every group, with the members who are active now. */
export async function listOrganismGroups(deps: Deps, who: CallerContext, orgId: string): Promise<GroupResult<{ groups: OrganismGroup[] }>> {
  const stood = await standing(deps.storage, who, orgId);
  if (!stood.ok) return stood;
  return { ok: true, data: { groups: await readGroupsNow(deps.storage, orgId) } };
}

/** What a save sends: the route reads these three fields of its body, the MCP tool its three parameters. */
export interface GroupSaveInput { name?: unknown; description?: unknown; members?: unknown }

/** The save input read and checked: `{ name, description?, members: [] }`. */
function parseSaveBody(b: GroupSaveInput): { ok: true; name: string; description?: string; members: string[] } | GroupRefusal {
  const name = typeof b.name === 'string' ? b.name.trim() : '';
  if (!name || name.length > NAME_MAX) return refuse(400, 'INVALID_INPUT', `name is the group's name, 1 to ${NAME_MAX} characters.`);
  if (b.description !== undefined && b.description !== null && (typeof b.description !== 'string' || b.description.length > DESCRIPTION_MAX)) {
    return refuse(400, 'INVALID_INPUT', `description is text of at most ${DESCRIPTION_MAX} characters.`);
  }
  if (!Array.isArray(b.members) || b.members.length > GROUP_MEMBERS_MAX || !b.members.every(m => typeof m === 'string' && ACCOUNT_RE.test(m))) {
    return refuse(400, 'INVALID_INPUT', `members is a list of at most ${GROUP_MEMBERS_MAX} account names of the organism's members.`);
  }
  const description = typeof b.description === 'string' && b.description.trim() ? b.description.trim() : undefined;
  return { ok: true, name, ...(description ? { description } : {}), members: [...new Set(b.members as string[])] };
}

/**
 * PUT /v1/organisms/:id/groups/:groupId: create the group or replace it whole. The creator or an
 * admin does this; every name in `members` is an active member of the organism, or the save is
 * refused with the names that are not.
 */
export async function saveOrganismGroup(
  deps: Deps, who: CallerContext, orgId: string, groupId: string, body: GroupSaveInput,
): Promise<GroupResult<{ group: OrganismGroup; created: boolean }>> {
  const { storage } = deps;
  if (!GROUP_ID_RE.test(groupId)) return refuse(400, 'INVALID_INPUT', 'A group id is a lowercase slug: letters, digits and -, at most 60 characters.');
  const stood = await standing(storage, who, orgId);
  if (!stood.ok) return stood;
  if (stood.role !== 'creator' && stood.role !== 'admin') return managerOnly();
  const input = parseSaveBody(body);
  if (!input.ok) return input;
  const active = await activeMembers(storage, orgId);
  const outsiders = input.members.filter(m => !active.has(m));
  if (outsiders.length > 0) {
    return refuse(400, 'NOT_MEMBER', `Only an active member of the organism is put in a group; not a member: ${outsiders.join(', ')}.`, { not_members: outsiders });
  }
  const group: OrganismGroup = {
    id: groupId, name: input.name, ...(input.description ? { description: input.description } : {}),
    members: input.members, updatedAt: new Date().toISOString(), updatedBy: who.owner,
  };
  let created = false;
  let full = false;
  // The change is applied to the copy that counts, read again on every attempt, and written as the
  // caller's own copy on the version read.
  await updateRecord(storage, who.ownerGhii, keyOf(orgId), v => v, async () => {
    const groups = await readStoredGroups(storage, orgId);
    const at = groups.findIndex(g => g.id === groupId);
    created = at < 0;
    full = created && groups.length >= GROUPS_MAX;
    if (full) return UNCHANGED;
    const next = created ? [...groups, group] : groups.map((g, i) => (i === at ? group : g));
    return { groups: next };
  }, { tag: 'organism-groups' });
  if (full) return refuse(400, 'LIMIT_REACHED', `An organism holds at most ${GROUPS_MAX} groups. Delete one first.`);
  return { ok: true, data: { group, created } };
}

/** DELETE /v1/organisms/:id/groups/:groupId. The creator or an admin does this. */
export async function deleteOrganismGroup(
  deps: Deps, who: CallerContext, orgId: string, groupId: string,
): Promise<GroupResult<{ deleted: string }>> {
  const { storage } = deps;
  if (!GROUP_ID_RE.test(groupId)) return refuse(400, 'INVALID_INPUT', 'A group id is a lowercase slug: letters, digits and -, at most 60 characters.');
  const stood = await standing(storage, who, orgId);
  if (!stood.ok) return stood;
  if (stood.role !== 'creator' && stood.role !== 'admin') return managerOnly();
  let found = false;
  await updateRecord(storage, who.ownerGhii, keyOf(orgId), v => v, async () => {
    const groups = await readStoredGroups(storage, orgId);
    found = groups.some(g => g.id === groupId);
    return found ? { groups: groups.filter(g => g.id !== groupId) } : UNCHANGED;
  }, { tag: 'organism-groups' });
  if (!found) return refuse(404, 'NOT_FOUND', `This organism has no group "${groupId}".`);
  return { ok: true, data: { deleted: groupId } };
}

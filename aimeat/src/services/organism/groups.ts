/**
 * @file src/services/organism/groups.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The groups of an organism: a named set of its members ("Finance supervisors"). A role
 *   and an organisation unit are both just names of groups. A step of a workspace workflow may name a
 *   group as the doer of a question (services/workflow/internal/team-groups.ts). A group is kept by hand, or
 *   linked to a group of the identity provider's directory an operator bound to the organism, and then
 *   its members come from the directory (groups-directory.ts has the three modes).
 *
 *   STORAGE. One organism meta record, `organism.{id}.meta.groups` (groups-state.ts has its shape and
 *   which copy counts). A save reads the copy that counts, changes it and writes the caller's own copy
 *   on its version (record-cas.ts updateRecord).
 *
 *   WHO MAY. Every active member of the organism (or an agent of one) reads the groups; the creator
 *   or an admin saves and deletes one and changes the directory settings, in person or through an
 *   agent holding organism:write (the route and the MCP tool ask the word). Only the creator and the
 *   admins read the directory part (the directory's group names, the mode, the suggestions), because a
 *   directory group's name says something about the company; a member reads that a group comes from
 *   the directory, and nothing more of it. A visitor from another node is no member here. Only an
 *   active member is put in a hand-kept group, and a member who leaves or is banned stops counting
 *   without a write: every read answers the members who are active now.
 *
 *   GET, PUT and DELETE /v1/organisms/:id/groups[/:groupId] and PATCH /v1/organisms/:id/groups
 *   (routes/organisms/groups.ts) and the MCP tools aimeat_organism_groups, aimeat_organism_group_save,
 *   aimeat_organism_group_delete and aimeat_organism_groups_settings (mcp/organism-groups.ts) call
 *   these functions.
 * @structure OrganismGroup · GROUPS_MAX · GROUP_MEMBERS_MAX · readGroupsNow · findGroupNow · groupMembersNow · storedGroupIds ·
 *   listOrganismGroups · saveOrganismGroup · deleteOrganismGroup · setGroupsDirectorySettings
 * @usage const out = await saveOrganismGroup({ storage, config }, caller, orgId, groupId, input);
 * @version-history
 *   v1.2.0 -- 2026-12-15 -- PATCH takes `detach_connection`: an owner of the organism removes an SSO
 *     connection an operator bound to it (F-dd4309bf83, the developer's decision of 2026-12-15).
 *   v1.1.0 -- 2026-12-05 -- A group may be linked to a directory group (`directory_group` on the save); the
 *     directory settings (mode, dismissed suggestions) on PATCH; the creator and the admins read the
 *     directory part. The stored shape moved to groups-state.ts. readGroupsNow, findGroupNow and
 *     groupMembersNow take { storage, config }; storedGroupIds for a caller that needs only the ids.
 *   v1.0.0 -- 2026-12-05 -- Initial.
 */
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import type { CallerContext } from '../caller-context.js';
import { memberRoleOf } from '../workspace/share.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';
import { GROUP_ID_RE } from '../../models/workflow-doer.js';
import {
  GROUPS_MAX, GROUP_MEMBERS_MAX, DIRECTORY_MODES, groupsKey, readStoredState, stateValue,
  type GroupsState, type OrganismGroup, type DirectoryMode,
} from './internal/groups-state.js';
import { activeMembers, resolveGroups, directoryView, directoryCatalog, autoLink, type ResolvedGroup, type DirectoryView } from './operations/groups-directory.js';
import { isOrganismOwner } from '../place/owners.js';
import { SSO_CONNECTION_ID_PATTERN } from '../../storage/interface.js';
import { detachConnectionFromOrganism } from '../sso/connections.js';

export { GROUPS_MAX, GROUP_MEMBERS_MAX, type OrganismGroup } from './internal/groups-state.js';
export type { ResolvedGroup } from './operations/groups-directory.js';

type Deps = { storage: Storage; config: AimeatConfig };

export type GroupRefusal = { ok: false; status: number; code: string; message: string; details?: Record<string, unknown> };
export type GroupResult<T> = { ok: true; data: T } | GroupRefusal;

const NAME_MAX = 120;
const DESCRIPTION_MAX = 1000;
const ACCOUNT_RE = /^[a-z0-9][a-z0-9_.-]{0,99}$/i;
const DIRECTORY_ID_RE = /^[A-Za-z0-9-]{1,64}$/;

const refuse = (status: number, code: string, message: string, details?: Record<string, unknown>): GroupRefusal =>
  ({ ok: false, status, code, message, ...(details ? { details } : {}) });

/** Every group of the organism, each with the members who count now. */
export async function readGroupsNow(deps: Deps, orgId: string): Promise<ResolvedGroup[]> {
  return resolveGroups(deps, orgId, (await readStoredState(deps.storage, orgId)).groups);
}

/** One group with its members now, or null when the organism has no such group. */
export async function findGroupNow(deps: Deps, orgId: string, groupId: string): Promise<ResolvedGroup | null> {
  const stored = (await readStoredState(deps.storage, orgId)).groups.find(g => g.id === groupId);
  return stored ? (await resolveGroups(deps, orgId, [stored]))[0] ?? null : null;
}

/** The account names of a group's members who count now; [] for no such group. */
export async function groupMembersNow(deps: Deps, orgId: string, groupId: string): Promise<string[]> {
  return (await findGroupNow(deps, orgId, groupId))?.members ?? [];
}

/** The ids of the organism's groups, without reading their members. */
export async function storedGroupIds(storage: Storage, orgId: string): Promise<Set<string>> {
  return new Set((await readStoredState(storage, orgId)).groups.map(g => g.id));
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

const isManager = (role: string): boolean => role === 'creator' || role === 'admin';

const managerOnly = (): GroupRefusal =>
  refuse(403, 'ACCESS_DENIED', 'The groups of an organism are saved and deleted by its creator or an admin.');

const noDirectory = (): GroupRefusal =>
  refuse(400, 'NO_DIRECTORY', 'This organism has no identity provider. An operator of this server binds an identity provider (an SSO connection) to the organism first; then its directory groups can be used here.');

/** A group as a plain member reads it: that it comes from the directory, and nothing of the directory itself. */
const memberView = (g: ResolvedGroup): ResolvedGroup => {
  const rest = { ...g };
  delete rest.directory;
  return rest;
};

/**
 * GET /v1/organisms/:id/groups: every group, with the members who count now. The creator and the
 * admins also read `directory`: the directory groups that reach the organism, the mode and the
 * suggestions.
 */
export async function listOrganismGroups(deps: Deps, who: CallerContext, orgId: string): Promise<GroupResult<{ groups: ResolvedGroup[]; directory?: DirectoryView }>> {
  const stood = await standing(deps.storage, who, orgId);
  if (!stood.ok) return stood;
  const state = await readStoredState(deps.storage, orgId);
  const groups = await resolveGroups(deps, orgId, state.groups);
  if (!isManager(stood.role)) return { ok: true, data: { groups: groups.map(memberView) } };
  return { ok: true, data: { groups, directory: await directoryView(deps, orgId, state) } };
}

/** What a save sends: the route reads these four fields of its body, the MCP tool its four parameters. */
export interface GroupSaveInput { name?: unknown; description?: unknown; members?: unknown; directory_group?: unknown }

type ParsedSave = { name: string; description?: string } & (
  | { kind: 'hand'; members: string[] }
  | { kind: 'link'; directoryGroup: string }
  | { kind: 'unlink' }
  | { kind: 'keep' });

/** The save input read and checked. `directory_group` null or "" unlinks; a missing `members` keeps a linked group's link. */
function parseSaveBody(b: GroupSaveInput): ({ ok: true } & ParsedSave) | GroupRefusal {
  const name = typeof b.name === 'string' ? b.name.trim() : '';
  if (!name || name.length > NAME_MAX) return refuse(400, 'INVALID_INPUT', `name is the group's name, 1 to ${NAME_MAX} characters.`);
  if (b.description !== undefined && b.description !== null && (typeof b.description !== 'string' || b.description.length > DESCRIPTION_MAX)) {
    return refuse(400, 'INVALID_INPUT', `description is text of at most ${DESCRIPTION_MAX} characters.`);
  }
  const description = typeof b.description === 'string' && b.description.trim() ? b.description.trim() : undefined;
  const base = { name, ...(description ? { description } : {}) };
  if (b.directory_group !== undefined) {
    if (b.members !== undefined) return refuse(400, 'INVALID_INPUT', 'Send members (a group kept by hand) or directory_group (a group whose members come from the directory), not both.');
    if (b.directory_group === null || b.directory_group === '') return { ok: true, ...base, kind: 'unlink' };
    if (typeof b.directory_group !== 'string' || !DIRECTORY_ID_RE.test(b.directory_group)) {
      return refuse(400, 'INVALID_INPUT', 'directory_group is the id of a directory group (GET /v1/organisms/:id/groups, directory.groups), or null to unlink the group.');
    }
    return { ok: true, ...base, kind: 'link', directoryGroup: b.directory_group };
  }
  if (b.members === undefined) return { ok: true, ...base, kind: 'keep' };
  if (!Array.isArray(b.members) || b.members.length > GROUP_MEMBERS_MAX || !b.members.every(m => typeof m === 'string' && ACCOUNT_RE.test(m))) {
    return refuse(400, 'INVALID_INPUT', `members is a list of at most ${GROUP_MEMBERS_MAX} account names of the organism's members.`);
  }
  return { ok: true, ...base, kind: 'hand', members: [...new Set(b.members as string[])] };
}

/**
 * PUT /v1/organisms/:id/groups/:groupId: create the group or replace it. The creator or an admin
 * does this. A group kept by hand sends `members`, every one an active member of the organism, or
 * the save is refused with the names that are not. A group linked to a directory group sends
 * `directory_group` instead, and its members are read from the directory; a later save that sends
 * `members` for it is refused, and `directory_group: null` unlinks it, keeping the members it has now
 * as hand-kept members.
 */
export async function saveOrganismGroup(
  deps: Deps, who: CallerContext, orgId: string, groupId: string, body: GroupSaveInput,
): Promise<GroupResult<{ group: ResolvedGroup; created: boolean }>> {
  const { storage } = deps;
  if (!GROUP_ID_RE.test(groupId)) return refuse(400, 'INVALID_INPUT', 'A group id is a lowercase slug: letters, digits and -, at most 60 characters.');
  const stood = await standing(storage, who, orgId);
  if (!stood.ok) return stood;
  if (!isManager(stood.role)) return managerOnly();
  const input = parseSaveBody(body);
  if (!input.ok) return input;
  const before = await readStoredState(storage, orgId);
  const existing = before.groups.find(g => g.id === groupId);
  const now = new Date().toISOString();
  const head = { id: groupId, name: input.name, ...(input.description ? { description: input.description } : {}), updatedAt: now, updatedBy: who.owner };

  let group: OrganismGroup;
  if (input.kind === 'hand' || (input.kind === 'keep' && !existing?.directory)) {
    if (existing?.directory) {
      return refuse(400, 'MEMBERS_FROM_DIRECTORY', `The members of the group "${existing.name}" come from the directory and are not kept by hand. Unlink it first (directory_group: null), or change the group in the directory.`);
    }
    if (input.kind === 'keep') return refuse(400, 'INVALID_INPUT', `members is a list of at most ${GROUP_MEMBERS_MAX} account names of the organism's members.`);
    const active = await activeMembers(storage, orgId);
    const outsiders = input.members.filter(m => !active.has(m));
    if (outsiders.length > 0) {
      return refuse(400, 'NOT_MEMBER', `Only an active member of the organism is put in a group; not a member: ${outsiders.join(', ')}.`, { not_members: outsiders });
    }
    group = { ...head, members: input.members };
  } else if (input.kind === 'keep') {
    group = { ...head, members: [], directory: existing!.directory! };
  } else if (input.kind === 'unlink') {
    if (!existing?.directory) return refuse(400, 'INVALID_INPUT', `The group "${groupId}" is not linked to a directory group.`);
    if (before.directory_mode === 'auto') {
      return refuse(400, 'AUTO_MODE', 'In mode auto every directory group has a linked group. Switch the organism to suggest or by hand first, then unlink the group.');
    }
    const current = (await resolveGroups(deps, orgId, [existing]))[0];
    group = { ...head, members: current?.members ?? [] };
  } else {
    const { conns, reach } = await directoryCatalog(deps, orgId);
    if (conns.length === 0) return noDirectory();
    const r = reach.find(x => x.group.id === input.directoryGroup);
    if (!r) return refuse(404, 'NOT_FOUND', `No directory group "${input.directoryGroup}" reaches this organism.`);
    const other = before.groups.find(g => g.id !== groupId && g.directory?.connection === r.conn.id && g.directory.group === r.group.id);
    if (other) return refuse(409, 'ALREADY_LINKED', `The directory group "${r.group.displayName}" is linked to the group "${other.name}" already.`, { group: other.id });
    group = { ...head, members: [], directory: { connection: r.conn.id, group: r.group.id, name: r.group.displayName } };
  }

  let created = false;
  let full = false;
  // The change is applied to the copy that counts, read again on every attempt, and written as the
  // caller's own copy on the version read.
  await updateRecord(storage, who.ownerGhii, groupsKey(orgId), v => v, async () => {
    const state = await readStoredState(storage, orgId);
    const at = state.groups.findIndex(g => g.id === groupId);
    created = at < 0;
    full = created && state.groups.length >= GROUPS_MAX;
    if (full) return UNCHANGED;
    const groups = created ? [...state.groups, group] : state.groups.map((g, i) => (i === at ? group : g));
    // Taking a directory group into use takes it off the dismissed list.
    const dismissed = group.directory ? state.dismissed.filter(d => d !== group.directory!.group) : state.dismissed;
    return stateValue({ ...state, groups, dismissed });
  }, { tag: 'organism-groups' });
  if (full) return refuse(400, 'LIMIT_REACHED', `An organism holds at most ${GROUPS_MAX} groups. Delete one first.`);
  const resolved = (await resolveGroups(deps, orgId, [group]))[0]!;
  return { ok: true, data: { group: resolved, created } };
}

/** DELETE /v1/organisms/:id/groups/:groupId. The creator or an admin does this. */
export async function deleteOrganismGroup(
  deps: Deps, who: CallerContext, orgId: string, groupId: string,
): Promise<GroupResult<{ deleted: string }>> {
  const { storage } = deps;
  if (!GROUP_ID_RE.test(groupId)) return refuse(400, 'INVALID_INPUT', 'A group id is a lowercase slug: letters, digits and -, at most 60 characters.');
  const stood = await standing(storage, who, orgId);
  if (!stood.ok) return stood;
  if (!isManager(stood.role)) return managerOnly();
  let found = false;
  await updateRecord(storage, who.ownerGhii, groupsKey(orgId), v => v, async () => {
    const state = await readStoredState(storage, orgId);
    found = state.groups.some(g => g.id === groupId);
    return found ? stateValue({ ...state, groups: state.groups.filter(g => g.id !== groupId) }) : UNCHANGED;
  }, { tag: 'organism-groups' });
  if (!found) return refuse(404, 'NOT_FOUND', `This organism has no group "${groupId}".`);
  return { ok: true, data: { deleted: groupId } };
}

/** What the settings change sends: the route reads these three fields of its body, the MCP tool its three parameters. */
export interface GroupsSettingsInput { directory_mode?: unknown; dismiss_suggestion?: unknown; restore_suggestion?: unknown; detach_connection?: unknown }

/**
 * PATCH /v1/organisms/:id/groups: the organism's directory settings. `directory_mode` is how its
 * groups follow the directory (manual, suggest or auto; a mode other than manual needs a bound
 * identity provider); switching to `auto` links every directory group at once.
 * `dismiss_suggestion` and `restore_suggestion` take a directory group id. The creator or an admin.
 * `detach_connection` (sent alone) takes the id of an SSO connection bound to the organism and
 * removes the binding: an owner of the organism does it, in person or through an agent holding
 * organism:write (services/sso/connections.ts detachConnectionFromOrganism; F-dd4309bf83).
 */
export async function setGroupsDirectorySettings(
  deps: Deps, who: CallerContext, orgId: string, body: GroupsSettingsInput,
): Promise<GroupResult<{ directory: DirectoryView; linked: number; detached?: { id: string; name: string } }>> {
  const { storage } = deps;
  const stood = await standing(storage, who, orgId);
  if (!stood.ok) return stood;
  if (body.detach_connection !== undefined) return detachConnection(deps, who, orgId, body);
  if (!isManager(stood.role)) return refuse(403, 'ACCESS_DENIED', 'The directory settings of an organism\'s groups are changed by its creator or an admin.');
  const { directory_mode: mode, dismiss_suggestion: dismiss, restore_suggestion: restore } = body;
  if (mode === undefined && dismiss === undefined && restore === undefined) {
    return refuse(400, 'INVALID_INPUT', 'Send directory_mode (manual, suggest or auto), dismiss_suggestion or restore_suggestion (a directory group id).');
  }
  if (mode !== undefined && !DIRECTORY_MODES.includes(mode as DirectoryMode)) return refuse(400, 'INVALID_INPUT', 'directory_mode is manual, suggest or auto.');
  for (const [field, v] of [['dismiss_suggestion', dismiss], ['restore_suggestion', restore]] as const) {
    if (v !== undefined && (typeof v !== 'string' || !DIRECTORY_ID_RE.test(v))) return refuse(400, 'INVALID_INPUT', `${field} is the id of a directory group.`);
  }
  const { conns, reach } = await directoryCatalog(deps, orgId);
  if (conns.length === 0 && ((mode !== undefined && mode !== 'manual') || dismiss !== undefined)) return noDirectory();
  if (typeof dismiss === 'string' && !reach.some(r => r.group.id === dismiss)) return refuse(404, 'NOT_FOUND', `No directory group "${dismiss}" reaches this organism.`);

  let linked = 0;
  await updateRecord(storage, who.ownerGhii, groupsKey(orgId), v => v, async () => {
    let state: GroupsState = await readStoredState(storage, orgId);
    const before = state.groups.length;
    if (mode !== undefined) state = { ...state, directory_mode: mode as DirectoryMode };
    if (typeof dismiss === 'string' && !state.dismissed.includes(dismiss)) state = { ...state, dismissed: [...state.dismissed, dismiss] };
    if (typeof restore === 'string') state = { ...state, dismissed: state.dismissed.filter(d => d !== restore) };
    if (mode === 'auto') {
      const next = autoLink(state, reach, () => who.owner);
      if (next !== UNCHANGED) state = next;
    }
    linked = state.groups.length - before;
    return stateValue(state);
  }, { tag: 'organism-groups' });
  const directory = await directoryView(deps, orgId, await readStoredState(storage, orgId));
  return { ok: true, data: { directory, linked } };
}

/** `detach_connection`: an owner of the organism removes an SSO connection's binding to it. Refused before anything is written. */
async function detachConnection(
  deps: Deps, who: CallerContext, orgId: string, body: GroupsSettingsInput,
): Promise<GroupResult<{ directory: DirectoryView; linked: number; detached: { id: string; name: string } }>> {
  const { storage } = deps;
  const id = body.detach_connection;
  if (body.directory_mode !== undefined || body.dismiss_suggestion !== undefined || body.restore_suggestion !== undefined) {
    return refuse(400, 'INVALID_INPUT', 'Send detach_connection alone.');
  }
  if (typeof id !== 'string' || !SSO_CONNECTION_ID_PATTERN.test(id)) return refuse(400, 'INVALID_INPUT', 'detach_connection is the id of the organisation sign-in connected to the organism (directory.connections).');
  const organism = await storage.getOrganism(orgId);
  if (!organism || !isOrganismOwner(organism, who.owner)) {
    return refuse(403, 'ACCESS_DENIED', 'An organisation sign-in is removed from an organism by an owner of the organism.');
  }
  const out = await detachConnectionFromOrganism(deps.config, storage, orgId, id, who.principal);
  if (!out.ok) return refuse(out.status, out.code, out.message);
  const directory = await directoryView(deps, orgId, await readStoredState(storage, orgId));
  return { ok: true, data: { directory, linked: 0, detached: out.connection } };
}

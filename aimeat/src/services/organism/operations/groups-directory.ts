/**
 * @file src/services/organism/operations/groups-directory.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The groups of an organism that follow the groups of an identity provider's directory.
 *   An operator binds an SSO connection to an organism (SsoConnectionRecord.organismId); the
 *   connection's directory pushes its groups through the SCIM endpoint (services/sso/internal/scim-groups.ts),
 *   and they are kept per connection (services/sso/directory-groups.ts). This file reads them for the
 *   organism and applies the organism's mode:
 *
 *   - `manual` (the default): an admin links one directory group to a group of the organism.
 *   - `suggest`: the directory groups that are neither linked nor dismissed are suggestions; a NEW
 *     directory group tells the organism's creator and admins once each.
 *   - `auto`: every directory group of a bound connection has a linked group of the organism, made
 *     when the directory pushes a group and when the mode is switched to `auto`. A group an admin made
 *     by hand is never changed.
 *
 *   A linked group's members are, on every read, the directory group's members who are active
 *   members of the organism now AND accounts the connection still manages. A directory group that is
 *   gone (deleted in the directory, or its connection no longer bound to this organism) leaves its
 *   linked group in place with no members, marked `directory_gone`, so a workflow step that names it
 *   waits with reason `group-empty`. Nothing is deleted without a person.
 * @structure ResolvedGroup · DirectoryView · resolveGroups · directoryCatalog · directoryView · autoLink ·
 *   onDirectoryChanged
 * @usage await onDirectoryChanged({ storage, config }, conn, { created: group.id });
 * @version-history
 *   v1.1.0 -- 2026-12-15 -- The directory view names the bound connections (`connections`: id and name),
 *     which an owner removes with detach_connection (F-dd4309bf83).
 *   v1.0.0 -- 2026-12-05 -- Initial.
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage, SsoConnectionRecord } from '../../../storage/interface.js';
import { readDirectoryGroups, boundConnections, type DirectoryGroup } from '../../sso/directory-groups.js';
import { GROUPS_MAX, readStoredState, updateCountingCopy, uniqueGroupId, type GroupsState, type OrganismGroup, type DirectoryMode } from '../internal/groups-state.js';
import { UNCHANGED } from '../../record-cas.js';
import { notify } from '../../notify.js';
import { emitChange } from '../../event-bus.js';
import { localAccountName } from '../../../utils/gaii.js';
import { logger } from '../../../utils/logger.js';

type Deps = { storage: Storage; config: AimeatConfig };

/** A group as a read answers it: linked groups carry the directory group's name now and whether it is gone. */
export type ResolvedGroup = Omit<OrganismGroup, 'directory'> & {
  directory?: OrganismGroup['directory'] & { gone?: true };
  /** True on a linked group: its members come from the directory and are not kept by hand. */
  from_directory?: true;
  /** True when the directory no longer has the linked group (or its connection is no longer bound here). */
  directory_gone?: true;
};

/** One directory group that reaches the organism, with the connection it came through. */
interface Reach { conn: SsoConnectionRecord; group: DirectoryGroup }

/** The account names of the organism's active members. */
export async function activeMembers(storage: Storage, orgId: string): Promise<Set<string>> {
  const rows = await storage.listMembers(orgId, { status: 'active' });
  // The account name, as getMembership takes it; an identity of another node stays whole and so
  // never matches a local account name.
  return new Set(rows.map(m => localAccountName(m.ghii)).filter(Boolean));
}

/** Every directory group of every connection bound to the organism. */
export async function directoryCatalog(deps: Deps, orgId: string): Promise<{ conns: SsoConnectionRecord[]; reach: Reach[] }> {
  const conns = await boundConnections(deps.storage, orgId);
  const reach: Reach[] = [];
  for (const conn of conns) {
    for (const group of Object.values(await readDirectoryGroups(deps.storage, deps.config.nodeId, conn))) reach.push({ conn, group });
  }
  return { conns, reach };
}

/** The members of a directory group who count in this organism now: active members, managed by the connection. */
async function countingMembers(storage: Storage, r: Reach, active: Set<string>, managed: Map<string, string | null>): Promise<string[]> {
  const out: string[] = [];
  for (const name of r.group.members) {
    if (!active.has(name)) continue;
    if (!managed.has(name)) managed.set(name, (await storage.getOwner(name))?.managedBy ?? null);
    if (managed.get(name) === r.conn.id) out.push(name);
  }
  return out;
}

/** Every stored group with the members who count now: hand-kept ones narrowed to active members, linked ones read from the directory. */
export async function resolveGroups(deps: Deps, orgId: string, stored: OrganismGroup[]): Promise<ResolvedGroup[]> {
  if (stored.length === 0) return [];
  const active = await activeMembers(deps.storage, orgId);
  if (!stored.some(g => g.directory)) return stored.map(g => ({ ...g, members: g.members.filter(m => active.has(m)) }));
  const { reach } = await directoryCatalog(deps, orgId);
  const managed = new Map<string, string | null>();
  const out: ResolvedGroup[] = [];
  for (const g of stored) {
    if (!g.directory) { out.push({ ...g, members: g.members.filter(m => active.has(m)) }); continue; }
    const r = reach.find(x => x.conn.id === g.directory!.connection && x.group.id === g.directory!.group);
    if (!r) {
      out.push({ ...g, members: [], directory: { ...g.directory, gone: true }, from_directory: true, directory_gone: true });
      continue;
    }
    out.push({ ...g, members: await countingMembers(deps.storage, r, active, managed), directory: { ...g.directory, name: r.group.displayName }, from_directory: true });
  }
  return out;
}

/** What the creator and the admins read of the directory: every directory group, the suggestions and the mode. */
export interface DirectoryView {
  connected: boolean;
  connection_name?: string;
  /** Each connection bound to the organism; an owner removes one with detach_connection. */
  connections?: Array<{ id: string; name: string }>;
  mode: DirectoryMode;
  groups: Array<{ id: string; name: string; connection: string; members_now: number; linked_to?: string; dismissed?: true }>;
  suggestions: Array<{ id: string; name: string; connection: string; members_now: number }>;
}

export async function directoryView(deps: Deps, orgId: string, state: GroupsState): Promise<DirectoryView> {
  const { conns, reach } = await directoryCatalog(deps, orgId);
  if (conns.length === 0) return { connected: false, mode: state.directory_mode, groups: [], suggestions: [] };
  const active = await activeMembers(deps.storage, orgId);
  const managed = new Map<string, string | null>();
  const linkedTo = new Map(state.groups.filter(g => g.directory).map(g => [`${g.directory!.connection}/${g.directory!.group}`, g.id]));
  const dismissed = new Set(state.dismissed);
  const groups: DirectoryView['groups'] = [];
  for (const r of reach.sort((a, b) => a.group.displayName.localeCompare(b.group.displayName))) {
    const link = linkedTo.get(`${r.conn.id}/${r.group.id}`);
    groups.push({
      id: r.group.id, name: r.group.displayName, connection: r.conn.id,
      members_now: (await countingMembers(deps.storage, r, active, managed)).length,
      ...(link ? { linked_to: link } : {}), ...(dismissed.has(r.group.id) ? { dismissed: true as const } : {}),
    });
  }
  const suggestions = state.directory_mode === 'suggest'
    ? groups.filter(g => !g.linked_to && !g.dismissed).map(({ id, name, connection, members_now }) => ({ id, name, connection, members_now }))
    : [];
  return {
    connected: true, connection_name: conns.map(c => c.name).join(', '), connections: conns.map(c => ({ id: c.id, name: c.name })),
    mode: state.directory_mode, groups, suggestions,
  };
}

/**
 * Mode `auto`, applied to a state: every directory group that reaches the organism and has no linked
 * group gets one, its id a slug of its name made unique. Answers UNCHANGED when every one is linked.
 * Stops at GROUPS_MAX; the rest wait for room.
 */
export function autoLink(state: GroupsState, reach: Reach[], by: (conn: SsoConnectionRecord) => string): GroupsState | typeof UNCHANGED {
  const linked = new Set(state.groups.filter(g => g.directory).map(g => `${g.directory!.connection}/${g.directory!.group}`));
  const taken = new Set(state.groups.map(g => g.id));
  const groups = [...state.groups];
  const now = new Date().toISOString();
  for (const r of reach) {
    if (linked.has(`${r.conn.id}/${r.group.id}`)) continue;
    if (groups.length >= GROUPS_MAX) break;
    const id = uniqueGroupId(r.group.displayName, taken);
    taken.add(id);
    groups.push({
      id, name: r.group.displayName.slice(0, 120) || id, members: [],
      directory: { connection: r.conn.id, group: r.group.id, name: r.group.displayName },
      updatedAt: now, updatedBy: by(r.conn),
    });
  }
  return groups.length === state.groups.length ? UNCHANGED : { ...state, groups };
}

/** The organism's creator and admins who are active members now, as account names. */
async function managers(storage: Storage, orgId: string): Promise<string[]> {
  const rows = await storage.listMembers(orgId, { status: 'active' });
  return rows.filter(m => m.role === 'creator' || m.role === 'admin').map(m => localAccountName(m.ghii)).filter(Boolean);
}

/** Tell the organism's creator and admins, once each, that a new directory group is suggested. */
async function tellSuggested(deps: Deps, orgId: string, group: DirectoryGroup): Promise<void> {
  const organism = await deps.storage.getOrganism(orgId);
  if (!organism) return;
  for (const name of await managers(deps.storage, orgId)) {
    try {
      await notify(deps.storage, `${name}@${deps.config.nodeId}`, {
        type: 'organism_directory_group_suggested',
        title: `"${organism.name}": the directory has a new group, ${group.displayName}`,
        body: 'Take it into use as a group of the organism, or dismiss it.',
        link: `/v1/profile?tab=organisms&org=${encodeURIComponent(orgId)}`,
        i18n: { key: 'organism_directory_group_suggested', vars: { group: group.displayName }, orgVars: { org: orgId } },
      });
    } catch (err) {
      logger.warn('organism groups: a suggestion notice was not sent', { organism: orgId, error: String(err) });
    }
  }
  emitChange('notifications');
}

/**
 * Called after the connection's directory changed a group (services/sso/internal/scim-groups.ts). Applies the
 * bound organism's mode: `auto` links every unlinked directory group, `suggest` tells the managers of
 * a group that is new. Best effort: a failure here is logged and never refuses the directory's push.
 */
export async function onDirectoryChanged(deps: Deps, conn: SsoConnectionRecord, change: { created?: DirectoryGroup }): Promise<void> {
  const orgId = conn.organismId;
  if (!orgId) return;
  try {
    if (!(await deps.storage.getOrganism(orgId))) return;
    const mode = (await readStoredState(deps.storage, orgId)).directory_mode;
    if (mode === 'auto') {
      const { reach } = await directoryCatalog(deps, orgId);
      await updateCountingCopy(deps.storage, orgId, state => (state.directory_mode === 'auto' ? autoLink(state, reach, c => `sso:${c.id}`) : UNCHANGED));
    } else if (mode === 'suggest' && change.created) {
      await tellSuggested(deps, orgId, change.created);
    }
    emitChange('organisms');
  } catch (err) {
    logger.warn('organism groups: the directory change was not applied to the organism', { connection: conn.id, organism: orgId, error: String(err) });
  }
}

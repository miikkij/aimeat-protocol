/**
 * @file src/services/organism/groups-state.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The stored state of an organism's groups: the one organism meta record
 *   `organism.{id}.meta.groups`, its shape and its two ways of being written. Read by groups.ts (the
 *   routes' and tools' service) and groups-directory.ts (the groups that follow an identity
 *   provider's directory); neither of those imports the other's writes.
 *
 *   SHAPE. `{ groups: OrganismGroup[], directory_mode: 'manual' | 'suggest' | 'auto', dismissed:
 *   string[] }`. A group may be linked to a directory group (`directory`); its members are then read
 *   from the directory and its stored `members` stay empty. `dismissed` holds the ids of the
 *   directory groups an admin dismissed as suggestions.
 *
 *   WHICH COPY COUNTS. Like the organism's other meta records, each creator or admin who saves writes
 *   their own copy, and the copy that counts is the newest one whose writer is a creator or admin now
 *   (record-helpers.ts readOrganismMetaValue). A save by a person or their agent reads that copy and
 *   writes the caller's own copy on its version (groups.ts). A write with no caller of its own (a
 *   directory push in mode `auto`) changes the copy that counts on that copy's version
 *   (updateCountingCopy), so it never puts another copy in charge.
 * @structure OrganismGroup · DirectoryLink · DirectoryMode · GroupsState · GROUPS_MAX · GROUP_MEMBERS_MAX · META_REL ·
 *   groupsKey · parseState · stateValue · readStoredState · updateCountingCopy · uniqueGroupId
 * @usage const state = await readStoredState(storage, orgId);
 * @version-history
 *   v1.0.0 -- 2026-12-05 -- Moved out of groups.ts with the directory link, the mode and the dismissed suggestions.
 */
import type { Storage } from '../../storage/interface.js';
import { readOrganismMetaCopy } from '../place/record-helpers.js';
import { CAS_ATTEMPTS, UNCHANGED } from '../record-cas.js';
import { trimOf, trimEndOf } from '../../utils/trim-end.js';

/** Where a linked group reads its members: a group of a directory, pushed through a connection's SCIM endpoint. */
export interface DirectoryLink {
  /** The SSO connection whose directory pushed the group. */
  connection: string;
  /** The directory group's SCIM id on this node (services/sso-record/directory-groups.ts). */
  group: string;
  /** The directory group's name when it was linked; a read answers the name it has now. */
  name: string;
}

export interface OrganismGroup {
  id: string;
  name: string;
  description?: string;
  /** Account names of members of the organism. A read answers only those who are active now; a linked group stores none. */
  members: string[];
  /** Set when the group's members come from a directory group. */
  directory?: DirectoryLink;
  updatedAt: string;
  /** The account name of the creator or admin who saved it last, or `sso:<connection>` for a group mode `auto` made. */
  updatedBy: string;
}

export type DirectoryMode = 'manual' | 'suggest' | 'auto';
export const DIRECTORY_MODES: readonly DirectoryMode[] = ['manual', 'suggest', 'auto'];

export interface GroupsState {
  groups: OrganismGroup[];
  directory_mode: DirectoryMode;
  /** The directory group ids an admin dismissed as suggestions. */
  dismissed: string[];
}

export const GROUPS_MAX = 200;
export const GROUP_MEMBERS_MAX = 500;
export const META_REL = 'meta.groups';
const DISMISSED_MAX = 1000;

export const groupsKey = (orgId: string): string => `organism.${orgId}.${META_REL}`;

const isLink = (d: unknown): d is DirectoryLink => !!d && typeof d === 'object'
  && typeof (d as DirectoryLink).connection === 'string' && typeof (d as DirectoryLink).group === 'string';

/** The state as stored: well-formed groups only, the mode `manual` unless another is stored. */
export function parseState(v: unknown): GroupsState {
  const rec = (v ?? {}) as { groups?: unknown; directory_mode?: unknown; dismissed?: unknown };
  const groups = Array.isArray(rec.groups) ? rec.groups.filter((g): g is OrganismGroup => !!g && typeof g === 'object'
    && typeof (g as OrganismGroup).id === 'string' && typeof (g as OrganismGroup).name === 'string'
    && Array.isArray((g as OrganismGroup).members)).map(g => {
      if (g.directory === undefined || isLink(g.directory)) return g;
      const rest = { ...g };
      delete rest.directory;
      return rest;
    }) : [];
  const mode = DIRECTORY_MODES.includes(rec.directory_mode as DirectoryMode) ? rec.directory_mode as DirectoryMode : 'manual';
  const dismissed = Array.isArray(rec.dismissed) ? rec.dismissed.filter((d): d is string => typeof d === 'string').slice(0, DISMISSED_MAX) : [];
  return { groups, directory_mode: mode, dismissed };
}

/** The value written: the whole state, so a write never drops the mode or the dismissed list. */
export const stateValue = (s: GroupsState): Record<string, unknown> => ({ groups: s.groups, directory_mode: s.directory_mode, dismissed: s.dismissed.slice(-DISMISSED_MAX) });

/** The state of the copy that counts (members not yet narrowed to the active ones). */
export async function readStoredState(storage: Storage, orgId: string): Promise<GroupsState> {
  return parseState((await readOrganismMetaCopy(storage, orgId, META_REL))?.value);
}

/**
 * Change the copy that counts on its own version, for a write that has no caller of its own. Writes
 * nothing when no creator or admin has saved the groups yet (the state is then the default, mode
 * `manual`, which a directory push does not change). Answers whether it wrote.
 */
export async function updateCountingCopy(
  storage: Storage, orgId: string, mutate: (s: GroupsState) => GroupsState | typeof UNCHANGED,
): Promise<boolean> {
  for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
    const rec = await readOrganismMetaCopy(storage, orgId, META_REL);
    if (!rec) return false;
    const next = mutate(parseState(rec.value));
    if (next === UNCHANGED) return false;
    const written = { ...rec, value: stateValue(next), version: rec.version + 1, updatedAt: new Date().toISOString() };
    if (await storage.setMemoryIfVersion(written, rec.version)) return true;
  }
  throw new Error(`${groupsKey(orgId)} changed under every one of ${CAS_ATTEMPTS} attempts; try again`);
}

/** A group id from a name: a lowercase slug, made unique against `taken` with -2, -3 and so on. */
export function uniqueGroupId(name: string, taken: ReadonlySet<string>): string {
  const base = (trimEndOf(trimOf(name.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-'), '-').slice(0, 50), '-')) || 'group';
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    const id = `${base}-${n}`;
    if (!taken.has(id)) return id;
  }
}

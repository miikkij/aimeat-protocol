/**
 * @file src/services/workspace-follow/store.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where a person's follows of workspace documents and records are kept, and every end of one.
 *
 *   A follow belongs to the PERSON who follows, also when their agent or app set it. The node acts on it,
 *   so it is a record of the person's service namespace (services/service-records.ts): no memory route
 *   writes there, their export has it and the erasure of their account removes it. In the person's own
 *   memory an app or an agent could store an entry that names any other record as its last notice, and a
 *   list of any length, which every change in the workspace reads (security reading, 2026-12-29). One record per person per workspace holds all their follows there:
 *     workspace-follow.organism.<org>.w.<ws>.items = { items: { "<namespace>.<id>": Follow } }
 *   One key per followed document would be a key per row of a list that is always read as a whole. The
 *   workspace is in the key because a publish asks who follows in THAT workspace, across every account:
 *   one read of one known key (getMemoryByKeysAnyOwner), whatever the number of accounts on the node.
 *
 *   THE RECORD DECIDES NOTHING. It says what the person wants to hear about. Whether they may read the
 *   document is asked when a notice is about to be written (./notices.ts).
 *
 *   AN EMPTY RECORD STAYS. A record removed with its last follow would begin again at version 1, and a
 *   writer that had read the earlier version 1 would put the old follows back over the new one.
 *
 *   A FOLLOW ENDS with the workspace or the organism (dropFollowsUnder), with the membership
 *   (dropFollowsOfMember), with the document once no copy of it is left (dropFollowsOfPurgedDocuments)
 *   and when the person stops it (removeFollow).
 * @structure Follow · FollowItems · followKeyOf · followPrefixOf · placeOfFollowKey · MAX_FOLLOWS_PER_WORKSPACE ·
 *   MAX_FOLLOWED_WORKSPACES · followItemsOf · followsOf · followsUnder · followersOf · addFollow · changeFollows · removeFollow · dropFollowsUnder · dropFollowsOfMember · dropFollowsOfPurgedDocuments
 * @usage await dropFollowsUnder(storage, organismId, ws);
 * @version-history
 *   v1.0.1 — 2026-12-30 — The follows of a member who leaves end on a node whose id is one word too.
 *   v1.0.0 — 2026-12-29 — Initial (following a workspace document on the server).
 */
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { logger } from '../../utils/logger.js';
import { hasServiceNamespace, ownerOfServiceNamespace, serviceNamespaceOf } from '../../utils/service-namespace.js';
import { UNCHANGED,updateMemoryRecord } from '../record-cas.js';
import { anyCopyLeft, type PurgedDocument } from '../place/document-purge.js';

/** One followed document or record. */
export interface Follow {
  /** The space's name, which the page address uses, and its namespace, which the memory key uses. */
  space: string;
  namespace: string;
  id: string;
  /** Whether the space holds pages, which have an address of their own. */
  document: boolean;
  followed_at: string;
  /** The last notice about it: the notice's memory key in the person's inbox, and when it was written. */
  last_notice?: { key: string; at: string };
}

/** The follows of one person in one workspace, by `<namespace>.<id>`. */
export type FollowItems = Record<string, Follow>;

const ROOT = 'workspace-follow.organism.';
const TAG = 'workspace-follow';

/** Every follow record under one organism, or under one workspace of it, starts with this. */
export function followPrefixOf(organismId?: string, ws?: string): string {
  if (!organismId) return ROOT;
  return ws ? `${ROOT}${organismId}.w.${ws}.` : `${ROOT}${organismId}.`;
}

/** The record that holds a person's follows in one workspace. */
export function followKeyOf(organismId: string, ws: string): string {
  return `${followPrefixOf(organismId, ws)}items`;
}

/** The organism and workspace a follow record is about, or null for another key. */
export function placeOfFollowKey(key: string): { organismId: string; ws: string } | null {
  const m = /^workspace-follow\.organism\.([^.]+)\.w\.([^.]+)\.items$/.exec(key);
  return m ? { organismId: m[1]!, ws: m[2]! } : null;
}

const text = (v: unknown): v is string => typeof v === 'string' && v.length > 0;

/** The most follows one person has in one workspace. */
export const MAX_FOLLOWS_PER_WORKSPACE = 300;
/** The most workspaces one person follows something in. The records are outside their memory quota, so this is their bound. */
export const MAX_FOLLOWED_WORKSPACES = 100;

/** The follows in a stored value. An entry of another shape is left out. */
export function followItemsOf(value: unknown): FollowItems {
  const items = (value as { items?: unknown } | null | undefined)?.items;
  const out: FollowItems = {};
  if (!items || typeof items !== 'object' || Array.isArray(items)) return out;
  for (const raw of Object.values(items as Record<string, unknown>)) {
    const f = raw as Partial<Follow> | null;
    if (!f || typeof f !== 'object' || !text(f.space) || !text(f.namespace) || !text(f.id) || !text(f.followed_at)) continue;
    const last = f.last_notice;
    out[`${f.namespace}.${f.id}`] = {
      space: f.space, namespace: f.namespace, id: f.id, document: f.document === true, followed_at: f.followed_at,
      ...(last && text(last.key) && text(last.at) ? { last_notice: { key: last.key, at: last.at } } : {}),
    };
  }
  return out;
}

/** One person's follows in one workspace. */
export async function followsOf(storage: Storage, ownerGhii: string, key: string): Promise<FollowItems> {
  return followItemsOf((await storage.getMemory(serviceNamespaceOf(ownerGhii), key))?.value);
}

/** One person's follows by workspace: all of them, or those of one organism or one workspace. */
export async function followsUnder(
  storage: Storage, ownerGhii: string, organismId?: string, ws?: string,
): Promise<Array<{ organismId: string; ws: string; items: FollowItems }>> {
  const rows = await storage.listMemory(serviceNamespaceOf(ownerGhii), { prefix: followPrefixOf(organismId, ws) });
  return rows.flatMap((r) => {
    const place = placeOfFollowKey(r.key);
    return place ? [{ ...place, items: followItemsOf(r.value) }] : [];
  });
}

/** Everybody's follows in the workspaces of these keys, each record read and parsed once. */
export async function followersOf(storage: Storage, keys: string[]): Promise<Array<{ person: string; key: string; items: FollowItems }>> {
  return (await storage.getMemoryByKeysAnyOwner(keys)).flatMap((r) => {
    const person = ownerOfServiceNamespace(r.ownerGaii);
    return person ? [{ person, key: r.key, items: followItemsOf(r.value) }] : [];
  });
}

/**
 * Change one person's stored follows in one workspace, on the version that was read. `change` answers the
 * new items, or null for no change; it may run again after another writer. A record that is not there stays absent.
 */
export async function changeFollows(
  storage: Storage, ownerGhii: string, key: string, change: (items: FollowItems) => FollowItems | null,
): Promise<boolean> {
  return !!await updateMemoryRecord(storage, serviceNamespaceOf(ownerGhii), key, (rec) => {
    const next = rec ? change(followItemsOf(rec.value)) : null;
    return next ? { value: { items: next }, visibility: 'private', tags: [TAG] } : UNCHANGED;
  });
}

/** What came of a follow: `full` is the bound of one workspace, `places` the bound on workspaces. */
export type AddOutcome = 'stored' | 'already' | 'full' | 'places';

/**
 * Store a follow, on the version that was read, so two follows set at the same moment both stay. A follow
 * that is there already is left as it is, with the time it began. One person's follows are stored one after
 * another, because the workspaces are counted before the write: the lock holds to the end of the
 * transaction (on SQLite the open transaction is the lock).
 */
export function addFollow(storage: Storage, ownerGhii: string, key: string, follow: Follow): Promise<AddOutcome> {
  const rest = `${follow.namespace}.${follow.id}`;
  return storage.transaction(async () => {
    await storage.lockAppSpaceWrites(`workspace-follow:${ownerGhii}`);
    if (!Object.keys(await followsOf(storage, ownerGhii, key)).length) {
      const places = (await followsUnder(storage, ownerGhii)).filter((w) => Object.keys(w.items).length > 0);
      if (places.length >= MAX_FOLLOWED_WORKSPACES) return 'places';
    }
    let outcome: AddOutcome = 'stored';
    await updateMemoryRecord(storage, serviceNamespaceOf(ownerGhii), key, (rec) => {
      const items = followItemsOf(rec?.value);
      outcome = Object.hasOwn(items, rest) ? 'already' : Object.keys(items).length >= MAX_FOLLOWS_PER_WORKSPACE ? 'full' : 'stored';
      return outcome === 'stored' ? { value: { items: { ...items, [rest]: follow } }, visibility: 'private', tags: [TAG] } : UNCHANGED;
    });
    return outcome;
  });
}

/** Take one follow away. True when it was there. */
export function removeFollow(storage: Storage, ownerGhii: string, key: string, rest: string): Promise<boolean> {
  return changeFollows(storage, ownerGhii, key, (items) => {
    if (!Object.hasOwn(items, rest)) return null;
    return Object.fromEntries(Object.entries(items).filter(([at]) => at !== rest));
  });
}

/** The organism, or one workspace of it, is gone: so is every person's follow there. */
export function dropFollowsUnder(storage: Storage, organismId: string, ws?: string): Promise<number> {
  return storage.deleteMemoryByPrefix(followPrefixOf(organismId, ws));
}

/** A person left the organism or was removed: their follows there end with the membership. */
export async function dropFollowsOfMember(storage: Storage, nodeId: string, organismId: string, accountName: string): Promise<void> {
  const ghii = `${accountName}@${nodeId}`;
  if (accountName.includes('@') || !hasServiceNamespace(ghii)) return; // an identity of another node keeps no follows here
  const holder = serviceNamespaceOf(ghii);
  const rows = await storage.listMemoryMeta(holder, { prefix: followPrefixOf(organismId), archived: 'include' });
  if (rows.length) await storage.bulkDeleteMemory(rows.map((r) => ({ ownerGaii: holder, key: r.key })));
}

/**
 * The bin sweep ended these documents. The follows of each one no copy of which is left are removed, by
 * the same question the comment threads are removed by (place/document-purge.ts anyCopyLeft).
 */
export async function dropFollowsOfPurgedDocuments(deps: { storage: Storage; config: AimeatConfig }, docs: readonly PurgedDocument[]): Promise<number> {
  const { storage } = deps;
  const byWorkspace = new Map<string, PurgedDocument[]>();
  for (const d of docs) {
    const key = followKeyOf(d.organismId, d.ws);
    byWorkspace.set(key, [...(byWorkspace.get(key) ?? []), d]);
  }
  let removed = 0;
  for (const [key, gone] of byWorkspace) {
    const followers = await followersOf(storage, [key]);
    if (!followers.length) continue;
    for (const d of gone) {
      const rest = d.base.slice(`organism.${d.organismId}.w.${d.ws}.`.length);
      const holders = followers.filter((r) => Object.hasOwn(r.items, rest));
      if (!holders.length || await anyCopyLeft(storage, d.base)) continue;
      for (const r of holders) if (await removeFollow(storage, r.person, key, rest)) removed++;
    }
  }
  if (removed) logger.info('workspace follows of purged documents removed', { event: 'workspace.follow.purged', removed });
  return removed;
}

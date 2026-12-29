/**
 * @file src/services/place/space-room.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How many active spaces one workspace may have, and the refusal of a manifest write that
 *   would go over it.
 *
 *   THE SETTING is workspaceActiveSpacesMax (`quota.workspace_active_spaces_max`, 500). Each space is an
 *   entry of `objectTypes` in the workspace's manifest record, and every read of the workspace goes
 *   through all of them.
 *
 *   AN ARCHIVED SPACE IS NOT COUNTED. A space's archive is on its records, not on its manifest entry
 *   (services/archive/archive.ts): the space is archived when it holds archived records and no active
 *   one. An empty space, and a row space, is active. A record written into an archived space makes the
 *   space active again.
 *
 *   A WORKSPACE OVER THE LIMIT KEEPS EVERYTHING: only a write that adds a space and makes the number of
 *   active ones larger is refused. An edit, a removal, an exchange of one space for another, an import
 *   and an unarchive are never refused here.
 *
 *   WHERE IT IS ASKED. checkWriteGuard (write-guards.ts) asks it for every manifest write, whatever
 *   surface it came through. The operations that write something else before the manifest (the structure
 *   locks, a new workspace) ask it themselves first, so a refused change writes nothing.
 * @structure SpaceLimitRefusal · SpaceRoomConfig · bindSpaceRoom(config) · spaceRoomOfNode() ·
 *   activeSpacesRefusal(storage, config, root, before, after)
 * @usage
 *   const full = await activeSpacesRefusal(storage, config, `organism.${orgId}.w.${ws}`, stored, next);
 *   if (full) throw new WorkspaceMetaError(full.code, full.message, { ...full.details });
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (Jouni, 2026-12-30).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { currentNodeId } from '../../utils/gaii.js';

export type SpaceRoomConfig = Pick<AimeatConfig, 'nodeId' | 'workspaceActiveSpacesMax'>;

export interface SpaceLimitRefusal {
  status: 413; code: 'QUOTA_EXCEEDED'; message: string;
  details: { limit: number; setting: string };
}

const SETTING = 'quota.workspace_active_spaces_max';

/** The live config object of each node this process serves, for the write guard, which is given none. */
// process-local: nothing breaks; every process binds the running config of its own nodes at start.
const bound = new Map<string, SpaceRoomConfig>();

/** Keep the node's live config object. Called once at start; the Config tab changes it in place. */
export function bindSpaceRoom(config: SpaceRoomConfig): void {
  bound.set(config.nodeId, config);
}

/** The config of the node the current code runs as, or null where none was bound (the connector CLI). */
export function spaceRoomOfNode(): SpaceRoomConfig | null {
  return bound.get(currentNodeId() ?? '') ?? null;
}

/** The namespaces a manifest value declares, each once. */
function namespacesOf(manifest: unknown): Set<string> {
  const types = manifest && typeof manifest === 'object' ? (manifest as { objectTypes?: unknown }).objectTypes : undefined;
  if (!Array.isArray(types)) return new Set();
  return new Set(types.flatMap((o) => {
    const t = (o && typeof o === 'object' ? o : {}) as { namespace?: unknown; name?: unknown };
    const id = typeof t.namespace === 'string' && t.namespace ? t.namespace : t.name;
    return typeof id === 'string' && id ? [id] : [];
  }));
}

/** Whether the space holds archived records and no active one. */
async function isSpaceArchived(storage: Storage, root: string, namespace: string): Promise<boolean> {
  const has = async (archived: 'only' | 'exclude') =>
    (await storage.listAllMemoryMeta({ prefix: `${root}.${namespace}.`, archived, limit: 1 })).items.length > 0;
  return await has('only') && !await has('exclude');
}

/** Spaces asked at the same time. */
const ASKED_AT_ONCE = 20;

/**
 * How many of these spaces are active, read only as far as the answer needs: it stops when more than
 * `enough` are active.
 */
async function countActive(storage: Storage, root: string, namespaces: readonly string[], enough: number): Promise<number> {
  let active = 0;
  for (let i = 0; i < namespaces.length && active <= enough; i += ASKED_AT_ONCE) {
    const archived = await Promise.all(namespaces.slice(i, i + ASKED_AT_ONCE).map(ns => isSpaceArchived(storage, root, ns)));
    active += archived.filter(a => !a).length;
  }
  return active;
}

/**
 * The refusal of a manifest write that would take the workspace over its limit of active spaces, or
 * null. `root` is the key the manifest is under (`organism.<id>.w.<ws>`), `before` the stored manifest
 * that counts (null for a new workspace) and `after` the value about to be written. The records are
 * read only when the write declares more spaces than the limit and adds one.
 */
export async function activeSpacesRefusal(
  storage: Storage, config: SpaceRoomConfig, root: string, before: unknown, after: unknown,
): Promise<SpaceLimitRefusal | null> {
  const limit = config.workspaceActiveSpacesMax;
  const next = namespacesOf(after);
  // Written so that a config without the setting, which only a caller that builds its own has, refuses nothing.
  if (!(next.size > limit)) return null;
  const stored = namespacesOf(before);
  const added = [...next].filter(ns => !stored.has(ns));
  if (added.length === 0) return null;
  const kept = [...next].filter(ns => stored.has(ns));
  if (await countActive(storage, root, [...added, ...kept], limit) <= limit) return null;
  // The spaces on both sides count the same before and after, so the added and the removed ones decide
  // whether the number grows.
  const removed = [...stored].filter(ns => !next.has(ns));
  if (removed.length > 0) {
    const gone = await countActive(storage, root, removed, removed.length);
    if (await countActive(storage, root, added, gone) <= gone) return null;
  }
  return {
    status: 413, code: 'QUOTA_EXCEEDED',
    message: `One workspace can have ${limit} active spaces on this node (${SETTING}), and this would take it over that. `
      + 'Archived spaces are not counted, and the spaces it has keep working. Archive or remove a space you no longer need, '
      + 'put the content into a space that is there, make another workspace, or ask whoever runs this node to raise the setting.',
    details: { limit, setting: SETTING },
  };
}

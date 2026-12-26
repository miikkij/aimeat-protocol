/**
 * @file src/services/owner/internal/names-left-registry.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who archived a workspace, in the workspace registries (`organism.<id>.meta.workspaces`) that
 *   account erasures before 2026-12-25 left with the person's name: the part of the start step
 *   (names-left-once.ts) that lives inside a record's value. An erasure replaces the name from that day on
 *   (services/workspace/place-held.ts). The workspace stays archived, and nothing else in the record changes.
 *
 *   The registry is other people's data, so its shape is not trusted: a value without a list, an entry that
 *   is no object and an `archivedBy` that is no text stay as they are. An entry without `archivedAt` has no
 *   time, so under a name an account holds it stays and is not counted.
 * @structure settleWorkspaceArchivers(storage, nodeId, pseudonymOf) · settleOlderWorkspaceArchivers(storage, …)
 * @usage const { changed, older } = await settleWorkspaceArchivers(storage, nodeId, pseudonymOf);
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 59).
 */
import type { Storage } from '../../../storage/interface.js';
import { LeftNames, accountNamed, holdersFrom, type HolderRow } from '../../../storage/names-left.js';
import { UNCHANGED, updateMemoryRecord } from '../../record-cas.js';

interface Archived { archivedBy: string; archivedAt?: unknown }

const isArchived = (w: unknown): w is Archived => !!w && typeof w === 'object' && typeof (w as Archived).archivedBy === 'string';
const timeOf = (w: Archived): string | null => (typeof w.archivedAt === 'string' ? w.archivedAt : null);
/** The entries of a stored registry, or null for a value that holds no list of them. */
function entriesOf(value: unknown): unknown[] | null {
  const list = value && typeof value === 'object' ? (value as { workspaces?: unknown }).workspaces : null;
  return Array.isArray(list) ? list : null;
}

/** Since when each of these names is held, as the storage decides it for the other parts. */
async function holdersOf(storage: Storage, names: Iterable<string>, nodeId: string): Promise<Map<string, number>> {
  const rows: HolderRow[] = [];
  for (const name of new Set(names)) {
    const [owner, profile] = [await storage.getOwner(name), await storage.getGHII(`${name}@${nodeId}`)];
    if (owner) rows.push({ name, kind: 'owner', createdAt: owner.createdAt });
    if (profile) rows.push({ name, kind: 'profile', createdAt: profile.createdAt });
  }
  return holdersFrom(rows);
}

/** Replace the archiver of every entry `next` answers a pseudonym for, on the version read. Returns the entries changed. */
async function rewrite(storage: Storage, nodeId: string, next: (entry: Archived) => string | null): Promise<number> {
  let changed = 0;
  for (const row of await storage.listAllMemoryByKeyShape('organism.', '.meta.workspaces', { valueContains: `@${nodeId}`, includeArchived: true })) {
    if (!entriesOf(row.value)?.some(w => isArchived(w) && next(w) !== null)) continue;
    let here = 0;
    await updateMemoryRecord(storage, row.ownerGaii, row.key, rec => {
      const list = entriesOf(rec?.value);
      here = 0;
      const left = list?.map(w => {
        const pseudonym = isArchived(w) ? next(w) : null;
        if (pseudonym === null) return w;
        here++;
        return { ...(w as object), archivedBy: pseudonym };
      });
      return here ? { value: { ...(rec!.value as object), workspaces: left } } : UNCHANGED;
    });
    changed += here;
  }
  return changed;
}

/**
 * An archiver nobody holds any more takes the pseudonym. An entry archived before the account that holds
 * the name was made stays and is counted by that name in `older`.
 */
export async function settleWorkspaceArchivers(
  storage: Storage, nodeId: string, pseudonymOf: (name: string) => string,
): Promise<{ changed: number; older: Record<string, number> }> {
  const entries = (await storage.listAllMemoryByKeyShape('organism.', '.meta.workspaces', { valueContains: `@${nodeId}`, includeArchived: true }))
    .flatMap(r => entriesOf(r.value) ?? []).filter(isArchived);
  const named = entries.map(w => accountNamed(w.archivedBy, nodeId)).filter((n): n is string => n !== null);
  const names = new LeftNames(nodeId, await holdersOf(storage, named, nodeId), pseudonymOf);
  // Counts the entries older than their holder; the entries to change are decided once more on each write.
  const some = entries.filter(w => names.renamed(w.archivedBy, timeOf(w)) !== null).length > 0;
  const older = { ...names.older };
  const changed = some ? await rewrite(storage, nodeId, w => {
    const name = accountNamed(w.archivedBy, nodeId);
    return name !== null && names.gone(w.archivedBy) ? pseudonymOf(name) : null;
  }) : 0;
  return { changed, older };
}

/** The operator's decision on one name: the entries older than the account that holds it now, or all when nobody does. */
export async function settleOlderWorkspaceArchivers(storage: Storage, input: { name: string; nodeId: string; pseudonym: string }): Promise<number> {
  const { name, nodeId, pseudonym } = input;
  const since = (await holdersOf(storage, [name], nodeId)).get(name);
  if (since === -Infinity) return 0;
  return rewrite(storage, nodeId, w => {
    if (accountNamed(w.archivedBy, nodeId) !== name) return null;
    const at = timeOf(w);
    return since === undefined || (at !== null && new Date(at).getTime() < since) ? pseudonym : null;
  });
}

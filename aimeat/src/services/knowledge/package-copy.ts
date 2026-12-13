/**
 * @file src/services/knowledge/package-copy.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which record at a package's manifest key is "the" package, and where on this node a
 *   package can be stored: the one rule the public read, the catalogue, the operator's list, delete and
 *   review all use.
 *
 *   THE PACKAGE IS THE FIRST COPY. Of the records exactly at `packages/<id>/manifest`, the one written
 *   first. A package id is a server-made uuid, so the import writes its manifest before anybody can know
 *   the key, and any other account's record at that key is later (secaudit2026oct26).
 *
 *   EVERY NAMESPACE. An import by the person in person stores the package under their account's own
 *   identity (alice@node), an import by an agent under the agent's (claude#alice@node). The operator's
 *   list, delete and review read the agents and the operator's own namespace only, so a package imported
 *   in person was served to everyone and out of the operator's reach, and a younger record of an agent at
 *   its key took the operator's action instead (security review 2026-12-13, F-21dd9ee1de, F-1ac7f790f3).
 * @structure firstPackageCopy(rows, manifestKey) · packageNamespaces(storage, nodeId) ·
 *   findPackageCopy(storage, nodeId, manifestKey)
 * @usage
 *   const hit = await findPackageCopy(storage, config.nodeId, `packages/${id}/manifest`);
 * @version-history
 *   v1.0.0 — 2026-12-13 — firstPackageCopy moved here from routes/knowledge/helpers.ts so the operator's
 *     list (a service) uses it too; packageNamespaces and findPackageCopy are the namespaces the public
 *     read always searched, now shared with the operator's list, delete and review (security review
 *     2026-12-13, F-21dd9ee1de, F-1ac7f790f3).
 */
import type { Storage, MemoryRecord } from '../../storage/interface.js';

/**
 * The copy of a package's manifest that names the package: of the records exactly at `manifestKey`,
 * the one written first. The store returns rows in no set order, and a copy picked by scan order let a
 * younger record answer for another account's package and absorb its moderation (secaudit2026oct26).
 */
export function firstPackageCopy<T extends Pick<MemoryRecord, 'key' | 'createdAt' | 'ownerGaii'>>(rows: readonly T[], manifestKey: string): T | undefined {
  return rows.filter(r => r.key === manifestKey)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.ownerGaii.localeCompare(b.ownerGaii))[0];
}

/** Every namespace a package of this node can be stored in: each account's own identity and each agent's. */
export async function packageNamespaces(storage: Storage, nodeId: string): Promise<string[]> {
  const [owners, agents] = await Promise.all([storage.listOwners(), storage.listAgents()]);
  return [...owners.map(o => `${o.name}@${nodeId}`), ...agents.map(a => a.gaii)];
}

/** The package at `manifestKey`, whoever on this node stored it, by the first-copy rule; null when none. */
export async function findPackageCopy(storage: Storage, nodeId: string, manifestKey: string): Promise<MemoryRecord | null> {
  const rows = await storage.listMemoryForOwners(await packageNamespaces(storage, nodeId), { prefix: manifestKey });
  return firstPackageCopy(rows, manifestKey) ?? null;
}

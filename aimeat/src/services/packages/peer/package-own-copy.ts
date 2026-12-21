/**
 * @file src/services/packages/peer/package-own-copy.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one answer to "is this the owner's copy of upstream package G": the copy's
 *   `upstream.groupId` is G, and, when the caller knows where G comes from, `upstream.node` is that
 *   source. A pulled or imported copy lands in the owner's own group `name::owner`, which drops the
 *   upstream author and the source node, so an owner holds one package of a name and every reader of
 *   that group has to ask whether the package it found is the one it was asked about. Five places
 *   asked it four different ways (coherence review portion 29, C5): by node and group, by group only,
 *   by node only, and by name only, and the name-only and node-only answers took another author's
 *   same-named package for the copy (F-de5c7a7be2; C2).
 * @structure ownCopyGroupId(groupId, owner) · isCopyFrom(pkg, groupId, node?) · ownCopyOf(storage, owner, groupId, node?)
 * @usage
 *   const copy = await ownCopyOf(storage, owner, 'shop::alice', repo.nodeId);
 *   if (existing?.upstream && !isCopyFrom(existing, groupId, source.nodeId)) return conflict;
 * @version-history
 *   2026-12-21 — Initial (security review portion 29, F-de5c7a7be2, coherence C5).
 */
import type { Storage, PackageRecord } from '../../../storage/interface.js';
import { getPackageFor } from '../compose/package-read.js';

/** The group on this node an owner's pulled or imported copy of `groupId` (`name::author`) is stored in. */
export function ownCopyGroupId(groupId: string, owner: string): string {
    return `${groupId.split('::')[0]}::${owner}`;
}

/**
 * Is `pkg` a copy of upstream group `groupId`, and, when `node` is given, one that came from that
 * node? A package with no upstream (the owner's own) is no copy of anything.
 */
export function isCopyFrom(
    pkg: Pick<PackageRecord, 'upstream'> | null | undefined, groupId: string, node?: string | null,
): boolean {
    const up = pkg?.upstream;
    return !!up && up.groupId === groupId && (node === undefined || node === null || up.node === node);
}

/**
 * The owner's copy of upstream `groupId` (from `node`, when given): the latest published version of
 * their group `name::owner` when it is that copy, else null. Another author's package of the same
 * name, a copy from another node and the owner's own package all answer null.
 */
export async function ownCopyOf(
    storage: Storage, owner: string, groupId: string, node?: string | null,
): Promise<PackageRecord | null> {
    const pkg = await getPackageFor(storage, ownCopyGroupId(groupId, owner), owner);
    return isCopyFrom(pkg, groupId, node) ? pkg : null;
}

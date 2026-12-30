/**
 * @file src/services/place/manifest-copies.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Every stored copy of one manifest, and the spaces a manifest declares. A memory key is
 *   unique per holder, so `organism.<id>.w.<ws>.meta.manifest` can be stored by more than one account,
 *   and some rules read every copy: a space that any of them declares is declared, and a write guard
 *   that any of them sets holds.
 *
 *   A copy in an extension's own namespace is no copy of the manifest: an extension's namespace takes
 *   any key, and the members of the organism have no say in it. The rows are asked for by their exact
 *   key, so a number of other holders' rows never pushes the workspace's own out of the answer.
 * @structure manifestSpaces(value) · isManifestCopy(row, key) · manifestCopies(storage, key, opts)
 * @usage
 *   const copies = await manifestCopies(storage, `organism.${orgId}.w.${ws}.meta.manifest`);
 *   const spaces = copies.flatMap(r => manifestSpaces<WriteObjectType>(r.value));
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98).
 */
import type { MemoryRecord, Storage } from '../../storage/interface.js';
import { objectValue } from '../../utils/stored-value.js';

/**
 * The entries of a manifest value's `objectTypes`: a value or a list of another form declares nothing,
 * and an entry that is no object is left out. The fields of an entry are as they were stored, so each
 * use asks the type of the field it reads.
 */
export function manifestSpaces<T extends object = Record<string, unknown>>(value: unknown): T[] {
    const types = objectValue(value)?.objectTypes;
    return Array.isArray(types) ? types.flatMap(t => (objectValue(t) ? [t as T] : [])) : [];
}

/** Whether this row is a copy of the record at `key` that a person, an agent or the organism holds. */
export function isManifestCopy(row: Pick<MemoryRecord, 'key' | 'ownerGaii'>, key: string): boolean {
    return row.key === key && !row.ownerGaii.startsWith('ext:');
}

/**
 * Every copy of the manifest at `key` a person or an agent holds, by holder; the live ones unless
 * `archived` asks for all.
 */
export async function manifestCopies(
    storage: Pick<Storage, 'getMemoryByKeysAnyOwner'>, key: string, opts: { archived?: 'include' } = {},
): Promise<MemoryRecord[]> {
    return (await storage.getMemoryByKeysAnyOwner([key]))
        .filter(r => isManifestCopy(r, key) && (opts.archived === 'include' || !r.archived))
        .sort((a, b) => (a.ownerGaii < b.ownerGaii ? -1 : 1));
}

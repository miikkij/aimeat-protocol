/**
 * @file src/services/workspace/internal/share-target.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a workspace share names: `*` (the workspace), `space:<name>` or `<space>/<id>` (a
 *   page). A space's name is free text in the manifest (services/csm/manifest-schema.ts) and a page's id
 *   may hold a slash too, so only the manifest says where the name ends and the id begins, and one
 *   target can fit two spaces: with the spaces `a` and `a/b`, `a/b/r1` is the page `r1` of `a/b` and
 *   the page `b/r1` of `a`. The viewer joins `<space>/<id>` again and opens each of them
 *   (isDocPublicAt), so a rule about a shared page asks for every page the target fits.
 * @structure isShareTarget() · pagesOfTarget() · pageRecordAt() · pagesSharedBy()
 * @usage
 *   pagesOfTarget('Training materials/doc-1', spaceNames);              // [{ space, id }]
 *   await pagesSharedBy(storage, orgId, ws, manifest.objectTypes, key); // [{ space, id, base }]
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial. The share had three rules of its own for the same string: two
 *     refused or skipped a name with a space in it, so an HTML page of such a space was shared with
 *     no end date, and one cut the target at its first slash, so the page's label was not asked.
 */
import type { Storage } from '../../../storage/interface.js';
import { findWorkspaceRecord } from '../../place/find-record.js';

/** The longest target a share takes: a space's name and a page's id, each within a memory key. */
const TARGET_MAX = 1024;

/** Does this string have the form of a target? Whether the workspace has it is the manifest's to say. */
export function isShareTarget(t: string): boolean {
    if (t === '*') return true;
    if (t.length > TARGET_MAX) return false;
    if (t.startsWith('space:') && t.length > 'space:'.length) return true;
    // A slash with something before it and something after it; the name itself may begin with one.
    const slash = t.indexOf('/', 1);
    return slash > 0 && slash < t.length - 1;
}

/** Every page a `<space>/<id>` target fits among the declared space names; none when no space begins it. */
export function pagesOfTarget(target: string, spaceNames: Iterable<unknown>): Array<{ space: string; id: string }> {
    const out: Array<{ space: string; id: string }> = [];
    for (const space of new Set(spaceNames)) {
        if (typeof space !== 'string' || !space || !target.startsWith(`${space}/`)) continue;
        const id = target.slice(space.length + 1);
        if (id) out.push({ space, id });
    }
    return out;
}

/** The stored page under a memory key without its copy: the published copy first, then the draft. */
export async function pageRecordAt(storage: Storage, base: string): Promise<{ value: unknown } | null> {
    return (await findWorkspaceRecord(storage, `${base}.latest`)) ?? (await findWorkspaceRecord(storage, `${base}.draft`));
}

/**
 * The pages a target opens in this workspace, each with its memory key without the copy (`base`). A
 * target that fits one space names that page, stored or not. One that fits several names those that
 * are stored, and all of them when none is; only then is storage read.
 */
export async function pagesSharedBy(
    storage: Storage, orgId: string, ws: string,
    objectTypes: ReadonlyArray<{ name?: unknown; namespace?: unknown }> | undefined, target: string,
): Promise<Array<{ space: string; id: string; base: string }>> {
    const declared = (objectTypes ?? []).filter(o => o && typeof o.namespace === 'string');
    const fits = pagesOfTarget(target, declared.map(o => o.name)).map(p => ({
        ...p, base: `organism.${orgId}.w.${ws}.${declared.find(o => o.name === p.space)?.namespace as string}.${p.id}`,
    }));
    if (fits.length < 2) return fits;
    const stored = await Promise.all(fits.map(p => pageRecordAt(storage, p.base)));
    const found = fits.filter((_, i) => stored[i] !== null);
    return found.length ? found : fits;
}

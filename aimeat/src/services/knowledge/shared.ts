/**
 * @file src/services/knowledge/shared.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The knowledge packages another account shared with this caller: audience members or
 *   organism:<id> (services/knowledge-record/audience.ts), for the library's reach "Shared with you" (WP11;
 *   design canvas "Jaettu data", board Kirjasto-kirjautunut). The read that opens one is GET
 *   /v1/knowledge/:id, whose findSharedManifest (routes/knowledge/helpers.ts) admits the same caller by
 *   the same audience check, and the list passes the caller's classification reader as that read does,
 *   so the library never names a package the read would refuse.
 *
 *   ONE CACHED SCAN. The node's knowledge manifests that are not public are found by one value-free key
 *   scan over `packages/`, then read in bulk, and kept when their audience is members or an organism.
 *   Cached for the catalogue TTL and dropped on a catalogue change or a memory change under
 *   `packages/` (MEMORY_PACKAGES_TAG), as the public scan of GET /v1/catalogue/knowledge is.
 * @structure SharedKnowledgeManifest · sharedKnowledgeManifests · sharedKnowledgeFor
 * @usage const rows = await sharedKnowledgeFor({ storage, config }, req.auth, ownerName);
 * @version-history
 *   2026-12-27 — A package a moderator decided against is not listed; the cached scan is unchanged
 *     (consumer accounts phase 5).
 *   2026-12-25 — The key scan pages by the last row read (security review portion 59, F-bc9dc1a667).
 *   2026-12-13 — The cached scan is dropped only by a memory change under `packages/` or one that names
 *     no keys, not by every memory write on the node (decision 7 of 2026-12-13).
 *   2026-12-13 — A manifest is listed only when it is the first copy of its key on this node, so another
 *     account's younger record at a package's key is not listed as the package (decision 2 of
 *     2026-12-13). The cache key names the node.
 *   2026-11-04 — No empty answer for a storage without getMemoryByKeysAnyOwner: it is required on
 *     Storage (codebase analysis 2026-11-03, item D-e).
 *   2026-11-04 — The cached manifests carry MEMORY_ANY_LEVEL_TAG (codebase analysis 2026-11-03, item C4).
 *   v1.0.0 — 2026-11-02 — Initial (WP11).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, MemoryRecord } from '../../storage/interface.js';
import { cached, MEMORY_PACKAGES_TAG, TTL } from '../cache.js';
import { localAccountName } from '../../utils/gaii.js';
import { firstPackageCopies, packageDecided } from '../knowledge-record/package-copy.js';
import { packageAudienceOf, knowledgeAudienceAllows } from '../knowledge-record/audience.js';
import { readerFor } from '../classification/reader.js';
import { presentMemories } from '../classification/present-memory.js';
import type { AudienceAuth } from '../audience.js';

/** A knowledge package manifest shared with members or an organism, as stored. */
export type SharedKnowledgeManifest = MemoryRecord & { audience: string };

const SCAN_PAGE = 1000;

/**
 * Every knowledge manifest of the node whose audience is members or organism:<id>, and that is the
 * package at its key: the first copy of the key on this node, of any visibility (package-copy.ts). A
 * younger record another account wrote at a package's key was listed as a package of its own under the
 * same id (decision 2 of 2026-12-13). Cached.
 */
export async function sharedKnowledgeManifests(storage: Storage, nodeId: string): Promise<SharedKnowledgeManifest[]> {
    return cached(`cat:knowledge:shared-manifests:${nodeId}`, TTL.catalogue, async () => {
        const keys = new Set<string>();
        for (let after: { key: string; ownerGaii: string } | undefined; ;) {
            const { items } = await storage.listAllMemoryMeta({ prefix: 'packages/', limit: SCAN_PAGE, after, excludeVersionRows: true });
            for (const r of items) {
                if (r.key.endsWith('/manifest') && r.visibility !== 'public' && r.tags?.includes('knowledge-package') && !r.tags.includes('data-package')) keys.add(r.key);
            }
            if (items.length < SCAN_PAGE) break;
            after = items.at(-1);
        }
        const out: SharedKnowledgeManifest[] = [];
        for (const rec of (await firstPackageCopies(storage, nodeId, [...keys])).values()) {
            if (rec.visibility === 'public' || (rec.value as { type?: unknown } | null)?.type !== 'knowledge-package') continue;
            const audience = packageAudienceOf(rec.value);
            if (audience === 'members' || audience.startsWith('organism:')) out.push({ ...rec, audience });
        }
        return out;
        // Manifests of every level are read, all under packages/, so a memory change drops this when it
        // names a key there or names no keys (services/process/cache-invalidation.ts; decision 7 of 2026-12-13).
    }, [MEMORY_PACKAGES_TAG, 'domain:catalogue']);
}

/**
 * The shared knowledge packages `auth` may read, of accounts other than `ownerName`, through the
 * caller's classification reader. Empty for a caller that is no account of this node.
 */
export async function sharedKnowledgeFor(
    deps: { storage: Storage; config: AimeatConfig }, auth: (AudienceAuth & { roles?: readonly string[] }) | null | undefined, ownerName: string,
): Promise<SharedKnowledgeManifest[]> {
    if (!auth || !ownerName) return [];
    const kept: SharedKnowledgeManifest[] = [];
    for (const m of await sharedKnowledgeManifests(deps.storage, deps.config.nodeId)) {
        const author = localAccountName(m.ownerGaii);
        if (author === ownerName || packageDecided(m)) continue;
        if (await knowledgeAudienceAllows(deps.storage, m.audience, auth, author)) kept.push(m);
    }
    return presentMemories(readerFor(deps, auth as Parameters<typeof readerFor>[1]), kept);
}

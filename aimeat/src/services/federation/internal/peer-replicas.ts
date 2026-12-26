/**
 * @file src/services/federation/internal/peer-replicas.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The memory copies a peer sent this node (`replica:<peer>:`), when its link ends: turned
 *   into copies that run out with the grace (`expiring:<peer>:`), or deleted.
 * @structure settleReplicas() · removeExpiringReplicas()
 * @version-history
 *   2026-12-24 — A copy in its grace has no life of its own beside it (replica-life.ts; Jouni, 2026-12-24).
 *   v1.0.0 — 2026-12-23 — settleReplicas moved out of peer-remove.ts for the end of the grace (peer-end.ts),
 *     and moves each copy in one transaction (portion 48); removeExpiringReplicas (security review portion 46).
 */
import type { Storage } from '../../../storage/interface.js';
import { parseGaiiLoose } from '../../../utils/gaii.js';
import { logger } from '../../../utils/logger.js';

/** Replicas read per listing call while de-peering converts them, and the paging loop's stop. */
const REPLICA_PAGE_SIZE = 200;
const REPLICA_MAX_PAGES = 10_000;

/**
 * What becomes of the replicas a removed peer sent (`replica:<peer>:` across every owner principal).
 *
 * THE SCAN IS BY KEY PREFIX ACROSS EVERY OWNER. A replica is stored under the SENDING node's
 * principal (`agent#owner@<peer>`), which no code path writes into the agents table, so the
 * listAgents() walk used until 2026-10-20 visited none of them: de-peering converted nothing and the
 * copies stayed public for ever (secaudit 2026-10, replica retention).
 *
 * 'grace' renames every replica to `expiring:<peer>:`, which ages out after the de-peering grace.
 * 'emergency' deletes the replicas of the peer's own people at once, and gives a replica the peer
 * saved home for a person or agent of this node (push-home) the same expiring copy as the grace path,
 * so the person keeps their own record through the grace (secaudit2026oct26).
 *
 * A COPY MOVES WHOLE OR NOT AT ALL. The peer may take a record back while this runs, and two of these may
 * run at once (peer-end.ts settleAfterStore). So the copy that was read is deleted first, and the expiring
 * one is written only when that delete removed it: written first, it brought a record back that the peer
 * had been told was removed (security review portion 48).
 *
 * Every copy is tried. An emergency that could not take one throws after the last, so its caller runs again.
 */
export async function settleReplicas(storage: Storage, nodeId: string, mode: 'grace' | 'emergency'): Promise<{ expired: number; removed: number }> {
    const replicaPrefix = `replica:${nodeId}:`;
    let expired = 0;
    let removed = 0;
    const failed: unknown[] = [];
    for (let page = 0, offset = 0; page < REPLICA_MAX_PAGES; page++) {
        const rows = (await storage.listAllMemory({ prefix: replicaPrefix, limit: REPLICA_PAGE_SIZE, offset })).items;
        if (rows.length === 0) break;
        // Rows left in place: a converted or deleted row is out of the next listing, so the window
        // only has to step over what stayed.
        // One that somebody else deleted meanwhile is out of it too, and one a newer replicate replaced stays.
        let kept = 0;
        const stillHere = async (mem: { ownerGaii: string; key: string }): Promise<boolean> => !!(await storage.getMemory(mem.ownerGaii, mem.key));
        for (const mem of rows) {
            try {
                if (mode === 'emergency' && parseGaiiLoose(mem.ownerGaii).node === nodeId) {
                    if (await storage.deleteMemory(mem.ownerGaii, mem.key)) removed++;
                    else if (await stillHere(mem)) kept++;
                    continue;
                }
                const moved = await storage.transaction(async () => {
                    if (!await storage.deleteMemoryIfVersion(mem.ownerGaii, mem.key, mem.version)) return false;
                    await storage.setMemory({
                        ...mem,
                        key: `expiring:${nodeId}:${mem.key.slice(replicaPrefix.length)}`,
                        tags: [...mem.tags.filter(t => !t.startsWith('replica:')), `expiring:${nodeId}`],
                        updatedAt: new Date().toISOString(),
                        // The grace counts from now, so the copy's own life (replica-life.ts) ends here.
                        ttlHours: null,
                    });
                    return true;
                });
                if (moved) expired++;
                else if (await stillHere(mem)) kept++;
            } catch (err) {
                kept++;
                failed.push(err);
                logger.warn('De-peering: a replica could not be converted, continuing', {
                    peer: nodeId, key: mem.key, owner: mem.ownerGaii, error: String(err),
                });
            }
        }
        if (rows.length < REPLICA_PAGE_SIZE) break;
        offset += kept;
    }
    // A grace has an end that takes what it could not mark. After an emergency nothing does, so the
    // caller must know: it keeps the peer listed, or owed, and runs this again.
    if (mode === 'emergency' && failed.length) {
        throw new Error(`${failed.length} memory ${failed.length === 1 ? 'copy' : 'copies'} from ${nodeId} could not be removed: ${String(failed[0])}`, { cause: failed[0] });
    }
    return { expired, removed };
}

/**
 * The grace is over: the copies of the peer's own people go now, and not when the hourly sweep next counts
 * their age. A copy the peer saved home for a person or agent of this node keeps its own time, counted by
 * that sweep: an emergency removal began it only now. Answers how many went.
 */
export async function removeExpiringReplicas(storage: Storage, nodeId: string): Promise<number> {
    let removed = 0;
    for (let page = 0, offset = 0; page < REPLICA_MAX_PAGES; page++) {
        const rows = (await storage.listAllMemoryMeta({ prefix: `expiring:${nodeId}:`, limit: REPLICA_PAGE_SIZE, offset })).items;
        let kept = 0;
        for (const row of rows) {
            if (parseGaiiLoose(row.ownerGaii).node === nodeId && await storage.deleteMemory(row.ownerGaii, row.key)) removed++;
            else kept++;
        }
        if (rows.length < REPLICA_PAGE_SIZE) break;
        offset += kept;
    }
    return removed;
}

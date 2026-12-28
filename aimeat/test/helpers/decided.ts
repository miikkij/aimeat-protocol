/**
 * @file test/helpers/decided.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A node's decision against one target, stored as a moderator's review leaves it: a flag at
 *   `actioned`, decided for the node.
 * @structure decide(storage, targetType, targetId, over?)
 * @usage const flagId = await decide(storage, 'extension', 'alice-tools', { contentOwner: 'alice@node' });
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 85).
 */
import { randomUUID } from 'node:crypto';
import type { FlagRecord, Storage } from '../../src/storage/interface.js';

/** Store the decision and answer its flag id. */
export async function decide(
    storage: Storage, targetType: FlagRecord['targetType'], targetId: string, over: Partial<FlagRecord> = {},
): Promise<string> {
    const at = new Date().toISOString();
    const id = `flag-${randomUUID()}`;
    await storage.createFlag({
        id, targetType, targetId, flaggedBy: 'bob', reason: 'illegal', status: 'active', createdAt: at,
        ...(over.contentOwner ? { contentOwner: over.contentOwner } : {}),
    });
    await storage.updateFlag(id, {
        status: 'actioned', reviewedBy: 'mallory', reviewedAt: at, reviewedAs: 'node', reviewNote: 'it breaks the rules', ...over,
    });
    return id;
}

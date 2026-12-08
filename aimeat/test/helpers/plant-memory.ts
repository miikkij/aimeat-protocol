/**
 * @file test/helpers/plant-memory.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Put a memory record straight into the database of the node under test, as an older node
 *   could have left it. For a record no memory route writes any more (a service-owned key such as
 *   `workflows.`, utils/reserved-keys.ts): a suite that proves what the node does with a record saved
 *   before a change has no other way to put one there. The server's database is found as
 *   helpers/server-db.ts finds it, so a lane of the runner writes its own.
 * @structure plantMemoryRecord(ownerGhii, key, value)
 * @usage await plantMemoryRecord(`${owner}@${NODE_ID}`, 'workflows.def.old', def);
 * @version-history
 *   v1.0.0 — 2026-12-08 — Initial (security review of workflow pipelines L2: `workflows.` is service-owned).
 */
import { pinnedSqlitePath, serverDbUrl } from './server-db.js';
import { createStorage, type StorageProvider } from '../../src/storage/storage-factory.js';

let opened: Promise<Awaited<ReturnType<typeof createStorage>>> | null = null;

/** Write one memory record of `ownerGhii`, one version above the stored one (or version 1). */
export async function plantMemoryRecord(ownerGhii: string, key: string, value: unknown): Promise<void> {
    opened ??= (async () => {
        const provider = (process.env.AIMEAT_DB ?? 'memory') as StorageProvider;
        const dbUrl = serverDbUrl();
        const sqlitePath = pinnedSqlitePath();
        if (!((provider === 'sqlite' && sqlitePath) || (provider === 'postgres-kysely' && dbUrl))) {
            throw new Error(`backend "${provider}" is not reachable from this process`);
        }
        return createStorage({ provider, sqlitePath, dbUrl });
    })();
    const storage = await opened;
    const prior = await storage.getMemory(ownerGhii, key);
    const now = new Date().toISOString();
    await storage.setMemory({
        key, ownerGaii: ownerGhii, value, visibility: 'private', tags: prior?.tags ?? [], ttlHours: null,
        version: (prior?.version ?? 0) + 1, createdAt: prior?.createdAt ?? now, updatedAt: now,
    } as Parameters<typeof storage.setMemory>[0]);
}

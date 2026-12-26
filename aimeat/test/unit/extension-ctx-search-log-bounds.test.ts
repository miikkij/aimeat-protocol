/**
 * @file test/unit/extension-ctx-search-log-bounds.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two core capabilities of the sandbox context (security review portion 26, FY1).
 *
 *   F-18bef33d78: ctx.memory.search loaded every matching record of the namespace into the node's
 *   memory, however large. A match larger than the sandbox's memory ceiling (which the script could
 *   never have received) is now refused before any value is read, with SEARCH_TOO_LARGE.
 *   F-ecca487478: ctx.log merged the script's data into the log line's own fields, so a script set
 *   node_id. The data now sits under `ext_data`.
 *
 *   Uses kept: a search under the ceiling answers every record, as before; a log line keeps its data.
 * @usage cd aimeat && pnpm exec vitest run test/unit/extension-ctx-search-log-bounds.test.ts
 * @version-history
 *   2026-12-18 — Initial (security review portion 26, FY1).
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { buildExtensionCtx } from '../../src/services/extension/internal/ctx.js';
import { loadConfig } from '../../src/config.js';
import { logger } from '../../src/utils/logger.js';

const CAPS = { network: false, ai: false, email: false, payments: false, declared: true };

async function namespaceOf(storage: SqliteStorage, owner: string, count: number, valueKb: number): Promise<void> {
    const at = new Date().toISOString();
    for (let i = 0; i < count; i++) {
        await storage.setMemory({ key: `item.${i}`, ownerGaii: owner, value: { pad: 'x'.repeat(valueKb * 1024) }, visibility: 'public',
            tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at } as never);
    }
}

function ctxFor(storage: SqliteStorage, config: ReturnType<typeof loadConfig>['config'], owner: string) {
    return buildExtensionCtx({ capabilities: CAPS, config, storage: storage as never, extMemoryOwner: owner,
        caller: { gaii: `alice@${config.nodeId}`, owner: 'alice', roles: ['owner'] } as never, extConfig: {}, logPrefix: '[ext:collector]' });
}

afterEach(() => vi.restoreAllMocks());

describe('ctx.memory.search', () => {
    it('refuses, before any value is read, a match larger than the sandbox memory ceiling', async () => {
        const config = { ...loadConfig().config, extensionMaxMemoryMb: 1 };
        const storage = new SqliteStorage(':memory:');
        await namespaceOf(storage, 'ext:collector', 6, 200);   // about 1.2 MB under item.
        const list = vi.spyOn(storage, 'listMemory');
        await expect(ctxFor(storage, config, 'ext:collector').memory.search('item.')).rejects.toThrow(/^SEARCH_TOO_LARGE: /);
        expect(list).not.toHaveBeenCalled();
        storage.close();
    });

    it('answers every record of a match under the ceiling, as before', async () => {
        const config = { ...loadConfig().config, extensionMaxMemoryMb: 1 };
        const storage = new SqliteStorage(':memory:');
        await namespaceOf(storage, 'ext:collector', 4, 200);   // about 0.8 MB
        const found = await ctxFor(storage, config, 'ext:collector').memory.search('item.');
        expect(found.map(r => r.key).sort()).toEqual(['item.0', 'item.1', 'item.2', 'item.3']);
        storage.close();
    });
});

describe('ctx.log', () => {
    it('puts the script\'s data under ext_data, so it cannot set the line\'s own fields', () => {
        const info = vi.spyOn(logger, 'info').mockImplementation((() => logger) as never);
        const config = loadConfig().config;
        const storage = new SqliteStorage(':memory:');
        ctxFor(storage, config, 'ext:collector').log.info('hello', { node_id: 'forged-node', n: 1 });
        expect(info).toHaveBeenCalledWith('[ext:collector] hello', { ext_data: { node_id: 'forged-node', n: 1 } });
        storage.close();
    });

    it('a line without data is logged without metadata, as before', () => {
        const info = vi.spyOn(logger, 'info').mockImplementation((() => logger) as never);
        const storage = new SqliteStorage(':memory:');
        ctxFor(storage, loadConfig().config, 'ext:collector').log.info('plain');
        expect(info).toHaveBeenCalledWith('[ext:collector] plain', undefined);
        storage.close();
    });
});

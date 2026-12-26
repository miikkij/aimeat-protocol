/**
 * @file test/unit/dataproduct-extension-source-slot.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A data product's extension source runs a sandbox for a request (a product defined,
 *   previewed or refreshed on POST and GET /v1/dataproducts and the MCP tool aimeat_dataproduct), and
 *   took no slot of the node's run pool, so parallel previews held as many sandboxes as requests, past
 *   the account's share (coherence review portion 26, C3). The run now takes a slot on the owner's
 *   share and waits for one when the share is full, as the AI provider's run does.
 *
 *   The sandbox run stands in here; the slot, the source and the wait are real.
 *   Use kept: both sources answer their rows; the second waits, it is not refused.
 * @usage cd aimeat && pnpm exec vitest run test/unit/dataproduct-extension-source-slot.test.ts
 * @version-history
 *   2026-12-18 — Initial (coherence review portion 26, C3).
 */
import { describe, it, expect, vi } from 'vitest';

let now = 0, most = 0;
vi.mock('../../src/services/extension/system-run.js', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    runExtensionActionAsSystem: async () => {
        now++; most = Math.max(most, now);
        try {
            await new Promise(r => setTimeout(r, 300));
            return { result: { rows: [{ a: 1 }, { a: 2 }] }, labelSources: [] };
        } finally { now--; }
    },
}));

const { SqliteStorage } = await import('../../src/storage/providers/sqlite/index.js');
const { readExtensionSource } = await import('../../src/services/dataproduct/internal/sources-io.js');
const { loadConfig } = await import('../../src/config.js');

describe('a data product extension source', () => {
    it('takes a run slot on the owner\'s share: with a share of one, two builds run one after the other and both answer', async () => {
        const config = { ...loadConfig().config, extensionRunSlotsPerAccount: 1 };
        const storage = new SqliteStorage(':memory:');
        const ghii = `alice@${config.nodeId}`;
        const caller = { principal: ghii, owner: 'alice', ownerGhii: ghii, has: () => true } as never;
        const call = (id: string) => readExtensionSource({
            deps: { storage: storage as never, config } as never, caller,
            spec: { id, kind: 'extension', ext: 'lister', action: 'list', rows_at: 'rows' } as never, productName: 'stock',
        });
        const [a, b] = await Promise.all([call('one'), call('two')]);
        expect(most).toBe(1);
        expect(a.rows.length).toBe(2);
        expect(b.rows.length).toBe(2);
        storage.close();
    }, 30_000);
});

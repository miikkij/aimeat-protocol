/**
 * @file test/unit/dataproduct-extension-source-failed-read.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An agent builds a data product from an extension action, and the read that decides whom the
 *   run acts for fails (services/dataproduct/internal/sources-io.ts readExtensionSource). The run slot of
 *   the account is free after it, so later runs are not refused.
 *   Use kept: with the read working again, the same build takes a slot, answers its rows and gives it back.
 * @usage cd aimeat && pnpm exec vitest run test/unit/dataproduct-extension-source-failed-read.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 87).
 */
import { describe, it, expect, vi } from 'vitest';

const during: number[] = [];
vi.mock('../../src/services/extension/system-run.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  runExtensionActionAsSystem: async () => {
    during.push((await import('../../src/services/extension-record/run-slots.js')).runSlotsInUse());
    return { result: { rows: [{ a: 1 }, { a: 2 }] }, labelSources: [] };
  },
}));

const { SqliteStorage } = await import('../../src/storage/providers/sqlite/index.js');
const { readExtensionSource } = await import('../../src/services/dataproduct/internal/sources-io.js');
const { runSlotsInUse } = await import('../../src/services/extension-record/run-slots.js');
const { loadConfig } = await import('../../src/config.js');

describe('a data product extension source whose first read fails', () => {
  it('gives no slot away: every slot of the account is free, and the next build runs', async () => {
    const config = { ...loadConfig().config, extensionRunSlotsPerAccount: 2 };
    const storage = new SqliteStorage(':memory:');
    const ghii = `alice@${config.nodeId}`;
    const caller = { kind: 'agent', principal: `helper#${ghii}`, owner: 'alice', ownerGhii: ghii, has: () => true } as never;
    const build = () => readExtensionSource({
      deps: { storage: storage as never, config } as never, caller,
      spec: { id: 'one', kind: 'extension', ext: 'lister', action: 'list', rows_at: 'rows' } as never, productName: 'stock',
    });
    const read = vi.spyOn(storage, 'getMemory').mockRejectedValue(new Error('the database did not answer'));
    for (let i = 0; i < 2; i++) await expect(build()).rejects.toThrow('the database did not answer');
    expect(runSlotsInUse()).toBe(0);
    read.mockRestore();

    expect((await build()).rows).toHaveLength(2);
    expect(during, 'the run itself held one slot').toEqual([1]);
    expect(runSlotsInUse()).toBe(0);
    storage.close();
  }, 30_000);
});

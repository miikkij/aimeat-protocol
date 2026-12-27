/**
 * @file test/unit/ai-legacy-address-slashes.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The address in an owner's older AI settings record is text the owner stored, up to the
 *   size of a memory value. Reading it takes one pass: `replace(/\/+$/, '')` took quadratic time on a
 *   long run of slashes with a character after it, and the node answered nobody meanwhile. An address
 *   that ends in slashes still becomes the same provider.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ai-legacy-address-slashes.test.ts
 * @version-history
 *   2026-12-27 — Initial, with the fix (CodeQL js/polynomial-redos).
 */
import { describe, it, expect, afterEach } from 'vitest';
import { aiUnitNode, type AiUnitNode } from '../helpers/ai-unit-node.js';
import { cpuMsAsync } from '../helpers/thread-cpu.js';
import { providersForOwner } from '../../src/services/ai/provider-store.js';

let node: AiUnitNode;
afterEach(async () => { await node?.close(); });

/** A node whose owner has the older settings record with this address. */
async function withAddress(nodeId: string, baseUrl: string): Promise<void> {
  node = await aiUnitNode({ nodeId, settings: null });
  await node.record('openrouter.settings', { provider: 'custom', baseUrl, enabled: true });
}

describe('the address in an owner\'s older AI settings', () => {
  it('loses the slashes at its end', async () => {
    await withAddress('aimeat-ai-slashes-1', 'https://ai.example/v1///');
    const { owner } = await providersForOwner(node.storage, node.config, node.owner);
    expect(owner.map(p => p.baseUrl)).toEqual(['https://ai.example/v1']);
  });

  it('is read in one pass, whatever it holds', async () => {
    await withAddress('aimeat-ai-slashes-2', `https://ai.example${'/'.repeat(200_000)}x`);
    const spent = await cpuMsAsync(() => providersForOwner(node.storage, node.config, node.owner));
    expect(spent).toBeLessThan(2000);
  });
});

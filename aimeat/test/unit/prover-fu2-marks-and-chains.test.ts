/**
 * @file test/unit/prover-fu2-marks-and-chains.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Proof run 2 on portion 47, unit FU: the marks `lapsed` and `revoked` in the order cleanup, then removal
 *   under another id with the same key (services/peer/origin.ts), and a holder's revocation of a credential that
 *   was made again with the same serial and a later end (services/federation/publications/internal/chain-record.ts).
 * @usage node node_modules/vitest/vitest.mjs run test/unit/prover-fu2-marks-and-chains.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 47).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { net, newNode, deps, issue, narrow, ask, gateCode, type Answer, type Node } from './publication-harness.js';

vi.mock('../../src/utils/url-validator.js', async orig => ({
  ...await orig<typeof import('../../src/utils/url-validator.js')>(),
  safeFetch: (url: string, init: never) => net.fetch(url, init),
  validateOutboundUrl: async () => ({ valid: true }),
}));

import { generateKeyPair } from '../../src/auth/keypair.js';
import { createPublication } from '../../src/services/federation/publications/publisher.js';
import { revokeNarrowedOp } from '../../src/services/federation/publications/holder-ops.js';
import { forgetPeer, removedByOperator } from '../../src/services/peer/origin.js';
import { deriveTierFlags } from '../../src/services/federation-record/tiers.js';

const DAY = 86_400_000;
let node: Node;
beforeEach(async () => { net.reset(); node = await newNode(); });

describe('a server the operator removed', () => {
  /** A join with nobody asked, and the end of that peering by the operator or by this node's cleanup. */
  async function joined(id: string, key: string, at: string): Promise<void> {
    const row = { nodeId: id, url: 'https://shop.example', publicKey: key, status: 'active', addedAt: at, lastSeen: at, ...deriveTierFlags('visiting'), tier: 'visiting' };
    await node.storage.saveFederationPeer(row as never);
    await node.storage.createPeeringRequest({ id: `r-${id}`, fromNodeId: id, fromNodeUrl: row.url, targetUrl: row.url, publicKey: key, message: '', status: 'auto_approved', tier: 'visiting', createdAt: at, updatedAt: at } as never);
  }
  const ended = async (id: string, byOperator: boolean) => { await forgetPeer(node.storage, id, { byOperator }); await node.storage.deleteFederationPeer(id); };

  it('does not come in under an earlier id of its own that a cleanup ended before the removal', async () => {
    const ago = (d: number) => new Date(Date.now() - d * DAY).toISOString();
    await joined('shop-old', 'key-one', ago(90));
    await ended('shop-old', false);
    await joined('shop-new', 'key-one', ago(5));
    expect(await removedByOperator(node.storage, { nodeId: 'shop-old', publicKey: 'key-one' }), 'nobody removed it yet').toBe(false);
    await new Promise(r => setTimeout(r, 5));
    await ended('shop-new', true);
    expect(await removedByOperator(node.storage, { nodeId: 'shop-new', publicKey: 'key-one' })).toBe(true);
    expect(await removedByOperator(node.storage, { nodeId: 'shop-third', publicKey: 'key-one' })).toBe(true);
    expect(await removedByOperator(node.storage, { nodeId: 'shop-old', publicKey: 'key-one' }), 'the same server under its earlier id').toBe(true);
  });
});

describe('a holder\'s revocation', () => {
  it('holds for a credential made again with the same serial and a later end', async () => {
    await createPublication(deps(node), 'alice', { id: 'manual', title: 'M', narrowing: true });
    const A = await generateKeyPair(); const B = await generateKeyPair(); const C = await generateKeyPair();
    const a = await issue(node, 'alice', A, { may_narrow: true, days: 30 });
    const end = (d: number) => new Date(Date.now() + d * DAY).toISOString();
    const first = await narrow(a, A, B, 'b-serial', { expires_at: end(1) });
    const renewed = await narrow(a, A, B, 'b-serial', { expires_at: end(20) });
    for (const c of [first, renewed]) expect((await revokeNarrowedOp(deps(node), await ask(node, 'alice', 'manual', a, A), c[1]) as unknown as Answer).ok).toBe(true);
    expect(await gateCode(node, 'alice', 'manual', renewed, B)).toBe('CREDENTIAL_REVOKED');
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 2 * DAY });
    try {
      // Any later revocation of the partner writes the record again.
      const other = await narrow(a, A, C, 'c-serial', { expires_at: end(5) });
      expect((await revokeNarrowedOp(deps(node), await ask(node, 'alice', 'manual', a, A), other[1]) as unknown as Answer).ok).toBe(true);
      expect(await gateCode(node, 'alice', 'manual', renewed, B), 'the partner revoked it').toBe('CREDENTIAL_REVOKED');
    } finally { vi.useRealTimers(); }
  });
});

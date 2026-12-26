/**
 * @file test/unit/member-act-receipt-pq.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A receipt for a forwarded call decides morsels and money, so it carries the server's
 *   ML-DSA-65 signature beside its Ed25519 one (services/federation/member-act/wire.ts, receipt-pq.ts;
 *   security review portion 46). Run through forwardToolCall, the way a person's call goes out:
 *   1. A server that has sent the signature once may not leave it out, and a wrong one is refused.
 *   2. A server of an older version, whose requests are signed so and whose receipts are not, keeps working.
 *   3. A server whose ML-DSA-65 key this home does not hold keeps working, signed or not.
 * @usage cd aimeat && pnpm exec vitest run test/unit/member-act-receipt-pq.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 46, the lead at member-act/wire.ts:150).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import type { PeerInfo } from '../../src/services/federation.js';

const HOME = 'aimeat-unit-home-rpq';
const PERSON = `alice@${HOME}`;
let change: (r: Record<string, unknown>) => Record<string, unknown> = r => r;
let key: { publicKey: string; privateKey: string };

vi.mock('../../src/utils/peer-fetch.js', async (orig) => ({
  ...(await orig<object>()),
  peerFetch: async (url: string, init: { body: string }) => {
    const b = JSON.parse(init.body) as Record<string, string>;
    const node = new URL(url).hostname.replace('.test', '');
    const receipt = await signReceipt(key.privateKey, {
      request_id: b.request_id, node, home: HOME, ghii: b.ghii, agent: b.agent, tool: b.tool, status: 200, result_hash: inputHash({ found: 1 }), at: new Date().toISOString(),
    });
    const json = { data: { ok: true, status: 200, result: { found: 1 }, memberships: [], receipt: change({ ...receipt }) } };
    return { ok: true, status: 200, headers: new Headers(), text: JSON.stringify(json), json };
  },
}));
vi.mock('../../src/services/federation/member-act/internal/consent.js', async (orig) => ({ ...(await orig<object>()), hasActConsent: async () => true }));
vi.mock('../../src/services/identity/person-store.js', async (orig) => ({ ...(await orig<object>()), homeLogOf: async () => ({ id: undefined }) }));
vi.mock('../../src/services/usage/usage-buffer.js', async (orig) => ({ ...(await orig<object>()), recordUsageCall: () => {} }));

const { forwardToolCall } = await import('../../src/services/federation/member-act/forward.js');
const { signReceipt, inputHash, receiptMessage } = await import('../../src/services/federation/member-act/wire.js');
const { deriveNodeMlDsaKey, mlDsaSign, mlDsaVerify } = await import('../../src/auth/node-pq-key.js');
const { generateKeyPair } = await import('../../src/auth/keypair.js');
const { createStorage } = await import('../../src/storage/storage-factory.js');

let storage: Storage;
const config = { nodeId: HOME, baseUrl: 'http://home.test', federationTimeoutMs: 1000, memberActWaitMs: 1000 } as unknown as AimeatConfig;
const peers = new Map<string, PeerInfo>();
const peerOf = (nodeId: string, pinned: boolean) => {
  peers.set(nodeId, { nodeId, url: `https://${nodeId}.test`, status: 'active', publicKey: key.publicKey, ...(pinned ? { pqPublicKey: deriveNodeMlDsaKey(key.privateKey).publicKey } : {}) } as PeerInfo);
  return nodeId;
};
const call = async (node: string) => {
  const out = await forwardToolCall({ storage, config, peers } as never, { ownerGhii: PERSON, principal: PERSON, scopes: ['*'] } as never, { node, tool: 'aimeat_discover', input: { query: 'x' } } as never) as { ok: boolean; code?: string; error?: string };
  return out.ok ? 'ok' : out.code ?? out.error;
};
const without = (r: Record<string, unknown>) => Object.fromEntries(Object.entries(r).filter(([k]) => k !== 'pq_signature'));

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
  key = await generateKeyPair();
  await storage.setNodeKey(key.publicKey, key.privateKey);
}, 60_000);
afterAll(async () => { await (storage as unknown as { close?: () => void | Promise<void> }).close?.(); });

describe('the post-quantum signature of a receipt', () => {
  it('is on every receipt this server signs, over the same text', async () => {
    const r = await signReceipt(key.privateKey, { request_id: 'fa-12345678', node: 'n', home: HOME, ghii: PERSON, agent: PERSON, tool: 't', status: 200, result_hash: 'h', at: '2026-12-23T00:00:00.000Z' });
    expect(mlDsaVerify(deriveNodeMlDsaKey(key.privateKey).publicKey, receiptMessage(r), r.pq_signature!)).toBe(true);
  });

  it('is asked for once the server has sent it, and a wrong one is refused', async () => {
    const node = peerOf('visit-new', true);
    change = r => r;
    expect(await call(node)).toBe('ok');
    change = without;
    expect(await call(node)).toBe('BAD_RECEIPT');
    const other = deriveNodeMlDsaKey((await generateKeyPair()).privateKey);
    change = r => ({ ...r, pq_signature: mlDsaSign(other, receiptMessage(r as never)) });
    expect(await call(node)).toBe('BAD_RECEIPT');
    change = r => r;
    expect(await call(node)).toBe('ok');
  });

  it('is not asked from a server of an older version, nor from one whose key is not held here', async () => {
    change = without;
    const older = peerOf('visit-older', true);
    expect(await call(older)).toBe('ok');
    expect(await call(older)).toBe('ok');
    const unpinned = peerOf('visit-unpinned', false);
    expect(await call(unpinned)).toBe('ok');
    change = r => r;
    expect(await call(unpinned)).toBe('ok');
  });
});

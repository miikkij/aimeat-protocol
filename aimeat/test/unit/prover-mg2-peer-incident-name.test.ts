/**
 * @file test/unit/prover-mg2-peer-incident-name.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The erasure of an account takes the person out of the federation incidents too
 *   (services/peer/incidents.ts): the package paths name the asker by the bare account name, as the
 *   actor and in the sentence of a failed key proof.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-mg2-peer-incident-name.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect, vi } from 'vitest';

const state = vi.hoisted(() => ({ card: null as unknown }));
vi.mock('../../src/services/node/card.js', async orig => ({
  ...await orig<typeof import('../../src/services/node/card.js')>(),
  readNodeCard: async () => state.card,
}));

import { generateKeyPairSync } from 'node:crypto';
import { twoProviders, people, NODE } from './erasure-test-kit.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { linkPackagePeer } from '../../src/services/packages/peer/package-peer-register.js';
import { everySecurityIncident, type SecurityIncidentValue } from '../../src/services/security-incident.js';
import type { AimeatConfig } from '../../src/config.js';
import type { PeerInfo } from '../../src/services/federation.js';

const { names, storageOf } = twoProviders(['sqlite']);
const config = { nodeId: NODE } as AimeatConfig;
const newKey = () => (generateKeyPairSync('ed25519').publicKey.export({ format: 'der', type: 'spki' }) as Buffer).subarray(-32).toString('base64');

describe.each(names)('%s', (backend) => {
  it.each(['proof-failed', 'id-held'])('the incident %s names nobody after the erasure', async (kind) => {
    const s = storageOf(backend);
    const p = await people(s);
    const nodeId = `shop-${kind}.example`;
    const key = newKey();
    const peers = new Map<string, PeerInfo>();
    state.card = { ok: true, nodeId, publicKey: newKey() };
    if (kind === 'id-held') peers.set(nodeId, { nodeId, url: 'https://held.example', publicKey: newKey(), status: 'active' } as PeerInfo);
    // As services/packages/distribution/distribution-groups.ts calls it for the person who adds the node.
    const out = await linkPackagePeer({ storage: s, peers, timeoutMs: 1000, thisNodeId: NODE }, nodeId,
      { url: `https://${nodeId}`, public_key: key }, { source: 'package-grant', by: p.alice }, { pendingWhenUnreachable: true });
    expect(out).toMatchObject({ ok: false, code: 'PEER_KEY_MISMATCH' });
    const mine = async () => (await everySecurityIncident(s, config)).map(r => r.value as SecurityIncidentValue).find(v => v.detail.includes(nodeId))!;
    expect((await mine()).actor).toBe(p.alice);

    expect((await eraseOwner(s, NODE, p.alice, config)).nameReservedFor).toBeUndefined();
    const left = await mine();
    expect(left.actor).toMatch(/^erased:/);
    expect(left.detail).not.toContain(p.alice);
  });
});

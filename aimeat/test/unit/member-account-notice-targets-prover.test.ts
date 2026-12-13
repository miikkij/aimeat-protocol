/**
 * @file member-account-notice-targets-prover.test.ts
 * @author change-prover
 * SPDX-License-Identifier: MIT
 * @description The home's erasure notice (notice.ts tellPeersAboutAccount) reaches every active peer:
 *   a peer that made the member account while the link carried a sign-in, and had it switched off
 *   later, is told too, as is a peer whose link carries one now. Red before the fix of 2026-12-13,
 *   when only peers whose link carried a sign-in at that moment were told.
 * @usage cd aimeat && pnpm exec vitest run test/unit/member-account-notice-targets-prover.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-13 — Initial (change-prover run on feafb6a20c); kept as the test of the fix.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { registerAccountNoticePeers, tellPeersAboutAccount } from '../../src/services/federation/member-account/notice.js';

const V_ID = 'aimeat-visit-prover-001';
const H_ID = 'aimeat-home-prover-001';
const CONTROL_ID = 'aimeat-control-prover-001';

afterEach(() => { vi.unstubAllGlobals(); });

describe('who hears of an erasure', () => {
    it('the erasure notice reaches a peer whose sign-in link was switched off after the member account was made', async () => {
        const key = await generateKeyPair();
        const storage = { getNodeKey: async () => key } as unknown as Storage;
        const peer = (nodeId: string, allowFederatedAuth: boolean): PeerInfo => ({
            nodeId, url: `http://${nodeId}.invalid`, publicKey: 'pk', status: 'active', tier: 'member', allowFederatedAuth,
        } as unknown as PeerInfo);
        const peers = new Map<string, PeerInfo>([[CONTROL_ID, peer(CONTROL_ID, true)], [V_ID, peer(V_ID, false)]]);
        registerAccountNoticePeers({ storage, config: { nodeId: H_ID, federationTimeoutMs: 1000 } as AimeatConfig, peers }, H_ID);
        const called: string[] = [];
        vi.stubGlobal('fetch', async (url: string) => { called.push(String(url)); return new Response('{}', { status: 200 }); });

        await tellPeersAboutAccount(H_ID, 'alice', 'erased', null);
        expect(called.some(u => u.includes(CONTROL_ID)), 'control: a peer with a sign-in link is told').toBe(true);
        expect(called.some(u => u.includes(V_ID)), 'V, which holds the member account, is told').toBe(true);
    });
});

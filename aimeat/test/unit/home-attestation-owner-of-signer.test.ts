/**
 * @file test/unit/home-attestation-owner-of-signer.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A home attestation names a person OF THE NODE THAT SIGNED IT, and the visitor session
 *   minted from it is that person: their home GHII, never a name of the visited node or of a third
 *   node. homeAttestationRefusal compares `ghii` with `${owner}@${signer}`, and visitorSession names
 *   the visitor homeIdentityOf({ owner, homeNode }), which keeps an `owner` that already holds an
 *   `@` as it is. A peer that signs owner `bob@<visited node>` and ghii `bob@<visited node>@<peer>`
 *   passes the comparison, and the session it gets is named `bob@<visited node>`: the local account's
 *   own GHII (the namesake class, secaudit 2026-09 F-1; test/e2e-federated-sign-in-at-home.ts asserts
 *   "one naming a person of another node" is refused).
 * @usage cd aimeat && pnpm exec vitest run test/unit/home-attestation-owner-of-signer.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-13 — Initial (change-prover run on decision 2026-12-13, P5).
 */
import { describe, it, expect, beforeAll, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { generateKeyPair, sign } from '../../src/auth/keypair.js';
import { initNodeKeys, verifyJWT } from '../../src/auth/jwt.js';
import { setThisNodeId, localAccountOf } from '../../src/utils/gaii.js';
import { HOME_ATTESTATION_KIND, homeAttestationRefusal, visitorSession } from '../../src/services/federation/home-attestation.js';
import type { PeerInfo } from '../../src/services/federation.js';

const VISITED = 'aimeat-visited-v1';
const PEER = 'aimeat-peer-p1';
let peerKeys: { publicKey: string; privateKey: string };
let peers: Map<string, PeerInfo>;

const config = { nodeId: VISITED, federationAuthPolicy: 'all_peers', jwtTtlSeconds: 3600, federationDefaultScopes: ['memory:read'] } as never;

async function signed(owner: string, ghii: string) {
  const now = Date.now();
  const text = JSON.stringify({
    kind: HOME_ATTESTATION_KIND, verified: true, ghii, owner, display_name: owner,
    home_node: PEER, home_url: 'https://peer.test', audience: VISITED,
    issued_at: new Date(now).toISOString(), expires_at: new Date(now + 60_000).toISOString(),
  });
  return { text, signature: await sign(peerKeys.privateKey, text) };
}

beforeAll(async () => {
  const nodeKeys = await generateKeyPair();
  await initNodeKeys(nodeKeys.publicKey, nodeKeys.privateKey);
  setThisNodeId(VISITED);
  peerKeys = await generateKeyPair();
  peers = new Map([[PEER, {
    nodeId: PEER, url: 'https://peer.test', status: 'active', tier: 'member', allowFederatedAuth: true,
    publicKey: peerKeys.publicKey, federationAuthScopes: [],
  } as unknown as PeerInfo]]);
});

describe('a home attestation vouches only for a person of the node that signed it', () => {
  it('takes the peer\'s own person, and the visitor is their home GHII', async () => {
    const a = await signed('alice', `alice@${PEER}`);
    const checked = await homeAttestationRefusal(config, peers, a.text, a.signature);
    expect(checked.ok).toBe(true);
  });

  it('refuses an owner that names a local account of the visited node', async () => {
    const a = await signed(`bob@${VISITED}`, `bob@${VISITED}@${PEER}`);
    const checked = await homeAttestationRefusal(config, peers, a.text, a.signature);
    if (checked.ok) {
      // What the route would mint from it (routes/ghii/login-federated.ts).
      const session = await visitorSession(config, checked.peer, {
        owner: checked.attestation.owner, ghii: checked.attestation.ghii,
        display_name: checked.attestation.display_name, home_url: checked.attestation.home_url,
      });
      const v = await verifyJWT(session.token as string);
      expect({ sub: v?.sub, owner: v?.owner, localAccount: localAccountOf(v?.owner ?? '') },
        'the visitor session is named as the visited node\'s own account').toEqual({
        sub: `bob@${PEER}`, owner: `bob@${PEER}`, localAccount: null,
      });
    }
    expect(checked.ok).toBe(false);
  });

  it('refuses an owner that names a person of a third node', async () => {
    const a = await signed('carol@aimeat-third-t1', `carol@aimeat-third-t1@${PEER}`);
    const checked = await homeAttestationRefusal(config, peers, a.text, a.signature);
    expect(checked.ok).toBe(false);
  });
});

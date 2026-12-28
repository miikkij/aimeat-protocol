/**
 * @file test/unit/home-computer-stopped-or-replaced.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the operator decided about a home computer holds for that computer:
 *   - one they stopped does not join again under another node id with the same key, and joins again once
 *     they let it go; the person's other computers join;
 *   - one they replaced with a server of its own leaves its person's list, also when this process had not
 *     read its peer yet.
 * @usage cd aimeat && pnpm exec vitest run test/unit/home-computer-stopped-or-replaced.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review, portion 88).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

import { generateKeyPair, sign } from '../../src/auth/keypair.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { CallerContext } from '../../src/services/caller-context.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { consumeLinkInvite, mintLinkInvite } from '../../src/services/federation/link-invites.js';
import { removePeer } from '../../src/services/federation/peer-remove.js';
import { askPeerReplacement, decidePeerReplacement } from '../../src/services/federation/replace-ask.js';
import { encodeJoinRequest, joinRequestText } from '../../src/services/home-link-record/contract.js';
import { homeComputers } from '../../src/services/home-link-record/store.js';
import { approveHomeComputer } from '../../src/services/home-link/ops.js';
import type { Storage } from '../../src/storage/interface.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';

const HUB = 'aimeat-harbour';
type Keys = { publicKey: string; privateKey: string };
const personOf = (owner: string) => ({ isPerson: true, via: 'session', kind: 'owner', visitor: false, anonymous: false, owner, ownerGhii: `${owner}@${HUB}` }) as unknown as CallerContext;

let config: AimeatConfig;
let st: Storage;
let peers: Map<string, PeerInfo>;

beforeEach(async () => {
  config = { ...loadConfig().config, nodeId: HUB, baseUrl: 'https://harbour.example', federationTimeoutMs: 300, homeComputersEnabled: true, homeComputersMaxPerAccount: 0 } as AimeatConfig;
  st = new SqliteStorage(':memory:') as unknown as Storage;
  peers = new Map();
  for (const name of ['carol', 'dave']) {
    await st.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: new Date().toISOString() } as never);
  }
});

async function join(nodeId: string, keys: Keys, owner = 'carol') {
  const rq = { to: HUB, node_id: nodeId, public_key: keys.publicKey, name: 'Laptop', at: new Date().toISOString() };
  return approveHomeComputer({ config, storage: st, peers }, personOf(owner), encodeJoinRequest({ ...rq, signature: await sign(keys.privateKey, joinRequestText(rq)) }));
}
/** The operator suspends the peer (PUT /v1/federation/peers/:nodeId with status: suspended). */
async function stop(nodeId: string): Promise<void> {
  const peer = peers.get(nodeId)!;
  peer.status = 'suspended';
  await st.saveFederationPeer(peer);
}
const STOPPED = { ok: false, status: 403, code: 'STOPPED_BY_OPERATOR' };

describe('a home computer the operator stopped', () => {
  it('does not join under another node id with the same key, for its person or anybody else', async () => {
    const keys = await generateKeyPair();
    expect(await join('laptop', keys)).toMatchObject({ ok: true, status: 201 });
    await stop('laptop');
    const same = await join('laptop', keys);
    expect(same).toMatchObject(STOPPED);
    // The same answer as under its own node id.
    expect(await join('laptop-two', keys)).toEqual(same);
    expect(await join('laptop-two', keys, 'dave')).toEqual(same);
    expect([...peers.keys()]).toEqual(['laptop']);
  });

  it('does not when another process of the node wrote the stop', async () => {
    const keys = await generateKeyPair();
    await join('laptop', keys);
    await stop('laptop');
    // This process has not heard of the stop yet.
    peers.get('laptop')!.status = 'active';
    expect(await join('laptop-two', keys)).toMatchObject(STOPPED);
  });

  it('kept: the person\'s other computers join, and this one does once the operator removed or resumed it', async () => {
    const keys = await generateKeyPair();
    await join('laptop', keys);
    await stop('laptop');
    expect(await join('laptop-three', await generateKeyPair())).toMatchObject({ ok: true, status: 201 });
    expect(await removePeer({ config, storage: st, peers }, 'laptop', { emergency: true })).toMatchObject({ ok: true });
    expect(await join('laptop-two', keys)).toMatchObject({ ok: true, status: 201 });
  });

  it('kept: a computer whose person changed its node id joins while nobody stopped it', async () => {
    const keys = await generateKeyPair();
    await join('laptop', keys);
    expect(await join('laptop-renamed', keys)).toMatchObject({ ok: true, status: 201 });
  });
});

describe('a home computer replaced by a server after the operator allowed it', () => {
  async function allowReplacement(nodeId: string) {
    const held = (await st.getFederationPeer(nodeId))! as PeerInfo;
    const { publicKey } = await generateKeyPair();
    const { token } = await mintLinkInvite(st, { tier: 'member', createdBy: 'olive' });
    const presented = await consumeLinkInvite(st, token, nodeId, { publicKey, heldKey: held.publicKey, heldUnderAnotherKey: true });
    if (presented.ok || presented.reason !== 'held') throw new Error('the invite does not wait for the operator');
    const asked = await askPeerReplacement({ storage: st, config }, {
      inviteKey: presented.key, invite: presented.invite, nodeId, nodeUrl: 'http://127.0.0.1:9', publicKey, held, message: '',
    });
    return decidePeerReplacement({ storage: st, config, peers }, asked.requestId, 'approve', `olive@${HUB}`);
  }

  it.each([['this process holds its peer', false], ['the peer is only in the storage', true]])('leaves its person\'s list when %s', async (_when, onlyStored) => {
    expect(await join('laptop', await generateKeyPair())).toMatchObject({ ok: true, status: 201 });
    if (onlyStored) peers.clear();
    expect(await allowReplacement('laptop')).toMatchObject({ ok: true, status: 'approved' });
    expect(peers.get('laptop')).toMatchObject({ status: 'active', url: 'http://127.0.0.1:9' });
    expect(peers.get('laptop')?.tier).not.toBe('home');
    expect(await homeComputers(st).list(`carol@${HUB}`)).toEqual([]);
  });
});

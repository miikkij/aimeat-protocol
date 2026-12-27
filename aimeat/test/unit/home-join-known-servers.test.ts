/**
 * @file test/unit/home-join-known-servers.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which node ids an account holder's home computer cannot join under: the id or the key of a
 *   server the operator removed, the id of a server whose people have member accounts here, and an id that
 *   differs from a known one only in letter case. A free id joins, a server the operator let in again
 *   joins, and a computer its person removed joins again. A home computer sends no account notice.
 * @usage cd aimeat && pnpm exec vitest run test/unit/home-join-known-servers.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review, portion 80).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { generateKeyPair, sign } from '../../src/auth/keypair.js';
import { accountNoticeRefusal } from '../../src/services/federation/member-account/notice.js';
import { endFinishedPeerings } from '../../src/services/federation/peer-end.js';
import { storeActiveBook } from '../../src/services/federation/book.js';
import { signNodeRequest } from '../../src/services/signed-node-request.js';
import { deriveTierFlags } from '../../src/services/federation-record/tiers.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { forgetPeer, writePendingPeer } from '../../src/services/peer/origin.js';
import { encodeJoinRequest, joinRequestText } from '../../src/services/home-link-record/contract.js';
import { approveHomeComputer, removeHomeComputer } from '../../src/services/home-link/ops.js';
import type { CallerContext } from '../../src/services/caller-context.js';

const HUB = 'aimeat-harbour';
const config = { nodeId: HUB, baseUrl: 'https://harbour.example', federationTimeoutMs: 500, homeComputersEnabled: true, homeComputersMaxPerAccount: 0 } as unknown as AimeatConfig;
const carol = { isPerson: true, via: 'session', kind: 'owner', visitor: false, anonymous: false, owner: 'carol', ownerGhii: `carol@${HUB}` } as unknown as CallerContext;
type Keys = { publicKey: string; privateKey: string };

let st: Storage;
let peers: Map<string, PeerInfo>;

beforeEach(async () => {
  st = new SqliteStorage(':memory:') as unknown as Storage;
  peers = new Map();
  await st.createOwner({ name: 'carol', displayName: 'carol', publicKey: 'pk', roles: ['owner'], createdAt: new Date().toISOString() } as never);
});

async function join(nodeId: string, held?: Keys) {
  const keys = held ?? await generateKeyPair();
  const rq = { to: HUB, node_id: nodeId, public_key: keys.publicKey, name: 'Laptop', at: new Date().toISOString() };
  return approveHomeComputer({ config, storage: st, peers }, carol, encodeJoinRequest({ ...rq, signature: await sign(keys.privateKey, joinRequestText(rq)) }));
}

const serverRow = (nodeId: string, publicKey: string): PeerInfo => {
  const at = new Date().toISOString();
  return { nodeId, url: `https://${nodeId.toLowerCase()}.example`, publicKey, status: 'active', addedAt: at, lastSeen: at, ...deriveTierFlags('member'), tier: 'member' } as PeerInfo;
};

/** The operator adds a server and removes it. */
async function removedServer(nodeId: string): Promise<Keys> {
  const keys = await generateKeyPair();
  await st.saveFederationPeer(serverRow(nodeId, keys.publicKey));
  await forgetPeer(st, nodeId);
  await st.deleteFederationPeer(nodeId);
  return keys;
}

async function memberAccountOf(home: string): Promise<void> {
  await st.createOwner({ name: 'dave-elsewhere', displayName: 'dave', publicKey: 'pk', roles: ['owner'], createdAt: new Date().toISOString() } as never);
  await st.updateOwner('dave-elsewhere', { managedBy: `federation:${home}` });
}

describe('a home computer and the servers this AIMEAT had before', () => {
  it('does not take the identifier or the key of a server the operator removed', async () => {
    const keys = await removedServer('aimeat-pier');
    expect(await join('aimeat-pier')).toMatchObject({ ok: false, status: 403, code: 'STOPPED_BY_OPERATOR' });
    expect(await join('aimeat-pier', keys)).toMatchObject({ ok: false, code: 'STOPPED_BY_OPERATOR' });
    expect(await join('laptop-two', keys)).toMatchObject({ ok: false, code: 'STOPPED_BY_OPERATOR' });
    expect(await join('Aimeat-Pier')).toMatchObject({ ok: false, code: 'STOPPED_BY_OPERATOR' });
    expect(peers.size).toBe(0);
    expect(await join('laptop-three')).toMatchObject({ ok: true, status: 201 });
  });

  it('does not take the identifier of a server whose people have accounts here, open or closed', async () => {
    await memberAccountOf('aimeat-pier');
    expect(await join('aimeat-pier')).toMatchObject({ ok: false, status: 409, code: 'ALREADY_PEER' });
    await st.updateOwner('dave-elsewhere', { disabledAt: new Date().toISOString() } as never);
    expect(await join('aimeat-pier')).toMatchObject({ ok: false, status: 409, code: 'ALREADY_PEER' });
    expect(await join('AIMEAT-pier')).toMatchObject({ ok: false, status: 409, code: 'ALREADY_PEER' });
    expect(await join('aimeat-pier-2')).toMatchObject({ ok: true, status: 201 });
  });

  it('joins again after its person removed it, under the same identifier and key', async () => {
    const keys = await generateKeyPair();
    const first = await join('carols-laptop', keys);
    expect(first).toMatchObject({ ok: true, status: 201 });
    const id = (first as unknown as { data: { computer: { id: string } } }).data.computer.id;
    expect(await removeHomeComputer({ config, storage: st, peers }, carol, id)).toMatchObject({ ok: true });
    expect(await join('carols-laptop', keys)).toMatchObject({ ok: true, status: 201 });
    expect(await join('carols-laptop', keys)).toMatchObject({ ok: true });
  });

  it('joins again when a heartbeat cycle finished the removal, and a server the operator ended does not', async () => {
    const keys = await generateKeyPair();
    const first = await join('carols-laptop', keys);
    const id = (first as unknown as { data: { computer: { id: string } } }).data.computer.id;
    // The last step of the removal fails once, so the peer stays listed and leaving.
    const real = st.deleteFederationPeer.bind(st);
    st.deleteFederationPeer = async () => { st.deleteFederationPeer = real; throw new Error('database is locked'); };
    await expect(removeHomeComputer({ config, storage: st, peers }, carol, id)).rejects.toThrow('locked');
    expect(peers.get('carols-laptop')?.status).toBe('depeering');
    const server = await generateKeyPair();
    const leaving = { ...serverRow('aimeat-pier', server.publicKey), status: 'depeering', depeerGraceEnd: new Date(Date.now() - 1000).toISOString() } as PeerInfo;
    peers.set('aimeat-pier', leaving);
    await st.saveFederationPeer(leaving);
    await endFinishedPeerings({ config, storage: st, peers });
    expect(peers.size).toBe(0);
    expect(await join('carols-laptop', keys)).toMatchObject({ ok: true, status: 201 });
    expect(await join('aimeat-pier', server)).toMatchObject({ ok: false, code: 'STOPPED_BY_OPERATOR' });
  });
});

describe('an identifier that differs from a known one only in letter case', () => {
  it('is refused for this AIMEAT itself, a peer, a waiting peer and a listed server', async () => {
    expect(await join('AIMEAT-Harbour')).toMatchObject({ ok: false, code: 'SELF_NODE_ID' });
    await st.saveFederationPeer(serverRow('aimeat-quay', (await generateKeyPair()).publicKey));
    expect(await join('Aimeat-Quay')).toMatchObject({ ok: false, status: 409, code: 'ALREADY_PEER' });
    const at = new Date().toISOString();
    await writePendingPeer(st, { nodeId: 'aimeat-buoy', source: 'package-grant', by: 'carol', url: 'https://buoy.example', publicKey: 'k', requestedAt: at, lastTryAt: at, lastProblem: '' });
    expect(await join('AIMEAT-BUOY')).toMatchObject({ ok: false, status: 409, code: 'ALREADY_PEER' });
    await storeActiveBook(st, { book_version: 1, issued_by: 'x', issued_at: at, nodes: [{ node_id: 'aimeat-listed', url: 'https://listed.example', listed: true }] } as never);
    expect(await join('Aimeat-Listed')).toMatchObject({ ok: false, status: 409, code: 'ALREADY_PEER' });
  });

  it('is refused for a joined computer, which itself is allowed again; a free name with capitals joins', async () => {
    const keys = await generateKeyPair();
    expect(await join('Carols-Laptop', keys)).toMatchObject({ ok: true, status: 201 });
    expect(await join('carols-laptop')).toMatchObject({ ok: false, status: 409, code: 'ALREADY_PEER' });
    expect(await join('Carols-Laptop', keys)).toMatchObject({ ok: true });
  });
});

describe('an account notice', () => {
  it('is taken from a server and not from a home computer', async () => {
    const home = new SqliteStorage(':memory:') as unknown as Storage;
    const keys = await generateKeyPair();
    await home.setNodeKey(keys.publicKey, keys.privateKey);
    const body = { ghii: 'dave@aimeat-pier', action: 'erased' };
    const headers = async () => signNodeRequest(home, { nodeId: 'aimeat-pier' }, HUB, body);
    peers.set('aimeat-pier', serverRow('aimeat-pier', keys.publicKey));
    expect(await accountNoticeRefusal(config, peers, await headers(), body)).toMatchObject({ ok: true });
    peers.set('aimeat-pier', { ...serverRow('aimeat-pier', keys.publicKey), url: 'http://hc-0000000000000000.home', ...deriveTierFlags('home'), tier: 'home' } as PeerInfo);
    expect(await accountNoticeRefusal(config, peers, await headers(), body)).toMatchObject({ ok: false, status: 403, code: 'NOT_THEIR_HOME' });
  });
});

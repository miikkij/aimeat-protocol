/**
 * @file test/unit/peer-reload-during-removal.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The peer list is read from storage again while this process removes a peer. The removal
 *   takes the peer out of the list first and deletes its stored row last, so a read in between still
 *   finds the row. The peer must not come back to the list: the next join of the same node would be
 *   refused with ALREADY_PEER until a restart. On SQLite and, when DATABASE_URL is set, on PostgreSQL.
 * @usage cd aimeat && pnpm exec vitest run test/unit/peer-reload-during-removal.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial (e2e-home-computer 12b was refused with 409 in one run of the full set).
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, holdFirst, NODE, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { removePeer } from '../../src/services/federation/peer-remove.js';
import { peerInfoFromRow, reloadPeers } from '../../src/services/federation/peer-reload.js';

requirePostgresWhenAsked('peer-reload-during-removal');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config = { ...loadConfig().config, nodeId: NODE } as AimeatConfig;

/** One stored peer that this process has in its list. */
async function onePeer(storage: TestStorage): Promise<{ id: string; peers: Map<string, PeerInfo> }> {
  const id = `peer-${randomUUID().slice(0, 8)}`;
  const at = new Date().toISOString();
  await storage.saveFederationPeer({ nodeId: id, url: `https://${id}.example`, publicKey: 'pk', status: 'active', addedAt: at, lastSeen: at } as never);
  return { id, peers: new Map([[id, peerInfoFromRow((await storage.getFederationPeer(id))!)]]) };
}
const remove = (storage: TestStorage, peers: Map<string, PeerInfo>, id: string) =>
  removePeer({ config, storage, peers }, id, { emergency: true, automatic: true });

describe.each(names)('the peer list read again while a peer is removed: %s', which => {
  it('a read before the row is deleted does not bring the peer back', async () => {
    const storage = storageOf(which);
    const { id, peers } = await onePeer(storage);
    const held = holdFirst(storage, 'deleteFederationPeer');
    try {
      const removal = remove(storage, peers, id);
      await held.began;
      await reloadPeers(storage, peers, NODE);
      held.release();
      expect((await removal).ok).toBe(true);
    } finally { held.release(); held.restore(); }
    expect({ listed: peers.has(id), stored: await storage.getFederationPeer(id) }).toEqual({ listed: false, stored: null });
  });

  it('nor does a read that ends after the removal', async () => {
    const storage = storageOf(which);
    const { id, peers } = await onePeer(storage);
    const row = holdFirst(storage, 'deleteFederationPeer');
    const list = holdFirst(storage, 'listFederationPeers', 'after');
    try {
      const removal = remove(storage, peers, id);
      await row.began;
      const reload = reloadPeers(storage, peers, NODE);
      await list.began;
      row.release();
      await removal;
      list.release();
      await reload;
    } finally { row.release(); list.release(); row.restore(); list.restore(); }
    expect(peers.has(id)).toBe(false);
  });

  it('use kept: a peer another process stored is added, also after this one removed it', async () => {
    const storage = storageOf(which);
    const { id, peers } = await onePeer(storage);
    await remove(storage, peers, id);
    const at = new Date().toISOString();
    await storage.saveFederationPeer({ nodeId: id, url: `https://${id}.example`, publicKey: 'pk2', status: 'active', addedAt: at, lastSeen: at } as never);
    await reloadPeers(storage, peers, NODE);
    expect(peers.get(id)?.publicKey).toBe('pk2');
  });

  it('use kept: a removal that stops part way leaves the peer listed as leaving', async () => {
    const storage = storageOf(which);
    const { id, peers } = await onePeer(storage);
    const real = storage.deleteFederationPeer.bind(storage);
    storage.deleteFederationPeer = async () => { throw new Error('the storage is away'); };
    try { await expect(remove(storage, peers, id)).rejects.toThrow('the storage is away'); }
    finally { storage.deleteFederationPeer = real; }
    await reloadPeers(storage, peers, NODE);
    expect(peers.get(id)?.status).toBe('depeering');
    expect((await remove(storage, peers, id)).ok).toBe(true);
    expect(peers.has(id)).toBe(false);
  });
});

/**
 * @file test/unit/prover-fq6-copy-not-deleted.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A memory copy of a banned peer that could not be deleted at the first try is still owed, on SQLite and
 *   PostgreSQL: the next read of the peer list (peer-end.ts refreshPeers), or the operator's second call, takes it away.
 * @usage cd aimeat && node --env-file=.env.test.postgres-kysely node_modules/vitest/vitest.mjs run test/unit/prover-fq6-copy-not-deleted.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders } from './erasure-test-kit.js';
import type { Storage } from '../../src/storage/interface.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { removePeer } from '../../src/services/federation/peer-remove.js';
import { refreshPeers } from '../../src/services/federation/peer-end.js';
import { reloadPeers } from '../../src/services/federation/peer-reload.js';

requirePostgresWhenAsked('prover-fq6-copy-not-deleted');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const NODE = 'unit-fq6-copy';

describe.each(names)('a banned peer whose memory copy could not be deleted at once [%s]', (provider) => {
  let storage: Storage, flaky: Storage;
  let config: AimeatConfig;
  let peerId = '';
  let failing = false;

  beforeEach(async () => {
    storage = storageOf(provider);
    config = { ...loadConfig().config, nodeId: NODE, depeeringGracePeriodHours: 72 } as AimeatConfig;
    peerId = `peer-${randomUUID().slice(0, 8)}`;
    failing = false;
    flaky = new Proxy(storage, {
      get(t, p) {
        const v = Reflect.get(t, p, t) as unknown;
        if (typeof v !== 'function') return v;
        if (p !== 'deleteMemory') return v.bind(t);
        return async (...args: unknown[]) => {
          if (failing && String(args[1]).startsWith(`replica:${peerId}:`)) { failing = false; throw new Error('the connection to the database was lost'); }
          return (v as (...a: unknown[]) => Promise<unknown>).apply(t, args);
        };
      },
    });
    const at = new Date().toISOString();
    await storage.saveFederationPeer({ nodeId: peerId, url: `https://${peerId}.test`, publicKey: 'k', status: 'active', addedAt: at, lastSeen: at, shareCatalogue: true, replicateMemory: true, allowRouting: true, allowMessaging: true, allowBroadcast: true, allowSettlement: false, peerMode: 'federation', tier: 'member' } as never);
  });
  const copies = async () => (await storage.listAllMemory({ prefix: `replica:${peerId}:` })).items;
  afterEach(async () => {
    for (const m of await copies()) await storage.deleteMemory(m.ownerGaii, m.key);
    await storage.deleteFederationPeer(peerId);
  });
  const listOfAProcess = async (): Promise<Map<string, PeerInfo>> => {
    const list = new Map<string, PeerInfo>();
    await reloadPeers(storage, list, NODE);
    for (const id of [...list.keys()]) if (id !== peerId) list.delete(id);
    return list;
  };
  const storeCopy = async () => {
    const at = new Date().toISOString();
    await storage.setMemory({ key: `replica:${peerId}:note`, ownerGaii: `tool#bob@${peerId}`, value: 'v', visibility: 'public', tags: [`replica:${peerId}`], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
  };

  it.each([false, true])('has none left after the next read of the list, banned by another process, the first delete failed: %s', async (fails) => {
    const here = await listOfAProcess();
    expect(await removePeer({ config, storage, peers: await listOfAProcess() }, peerId, { emergency: true, reason: 'ban' })).toMatchObject({ ok: true, body: { deleted: true } });
    // This process has not read its list again, so it still stores what the peer sends.
    await storeCopy();
    failing = fails;
    // The relay reads again after a read that failed (services/process/bus-relay.ts), and at the next change after one that did not.
    for (let i = 0; i < 3; i++) await refreshPeers({ config, storage: flaky, peers: here }).catch(() => {});
    expect({ failing, listed: here.has(peerId) }).toEqual({ failing: false, listed: false });
    expect((await copies()).map(m => `${m.visibility} ${m.key.split(':')[0]}`)).toEqual([]);
  }, 60_000);

  it.each([false, true])('has none left after the operator\'s second call, the first delete failed: %s', async (fails) => {
    const peers = await listOfAProcess();
    await storeCopy();
    failing = fails;
    const ban = () => removePeer({ config, storage: flaky, peers }, peerId, { emergency: true, reason: 'ban' }).then(r => (r.ok ? 'deleted' : r.code), () => 'failed');
    const answers = [await ban(), await ban()];
    expect(failing).toBe(false);
    expect({ answers, left: (await copies()).length }).toEqual({ answers: fails ? ['failed', 'deleted'] : ['deleted', 'NOT_FOUND'], left: 0 });
  }, 60_000);
});

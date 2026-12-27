/**
 * @file test/unit/home-two-processes.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description With two processes of one node on one database, a home computer that is connected to one
 *   of them is an active peer in the other too: the other reads the status the connection wrote. It kept
 *   its own `offline` for ever, so it refused every message the computer sent (403, which the sender
 *   files as undeliverable) and showed the computer as not connected.
 * @usage cd aimeat && pnpm exec vitest run test/unit/home-two-processes.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (found by the change-prover run on the home computers).
 */
import { EventEmitter } from 'node:events';
import { rmSync, existsSync } from 'node:fs';
import type { WebSocket } from 'ws';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { generateKeyPair, sign } from '../../src/auth/keypair.js';
import { reloadPeers } from '../../src/services/federation/peer-reload.js';
import { gatePeer } from '../../src/services/federation-record/peer-gate.js';
import { HomeHub, type Standing } from '../../src/services/home-link/internal/hub.js';
import { encodeJoinRequest, joinRequestText } from '../../src/services/home-link-record/contract.js';
import { approveHomeComputer, listHomeComputers, settleHomePeers } from '../../src/services/home-link/ops.js';
import type { CallerContext } from '../../src/services/caller-context.js';
import type { PeerInfo } from '../../src/services/federation.js';
import type { AimeatConfig } from '../../src/config.js';

requirePostgresWhenAsked('home-two-processes');

const SQLITE_PATH = `./test/.home-2p-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const NODE = 'aimeat-unit-home2p';
const HOME = `alices-laptop-${process.pid}`;
const config = { nodeId: NODE, baseUrl: 'https://o.test', homeComputersEnabled: true, homeComputersMaxPerAccount: 0 } as unknown as AimeatConfig;
const alice = { isPerson: true, via: 'session', kind: 'owner', visitor: false, anonymous: false, owner: 'alice', ownerGhii: `alice@${NODE}` } as unknown as CallerContext;
const provs: Array<{ name: string; storage: Storage }> = [];

class Socket extends EventEmitter { readyState = 1; send() { /* not read here */ } ping() { /* alive */ } close() { this.emit('close'); } terminate() { this.emit('close'); } }

beforeAll(async () => {
  provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
  if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
}, 60_000);
afterAll(async () => {
  for (const { storage } of provs) {
    await storage.deleteFederationPeer(HOME);
    await storage.deleteOwner('alice').catch(() => undefined);
    await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  }
  for (const x of ['', '-wal', '-shm']) if (existsSync(SQLITE_PATH + x)) { try { rmSync(SQLITE_PATH + x); } catch { /* the test's own scratch file */ } }
});

describe('two processes of the joined node', () => {
  it('both take a message from a home computer that is connected to one of them', async () => {
    for (const { name, storage } of provs) {
      await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: new Date(Date.now() - 60_000).toISOString() } as never);
      const first = new Map<string, PeerInfo>(); const second = new Map<string, PeerInfo>();
      const keys = await generateKeyPair();
      const rq = { to: NODE, node_id: HOME, public_key: keys.publicKey, name: 'Laptop', at: new Date().toISOString() };
      const joined = await approveHomeComputer({ config, storage, peers: first }, alice, encodeJoinRequest({ ...rq, signature: await sign(keys.privateKey, joinRequestText(rq)) }));
      expect(joined.ok, name).toBe(true);
      // The second process: it starts, and it hears each change of the peers (bus-relay-start.ts).
      await reloadPeers(storage, second, NODE);
      await settleHomePeers({ config, storage, peers: second });

      const hub = new HomeHub({ config, storage, peers: first });
      await hub.attach(new Socket() as unknown as WebSocket, await hub.standingOf(HOME) as Standing);
      expect(first.get(HOME)?.status, name).toBe('active');
      expect((await storage.getFederationPeer(HOME))?.status, name).toBe('active');
      await reloadPeers(storage, second, NODE);
      await hub.beat();
      await reloadPeers(storage, second, NODE);

      const gate = gatePeer(second, HOME, 'allowMessaging');
      const seen = await listHomeComputers({ config, storage, peers: second }, alice);
      hub.stop();
      expect({
        backend: name, takesMessages: gate.ok ? 'yes' : `${gate.status} ${gate.code}`,
        connected: seen.ok && (seen.data.computers as Array<{ connected: boolean }>)[0]?.connected,
      }).toEqual({ backend: name, takesMessages: 'yes', connected: true });
    }
  });
});

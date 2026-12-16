/**
 * @file test/unit/support-upstream-switch-off-race.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description change-prover run 2026-12-11: the operator removes the support upstream while the start's
 *   link is waiting for the upstream's answer to the introduction. The removal is to hold over the next
 *   start (support-upstream.ts noteSupportUpstreamChoice, peer-remove.ts v1.4.0).
 *   A plain local run without DATABASE_URL checks SQLite only.
 * @version-history
 *   v1.0.2 — 2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   v1.0.1 — 2026-12-11 — requirePostgresWhenAsked: CI's PostgreSQL job fails it without a URL, as every two-provider file.
 *   v1.0.0 — 2026-12-11 — Initial.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { rmSync, existsSync } from 'node:fs';

let onIntroduce: (() => Promise<void>) | null = null;
vi.mock('../../src/utils/peer-fetch.js', () => ({
  peerFetch: vi.fn(async () => {
    if (onIntroduce) await onIntroduce();
    return { ok: true, status: 200, headers: new Headers(), text: '', json: { data: { status: 'active' } } };
  }),
}));
vi.mock('../../src/services/node/card.js', () => ({
  readNodeCard: vi.fn(async () => ({ ok: true, nodeId: 'aimeat-upstream-001-x', publicKey: 'UPSTREAM_KEY' })),
}));
vi.mock('../../src/utils/url-validator.js', async (orig) => ({
  ...(await orig() as object),
  validateOutboundUrl: vi.fn(async () => ({ valid: true })),
}));
vi.mock('../../src/auth/keypair.js', async (orig) => ({
  ...(await orig() as object),
  sign: vi.fn(async () => 'sig'),
}));
vi.mock('../../src/services/signed-node-request.js', async (orig) => ({
  ...(await orig() as object),
  audienceProof: vi.fn(async () => ({ audience: 'aimeat-upstream-001-x', audience_signature: 'sig' })),
}));

import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { linkSupportUpstream, readSupportUpstreamState, SUPPORT_UPSTREAM_GAII } from '../../src/services/federation/support-upstream.js';
import { removePeer } from '../../src/services/federation/peer-remove.js';
import { peerInfoFromRow } from '../../src/services/federation/peer-reload.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('support-upstream-switch-off-race');

const SQLITE_PATH = `./test/.support-upstream-race-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const UP = 'aimeat-upstream-001-x';
const config = {
  nodeId: 'aimeat-place-001-a', baseUrl: 'http://place.test',
  supportUpstreamUrl: 'https://upstream.test', supportUpstreamNodeId: UP, supportUpstreamPublicKey: 'UPSTREAM_KEY',
} as unknown as AimeatConfig;

const provs: { name: string; storage: Storage }[] = [];
beforeAll(async () => {
  provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
  if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
  for (const p of provs) (p.storage as unknown as { getNodeKey: () => Promise<unknown> }).getNodeKey = async () => ({ publicKey: 'PLACE_KEY', privateKey: 'PLACE_PRIV' });
}, 60_000);
afterAll(async () => {
  for (const { storage } of provs) {
    try { await storage.deleteFederationPeer(UP); } catch { /* scratch */ }
    try { await storage.deleteMemory(SUPPORT_UPSTREAM_GAII, 'support-upstream.state'); } catch { /* scratch */ }
    await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  }
  for (const s of ['', '-wal', '-shm']) if (existsSync(SQLITE_PATH + s)) { try { rmSync(SQLITE_PATH + s); } catch { /* scratch */ } }
});

describe('support upstream: a removal during the start\'s introduction', () => {
  it('holds over the next start on every backend', async () => {
    for (const { name, storage } of provs) {
      const peers = new Map<string, PeerInfo>();
      const deps = { config, storage, peers };
      // The operator removes the upstream while the introduction is on its way.
      onIntroduce = async () => {
        const removed = await removePeer(deps, UP, { emergency: true });
        expect(removed.ok, `${name}: removal answered ${JSON.stringify(removed)}`).toBe(true);
        expect((await readSupportUpstreamState(storage))?.status, `${name}: removal recorded`).toBe('declined');
      };
      await linkSupportUpstream(deps);
      onIntroduce = null;
      const afterFirst = (await readSupportUpstreamState(storage))?.status;
      expect.soft(afterFirst, `${name}: state after the first start`).toBe('declined');
      // The next start.
      const next = new Map<string, PeerInfo>();
      // As the start loads them (server-bootstrap/service-init.ts): each row through peerInfoFromRow.
      for (const p of await storage.listFederationPeers()) next.set(p.nodeId, peerInfoFromRow(p));
      const outcome = await linkSupportUpstream({ config, storage, peers: next });
      expect.soft(outcome.status, `${name}: the next start`).toBe('declined');
      expect.soft(next.get(UP)?.supportUpstream === true, `${name}: upstream linked again`).toBe(false);
    }
  });
});

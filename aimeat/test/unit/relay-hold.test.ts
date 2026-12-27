/**
 * @file test/unit/relay-hold.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The hub's kept envelopes (federation phase B.4, relay-hold.ts), on both storage providers:
 *   1. A member whose node id, with a dot after it, begins another member's node id is not handed the
 *      other member's kept envelopes (a change-prover finding; it failed before keptFor()).
 *   2. The 500-per-member room holds under envelopes kept at the same moment (a change-prover finding:
 *      519 were kept on SQLite before the room was checked after the write).
 *   3. One sender fills at most HOLD_PER_SENDER of a member's room.
 *   4. A withdrawn member's kept envelopes are deleted, so a node admitted again is handed none.
 *   A plain local run without DATABASE_URL checks SQLite only.
 * @usage cd aimeat && pnpm exec vitest run test/unit/relay-hold.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-16 — Initial (change-prover run, then kept with the fixes).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { rmSync, existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys } from '../../src/auth/jwt.js';
import { createNetwork, getHubNetwork } from '../../src/services/federation/network/store.js';
import { admitToNetwork } from '../../src/services/federation/network/admission.js';
import { NETWORK_GAII } from '../../src/services/federation/network/store.js';
import { holdEnvelope, heldFor, HOLD_PER_MEMBER, HOLD_PER_SENDER } from '../../src/services/federation/network/relay-hold.js';
import { revokeOp } from '../../src/services/federation-admin/network-operations.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('relay-hold');

const SQLITE_PATH = `./test/.relay-hold-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const HUB = 'aimeat-unit-hold-hub';
const config = { nodeId: HUB, baseUrl: 'https://hub.test' };
const provs: { name: string; storage: Storage }[] = [];

beforeAll(async () => {
  const kp = await generateKeyPair();
  await initNodeKeys(kp.publicKey, kp.privateKey);
  provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
  if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
  for (const p of provs) await p.storage.setNodeKey(kp.publicKey, kp.privateKey);
}, 60_000);

afterAll(async () => {
  for (const p of provs) {
    const held = await p.storage.listMemory(NETWORK_GAII, { prefix: 'held.' });
    for (const r of held) await p.storage.deleteMemory(NETWORK_GAII, r.key);
    const hubs = await p.storage.listMemory(NETWORK_GAII, { prefix: 'network.hub.prover-' });
    for (const r of hubs) await p.storage.deleteMemory(NETWORK_GAII, r.key);
    await (p.storage as unknown as { close?: () => void | Promise<void> }).close?.();
  }
  for (const s of ['', '-wal', '-shm']) if (existsSync(SQLITE_PATH + s)) { try { rmSync(SQLITE_PATH + s); } catch { /* scratch */ } }
});

const envelope = (from = 'aimeat-sender') => ({ id: randomUUID(), type: 'message', from_node: from, to_node: 'x' });

describe.each(['sqlite', 'postgres-kysely'])('kept envelopes on %s', (name) => {
  const st = () => provs.find(p => p.name === name)?.storage;

  it('a member is handed only the envelopes kept for its own node id', async (ctx) => {
    const storage = st(); if (!storage) return ctx.skip();
    const net = `prover-dot-${randomUUID().slice(0, 8)}`;
    await createNetwork(storage, config, { id: net, name: 'Dot', createdBy: 'alice' });
    // Two members: one named "acme" and one named "acme.eu" (a node id with a dot, as the setup takes).
    const a = await admitToNetwork(storage, config, { network: net, role: 'sisainen' }, { nodeId: 'acme', nodeUrl: 'https://acme.test', publicKey: 'ka' });
    const b = await admitToNetwork(storage, config, { network: net, role: 'sisainen' }, { nodeId: 'acme.eu', nodeUrl: 'https://acme-eu.test', publicKey: 'kb' });
    expect(a.ok && b.ok).toBe(true);
    expect((await getHubNetwork(storage, net))!.members.map(m => m.nodeId).sort()).toEqual(['acme', 'acme.eu']);
    // The hub keeps one envelope for acme.eu, which is away.
    expect(await holdEnvelope(storage, net, 'acme.eu', envelope())).toBe(true);
    // acme's signed fetch of its documents carries heldFor(network, 'acme').
    expect((await heldFor(storage, net, 'acme')).length).toBe(0);
  });

  it('at most HOLD_PER_MEMBER envelopes are kept for one member when they come at the same moment', async (ctx) => {
    const storage = st(); if (!storage) return ctx.skip();
    const net = `prover-cap-${randomUUID().slice(0, 8)}`;
    const member = `aimeat-away-${randomUUID().slice(0, 8)}`;
    for (let i = 0; i < HOLD_PER_MEMBER - 1; i++) expect(await holdEnvelope(storage, net, member, envelope(`aimeat-sender-${i % 10}`))).toBe(true);
    const answers = await Promise.all(Array.from({ length: 20 }, (_, i) => holdEnvelope(storage, net, member, envelope(`aimeat-late-${i}`))));
    const kept = await storage.listMemory(NETWORK_GAII, { prefix: `held.${member}.` });
    expect(kept.length).toBeLessThanOrEqual(HOLD_PER_MEMBER);
    // What was answered kept is what is kept: the sender of one answered false tries again itself.
    expect(kept.length).toBe(HOLD_PER_MEMBER - 1 + answers.filter(Boolean).length);
  }, 180_000);

  it('one sender fills at most HOLD_PER_SENDER of a member\'s room, and another sender still gets in', async (ctx) => {
    const storage = st(); if (!storage) return ctx.skip();
    const net = `prover-sender-${randomUUID().slice(0, 8)}`;
    const member = `aimeat-away-${randomUUID().slice(0, 8)}`;
    for (let i = 0; i < HOLD_PER_SENDER; i++) expect(await holdEnvelope(storage, net, member, envelope('aimeat-loud'))).toBe(true);
    expect(await holdEnvelope(storage, net, member, envelope('aimeat-loud'))).toBe(false);
    expect(await holdEnvelope(storage, net, member, envelope('aimeat-quiet'))).toBe(true);
    const kept = await storage.listMemory(NETWORK_GAII, { prefix: `held.${member}.` });
    expect(kept.length).toBe(HOLD_PER_SENDER + 1);
  }, 120_000);

  it('a withdrawn member\'s kept envelopes are deleted, and a node admitted again is handed none', async (ctx) => {
    const storage = st(); if (!storage) return ctx.skip();
    const net = `prover-gone-${randomUUID().slice(0, 8)}`;
    await createNetwork(storage, config, { id: net, name: 'Gone', createdBy: 'alice' });
    const node = `aimeat-gone-${randomUUID().slice(0, 8)}`;
    expect((await admitToNetwork(storage, config, { network: net, role: 'sisainen' }, { nodeId: node, nodeUrl: 'https://gone.test', publicKey: 'k1' })).ok).toBe(true);
    expect(await holdEnvelope(storage, net, node, envelope())).toBe(true);
    const out = await revokeOp({ storage, config: config as never, peers: new Map() }, { network: net, nodeId: node });
    expect(out.ok).toBe(true);
    expect(await storage.listMemory(NETWORK_GAII, { prefix: `held.${node}.` })).toHaveLength(0);
    expect((await admitToNetwork(storage, config, { network: net, role: 'sisainen' }, { nodeId: node, nodeUrl: 'https://gone.test', publicKey: 'k2' })).ok).toBe(true);
    expect(await heldFor(storage, net, node)).toHaveLength(0);
  }, 120_000);
});

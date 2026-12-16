/**
 * @file test/unit/federation-network-sum-hand-edit.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An operator's change by hand to a link a network made is only tightened when a second
 *   network links the same node (finding L4 of federation phase 4; links.ts, relations.ts). A first
 *   connect makes the row and writes no `network.applied.<nodeId>` record, so the second network's
 *   connect sees no prior and overwrites the operator's change. SQLite by default; with DATABASE_URL
 *   set, PostgreSQL.
 * @usage cd aimeat && pnpm exec vitest run test/unit/federation-network-sum-hand-edit.test.ts
 * @version-history
 *   v1.0.3 — 2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   v1.0.2 — 2026-12-14 — Refuses a missing DATABASE_URL when the run asks for PostgreSQL (postgres-unit-files.test.ts).
 *   v1.0.1 — 2026-12-14 — Green with the fix: a row a network makes records what it applied, and a phase 1
 *     row takes its prior from the network that made it (relations.ts recordApplied, madeByApplied).
 *   v1.0.0 — 2026-12-14 — Initial (change-prover run on federation phase 4).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { rmSync, existsSync } from 'node:fs';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { generateKeyPair, sign } from '../../src/auth/keypair.js';
import { RULES_KIND, MEMBERSHIP_KIND, type NetworkRules, type MembershipCredential } from '../../src/services/federation/network/documents.js';
import { NETWORK_GAII, saveMembership, getMembership, type Membership } from '../../src/services/federation/network/store.js';
import { acceptConnection } from '../../src/services/federation/network/member.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('federation-network-sum-hand-edit');

const SQLITE_PATH = `./test/.federation-network-sum-hand-edit-${process.pid}.db`;
let storage: Storage;
const THIS = 'aimeat-alice';
const X = 'aimeat-xavier';
const HUB_P = 'aimeat-hub-p';
const HUB_Q = 'aimeat-hub-q';
const KEYS = [`network.member.${HUB_P}.pnet`, `network.member.${HUB_Q}.qnet`, `network.applied.${X}`];
const expires = () => new Date(Date.now() + 86_400_000).toISOString();

async function signed(privateKey: string, doc: object) {
  const text = JSON.stringify(doc);
  return { text, signature: await sign(privateKey, text) };
}

async function membershipOf(hub: string, network: string): Promise<{ m: Membership; rules: NetworkRules }> {
  const keys = await generateKeyPair();
  const rules: NetworkRules = {
    kind: RULES_KIND, network, hub, hub_url: `https://${hub}.test`, name: network, version: 1, issued_at: new Date().toISOString(),
    roles: [{ id: 'sisainen', name: 'Sisäinen', tier: 'member', ttl_days: 30, connects_to: '*',
      flags: { shareCatalogue: true, replicateMemory: true, allowRouting: true, allowMessaging: true } }],
  };
  const m: Membership = {
    network, hub, hubUrl: `https://${hub}.test`, hubPublicKey: keys.publicKey, role: 'sisainen', serial: `s-${hub}`,
    expiresAt: expires(), credential: { text: '{}', signature: 'x' },
    rulesVersion: 1, rules: await signed(keys.privateKey, rules), revocationsVersion: 1,
    joinedAt: new Date().toISOString(), connections: [],
  };
  return { m: await saveMembership(storage, m), rules };
}

const theirs = (hub: string, network: string): MembershipCredential => ({
  kind: MEMBERSHIP_KIND, network, hub, node_id: X, node_url: 'https://xavier.test', public_key: 'xavier-key',
  role: 'sisainen', tags: [], serial: `x-${hub}`, rules_version: 1, issued_at: new Date().toISOString(), expires_at: expires(),
});

async function clean() {
  for (const k of KEYS) await storage.deleteMemory(NETWORK_GAII, k).catch(() => {});
  await storage.deleteFederationPeer(X).catch(() => {});
}

beforeAll(async () => {
  storage = process.env.DATABASE_URL
    ? await createStorage({ provider: 'postgres-kysely', dbUrl: process.env.DATABASE_URL })
    : await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH });
  await clean();
}, 60_000);

afterAll(async () => {
  await clean();
  await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const s of ['', '-wal', '-shm']) if (existsSync(SQLITE_PATH + s)) { try { rmSync(SQLITE_PATH + s); } catch { /* scratch */ } }
});

describe('a second network linking a node an operator tightened by hand', () => {
  it('keeps the operator\'s change: the second network may only tighten it', async () => {
    const peers = new Map<string, PeerInfo>();
    const deps = { storage, peers, config: { nodeId: THIS, baseUrl: 'https://alice.test', federationTimeoutMs: 1000, federationUnvouchedNetworkTier: 'member' as const } };
    const p = await membershipOf(HUB_P, 'pnet');
    const q = await membershipOf(HUB_Q, 'qnet');

    // Network P makes the link: a new row with what P's role gives.
    const first = await acceptConnection(deps, { membership: p.m, rules: p.rules, credential: theirs(HUB_P, 'pnet') });
    expect(first.ok).toBe(true);
    expect(peers.get(X)?.replicateMemory).toBe(true);
    const appliedRecord = await storage.getMemory(NETWORK_GAII, `network.applied.${X}`);

    // The operator turns memory replication off on that link by hand.
    const tightened = { ...peers.get(X)!, replicateMemory: false };
    peers.set(X, tightened);
    await storage.saveFederationPeer(tightened);

    // Network Q links the same node (the other member connects through Q).
    const qm = (await getMembership(storage, 'qnet', HUB_Q))!;
    const second = await acceptConnection(deps, { membership: qm, rules: q.rules, credential: theirs(HUB_Q, 'qnet') });
    expect(second.ok).toBe(true);

    const row = peers.get(X)!;
    expect({ replicateMemory: row.replicateMemory, appliedRecordAfterFirstConnect: appliedRecord ? 'present' : 'absent' })
      .toEqual({ replicateMemory: false, appliedRecordAfterFirstConnect: appliedRecord ? 'present' : 'absent' });
  });
});

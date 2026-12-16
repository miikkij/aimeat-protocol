/**
 * @file test/unit/federation-network-prover.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Change-prover candidates for federation phase 1 networks (services/federation/network/).
 *   1. A renewal and a withdraw of the same member at once on the hub record.
 *   2. A node admitted again with a new code after a renewal: its earlier credentials are all revoked.
 *   3. An operator's suspended network-made link is not brought back by the other member's connect.
 * @usage cd aimeat && pnpm exec vitest run test/unit/federation-network-prover.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   v1.0.0 — 2026-12-13 — Initial (change-prover run).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { rmSync, existsSync } from 'node:fs';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys } from '../../src/auth/jwt.js';
import {
  createNetwork, getHubNetwork, issueCredential, renewCredential, revokeMember, saveMembership, type Membership,
} from '../../src/services/federation/network/store.js';
import { MEMBERSHIP_KIND, RULES_KIND, defaultRoles, signDocument, type MembershipCredential, type NetworkRules } from '../../src/services/federation/network/documents.js';
import { acceptConnection } from '../../src/services/federation/network/member.js';
import { hubSideFlags } from '../../src/services/federation/network/admission.js';
import { appliedOf } from '../../src/services/federation/network/links.js';
import type { PeerInfo } from '../../src/services/federation.js';

const SQLITE_PATH = `./test/.federation-network-prover-${process.pid}.db`;
const HUB = 'aimeat-unit-prover-hub';
const config = { nodeId: HUB, baseUrl: 'https://hub.test', federationTimeoutMs: 1000, federationUnvouchedNetworkTier: 'member' as const };
let storage: Storage;

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH });
  const kp = await generateKeyPair();
  await storage.setNodeKey(kp.publicKey, kp.privateKey);
  await initNodeKeys(kp.publicKey, kp.privateKey);
}, 60_000);

afterAll(async () => {
  await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const s of ['', '-wal', '-shm']) if (existsSync(SQLITE_PATH + s)) { try { rmSync(SQLITE_PATH + s); } catch { /* scratch */ } }
});

describe('the hub record', () => {
  it('a withdraw that lands while a renewal is in flight leaves the member no live credential', async () => {
    await createNetwork(storage, config, { id: 'race', name: 'Race', createdBy: 'alice' });
    await issueCredential(storage, config, 'race', { nodeId: 'aimeat-bob', nodeUrl: 'https://bob.test', publicKey: 'kb', role: 'sisainen' });
    // The renewal's first read returns, then the operator's withdraw commits, then the renewal writes.
    let armed = true;
    const racing = new Proxy(storage, {
      get(target, prop, recv) {
        if (prop === 'getMemory') {
          return async (owner: string, key: string) => {
            const rec = await target.getMemory(owner, key);
            if (armed && key === 'network.hub.race') { armed = false; await revokeMember(target, config, 'race', 'aimeat-bob'); }
            return rec;
          };
        }
        const v = Reflect.get(target, prop, recv);
        return typeof v === 'function' ? v.bind(target) : v;
      },
    }) as Storage;
    await renewCredential(racing, config, 'race', 'aimeat-bob', 'kb').catch(() => null);
    const net = await getHubNetwork(storage, 'race');
    const live = net!.members.filter(m => m.nodeId === 'aimeat-bob' && !m.revokedAt);
    expect(live.map(m => m.serial)).toEqual([]);
  });

  it('a node admitted again after a renewal has every earlier credential revoked', async () => {
    await createNetwork(storage, config, { id: 'again', name: 'Again', createdBy: 'alice' });
    const first = await issueCredential(storage, config, 'again', { nodeId: 'aimeat-carol', nodeUrl: 'https://carol.test', publicKey: 'kc', role: 'sisainen' });
    await renewCredential(storage, config, 'again', 'aimeat-carol', 'kc');
    const readmitted = await issueCredential(storage, config, 'again', { nodeId: 'aimeat-carol', nodeUrl: 'https://carol.test', publicKey: 'kc2', role: 'sisainen' });
    const revokedSerials = (JSON.parse(readmitted.network.revocations.text) as { serials: string[] }).serials;
    expect(revokedSerials).toContain(first.member.serial);
  });
});

describe('a member accepting a connection', () => {
  it('keeps the network-made link its operator suspended', async () => {
    const roles = defaultRoles();
    const rules: NetworkRules = { kind: RULES_KIND, network: 'park', hub: HUB, hub_url: config.baseUrl, name: 'Park', version: 1, issued_at: new Date().toISOString(), roles };
    const signedRules = (await signDocument(storage, rules))!;
    const mineDoc: MembershipCredential = {
      kind: MEMBERSHIP_KIND, network: 'park', hub: HUB, node_id: 'aimeat-self', node_url: 'https://self.test', public_key: 'kself',
      role: 'sisainen', tags: [], serial: 'sm', rules_version: 1, issued_at: new Date().toISOString(), expires_at: new Date(Date.now() + 86_400_000).toISOString(),
    };
    const theirs: MembershipCredential = { ...mineDoc, node_id: 'aimeat-dave', node_url: 'https://dave.test', public_key: 'kdave', serial: 'sd' };
    const relation = hubSideFlags(roles[0]!);
    const m: Membership = {
      network: 'park', hub: HUB, hubUrl: config.baseUrl, hubPublicKey: 'x', role: 'sisainen', serial: 'sm', expiresAt: mineDoc.expires_at,
      credential: (await signDocument(storage, mineDoc))!, rulesVersion: 1, rules: signedRules, revocationsVersion: 1, joinedAt: new Date().toISOString(),
      connections: [{ nodeId: 'aimeat-dave', nodeUrl: 'https://dave.test', role: 'sisainen', serial: 'sd', expiresAt: theirs.expires_at, at: new Date().toISOString(), madeByNetwork: true, applied: appliedOf(relation) }],
    };
    await saveMembership(storage, m);
    // The operator parked the link the network made (status suspended, nothing else changed).
    const row = {
      nodeId: 'aimeat-dave', url: 'https://dave.test', publicKey: 'kdave', status: 'suspended', addedAt: new Date().toISOString(), lastSeen: new Date().toISOString(),
      ...relation.flags, tier: relation.tier,
    } as unknown as PeerInfo;
    const peers = new Map<string, PeerInfo>([['aimeat-dave', row]]);
    await storage.saveFederationPeer(row);
    await acceptConnection({ storage, config, peers }, { membership: m, rules, credential: theirs });
    expect(peers.get('aimeat-dave')?.status).toBe('suspended');
  });
});

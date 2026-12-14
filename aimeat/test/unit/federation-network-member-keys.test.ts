/**
 * @file test/unit/federation-network-member-keys.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A member's network records keyed by hub and network (finding L1 of federation phase 4,
 *   services/federation/network/store.ts): a record phase 1 wrote under the network id alone is moved
 *   to its new key on its first read, only when it names that hub; two networks of one id are two
 *   records, and asking without the hub is refused NETWORK_AMBIGUOUS.
 * @usage cd aimeat && pnpm exec vitest run test/unit/federation-network-member-keys.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial (federation phase 4, L1).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { rmSync, existsSync } from 'node:fs';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { updateRecord } from '../../src/services/record-cas.js';
import {
  NETWORK_GAII, getMembership, listMemberships, recordConnection, saveMembership, NetworkStoreError, type Membership,
} from '../../src/services/federation/network/store.js';

const SQLITE_PATH = `./test/.federation-network-member-keys-${process.pid}.db`;
let storage: Storage;

const membership = (network: string, hub: string): Membership => ({
  network, hub, hubUrl: `https://${hub}.test`, hubPublicKey: `key-${hub}`, role: 'sisainen', serial: `s-${hub}`,
  expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  credential: { text: '{}', signature: 'x' }, rulesVersion: 1, rules: { text: '{}', signature: 'x' }, revocationsVersion: 1,
  joinedAt: new Date().toISOString(), connections: [],
});

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH });
}, 60_000);

afterAll(async () => {
  await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const s of ['', '-wal', '-shm']) if (existsSync(SQLITE_PATH + s)) { try { rmSync(SQLITE_PATH + s); } catch { /* scratch */ } }
});

describe('a member\'s network records', () => {
  it('moves a phase 1 record to its key by hub on the first read that names its hub', async () => {
    await updateRecord(storage, NETWORK_GAII, 'network.member.old', v => v, () => membership('old', 'aimeat-hub-a'), { tag: 'federation-network' });
    expect(await getMembership(storage, 'old', 'aimeat-hub-b')).toBeNull();
    expect(await storage.getMemory(NETWORK_GAII, 'network.member.old')).not.toBeNull();
    const moved = await getMembership(storage, 'old', 'aimeat-hub-a');
    expect(moved?.hub).toBe('aimeat-hub-a');
    expect(await storage.getMemory(NETWORK_GAII, 'network.member.old')).toBeNull();
    expect(await storage.getMemory(NETWORK_GAII, 'network.member.aimeat-hub-a.old')).not.toBeNull();
  });

  it('keeps two networks of one id apart, and refuses a read without the hub', async () => {
    await saveMembership(storage, membership('acme', 'aimeat-hub-a'));
    await saveMembership(storage, membership('acme', 'aimeat-hub-b'));
    const both = (await listMemberships(storage)).filter(m => m.network === 'acme');
    expect(both.map(m => m.hub).sort()).toEqual(['aimeat-hub-a', 'aimeat-hub-b']);
    await expect(getMembership(storage, 'acme')).rejects.toBeInstanceOf(NetworkStoreError);
    await expect(getMembership(storage, 'acme')).rejects.toMatchObject({ code: 'NETWORK_AMBIGUOUS', status: 409 });
    await recordConnection(storage, { network: 'acme', hub: 'aimeat-hub-b' }, {
      nodeId: 'aimeat-bob', role: 'sisainen', serial: 'sb', expiresAt: new Date(Date.now() + 86_400_000).toISOString(), at: new Date().toISOString(), madeByNetwork: true,
    });
    expect((await getMembership(storage, 'acme', 'aimeat-hub-b'))?.connections?.map(c => c.nodeId)).toEqual(['aimeat-bob']);
    expect((await getMembership(storage, 'acme', 'aimeat-hub-a'))?.connections).toEqual([]);
  });

  it('answers the only network of an id without the hub', async () => {
    await saveMembership(storage, membership('solo', 'aimeat-hub-c'));
    expect((await getMembership(storage, 'solo'))?.hub).toBe('aimeat-hub-c');
    expect(await getMembership(storage, 'none')).toBeNull();
  });
});

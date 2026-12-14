/**
 * @file test/unit/federation-network-legacy-move-race.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A phase 1 membership record moved to its key by hub (store.ts legacyMember, finding L1
 *   of federation phase 4) while a leave forgets the same membership: a read that took the old record
 *   before the leave writes it back under the new key after the leave deleted it. SQLite by default;
 *   with DATABASE_URL set, PostgreSQL.
 * @usage cd aimeat && pnpm exec vitest run test/unit/federation-network-legacy-move-race.test.ts
 * @version-history
 *   v1.0.2 — 2026-12-14 — Refuses a missing DATABASE_URL when the run asks for PostgreSQL (postgres-unit-files.test.ts).
 *   v1.0.1 — 2026-12-14 — Green with the fix: a phase 1 record is read and written where it is and never
 *     moved (store.ts keyOf), so nothing can write it back.
 *   v1.0.0 — 2026-12-14 — Initial (change-prover run on federation phase 4).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { rmSync, existsSync } from 'node:fs';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { updateRecord } from '../../src/services/record-cas.js';
import { NETWORK_GAII, dropMembership, getMembership, type Membership } from '../../src/services/federation/network/store.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('federation-network-legacy-move-race');

const SQLITE_PATH = `./test/.federation-network-legacy-move-race-${process.pid}.db`;
const KEYS = ['network.member.acme', 'network.member.aimeat-hub-a.acme'];
let storage: Storage;

const membership = (network: string, hub: string): Membership => ({
  network, hub, hubUrl: `https://${hub}.test`, hubPublicKey: `key-${hub}`, role: 'sisainen', serial: `s-${hub}`,
  expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  credential: { text: '{}', signature: 'x' }, rulesVersion: 1, rules: { text: '{}', signature: 'x' }, revocationsVersion: 1,
  joinedAt: new Date().toISOString(), connections: [],
});

async function clean() {
  for (const k of KEYS) await storage.deleteMemory(NETWORK_GAII, k).catch(() => {});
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

describe('a leave while a read moves the phase 1 record', () => {
  it('stays left: the membership is not written back', async () => {
    const ref = { network: 'acme', hub: 'aimeat-hub-a' };
    await updateRecord(storage, NETWORK_GAII, 'network.member.acme', v => v, () => membership('acme', 'aimeat-hub-a'), { tag: 'federation-network' });

    // The second caller (a sync round or a member's connect) has read the old record and is paused there.
    let release!: () => void;
    const paused = new Promise<void>(r => { release = r; });
    let readIt!: () => void;
    const hasRead = new Promise<void>(r => { readIt = r; });
    const slow = new Proxy(storage, {
      get(target, prop, recv) {
        const v = Reflect.get(target, prop, recv);
        if (prop !== 'getMemory') return typeof v === 'function' ? v.bind(target) : v;
        return async (gaii: string, key: string) => {
          const out = await target.getMemory(gaii, key);
          if (key === 'network.member.acme') { readIt(); await paused; }
          return out;
        };
      },
    }) as Storage;
    const reader = getMembership(slow, ref.network, ref.hub);
    await hasRead;

    // The operator leaves the network meanwhile: the membership is forgotten (member.ts leaveNetwork).
    expect(await dropMembership(storage, ref)).toBe(true);
    expect(await storage.getMemory(NETWORK_GAII, 'network.member.aimeat-hub-a.acme')).toBeNull();

    release();
    await reader;
    const after = await storage.getMemory(NETWORK_GAII, 'network.member.aimeat-hub-a.acme');
    expect(after?.value ?? null).toBeNull();
  });
});

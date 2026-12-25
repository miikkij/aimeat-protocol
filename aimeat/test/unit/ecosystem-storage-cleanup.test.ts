/**
 * @file test/unit/ecosystem-storage-cleanup.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The two clean-ups of the ecosystem app storage, on both backends: what a removed app
 *   left goes when its owner says so and never while the app is connected, and a connection request
 *   past its time goes whatever its state. The account erasure takes what removed apps left too.
 * @usage cd aimeat && DATABASE_URL=postgresql://… pnpm exec vitest run test/unit/ecosystem-storage-cleanup.test.ts
 *   Without DATABASE_URL the file checks SQLite only.
 * @version-history
 *   2026-12-25 — Initial (security review portion 54).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, now, NODE } from './erasure-test-kit.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { generateKeyPair } from '../../src/auth/keypair.js';

requirePostgresWhenAsked('ecosystem-storage-cleanup');

const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config: AimeatConfig = { ...loadConfig({}).config, nodeId: NODE };
beforeAll(async () => {
  setThisNodeId(NODE);
  for (const n of names) { const k = await generateKeyPair(); await storageOf(n).setNodeKey(k.publicKey, k.privateKey); }
});

const store = (s: Storage, ownerGaii: string) => s.setMemory({
  ownerGaii, key: 'crm.customers', value: { n: 1 }, visibility: 'private', tags: [], version: 1, createdAt: now(), updatedAt: now(),
} as never);
const kept = async (s: Storage, ownerGaii: string): Promise<boolean> => (await s.getMemory(ownerGaii, 'crm.customers')) !== null;

describe.each(names)('%s', (backend) => {
  it('what a removed app left goes, and what a connected app and another owner\'s app hold stays', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const gone = `eco:gone#${p.aliceGhii}`, live = `eco:live#${p.aliceGhii}`, bobs = `eco:gone#${p.bobGhii}`;
    await s.createEcosystemApp({
      geai: live, app: 'live', owner: p.alice, ownerGhii: p.aliceGhii, publicKey: 'k', scopes: [], dataAreas: [],
      status: 'active', createdAt: now(), updatedAt: now(), lastSeen: now(),
    } as never);
    for (const id of [gone, live, bobs]) await store(s, id);

    expect(await s.deleteRemovedEcosystemAppData(live)).toBe(false);
    expect(await s.deleteRemovedEcosystemAppData(p.aliceGhii), 'only an app\'s identity').toBe(false);
    expect(await s.deleteRemovedEcosystemAppData(gone)).toBe(true);
    expect([await kept(s, gone), await kept(s, live), await kept(s, bobs)]).toEqual([false, true, true]);
  });

  it('a request past its time goes in every state, and one still waiting stays', async () => {
    const s = storageOf(backend);
    const tag = randomUUID().slice(0, 8);
    const request = async (name: string, status: string, ms: number): Promise<string> => {
      const deviceCode = `${name}-${tag}`;
      await s.createEcoAuth({
        deviceCode, userCode: `${name}-${tag}`.toUpperCase(), ownerName: `alice${tag}`, app: name, status, publicKey: 'k', scopes: [],
        createdAt: now(), expiresAt: new Date(Date.now() + ms).toISOString(), pollInterval: 5,
      } as never);
      return deviceCode;
    };
    const past = [await request('p', 'pending', -1000), await request('e', 'expired', -1000), await request('a', 'approved', -1000)];
    const waiting = await request('w', 'pending', 60_000);
    expect(await s.cleanupExpiredEcoAuth()).toBeGreaterThanOrEqual(3);
    for (const code of past) expect(await s.getEcoAuthByDeviceCode(code)).toBeNull();
    expect(await s.getEcoAuthByDeviceCode(waiting)).not.toBeNull();
  });

  it('the erasure of an account takes what its removed apps left, and nothing of a similar name', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const mine = `eco:gone#${p.aliceGhii}`, similar = `eco:gone#x${p.aliceGhii}`;
    for (const id of [mine, similar]) await store(s, id);
    const out = await eraseOwner(s, NODE, p.alice, config);
    expect(out.nameReservedFor, 'no step failed').toBeUndefined();
    expect([await kept(s, mine), await kept(s, similar)]).toEqual([false, true]);
  });
});

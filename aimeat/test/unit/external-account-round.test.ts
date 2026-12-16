/**
 * @file test/unit/external-account-round.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An outsider's account closes after its last day (federation phase D.1;
 *   services/account/external.ts and external-round.ts): the hourly round closes an account whose mark
 *   has ended, leaves one whose mark runs on, and a later invitation only lengthens a mark. The E2E suite
 *   e2e-federation-outsiders proves the invitation path; the day passing is proved here.
 * @usage pnpm exec vitest run test/unit/external-account-round.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-16 — An account the operator opens again after the round closed it stays open, and a
 *     later invitation with a later end opens a new period (change-prover run on federation phase D).
 *   v1.0.0 — 2026-12-16 — Initial (federation phase D.1).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { rmSync, existsSync } from 'node:fs';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { EXTERNAL_GAII, externalMarkOf, markExternal } from '../../src/services/account/external.js';
import { closeEndedExternals } from '../../src/services/account/external-round.js';
import { reactivateOwnerByOperator } from '../../src/services/owner/lifecycle.js';

const SQLITE_PATH = `./test/.external-account-round-${process.pid}.db`;
let storage: Storage;

const owner = async (name: string) => storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: new Date().toISOString() } as never);

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH });
}, 60_000);

afterAll(async () => {
  await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const s of ['', '-wal', '-shm']) if (existsSync(SQLITE_PATH + s)) { try { rmSync(SQLITE_PATH + s); } catch { /* scratch file */ } }
});

describe('an outsider account closes after its last day', () => {
  it('closes an ended mark, leaves a running one, and a later invitation only lengthens a mark', async () => {
    await owner('ended');
    await owner('running');
    // A mark that ended yesterday, as the record stands after its days ran out.
    const past = new Date(Date.now() - 86_400_000).toISOString();
    await storage.setMemory({
      key: 'external.ended', ownerGaii: EXTERNAL_GAII, value: { until: past, organisms: ['org-1'], at: past } as never,
      visibility: 'private', tags: ['external-account'], ttlHours: null, version: 1, createdAt: past, updatedAt: past,
    } as never);
    const running = await markExternal(storage, 'running', { days: 30, organismId: 'org-1' });
    const shorter = await markExternal(storage, 'running', { days: 2, organismId: 'org-2' });
    expect(shorter.until).toBe(running.until);
    expect(shorter.organisms.sort()).toEqual(['org-1', 'org-2']);

    expect(await closeEndedExternals(storage)).toBe(1);
    expect((await storage.getOwner('ended'))?.disabledAt).toBeTruthy();
    expect((await storage.getOwner('running'))?.disabledAt).toBeFalsy();
    expect(await externalMarkOf(storage, 'running')).not.toBeNull();
    // The round again closes nothing more.
    expect(await closeEndedExternals(storage)).toBe(0);

    // The operator opens the closed account again: the next round leaves it open.
    expect((await reactivateOwnerByOperator(storage, 'ended')).ok).toBe(true);
    expect(await closeEndedExternals(storage)).toBe(0);
    expect((await storage.getOwner('ended'))?.disabledAt).toBeFalsy();
    expect((await externalMarkOf(storage, 'ended'))?.closedAt).toBeTruthy();
    // A new invitation with a later end opens a new period, which the round closes when it ends.
    const renewed = await markExternal(storage, 'ended', { days: 5, organismId: 'org-3' });
    expect(renewed.closedAt).toBeUndefined();
  });
});

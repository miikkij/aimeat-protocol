/**
 * @file test/unit/app-space-unused-sweep.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The weekly sweep that marks an app space nobody read in a year
 *   (services/app-space/unused-sweep.ts), on a real SQLite storage with the clock passed in: it marks
 *   nothing before the node has counted reads for a year; then it marks a space that holds something
 *   and was not read since, and leaves a space read in the year and an empty space alone; a second run
 *   marks nothing more; and a read clears the mark.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-space-unused-sweep.test.ts
 * @version-history
 *   2026-12-23 — The owner's notice is read back in the owner's language.
 *   2026-12-08 — Initial (app space phase 4).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { rmSync, existsSync } from 'node:fs';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { markUnusedSpaces, RECORDING_SINCE } from '../../src/services/app-space/unused-sweep.js';

const SQLITE_PATH = `./test/.app-space-unused-sweep-${process.pid}.db`;
const OWNER = { ownerGhii: 'alice@n', ownerName: 'alice' };
const STALE = 'app_01a00000-0000-7000-8000-000000000001';
const READ = 'app_01a00000-0000-7000-8000-000000000002';
const EMPTY = 'app_01a00000-0000-7000-8000-000000000003';
let s: Storage;

beforeAll(async () => {
  s = await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH });
  const made = '2026-06-01T00:00:00.000Z';
  await s.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: made });
  await s.createGHII({ ghii: OWNER.ownerGhii, username: 'alice', nodeId: 'n', ownerName: 'alice', displayName: 'alice',
    verificationLevel: 0, totpEnabled: false, locale: 'es', createdAt: made, updatedAt: made } as never);
  for (const [appId, filename] of [[STALE, 'stale.html'], [READ, 'read.html'], [EMPTY, 'empty.html']] as const) {
    await s.ensureAppIdentity({ appId, ...OWNER, filename, createdAt: '2026-06-01T00:00:00.000Z' });
  }
  const at = '2026-12-10T00:00:00.000Z';
  for (const appId of [STALE, READ]) {
    await s.setMemory({ key: 'appspace.levels.one', ownerGaii: `app:${appId}`, value: { x: 1 }, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
  }
  await s.touchAppSpace(READ, 'read', '2027-11-01T00:00:00.000Z');
}, 60_000);

afterAll(async () => {
  await (s as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const suffix of ['', '-wal', '-shm']) {
    const p = SQLITE_PATH + suffix;
    if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch file */ } }
  }
});

const config = {} as AimeatConfig;
const mark = async (id: string) => (await s.getAppIdentity(id))?.unusedAt ?? null;

describe('markUnusedSpaces', () => {
  it('marks nothing until the node has counted reads for a year', async () => {
    const almost = Date.parse(RECORDING_SINCE) + 364 * 86_400_000;
    expect(await markUnusedSpaces(s, config, almost)).toBe(0);
    expect(await mark(STALE)).toBeNull();
  });

  it('marks a space that holds something and was not read in a year, and leaves the others', async () => {
    const now = Date.parse('2028-01-01T00:00:00.000Z');
    expect(await markUnusedSpaces(s, config, now)).toBe(1);
    expect(await mark(STALE)).toBe('2028-01-01T00:00:00.000Z');
    expect(await mark(READ)).toBeNull();
    expect(await mark(EMPTY)).toBeNull();
    expect(await markUnusedSpaces(s, config, now + 7 * 86_400_000)).toBe(0);
    // The app belongs to nobody but its owner, who reads Spanish and is told once.
    const told = (await s.listMemory(OWNER.ownerGhii, { prefix: 'notif.' })).map(r => r.value as { type: string; title: string; link?: string });
    expect(told.map(n => [n.type, n.title, n.link])).toEqual([['app_space_unused', 'Nadie ha leído los datos de stale.html en un año', '/v1/appcat']]);
  });

  it('a read clears the mark', async () => {
    await s.touchAppSpace(STALE, 'read', '2028-01-02T00:00:00.000Z');
    expect(await mark(STALE)).toBeNull();
  });
});

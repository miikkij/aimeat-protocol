/**
 * @file test/unit/tour-seen.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The person's record of the page tours they have seen (public/js/tours/seen.js): a tour
 *   not yet marked is written once, a tour already marked at its version writes nothing however often
 *   the compass is pressed, a new version of a tour is written again, and a mark made in another tab
 *   is kept. Every press wrote the record again before: it had reached version 42 for seven marks.
 * @usage cd aimeat && pnpm exec vitest run test/unit/tour-seen.test.ts
 * @version-history
 *   v1.0.0 - 2026-12-29 - Initial (wish-opastuksen-nelj-korjausta-kielen-vaihto-hidas-lataus-turhat-).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

/** The record as the server holds it, and every write the page makes. */
const server: { value: any; version: number | null; writes: Array<{ how: string; value: any }> } = { value: null, version: null, writes: [] };

vi.mock('/js/services/memory.js', () => ({
  getMemory: async () => ({ data: server.version == null ? { exists: false, value: null } : { exists: true, value: server.value, version: server.version } }),
  createMemory: async (_key: string, value: any) => { server.writes.push({ how: 'create', value }); server.value = value; server.version = 1; },
  updateMemory: async (_key: string, value: any, version: number) => {
    if (version !== server.version) throw new Error('VERSION_CONFLICT');
    server.writes.push({ how: 'update', value }); server.value = value; server.version = (server.version ?? 0) + 1;
  },
}));
vi.mock('/js/services/auth.js', () => ({ hasSession: () => true }));
vi.mock('/js/swallowed.js', () => ({ swallowed: () => {} }));

async function freshSeen() {
  vi.resetModules();
  // @ts-expect-error a page module, JSDoc-typed, with no declaration file
  return import('../../public/js/tours/seen.js');
}

beforeEach(() => { server.value = null; server.version = null; server.writes = []; });

describe('the record of the tours a person has seen', () => {
  it('writes a tour not yet marked once, and nothing more for the same tour and version', async () => {
    const seen = await freshSeen();
    const home = { id: 'home', version: 1 };
    await seen.markSeen(home);
    await seen.markSeen(home);
    await seen.markSeen(home);
    expect(server.writes.map((w) => w.how)).toEqual(['create']);
    expect(server.value).toEqual({ seen: { home: 1 } });
  });

  it('writes nothing when the page load read the tour as seen already', async () => {
    server.value = { seen: { agents: 1 } }; server.version = 7;
    const seen = await freshSeen();
    expect(seen.isSeen(await seen.readSeen(), { id: 'agents', version: 1 })).toBe(true);
    await seen.markSeen({ id: 'agents', version: 1 });
    expect(server.writes).toEqual([]);
    expect(server.version).toBe(7);
  });

  it('writes a new version of a tour, and keeps a mark another tab made', async () => {
    server.value = { seen: { home: 1 } }; server.version = 3;
    const seen = await freshSeen();
    await seen.readSeen();
    server.value = { seen: { home: 1, chat: 1 } }; server.version = 4;
    await seen.markSeen({ id: 'home', version: 2 });
    expect(server.writes).toHaveLength(1);
    expect(server.value).toEqual({ seen: { home: 2, chat: 1 } });
  });

  it('writes nothing when another tab marked the same tour first', async () => {
    const seen = await freshSeen();
    await seen.readSeen();
    server.value = { seen: { settings: 1 } }; server.version = 2;
    await seen.markSeen({ id: 'settings', version: 1 });
    expect(server.writes).toEqual([]);
  });
});

/**
 * @file test/unit/organism-location-size.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An organism's location has a size limit on create and on update
 *   (services/organism/lifecycle.ts): a place name takes a name's length and the whole at most 1000
 *   characters. Usage kept: an ordinary place with coordinates is stored as sent, and a longer location
 *   stored before may come back unchanged or shorter and does not grow.
 * @usage cd aimeat && pnpm exec vitest run test/unit/organism-location-size.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 78).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { OrganismRecord } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { createOrganismRecord, updateOrganismRecord } from '../../src/services/organism/lifecycle.js';
import { standingAccount } from '../helpers/standing-account.js';

const config = { nodeId: 'n1', baseUrl: 'http://localhost:1' } as AimeatConfig;
const PLACE = { city: 'Tampere', area: 'Pirkanmaa', country: 'Finland', geo: { lat: 61.4981, lon: 23.761 } };
const OVERSIZED: Array<[string, Record<string, unknown>, RegExp]> = [
  ['a city of a million characters', { city: 'x'.repeat(1_000_000) }, /location\.city takes at most 200/],
  ['an area of 201 characters', { ...PLACE, area: 'x'.repeat(201) }, /location\.area takes at most 200/],
  ['a large value in a field of its own', { ...PLACE, note: 'x'.repeat(5000) }, /location takes at most 1000/],
  ['a large nested value', { ...PLACE, geo: { points: Array.from({ length: 2000 }, (_, i) => i) } }, /location takes at most 1000/],
];

describe('the size of an organism\'s location', () => {
  let storage: SqliteStorage;
  beforeEach(async () => { storage = new SqliteStorage(':memory:'); await standingAccount(storage, 'alice'); });
  afterEach(() => { storage.close(); });

  const create = (location?: unknown) => createOrganismRecord({ storage, config }, 'alice', { name: 'Club', ...(location ? { location } : {}) } as Parameters<typeof createOrganismRecord>[2]);
  const update = (organism: OrganismRecord, location: unknown, more: object = {}) =>
    updateOrganismRecord({ storage, config }, organism, { ...more, location } as Parameters<typeof updateOrganismRecord>[2]);
  async function club(location?: unknown): Promise<OrganismRecord> {
    const made = await create(location);
    if (!made.ok) throw new Error(made.message);
    return made.organism;
  }

  it.each(OVERSIZED)('%s is refused on create and on update', async (_what, location, message) => {
    expect(await create(location)).toMatchObject({ ok: false, status: 400, message: expect.stringMatching(message) });
    const organism = await club(PLACE);
    expect(await update(organism, location)).toMatchObject({ ok: false, status: 400, message: expect.stringMatching(message) });
    expect((await storage.getOrganism(organism.id))?.location).toEqual(PLACE);
  });

  it('kept: an ordinary place with coordinates, and place names at their limit, are stored as sent', async () => {
    expect((await club(PLACE)).location).toEqual(PLACE);
    const full = { city: 'c'.repeat(200), area: 'a'.repeat(200), country: 'f'.repeat(200) };
    expect(await update(await club(), full)).toMatchObject({ ok: true });
  });

  it('kept: a longer location stored before comes back with another field or shorter, and does not grow', async () => {
    const long = { ...PLACE, city: 'x'.repeat(3000) };
    const old = { ...(await club(PLACE)), location: long } as unknown as OrganismRecord;
    expect(await update(old, long, { description: 'new' })).toMatchObject({ ok: true });
    expect(await update(old, { ...long, city: 'x'.repeat(2500) })).toMatchObject({ ok: true });
    expect(await update(old, { ...long, city: 'x'.repeat(3001) })).toMatchObject({ ok: false, status: 400 });
  });
});

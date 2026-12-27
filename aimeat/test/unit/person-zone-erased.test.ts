/**
 * @file test/unit/person-zone-erased.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The clock and the language a person's browser sent (services/account-facts/person-zone.ts) belong to that
 *   account. After its erasure the next holder of the name gets neither, also when another process of the
 *   node still remembers them, and gets their own from their own chat turn. A person's own clock works as
 *   before. The erasure is the real one (eraseOwner). SQLite always, PostgreSQL when DATABASE_URL is set.
 * @usage cd aimeat && pnpm exec vitest run test/unit/person-zone-erased.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 79, lead 4).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { NODE, now, people, twoProviders, type People, type TestStorage } from './erasure-test-kit.js';
import type { AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { homeFeedAsShown, type FeedItem } from '../../src/services/home/feed.js';
import { notePersonZone, rememberPersonZone } from '../../src/services/account-facts/person-zone.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';

requirePostgresWhenAsked('person-zone-erased');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config = { nodeId: NODE, siteLinks: {} } as unknown as AimeatConfig;
const rows: FeedItem[] = [{ kind: 'agent_task_done', at: '2026-11-02T05:00:00Z', link: null, data: { title: 'x' } }];

/** The time on the person's clock, as their home shows it. */
const shown = async (s: TestStorage, owner: string) => (await homeFeedAsShown(s, config, owner, { items: rows, total: 1 })).items[0]!.at_local;
const madeAt = async (s: TestStorage, owner: string) => (await s.getGHIIByOwner(owner))!.createdAt;
/** The next person who registers the released name; `more`: what they chose in their settings. */
async function registerAgain(s: TestStorage, p: People, more: Record<string, unknown> = {}): Promise<void> {
  await s.createOwner({ name: p.alice, displayName: 'Next', publicKey: 'pk2', roles: ['owner'], createdAt: now() });
  await s.createGHII({ ghii: p.aliceGhii, username: p.alice, nodeId: NODE, ownerName: p.alice, displayName: 'Next', verificationLevel: 0, totpEnabled: false, createdAt: now(), updatedAt: now(), ...more });
}
const erase = (s: TestStorage, p: People) => eraseOwner(s, NODE, p.alice, { nodeId: NODE } as AimeatConfig);

describe.each(names)('the clock a person\'s browser sent (%s)', which => {
  let s: TestStorage;
  let p: People;
  beforeEach(async () => { setThisNodeId(NODE); s = storageOf(which); p = await people(s); });

  it('usage: the person\'s own home is on their clock and in their chat\'s language, and one with no chat turn has none', async () => {
    await rememberPersonZone(s, p.alice, 'Europe/Helsinki', 'fi');
    // 05:00 UTC is 7.00 in Helsinki in November.
    expect(await shown(s, p.alice)).toMatch(/klo 7\.00$/);
    expect(await shown(s, p.bob)).toBeUndefined();
    await rememberPersonZone(s, p.alice, 'Not/AZone', 'en');
    expect(await shown(s, p.alice)).toMatch(/klo 7\.00$/);
  }, 60_000);

  it('the next holder of the name gets neither the clock nor the language', async () => {
    notePersonZone(p.alice, 'Europe/Helsinki', 'fi', await madeAt(s, p.alice));
    expect(await shown(s, p.alice)).toMatch(/klo 7\.00$/);
    await erase(s, p);
    await registerAgain(s, p);
    expect(await shown(s, p.alice)).toBeUndefined();
  }, 60_000);

  it('nor from a process that did not run the erasure and still remembers the earlier holder', async () => {
    const earlier = await madeAt(s, p.alice);
    await erase(s, p);
    // Their own zone and language are set, so a language of the earlier holder would show in the words.
    await registerAgain(s, p, { timezone: 'Europe/Helsinki', locale: 'en' });
    notePersonZone(p.alice, 'America/New_York', 'fi', earlier);
    expect(await shown(s, p.alice)).toMatch(/at 07:00$/);
    // Their own chat turn is remembered for them.
    await rememberPersonZone(s, p.alice, 'Europe/Helsinki', 'es');
    expect(await shown(s, p.alice)).toMatch(/a las 7:00$/);
  }, 60_000);
});

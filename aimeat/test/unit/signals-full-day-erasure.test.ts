/**
 * @file test/unit/signals-full-day-erasure.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A stream whose day was full when its account was erased: the next holder of the name
 *   starts with an empty report and their first visitor is counted.
 *   On SQLite and, when DATABASE_URL is set, on PostgreSQL.
 * @usage cd aimeat && pnpm exec vitest run test/unit/signals-full-day-erasure.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { NODE, now, people, twoProviders } from './erasure-test-kit.js';
import type { AimeatConfig } from '../../src/config.js';
import { initNodeKeys } from '../../src/auth/jwt.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { MAX_HITS_PER_STREAM_PER_DAY, dayOf, emptyDay, emptyMonth, monthKey, monthOf } from '../../src/models/signal-schemas.js';
import { readReport, recordHit, saveStream } from '../../src/services/signals/signal-service.js';
import { resetFullDays } from '../../src/services/signals/full-days.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';

requirePostgresWhenAsked('signals-full-day-erasure');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
beforeAll(async () => { const k = await generateKeyPair(); await initNodeKeys(k.publicKey, k.privateKey); });
afterEach(() => { resetFullDays(); });

describe.each(names)('a full day and an erased account: %s', (which) => {
  it('the next holder of the name starts from zero', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const hit = () => recordHit(s, { ownerGhii: p.aliceGhii, streamId: 'news', event: 'open', userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/128.0 Safari/537.36' });
    await saveStream(s, p.aliceGhii, { streamId: 'news' });
    const month = monthOf(now());
    const rec = emptyMonth('news', month, now());
    rec.days[dayOf(now())] = { ...emptyDay(), total: MAX_HITS_PER_STREAM_PER_DAY };
    await s.setMemory({ key: monthKey('news', month), ownerGaii: p.aliceGhii, value: rec as unknown as Record<string, unknown>, visibility: 'owner', tags: [], ttlHours: null, version: 1, createdAt: now(), updatedAt: now() } as Parameters<typeof s.setMemory>[0]);
    for (let i = 0; i < 41; i++) await hit();

    await eraseOwner(s, NODE, p.alice, { nodeId: NODE } as AimeatConfig);
    expect(await s.getMemory(p.aliceGhii, monthKey('news', month))).toBeFalsy();

    await s.createOwner({ name: p.alice, displayName: p.alice, publicKey: 'pk2', roles: ['owner'], createdAt: now() });
    await saveStream(s, p.aliceGhii, { streamId: 'news' });
    const first = await hit();
    const { hits, dropped } = (await readReport(s, p.aliceGhii, 'news')).totals;
    expect({ first, hits, dropped }).toMatchObject({ first: { counted: true }, hits: 1, dropped: 0 });
  });
});

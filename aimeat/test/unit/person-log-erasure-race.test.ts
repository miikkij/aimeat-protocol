/**
 * @file test/unit/person-log-erasure-race.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A home log made by a request in flight while the person is erased
 *   (services/identity-record/person-store.ts homeLogOf, services/owner/erasure.ts step person_log). The
 *   request read "no log" before the erasure and writes the inception after it; the log must not
 *   outlive the erasure, or the next person under the freed name inherits it.
 * @usage cd aimeat && pnpm exec vitest run test/unit/person-log-erasure-race.test.ts
 * @version-history
 *   v1.0.2 — 2026-12-14 — Refuses a missing DATABASE_URL when the run asks for PostgreSQL (postgres-unit-files.test.ts).
 *   v1.0.1 — 2026-12-14 — Green with the fix: homeLogOf forgets a log whose account is gone and refuses.
 *   v1.0.0 — 2026-12-14 — Initial (change-prover, federation phase 4, 4.1).
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { generateKeyPair } from '../../src/auth/keypair.js';
import { homeLogOf, storedHomeLog, PERSON_GAII } from '../../src/services/identity-record/person-store.js';
import { twoProviders, people, holdFirst, eraseDuring, NODE } from './erasure-test-kit.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('person-log-erasure-race');

const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

describe.each(names)('an erasure during a first homeLogOf on %s', (name) => {
  it('leaves no home log for the erased person', async () => {
    const s = storageOf(name);
    const key = await generateKeyPair();
    await s.setNodeKey(key.publicKey, key.privateKey);
    const p = await people(s);
    const held = holdFirst(s, 'getMemory', 'after', a => a[0] === PERSON_GAII && a[1] === `person.${p.aliceGhii}`);
    // The log made for the erased person is refused once the erasure has run (NOT_FOUND).
    const making = homeLogOf(s, { nodeId: NODE, baseUrl: 'https://home.invalid' }, p.aliceGhii).catch((e: Error) => e);
    await eraseDuring(s, p, held, making);
    held.restore();
    expect(await s.getGHII(p.aliceGhii)).toBeNull();
    expect(await storedHomeLog(s, p.aliceGhii)).toBeNull();
  }, 60_000);
});

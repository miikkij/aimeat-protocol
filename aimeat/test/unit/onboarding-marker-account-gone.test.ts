/**
 * @file test/unit/onboarding-marker-account-gone.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An onboarding marker is written after the answer of the act it measures, so the account
 *   can be erased before it lands. It is not written then, before or in the write itself, and nothing
 *   stays under the name for its next holder. A standing account gets its marker once, as before. On
 *   SQLite and, when DATABASE_URL is set, on PostgreSQL.
 * @usage cd aimeat && pnpm exec vitest run test/unit/onboarding-marker-account-gone.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial, with the fix.
 */
import { describe, it, expect, beforeEach, onTestFinished } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, holdFirst, NODE } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { ACTIVATED_KEY, recordActivation } from '../../src/services/onboarding/funnel.js';
import { writeMarkerOnce } from '../../src/services/onboarding/markers.js';

requirePostgresWhenAsked('onboarding-marker-account-gone');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test', encryptionKey: 'ab'.repeat(32) } as unknown as AimeatConfig;
beforeEach(() => { setThisNodeId(NODE); });

describe.each(names)('an onboarding marker: %s', which => {
  it('is not written for an account that is erased already', async () => {
    const s = storageOf(which); const p = await people(s);
    await eraseOwner(s, NODE, p.alice, config);
    await recordActivation(s, config, p.alice, 'app');
    expect(await s.getMemory(p.aliceGhii, ACTIVATED_KEY)).toBeNull();
  }, 60_000);

  it('is not written when the account is erased between its read and its write', async () => {
    const s = storageOf(which); const p = await people(s);
    const held = holdFirst(s, 'withAccounts', 'before');
    onTestFinished(() => { held.release(); held.restore(); });
    const work = writeMarkerOnce(s, p.aliceGhii, ACTIVATED_KEY, { kind: 'app' });
    expect(await Promise.race([held.began.then(() => 'waiting'), work])).toBe('waiting');
    await eraseOwner(s, NODE, p.alice, config);
    held.release();
    expect(await work).toBe(false);
    expect(await s.getMemory(p.aliceGhii, ACTIVATED_KEY)).toBeNull();
  }, 60_000);

  it('use kept: a standing account gets it once', async () => {
    const s = storageOf(which); const p = await people(s);
    await recordActivation(s, config, p.bob, 'app');
    expect((await s.getMemory(p.bobGhii, ACTIVATED_KEY))?.value).toMatchObject({ kind: 'app' });
    expect(await writeMarkerOnce(s, p.bobGhii, ACTIVATED_KEY, { kind: 'agent' })).toBe(false);
  }, 60_000);
});

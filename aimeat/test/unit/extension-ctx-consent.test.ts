/**
 * @file test/unit/extension-ctx-consent.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An extension's ctx.consent.check and ctx.consent.require (services/extension/ctx.ts),
 *   on a real storage. A consent row stays `active` until the consent-expiry job runs, up to ten
 *   minutes after its end time, so the end time is compared where the consent is read, as
 *   extensionConsentHolds does (services/extension/consent.ts).
 *
 *   FAIL FIRST, 2026-12-13: the ended consent's two cases were red before ctx.consent compared the end
 *   time (coherence review C8). The live and the open-ended consent were green before and after.
 * @usage cd aimeat && pnpm exec vitest run test/unit/extension-ctx-consent.test.ts
 * @version-history
 *   2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   2026-12-13 — Initial (coherence review C8).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { buildExtensionCtx } from '../../src/services/extension/ctx.js';

const OWNER = 'alice@node-1';
let s: Storage & { close(): void | Promise<void> };

beforeAll(async () => {
  s = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as typeof s;
  const at = new Date(Date.now() - 3_600_000).toISOString();
  const rows: Array<[string, string, string | null]> = [
    ['c-ended', 'profile-matching-ended', new Date(Date.now() - 60_000).toISOString()],
    ['c-live', 'profile-matching', new Date(Date.now() + 3_600_000).toISOString()],
    ['c-open', 'profile-matching-open', null],
  ];
  for (const [id, purpose, expires] of rows) {
    await s.createConsent({
      id, ownerGaii: OWNER, dataPattern: 'profile.*', recipient: '*', purpose,
      scope: 'local', expires, status: 'active', grantedAt: at, revokedAt: null,
    });
  }
});
afterAll(async () => { await s.close(); });

const ctx = () => buildExtensionCtx({
  capabilities: { network: false, ai: false, email: false, payments: false, declared: true },
  config: { nodeId: 'node-1' } as AimeatConfig, storage: s, extMemoryOwner: 'ext:matching',
  caller: { gaii: OWNER, owner: 'alice', roles: ['owner'] }, extConfig: {}, logPrefix: '[ext:matching]',
});

describe('ctx.consent reads the end time', () => {
  it('a consent whose end time has passed does not count, though its row is still active', async () => {
    expect(await ctx().consent.check!(OWNER, 'profile-matching-ended')).toBe(false);
    await expect(ctx().consent.require!(OWNER, 'profile-matching-ended')).rejects.toThrow('CONSENT_REQUIRED: profile-matching-ended');
  });

  it('USE KEPT: a consent still within its end time, and one without an end, count', async () => {
    expect(await ctx().consent.check!(OWNER, 'profile-matching')).toBe(true);
    expect(await ctx().consent.check!(OWNER, 'profile-matching-open')).toBe(true);
    await expect(ctx().consent.require!(OWNER, 'profile-matching')).resolves.toBeUndefined();
    expect(await ctx().consent.check!(OWNER, 'never-given')).toBe(false);
  });
});

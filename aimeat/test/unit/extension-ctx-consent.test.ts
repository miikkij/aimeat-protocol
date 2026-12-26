/**
 * @file test/unit/extension-ctx-consent.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An extension's ctx.consent.check and ctx.consent.require (services/extension/internal/ctx.ts),
 *   on a real storage. A consent row stays `active` until the consent-expiry job runs, up to ten
 *   minutes after its end time, so the end time is compared where the consent is read, as
 *   extensionConsentHolds does (services/extension/internal/consent.ts).
 *
 *   FAIL FIRST, 2026-12-13: the ended consent's two cases were red before ctx.consent compared the end
 *   time (coherence review C8). The live and the open-ended consent were green before and after.
 * @usage cd aimeat && pnpm exec vitest run test/unit/extension-ctx-consent.test.ts
 * @version-history
 *   2026-12-17 — A consent that names another extension (`ext:<other>`) does not count (F-624e1af15c).
 *   2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   2026-12-13 — Initial (coherence review C8).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { buildExtensionCtx } from '../../src/services/extension/internal/ctx.js';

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

// F-624e1af15c, FAIL FIRST 2026-12-17: the first case was red on the old code (a consent the person
// gave to the extension "other" answered true for "matching"). The second was green before and after.
describe('ctx.consent and a consent that names an extension', () => {
  const mine = () => buildExtensionCtx({
    capabilities: { network: false, ai: false, email: false, payments: false, declared: true },
    config: { nodeId: 'node-1' } as AimeatConfig, storage: s, extMemoryOwner: 'ext:matching',
    extension: { name: 'matching', owner: 'alice' },
    caller: { gaii: OWNER, owner: 'alice', roles: ['owner'] }, extConfig: {}, logPrefix: '[ext:matching]',
  });
  beforeAll(async () => {
    const twoHoursAgo = new Date(Date.now() - 7_200_000).toISOString();
    await s.createExtension({
      name: 'matching', version: '1.0.0', description: 'consent test', author: 'alice', status: 'active', requiredApis: [],
      actions: [], config: {}, limits: { memoryMb: 16, timeoutMs: 1000, maxApiCalls: 10 }, federation: { advertise: false, capabilities: [] },
      installedBy: 'alice', installedAt: twoHoursAgo,
    } as never);
    const at = new Date(Date.now() - 3_600_000).toISOString();
    for (const [id, purpose, dataPattern] of [['c-other', 'extension_email', 'ext:other'], ['c-mine', 'extension_notify', 'ext:matching']]) {
      await s.createConsent({ id, ownerGaii: OWNER, dataPattern, recipient: '*', purpose, scope: 'local', expires: null, status: 'active', grantedAt: at, revokedAt: null });
    }
  });

  it('a consent the person gave to another extension does not count for this one', async () => {
    expect(await mine().consent.check!(OWNER, 'extension_email')).toBe(false);
    await expect(mine().consent.require!(OWNER, 'extension_email')).rejects.toThrow('CONSENT_REQUIRED: extension_email');
  });

  it('USE KEPT: a consent naming this extension, and one naming no extension, count', async () => {
    expect(await mine().consent.check!(OWNER, 'extension_notify')).toBe(true);
    expect(await mine().consent.check!(OWNER, 'profile-matching')).toBe(true);
  });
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

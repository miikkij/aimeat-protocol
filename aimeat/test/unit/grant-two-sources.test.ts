/**
 * @file test/unit/grant-two-sources.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Free access that two decisions give ends when the last one ends. A provider carries bob on
 *   one capability under two of their apps: one grant record holds the right, so lowering bob in one app
 *   used to end what the other app gave him. Runs on SQLite, and on PostgreSQL where DATABASE_URL is set.
 * @structure two apps · the provider's own grant beside an app · the ceiling · the designed use · old records
 * @usage cd aimeat && pnpm exec vitest run test/unit/grant-two-sources.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 43, coherence m47).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { Storage } from '../../src/storage/interface.js';
import { syncGrantsForMember } from '../../src/services/app/grant-sync.js';
import { issueGrant, persistEntitlement, readEntitlementForCall, readGrantForCall, revokeGrant } from '../../src/services/metered/entitlements.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders } from './erasure-test-kit.js';

requirePostgresWhenAsked('grant-two-sources');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const NODE = 'aimeat-local-001-dev';
const COORD = { ext: 'paidext', action: 'run' };

describe.each(names)('a grant two decisions give [%s]', (provider) => {
  let storage: Storage;
  let alice = '', bob = '', A = '', B = '';

  beforeEach(async () => {
    storage = await storageOf(provider);
    const tag = randomUUID().slice(0, 8);
    alice = `alice${tag}`; bob = `bob${tag}`;
    A = `${alice}/club.html`; B = `${alice}/shop.html`;
    const at = new Date(Date.now() - 60_000).toISOString();
    for (const name of [alice, bob]) {
      await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at });
      await storage.createGHII({ username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, verificationLevel: 0, ownerName: name, createdAt: at, updatedAt: at } as never);
    }
  });

  const give = (appId: string | null, cap: number | null = null) => issueGrant(storage, {
    consumerGaii: `${bob}@${NODE}`, appId, providerGhii: `${alice}@${NODE}`, ...COORD, unit: 'morsels', listPricePerCall: 5,
    capCarriedUnits: cap, reason: appId ? { appId, role: 'member' } : null, grantedBy: alice,
  });
  /** The member keeps nothing under this app: what a removal and a demotion to a role without a plan do. */
  const lower = (appId: string) => syncGrantsForMember(storage, {
    providerOwner: alice, providerGhii: `${alice}@${NODE}`, consumer: `${bob}@${NODE}`, appId, role: 'member', offeringIds: [],
  });
  const grant = () => readGrantForCall(storage, `${bob}@${NODE}`, COORD.ext, COORD.action);
  const callsFree = async () => !!(await readEntitlementForCall(storage, `${bob}@${NODE}`, COORD.ext, COORD.action))?.grant;

  it('lowering the member in the second app leaves what the first app gives', async () => {
    await give(A);
    await give(B);
    const out = await lower(B);
    expect(out.revoked).toEqual(['paidext/run']);
    expect(out.remaining).toEqual([]);
    expect(await callsFree()).toBe(true);
    expect((await grant())!.grant!.reason).toEqual({ appId: A, role: 'member' });
  });

  it('lowering the member in the first app leaves what the second app gives', async () => {
    await give(A);
    await give(B);
    expect((await lower(A)).revoked).toEqual(['paidext/run']);
    expect(await callsFree()).toBe(true);
    expect((await grant())!.grant!.reason).toEqual({ appId: B, role: 'member' });
  });

  it('the right ends when the last app withdraws it, and a new approval starts clean', async () => {
    await give(A);
    await give(B);
    await lower(B);
    await lower(A);
    expect(await callsFree()).toBe(false);
    expect((await grant())!.state).toBe('revoked');
    await give(B);
    expect(await callsFree()).toBe(true);
    // Only the present decision counts: the first app ended before, so the second ends it alone.
    await lower(B);
    expect(await callsFree()).toBe(false);
  });

  it('the provider\'s own grant outside any app stays when an app lowers the member', async () => {
    await give(null, 100);
    await give(A);
    await lower(A);
    expect(await callsFree()).toBe(true);
    // The ceiling the provider set for the grant of their own holds again.
    expect((await grant())!.grant!.capCarriedUnits).toBe(100);
  });

  it('use kept: one app withdraws what it alone gave, and the provider ends a whole grant at once', async () => {
    await give(A);
    expect((await lower(A)).revoked).toEqual(['paidext/run']);
    expect(await callsFree()).toBe(false);

    await give(A);
    await give(B);
    expect(await revokeGrant(storage, `${bob}@${NODE}`, COORD.ext, COORD.action)).toBe(true);
    expect(await callsFree()).toBe(false);
  });

  it('use kept: a grant from before the list of decisions is found by the app it names', async () => {
    const now = await give(A);
    const before = { ...now.grant! };
    delete before.sources;
    await persistEntitlement(storage, { ...now, grant: before });
    await give(B);
    await lower(B);
    expect(await callsFree()).toBe(true);
    await lower(A);
    expect(await callsFree()).toBe(false);
  });
});

/**
 * @file test/unit/custody-account-warning.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Security overview tells the operator when the account `apps.custody_account` names
 *   cannot hold the apps left to the operator (deactivated, no operator any more, or no such account), and
 *   which account holds them in its place. A setting that names nobody, or an active operator, says nothing.
 * @usage cd aimeat && pnpm exec vitest run test/unit/custody-account-warning.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (security review, item 45.2).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { buildSecurityOverview } from '../../src/services/security/security-overview.js';

let storage: Storage;
const account = (name: string, roles: string[], createdAt: string) => storage.createOwner({ name, displayName: name, publicKey: 'pk', roles, createdAt } as never);
const custodyOf = async (named: string) => {
  const config = structuredClone(loadConfig({ checkSettings: false }).config) as AimeatConfig;
  config.authLogPath = '';
  config.appCustodyAccount = named;
  const now = (await buildSecurityOverview(config, storage)).now;
  return { custody: now.custody_account, status: now.status };
};

beforeEach(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
  await account('alice', ['owner', 'operator'], '2026-01-01T00:00:00.000Z');
  await account('bob', ['owner', 'operator'], '2026-02-01T00:00:00.000Z');
  await account('carol', ['owner'], '2026-03-01T00:00:00.000Z');
}, 60_000);
afterEach(async () => { await (storage as unknown as { close?: () => void | Promise<void> }).close?.(); });

describe('now.custody_account', () => {
  it('says nothing when no account is named, or the named one is an active operator', async () => {
    expect((await custodyOf('')).custody).toEqual({ named: null, in_use: 'alice', reason: null, zone: 'healthy', message: null });
    expect((await custodyOf('bob')).custody).toEqual({ named: 'bob', in_use: 'bob', reason: null, zone: 'healthy', message: null });
  });

  it('warns when the named account is deactivated, and names the account that is used', async () => {
    await storage.updateOwner('bob', { disabledAt: new Date().toISOString() } as never);
    const { custody, status } = await custodyOf('bob');
    expect(custody).toMatchObject({ named: 'bob', in_use: 'alice', reason: 'deactivated', zone: 'watch' });
    expect(custody.message).toContain('apps.custody_account');
    expect(custody.message).toContain('alice');
    expect(status).toBe('watch');
  });

  it('warns when the named account is no operator, or does not exist', async () => {
    expect((await custodyOf('carol')).custody).toMatchObject({ named: 'carol', in_use: 'alice', reason: 'not_operator', zone: 'watch' });
    expect((await custodyOf('dave')).custody).toMatchObject({ named: 'dave', in_use: 'alice', reason: 'no_account', zone: 'watch' });
  });

  it('says that nobody holds the apps when no operator is active', async () => {
    for (const name of ['alice', 'bob']) await storage.updateOwner(name, { disabledAt: new Date().toISOString() } as never);
    expect((await custodyOf('bob')).custody).toMatchObject({ named: 'bob', in_use: null, reason: 'deactivated', zone: 'watch' });
  });
});

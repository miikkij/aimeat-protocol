/**
 * @file test/unit/active-operator-lookups.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Each code path that picks the node's operator picks an active account, over a real SQLite
 *   storage: the marketplace fee, the account the node's own documents count into, the custody of an
 *   erased person's app, and the operators the federation card names. A deactivated operator cannot
 *   sign in, so nothing new goes to that account; when it is active again it is picked again.
 * @usage cd aimeat && pnpm exec vitest run test/unit/active-operator-lookups.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-24 — The account apps.custody_account names must be an active operator (security review, item 45.2).
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 43).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { resolveOperatorFeeGhii } from '../../src/services/morsel/marketplace-fee.js';
import { resolvePlaceOwner } from '../../src/services/visibility/visibility-counter.js';
import { custodyAccountOf } from '../../src/services/app/transfer/service.js';
import { buildNodeCard } from '../../src/services/federation/book.js';

const NODE = `active-op-${randomUUID().slice(0, 8)}`;
const config = { nodeId: NODE, baseUrl: 'http://localhost:1', federationBookListed: true } as unknown as AimeatConfig;
let storage: Storage;

const operator = (name: string, createdAt: string) => storage.createOwner({
  name, displayName: name, publicKey: 'pk', roles: ['owner', 'operator'], createdAt,
} as never);
const deactivate = (name: string, on: boolean) => storage.updateOwner(name, { disabledAt: on ? new Date().toISOString() : null } as never);
const cardNames = async () => ((await buildNodeCard(config, storage)).operators ?? []).map(o => o.ghii).sort();

beforeAll(async () => { storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }); }, 60_000);
afterAll(async () => { await (storage as unknown as { close?: () => void | Promise<void> }).close?.(); });

describe('the operator a code path picks', () => {
  it('is asked again on a node that had none, and is the oldest one', async () => {
    expect(await resolveOperatorFeeGhii(storage, config)).toBeNull();
    await operator('bob', '2026-03-01T00:00:00.000Z');
    expect(await resolveOperatorFeeGhii(storage, config)).toBe(`bob@${NODE}`);
    await operator('alice', '2026-01-01T00:00:00.000Z');
    expect(await resolvePlaceOwner(storage, config)).toBe(`alice@${NODE}`);
    expect((await custodyAccountOf({ storage, config }))?.name).toBe('alice');
    expect(await cardNames()).toEqual([`alice@${NODE}`, `bob@${NODE}`]);
  });

  it('is never a deactivated account, also when the account was remembered', async () => {
    expect(await resolveOperatorFeeGhii(storage, config)).toBe(`bob@${NODE}`);
    await deactivate('bob', true);
    expect(await resolveOperatorFeeGhii(storage, config)).toBe(`alice@${NODE}`);
    expect(await cardNames()).toEqual([`alice@${NODE}`]);
    await deactivate('bob', false);
    await deactivate('alice', true);
    expect(await resolveOperatorFeeGhii(storage, config)).toBe(`bob@${NODE}`);
    expect(await resolvePlaceOwner(storage, config)).toBe(`bob@${NODE}`);
    expect((await custodyAccountOf({ storage, config }))?.name).toBe('bob');
  });

  // `apps.custody_account` names an account; the setting stays as written when the account changes (item 45.2).
  describe('the account apps.custody_account names', () => {
    const naming = (appCustodyAccount: string) => ({ storage, config: { ...config, appCustodyAccount } as AimeatConfig });
    const holder = async (name: string) => (await custodyAccountOf(naming(name)))?.name;

    it('holds the apps while it is an active operator, also when another operator is older', async () => {
      await deactivate('alice', false);
      expect(await holder('bob')).toBe('bob');
    });

    it('holds nothing while it is deactivated, and holds them again when it is active', async () => {
      await deactivate('bob', true);
      expect(await holder('bob')).toBe('alice');
      await deactivate('bob', false);
      expect(await holder('bob')).toBe('bob');
    });

    it('holds nothing when it is no operator any more, or was erased', async () => {
      await operator('carol', '2026-05-01T00:00:00.000Z');
      expect(await holder('carol')).toBe('carol');
      await storage.updateOwner('carol', { roles: ['owner'] } as never);
      expect(await holder('carol')).toBe('alice');
      await storage.deleteOwner('carol');
      expect(await holder('carol')).toBe('alice');
    });

    it('is nobody when no operator is active, so the erasure asks for one', async () => {
      await deactivate('alice', true);
      await deactivate('bob', true);
      expect(await holder('bob')).toBeUndefined();
      await deactivate('bob', false);
    });
  });

  it('is nobody when every operator is deactivated', async () => {
    await deactivate('bob', true);
    expect(await resolveOperatorFeeGhii(storage, config)).toBeNull();
    expect(await resolvePlaceOwner(storage, config)).toBeNull();
    expect(await custodyAccountOf({ storage, config })).toBeNull();
    expect(await cardNames()).toEqual([]);
  });
});

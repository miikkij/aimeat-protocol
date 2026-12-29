/**
 * @file test/unit/erased-records-not-in-bin.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the node keeps about a person outside the person's own records goes for good, and does not
 *   lie in the deleted-memory bin until its grace time ends: the compliance documents of an erased owner's
 *   apps, the operator's approval for payouts, the lock of an app move, the record of a reserved name, and an
 *   old purchase of an app's product or membership. Runs on SQLite, and on PostgreSQL where DATABASE_URL is set.
 * @usage cd aimeat && pnpm exec vitest run test/unit/erased-records-not-in-bin.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (security review portion 92, part K).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';
import { deletedMemoryPages } from '../../src/storage/memory-pages.js';
import { putApproval, readApproval } from '../../src/commerce/beneficiary-release.js';
import { NS_PURCHASE, sweepGuestPurchases } from '../../src/commerce/membership-guest.js';
import { NS_PRODUCT_PURCHASE, sweepProductPurchases } from '../../src/commerce/product-sale.js';
import { moveLockKey } from '../../src/services/app/move-ops.js';
import { appDocsOfOwner, removeComplianceDocs, writeDoc } from '../../src/services/compliance-record/docs.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { forgetPendingErasure, readPendingErasure, reserveErasedName } from '../../src/services/owner/erasure-pending.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders } from './erasure-test-kit.js';

requirePostgresWhenAsked('erased-records-not-in-bin');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const DAY = 86_400_000;

describe.each(names)('records about a person do not stay in the bin [%s]', (provider) => {
  let storage: Storage;
  let config: AimeatConfig;
  let node = '', alice = '', bob = '', tag = '';

  const system = () => `system@${node}`;
  const binned = async (ownerPrefix: string, holds: string): Promise<string[]> => {
    const keys: string[] = [];
    for await (const page of deletedMemoryPages(storage, { ownerPrefix }, 100)) {
      keys.push(...page.filter(r => `${r.key} ${JSON.stringify(r.value)}`.includes(holds)).map(r => r.key));
    }
    return keys;
  };
  const put = (ownerGaii: string, key: string, value: unknown) => {
    const at = new Date().toISOString();
    return storage.setMemory({ key, ownerGaii, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at } as Parameters<Storage['setMemory']>[0]);
  };
  const docOf = (owner: string, app: string) => writeDoc(storage, node, 'registers', { kind: 'app', ownerName: owner, app }, { items: [] } as never, `${owner}@${node}`);

  beforeEach(async () => {
    storage = await storageOf(provider);
    tag = randomUUID().slice(0, 8);
    node = `bin-${tag}`; alice = `alice${tag}`; bob = `bob${tag}`;
    config = { nodeId: node } as AimeatConfig;
    for (const name of [alice, bob]) {
      const at = new Date().toISOString();
      await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at });
      await storage.createGHII({ username: name, nodeId: node, ghii: `${name}@${node}`, displayName: name, verificationLevel: 0, ownerName: name, createdAt: at, updatedAt: at } as never);
    }
  });

  it('the erasure of an account leaves none of the node\'s records about it in the bin, and other people\'s stay', async () => {
    for (const name of [alice, bob]) {
      await docOf(name, 'club.html');
      await docOf(name, 'shop.html');
      // An app deleted before: its documents lie in the bin already.
      expect(await removeComplianceDocs(storage, node, { kind: 'app', ownerName: name, app: 'shop.html' })).toBe(1);
      await putApproval(storage, { ghii: `${name}@${node}`, state: 'verified', evidence: `contract of ${name}`, verifiedBy: 'carol' });
      await put(system(), moveLockKey(name), { at: 'now' });
    }

    expect((await eraseOwner(storage, node, alice, config)).nameReservedFor).toBeUndefined();

    expect(await binned(system(), alice)).toEqual([]);
    expect(await binned('beneficiary-approval', alice)).toEqual([]);
    expect(await readApproval(storage, `${alice}@${node}`)).toBeNull();
    expect(await appDocsOfOwner(storage, node, alice)).toEqual([]);

    expect((await readApproval(storage, `${bob}@${node}`))?.state).toBe('verified');
    expect((await appDocsOfOwner(storage, node, bob)).length).toBe(1);
    expect((await binned(system(), bob)).length).toBe(1);
    expect(await storage.getMemory(system(), moveLockKey(bob))).toBeTruthy();
  });

  it('the record of a reserved name goes for good when the last step is done', async () => {
    await storage.deleteOwner(alice);
    await reserveErasedName(storage, node, { name: alice, agents: [`claude#${alice}@${node}`], pseudonym: 'erased-1', steps: ['files'], at: new Date().toISOString() });
    expect(await readPendingErasure(storage, node, alice)).toBeTruthy();
    await forgetPendingErasure(storage, node, alice);
    expect(await readPendingErasure(storage, node, alice)).toBeNull();
    expect(await binned(system(), alice)).toEqual([]);
  });

  it('an old purchase goes for good, and a paid one with no end stays', async () => {
    const old = new Date(Date.now() - 60 * DAY).toISOString();
    const product = (id: string, more: Record<string, unknown>) => put(NS_PRODUCT_PURCHASE, `appprodpur.${tag}.${id}`, {
      id, appId: `${alice}/club.html`, product: 'ticket', title: 'Ticket', amount: 5, currency: 'EUR', uses: 1, refs: [`seat-${tag}`], cardPages: [], createdAt: old, expiresAt: old, ...more,
    });
    await product('open', { status: 'open' });
    await product('refunded', { status: 'refunded', refundedAt: old });
    await product('ended', { status: 'paid', validUntil: old });
    await product('kept', { status: 'paid' });
    await put(NS_PURCHASE, `appmempur.gm_${tag}`, {
      id: `gm_${tag}`, appId: `${alice}/club.html`, role: 'member', emailHash: 'h', emailShown: `guest-${tag}@example.com`, amount: 5, currency: 'EUR', days: 30, renews: false,
      status: 'delivered', cardPages: [], createdAt: old, expiresAt: old, deliveredAt: old,
    });

    expect(await sweepProductPurchases(storage)).toBeGreaterThanOrEqual(3);
    expect(await sweepGuestPurchases(storage)).toBeGreaterThanOrEqual(1);

    expect(await binned(NS_PRODUCT_PURCHASE, tag)).toEqual([]);
    expect(await binned(NS_PURCHASE, tag)).toEqual([]);
    expect(await storage.getMemory(NS_PRODUCT_PURCHASE, `appprodpur.${tag}.ended`)).toBeFalsy();
    expect(await storage.getMemory(NS_PRODUCT_PURCHASE, `appprodpur.${tag}.kept`)).toBeTruthy();
  });
});

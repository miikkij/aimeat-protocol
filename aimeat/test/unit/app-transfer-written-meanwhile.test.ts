/**
 * @file test/unit/app-transfer-written-meanwhile.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a move of an app deletes, it deletes only as it was read (security review portion 77),
 *   over a real SQLite storage. An offer made or changed between the read and the delete stays: in the
 *   erasure of the recipient, in the removal of an expired offer and in a decline. A platform record of the
 *   app written meanwhile moves with its new value, and one removed meanwhile does not move at all.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-transfer-written-meanwhile.test.ts
 * @version-history
 *   2026-12-26 — Initial (security review portion 77).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { AimeatConfig } from '../../src/config.js';
import type { MemoryRecord } from '../../src/storage/interface.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { appKeySegment } from '../../src/services/app-record/record-keys.js';
import { declineTransfer } from '../../src/services/app/transfer/service.js';
import { listOffersTo, readOffer, removeOffersOf, writeOffer, type AppTransferOffer } from '../../src/services/app/transfer/internal/offers.js';
import { TRANSFER_STEPS, type MoveCtx } from '../../src/services/app/transfer/internal/steps.js';
import { newAppId } from '../../src/utils/app-id.js';

const N = 'node-test';
const NS = 'app-transfer';
const DAY = 86_400_000;
const stores: SqliteStorage[] = [];
afterEach(() => { for (const s of stores.splice(0)) s.close(); });
function store() { const s = new SqliteStorage(':memory:'); stores.push(s); return s; }

function offer(to: string, over: Partial<AppTransferOffer> = {}): AppTransferOffer {
  return {
    appId: newAppId(), filename: 'shop.html', from: { ownerGhii: `alice@${N}`, ownerName: 'alice' }, to: { ownerGhii: `${to}@${N}`, ownerName: to },
    choices: { domains: 'remove', opening: 'end', formerOwner: 'none' }, offeredBy: `alice@${N}`,
    offeredAt: new Date(Date.now() - 1000).toISOString(), expiresAt: new Date(Date.now() + DAY).toISOString(), ...over,
  };
}
const keyOf = (o: AppTransferOffer) => `apptransfer.${o.appId}`;
const stored = async (s: SqliteStorage, o: AppTransferOffer) => (await s.getMemory(NS, keyOf(o)))?.value ?? null;
const makeOwner = (s: SqliteStorage, name: string) => s.createOwner({
  name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: new Date(Date.now() - 30 * DAY).toISOString(),
} as never);

/** Run `then` once, right after the first call of `method` that `when` answers yes to has read. */
function afterRead(s: SqliteStorage, method: 'getMemory' | 'listAllMemoryByKeyShape', when: (key: string) => boolean, then: () => Promise<unknown>): () => boolean {
  const real = (s[method] as (...a: unknown[]) => Promise<unknown>).bind(s);
  let ran = false;
  (s as unknown as Record<string, unknown>)[method] = async (...args: unknown[]) => {
    const out = await real(...args);
    if (!ran && when(String(method === 'getMemory' ? args[1] : args[0]))) { ran = true; await then(); }
    return out;
  };
  return () => ran;
}

describe('the offers that name an erased account', () => {
  it('leaves an offer its owner made to somebody else after the list was read', async () => {
    const s = store();
    const old = offer('bob');
    const next = offer('carol', { appId: old.appId, offeredAt: new Date().toISOString() });
    await writeOffer(s, old);
    const ran = afterRead(s, 'listAllMemoryByKeyShape', p => p === 'apptransfer.', () => writeOffer(s, next));
    expect(await removeOffersOf(s, `bob@${N}`)).toBe(0);
    expect(ran()).toBe(true);
    expect(await stored(s, old)).toEqual(next);
  });

  it('removes an offer that was changed meanwhile and still names the account', async () => {
    const s = store();
    const old = offer('bob');
    await writeOffer(s, old);
    afterRead(s, 'listAllMemoryByKeyShape', p => p === 'apptransfer.', () => writeOffer(s, { ...old, revision: 2, note: 'read this' }));
    expect(await removeOffersOf(s, `bob@${N}`)).toBe(1);
    expect(await stored(s, old)).toBeNull();
  });

  it('removes them for good, and leaves the offers of others', async () => {
    const s = store();
    const [to, from, other] = [offer('bob'), offer('dave', { from: { ownerGhii: `bob@${N}`, ownerName: 'bob' } }), offer('carol')];
    for (const o of [to, from, other]) await writeOffer(s, o);
    expect(await removeOffersOf(s, `bob@${N}`)).toBe(2);
    expect(await stored(s, other)).toEqual(other);
    // The bin would keep the erased name for its grace period.
    expect(await s.listDeletedMemory(NS)).toEqual([]);
  });
});

describe('an expired offer', () => {
  const expired = { expiresAt: new Date(Date.now() - 1000).toISOString() };

  it('is read as the new offer that replaced it while it was being removed', async () => {
    const s = store();
    const old = offer('bob', expired);
    const next = offer('carol', { appId: old.appId });
    await writeOffer(s, old);
    const ran = afterRead(s, 'getMemory', k => k === keyOf(old), () => writeOffer(s, next));
    expect(await readOffer(s, old.appId)).toEqual(next);
    expect(ran()).toBe(true);
    expect(await stored(s, old)).toEqual(next);
  });

  it('leaves the new offer in place when a list meets the expired one', async () => {
    const s = store();
    const old = offer('bob', expired);
    const next = offer('bob', { appId: old.appId });
    await writeOffer(s, old);
    afterRead(s, 'listAllMemoryByKeyShape', p => p === 'apptransfer.', () => writeOffer(s, next));
    expect(await listOffersTo(s, `bob@${N}`)).toEqual([next]);
    expect(await stored(s, old)).toEqual(next);
  });

  it('is removed for good', async () => {
    const s = store();
    const old = offer('bob', expired);
    await writeOffer(s, old);
    expect(await readOffer(s, old.appId)).toBeNull();
    expect(await stored(s, old)).toBeNull();
    expect(await s.listDeletedMemory(NS)).toEqual([]);
  });
});

describe('a decline', () => {
  const declines = (s: SqliteStorage, o: AppTransferOffer) => declineTransfer({ storage: s, config: { nodeId: N } as AimeatConfig }, {
    caller: callerFromAuth({ sub: `bob@${N}`, owner: 'bob', roles: ['owner'], scopes: [] } as never, N, s), appId: o.appId,
  });

  it('removes the offer the recipient read, not one made to somebody else meanwhile', async () => {
    const s = store();
    for (const name of ['alice', 'bob', 'carol']) await makeOwner(s, name);
    const old = offer('bob');
    const next = offer('carol', { appId: old.appId, offeredAt: new Date().toISOString() });
    await writeOffer(s, old);
    const ran = afterRead(s, 'getMemory', k => k === keyOf(old), () => writeOffer(s, next));
    expect(await declines(s, old)).toMatchObject({ ok: true, declined: true });
    expect(ran()).toBe(true);
    expect(await stored(s, old)).toEqual(next);
  });

  it('removes the offer when nothing changed', async () => {
    const s = store();
    for (const name of ['alice', 'bob']) await makeOwner(s, name);
    const old = offer('bob');
    await writeOffer(s, old);
    expect(await declines(s, old)).toMatchObject({ ok: true, declined: true });
    expect(await stored(s, old)).toBeNull();
  });
});

describe('a platform record of an app that moves', () => {
  const FROM = 'alice/shop.html';
  const TO = 'bob/shop.html';
  const fromKey = `appmember.${appKeySegment(FROM)}.dave`;
  const toKey = `appmember.${appKeySegment(TO)}.dave`;
  const run = (s: SqliteStorage) => TRANSFER_STEPS.find(x => x.name === 'platform records')!.run({
    storage: s, config: { nodeId: N }, from: { ownerGhii: `alice@${N}`, ownerName: 'alice' }, to: { ownerGhii: `bob@${N}`, ownerName: 'bob' },
    filename: 'shop.html', stableId: 'app_x', choices: { domains: 'remove', opening: 'end', formerOwner: 'none' }, by: `bob@${N}`, nodeId: N,
    fromRef: FROM, toRef: TO, remaining: [],
  } as unknown as MoveCtx);
  const member = (role: string): MemoryRecord => {
    const at = new Date().toISOString();
    return { key: fromKey, ownerGaii: 'app-member', value: { appId: FROM, role }, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at };
  };

  it('moves with the value written while the step ran', async () => {
    const s = store();
    await s.setMemory(member('editor'));
    const ran = afterRead(s, 'getMemory', k => k === fromKey, () => s.setMemory(member('viewer')));
    await run(s);
    expect(ran()).toBe(true);
    expect((await s.getMemory('app-member', toKey))?.value).toEqual({ appId: TO, role: 'viewer' });
    expect(await s.getMemory('app-member', fromKey)).toBeNull();
    expect(await s.listDeletedMemory('app-member')).toEqual([]);
  });

  it('does not come back under the new owner when it was removed while the step ran', async () => {
    const s = store();
    await s.setMemory(member('editor'));
    const ran = afterRead(s, 'getMemory', k => k === fromKey, () => s.deleteMemory('app-member', fromKey));
    await run(s);
    expect(ran()).toBe(true);
    expect(await s.getMemory('app-member', toKey)).toBeNull();
  });

  it('moves as it is when nothing was written', async () => {
    const s = store();
    await s.setMemory(member('editor'));
    expect(await run(s)).toBe(1);
    expect((await s.getMemory('app-member', toKey))?.value).toEqual({ appId: TO, role: 'editor' });
    expect(await s.getMemory('app-member', fromKey)).toBeNull();
    expect(await s.listDeletedMemory('app-member')).toEqual([]);
  });
});

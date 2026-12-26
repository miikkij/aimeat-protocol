/**
 * @file test/unit/reuse-records.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The records behind content reuse: the money an agent may spend in a month, the receipts,
 *   the maker's count and what an account erasure takes out of them. Each case names the harm it stops:
 *   two agents both passing on the last euro, one use counted twice, a deleted account left by name in
 *   another maker's record. And the order of a search, which decides what a person sees first. Both
 *   backends when DATABASE_URL is set.
 * @usage cd aimeat && pnpm exec vitest run test/unit/reuse-records.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-24 — Two callers of one charge are counted once, and it is given back when neither signs.
 *   v1.0.0 — 2026-12-24 — Initial (content reuse).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { rmSync, existsSync } from 'node:fs';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { termsOfLicence } from '../../src/services/datapackage/reuse-terms.js';
import { REUSE_LIMITS, type Receipt, type ReuseDeps, type ReuseItem } from '../../src/services/reuse/contract.js';
import { addReceipt, forgetReuseOf, listReceipts, readMaterialUses, recordUse, removeReceipt, uncountUse, usesOfMine } from '../../src/services/reuse/receipts.js';
import { askRule, clearRule, readRule, reserveSpending, ruleView, setRule, settleSpending } from '../../src/services/reuse/internal/rule.js';
import { bestFirst } from '../../src/services/reuse/internal/find.js';

requirePostgresWhenAsked('reuse-records');

const N = 'reuse-unit-node';
const EUR = 1_000_000;
const SQLITE_PATH = `./test/.reuse-records-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const config = { ...loadConfig().config, nodeId: N, baseUrl: 'http://localhost' } as AimeatConfig;
const provs: Array<{ name: string; storage: Storage }> = [];
let n = 0;
/** An account of its own per case, so no case reads another's records. */
const who = (name: string): string => `${name}${process.pid}x${++n}@${N}`;
const local = (ghii: string): string => ghii.split('@')[0]!;
const ccBy = termsOfLicence('CC-BY-4.0');
/** A charge of its own per call, so no case joins another's. */
const charge = () => ({ key: `of-${++n}`, id: `buyer-${n}` });
const nc = termsOfLicence('CC-BY-NC-4.0');

const receipt = (id: string, over: Partial<Receipt> = {}): Receipt => ({
    id, at: '2026-12-24T10:00:00.000Z', material: { id: 'pkg:alice/prices', title: 'Prices', maker: 'alice', where: N, version: 'v1' },
    purpose: 'Table', work: 'Letter', uses: ['publish'], terms: ccBy, credit: 'Prices, alice', by: 'bob@x', name_visible: false, maker_told: true, ...over,
});

beforeAll(async () => {
    provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
    if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
}, 60_000);
afterAll(async () => {
    for (const { storage } of provs) await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
    for (const s of ['', '-wal', '-shm']) if (existsSync(SQLITE_PATH + s)) { try { rmSync(SQLITE_PATH + s); } catch { /* scratch */ } }
});
const each = async (run: (storage: Storage, deps: ReuseDeps) => Promise<void>): Promise<void> => {
    for (const { storage } of provs) await run(storage, { storage, config } as ReuseDeps);
};

describe('the month\'s money', () => {
    it('without a permission, and with one for free material only, nothing may be bought', () => each(async storage => {
        const bob = who('bob');
        const buy = { amount: EUR, currency: 'EUR', terms: ccBy, ...charge() };
        expect(await reserveSpending(storage, bob, buy)).toMatchObject({ ok: false, code: 'PERMISSION_NEEDED' });
        await setRule(storage, bob, [], null);
        expect(await reserveSpending(storage, bob, buy)).toMatchObject({ ok: false, code: 'PERMISSION_NEEDED' });
    }));

    it('ten purchases at the same moment never pass the limit', () => each(async storage => {
        const bob = who('bob');
        await setRule(storage, bob, [], { amount: 3 * EUR, currency: 'EUR' });
        const all = await Promise.all(Array.from({ length: 10 }, () => reserveSpending(storage, bob, { amount: EUR, currency: 'EUR', terms: ccBy, ...charge() })));
        expect(all.filter(r => r.ok)).toHaveLength(3);
        expect(ruleView(await readRule(storage, bob))).toMatchObject({ rule: { spent_this_month: 3 * EUR, left_this_month: 0 } });
    }));

    it('a purchase that did not happen gives its money back, and a refused one takes none', () => each(async storage => {
        const bob = who('bob');
        await setRule(storage, bob, ['commercial'], { amount: 2 * EUR, currency: 'EUR' });
        expect(await reserveSpending(storage, bob, { amount: EUR, currency: 'EUR', terms: nc, ...charge() })).toMatchObject({ ok: false });
        expect(await reserveSpending(storage, bob, { amount: EUR, currency: 'USD', terms: ccBy, ...charge() })).toMatchObject({ ok: false });
        const mine = charge();
        const held = await reserveSpending(storage, bob, { amount: 2 * EUR, currency: 'EUR', terms: ccBy, ...mine });
        expect(held.ok).toBe(true);
        expect(await settleSpending(storage, bob, mine.key, mine.id, false)).toBe(false);
        const after = await readRule(storage, bob);
        expect(ruleView(after)).toMatchObject({ rule: { spent_this_month: 0 } });
        expect(after?.open).toBeUndefined();
    }));

    it('ten callers of one charge are counted once, and one of them has paid it', () => each(async storage => {
        const bob = who('bob');
        await setRule(storage, bob, [], { amount: 5 * EUR, currency: 'EUR' });
        const key = charge().key;
        const buyers = Array.from({ length: 10 }, (_, i) => `b${i}`);
        const all = await Promise.all(buyers.map(id => reserveSpending(storage, bob, { amount: 2 * EUR, currency: 'EUR', terms: ccBy, key, id })));
        expect(all.every(r => r.ok)).toBe(true);
        expect(ruleView(await readRule(storage, bob))).toMatchObject({ rule: { spent_this_month: 2 * EUR } });
        // Three sign and seven do not, in whatever order they end.
        const paid = await Promise.all(buyers.map((id, i) => settleSpending(storage, bob, key, id, i % 3 === 1)));
        expect(paid.filter(Boolean)).toHaveLength(1);
        const after = await readRule(storage, bob);
        expect(ruleView(after)).toMatchObject({ rule: { spent_this_month: 2 * EUR } });
        expect(after?.open).toBeUndefined();
    }));

    it('one charge that none of its callers signs is given back once', () => each(async storage => {
        const bob = who('bob');
        await setRule(storage, bob, [], { amount: 5 * EUR, currency: 'EUR' });
        await reserveSpending(storage, bob, { amount: EUR, currency: 'EUR', terms: ccBy, ...charge() });
        const key = charge().key;
        for (const id of ['a', 'b']) await reserveSpending(storage, bob, { amount: 2 * EUR, currency: 'EUR', terms: ccBy, key, id });
        await Promise.all(['a', 'b'].map(id => settleSpending(storage, bob, key, id, false)));
        expect(ruleView(await readRule(storage, bob))).toMatchObject({ rule: { spent_this_month: EUR } });
    }));

    it('a permission taken away during a purchase stays away', () => each(async storage => {
        const bob = who('bob');
        await setRule(storage, bob, [], { amount: 5 * EUR, currency: 'EUR' });
        const mine = charge();
        await reserveSpending(storage, bob, { amount: EUR, currency: 'EUR', terms: ccBy, ...mine });
        await clearRule(storage, bob);
        await settleSpending(storage, bob, mine.key, mine.id, false);
        expect(await readRule(storage, bob)).toBeNull();
    }));

    it('raising the limit keeps what the month has cost, and an ask changes no permission', () => each(async storage => {
        const bob = who('bob');
        await setRule(storage, bob, [], { amount: 2 * EUR, currency: 'EUR' });
        await reserveSpending(storage, bob, { amount: 2 * EUR, currency: 'EUR', terms: ccBy, ...charge() });
        await setRule(storage, bob, [], { amount: 5 * EUR, currency: 'EUR' });
        expect(ruleView(await readRule(storage, bob))).toMatchObject({ rule: { spent_this_month: 2 * EUR, left_this_month: 3 * EUR } });
        await askRule(storage, bob, { uses: [], max: { amount: 100 * EUR, currency: 'EUR' }, why: 'more', by: `bot#${bob}` });
        const after = await readRule(storage, bob);
        expect(after?.rule?.max?.amount).toBe(5 * EUR);
        expect(after?.asked?.max?.amount).toBe(100 * EUR);
        await clearRule(storage, bob);
        expect(await reserveSpending(storage, bob, { amount: EUR, currency: 'EUR', terms: ccBy, ...charge() })).toMatchObject({ ok: false });
    }));
});

describe('receipts', () => {
    it('the same use is one receipt, also when ten arrive at once', () => each(async storage => {
        const bob = who('bob');
        const all = await Promise.all(Array.from({ length: 10 }, (_, i) => addReceipt(storage, bob, receipt(`use-${i}`))));
        expect(all.filter(r => r.first)).toHaveLength(1);
        expect(new Set(all.map(r => r.receipt.id)).size).toBe(1);
        expect(await listReceipts(storage, bob)).toHaveLength(1);
        await addReceipt(storage, bob, receipt('use-other', { work: 'Another letter' }));
        expect(await listReceipts(storage, bob)).toHaveLength(2);
    }));

    it('a full month goes on in a second record, and no receipt is dropped', () => each(async storage => {
        const bob = who('bob');
        const many = Array.from({ length: REUSE_LIMITS.receiptsPerRecord }, (_, i) => receipt(`use-${i}`, { purpose: `p${i}` }));
        const { serviceRecords } = await import('../../src/services/service-records.js');
        await serviceRecords<{ receipts: Receipt[] }>(storage, 'reuse.receipts.').update(bob, '2026-12', () => ({ receipts: many }));
        expect((await addReceipt(storage, bob, receipt('use-last', { purpose: 'the next one' }))).first).toBe(true);
        const kept = await listReceipts(storage, bob);
        expect(kept).toHaveLength(many.length + 1);
        expect((await addReceipt(storage, bob, receipt('use-again', { purpose: 'p0' }))).receipt.id).toBe('use-0');
    }));
});

describe('the maker\'s record and an account erasure', () => {
    const entry = (id: string, ghii: string, over = {}) => ({ id, who: ghii, at: '2026-12-24T10:00:00.000Z', version: 'v1', purpose: 'Table', work: null, uses: [], name_visible: false, ...over });

    it('one use counts once, and a name shows only when allowed or paid', () => each(async (_storage, deps) => {
        const [alice, bob, carol, dave] = [who('alice'), who('bob'), who('carol'), who('dave')];
        const m = { owner: local(alice), material: `pkg:${local(alice)}/prices`, title: 'Prices', licence: 'CC-BY-4.0', version: 'v1' };
        await recordUse(deps, m, entry('u1', bob));
        await recordUse(deps, m, entry('u1', bob));
        await recordUse(deps, m, entry('u2', carol, { name_visible: true }));
        await recordUse(deps, m, entry('u3', dave, { paid: true }));
        const [seen] = await usesOfMine(deps, local(alice), { limit: 10 });
        expect(seen).toMatchObject({ total: 3, accounts: 3 });
        expect(seen!.uses.map(u => u.who).sort()).toEqual([carol, dave, null].sort());
        expect(JSON.stringify(seen)).not.toContain(local(bob));
    }));

    it('a use that was none leaves the maker\'s count, and a paid one stays', () => each(async (storage, deps) => {
        const [alice, bob, carol] = [who('alice'), who('bob'), who('carol')];
        const m = { owner: local(alice), material: `pkg:${local(alice)}/prices`, title: 'Prices', licence: 'CC-BY-4.0', version: 'v1' };
        await recordUse(deps, m, entry('u1', bob, { at: '2026-12-01T10:00:00.000Z' }));
        await recordUse(deps, m, entry('u2', bob));
        await recordUse(deps, m, entry('u3', carol));
        await recordUse(deps, m, entry('u4', carol, { paid: true }));
        await uncountUse(deps, m, 'u2');
        await uncountUse(deps, m, 'u2');
        await uncountUse(deps, m, 'u4');
        expect(await readMaterialUses({ storage }, N, m.owner, m.material)).toMatchObject({ total: 3, holders: { [bob]: '2026-12-01T10:00:00.000Z' } });
        await uncountUse(deps, m, 'u1');
        const left = await readMaterialUses({ storage }, N, m.owner, m.material);
        expect(left!.total).toBe(2);
        expect(Object.keys(left!.holders)).toEqual([carol]);
        const kept = { ...receipt('use-free'), id: 'use-free' };
        await addReceipt(storage, bob, kept);
        await addReceipt(storage, bob, { ...receipt('use-paid', { purpose: 'bought' }), paid: { contract: 'c', price: { amount: 1, currency: 'EUR', per: 'call' } } });
        expect(await removeReceipt(storage, carol, 'use-free')).toBeNull();
        expect(await removeReceipt(storage, bob, 'use-paid')).toBeNull();
        expect((await removeReceipt(storage, bob, 'use-free'))?.id).toBe('use-free');
        expect((await listReceipts(storage, bob)).map(r => r.id)).toEqual(['use-paid']);
    }));

    it('a deleted user is out of every maker\'s record and the count stays; a deleted maker\'s record goes', () => each(async (storage, deps) => {
        const [alice, bob, carol] = [who('alice'), who('bob'), who('carol')];
        // An account whose name begins with the maker's name is somebody else.
        const longer = `${local(alice)}-two@${N}`;
        const of = (ghii: string) => ({ owner: local(ghii), material: `pkg:${local(ghii)}/prices`, title: 'Prices', licence: null, version: 'v1' });
        await recordUse(deps, of(alice), entry('a1', bob));
        await recordUse(deps, of(alice), entry('a2', carol));
        await recordUse(deps, of(longer), entry('b1', carol));
        await forgetReuseOf(storage, N, bob);
        const left = await readMaterialUses({ storage }, N, local(alice), of(alice).material);
        expect(JSON.stringify(left)).not.toContain(bob);
        expect(left).toMatchObject({ total: 2 });
        expect(Object.keys(left!.holders)).toEqual([carol]);
        await forgetReuseOf(storage, N, alice);
        expect(await readMaterialUses({ storage }, N, local(alice), of(alice).material)).toBeNull();
        expect(await readMaterialUses({ storage }, N, local(longer), of(longer).material)).not.toBeNull();
    }));
});

describe('the order of a search', () => {
    const item = (title: string, where: string): ReuseItem => ({ id: title, title, description: '', kind: 'data', where, maker: 'x', terms: ccBy, price: null, updated: null });

    it('an item described in one language is not under those described in two', () => {
        const both = item('Sää / Weather of Taranto', 'data.europa.eu');
        const one = item('Sääennuste', 'avoindata.suomi.fi');
        const filler = Array.from({ length: 8 }, (_, i) => item(`Weather station ${i}`, 'data.europa.eu'));
        const order = bestFirst([both, ...filler, one], 'weather forecast, sääennuste').map(i => i.title);
        expect(order[0]).toBe('Sääennuste');
    });

    it('a dataset that meets one word is left out when another meets more, and what a person shares stays', () => {
        const order = bestFirst([
            item('Turku–Houtskari shipping lane', 'data.europa.eu'), item('Cycling counters of Turku', 'data.europa.eu'), item('Turku poems', N),
        ], 'Turku cycling counter').map(i => i.title);
        expect(order).toEqual(['Cycling counters of Turku', 'Turku poems']);
        // One word has no better answer to measure by.
        expect(bestFirst([item('Turku trees', 'data.europa.eu'), item('Shrubs of Turku', 'data.europa.eu')], 'Turku')).toHaveLength(2);
    });

    it('what a person shares comes before the public catalogues on a tie, and a miss is left out', () => {
        const order = bestFirst([item('City prices', 'data.europa.eu'), item('City prices ', N), item('Whale songs', N)], 'city prices').map(i => i.where);
        expect(order).toEqual([N, 'data.europa.eu']);
    });
});

/**
 * @file test/unit/businesslauncher-holds.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How long a hold of the BUSINESSLAUNCHER shop lasts and how many one account has open. A
 *   hold takes units off the shelf, and any signed-in account can take one, so each hold ends within the
 *   shop's longest time and one account has a most number of them. The shop owner sets both, sees every
 *   hold, and can give one back.
 *
 *   The scripts are the ones the package ships, run in the sandbox against real storage; what an earlier
 *   test holds about stock and holds is in businesslauncher-shop-engine.test.ts.
 * @structure the end of a hold · the number of holds · the owner's settings · list_holds · sweep
 * @usage pnpm exec vitest run test/unit/businesslauncher-holds.test.ts
 * @version-history
 *   v1.0.0 - 2026-12-26 - Initial (security review portion 83: P83-16).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { buildExtensionCtx } from '../../src/services/extension/internal/ctx.js';
import { executeExtensionAction } from '../../src/services/extension/runtime.js';
import { loadConfig } from '../../src/config.js';
import { businesslauncherPackage } from '../../src/data/businesslauncher-package.js';

const NODE = 'aimeat-local-001-dev';
const OWNER = `alice@${NODE}`;
const BUYER = `bob@${NODE}`;
const EXT = 'ext:businesslauncher-shop';
/** The scripts as an install registers them. */
const SCRIPTS = (JSON.parse(String(businesslauncherPackage().components.find((c) => c.id === 'ext-shop')!.content)) as { scripts: Record<string, string> }).scripts;

type Answer = Record<string, unknown> & { ok: boolean };
let storage: SqliteStorage;

function run(file: string, gaii: string, input: Record<string, unknown>): Promise<Answer> {
    const owner = gaii.split('#').at(-1)!.split('@')[0];
    const ctx = buildExtensionCtx({ capabilities: { network: true, ai: true, email: true, payments: true, declared: true },
        config: loadConfig().config, storage: storage as never, extMemoryOwner: EXT,
        extension: { name: 'businesslauncher-shop', owner: 'alice' },
        caller: { gaii, owner, roles: ['owner'] } as never, extConfig: {}, logPrefix: 'test',
    });
    return executeExtensionAction(SCRIPTS[file], ctx, input as never, { memoryMb: 64, timeoutMs: 5000, maxApiCalls: 200 }) as Promise<Answer>;
}

const MINUTE = 60_000;
const isoIn = (ms: number) => new Date(Date.now() + ms).toISOString();
const admin = (input: Record<string, unknown>, who = OWNER) => run('admin.js', who, input);
const hold = (id: string, expiresAt: unknown = isoIn(15 * MINUTE), who = BUYER, qty = 1) => run('reserve.js', who, { sku: 'mug', qty, reservationId: id, expiresAt });

interface Inventory { stock: Record<string, number>; reservations: Record<string, Record<string, unknown>> }
const inventory = async () => (await storage.getMemory(EXT, 'inventory'))!.value as Inventory;
/** How many minutes from now an answered end is. */
const minutesTo = (iso: unknown) => (Date.parse(String(iso)) - Date.now()) / MINUTE;

/** Change the stored record as time or an earlier version of the shop would have. */
async function rewrite(change: (inv: Inventory) => void) {
    const rec = (await storage.getMemory(EXT, 'inventory'))!;
    const value = structuredClone(rec.value) as Inventory;
    change(value);
    await storage.setMemory({ ...rec, value, version: rec.version + 1, updatedAt: new Date().toISOString() });
}

beforeEach(async () => {
    storage = new SqliteStorage(':memory:');
    await admin({ op: 'configure', name: 'Test shop' });
    await admin({ op: 'set_stock', units: { mug: 100 } });
});

describe('shop holds: when a hold ends', () => {
    it('the shop page\'s own hold of 15 minutes ends when it asked', async () => {
        const end = isoIn(15 * MINUTE);
        expect(await hold('r1', end)).toEqual({ ok: true, reservationId: 'r1', left: 99, expiresAt: end });
    });

    it('a longer time is cut to an hour, and the answer and the record carry the real end', async () => {
        const res = await hold('r1', '9999-12-31T00:00:00.000Z');
        expect(res.ok).toBe(true);
        expect(minutesTo(res.expiresAt)).toBeGreaterThan(59);
        expect(minutesTo(res.expiresAt)).toBeLessThanOrEqual(60);
        expect((await inventory()).reservations.r1.expiresAt).toBe(res.expiresAt);
    });

    it('a retry with the same id answers the end of the hold that is there', async () => {
        const first = await hold('r1', isoIn(500 * MINUTE));
        const retry = await hold('r1', isoIn(500 * MINUTE));
        expect(retry).toMatchObject({ ok: true, already: true, expiresAt: first.expiresAt });
    });

    it('a time with an offset, and one with no zone, are read as the moment they name', async () => {
        const utc = new Date(Date.now() + 30 * MINUTE);
        const offset = new Date(utc.getTime() + 120 * MINUTE).toISOString().replace('Z', '+02:00');
        expect((await hold('r1', offset)).expiresAt).toBe(utc.toISOString());
        expect((await hold('r2', utc.toISOString().replace('Z', ''))).expiresAt).toBe(utc.toISOString());
        const past = new Date(Date.now() + 60 * MINUTE).toISOString().replace('Z', '+02:00');
        expect(await hold('r3', past)).toMatchObject({ ok: false, code: 'EXPIRY_PAST' });
    });

    it.each(['zzz', 'tomorrow', '9', '2026-99-99T00:00:00Z', '~'])('%j is no time and is refused', async (end) => {
        expect(await hold('r1', end)).toMatchObject({ ok: false, code: 'EXPIRY_INVALID' });
        expect(await inventory()).toMatchObject({ stock: { mug: 100 } });
    });

    it('an id longer than 100 characters is refused', async () => {
        expect((await hold('x'.repeat(100))).ok).toBe(true);
        expect(await hold('x'.repeat(101))).toMatchObject({ ok: false, code: 'RESERVATION_ID_TOO_LONG' });
    });
});

describe('shop holds: how many one account has', () => {
    const fill = async (n: number, who = BUYER) => { for (let i = 0; i < n; i++) expect((await hold(`${who}-${i}`, undefined, who)).ok).toBe(true); };

    it('twenty open holds, and the next is refused with the number', async () => {
        await fill(20);
        expect(await hold('one-more')).toMatchObject({ ok: false, code: 'TOO_MANY_HOLDS', max: 20 });
        expect((await inventory()).stock.mug).toBe(80);
        // A retry of a hold that is there is still that hold.
        expect(await hold(`${BUYER}-3`)).toMatchObject({ ok: true, already: true });
    });

    it('the agents of an account count with it, and another account has its own twenty', async () => {
        await fill(10);
        await fill(10, `helper#${BUYER}`);
        expect((await hold('a', undefined, `second#${BUYER}`)).code).toBe('TOO_MANY_HOLDS');
        expect((await hold('b')).code).toBe('TOO_MANY_HOLDS');
        expect((await hold('c', undefined, `carol@${NODE}`)).ok).toBe(true);
    });

    it('a hold that was given back, or has ended, makes room', async () => {
        await fill(20);
        await run('release.js', BUYER, { reservationId: `${BUYER}-0` });
        expect((await hold('next')).ok).toBe(true);
        await rewrite((inv) => { inv.reservations.next.expiresAt = isoIn(-1000); });
        expect((await hold('after')).ok).toBe(true);
    });

    it('a person and their agents give back each other\'s holds, and another account gives back none', async () => {
        const helper = `helper#${BUYER}`;
        await hold('by-agent', undefined, helper);
        await hold('by-person');
        for (const who of [`carol@${NODE}`, `helper#carol@${NODE}`]) {
            expect(await run('release.js', who, { reservationId: 'by-agent' })).toMatchObject({ ok: false, code: 'HOLD_NOT_YOURS' });
        }
        expect(Object.keys((await inventory()).reservations)).toEqual(['by-agent', 'by-person']);
        expect(await run('release.js', BUYER, { reservationId: 'by-agent' })).toMatchObject({ ok: true, left: 99 });
        expect(await run('release.js', helper, { reservationId: 'by-person' })).toMatchObject({ ok: true, left: 100 });
        expect((await inventory()).reservations).toEqual({});
    });
});

describe('shop holds: what the owner sets and sees', () => {
    it('the owner changes both limits, and changing something else keeps them', async () => {
        const set = await admin({ op: 'configure', holds: { maxMinutes: 1440, maxPerAccount: 2 } });
        expect(set.shop).toMatchObject({ name: 'Test shop', holds: { maxMinutes: 1440, maxPerAccount: 2 } });
        await admin({ op: 'configure', name: 'New name' });
        expect(minutesTo((await hold('r1', isoIn(5000 * MINUTE))).expiresAt)).toBeGreaterThan(1439);
        await hold('r2');
        expect(await hold('r3')).toMatchObject({ ok: false, code: 'TOO_MANY_HOLDS', max: 2 });
    });

    it('one limit alone keeps the other, and null takes both back to the start', async () => {
        await admin({ op: 'configure', holds: { maxMinutes: 5 } });
        const res = await admin({ op: 'configure', holds: { maxPerAccount: 3 } });
        expect(res.shop).toMatchObject({ holds: { maxMinutes: 5, maxPerAccount: 3 } });
        await admin({ op: 'configure', holds: null });
        expect(minutesTo((await hold('r1', isoIn(500 * MINUTE))).expiresAt)).toBeGreaterThan(59);
    });

    const wrong: unknown[] = [{ maxMinutes: 0 }, { maxMinutes: 'long' }, { maxPerAccount: -1 }, { maxPerAccount: 1.5 }, { maxMinutes: 1e9 }, 'none', []];
    it.each(wrong.map((holds) => [holds]))('%j is refused and changes nothing', async (holds) => {
        expect(await admin({ op: 'configure', name: 'Other', holds })).toMatchObject({ ok: false, code: 'HOLDS_INVALID' });
        expect((await storage.getMemory(EXT, 'shop'))!.value).toMatchObject({ name: 'Test shop' });
    });

    it('a buyer can neither set the limits nor list the holds', async () => {
        expect((await admin({ op: 'configure', holds: { maxMinutes: 9999 } }, BUYER)).code).toBe('NOT_SHOP_OWNER');
        expect((await admin({ op: 'list_holds' }, BUYER)).code).toBe('NOT_SHOP_OWNER');
    });

    it('the owner, or their agent, lists the holds by when they end, and can give one back', async () => {
        await hold('late', isoIn(30 * MINUTE), BUYER, 2);
        await hold('soon', isoIn(5 * MINUTE), `helper#carol@${NODE}`);
        const res = await admin({ op: 'list_holds' }, `keeper#${OWNER}`);
        expect(res.ok).toBe(true);
        expect(res.holds).toMatchObject([
            { id: 'soon', sku: 'mug', qty: 1, by: `helper#carol@${NODE}`, ended: false },
            { id: 'late', sku: 'mug', qty: 2, by: BUYER, ended: false },
        ]);
        expect((await run('release.js', OWNER, { reservationId: 'late' })).ok).toBe(true);
        expect((await admin({ op: 'list_holds' })).holds).toHaveLength(1);
    });

    it('a shop with nothing stocked has no holds', async () => {
        storage = new SqliteStorage(':memory:');
        expect(await admin({ op: 'list_holds' })).toEqual({ ok: true, holds: [] });
    });
});

describe('shop holds: the sweep', () => {
    it('gives back a hold whose stored end is no time, or is written with an offset and has passed', async () => {
        for (const id of ['live', 'word', 'none', 'offset']) await hold(id);
        await rewrite((inv) => {
            inv.reservations.word.expiresAt = 'zzz';
            delete inv.reservations.none.expiresAt;
            inv.reservations.offset.expiresAt = new Date(Date.now() + 60 * MINUTE).toISOString().replace('Z', '+02:00');
        });
        expect(await admin({ op: 'sweep' })).toMatchObject({ ok: true, expired: 3 });
        expect(await inventory()).toMatchObject({ stock: { mug: 99 } });
        expect(Object.keys((await inventory()).reservations)).toEqual(['live']);
    });
});

/**
 * @file test/unit/company-update-concurrent.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A company update writes only the details it was given (services/company/company-service.ts,
 *   storage patchCompany). updateCompany, setFrontPage and the portfolio publish each read the whole
 *   record and wrote every column back, so a change another principal of the same owner stored between
 *   that read and that write went back to the old value: an agent setting the phone number put back the
 *   IBAN the owner had just changed (portion 17, lead on company-service.ts:275).
 *
 *   The test puts the other write exactly between the read and the write, by running it from the
 *   storage read the update makes. Red on the old code: the IBAN and the front page are lost. Use kept:
 *   an update with nothing in between changes what it names and nothing else, and a name of one letter
 *   is still refused. SQLite always; PostgreSQL too when DATABASE_URL is set.
 * @usage cd aimeat && pnpm exec vitest run test/unit/company-update-concurrent.test.ts
 * @version-history
 *   2026-12-25 — The setup makes alice's account; no assertion changed.
 *   2026-12-16 — Initial (portion 17).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { standingAccount } from '../helpers/standing-account.js';
import { rmSync, existsSync } from 'node:fs';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { createCompany, updateCompany, setFrontPage } from '../../src/services/company/company-service.js';
import { CompanyError } from '../../src/services/company-record/own-company.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('company-update-concurrent');

const SQLITE_PATH = `./test/.company-update-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const OWNER = `alice${randomUUID().slice(0, 8)}@fy3-node`;
const provs: Array<{ name: string; storage: Storage }> = [];
const made: Array<{ storage: Storage; id: string }> = [];

/** The storage with `between` run once, right after the first read of the company. */
function withWriteBetween(base: Storage, between: () => Promise<void>): Storage {
    let fired = false;
    return new Proxy(base, {
        get(target, prop, receiver) {
            if (prop === 'getCompany') {
                return async (id: string) => {
                    const row = await target.getCompany(id);
                    if (!fired) { fired = true; await between(); }
                    return row;
                };
            }
            const v = Reflect.get(target, prop, receiver);
            return typeof v === 'function' ? v.bind(target) : v;
        },
    }) as Storage;
}

beforeAll(async () => {
    provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
    if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
    for (const { storage } of provs) await standingAccount(storage, OWNER);
}, 60_000);

afterAll(async () => {
    for (const { storage, id } of made) await storage.deleteCompany(id).catch(() => false);
    for (const { storage } of provs) await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
    for (const suffix of ['', '-wal', '-shm']) {
        const p = SQLITE_PATH + suffix;
        if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch file */ } }
    }
});

async function company(storage: Storage) {
    const c = await createCompany(storage, OWNER, {
        name: 'Alice Oy', slug: `alice-${randomUUID().slice(0, 8)}`, iban: 'FI2112345600000785', phone: '+358 1',
    } as never);
    made.push({ storage, id: c.id });
    return c;
}

describe.each([['sqlite'], ['postgres-kysely']])('%s', (name) => {
    const p = () => provs.find((x) => x.name === name);

    it('an update keeps an IBAN another principal changed between its read and its write', async (ctx) => {
        if (!p()) return ctx.skip();
        const base = p()!.storage;
        const c = await company(base);
        // Alice changes the IBAN in person while her agent sets the phone number.
        const storage = withWriteBetween(base, async () => { await updateCompany(base, OWNER, c.id, { iban: 'FI5544443333222211' } as never); });
        await updateCompany(storage, OWNER, c.id, { phone: '+358 2' } as never);
        const now = await base.getCompany(c.id);
        expect(now?.phone).toBe('+358 2');
        expect(now?.iban, 'the IBAN alice set was put back').toBe('FI5544443333222211');
    });

    it('an update keeps a front page set between its read and its write', async (ctx) => {
        if (!p()) return ctx.skip();
        const base = p()!.storage;
        const c = await company(base);
        const storage = withWriteBetween(base, async () => {
            await setFrontPage(base, OWNER, c.id, { kind: 'redirect', target: 'https://example.com/alice' });
        });
        await updateCompany(storage, OWNER, c.id, { email: 'office@example.com' } as never);
        const now = await base.getCompany(c.id);
        expect(now?.email).toBe('office@example.com');
        expect(now?.frontPage, 'the front page was put back').toEqual({ kind: 'redirect', target: 'https://example.com/alice' });
    });

    it('a front page set keeps a name changed between its read and its write', async (ctx) => {
        if (!p()) return ctx.skip();
        const base = p()!.storage;
        const c = await company(base);
        const storage = withWriteBetween(base, async () => { await updateCompany(base, OWNER, c.id, { name: 'Alice Group Oy' } as never); });
        await setFrontPage(storage, OWNER, c.id, { kind: 'redirect', target: 'https://example.com/group' });
        const now = await base.getCompany(c.id);
        expect(now?.frontPage.target).toBe('https://example.com/group');
        expect(now?.name, 'the new name was put back').toBe('Alice Group Oy');
    });

    it('USE KEPT: an update changes what it names and nothing else; a one-letter name is refused and nothing changes', async (ctx) => {
        if (!p()) return ctx.skip();
        const base = p()!.storage;
        const c = await company(base);
        const out = await updateCompany(base, OWNER, c.id, { city: 'Oulu', description: null } as never);
        expect(out.city).toBe('Oulu');
        const now = await base.getCompany(c.id);
        expect(now).toMatchObject({ city: 'Oulu', name: 'Alice Oy', iban: 'FI2112345600000785', phone: '+358 1', slug: c.slug });
        expect(now?.description).toBeNull();
        await expect(updateCompany(base, OWNER, c.id, { name: 'A' } as never)).rejects.toBeInstanceOf(CompanyError);
        expect((await base.getCompany(c.id))?.name).toBe('Alice Oy');
        // Another owner reaches nothing.
        await expect(updateCompany(base, `bob@fy3-node`, c.id, { city: 'Turku' } as never)).rejects.toBeInstanceOf(CompanyError);
        expect((await base.getCompany(c.id))?.city).toBe('Oulu');
    });
});

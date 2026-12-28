/**
 * @file test/unit/component-name-levels.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two levels of names for extensions and cortexes (services/component-address/address.ts,
 *   name-context.ts; Jouni, 2026-12-25): where an install lands under 'shared' and under 'own', and what
 *   a plain name written in code means, by when the code was created, who owns it, where it came from
 *   and who runs it. What a plain name reaches on records from before is component-name-table.test.ts.
 *
 *   A plain local run without DATABASE_URL checks SQLite only, as storage-conformance.test.ts does.
 * @usage cd aimeat && pnpm exec vitest run test/unit/component-name-levels.test.ts
 * @version-history
 *   v1.2.0 — 2026-12-28 — Under 'own' an app reaches its owner's record before its visitor's.
 *   v1.1.0 — 2026-12-26 — One account does not hold one cortex under its plain and its full name.
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { existsSync, rmSync } from 'node:fs';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage, ExtensionRecord, CortexExtensionRecord } from '../../src/storage/interface.js';
import {
    cortexToUpdate, extensionHoldersOf, extensionToUpdate, findCortex, findExtension, placeCortexInstall, placeExtensionInstall, type Installer,
} from '../../src/services/component-address/address.js';
import { useComponentNaming, writtenByOwner, type NameContext } from '../../src/services/component-address/name-context.js';
import { bundledCortexNames } from '../../src/services/component-address/bundled-cortex-names.js';

requirePostgresWhenAsked('component-name-levels');

const SQLITE_PATH = `./test/.component-name-levels-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const provs: Array<{ name: string; storage: Storage }> = [];
const day = (n: number) => new Date(Date.UTC(2026, 5, n)).toISOString();
const stamp = () => `${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;

beforeAll(async () => {
    provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
    if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
}, 60_000);
afterAll(async () => {
    for (const { storage } of provs) await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
    for (const s of ['', '-wal', '-shm']) if (existsSync(SQLITE_PATH + s)) { try { rmSync(SQLITE_PATH + s); } catch { /* scratch file */ } }
});
afterEach(() => useComponentNaming(() => 'shared'));

const ext = (name: string, installedBy: string, nameSince?: string, installedAt = nameSince ?? day(1)): ExtensionRecord => ({
    name, version: '1.0.0', description: 'levels', author: installedBy, status: 'active', requiredApis: [], actions: [], config: {},
    limits: { memoryMb: 16, timeoutMs: 1000, maxApiCalls: 1 }, federation: { advertise: false, capabilities: [] }, installedBy, installedAt,
    ...(nameSince ? { nameSince } : {}),
} as ExtensionRecord);
const cortex = (name: string, installedBy: string, nameSince?: string): CortexExtensionRecord => ({
    name, namespace: 'community', shortName: name.split('/').pop(), apiVersion: 'cortex.aimeat.org/v1', version: '1.0.0', description: 'levels',
    author: installedBy, tags: [], labels: {}, status: 'active', visibility: 'public', installedAt: nameSince ?? day(1), installedBy, manifest: '', components: [],
    activationArtifacts: { schemaKeys: [], promptKeys: [], actionIds: [], boardIds: [], seedDataKeys: [], ontologyKeys: [], libFiles: [] },
    ...(nameSince ? { nameSince } : {}),
} as unknown as CortexExtensionRecord);

/** Runs once per provider with accounts and a name of its own. */
async function each(run: (a: { storage: Storage; at: string; op: string; ann: string; bea: string; cid: string; n: string }) => Promise<void>): Promise<void> {
    for (const { name, storage } of provs) {
        const s = stamp();
        await run({ storage, at: name, op: `op${s}`, ann: `ann${s}`, bea: `bea${s}`, cid: `cid${s}`, n: `weather${s}` });
    }
}
/**
 * Installs through the placement, as every install does, and answers the stored name. The clock moves
 * on before each: who took a name first is read in milliseconds, and two installs of a test fit in one.
 */
async function install(storage: Storage, by: Installer, name: string): Promise<string> {
    const before = Date.now();
    while (Date.now() <= before) await new Promise(r => setTimeout(r, 1));
    const rec = ext(name, by.owner);
    const place = await placeExtensionInstall(storage, by, rec);
    if (!place.existing) await storage.createExtension(rec);
    return rec.name;
}
const reach = async (storage: Storage, n: string, who?: string | null | NameContext) => (await findExtension(storage, n, who))?.name ?? null;

describe('where an install lands', () => {
    it('shared: the free plain name, then `<owner>/<name>` for everybody after, the operator included', () => each(async ({ storage, at, op, ann, bea, n }) => {
        expect(await install(storage, { owner: ann }, n), at).toBe(n);
        expect(await install(storage, { owner: bea }, n), at).toBe(`${bea}/${n}`);
        expect(await install(storage, { owner: op, operator: true }, n), at).toBe(`${op}/${n}`);
        expect((await storage.getExtension(`${bea}/${n}`))?.nameSince, `${at}: a new record carries when it took the name`).toBeTruthy();
    }));

    it('own: `<owner>/<name>` for an account also when the plain name is free, which stays the operator\'s', () => each(async ({ storage, at, op, ann, bea, n }) => {
        useComponentNaming(() => 'own');
        expect(await install(storage, { owner: ann }, n), at).toBe(`${ann}/${n}`);
        expect(await install(storage, { owner: op, operator: true }, n), at).toBe(n);
        expect(await install(storage, { owner: bea }, n), at).toBe(`${bea}/${n}`);
        expect(await reach(storage, n, ann), `${at}: her own goes on answering her`).toBe(`${ann}/${n}`);
        expect(await reach(storage, n), `${at}: the platform's answers everybody else`).toBe(n);
    }));

    it('a redeploy lands on the record its holder has, under both settings', () => each(async ({ storage, at, ann, bea, n }) => {
        await storage.createExtension(ext(n, ann));
        await storage.createExtension(ext(`${bea}/${n}`, bea));
        for (const naming of ['shared', 'own'] as const) {
            useComponentNaming(() => naming);
            for (const [owner, stored] of [[ann, n], [bea, `${bea}/${n}`]]) {
                const rec = ext(n, owner);
                const place = await placeExtensionInstall(storage, { owner }, rec);
                expect(place.existing?.name, `${at} ${naming}: ${owner}`).toBe(stored);
                expect(rec.nameSince, `${at} ${naming}: a record from before gets no date`).toBeUndefined();
                expect((await extensionToUpdate(storage, { owner }, n))?.name).toBe(stored);
            }
        }
    }));

    it('an operator\'s update may take another account\'s record in place; a plain install may not', () => each(async ({ storage, at, op, ann, n }) => {
        await storage.createExtension(ext(n, ann));
        expect((await extensionToUpdate(storage, { owner: op, operator: true, replacesOthers: true }, n))?.installedBy, at).toBe(ann);
        expect(await extensionToUpdate(storage, { owner: op, operator: true }, n), at).toBeNull();
    }));

    it('a released plain name goes back only to its holder, without a date, under both settings', () => each(async ({ storage, at, op, ann, bea, n }) => {
        await storage.recordReleasedComponentName({ kind: 'extension', name: n, holder: ann, releasedAt: day(1) });
        for (const naming of ['shared', 'own'] as const) {
            useComponentNaming(() => naming);
            const mine = ext(n, ann), hers = ext(n, bea), ops = ext(n, op);
            await placeExtensionInstall(storage, { owner: ann }, mine);
            await placeExtensionInstall(storage, { owner: bea }, hers);
            await placeExtensionInstall(storage, { owner: op, operator: true }, ops);
            expect([mine.name, hers.name, ops.name], `${at} ${naming}`).toEqual([n, `${bea}/${n}`, `${op}/${n}`]);
            expect(mine.nameSince).toBeUndefined();
        }
    }));

    it('a record written under an agent\'s identity stays in the way of its own account, as before', () => each(async ({ storage, at, ann, bea, n }) => {
        await storage.createExtension(ext(n, `helper#${ann}@node`));
        expect((await placeExtensionInstall(storage, { owner: ann }, ext(n, ann))).existing?.name, at).toBe(n);
        expect((await placeExtensionInstall(storage, { owner: bea }, ext(n, bea))).existing, at).toBeNull();
    }));

    it('a cortex lands by the same rule, and a shipped name is still refused', () => each(async ({ storage, at, ann, bea, n }) => {
        await storage.createCortexExtension(cortex(n, ann));
        const hers = cortex(n, bea);
        const place = await placeCortexInstall(storage, { owner: bea }, hers);
        expect(place, at).toMatchObject({ existing: null, takenByOther: false, name: `${bea}/${n}` });
        expect(place.notice).toContain(`"${bea}/${n}"`);
        expect((await cortexToUpdate(storage, { owner: ann }, n))?.name).toBe(n);
        const shipped = [...bundledCortexNames()][0]!;
        const there = await storage.getCortexExtension(shipped);
        if (!there) await storage.createCortexExtension(cortex(shipped, 'system@node'));
        expect((await placeCortexInstall(storage, { owner: bea }, cortex(shipped, bea))).takenByOther, `${at}: ${shipped}`).toBe(true);
        if (!there) await storage.deleteCortexExtension(shipped);
    }));

    it('a cortex its account holds under the plain name is not installed again under the full name', () => each(async ({ storage, at, op, ann, bea, n }) => {
        await storage.createCortexExtension(cortex(n, ann));
        for (const asked of [n, `${ann}/${n}`]) {
            const place = await placeCortexInstall(storage, { owner: ann }, { name: asked });
            expect([place.existing?.name, place.name, place.takenByOther], `${at}: ${asked}`).toEqual([n, n, false]);
        }
        const other = await placeCortexInstall(storage, { owner: bea }, { name: `${bea}/${n}` });
        expect([other.existing, other.name], `${at}: another account's own`).toEqual([null, `${bea}/${n}`]);
        // Two that one account installed before the rule: each is still met by its own name.
        await storage.createCortexExtension(cortex(`${ann}/${n}`, ann, day(3)));
        for (const asked of [n, `${ann}/${n}`]) {
            expect((await placeCortexInstall(storage, { owner: ann }, { name: asked })).existing?.name, `${at}: ${asked}, installed twice before`).toBe(asked);
        }
        expect((await placeCortexInstall(storage, { owner: op, operator: true }, { name: `${op}/${n}` })).name, at).toBe(`${op}/${n}`);
    }));

    it('the date is stored once: an update of the record keeps it', () => each(async ({ storage, at, ann, n }) => {
        await storage.createExtension(ext(`${ann}/${n}`, ann, day(5)));
        await storage.createCortexExtension(cortex(`${ann}/${n}`, ann, day(5)));
        await storage.updateExtension(`${ann}/${n}`, { version: '1.1.0' });
        await storage.updateCortexExtension(`${ann}/${n}`, { version: '1.1.0' });
        expect(await storage.getExtension(`${ann}/${n}`), at).toMatchObject({ version: '1.1.0', nameSince: day(5) });
        expect(await storage.getCortexExtension(`${ann}/${n}`), at).toMatchObject({ version: '1.1.0', nameSince: day(5) });
    }));
});

describe('what a plain name written in code means', () => {
    it('beside the platform\'s: the owner\'s own in code created after they took the name, else the platform\'s', () => each(async ({ storage, at, op, ann, bea, n }) => {
        await storage.createExtension(ext(n, op));
        await storage.createExtension(ext(`${ann}/${n}`, ann, day(10)));
        await storage.createCortexExtension(cortex(n, op));
        await storage.createCortexExtension(cortex(`${ann}/${n}`, ann, day(10)));
        expect(await reach(storage, n, writtenByOwner(ann, day(11))), `${at}: newer`).toBe(`${ann}/${n}`);
        expect(await reach(storage, n, writtenByOwner(ann, day(9))), `${at}: older`).toBe(n);
        expect(await reach(storage, n, writtenByOwner(ann, null)), `${at}: written by somebody else, or not known`).toBe(n);
        expect(await reach(storage, n, writtenByOwner(bea, day(11))), `${at}: another account's code`).toBe(n);
        expect((await findCortex(storage, n, writtenByOwner(ann, day(11))))?.name, at).toBe(`${ann}/${n}`);
        expect((await findCortex(storage, n, writtenByOwner(ann, day(9))))?.name, at).toBe(n);
        expect(await reach(storage, n, ann), `${at}: a direct call, as before`).toBe(n);
    }));

    it('an own record from before gets no preference in new code either', () => each(async ({ storage, at, op, ann, n }) => {
        await storage.createExtension(ext(n, op));
        await storage.createExtension(ext(`${ann}/${n}`, ann));
        expect(await reach(storage, n, writtenByOwner(ann, day(20))), at).toBe(n);
    }));

    it('two strangers\' apps each mean their own, whoever runs them', () => each(async ({ storage, at, ann, bea, cid, n }) => {
        await storage.createExtension(ext(n, ann, day(1)));
        await storage.createExtension(ext(`${bea}/${n}`, bea, day(2)));
        for (const visitor of [null, ann, bea, cid]) {
            expect(await reach(storage, n, { ...writtenByOwner(ann, day(5)), visitor }), `${at}: ann's app for ${visitor}`).toBe(n);
            expect(await reach(storage, n, { ...writtenByOwner(bea, day(5)), visitor }), `${at}: bea's app for ${visitor}`).toBe(`${bea}/${n}`);
        }
    }));

    it('with no plain record: the owner\'s, the account it came from, the visitor\'s, the first holder', () => each(async ({ storage, at, ann, bea, cid, n }) => {
        await storage.createExtension(ext(`${ann}/${n}`, ann, undefined, day(1)));
        await storage.createExtension(ext(`${bea}/${n}`, bea, undefined, day(2)));
        const app = (extra: Partial<NameContext>): NameContext => ({ ...writtenByOwner(cid, day(5)), ...extra });
        const from = (account: string) => ({ origin: () => Promise.resolve({ accounts: [account], createdAt: day(5) }) });
        expect(await reach(storage, n, app({})), `${at}: the first holder`).toBe(`${ann}/${n}`);
        expect(await reach(storage, n, app({ visitor: bea })), `${at}: the visitor's own`).toBe(`${bea}/${n}`);
        expect(await reach(storage, n, app(from(bea))), `${at}: the account it came from`).toBe(`${bea}/${n}`);
        expect(await reach(storage, n, app({ visitor: ann, ...from(bea) })), `${at}: before the visitor's`).toBe(`${bea}/${n}`);
        await storage.createExtension(ext(`${cid}/${n}`, cid, day(9)));
        expect(await reach(storage, n, app({ visitor: bea })), `${at}: an install moves nothing published before it`).toBe(`${bea}/${n}`);
        expect(await reach(storage, n, { ...app({ visitor: bea }), ...writtenByOwner(cid, day(10)) }), `${at}: newer code means the owner's`).toBe(`${cid}/${n}`);
    }));

    it('a copy of an app never reaches its origin before the platform\'s', () => each(async ({ storage, at, op, ann, cid, n }) => {
        await storage.createExtension(ext(n, op));
        await storage.createExtension(ext(`${ann}/${n}`, ann));
        const copy: NameContext = { owner: cid, writtenAt: () => Promise.resolve(null), origin: () => Promise.resolve({ accounts: [ann], createdAt: day(20) }) };
        expect(await reach(storage, n, copy), at).toBe(n);
    }));

    it('a released plain name: a stranger\'s code reaches nothing, the owner\'s own code the owner\'s', () => each(async ({ storage, at, ann, bea, n }) => {
        await storage.recordReleasedComponentName({ kind: 'extension', name: n, holder: 'someone', releasedAt: day(1) });
        await storage.createExtension(ext(`${ann}/${n}`, ann, day(2)));
        expect(await reach(storage, n, writtenByOwner(bea, day(5))), at).toBeNull();
        expect(await reach(storage, n, writtenByOwner(ann, day(5))), at).toBe(`${ann}/${n}`);
    }));
});

describe('several accounts under one name, with no plain record', () => {
    it('shared: the first holder keeps the plain address', () => each(async ({ storage, at, ann, bea, cid, n }) => {
        await storage.createExtension(ext(`${bea}/${n}`, bea, day(2)));
        expect(await reach(storage, n, cid), at).toBe(`${bea}/${n}`);
        await storage.createExtension(ext(`${ann}/${n}`, ann, day(3)));
        expect(await reach(storage, n, cid), `${at}: a second install moves nothing`).toBe(`${bea}/${n}`);
        expect(await reach(storage, n), at).toBe(`${bea}/${n}`);
        expect(await reach(storage, n, ann), `${at}: her own answers her`).toBe(`${ann}/${n}`);
        // A record from before comes first, whatever its date.
        await storage.createExtension(ext(`${cid}/${n}`, cid, undefined, day(9)));
        expect(await reach(storage, n), `${at}: a record from before`).toBe(`${cid}/${n}`);
    }));

    it('own: a newer record answers its own account only, and nobody else learns of it', () => each(async ({ storage, at, ann, bea, cid, n }) => {
        useComponentNaming(() => 'own');
        await storage.createExtension(ext(`${bea}/${n}`, bea, day(2)));
        expect(await reach(storage, n, cid), at).toBeNull();
        expect(await reach(storage, n), at).toBeNull();
        expect(await reach(storage, n, bea), at).toBe(`${bea}/${n}`);
        expect(await reach(storage, n, writtenByOwner(cid, day(5))), at).toBeNull();
        expect(await reach(storage, n, { ...writtenByOwner(cid, day(5)), visitor: bea }), `${at}: the visitor's own, as before`).toBe(`${bea}/${n}`);
        expect(await reach(storage, n, { ...writtenByOwner(bea, day(1)) }), `${at}: his older app, which reached nothing`).toBe(`${bea}/${n}`);
        expect(await extensionHoldersOf(storage, n), at).toEqual([]);
        await storage.createExtension(ext(`${ann}/${n}`, ann));
        expect(await reach(storage, n, cid), `${at}: a record from before goes on answering`).toBe(`${ann}/${n}`);
        expect(await extensionHoldersOf(storage, n), at).toEqual([`${ann}/${n}`]);
    }));

    it('own: an app reaches its owner\'s record before its visitor\'s, also when the owner took the name after the app', () => each(async ({ storage, at, op, ann, bea, cid, n }) => {
        useComponentNaming(() => 'own');
        const inAnnsApp = (visitor: string): NameContext => ({ ...writtenByOwner(ann, day(1)), visitor });
        await storage.createExtension(ext(`${bea}/${n}`, bea, day(2)));
        expect(await reach(storage, n, inAnnsApp(bea)), `${at}: the owner has none, so the visitor's own`).toBe(`${bea}/${n}`);
        await storage.createExtension(ext(`${cid}/${n}`, cid));
        expect(await reach(storage, n, inAnnsApp(cid)), `${at}: the same for a record from before`).toBe(`${cid}/${n}`);
        await storage.createExtension(ext(`${ann}/${n}`, ann, day(3)));
        for (const visitor of [bea, cid, ann]) expect(await reach(storage, n, inAnnsApp(visitor)), at).toBe(`${ann}/${n}`);
        useComponentNaming(() => 'shared');
        expect(await reach(storage, n, inAnnsApp(cid)), `${at}: shared moves nothing published before it`).toBe(`${cid}/${n}`);
        useComponentNaming(() => 'own');
        await storage.createExtension(ext(n, op));
        expect(await reach(storage, n, inAnnsApp(bea)), `${at}: the platform's still answers the older app`).toBe(n);
    }));

    it('own: a copied app goes on reaching what it was written against', () => each(async ({ storage, at, ann, bea, cid, n }) => {
        useComponentNaming(() => 'own');
        await storage.createExtension(ext(`${bea}/${n}`, bea, day(1)));
        await storage.createExtension(ext(`${ann}/${n}`, ann, day(4)));
        const copy: NameContext = { ...writtenByOwner(ann, day(2)), visitor: cid, origin: () => Promise.resolve({ accounts: [bea], createdAt: day(2) }) };
        expect(await reach(storage, n, copy), at).toBe(`${bea}/${n}`);
    }));
});

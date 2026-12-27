/**
 * @file test/unit/component-app-name-context.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whose name a plain extension name is in a published app (services/component/
 *   app-name-context.ts; Jouni, 2026-12-25): the app a request comes from, the date its names are judged
 *   by after a republish, a copy and a transfer, the library addresses of a served page
 *   (page-libraries.ts), the dependency map, and what an app reads of an extension's memory and files
 *   (address.ts readExtensionMemory, readExtensionFile).
 *
 *   A plain local run without DATABASE_URL checks SQLite only, as storage-conformance.test.ts does.
 * @usage cd aimeat && pnpm exec vitest run test/unit/component-app-name-context.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-26 — An app that moved means its author's own by the author's dates.
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync, rmSync } from 'node:fs';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import { loadConfig } from '../../src/config.js';
import { newAppId } from '../../src/utils/app-id.js';
import type { AppRecord, CortexExtensionRecord, ExtensionRecord, Storage } from '../../src/storage/interface.js';
import type { AppManifest } from '../../src/storage/types/apps.js';
import { cortexMeantInPage, findExtension, readExtensionFile, readExtensionMemory } from '../../src/services/component-address/address.js';
import { appNameContext, appNamesSince, nameReaderOfRequest } from '../../src/services/component-address/app-name-context.js';
import { useComponentNaming } from '../../src/services/component-address/name-context.js';
import { withOwnLibraries } from '../../src/services/component/page-libraries.js';
import { refreshAppDependencies, usersOf } from '../../src/services/dependency-map.js';
import { forkApp } from '../../src/services/app/lifecycle.js';
import { TRANSFER_STEPS } from '../../src/services/app/transfer/internal/steps.js';

requirePostgresWhenAsked('component-app-name-context');

const NODE = 'n';
const SQLITE_PATH = `./test/.component-app-name-context-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://n.test' };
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

const ext = (name: string, installedBy: string, nameSince?: string): ExtensionRecord => ({
    name, version: '1.0.0', description: 'app names', author: installedBy, status: 'active', requiredApis: [], actions: [], config: {},
    limits: { memoryMb: 16, timeoutMs: 1000, maxApiCalls: 1 }, federation: { advertise: false, capabilities: [] },
    installedBy, installedAt: nameSince ?? day(1), ...(nameSince ? { nameSince } : {}),
} as ExtensionRecord);

const cortex = (name: string, installedBy: string, nameSince?: string): CortexExtensionRecord => ({
    name, namespace: 'community', shortName: name.split('/').pop(), apiVersion: 'cortex.aimeat.org/v1', version: '1.0.0', description: 'app names',
    author: installedBy, tags: [], labels: {}, status: 'active', visibility: 'public', installedAt: nameSince ?? day(1), installedBy, manifest: '', components: [],
    activationArtifacts: { schemaKeys: [], promptKeys: [], actionIds: [], boardIds: [], seedDataKeys: [], ontologyKeys: [], libFiles: [] },
    ...(nameSince ? { nameSince } : {}),
} as unknown as CortexExtensionRecord);

interface Accounts { storage: Storage; at: string; op: string; ann: string; bea: string; n: string; deps: { storage: Storage; config: typeof config } }
/** Runs once per provider with accounts and a name of its own. */
async function each(run: (a: Accounts) => Promise<void>): Promise<void> {
    for (const { name, storage } of provs) {
        const s = stamp();
        const names = { op: `op${s}`, ann: `ann${s}`, bea: `bea${s}` };
        for (const owner of Object.values(names)) {
            await storage.createOwner({ name: owner, displayName: owner, publicKey: `pk-${owner}`, roles: ['owner'], createdAt: day(1) } as never);
        }
        await run({ storage, at: name, ...names, n: `weather${s}`, deps: { storage, config } });
    }
}
const ghii = (owner: string) => `${owner}@${NODE}`;

/** One published version of `owner/file`, whose stable id dates from `since`. */
async function publish(storage: Storage, owner: string, filename: string, since: string, more: { version?: number; manifest?: Partial<AppManifest>; html?: string } = {}): Promise<AppRecord> {
    await storage.ensureAppIdentity({ ownerGhii: ghii(owner), ownerName: owner, filename, appId: newAppId(), createdAt: since });
    const data = Buffer.from(more.html ?? '<!doctype html><title>x</title>');
    return storage.createApp({
        ownerGaii: ghii(owner), ownerName: owner, filename, versionNumber: more.version ?? 1,
        manifest: { name: filename, description: 'd', version: '1', category: 'tool', tags: [], authorDisplay: owner, usesCortex: [], ...more.manifest },
        mimeType: 'text/html', size: data.length, data, createdAt: since,
    } as never);
}
/** The app moves to another account the way the first transfer steps move it. */
async function transfer(storage: Storage, from: string, to: string, filename: string): Promise<void> {
    const id = await storage.getAppIdentityByName(from, filename);
    await storage.moveAppOwnership({ ownerGhii: ghii(from), filename }, { ownerGhii: ghii(to), ownerName: to });
    await storage.addAppFormerName({ appId: id!.appId, ownerGhii: ghii(from), ownerName: from, filename, movedAt: day(21) });
}
/** The stored name a plain name reaches in an app, opened by `visitor`. */
const inApp = async (a: Accounts, app: string, visitor: string | null = null): Promise<string | null> =>
    (await findExtension(a.storage, a.n, appNameContext(a.deps, app, visitor)))?.name ?? null;

describe('the date an app\'s plain names are judged by', () => {
    it('is the day the app was made: a republish moves no name, a newer app means its owner\'s own', () => each(async (a) => {
        const { storage, at, op, ann, bea, n } = a;
        await storage.createExtension(ext(n, op));
        await publish(storage, ann, 'old.html', day(2));
        await storage.createExtension(ext(`${ann}/${n}`, ann, day(5)));
        await storage.createExtension(ext(`${bea}/${n}`, bea, day(5)));
        await publish(storage, ann, 'old.html', day(9), { version: 2 });
        await publish(storage, ann, 'new.html', day(9));
        for (const visitor of [null, ann, bea, op]) {
            expect(await inApp(a, `${ann}/old.html`, visitor), `${at}: the older app, for ${visitor}`).toBe(n);
            expect(await inApp(a, `${ann}/new.html`, visitor), `${at}: the newer app, for ${visitor}`).toBe(`${ann}/${n}`);
        }
    }));

    it('a draft that was never published means what its owner wrote last', () => each(async (a) => {
        const { storage, at, op, ann, n } = a;
        await storage.createExtension(ext(n, op));
        await storage.createExtension(ext(`${ann}/${n}`, ann, day(5)));
        const draft = await publish(storage, ann, 'other.html', day(1));
        await storage.saveAppDraft({ ...draft, filename: 'draft.html', updatedAt: day(8) } as never);
        expect(await inApp(a, `${ann}/draft.html`), at).toBe(`${ann}/${n}`);
        expect(await inApp(a, `${ann}/no-such.html`), `${at}: an app nobody has`).toBe(n);
    }));

    it('a copy of the owner\'s own app calls what the original calls', () => each(async (a) => {
        const { storage, at, op, ann, n } = a;
        await storage.createExtension(ext(n, op));
        const old = await publish(storage, ann, 'old.html', day(2));
        await storage.createExtension(ext(`${ann}/${n}`, ann, day(5)));
        const recent = await publish(storage, ann, 'recent.html', day(9));
        for (const [source, filename, stored] of [[old, 'old-copy.html', n], [recent, 'recent-copy.html', `${ann}/${n}`]] as const) {
            const out = await forkApp(storage, config, { source, callerOwner: ann, callerGhii: ghii(ann), callerGaii: ghii(ann), newFilename: filename, publishGate: undefined } as never);
            expect('refusal' in out ? out.refusal : null, `${at}: ${filename}`).toBeNull();
            expect(await inApp(a, `${ann}/${filename}`), `${at}: ${filename}`).toBe(stored);
        }
        expect(await appNamesSince(a.deps, ann, 'old-copy.html'), `${at}: a copy of the copy too`).toBe(day(2));
    }));

    it('an app that moved goes on meaning its author\'s own beside the platform\'s, by the author\'s dates', () => each(async (a) => {
        const { storage, at, op, ann, bea, n } = a;
        await storage.createExtension(ext(n, op));
        await storage.createCortexExtension(cortex(n, op));
        await publish(storage, ann, 'old.html', day(2));
        await storage.createExtension(ext(`${ann}/${n}`, ann, day(5)));
        await storage.createCortexExtension(cortex(`${ann}/${n}`, ann, day(5)));
        await publish(storage, ann, 'new.html', day(9));
        const copied = await storage.getAppByOwnerName(ann, 'new.html');
        const fork = await forkApp(storage, config, { source: copied!, callerOwner: bea, callerGhii: ghii(bea), callerGaii: ghii(bea), newFilename: 'copy.html', publishGate: undefined } as never);
        expect('refusal' in fork ? fork.refusal : null, at).toBeNull();
        await transfer(storage, ann, bea, 'old.html');
        await transfer(storage, ann, bea, 'new.html');
        // The new owner's own install changes neither.
        await storage.createExtension(ext(`${bea}/${n}`, bea, day(8)));
        const read = (app: string): Promise<string | null> =>
            readExtensionMemory(storage, `ext:${n}`, appNameContext(a.deps, app, null), stored => Promise.resolve(stored));
        for (const visitor of [null, ann, bea, op]) {
            expect(await inApp(a, `${bea}/new.html`, visitor), `${at}: made after the author's install, for ${visitor}`).toBe(`${ann}/${n}`);
            expect(await inApp(a, `${bea}/old.html`, visitor), `${at}: made before it, for ${visitor}`).toBe(n);
        }
        expect(await read(`${bea}/new.html`), `${at}: its memory`).toBe(`ext:${ann}/${n}`);
        expect(await read(`${bea}/old.html`), `${at}: the older one's memory`).toBe(`ext:${n}`);
        const page = async (file: string): Promise<string | null> => (await cortexMeantInPage(storage, n, appNameContext(a.deps, `${bea}/${file}`, null)!))?.name ?? null;
        expect(await page('new.html'), `${at}: its library`).toBe(`${ann}/${n}`);
        expect(await page('old.html'), `${at}: the older one's library stays as written`).toBeNull();
        expect(await inApp(a, `${bea}/copy.html`), `${at}: a copy by another account keeps the platform's`).toBe(n);
    }));

    it('another account\'s app, copied: the platform\'s where there is one, else the account it came from', () => each(async (a) => {
        const { storage, at, op, ann, bea, n } = a;
        await storage.createExtension(ext(`${ann}/${n}`, ann));
        const source = await publish(storage, ann, 'app.html', day(2));
        const out = await forkApp(storage, config, { source, callerOwner: bea, callerGhii: ghii(bea), callerGaii: ghii(bea), newFilename: 'mine.html', publishGate: undefined } as never);
        expect('refusal' in out ? out.refusal : null, at).toBeNull();
        expect((await storage.getAppByOwnerName(bea, 'mine.html'))?.manifest.forkedFrom, `${at}: no date for another account's copy`)
            .toEqual({ owner: ann, filename: 'app.html', version: 1, node: NODE });
        expect(await inApp(a, `${bea}/mine.html`, op), at).toBe(`${ann}/${n}`);
        await storage.createExtension(ext(`${op}/${n}`, op));
        expect(await inApp(a, `${bea}/mine.html`, op), `${at}: before the visitor's own`).toBe(`${ann}/${n}`);
    }));

    it('a transferred app keeps to the account it came from, and to the platform\'s', () => each(async (a) => {
        const { storage, at, op, ann, bea, n } = a;
        await storage.createExtension(ext(`${ann}/${n}`, ann));
        await publish(storage, ann, 'moved.html', day(2));
        await publish(storage, ann, 'moved2.html', day(20));
        for (const filename of ['moved.html', 'moved2.html']) {
            await transfer(storage, ann, bea, filename);
            expect(await inApp(a, `${bea}/${filename}`), `${at}: ${filename}`).toBe(`${ann}/${n}`);
        }
        await storage.createExtension(ext(n, op));
        await storage.createExtension(ext(`${bea}/${n}`, bea, day(5)));
        expect(await inApp(a, `${bea}/moved2.html`), `${at}: its new owner's own never replaces the platform's`).toBe(n);
    }));
});

describe('the app a request comes from', () => {
    const grant = (grantId: string, owner: string, app: string, extra: Record<string, unknown> = {}) => ({
        grantId, app, appName: app, appOrigin: 'https://x.apps.n.test', owner, gaii: ghii(owner), scopes: ['ext:invoke'],
        refreshTokenHash: null, createdAt: day(1), lastUsedAt: null, revoked: false, ...extra,
    });

    it('is the grant\'s, else the page\'s, and only for a plain name', () => each(async (a) => {
        const { storage, at, ann, bea, n, deps } = a;
        const page = { referer: `https://n.test/v1/apps/${ann}/a.html?x=1` };
        await storage.createAppGrant(grant(`g1${n}`, bea, `${ann}/b.html`) as never);
        await storage.createAppGrant(grant(`g2${n}`, bea, `${ann}/b.html`, { revoked: true }) as never);
        const reader = async (req: Parameters<typeof nameReaderOfRequest>[1], address = n) => {
            const who = await nameReaderOfRequest(deps, req, address);
            return typeof who === 'object' && who ? { owner: who.owner, visitor: who.visitor } : who;
        };
        expect(await reader({ headers: {} }), `${at}: nobody`).toBeNull();
        expect(await reader({ auth: { owner: bea }, headers: {} }), `${at}: a direct call`).toBe(bea);
        expect(await reader({ headers: page }), `${at}: a visitor's page`).toEqual({ owner: ann, visitor: null });
        expect(await reader({ auth: { owner: bea, app_grant: `g1${n}` }, headers: {} }), `${at}: an app session`).toEqual({ owner: ann, visitor: bea });
        expect(await reader({ auth: { owner: bea, app_grant: `g2${n}` }, headers: {} }), `${at}: a revoked grant names no app`).toBe(bea);
        expect(await reader({ auth: { owner: ann, app_grant: `g1${n}` }, headers: {} }), `${at}: nor another account's`).toBe(ann);
        expect(await reader({ headers: page }, `${bea}/${n}`), `${at}: an exact address`).toBeNull();
        expect(await reader({ headers: { referer: 'https://n.test/v1/apps/%E0%A4%A/a.html' } }), `${at}: a malformed address`).toBeNull();
        expect(await reader({ headers: { origin: 'https://elsewhere.test' } }), `${at}: another site`).toBeNull();
        expect(await reader({ headers: { origin: 'https://n.test', ...page } }), `${at}: a POST of the page`).toEqual({ owner: ann, visitor: null });
        expect(await reader({ headers: { origin: 'https://elsewhere.test', ...page } }), `${at}: a Referer of another origin`).toBeNull();
    }));
});

describe('a library address in a served page', () => {
    const page = (...addresses: string[]) => Buffer.from(addresses.map(a => `<script src="${a}"></script>`).join('\n'));
    const served = async (a: Accounts, app: string, data: Buffer) =>
        (await withOwnLibraries(a.deps, { ownerName: app.split('/')[0], filename: app.split('/')[1] }, data)).toString();

    it('is the exact one where the plain name means the owner\'s own, and is not touched anywhere else', () => each(async (a) => {
        const { storage, at, op, ann, bea, n } = a;
        await storage.createCortexExtension(cortex(n, op));
        await publish(storage, ann, 'old.html', day(2));
        await storage.createCortexExtension(cortex(`${ann}/${n}`, ann, day(5)));
        await publish(storage, ann, 'new.html', day(9));
        const plain = page(
            `/v1/cortex/${n}/libs/x.js`, `https://n.test/v1/cortex/${n}@1.0.0/libs/x.js`, `{{BASE_URL}}/v1/cortex/${n}/libs/x.js`,
            `https://elsewhere.test/v1/cortex/${n}/libs/x.js`, `/v1/cortex/${bea}/${n}/libs/x.js`, `/v1/cortex/${n}-other/libs/x.js`, `/v1/cortex/${n}/libs/libs/x.js`,
        );
        const own = `${ann}/${n}`;
        expect(await served(a, `${ann}/new.html`, plain), at).toBe(page(
            `/v1/cortex/${own}/libs/x.js`, `https://n.test/v1/cortex/${own}@1.0.0/libs/x.js`, `{{BASE_URL}}/v1/cortex/${own}/libs/x.js`,
            `https://elsewhere.test/v1/cortex/${n}/libs/x.js`, `/v1/cortex/${bea}/${n}/libs/x.js`, `/v1/cortex/${n}-other/libs/x.js`, `/v1/cortex/${n}/libs/libs/x.js`,
        ).toString());
        for (const app of [`${ann}/old.html`, `${bea}/none.html`]) {
            expect(await withOwnLibraries(a.deps, { ownerName: app.split('/')[0], filename: app.split('/')[1] }, plain), `${at}: ${app}`).toBe(plain);
        }
    }));

    it('from before names had two levels, answers what its address answers', () => each(async (a) => {
        const { storage, at, ann, bea, n } = a;
        await storage.createCortexExtension(cortex(`${bea}/${n}`, bea));
        await storage.createCortexExtension(cortex(`${ann}/${n}`, ann));
        await publish(storage, ann, 'app.html', day(9));
        const plain = page(`/v1/cortex/${n}/libs/x.js`);
        expect(await served(a, `${ann}/app.html`, plain), at).toBe(plain.toString());
    }));

    it('in a moved app is the one of the account it came from, where the address reaches nothing', () => each(async (a) => {
        const { storage, at, ann, bea, n } = a;
        useComponentNaming(() => 'own');
        try {
            await storage.createCortexExtension(cortex(`${ann}/${n}`, ann, day(5)));
            await publish(storage, ann, 'moved.html', day(9));
            await transfer(storage, ann, bea, 'moved.html');
            expect(await served(a, `${bea}/moved.html`, page(`/v1/cortex/${n}/libs/x.js`)), at).toBe(page(`/v1/cortex/${ann}/${n}/libs/x.js`).toString());
        } finally { useComponentNaming(() => 'shared'); }
    }));
});

describe('who uses a component, and what a loaded library brings', () => {
    it('a plain name counts for what it means in the app that writes it', () => each(async (a) => {
        const { storage, at, op, ann, bea, n } = a;
        const html = { data: Buffer.from(`<script src="/v1/cortex/${n}/libs/x.js"></script><script>fetch('/v1/ext/${n}/run')</script>`) };
        await storage.createCortexExtension(cortex(n, op));
        await storage.createExtension(ext(n, op));
        const old = await publish(storage, ann, 'old.html', day(2));
        await storage.createCortexExtension(cortex(`${ann}/${n}`, ann, day(5)));
        await storage.createExtension(ext(`${ann}/${n}`, ann, day(5)));
        const recent = await publish(storage, ann, 'new.html', day(9));
        const other = await publish(storage, bea, 'other.html', day(9));
        for (const app of [old, recent, other]) await refreshAppDependencies(storage, { ...app, ...html });
        for (const kind of ['cortex', 'extension'] as const) {
            const users = async (name: string) => (await usersOf(storage, kind, name)).apps.map(u => u.filename).sort();
            expect(await users(n), `${at}: the platform's ${kind}`).toEqual(['old.html', 'other.html']);
            expect(await users(`${ann}/${n}`), `${at}: her own ${kind}`).toEqual(['new.html']);
        }
    }));

    it('own: an extension only a loaded library\'s installer has answers the app that loads it, and no other', () => each(async (a) => {
        const { storage, at, ann, bea, n } = a;
        useComponentNaming(() => 'own');
        try {
            await storage.createCortexExtension(cortex(`${ann}/lib${n}`, ann, day(5)));
            await storage.createExtension(ext(`${ann}/${n}`, ann, day(5)));
            const loads = await publish(storage, bea, 'loads.html', day(9));
            await publish(storage, bea, 'plain.html', day(9));
            await refreshAppDependencies(storage, { ...loads, data: Buffer.from(`<script src="/v1/cortex/${ann}/lib${n}/libs/x.js"></script>`) });
            expect(await inApp(a, `${bea}/loads.html`), at).toBe(`${ann}/${n}`);
            expect(await inApp(a, `${bea}/plain.html`), at).toBeNull();
        } finally { useComponentNaming(() => 'shared'); }
    }));

    it('a transfer records what the app uses under its new reference', () => each(async (a) => {
        const { storage, at, ann, bea, n } = a;
        const app = await publish(storage, ann, 'uses.html', day(2), { html: `<script>fetch('/v1/ext/${n}/run')</script>` });
        await storage.createExtension(ext(`${ann}/${n}`, ann));
        await refreshAppDependencies(storage, app);
        await transfer(storage, ann, bea, 'uses.html');
        await TRANSFER_STEPS.find(s => s.name === 'dependency map')!.run({
            storage, config, from: { ownerGhii: ghii(ann), ownerName: ann }, to: { ownerGhii: ghii(bea), ownerName: bea },
            filename: 'uses.html', fromRef: `${ann}/uses.html`, toRef: `${bea}/uses.html`,
        } as never);
        expect((await usersOf(storage, 'extension', `${ann}/${n}`)).apps.map(u => u.owner), at).toEqual([bea]);
    }));
});

describe('an extension\'s memory and files, read by its plain name', () => {
    /** What each place holds; a read answers the place it found. */
    const places = (...held: string[]) => (at: string) => Promise.resolve(held.includes(at) ? at : null);

    it('memory: the app\'s meaning first, then what the name answered before', () => each(async (a) => {
        const { storage, at, op, ann, bea, n, deps } = a;
        await storage.createExtension(ext(n, op));
        await storage.createExtension(ext(`${bea}/${n}`, bea));
        await publish(storage, ann, 'old.html', day(2));
        await storage.createExtension(ext(`${ann}/${n}`, ann, day(5)));
        await publish(storage, ann, 'new.html', day(9));
        const app = (file: string, visitor: string | null) => appNameContext(deps, `${ann}/${file}`, visitor);
        const all = places(`ext:${n}`, `ext:${ann}/${n}`, `ext:${bea}/${n}`, `ext:${n}.i1`, `ext:${ann}/${n}.i1`);
        for (const visitor of [null, bea, ann]) {
            expect(await readExtensionMemory(storage, `ext:${n}`, app('new.html', visitor), all), `${at}: new, for ${visitor}`).toBe(`ext:${ann}/${n}`);
            expect(await readExtensionMemory(storage, `ext:${n}`, app('old.html', visitor), all), `${at}: old, for ${visitor}`).toBe(`ext:${n}`);
        }
        expect(await readExtensionMemory(storage, `ext:${n}.i1`, app('new.html', null), all), `${at}: an instance`).toBe(`ext:${ann}/${n}.i1`);
        expect(await readExtensionMemory(storage, `ext:${n}`, app('new.html', null), places(`ext:${n}`)), `${at}: never another's in its place`).toBeNull();
        // As before the names had two levels: the key as written, then the signed-in reader's own.
        expect(await readExtensionMemory(storage, `ext:${n}`, bea, all), at).toBe(`ext:${n}`);
        expect(await readExtensionMemory(storage, `ext:${n}`, bea, places(`ext:${bea}/${n}`)), at).toBe(`ext:${bea}/${n}`);
        expect(await readExtensionMemory(storage, `ext:${n}`, app('old.html', bea), places(`ext:${bea}/${n}`)), at).toBe(`ext:${bea}/${n}`);
        expect(await readExtensionMemory(storage, `ext:${n}`, null, places(`ext:${bea}/${n}`)), `${at}: nobody signed in`).toBeNull();
        expect(await readExtensionMemory(storage, ghii(ann), null, places(ghii(ann))), `${at}: a person's own memory`).toBe(ghii(ann));
    }));

    it('files: the app\'s meaning first, and the key as written after it', () => each(async (a) => {
        const { storage, at, op, ann, bea, n, deps } = a;
        await storage.createExtension(ext(n, op));
        await storage.createExtension(ext(`${bea}/${n}`, bea));
        await publish(storage, ann, 'old.html', day(2));
        await storage.createExtension(ext(`${ann}/${n}`, ann, day(5)));
        await publish(storage, ann, 'new.html', day(9));
        const code = (file: string, visitor: string | null = null) => appNameContext(deps, `${ann}/${file}`, visitor)!;
        const [plain, anns, beas] = [`ext/${n}/a.png`, `ext/${ann}/${n}/a.png`, `ext/${bea}/${n}/a.png`];
        expect(await readExtensionFile(storage, plain, code('new.html'), places(plain, anns)), at).toBe(anns);
        expect(await readExtensionFile(storage, plain, code('new.html'), places(plain)), `${at}: a key from a listing`).toBe(plain);
        expect(await readExtensionFile(storage, plain, code('old.html'), places(plain, anns)), at).toBe(plain);
        expect(await readExtensionFile(storage, plain, code('old.html', bea), places(beas)), `${at}: the visitor's own, as before`).toBe(beas);
        expect(await readExtensionFile(storage, 'pictures/a.png', code('new.html'), places('pictures/a.png')), at).toBe('pictures/a.png');
    }));
});

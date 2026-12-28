/**
 * @file test/unit/component-names-in-tools.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whose extension a plain name is in a capability, an app tool, a checkout line, a package's
 *   `expects` and an app backup (services/component-address/name-context.ts, commerce/cart-extension-names.ts,
 *   services/apps-backup/import.ts; Jouni, 2026-12-25). Each case has the use from before the change
 *   beside it: a capability, a tool and a backup made while the plain name meant the platform's keep it.
 *
 *   A plain local run without DATABASE_URL checks SQLite only, as storage-conformance.test.ts does.
 * @usage cd aimeat && pnpm exec vitest run test/unit/component-names-in-tools.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-28 — A capability that pins a version asks the members-only stance too.
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync, rmSync } from 'node:fs';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import { loadConfig } from '../../src/config.js';
import { newAppId } from '../../src/utils/app-id.js';
import type { CapabilityRecord, CortexExtensionRecord, ExtensionRecord, Storage } from '../../src/storage/interface.js';
import { findBackingCapability, findExtension, releaseName } from '../../src/services/component-address/address.js';
import { appNameContext } from '../../src/services/component-address/app-name-context.js';
import { writtenInCapability } from '../../src/services/component-address/name-context.js';
import { membersOnlyRefusalForCapability } from '../../src/services/extension-access/members-only.js';
import { putCarryPlan } from '../../src/services/app-members/members.js';
import { cartAsMeant, extensionAsMeant } from '../../src/commerce/cart-extension-names.js';
import { extCallSellableResolver } from '../../src/commerce/sellable-resolvers.js';
import { PLANS_KEY, subscriptionSellableResolver } from '../../src/commerce/subscriptions.js';
import { registerPaymentHandler, resetPaymentHandlers } from '../../src/commerce/payment-handlers.js';
import { testMoneyPaymentHandler } from '../../src/commerce/test-money-handler.js';
import { enforcePaywall } from '../../src/services/extension-access/paywall.js';
import { mintInternalPass } from '../../src/services/extension-access/internal-pass.js';
import { createRefusalRecorder } from '../../src/services/extension-access/metered-response.js';
import { missingExpects } from '../../src/services/packages/compose/package-expects.js';
import { exportAppsBackup } from '../../src/services/apps-backup/export.js';
import { inspectAppsBackup, parseAppsBackup, restoreAppsBackup } from '../../src/services/apps-backup/import.js';

requirePostgresWhenAsked('component-names-in-tools');

const NODE = 'n';
const SQLITE_PATH = `./test/.component-names-in-tools-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://n.test' };
const provs: Array<{ name: string; storage: Storage }> = [];
const day = (n: number) => new Date(Date.UTC(2026, 5, n)).toISOString();
const stamp = () => `${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
const ghii = (owner: string) => `${owner}@${NODE}`;

beforeAll(async () => {
    resetPaymentHandlers();
    registerPaymentHandler(testMoneyPaymentHandler());
    provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
    if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
}, 60_000);
afterAll(async () => {
    for (const { storage } of provs) await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
    for (const s of ['', '-wal', '-shm']) if (existsSync(SQLITE_PATH + s)) { try { rmSync(SQLITE_PATH + s); } catch { /* scratch file */ } }
});

interface Accounts { storage: Storage; at: string; op: string; ann: string; bea: string; n: string }
/** Runs once per provider with accounts and a name of its own. */
async function each(run: (a: Accounts) => Promise<void>): Promise<void> {
    for (const { name, storage } of provs) {
        const s = stamp();
        const names = { op: `op${s}`, ann: `ann${s}`, bea: `bea${s}` };
        for (const owner of Object.values(names)) {
            await storage.createOwner({ name: owner, displayName: owner, publicKey: `pk-${owner}`, roles: ['owner'], createdAt: day(1) } as never);
        }
        await run({ storage, at: name, ...names, n: `weather${s}` });
    }
}

const action = (more: Record<string, unknown> = {}) => ({ id: 'run', method: 'POST', path: '/run', inputSchema: {}, outputSchema: {}, scriptContent: 'export default async () => 1;', ...more });
const ext = (name: string, installedBy: string, nameSince?: string, more: Partial<ExtensionRecord> = {}): ExtensionRecord => ({
    name, version: '1.0.0', description: 'names in tools', author: installedBy, status: 'active', requiredApis: [], actions: [action()], config: {},
    limits: { memoryMb: 16, timeoutMs: 1000, maxApiCalls: 1 }, federation: { advertise: false, capabilities: [] },
    installedBy, installedAt: nameSince ?? day(1), ...(nameSince ? { nameSince } : {}), ...more,
} as unknown as ExtensionRecord);

const cap = (id: string, owner: string, ref: string, createdAt: string): CapabilityRecord => ({
    id, name: id, summary: '', ownerGhii: ghii(owner), visibility: 'public', scope: 'local', status: 'active',
    rejectionReason: null, deprecationMessage: null, replacedBy: null, source: { type: 'extension', ref, version: '1.0.0' },
    authRequired: 'registered', callable: true, inputSchema: null, outputSchema: null, exports: null, usage: '', whenToUse: '', whenNotToUse: '',
    examples: [], dependencies: [], schemaHash: 'x', webhookUrl: null, cost: null, trustRequired: null,
    trust: { operatorReviewed: false, reviewedAt: null, vouchCount: 0, publisherTrustScore: 0, codeAudited: false, auditNotes: null },
    redactedFields: [], operatorOverride: null,
    stats: { totalInvocations: 0, successCount: 0, errorCount: 0, lastInvokedAt: null, avgResponseMs: 0, lastError: null },
    tags: [], createdAt, updatedAt: createdAt,
} as CapabilityRecord);

async function app(storage: Storage, owner: string, filename: string, since: string): Promise<void> {
    await storage.ensureAppIdentity({ ownerGhii: ghii(owner), ownerName: owner, filename, appId: newAppId(), createdAt: since });
}
const memory = (storage: Storage, ownerGaii: string, key: string, value: unknown) => storage.setMemory({
    key, ownerGaii, value, visibility: 'public', tags: [], ttlHours: null, version: 1, createdAt: day(1), updatedAt: day(1),
} as never);

/** The platform's `n` from day 1, and ann's own `<ann>/n` from day 5. */
async function twoWeathers({ storage, op, ann, n }: Accounts, own: Partial<ExtensionRecord> = {}): Promise<void> {
    await storage.createExtension(ext(n, op));
    await storage.createExtension(ext(`${ann}/${n}`, ann, day(5), own));
}

describe('a plain name in a capability', () => {
    const reached = async (a: Accounts, c: CapabilityRecord) => (await findExtension(a.storage, a.n, writtenInCapability(c)))?.name;

    it('means the platform\'s when it was registered before its owner\'s own, and theirs after', () => each(async (a) => {
        await twoWeathers(a);
        const ref = `ext:${a.n}:run`;
        expect(await reached(a, cap('before', a.ann, ref, day(2))), a.at).toBe(a.n);
        expect(await reached(a, cap('after', a.ann, ref, day(9))), a.at).toBe(`${a.ann}/${a.n}`);
        expect(await reached(a, cap('other', a.bea, ref, day(9))), a.at).toBe(a.n);
    }));

    it('in the row the node makes of an action, names the record it was made of', () => each(async (a) => {
        await twoWeathers(a);
        const ref = `ext:${a.n}:run`;
        expect(await reached(a, cap(ref, a.ann, ref, day(9))), a.at).toBe(a.n);
    }));
});

describe('an app tool\'s binding', () => {
    it('is read for its app: the older app keeps the platform\'s, the newer one has its owner\'s', () => each(async (a) => {
        const { storage, ann, op, n, at } = a;
        await twoWeathers(a);
        await storage.createCapability(cap(`ext:${n}:run`, op, `ext:${n}:run`, day(1)));
        await storage.createCapability(cap(`ext:${ann}/${n}:run`, ann, `ext:${ann}/${n}:run`, day(5)));
        await app(storage, ann, 'old.html', day(2));
        await app(storage, ann, 'new.html', day(9));
        const bound = async (file: string) => (await findBackingCapability(storage, `ext:${n}:run`, ann, appNameContext({ storage, config }, `${ann}/${file}`, null)))?.id;
        expect(await bound('old.html'), at).toBe(`ext:${n}:run`);
        expect(await bound('new.html'), at).toBe(`ext:${ann}/${n}:run`);
        // Without the app it is read as before this change.
        expect((await findBackingCapability(storage, `ext:${n}:run`, ann))?.id, at).toBe(`ext:${n}:run`);
    }));

    it('on an extension for members only refuses a stranger before anything is paid', () => each(async (a) => {
        const { storage, ann, bea, n, at } = a;
        await twoWeathers(a, { config: { app: `${ann}/club.html` } });
        await putCarryPlan(storage, { appId: `${ann}/club.html`, access: 'members-only', roles: {}, setBy: ghii(ann) });
        await storage.createCapability(cap(`own-${n}`, ann, `ext:${n}:run`, day(9)));
        await storage.createCapability(cap(`old-${n}`, ann, `ext:${n}:run`, day(2)));
        expect(await membersOnlyRefusalForCapability(storage, `own-${n}`, ghii(bea), ann), at).toEqual({ appId: `${ann}/club.html` });
        expect(await membersOnlyRefusalForCapability(storage, `own-${n}`, ghii(ann), ann), `${at}: the owner`).toBeNull();
        expect(await membersOnlyRefusalForCapability(storage, `old-${n}`, ghii(bea), ann), `${at}: the platform's has no stance`).toBeNull();
    }));

    it('refuses the same stranger when the capability pins a version, and not the owner', () => each(async (a) => {
        const { storage, ann, bea, n, at } = a;
        await twoWeathers(a, { config: { app: `${ann}/club.html` } });
        await putCarryPlan(storage, { appId: `${ann}/club.html`, access: 'members-only', roles: {}, setBy: ghii(ann) });
        await storage.createCapability(cap(`pinned-${n}`, ann, `ext:${n}@1.0.0:run`, day(9)));
        expect(await membersOnlyRefusalForCapability(storage, `pinned-${n}`, ghii(bea), ann), at).toEqual({ appId: `${ann}/club.html` });
        expect(await membersOnlyRefusalForCapability(storage, `pinned-${n}`, ghii(ann), ann), `${at}: the owner`).toBeNull();
    }));

    it('covers the call its payment was for, by the tool\'s own capability', () => each(async (a) => {
        const { storage, ann, bea, n, at } = a;
        await twoWeathers(a);
        await storage.createCapability(cap(`forecast-${n}`, ann, `ext:${n}:run`, day(9)));
        await app(storage, ann, 'shop.html', day(9));
        await memory(storage, ghii(ann), 'apps.shop.html.tools', { version: 1, tools: [{ name: 'forecast', description: 'the forecast of a place', action_id: `forecast-${n}` }] });
        const priced = { ...ext(`${ann}/${n}`, ann, day(5)), actions: [action({ tollMorsels: 5 })] } as unknown as ExtensionRecord;
        const run = async (internalPass?: string) => {
            const res = createRefusalRecorder();
            const out = await enforcePaywall({ config, storage, ext: priced, action: priced.actions[0]!, callerGaii: ghii(bea), res, ...(internalPass ? { internalPass } : {}) });
            return out.ok;
        };
        // bea has no morsels: a pass that did not cover the call would be charged and refused.
        expect(await run(), `${at}: without a pass`).toBe(false);
        expect(await run(mintInternalPass(`apptool:${ann}/shop.html`, 'forecast')), `${at}: with the tool's pass`).toBe(true);
        expect(await run(mintInternalPass(`apptool:${ann}/shop.html`, 'other')), `${at}: with another tool's pass`).toBe(false);
    }));
});

describe('a checkout line', () => {
    const money = { commercial: { payMoney: { amount: 1_000_000, currency: 'EUR' } } };

    it('for a paid call takes the plain name, the exact name and, where nothing is plain, the buyer\'s reading', () => each(async (a) => {
        const { storage, ann, bea, op, n, at } = a;
        await storage.createExtension(ext(n, op, undefined, { actions: [action(money)] as never }));
        await storage.createExtension(ext(`${ann}/${n}`, ann, day(5), { actions: [action(money)] as never }));
        await storage.createExtension(ext(`${ann}/only${n}`, ann, day(5), { actions: [action(money)] as never }));
        const target = async (named: string, buyer = bea) => {
            const s = await extCallSellableResolver().resolve(storage, config, { kind: 'ext-call', app: named, tool: 'run' }, buyer);
            return s.sellerOwner;
        };
        expect(await target(n), at).toBe(op);
        expect(await target(`${ann}/${n}`), at).toBe(ann);
        expect(await target(`only${n}`), `${at}: the one holder`).toBe(ann);
        await expect(target(`none${n}`)).rejects.toMatchObject({ code: 'EXT_NOT_FOUND' });
    }));

    it('for a plan keeps the stored name, whichever address the line used', () => each(async (a) => {
        const { storage, ann, bea, n, at } = a;
        await storage.createExtension(ext(`${ann}/${n}`, ann, day(5)));
        await memory(storage, `ext:${ann}/${n}`, PLANS_KEY, { plans: [{ id: 'monthly', title: 'Monthly', amount: 3_990_000, currency: 'EUR', period_days: 30 }] });
        for (const named of [n, `${ann}/${n}`]) {
            const s = await subscriptionSellableResolver().resolve(storage, config, { kind: 'subscription', app: named, tool: 'monthly' }, bea);
            expect(s.sellerOwner, `${at}: ${named}`).toBe(ann);
        }
    }));

    it('opened by an app names what the app means; a direct buyer\'s line stays theirs', () => each(async (a) => {
        const { storage, ann, bea, n, at } = a;
        await twoWeathers(a);
        await storage.createExtension(ext(`${bea}/${n}`, bea, day(5)));
        await app(storage, ann, 'new.html', day(9));
        await app(storage, ann, 'old.html', day(2));
        const from = (file: string) => ({ auth: { owner: bea }, headers: { referer: `https://n.test/v1/apps/${ann}/${file}` } });
        const lines = [{ kind: 'ext-call', app: n, tool: 'run' }, { kind: 'app-tool', app: n, tool: 'x' }];
        const names = async (req: Parameters<typeof cartAsMeant>[1]) => (await cartAsMeant({ storage, config }, req, lines)).map(l => l.app);
        expect(await names(from('new.html')), at).toEqual([`${ann}/${n}`, n]);
        expect(await names(from('old.html')), at).toEqual([n, n]);
        expect(await names({ auth: { owner: bea }, headers: {} }), at).toEqual([n, n]);
        expect(await extensionAsMeant({ storage, config }, { auth: { owner: bea }, headers: {} }, `gone${n}`), at).toBe(`gone${n}`);
    }));
});

describe('what a package expects', () => {
    it('is there under the installer\'s own name too, and missing when nobody has it', () => each(async (a) => {
        const { storage, ann, bea, n, at } = a;
        await storage.createExtension(ext(`${ann}/${n}`, ann, day(5)));
        await storage.createExtension(ext(`${bea}/${n}`, bea, day(6)));
        const expects = { cortex: [], extensions: [n], packs: [] };
        expect(await missingExpects(storage, expects, ann), at).toBeNull();
        expect(await missingExpects(storage, { ...expects, extensions: [`none${n}`] }, ann), at).toMatchObject({ extensions: [`none${n}`] });
        await storage.createExtension(ext(`plain${n}`, bea));
        expect(await missingExpects(storage, { ...expects, extensions: [`plain${n}`] }, ann), at).toBeNull();
    }));
});

describe('an app backup', () => {
    const manifest = (name: string, owner: string) => [
        'apiVersion: cortex.aimeat.org/v1', 'kind: Extension', 'metadata:', `  name: ${name}`, `  namespace: ${owner}`,
        'spec:', '  version: 1.0.0', '  components:', '    - type: lib', '      name: kit', '      filename: kit.js', '      exports: [x]',
    ].join('\n');
    const kit = (name: string, owner: string, nameSince?: string): CortexExtensionRecord => ({
        name, namespace: owner, shortName: name.split('/').pop(), apiVersion: 'cortex.aimeat.org/v1', version: '1.0.0', description: 'kit', author: owner,
        tags: [], labels: {}, status: 'active', visibility: 'public', installedAt: day(1), installedBy: owner, manifest: manifest(name.split('/').pop()!, owner), components: [],
        activationArtifacts: { schemaKeys: [], promptKeys: [], actionIds: [], boardIds: [], seedDataKeys: [], ontologyKeys: [], libFiles: ['kit.js'] },
        ...(nameSince ? { nameSince } : {}),
    } as unknown as CortexExtensionRecord);
    const backupOf = async (storage: Storage, owner: string) =>
        parseAppsBackup((await exportAppsBackup(storage, config, { owner, ownerGhii: ghii(owner), exportedAt: day(10) })).buffer);
    const restore = (storage: Storage, owner: string, parsed: Awaited<ReturnType<typeof backupOf>>, name: string, conflict?: 'skip' | 'copy') =>
        restoreAppsBackup(storage, { owner, ownerGhii: ghii(owner), parsed, selections: [], extensions: [{ name, ...(conflict ? { conflict } : {}) }], config });

    it('holds an own extension under its short name, and a restore gives it its own name again', () => each(async (a) => {
        const { storage, op, ann, n, at } = a;
        await storage.createCortexExtension(kit(n, op));
        await storage.createCortexExtension(kit(`${ann}/${n}`, ann, day(5)));
        await storage.setCortexLibFile(`${ann}/${n}`, 'kit.js', 'window.kit = "ann"');
        const parsed = await backupOf(storage, ann);
        expect(parsed.extensions.map(e => e.record.name), at).toEqual([n]);
        expect((await inspectAppsBackup(storage, ghii(ann), parsed)).extensions, at).toEqual([{ name: n, exists: true }]);
        expect((await restore(storage, ann, parsed, n)).extensions_skipped, at).toEqual([n]);

        await storage.deleteCortexExtension(`${ann}/${n}`);
        expect((await inspectAppsBackup(storage, ghii(ann), parsed)).extensions, at).toEqual([{ name: n, exists: false, stored_as: `${ann}/${n}` }]);
        const summary = await restore(storage, ann, parsed, n);
        expect(summary.errors, at).toEqual([]);
        expect(summary.extensions_created, at).toEqual([`${ann}/${n}`]);
        expect(await storage.getCortexLibFile(`${ann}/${n}`, 'kit.js'), at).toBe('window.kit = "ann"');
        expect((await storage.getCortexExtension(n))?.installedBy, `${at}: the plain one is untouched`).toBe(op);
    }));

    it('from before goes back under its plain name, is skipped while it is there, and is copied when asked', () => each(async (a) => {
        const { storage, ann, n, at } = a;
        await storage.createCortexExtension(kit(n, ann));
        await storage.setCortexLibFile(n, 'kit.js', 'window.kit = 1');
        const parsed = await backupOf(storage, ann);
        expect((await restore(storage, ann, parsed, n)).extensions_skipped, at).toEqual([n]);
        expect((await restore(storage, ann, parsed, n, 'copy')).extensions_copied, at).toEqual([{ from: n, to: `${n}-restored` }]);
        await storage.deleteCortexExtension(n);
        expect((await restore(storage, ann, parsed, n)).extensions_created, at).toEqual([n]);
    }));

    it('of a plain name another account released is restored as the account\'s own', () => each(async (a) => {
        const { storage, ann, bea, n, at } = a;
        await storage.createCortexExtension(kit(n, ann));
        await storage.setCortexLibFile(n, 'kit.js', 'window.kit = 1');
        const parsed = await backupOf(storage, ann);
        await storage.deleteCortexExtension(n);
        await releaseName(storage, 'cortex', n, bea);
        expect((await restore(storage, ann, parsed, n)).extensions_created, at).toEqual([`${ann}/${n}`]);
    }));
});

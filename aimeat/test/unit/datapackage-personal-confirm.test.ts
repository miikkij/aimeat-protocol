/**
 * @file test/unit/datapackage-personal-confirm.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The owner confirms a public data package made from personal data, once per package
 *   (finding F-13af3a5d43; the developer's decision of 2026-12-15, portion 10 decision 1), against
 *   SqliteStorage(':memory:') with the audience boot step run, as on a node that serves.
 *
 *   An app grant, an extension and an unattended data product run cannot give the owner's confirmation
 *   (confirm_personal_public / confirmPersonalPublic) on their own: the version is stored below public,
 *   ONE datapackage publish request asks the owner, and the package does not go public. The owner's
 *   approval records the confirmation on the service's record and makes it public; the package's later
 *   versions pass without a new question. A data product run an app started is asked about the app's
 *   data map (ctx.app reaches the check).
 *
 *   Seen red on the source before the change: the app's, the extension's and the app-started product
 *   run's confirmed publish went public at once, and the scheduled run of a product with personal
 *   columns went public on the definition's flag.
 *
 *   Kept: the owner's own publish with the confirmation goes public and is recorded; an agent's publish
 *   is asked nothing, as before; a package without personal data and a private package publish as
 *   before; a public publish without the confirmation is still refused 409 with nothing written.
 * @usage cd aimeat && pnpm exec vitest run test/unit/datapackage-personal-confirm.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-15 — Initial (F-13af3a5d43, portion 10 decision 1).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { publishPackage, openPackage, type ProducedBy } from '../../src/services/datapackage/store.js';
import { recordDatapackageAudiencesOnce, trustedPackageOf } from '../../src/services/datapackage-record/audience-record.js';
import { askAfterPublish } from '../../src/services/datapackage/publish-ask.js';
import { makeExtensionDataPackage } from '../../src/services/datapackage/ext-capability.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { defineProduct, runStored } from '../../src/services/dataproduct/service.js';
import { listPublishRequests } from '../../src/services/publish-requests/store.js';
import { decidePublishRequest } from '../../src/services/publish-decisions/decide.js';
import { appDataMapKey, DATA_MAP_SPEC } from '../../src/services/data-map-record/data-map-types.js';
import { appDataMapId } from '../../src/services/app-record/app-ref.js';

const N = 'dp-personal-node';
const ALICE = `alice@${N}`;
const AGENT = `claude#alice@${N}`;
const APP = 'shop.html';
const APP_REF = `alice/${APP}`;
let storage: SqliteStorage;
let config: AimeatConfig;
let deps: { storage: SqliteStorage; config: AimeatConfig };

const byOwner: ProducedBy = { gaii: ALICE, kind: 'manual' };
const byApp: ProducedBy = { gaii: ALICE, kind: 'app', app: APP_REF };
const appRequester = { principal: `eco:shop#alice@${N}`, kind: 'app' as const, sub: ALICE };
const ownerCaller = () => callerFromAuth({ sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] }, N, storage);

const rows = (label: string) => [{ id: 1, label }, { id: 2, label: `${label}-2` }];
const publish = (name: string, visibility: string, producedBy: ProducedBy, confirm = false, label = name) =>
    publishPackage(deps, ALICE, { name, changes: `rows of ${label}`, visibility, resources: [{ name: 'rows', rows: rows(label), schema: 'infer' }],
        ...(confirm ? { confirmPersonalPublic: true } : {}) }, producedBy);
/** Open to a reader with no account: the package is public. */
const isPublic = async (name: string) => (await openPackage(deps, `pkg:alice/${name}`, N, null)) !== null;
const confirmation = async (name: string) => (await trustedPackageOf(storage, N, ALICE, name))?.trusted.personalPublicConfirmed;
const requestsFor = async (name: string) => (await listPublishRequests(storage, ALICE)).filter(r => r.target.name === name);
async function approve(id: string): Promise<void> {
    const out = await decidePublishRequest(deps, { caller: ownerCaller() }, id, 'approve');
    if (!out.ok) throw new Error(`approve refused: ${JSON.stringify(out)}`);
}

const row = (what: string, extra: Record<string, unknown> = {}) => ({
    what, holds: `the ${what}`, kind: 'register', usedFor: 'shown-as-a-list', where: 'owner-memory-private', owner: 'person',
    readers: 'owner-only', writers: ['the-app-for-the-person'], shape: 'one-per-thing', keptFor: 'until-deleted', lossRisk: 'only-copy',
    personalData: 'no', why: 'test', ...extra,
});

beforeAll(async () => {
    setThisNodeId(N);
    storage = new SqliteStorage(':memory:');
    config = { ...loadConfig().config, nodeId: N, baseUrl: 'http://localhost', classificationMode: 'off', aiProvenance: false } as AimeatConfig;
    deps = { storage, config };
    const at = new Date().toISOString();
    await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: at } as never);
    await recordDatapackageAudiencesOnce(storage, { nodeId: N });
    const data = Buffer.from('<!doctype html><title>shop</title>', 'utf8');
    await storage.createApp({
        ownerGaii: ALICE, ownerName: 'alice', filename: APP, versionNumber: 1,
        manifest: { name: 'shop', description: 'd', version: '1.0.0', author: 'alice', category: 'tool', tags: [] } as never,
        mimeType: 'text/html', size: data.length, data, createdAt: at,
    } as never);
    // The app's data map: its customers are personal, it names the extension "feeder", and its people
    // family is publishable material with a personal column.
    const appId = appDataMapId(APP);
    await storage.setMemory({ key: appDataMapKey(appId), ownerGaii: ALICE, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at,
        value: { spec: DATA_MAP_SPEC, what: 'A shop.', usedFor: 'Testing.', form: 'one-person', arrangement: 'Memory.', machinery: [], leaves: [], elsewhere: [], held: [
            row('customers.*', { personalData: 'yes', domains: ['health'] }),
            row('ext:feeder rows', { where: 'extension-namespace', whereExactly: 'ext:feeder', personalData: 'yes' }),
            row(`${appId}.people.*`, { personalData: 'yes', domains: [], publishable: true }),
        ] } } as never);
    await storage.setMemory({ key: `${appId}.people.1`, ownerGaii: ALICE, value: { name: 'Ann', email: 'ann@example.com' }, visibility: 'public',
        tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at } as never);
    await storage.setMemory({ key: 'dpr.towns', ownerGaii: ALICE, value: [{ kunta: 'Espoo', n: 1 }, { kunta: 'Oulu', n: 2 }], visibility: 'public',
        tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at } as never);
});
afterAll(() => { setThisNodeId(null); storage.close(); });

describe('an app grant cannot confirm on its own', () => {
    it('its confirmed public publish lands below public, files ONE publish request, and the package is not public', async () => {
        const out = await publish('app-pkg', 'public', byApp, true);
        expect(out.ok).toBe(true);
        if (!out.ok) return;
        expect(out.personalAsk).toEqual({ from: 'private' });
        const asked = await askAfterPublish(deps, 'alice', ALICE, 'app-pkg', out, { requester: null, from: 'private' }, () => appRequester);
        expect(asked?.publish_request?.approve_url).toMatch(/^http/);
        expect(await isPublic('app-pkg')).toBe(false);
        expect(await confirmation('app-pkg')).toBeUndefined();
        // The same ask again is the same request.
        const again = await publish('app-pkg', 'public', byApp, true, 'app-pkg again');
        if (!again.ok) throw new Error(again.message);
        await askAfterPublish(deps, 'alice', ALICE, 'app-pkg', again, { requester: null, from: 'private' }, () => appRequester);
        const waiting = (await requestsFor('app-pkg')).filter(r => r.state === 'awaiting_owner');
        expect(waiting).toHaveLength(1);
        expect(waiting[0]!.target.personal_data).toBe('yes');
        expect(await isPublic('app-pkg')).toBe(false);
    });

    it('the owner\'s approval records the confirmation and makes it public; the next version passes without a question', async () => {
        const [req] = (await requestsFor('app-pkg')).filter(r => r.state === 'awaiting_owner');
        await approve(req!.id);
        expect(await isPublic('app-pkg')).toBe(true);
        expect((await confirmation('app-pkg'))?.at).toBeTruthy();
        const next = await publish('app-pkg', 'public', byApp, false, 'app-pkg next');
        expect(next.ok && !next.personalAsk).toBe(true);
        expect(await isPublic('app-pkg')).toBe(true);
        expect((await requestsFor('app-pkg')).filter(r => r.state === 'awaiting_owner')).toHaveLength(0);
    });

    it('kept: without the confirmation it is refused 409 PERSONAL_DATA_PUBLIC and nothing is written', async () => {
        const out = await publish('app-none', 'public', byApp);
        expect(!out.ok && out.code).toBe('PERSONAL_DATA_PUBLIC');
        expect(!out.ok && out.message).toMatch(/confirm_personal_public/);
        expect(await storage.getStorageFile(ALICE, 'datapkg/app-none/latest.json')).toBeNull();
        expect(await requestsFor('app-none')).toHaveLength(0);
    });

    it('kept: below public it is not asked', async () => {
        const out = await publish('app-members', 'members', byApp);
        expect(out.ok && !out.personalAsk).toBe(true);
        expect(await requestsFor('app-members')).toHaveLength(0);
    });

    it('a public package keeps its public version for strangers while the app\'s version waits, and moves to it on the approval', async () => {
        const v1 = await publish('was-public', 'public', byOwner);
        if (!v1.ok) throw new Error(v1.message);
        const out = await publish('was-public', 'public', byApp, true, 'was-public app');
        if (!out.ok) throw new Error(out.message);
        expect(out.personalAsk).toEqual({ from: 'private', storedOnly: true, previous: v1.contentHash });
        // A stranger: the previous version as latest and by its number; the waiting one not at all.
        expect((await openPackage(deps, 'pkg:alice/was-public', N, null))?.descriptor.aimeat.contentHash).toBe(v1.contentHash);
        expect(await openPackage(deps, `pkg:alice/was-public@${v1.contentHash}`, N, null)).not.toBeNull();
        expect(await openPackage(deps, `pkg:alice/was-public@${out.contentHash}`, N, null)).toBeNull();
        const asked = await askAfterPublish(deps, 'alice', ALICE, 'was-public', out, { requester: null, from: 'public' }, () => appRequester);
        expect(asked?.publish_request?.approve_url).toMatch(/^http/);
        const [req] = (await requestsFor('was-public')).filter(r => r.state === 'awaiting_owner');
        expect(req?.target.previous).toBe(v1.contentHash);
        await approve(req!.id);
        expect((await openPackage(deps, 'pkg:alice/was-public', N, null))?.descriptor.aimeat.contentHash).toBe(out.contentHash);
        expect((await confirmation('was-public'))?.at).toBeTruthy();
    });
});

describe('an extension cannot confirm on its own', () => {
    it('its confirmed public publish returns a publish request, the package stays closed until the owner approves', async () => {
        const ext = makeExtensionDataPackage({ config, storage, ownerGhii: ALICE, producedBy: { gaii: ALICE, kind: 'extension', extension: 'feeder' } });
        const out = await ext.publish({ name: 'ext-pkg', changes: 'from the feeder', visibility: 'public', confirmPersonalPublic: true,
            resources: [{ name: 'rows', rows: rows('ext'), schema: 'infer' }] });
        expect((out as { publishRequest?: { approve_url?: string } }).publishRequest?.approve_url).toMatch(/^http/);
        expect(await isPublic('ext-pkg')).toBe(false);
        const [req] = await requestsFor('ext-pkg');
        expect(req?.target.personal_data).toBe('yes');
        await approve(req!.id);
        expect(await isPublic('ext-pkg')).toBe(true);
        const next = await ext.publish({ name: 'ext-pkg', changes: 'again', visibility: 'public', resources: [{ name: 'rows', rows: rows('ext2'), schema: 'infer' }] });
        expect((next as { publishRequest?: unknown }).publishRequest).toBeUndefined();
        expect(await isPublic('ext-pkg')).toBe(true);
    });
});

describe('a data product run', () => {
    const ctx = (opts: { app?: string; schedule?: string } = {}) => ({ deps, caller: ownerCaller(), ...opts });

    it('a run an app started is asked about the app\'s data map: its own confirmation files a request, and without one it is refused', async () => {
        const d = await defineProduct(ctx(), 'towns', { visibility: 'public', confirm_personal_public: true, sources: [{ kind: 'memory', key: 'dpr.towns' }] });
        expect(d.ok).toBe(true);
        const r = await runStored(ctx({ app: APP_REF }), 'towns');
        expect(r.ok).toBe(true);
        expect(r.ok && (r.data as { publish_request?: { approve_url?: string } }).publish_request?.approve_url).toMatch(/^http/);
        expect(await isPublic('towns')).toBe(false);
        const d2 = await defineProduct(ctx(), 'towns2', { visibility: 'public', sources: [{ kind: 'memory', key: 'dpr.towns' }] });
        expect(d2.ok).toBe(true);
        const r2 = await runStored(ctx({ app: APP_REF }), 'towns2');
        expect(!r2.ok && r2.code).toBe('PERSONAL_DATA_PUBLIC');
    });

    it('a scheduled run of a product with personal columns cannot confirm on its own; after the approval it runs without a question', async () => {
        const appId = appDataMapId(APP);
        const d = await defineProduct(ctx(), 'people', { visibility: 'public', confirm_personal_public: true,
            sources: [{ kind: 'app', app: APP, key_prefix: `${appId}.people` }],
            columns: [{ source: 'A', from: 'name' }, { source: 'A', from: 'email', include: true }] });
        expect(d.ok).toBe(true);
        const r = await runStored(ctx({ schedule: '0 7 * * 1' }), 'people');
        expect(r.ok).toBe(true);
        expect(await isPublic('people')).toBe(false);
        const [req] = (await requestsFor('people')).filter(x => x.state === 'awaiting_owner');
        expect(req?.target.personal_data).toBe('yes');
        await approve(req!.id);
        expect(await isPublic('people')).toBe(true);
        await storage.setMemory({ key: `${appId}.people.2`, ownerGaii: ALICE, value: { name: 'Bo', email: 'bo@example.com' }, visibility: 'public',
            tags: [], ttlHours: null, version: 1, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() } as never);
        const again = await runStored(ctx({ schedule: '0 7 * * 1' }), 'people');
        expect(again.ok && (again.data as { publish_request?: unknown }).publish_request).toBeFalsy();
        expect(await isPublic('people')).toBe(true);
    });

    it('kept: the owner\'s own run by hand with the confirmation goes public and records it', async () => {
        const appId = appDataMapId(APP);
        const d = await defineProduct(ctx(), 'people-own', { visibility: 'public', confirm_personal_public: true,
            sources: [{ kind: 'app', app: APP, key_prefix: `${appId}.people` }],
            columns: [{ source: 'A', from: 'name' }, { source: 'A', from: 'email', include: true }] });
        expect(d.ok).toBe(true);
        const r = await runStored(ctx(), 'people-own');
        expect(r.ok && (r.data as { publish_request?: unknown }).publish_request).toBeFalsy();
        expect(await isPublic('people-own')).toBe(true);
        expect((await confirmation('people-own'))?.at).toBeTruthy();
    });
});

describe('kept', () => {
    it('the owner\'s own publish needs no confirmation and goes public; the agent\'s publish is asked nothing', async () => {
        const own = await publish('own-pkg', 'public', byOwner, true);
        expect(own.ok && !own.personalAsk).toBe(true);
        expect(await isPublic('own-pkg')).toBe(true);
        const agent = await publish('agent-pkg', 'public', { gaii: AGENT, kind: 'agent' }, true);
        expect(agent.ok && !agent.personalAsk).toBe(true);
        expect(await isPublic('agent-pkg')).toBe(true);
    });

    it('a package without personal data goes public from an app, and a private package is not asked', async () => {
        const plain = await publish('plain-pkg', 'public', { gaii: ALICE, kind: 'app', app: 'alice/other.html' }, true);
        expect(plain.ok && !plain.personalAsk).toBe(true);
        expect(await isPublic('plain-pkg')).toBe(true);
        const priv = await publish('priv-pkg', 'private', byApp, true);
        expect(priv.ok && !priv.personalAsk).toBe(true);
        expect(await requestsFor('priv-pkg')).toHaveLength(0);
        expect(await requestsFor('plain-pkg')).toHaveLength(0);
    });
});

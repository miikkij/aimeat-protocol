/**
 * @file test/unit/reuse-updates.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description New versions of material in use (services/reuse/updates.ts): the daily round tells the
 *   person once, a call fetches the version into the same package, document and receipt, a project that
 *   may fetch by itself does, and a changed licence is never taken without a word. The catalogue and the
 *   publisher's server are stand-ins; the storage is a real SQLite one.
 * @usage cd aimeat && pnpm exec vitest run test/unit/reuse-updates.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-25 — A deactivated account, and a project that refuses beside one that does not.
 *   v1.0.0 — 2026-12-24 — Initial (new versions of material in use).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { OrganismMembershipRecord, OrganismRecord } from '../../src/storage/interface.js';
import type { Receipt } from '../../src/services/reuse/contract.js';

const files = new Map<string, () => Response>();
vi.mock('../../src/utils/url-validator.js', async (original) => ({
    ...(await original<Record<string, unknown>>()),
    safeFetch: async (url: string) => {
        const hit = files.get(String(url)) ?? (String(url).includes('avoindata.suomi.fi') ? files.get('catalogue') : undefined);
        return hit ? hit() : new Response('gone', { status: 404 });
    },
}));
const { SqliteStorage } = await import('../../src/storage/providers/sqlite/index.js');
const { loadConfig } = await import('../../src/config.js');
const { callerFromAuth } = await import('../../src/services/caller-context.js');
const { setThisNodeId } = await import('../../src/utils/gaii.js');
const { forgetCatalogueAnswers } = await import('../../src/services/reuse/internal/catalogues.js');
const { importMaterial } = await import('../../src/services/reuse/import.js');
const { changeReceipt, listReceipts } = await import('../../src/services/reuse/receipts.js');
const { takeMaterial } = await import('../../src/services/reuse/take.js');
const { headsOf, runNewVersions, setAutomatic, updateMaterial } = await import('../../src/services/reuse/updates.js');

const N = 'reuse-updates-test';
const ORG = 'org-letter';
const ID = 'avoindata:rent-index';
const CSV = 'https://files.example.org/rent.csv';
const made = '2026-12-01T12:00:00.000Z';
const ALICE = `alice@${N}`;

/** The dataset as its publisher has it: the date, the rows and the licence. */
function publish(updated: string, rows: string[], licence = 'CC-BY-4.0'): void {
    forgetCatalogueAnswers();
    const one = {
        name: 'rent-index', title: 'Rent index', title_translated: { en: 'Rent index' }, notes_translated: { en: 'Rents' }, license_id: licence,
        metadata_modified: `${updated}T08:00:00`, organization: { title: 'Statistics office' }, resources: [{ name: 'Rents', format: 'CSV', url: CSV }],
    };
    files.set('catalogue', () => new Response(JSON.stringify({ result: { ...one, results: [one] } })));
    files.set(CSV, () => new Response(`city,rent\n${rows.join('\n')}\n`));
}

async function makeWorld() {
    setThisNodeId(N);
    const storage = new SqliteStorage(':memory:');
    const deps = { storage, config: { ...loadConfig().config, nodeId: N, baseUrl: 'http://localhost:40050', reuseCatalogues: ['avoindata'] } };
    for (const name of ['alice', 'mallory']) {
        await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: made });
        await storage.createGHII({ ghii: `${name}@${N}`, username: name, nodeId: N, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: made, updatedAt: made });
    }
    await storage.createOrganism({
        id: ORG, name: 'Letter', description: 'x', type: 'project', interests: [], creatorGhii: 'alice', createdBy: 'alice', owners: ['alice'],
        admins: [], members: ['alice'], agentGaiis: [], boardId: 'b1', joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
        moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: `organism.${ORG}`, createdAt: made, updatedAt: made,
    } as OrganismRecord);
    await storage.createMembership({ id: 'm-alice', organismId: ORG, ghii: 'alice', role: 'creator', status: 'active', joinedAt: made } as OrganismMembershipRecord);
    const put = (key: string, value: unknown) => storage.setMemory({ key, ownerGaii: ALICE, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: made, updatedAt: made });
    await put(`organism.${ORG}.meta.workspaces`, { workspaces: ['ws-a', 'ws-b'].map(id => ({ id, name: id, createdAt: made, createdBy: 'alice' })) });
    for (const ws of ['ws-a', 'ws-b']) await put(`organism.${ORG}.w.${ws}.meta.manifest`, { manifestVersion: '1', name: ws, kind: 'project', objectTypes: [] });
    const person = (name: string) => callerFromAuth({ sub: name, owner: name, roles: ['owner'], scopes: [] }, N, storage);
    return { storage, deps, alice: person('alice'), mallory: person('mallory') };
}

describe('new versions of material in use', () => {
    let w: Awaited<ReturnType<typeof makeWorld>>;
    beforeEach(async () => { files.clear(); w = await makeWorld(); publish('2026-12-01', ['Turku,1']); });
    afterEach(() => { w.storage.close(); });

    const bring = async (ws = 'ws-a') => {
        const out = await importMaterial(w.deps, w.alice, { id: ID, organism_id: ORG, ws, purpose: 'City newsletter', work: 'Letter', uses: ['publish'] });
        if (!out.ok) throw new Error(`${out.code}: ${out.message}`);
        return out.data;
    };
    const mine = () => listReceipts(w.storage, ALICE);
    const one = async (): Promise<Receipt> => { const all = await mine(); expect(all).toHaveLength(1); return all[0]!; };
    const round = (day: string) => runNewVersions(w.deps, new Date(`${day}T06:35:00.000Z`));
    const told = async () => (await w.storage.listMemory(ALICE, { prefix: 'notif.' })).map(r => (r.value as { type: string }).type).filter(t => t.startsWith('reuse_'));
    const rowsNow = async (ws = 'ws-a'): Promise<string> => JSON.stringify((await w.storage.listAllMemory({ ownerPrefix: 'alice', limit: 1000 })).items
        .filter(r => r.key.startsWith(`organism.${ORG}.w.${ws}.shared.materials.`) && r.key.endsWith('.latest')).map(r => r.value));

    it('tells once, marks the receipt, and the version comes into the same document on the same receipt', async () => {
        const first = await bring();
        expect(await round('2026-12-02')).toEqual({ told: 0, fetched: 0 });
        publish('2026-12-05', ['Turku,2', 'Oulu,3']);
        expect(await round('2026-12-06')).toEqual({ told: 1, fetched: 0 });
        expect(await round('2026-12-07')).toEqual({ told: 0, fetched: 0 });
        expect(await told()).toEqual(['reuse_new_version']);
        expect((await one()).newer?.version).toContain('2026-12-05');
        expect(await rowsNow()).not.toContain('Oulu');

        const got = await updateMaterial(w.deps, w.alice, { receipt: first.receipt.id });
        expect(got).toMatchObject({ ok: true, data: { changed: true, projects: [{ ws: 'ws-a', rows: 2, document: { id: first.document!.id, published: true } }] } });
        const after = await one();
        expect(after).toMatchObject({ id: first.receipt.id, versions: [{ version: first.receipt.material.version }] });
        expect(after.newer).toBeUndefined();
        expect(await rowsNow()).toContain('Oulu');
        expect(await updateMaterial(w.deps, w.alice, { receipt: first.receipt.id })).toMatchObject({ ok: true, data: { changed: false } });
    });

    it('names one material at most once a week, however often it changes', async () => {
        const id = (await bring()).receipt.id;
        for (const day of ['05', '06', '07', '08']) {
            publish(`2026-12-${day}`, [`Turku,${Number(day)}`]);
            await round(`2026-12-${day}`);
            expect(await updateMaterial(w.deps, w.alice, { receipt: id })).toMatchObject({ ok: true, data: { changed: true } });
        }
        expect(await told()).toHaveLength(1);
        publish('2026-12-14', ['Turku,14']);
        await round('2026-12-14');
        expect(await told()).toHaveLength(2);
    });

    it('a project that may fetch by itself has the version after the round, and nobody is told', async () => {
        const id = (await bring()).receipt.id;
        expect(await setAutomatic(w.deps, w.alice, { receipt: id, auto: true })).toMatchObject({ ok: true, data: { auto: true } });
        publish('2026-12-05', ['Oulu,3']);
        expect(await round('2026-12-06')).toEqual({ told: 0, fetched: 1 });
        expect(await rowsNow()).toContain('Oulu');
        expect((await one()).projects?.[0]?.auto).toBeTruthy();
        expect(await told()).toEqual([]);
        await setAutomatic(w.deps, w.alice, { receipt: id, auto: false });
        publish('2026-12-08', ['Pori,4']);
        expect(await round('2026-12-09')).toEqual({ told: 1, fetched: 0 });
        expect(await rowsNow()).not.toContain('Pori');
    });

    it('another licence is not fetched by itself, and by hand only when the caller names it', async () => {
        const id = (await bring()).receipt.id;
        await setAutomatic(w.deps, w.alice, { receipt: id, auto: true });
        publish('2026-12-05', ['Oulu,3'], 'CC-BY-SA-4.0');
        expect((await round('2026-12-06')).fetched).toBe(0);
        expect(await told()).toContain('reuse_auto_licence');
        expect(await rowsNow()).not.toContain('Oulu');
        expect((await one()).projects?.[0]?.auto).toBeUndefined();

        for (const accept_licence of [undefined, 'CC-BY-4.0']) {
            expect(await updateMaterial(w.deps, w.alice, { receipt: id, accept_licence })).toMatchObject({ ok: false, code: 'NEW_LICENCE', details: { before: 'CC-BY-4.0', after: 'CC-BY-SA-4.0' } });
        }
        expect(await updateMaterial(w.deps, w.alice, { receipt: id, accept_licence: 'CC-BY-SA-4.0' })).toMatchObject({ ok: true, data: { changed: true } });
        const all = await mine();
        expect(all).toHaveLength(2);
        const [old, now] = [all.find(r => r.id === id)!, all.find(r => r.id !== id)!];
        expect(old.newer).toBeUndefined();
        // What was used before keeps its terms, and the project stands on the new receipt alone.
        expect(old).toMatchObject({ terms: { licence: 'CC-BY-4.0' }, projects: [] });
        expect(now).toMatchObject({ terms: { licence: 'CC-BY-SA-4.0' }, projects: [{ ws: 'ws-a' }] });
        expect(await rowsNow()).toContain('Oulu');
        expect(await round('2026-12-20')).toEqual({ told: 0, fetched: 0 });
    });

    it('a licence that changes while the version is fetched puts nothing on a receipt', async () => {
        const id = (await bring()).receipt.id;
        const before = await mine();
        publish('2026-12-05', ['Oulu,3'], 'CC-BY-SA-4.0');
        expect(await takeMaterial(w.deps, w.alice, { id: ID, purpose: 'City newsletter', work: 'Letter', uses: ['publish'] }, { renew: id })).toMatchObject({ ok: false, code: 'CHANGED_MEANWHILE' });
        expect(await mine()).toEqual(before);
    });

    it('a licence that no longer gives the use is refused, accepted or not', async () => {
        const id = (await importMaterial(w.deps, w.alice, { id: ID, organism_id: ORG, ws: 'ws-a', purpose: 'Shop', uses: ['commercial'] }) as { ok: true; data: { receipt: Receipt } }).data.receipt.id;
        publish('2026-12-05', ['Oulu,3'], 'CC-BY-NC-4.0');
        expect(await updateMaterial(w.deps, w.alice, { receipt: id, accept_licence: 'CC-BY-NC-4.0' })).toMatchObject({ ok: false, code: 'LICENCE_FORBIDS' });
        expect(await rowsNow()).not.toContain('Oulu');
        await one();
    });

    it('a source that is away is tried for a week, and then the fetching ends with a word', async () => {
        const id = (await bring()).receipt.id;
        await setAutomatic(w.deps, w.alice, { receipt: id, auto: true });
        publish('2026-12-05', ['Oulu,3']);
        files.delete(CSV);
        for (let day = 6; day < 12; day++) await round(`2026-12-${String(day).padStart(2, '0')}`);
        expect((await one()).projects?.[0]?.auto?.failed).toBe(6);
        expect(await told()).toEqual([]);
        await round('2026-12-12');
        expect((await one()).projects?.[0]?.auto).toBeUndefined();
        expect(await told()).toContain('reuse_auto_ended');
        expect(await rowsNow()).toContain('Turku');
    });

    it('material in no project is offered once: a licence that is accepted leaves nothing on the old receipt', async () => {
        const taken = await takeMaterial(w.deps, w.alice, { id: ID, purpose: 'Reading' });
        if (!taken.ok) throw new Error(taken.message);
        publish('2026-12-05', ['Oulu,3'], 'CC-BY-SA-4.0');
        expect((await round('2026-12-06')).told).toBe(1);
        expect((await one()).newer).toBeTruthy();
        expect(await updateMaterial(w.deps, w.alice, { receipt: taken.data.receipt.id, accept_licence: 'CC-BY-SA-4.0' })).toMatchObject({ ok: true, data: { changed: true, projects: [] } });
        const all = await mine();
        expect(all.map(r => [r.terms.licence, r.newer]).sort()).toEqual([['CC-BY-4.0', undefined], ['CC-BY-SA-4.0', undefined]]);
    });

    it('each project keeps its own word, and both get a version fetched by hand', async () => {
        await bring('ws-a');
        const { receipt } = await bring('ws-b');
        expect(receipt.projects?.map(p => p.ws)).toEqual(['ws-a', 'ws-b']);
        publish('2026-12-05', ['Oulu,3']);
        expect(await updateMaterial(w.deps, w.alice, { receipt: receipt.id })).toMatchObject({ ok: true, data: { projects: [{ ws: 'ws-a' }, { ws: 'ws-b' }] } });
        for (const ws of ['ws-a', 'ws-b']) expect(await rowsNow(ws)).toContain('Oulu');
        await one();
    });

    it('the word to fetch follows the project when the material is imported again for another work', async () => {
        const id = (await bring()).receipt.id;
        await setAutomatic(w.deps, w.alice, { receipt: id, auto: true });
        const again = await importMaterial(w.deps, w.alice, { id: ID, organism_id: ORG, ws: 'ws-a', purpose: 'City newsletter', work: 'Letter 2', uses: ['publish'] });
        expect(again).toMatchObject({ ok: true, data: { receipt: { projects: [{ ws: 'ws-a', auto: { by: ALICE } }] } } });
        expect((await mine()).find(r => r.id === id)?.projects).toEqual([]);
    });

    it('an agent fetches with the permissions it has on that day, and not at all once it is gone', async () => {
        const id = (await bring()).receipt.id;
        const scopes = ['memory:read', 'memory:write', 'storage:read', 'storage:write', 'organism:read', 'organism:write'];
        const agentOf = (words: string[]) => callerFromAuth({ sub: `helper#${ALICE}`, owner: 'alice', roles: ['agent'], scopes: words }, N, w.storage);
        expect(await setAutomatic(w.deps, agentOf(['memory:write']), { receipt: id, auto: true })).toMatchObject({ ok: false, code: 'SCOPE_DENIED' });
        expect(await updateMaterial(w.deps, agentOf(['memory:write']), { receipt: id })).toMatchObject({ ok: false, code: 'SCOPE_DENIED' });
        expect(await setAutomatic(w.deps, agentOf(scopes), { receipt: id, auto: true })).toMatchObject({ ok: true });
        // The agent has no record: it was removed after it said so.
        expect(await w.storage.getAgent(`helper#${ALICE}`)).toBeFalsy();
        publish('2026-12-05', ['Oulu,3']);
        expect((await round('2026-12-06')).fetched).toBe(0);
        expect(await rowsNow()).not.toContain('Oulu');
        expect(await told()).toContain('reuse_auto_ended');
    });

    it('another account has no such receipt, and a material in no project has nowhere to be fetched', async () => {
        const id = (await bring()).receipt.id;
        expect(await updateMaterial(w.deps, w.mallory, { receipt: id })).toMatchObject({ ok: false, code: 'NOT_FOUND' });
        expect(await setAutomatic(w.deps, w.mallory, { receipt: id, auto: true })).toMatchObject({ ok: false, code: 'NOT_FOUND' });
        const taken = await takeMaterial(w.deps, w.mallory, { id: ID, purpose: 'Mine' });
        if (!taken.ok) throw new Error(taken.message);
        expect(await setAutomatic(w.deps, w.mallory, { receipt: taken.data.receipt.id, auto: true })).toMatchObject({ ok: false, code: 'NO_PROJECT' });
        publish('2026-12-05', ['Oulu,3']);
        expect(await updateMaterial(w.deps, w.mallory, { receipt: taken.data.receipt.id })).toMatchObject({ ok: true, data: { changed: true, projects: [], read: { files: [{ url: CSV }] } } });
    });

    it('nothing is fetched or told for a deactivated account, and it goes on when the account is active again', async () => {
        const id = (await bring()).receipt.id;
        await setAutomatic(w.deps, w.alice, { receipt: id, auto: true });
        await w.storage.updateOwner('alice', { disabledAt: '2026-12-04T00:00:00.000Z' } as never);
        publish('2026-12-05', ['Oulu,3']);
        expect(await round('2026-12-06')).toEqual({ told: 0, fetched: 0 });
        expect(await rowsNow()).not.toContain('Oulu');
        await w.storage.updateOwner('alice', { disabledAt: null } as never);
        expect(await round('2026-12-07')).toEqual({ told: 0, fetched: 1 });
    });

    it('a project the account may not write to does not keep the version from another', async () => {
        await bring('ws-a');
        const { receipt } = await bring('ws-b');
        await changeReceipt(w.storage, ALICE, receipt.id, r => ({ ...r, projects: r.projects?.map(p => (p.ws === 'ws-a' ? { ...p, organism_id: 'org-left' } : p)) }));
        publish('2026-12-05', ['Oulu,3']);
        expect((await round('2026-12-06')).told).toBe(1);
        expect(await updateMaterial(w.deps, w.alice, { receipt: receipt.id })).toMatchObject({ ok: true, data: { changed: true, projects: [{ ws: 'ws-b' }], not_fetched: [{ organism_id: 'org-left', ws: 'ws-a' }] } });
        expect(await rowsNow('ws-b')).toContain('Oulu');
        // The project that was left waits for nothing, so the next round offers nothing.
        expect((await round('2026-12-20')).told).toBe(0);
        expect((await one()).newer).toBeUndefined();
        expect(await updateMaterial(w.deps, w.alice, { receipt: receipt.id })).toMatchObject({ ok: false });
    });

    it('only the newest receipt of a material counts, and the newest in each project', () => {
        const at = (id: string, day: string, over: Partial<Receipt> = {}): Receipt => ({ id, at: `2026-12-${day}T00:00:00.000Z`, ...over } as Receipt);
        const inside = (ws: string) => ({ projects: [{ organism_id: ORG, ws, version: null, licence: null }] });
        expect(headsOf([at('old', '01'), at('new', '09'), at('mid', '05')]).map(r => r.id)).toEqual(['new']);
        expect(headsOf([at('a1', '01', inside('a')), at('b', '02', inside('b')), at('a2', '03', inside('a')), at('last', '09')]).map(r => r.id)).toEqual(['last', 'a2', 'b']);
    });
});

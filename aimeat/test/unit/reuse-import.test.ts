/**
 * @file test/unit/reuse-import.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A dataset of an open data catalogue brought into a workspace (services/reuse/import.ts):
 *   the table is whole, the organism reads it, the document says where it came from and what its licence
 *   gives, and one receipt is written. A dead address sends the import to the dataset's next file. A
 *   refusal (no table, a table past the row limit, terms that do not give the use, a workspace the caller
 *   may not change) leaves no package, no document and no receipt. The catalogue and the publisher's
 *   server are stand-ins; the storage is a real SQLite one.
 * @usage cd aimeat && pnpm exec vitest run test/unit/reuse-import.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-25 — The document's address, and more than 200 columns named.
 *   2026-12-25 — The address in the link test has two pairs of brackets and ends in a backslash.
 *   v1.0.0 — 2026-12-24 — Initial (content reuse: material is taken into a project).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { OrganismMembershipRecord, OrganismRecord } from '../../src/storage/interface.js';
import { inline, sheetXml, xlsxOf } from '../helpers/xlsx-parts.js';
import { ReuseImportBodySchema } from '../../src/models/reuse-schemas.js';
import { reuseTools } from '../../src/tool-catalog/definitions/reuse.js';

const files = new Map<string, () => Response>();
const asked: string[] = [];
vi.mock('../../src/utils/url-validator.js', async (original) => ({
    ...(await original<Record<string, unknown>>()),
    safeFetch: async (url: string) => {
        asked.push(String(url));
        const hit = files.get(String(url)) ?? (String(url).includes('avoindata.suomi.fi') ? files.get('catalogue') : undefined);
        return hit ? hit() : new Response('gone', { status: 404 });
    },
}));
const { SqliteStorage } = await import('../../src/storage/providers/sqlite/index.js');
const { loadConfig } = await import('../../src/config.js');
const { callerFromAuth } = await import('../../src/services/caller-context.js');
const { listReceipts } = await import('../../src/services/reuse/receipts.js');
const { setThisNodeId } = await import('../../src/utils/gaii.js');
const { forgetCatalogueAnswers } = await import('../../src/services/reuse/internal/catalogues.js');
const { findMaterial } = await import('../../src/services/reuse/internal/find.js');
const { importMaterial } = await import('../../src/services/reuse/import.js');
const { partInWords } = await import('../../src/services/reuse/internal/import-steps.js');

const CSV = 'https://files.example.org/rent.csv';
const JSON_FILE = 'https://files.example.org/rent.json';
/** The catalogue's answer, in the shape of both its search and its single dataset. */
const dataset = (licence: string, resources: unknown[]) => () => {
    const one = { name: 'rent-index', title: 'Rent index', title_translated: { en: 'Rent index' }, notes_translated: { en: 'Rents by city' },
    license_id: licence, metadata_modified: '2026-12-01T08:00:00', organization: { title: 'Statistics office' }, resources };
    return new Response(JSON.stringify({ result: { ...one, results: [one] } }), { status: 200 });
};
const csvResource = { name: 'Rents', format: 'CSV', url: CSV };

const N = 'reuse-import-test';
const ORG = 'org-letter';
const WS = 'ws-letter';
const now = '2026-12-24T12:00:00.000Z';

/** Alice made the organism and its workspace; Mallory has an account and no part in them. */
async function makeWorld() {
    setThisNodeId(N);
    const storage = new SqliteStorage(':memory:');
    const config = { ...loadConfig().config, nodeId: N, baseUrl: 'http://localhost:40050', reuseCatalogues: ['avoindata'] };
    for (const name of ['alice', 'mallory']) {
        await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: now });
        await storage.createGHII({ ghii: `${name}@${N}`, username: name, nodeId: N, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: now, updatedAt: now });
    }
    await storage.createOrganism({
        id: ORG, name: 'Letter', description: 'x', type: 'project', interests: [], creatorGhii: 'alice', createdBy: 'alice', owners: ['alice'],
        admins: [], members: ['alice'], agentGaiis: [], boardId: 'b1', joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
        moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: `organism.${ORG}`, createdAt: now, updatedAt: now,
    } as OrganismRecord);
    await storage.createMembership({ id: 'm-alice', organismId: ORG, ghii: 'alice', role: 'creator', status: 'active', joinedAt: now } as OrganismMembershipRecord);
    const put = (key: string, value: unknown) => storage.setMemory({ key, ownerGaii: `alice@${N}`, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now });
    await put(`organism.${ORG}.meta.workspaces`, { workspaces: [{ id: WS, name: 'Letter', createdAt: now, createdBy: 'alice' }] });
    await put(`organism.${ORG}.w.${WS}.meta.manifest`, { manifestVersion: '1', name: 'Letter', kind: 'project', objectTypes: [] });
    const person = (name: string) => callerFromAuth({ sub: name, owner: name, roles: ['owner'], scopes: [] }, N, storage);
    const documents = async () => (await storage.listAllMemory({ ownerPrefix: 'alice', limit: 1000 })).items.filter(r => r.key.startsWith(`organism.${ORG}.w.${WS}.shared.materials.`));
    return {
        storage, deps: { storage, config }, org: ORG, ws: WS, alice: person('alice'), stranger: person('mallory'),
        documentText: async (id: string) => JSON.stringify((await documents()).find(r => r.key.endsWith(`${id}.latest`))?.value ?? null),
        written: async () => ({
            files: (await storage.listStorageFiles(`alice@${N}`)).length,
            products: (await storage.listAllMemory({ ownerPrefix: 'alice', limit: 1000 })).items.filter(r => r.key.startsWith('dataproducts.')).length,
            documents: (await documents()).length,
        }),
    };
}
const myReceipts = (w: Awaited<ReturnType<typeof makeWorld>>) => listReceipts(w.storage, `alice@${N}`);

describe('importMaterial', () => {
    let w: Awaited<ReturnType<typeof makeWorld>>;
    afterEach(() => { w.storage.close(); });
    beforeEach(async () => {
        files.clear(); asked.length = 0; forgetCatalogueAnswers();
        w = await makeWorld();
    });
    const bring = (over: Record<string, unknown> = {}, who = w.alice) =>
        importMaterial(w.deps, who, { id: 'avoindata:rent-index', organism_id: w.org, ws: w.ws, purpose: 'City newsletter', uses: ['publish'], ...over });

    it('brings the whole table, its document and one receipt', async () => {
        files.set('catalogue', dataset('CC-BY-4.0', [{ name: 'Page', format: 'HTML', url: 'https://files.example.org/' }, csvResource]));
        files.set(CSV, () => new Response(`city;rent\n${Array.from({ length: 3000 }, (_, i) => `City ${i};${i}`).join('\n')}\n`));
        const out = await bring();
        expect(out).toMatchObject({ ok: true, data: { rows: 3000, columns: ['city', 'rent'], readers: `organism:${w.org}`, document: { published: true }, terms: { licence: 'CC-BY-4.0' }, file: { url: CSV } } });
        if (!out.ok) return;
        expect(out.data.document!.url).toBe(`${w.deps.config.baseUrl}/v1/profile?doc=${encodeURIComponent([w.org, w.ws, out.data.document!.space, out.data.document!.id].join(':'))}`);
        const text = await w.documentText(out.data.document!.id);
        for (const part of ['Statistics office', 'CC-BY-4.0', out.data.package, CSV, 'City 0']) expect(text).toContain(part);
        // The names `written` counts by are the ones the store uses, so its zeros below mean something.
        const stored = await w.written();
        expect(stored.files).toBeGreaterThan(0);
        expect(stored.products).toBe(1);
        expect(stored.documents).toBeGreaterThan(0);
        expect(await myReceipts(w)).toHaveLength(1);
        expect(asked.filter(u => u === CSV)).toHaveLength(1);
        // The copy is in the workspace; a search shows the original alone.
        const found = await findMaterial(w.deps, w.alice, { q: 'rent index' });
        expect(found.items.map(i => i.id)).toEqual(['avoindata:rent-index']);
        // The same file again is the same package, the same document and the same receipt.
        const again = await bring();
        expect(again).toMatchObject({ ok: true, data: { package: out.data.package, document: { id: out.data.document!.id } } });
        expect(await myReceipts(w)).toHaveLength(1);
    });

    it('two tables of one dataset are two documents with names of their own, and their links are whole', async () => {
        // Two pairs of brackets and a backslash at the end: each of them would break the link's own brackets.
        const second = 'https://files.example.org/get?area=(north)(east)&f=csv\\';
        files.set('catalogue', dataset('CC-BY-4.0', [csvResource, { name: 'Rents north', format: 'CSV', url: second }]));
        files.set(CSV, () => new Response('city,rent\nTurku,1\n'));
        files.set(second, () => new Response('city,rent\nOulu,2\n'));
        const [one, two] = [await bring(), await bring({ file: second })];
        expect([one, two]).toMatchObject([{ ok: true, data: { title: 'Rent index: Rents' } }, { ok: true, data: { title: 'Rent index: Rents north' } }]);
        if (!two.ok) return;
        expect(await w.documentText(two.data.document!.id)).toContain('](https://files.example.org/get?area=%28north%29%28east%29&f=csv%5C)');
        expect((await w.written()).products).toBe(2);
    });

    it('goes to the next file when an address is dead', async () => {
        files.set('catalogue', dataset('CC-BY-4.0', [csvResource, { name: 'Same as JSON', format: 'JSON', url: JSON_FILE }]));
        files.set(JSON_FILE, () => new Response(JSON.stringify({ rows: [{ city: 'Turku', rent: 9 }] })));
        expect(await bring()).toMatchObject({ ok: true, data: { rows: 1, file: { url: JSON_FILE } } });
    });

    it.each([
        ['a page and no table', 'CC-BY-4.0', '<!doctype html><p>Moved</p>', 'NO_TABLE'],
        ['a licence that does not give the use', 'CC-BY-NC-4.0', 'city,rent\nTurku,1\n', 'LICENCE_FORBIDS'],
    ])('%s is refused and nothing is written', async (_what, licence, body, code) => {
        files.set('catalogue', dataset(licence, [csvResource]));
        files.set(CSV, () => new Response(body));
        expect(await bring({ uses: ['commercial'] })).toMatchObject({ ok: false, code });
        expect(await w.written()).toEqual({ files: 0, products: 0, documents: 0 });
        expect(await myReceipts(w)).toHaveLength(0);
    });

    it('a CSV longer than an Excel sheet may be comes whole', async () => {
        files.set('catalogue', dataset('CC-BY-4.0', [csvResource]));
        files.set(CSV, () => new Response(`city,rent\n${'Turku,1\n'.repeat(60_000)}`));
        expect(await bring()).toMatchObject({ ok: true, data: { rows: 60_000 } });
    }, 60_000);

    it('takes the part a filter keeps, as a table of its own beside another part', async () => {
        files.set('catalogue', dataset('CC-BY-4.0', [csvResource, { name: 'Other year', format: 'CSV', url: 'https://files.example.org/other.csv' }]));
        const book = await xlsxOf(sheetXml(`<row r="1">${inline('A1', 'year')}${inline('B1', 'city')}${inline('C1', 'rent')}</row>${Array.from({ length: 60_000 }, (_, i) =>
            `<row r="${i + 2}"><c r="A${i + 2}"><v>${2000 + (i % 20)}</v></c>${inline(`B${i + 2}`, i % 2 ? 'Turku' : 'Yhteensä')}<c r="C${i + 2}"><v>${i}</v></c></row>`).join('')}`));
        files.set(CSV, () => new Response(new Uint8Array(book)));
        const no = await bring({ file: 'Rents' });
        // Over MCP the message is all there is: the columns with their values, how to go on, and the other file.
        expect(no).toMatchObject({ ok: false, code: 'TOO_MANY_ROWS', details: { rows: 60_000, table: { rows: 60_000 } } });
        if (no.ok) return;
        for (const part of ['60 000 rows', 'filter', 'year (integer: 2000 to 2019)', 'city (text: Yhteensä, Turku)', 'Other year']) expect(no.message).toContain(part);
        expect(no.message).not.toMatch(/Source A|operator/);
        expect(await w.written()).toEqual({ files: 0, products: 0, documents: 0 });

        const one = await bring({ file: 'Rents', filter: 'year eq 2019', columns: ['city', 'rent'] });
        expect(one).toMatchObject({ ok: true, data: { rows: 3000, columns: ['city', 'rent'], title: 'Rent index: Rents (2019)' } });
        const two = await bring({ file: 'Rents', filter: 'year eq 2018' });
        expect(two).toMatchObject({ ok: true, data: { rows: 3000, total_rows: [{ column: 'city', value: 'Yhteensä' }] } });
        if (!one.ok || !two.ok) return;
        expect(two.data.package).not.toBe(one.data.package);
        const text = await w.documentText(two.data.document!.id);
        expect(text).toContain('year eq 2018');
        expect(text).toContain(two.data.package);
        expect(text).toContain('3000');
        // A name between braces is a word that was never filled in.
        expect(text).not.toMatch(/\{\s*\w+\s*\}/);
        expect(await bring({ file: 'Rents', filter: 'yaer eq 2018' })).toMatchObject({ ok: false, code: 'BAD_FILTER', message: expect.stringContaining('year, city, rent') });
    }, 60_000);

    it('a wide table is brought with as many of its columns as the person names', async () => {
        const names = Array.from({ length: 400 }, (_, i) => `c${i}`);
        files.set('catalogue', dataset('CC-BY-4.0', [csvResource]));
        files.set(CSV, () => new Response(`${names.join(',')}\n${names.map((_, i) => i).join(',')}\n`));
        const columns = names.slice(0, 350);
        const body = { id: 'avoindata:rent-index', organism_id: w.org, ws: w.ws, purpose: 'City newsletter', columns };
        expect(ReuseImportBodySchema.safeParse(body).error?.issues).toBeUndefined();
        expect(reuseTools[0]!.input.columns!.zod!.safeParse(columns).error?.issues).toBeUndefined();
        expect(await bring({ columns })).toMatchObject({ ok: true, data: { rows: 1, columns } });
    });

    it('a part is named by the values it holds', () => {
        expect(partInWords("contains(Entity (declaring),'Tampere') and TIME_PERIOD ge 2015 and kind ne 'O''Hara'")).toBe("Tampere, ≥ 2015, ≠ O'Hara");
        expect(partInWords('year eq 2019')).toBe('2019');
    });

    it('a file past the size limit comes from its publisher\'s datastore, a part at a time', async () => {
        const deps = { storage: w.storage, config: { ...w.deps.config, tableFileMaxMb: 1 } };
        const ask = { id: 'avoindata:rent-index', organism_id: w.org, ws: w.ws, purpose: 'City newsletter' };
        const store = 'https://avoindata.suomi.fi/data/api/3/action/datastore_search?resource_id=r1';
        const rows = [{ _id: 1, year: 2026, city: 'Turku' }, { _id: 2, year: 2026, city: 'Oulu' }];
        const page = () => new Response(JSON.stringify({ result: { total: rows.length, records: rows, fields: [{ id: 'year', type: 'numeric' }, { id: 'city', type: 'text' }] } }));
        files.set('catalogue', dataset('CC-BY-4.0', [{ ...csvResource, id: 'r1', datastore_active: true }]));
        files.set(CSV, () => new Response('x'.repeat(2 * 1024 * 1024)));
        files.set(`${store}&limit=500`, page);
        files.set(`${store}&filters=%7B%22year%22%3A2026%7D&limit=32000`, page);
        expect(await importMaterial(deps, w.alice, ask)).toMatchObject({ ok: false, code: 'FILE_TOO_LARGE', message: expect.stringContaining('year (number: for example 2026)') });
        const got = await importMaterial(deps, w.alice, { ...ask, filter: "year eq 2026 and city ne 'Oulu'" });
        expect(got).toMatchObject({ ok: true, data: { rows: 1, columns: ['year', 'city'], file: { url: CSV } } });
        // Again: the stored product asks the datastore at once.
        asked.length = 0;
        expect(await importMaterial(deps, w.alice, { ...ask, filter: "year eq 2026 and city ne 'Oulu'" })).toMatchObject({ ok: true, data: { rows: 1 } });
        expect(asked).not.toContain(CSV);
    });

    it('a person who may not change the workspace is refused before the file is asked', async () => {
        files.set('catalogue', dataset('CC-BY-4.0', [csvResource]));
        expect((await bring({}, w.stranger)).ok).toBe(false);
        expect(asked).toHaveLength(0);
    });
});

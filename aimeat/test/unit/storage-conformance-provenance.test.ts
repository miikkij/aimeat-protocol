/**
 * @file test/unit/storage-conformance-provenance.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The two provenance reads of security review portion 38, compared between the two storage
 *   providers as a SEQUENCE:
 *   - findAiProvenanceByHash (F-74c14f4119): the page is in an order no declarer decides, each account
 *     has a share of it, and `total` counts every match. It was ordered by the time a declarer states,
 *     so twenty statements dated in the year 9999 hid what the node had observed;
 *   - fileProvenanceIds (coherence C1): the records of owner-only files with a named key shape, which are
 *     the candidates a served welcome page may open.
 *   A run without DATABASE_URL checks SQLite only, and a configured Postgres that does not connect fails
 *   the suite.
 * @usage cd aimeat && DATABASE_URL=postgresql://… pnpm exec vitest run test/unit/storage-conformance-provenance.test.ts
 * @version-history
 *   2026-12-27 — The public test leaves out what the node withholds (consumer accounts phase 5).
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import { rmSync, existsSync } from 'node:fs';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { MemoryRecord, Storage } from '../../src/storage/interface.js';
import type { AiProvenance } from '../../src/models/ai-provenance-schemas.js';
import { setWithheldState } from '../../src/storage/withheld-state.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

const SQLITE_PATH = `./test/.conformance-provenance-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
requirePostgresWhenAsked('storage-conformance-provenance');

const provs: Array<{ name: string; storage: Storage }> = [];
const RUN = randomUUID().slice(0, 8);
const hashOf = (text: string): string => `sha256:${createHash('sha256').update(`${RUN} ${text}`).digest('hex')}`;
const T0 = Date.parse('2026-12-01T00:00:00.000Z');
const minute = (n: number): string => new Date(T0 + n * 60_000).toISOString();

beforeAll(async () => {
    provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
    if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
    console.info(`[conformance-provenance] providers checked: ${provs.map(p => p.name).join(', ')}`);
}, 60_000);
afterAll(async () => {
    for (const { storage } of provs) await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
    for (const suffix of ['', '-wal', '-shm']) {
        const p = SQLITE_PATH + suffix;
        if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch file */ } }
    }
});

/** One record and, when `visibility` is given, a memory record that carries it. */
async function record(s: Storage, name: string, owner: string, o: { hash?: string; observed?: boolean; created: number; stated?: string; visibility?: string }): Promise<string> {
    const id = `${RUN}-${name}`;
    const ownerGhii = `${owner}-${RUN}@node`;
    const generatedAt = o.stated ?? minute(o.created);
    await s.createAiProvenance({
        id, ownerGhii, principal: ownerGhii, contentHash: o.hash ?? null, generatedAt, createdAt: minute(o.created),
        record: {
            spec: 'aimeat.provenance/v1', level: 'ai-generated', humanInvolvement: 'none', generatedAt,
            attestation: { stampedBy: o.observed ? 'node' : 'principal', observed: !!o.observed },
        } as unknown as AiProvenance,
    });
    if (o.visibility) {
        await s.setMemory({
            key: `notes.${name}`, ownerGaii: ownerGhii, value: { name }, visibility: o.visibility, tags: [], ttlHours: null, version: 1,
            createdAt: minute(o.created), updatedAt: minute(o.created), aiProvenanceId: id,
        } as MemoryRecord);
    }
    return id;
}
const names = (ids: string[]): string[] => ids.map(i => i.slice(RUN.length + 1));

describe('findAiProvenanceByHash', () => {
    it('keeps what the node observed on the page, gives each account a share and says how many there are', async () => {
        const hash = hashOf('the text of alice');
        for (const { name, storage } of provs) {
            await record(storage, 'true', 'alice', { hash, observed: true, created: 0, visibility: 'public' });
            // Thirty later statements of one account, dated far in the future, about the same bytes.
            for (let i = 0; i < 30; i++) await record(storage, `false-${String(i).padStart(2, '0')}`, 'mallory', { hash, created: 10 + i, stated: '9999-01-01T00:00:00.000Z', visibility: 'public' });
            await record(storage, 'carol', 'carol', { hash, created: 5, visibility: 'public' });
            const found = await storage.findAiProvenanceByHash(hash, { limit: 20 });
            expect(found.total, name).toBe(32);
            // Alice's observed record first; then the accounts by when each one's first record was stored,
            // with the newest three of each (HASH_RECORDS_PER_ACCOUNT); the total still counts them all.
            expect(names(found.items.map(r => r.id)), name).toEqual(['true', 'carol', 'false-29', 'false-28', 'false-27']);
            const small = await storage.findAiProvenanceByHash(hash, { limit: 3 });
            expect({ first: names(small.items.map(r => r.id))[0], total: small.total }, name).toEqual({ first: 'true', total: 32 });
        }
    });

    it('answers public rows, and the private ones of the account that asks, in the page and in the total', async () => {
        const hash = hashOf('a private text');
        for (const { name, storage } of provs) {
            await record(storage, 'mine', 'bob', { hash, created: 1, visibility: 'private' });
            await record(storage, 'theirs', 'dave', { hash, created: 2, visibility: 'private' });
            await record(storage, 'open', 'erin', { hash, created: 3, visibility: 'public' });
            const visitor = await storage.findAiProvenanceByHash(hash);
            expect({ ids: names(visitor.items.map(r => r.id)), total: visitor.total }, name).toEqual({ ids: ['open'], total: 1 });
            const bob = await storage.findAiProvenanceByHash(hash, { ownerGhii: `bob-${RUN}@node` });
            expect({ ids: names(bob.items.map(r => r.id)), total: bob.total }, name).toEqual({ ids: ['mine', 'open'], total: 2 });
            expect(await storage.findAiProvenanceByHash(hashOf('nobody said'), {}), name).toEqual({ items: [], total: 0 });
        }
    });
});

describe('the public test, while the node withholds an account or an item', () => {
    afterEach(() => { setWithheldState([], []); setThisNodeId(null); });

    it('counts no item of a closed account and no item decided against, and keeps the record another account\'s open item carries', async () => {
        setThisNodeId('node');
        const [alice, bob] = [`al-${RUN}`, `bo-${RUN}`];
        for (const { name, storage } of provs) {
            const ids: Record<string, string> = {};
            for (const n of ['w-memory', 'w-quote', 'w-app', 'w-legal', 'w-post', 'w-guest', 'w-file', 'w-icon', 'w-both', 'w-bob']) ids[n] = await record(storage, n, 'al', { created: 1 });
            const memory = (key: string, ownerGaii: string, id: string) => storage.setMemory({
                key, ownerGaii, value: {}, visibility: 'public', tags: [], ttlHours: null, version: 1, createdAt: minute(1), updatedAt: minute(1), aiProvenanceId: id,
            } as MemoryRecord);
            const file = (key: string, id: string) => storage.createStorageFile({
                key, ownerGaii: `${alice}@node`, visibility: 'public', mimeType: 'text/plain', size: 1, data: Buffer.from('x'), createdAt: minute(1), aiProvenanceId: id,
            } as never);
            const post = (id: string, authorGaii: string, rec: string) => storage.createPost({
                id, boardId: `b-${RUN}`, authorGaii, title: 't', body: 'b', tags: [], reactions: {}, createdAt: minute(1), aiProvenanceId: rec,
            } as never);
            await memory('w.memory', `agent#${alice}@node`, ids['w-memory']);
            await memory('w.it\'s', `${alice}@node`, ids['w-quote']);
            await memory('w.both', `${alice}@node`, ids['w-both']);
            await memory('w.both', `${bob}@node`, ids['w-both']);
            await memory('w.bob', `${bob}@node`, ids['w-bob']);
            await storage.createApp({
                ownerGaii: `${alice}@node`, ownerName: alice, filename: 'tide.html', versionNumber: 1, forkable: true, mimeType: 'text/html', size: 1, data: Buffer.from('x'), createdAt: minute(1),
                manifest: { name: 'Tide', description: 'd', version: '1.0.0', category: 'utility', tags: [], authorDisplay: 'a', usesCortex: [], legal: { privacy: { aiProvenanceId: ids['w-legal'] } } },
                aiProvenanceId: ids['w-app'],
            } as never);
            await storage.createBoard({ id: `b-${RUN}`, name: 'b', visibility: 'public', ownerGaii: `${bob}@node`, allowedGaiis: [], createdAt: minute(1) });
            await post(`p-${RUN}`, `${alice}@node`, ids['w-post']);
            await post(`g-${RUN}`, `${bob}@node`, ids['w-guest']);
            await file('notes.txt', ids['w-file']);
            await file('apps/icons/tide.html', ids['w-icon']);

            const all = Object.values(ids);
            const shown = async () => names(await storage.publiclyLinkedProvenanceIds(all)).sort();
            const without = (...gone: string[]) => Object.keys(ids).filter(n => !gone.includes(n)).sort();
            expect(await shown(), name).toEqual(without());

            setWithheldState([alice], []);
            expect(await shown(), `${name}: a closed account`).toEqual(['w-bob', 'w-both', 'w-guest']);
            expect((await storage.listAiProvenance({ ownerGhii: `${alice}@node`, publicOnly: true })).total, name).toBe(3);

            const decided: Array<[string, string, string[]]> = [
                ['memory', `agent#${alice}@node::w.memory`, ['w-memory']],
                ['memory', `${alice}@node::w.it's`, ['w-quote']],
                ['app', `${alice}/tide.html`, ['w-app', 'w-legal', 'w-icon']],
                ['board_post', `p-${RUN}`, ['w-post']],
                ['ai_provenance', ids['w-both'], ['w-both']],
            ];
            for (const [targetType, targetId, gone] of decided) {
                setWithheldState([], [{ targetType, targetId }]);
                expect(await shown(), `${name}: ${targetType} ${targetId}`).toEqual(without(...gone));
            }
            setWithheldState([], []);
            expect(await shown(), `${name}: open again`).toEqual(without());
        }
    });
});

describe('fileProvenanceIds', () => {
    it('lists the records of owner-only files with the named key shape, newest first, by hash and by account', async () => {
        const hash = hashOf('a welcome page');
        for (const { name, storage } of provs) {
            const file = async (key: string, owner: string, id: string, visibility = 'owner'): Promise<void> => {
                await storage.createStorageFile({
                    key, ownerGaii: `${owner}-${RUN}@node`, visibility, mimeType: 'text/html', size: 1, data: Buffer.from('x'), createdAt: minute(1), aiProvenanceId: id,
                } as never);
            };
            await file(`pages_${RUN}/a/index.html`, 'alice', await record(storage, 'page-a', 'alice', { hash, created: 20 }));
            await file(`pages_${RUN}/b/index.html`, 'bob', await record(storage, 'page-b', 'bob', { created: 21 }));
            await file(`pages_${RUN}/b/draft.txt`, 'bob', await record(storage, 'page-draft', 'bob', { created: 22 }));
            await file(`pagesX${RUN}/c/index.html`, 'carol', await record(storage, 'page-wild', 'carol', { created: 23 }));
            // A public file is counted by the SQL rule already, so it is no candidate.
            await file(`pages_${RUN}/d/index.html`, 'dave', await record(storage, 'page-open', 'dave', { created: 24 }), 'public');
            const keys = [{ prefix: `pages_${RUN}/`, suffix: '/index.html' }];
            expect(names(await storage.fileProvenanceIds({ keys })), name).toEqual(['page-b', 'page-a']);
            expect(names(await storage.fileProvenanceIds({ keys, limit: 1 })), name).toEqual(['page-b']);
            expect(names(await storage.fileProvenanceIds({ keys, contentHash: hash })), name).toEqual(['page-a']);
            expect(names(await storage.fileProvenanceIds({ keys, scan: { ownerGhii: `bob-${RUN}@node` } })), name).toEqual(['page-b']);
            expect(names(await storage.fileProvenanceIds({ keys, scan: { since: minute(21) } })), name).toEqual(['page-b']);
            expect(await storage.fileProvenanceIds({ keys: [] }), name).toEqual([]);
        }
    });
});

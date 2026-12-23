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
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import { rmSync, existsSync } from 'node:fs';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { MemoryRecord, Storage } from '../../src/storage/interface.js';
import type { AiProvenance } from '../../src/models/ai-provenance-schemas.js';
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
            expect(found.items, name).toHaveLength(20);
            // Alice's observed record first; then every account's first five by the node's own clock; then the rest.
            expect(names(found.items.map(r => r.id)).slice(0, 8), name).toEqual([
                'true', 'false-29', 'false-28', 'false-27', 'false-26', 'false-25', 'carol', 'false-24',
            ]);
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
            expect({ ids: names(bob.items.map(r => r.id)), total: bob.total }, name).toEqual({ ids: ['open', 'mine'], total: 2 });
            expect(await storage.findAiProvenanceByHash(hashOf('nobody said'), {}), name).toEqual({ items: [], total: 0 });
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

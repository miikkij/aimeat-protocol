/**
 * @file test/unit/sdk-data-model-rows.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The store of a team kind kept in a workspace row table (sdk-libs/data/model-rows.js), as two
 *   devices and a deletion meet it. The table here answers as the node does: pages of at most 500, rows that
 *   changed since a moment, and a refusal when a row was written on another version than the stored one.
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { describe, it, expect, beforeEach } from 'vitest';
// @ts-expect-error the served libraries are untyped ESM
import { rowStore, rowSpace } from '../../src/static/sdk-libs/data/model-rows.js';

interface Row { rowId: string; body: any; occurredAt: string; updatedAt: string }
let table: Map<string, Row>;
let clock: number;
let reads: { changedSince?: string; since?: string; rows: number }[];

const tick = () => new Date(clock += 1000).toISOString();
const seed = (id: string, body: any, at = tick()) => table.set(id, { rowId: id, body, occurredAt: at, updatedAt: at });
const place = { where: async () => ({ orgId: 'o', wsId: 'w' }), domains: () => ['workspace:o/w'], files: () => ({}) };

const rows = {
    async read(_o: string, _w: string, _s: string, q: { limit: number; cursor?: string; since?: string; changedSince?: string }) {
        const all = [...table.values()].filter((r) => (!q.since || r.occurredAt >= q.since) && (!q.changedSince || r.updatedAt >= q.changedSince));
        const from = Number(q.cursor || 0);
        const page = all.slice(from, from + q.limit);
        reads.push({ changedSince: q.changedSince, since: q.since, rows: page.length });
        return { rows: structuredClone(page), cursor: from + q.limit < all.length ? String(from + q.limit) : null };
    },
    async stats() { return { rows: table.size }; },
    async append(_o: string, _w: string, _s: string, body: any, o: { rowId: string; occurredAt: string; expectedUpdatedAt: string | null }) {
        const stored = table.get(o.rowId);
        if ((stored?.updatedAt ?? null) !== o.expectedUpdatedAt) throw Object.assign(new Error('changed'), { code: 'VERSION_CONFLICT' });
        const updatedAt = tick();
        table.set(o.rowId, { rowId: o.rowId, body: structuredClone(body), occurredAt: o.occurredAt, updatedAt });
        return { written: 1, updated_at: { [o.rowId]: updatedAt } };
    },
};
const device = (opts = {}) => rowStore(rows, place, 'deal', opts);

beforeEach(() => { table = new Map(); clock = Date.now() - 3600_000; reads = []; });

describe('a kind kept in a row table', () => {
    it('reads every page once, and after that only what changed', async () => {
        for (let i = 0; i < 1200; i++) seed('d' + i, { name: 'n' + i });
        const a = device();
        expect((await a.list()).length).toBe(1200);
        expect(reads.map((r) => r.rows)).toEqual([500, 500, 200]);
        reads = [];
        seed('new', { name: 'later' });
        expect((await a.list()).length).toBe(1201);
        expect(reads.length).toBe(1);
        expect(reads[0]!.changedSince).toBeTruthy();
        expect(reads[0]!.rows).toBeLessThan(100);
    });

    it('keeps both changes when two people change different fields of one record', async () => {
        seed('d1', { name: 'Boat', state: 'open', price: 10 });
        const [a, b] = [device(), device()];
        await Promise.all([a.list(), b.list()]);
        await a.save('d1', { state: 'won' }, {}, false);
        await b.save('d1', { price: 12 }, {}, false);
        expect(table.get('d1')!.body).toEqual({ name: 'Boat', state: 'won', price: 12 });
    });

    it('asks the change again on the newest records, so a rule sees what another device stored', async () => {
        seed('d1', { name: 'Boat', state: 'open' });
        const [a, b] = [device(), device()];
        await Promise.all([a.list(), b.list()]);
        await a.save('d1', { state: 'won' }, {}, false);
        const seen: string[] = [];
        await b.guarded('d1', (now: any[]) => { seen.push(now[0].state); return now[0].state === 'open' ? { state: 'lost' } : null; }, false);
        expect(seen).toEqual(['open', 'won']);
        expect(table.get('d1')!.body.state).toBe('won');
    });

    it('writes no record back that another device deleted, and takes its own deletion back', async () => {
        seed('d1', { name: 'Boat' });
        const [a, b] = [device(), device()];
        await Promise.all([a.list(), b.list()]);
        await a.remove('d1');
        expect(Object.keys(table.get('d1')!.body)).toEqual(['removed_at']);
        expect(await a.list()).toEqual([]);
        await b.save('d1', { price: 5 }, {}, false);
        expect(Object.keys(table.get('d1')!.body)).toEqual(['removed_at']);
        await a.save('d1', { name: 'Boat' }, {}, true);
        expect(await b.list()).toEqual([{ id: 'd1', name: 'Boat' }]);
    });

    it('notices a row that is gone for good, which no change tells', async () => {
        seed('d1', { name: 'Boat' });
        seed('d2', { name: 'Tent' });
        const a = device();
        await a.list();
        table.delete('d1');
        expect((await a.list()).map((r: any) => r.id)).toEqual(['d2']);
        table.delete('d2');
        await a.save('d2', { price: 1 }, {}, false);
        expect(table.size).toBe(0);
    });

    it('keeps when a record happened, or takes it from the field the model names', async () => {
        const day = '2026-03-01T00:00:00.000Z';
        seed('d1', { name: 'Boat', day: '2026-03-01' }, day);
        const plain = device();
        await plain.list();
        await plain.save('d1', { name: 'Canoe' }, {}, false);
        expect(table.get('d1')!.occurredAt).toBe(day);
        const dated = device({ at: 'day' });
        await dated.list();
        await dated.save('d1', { day: '2026-04-02' }, {}, false);
        expect(table.get('d1')!.occurredAt).toBe('2026-04-02T00:00:00.000Z');
    });

    it('reads only the last days a kind asks for, and lets a record go when its day passes', async () => {
        const ago = (days: number) => new Date(Date.now() - days * 86400_000).toISOString();
        seed('old', { name: 'old' }, ago(40));
        seed('new', { name: 'new' }, ago(2));
        const a = device({ days: 30 });
        expect((await a.list()).map((r: any) => r.id)).toEqual(['new']);
        expect(reads[0]!.since).toBeTruthy();
    });

    it('leaves a table as other programs read it: an id stays in the body only where it was', async () => {
        seed('d1', { id: 'd1', name: 'Boat' });
        seed('d2', { name: 'Tent' });
        const a = device();
        await a.list();
        await a.save('d1', { price: 1 }, {}, false);
        await a.save('d2', { price: 2 }, {}, false);
        expect(table.get('d1')!.body).toEqual({ id: 'd1', name: 'Boat', price: 1 });
        expect(table.get('d2')!.body).toEqual({ name: 'Tent', price: 2 });
    });

    it('declares the table in the workspace open to the app', () => {
        expect(rowSpace('deal', { space: 'crm.rows.deal', rows: { by: ['state'] } }, 'alice/sales.html')).toMatchObject({
            name: 'deal', namespace: 'crm.rows.deal', backing: 'rows', indexOn: ['state'], apps: ['alice/sales.html'],
        });
        expect(rowSpace('deal', { rows: true }, null)).not.toHaveProperty('apps');
    });
});

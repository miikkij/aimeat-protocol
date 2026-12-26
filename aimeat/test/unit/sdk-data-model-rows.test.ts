/**
 * @file test/unit/sdk-data-model-rows.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The store of a team kind kept in a workspace row table (sdk-libs/data/model-rows.js), as two
 *   devices and a deletion meet it. The table here answers as the node does: pages of at most 500, rows that
 *   changed since a moment, and a refusal when a row was written on another version than the stored one.
 * @version-history
 *   v1.1.0 — 2026-12-26 — The next person on the page, and another workspace opened while the rows come.
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { describe, it, expect, beforeEach } from 'vitest';
// @ts-expect-error the served libraries are untyped ESM
import { rowStore, rowSpace } from '../../src/static/sdk-libs/data/model-rows.js';

interface Row { rowId: string; body: any; occurredAt: string; updatedAt: string }
let table: Map<string, Row>;
let clock: number;
/** The workspace that is open, and what runs once when the next page of rows has been read. */
let open: string;
let onRead: (() => void) | null;
let hiddenFrom: Record<string, string[]>;
const signIn = (name: string) => { (globalThis as any).window = { AIMEAT: { auth: { getSession: () => (name ? { ghii: name + '@node-1' } : null) } } }; };
const me = () => (globalThis as any).window?.AIMEAT.auth.getSession()?.ghii.split('@')[0] ?? '';
let reads: { changedSince?: string; since?: string; rows: number }[];

const tick = () => new Date(clock += 1000).toISOString();
const seed = (id: string, body: any, at = tick()) => table.set(id, { rowId: id, body, occurredAt: at, updatedAt: at });
const place = { where: async () => ({ orgId: 'o', wsId: open }), domains: () => ['workspace:o/w'], files: () => ({}) };

const rows = {
    async read(_o: string, _w: string, _s: string, q: { limit: number; cursor?: string; since?: string; changedSince?: string }) {
        const all = [...table.values()].filter((r) => !(hiddenFrom[me()] ?? []).includes(r.rowId)).filter((r) => (!q.since || r.occurredAt >= q.since) && (!q.changedSince || r.updatedAt >= q.changedSince));
        const from = Number(q.cursor || 0);
        const page = all.slice(from, from + q.limit);
        reads.push({ changedSince: q.changedSince, since: q.since, rows: page.length });
        const then = onRead;
        onRead = null;
        then?.();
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

beforeEach(() => { table = new Map(); clock = Date.now() - 3600_000; reads = []; open = 'w'; onRead = null; hiddenFrom = {}; signIn(''); });

describe('whose rows a page shows', () => {
    it('shows the next person on the page only what they may read', async () => {
        seed('d1', { name: 'Boat' });
        seed('d2', { name: 'Pay of the director' });
        hiddenFrom = { bob: ['d2'] };
        const page = device();
        signIn('alice');
        expect((await page.list()).map((r: any) => r.id)).toEqual(['d1', 'd2']);
        signIn('bob');
        expect((await page.list()).map((r: any) => r.id)).toEqual(['d1']);
    });

    it('asks again when the person changed while the rows came', async () => {
        seed('d1', { name: 'Boat' });
        seed('d2', { name: 'Pay of the director' });
        hiddenFrom = { bob: ['d2'] };
        const page = device();
        signIn('alice');
        onRead = () => signIn('bob');
        expect((await page.list()).map((r: any) => r.id)).toEqual(['d1']);
    });

    it('refuses a save when another workspace was opened while it was made', async () => {
        seed('d1', { name: 'Boat' });
        const page = device();
        await page.list();
        await expect(page.guarded('d1', () => { open = 'w2'; throw Object.assign(new Error('changed'), { code: 'VERSION_CONFLICT' }); }, false))
            .rejects.toMatchObject({ code: 'RECORD_CHANGED' });
        expect(table.get('d1')!.body).toEqual({ name: 'Boat' });
    });
});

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

    it('writes the id into a new row where the other rows hold it, or where the app puts it', async () => {
        const first = device();
        await first.list();
        await first.save('d1', { name: 'Boat' }, {}, true);
        expect(table.get('d1')!.body).toEqual({ name: 'Boat' });
        await first.save('d2', { id: 'd2', name: 'Tent' }, {}, true);
        expect(table.get('d2')!.body).toEqual({ id: 'd2', name: 'Tent' });
        await first.save('d3', { name: 'Sail' }, {}, true);
        expect(table.get('d3')!.body).toEqual({ id: 'd3', name: 'Sail' });
        await first.save('d2', { name: 'Big tent' }, {}, false);
        expect(table.get('d2')!.body).toEqual({ id: 'd2', name: 'Big tent' });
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

    it('marks a deleted row as the other app of the table does, and takes it back', async () => {
        seed('d1', { name: 'Boat', gone_at: null, note: 'kept' });
        seed('d2', { name: 'Tent', gone_at: '2026-01-01T00:00:00Z' });
        const a = device({ gone: 'gone_at' });
        expect((await a.list()).map((r: any) => r.id)).toEqual(['d1']);
        await a.remove('d1');
        expect(table.get('d1')!.body).toMatchObject({ name: 'Boat', note: 'kept', gone_at: expect.any(String) });
        expect(await a.list()).toEqual([]);
        await a.save('d1', { name: 'Boat', note: 'kept' }, {}, true);
        expect(table.get('d1')!.body.gone_at ?? null).toBeNull();
        expect((await a.list()).map((r: any) => r.id)).toEqual(['d1']);
    });

    it('says that a row is not deleted when the table refuses an emptied row, and keeps the record', async () => {
        seed('d1', { name: 'Boat' });
        const a = device();
        await a.list();
        const append = rows.append;
        rows.append = async () => { throw Object.assign(new Error('"name" is required'), { code: 'SCHEMA_VALIDATION_FAILED' }); };
        try {
            await expect(a.remove('d1')).rejects.toMatchObject({ code: 'NOT_DELETED', message: expect.not.stringContaining('required') });
        } finally { rows.append = append; }
        expect(await a.list()).toEqual([{ id: 'd1', name: 'Boat' }]);
    });

    it('declares the table in the workspace open to the app', () => {
        expect(rowSpace('deal', { space: 'crm.rows.deal', rows: { by: ['state'] } }, 'alice/sales.html')).toMatchObject({
            name: 'deal', namespace: 'crm.rows.deal', backing: 'rows', indexOn: ['state'], apps: ['alice/sales.html'],
        });
        expect(rowSpace('deal', { rows: true }, null)).not.toHaveProperty('apps');
    });
});

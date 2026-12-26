/**
 * @file test/unit/sdk-data-model-late-save.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A save of a row-table kind whose answer comes after another person signed in on the page, or
 *   after another workspace was opened: its rows are not the ones to show (sdk-libs/data/model-rows.js, model.js).
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

let session: any;
let heard: Record<string, (() => void)[]>;
let windowHeard: Record<string, ((ev: any) => void)[]>;
let chosen: Record<string, { orgId: string; wsId: string }>;
/** workspace → rows, each with the people who may read it. */
let tables: Record<string, { rowId: string; body: any; occurredAt: string; updatedAt: string; readers: string[] }[]>;
let answerSave: () => void;
/** The next save meets a version somebody else wrote; and who the saves that were stored came from. */
let conflict: boolean;
let savedBy: string[];

const T0 = '2026-12-26T01:00:00.000Z', T1 = '2026-12-26T01:00:01.000Z';
const row = (rowId: string, name: string, readers: string[]) => ({ rowId, body: { name }, occurredAt: T0, updatedAt: T0, readers });
const signIn = (name: string) => { session = { ghii: name + '@node-1' }; for (const fn of heard.login ?? []) fn(); };
const openWorkspace = (wsId: string) => { for (const fn of windowHeard['aimeat-workspace-change'] ?? []) fn({ detail: { app: 'crm', orgId: 'o', wsId } }); };
const settle = async () => { for (let i = 0; i < 200; i++) await Promise.resolve(); };

async function deals(): Promise<any> {
    const g = globalThis as any;
    const block = { app: 'crm', what: 'x', usedFor: 'y', kinds: { deal: { label: 'Deal', store: 'team', rows: true, why: 'x', title: 'name', fields: { name: { type: 'text', label: 'Name' } } } } };
    g.document = { querySelector: () => null, getElementById: (id: string) => (id === 'aimeat-model' ? { textContent: JSON.stringify(block) } : null), addEventListener() {}, documentElement: { lang: 'en', getAttribute: () => 'en' } };
    g.location = { origin: 'https://node.test', href: 'https://node.test/', protocol: 'https:', pathname: '/', search: '', hash: '' };
    const saved = new Promise<void>((r) => { answerSave = r; });
    g.window = {
        AIMEAT: {
            auth: { getSession: () => session, getLang: () => 'en', on: (e: string, fn: () => void) => (heard[e] ??= []).push(fn), off() {} },
            organism: { recall: async () => chosen[session.ghii] ?? null },
            rows: {
                read: async (_o: string, w: string) => ({ rows: structuredClone(tables[w]!.filter((r) => r.readers.includes(session.ghii.split('@')[0]))), cursor: null }),
                stats: async (_o: string, w: string) => ({ rows: tables[w]!.length }),
                // The node stores the row at once; its answer comes when the test lets it.
                append: async (_o: string, w: string, _s: string, body: any, o: any) => {
                    if (conflict) {
                        conflict = false;
                        await saved;
                        throw Object.assign(new Error('changed'), { code: 'VERSION_CONFLICT' });
                    }
                    savedBy.push(session.ghii);
                    Object.assign(tables[w]!.find((r) => r.rowId === o.rowId)!, { body: structuredClone(body), updatedAt: T1 });
                    await saved;
                    return { written: 1, updated_at: { [o.rowId]: T1 } };
                },
            },
        },
        __AIMEAT_SDK_CFG__: { nodeId: 'node-1', baseUrl: 'https://node.test', defaultLocale: 'en' }, dispatchEvent() {}, location: g.location,
        addEventListener: (e: string, fn: (ev: any) => void) => { (windowHeard[e] ??= []).push(fn); },
    };
    // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
    await import('../../src/static/sdk-libs/data/index.js');
    return g.window.AIMEAT.data.model().deal;
}
const names = (c: any) => c.items().map((r: any) => r.name).sort();

beforeEach(() => {
    vi.resetModules();
    heard = {}; windowHeard = {}; conflict = false; savedBy = [];
    session = { ghii: 'alice@node-1' };
    chosen = { 'alice@node-1': { orgId: 'o', wsId: 'w1' }, 'bob@node-1': { orgId: 'o', wsId: 'w1' } };
    tables = { w1: [row('d1', 'Boat', ['alice', 'bob']), row('d2', 'Pay of the director', ['alice'])], w2: [row('e1', 'Tent', ['alice', 'bob'])] };
});

describe('a save of a row table that is answered late', () => {
    it('does not put the rows of the person who left in front of the next one', async () => {
        const deal = await deals();
        await deal.load();
        expect(names(deal)).toEqual(['Boat', 'Pay of the director']);
        const saving = deal.save({ id: 'd1', name: 'Big boat' });
        await settle();
        signIn('bob');
        await settle();
        expect(names(deal)).toEqual(['Big boat']);
        answerSave();
        await saving.catch(() => {});
        await settle();
        expect(names(deal)).toEqual(['Big boat']);
    });

    it('is not tried again as the next person when the row had changed', async () => {
        const deal = await deals();
        await deal.load();
        conflict = true;
        const how = deal.save({ id: 'd1', name: 'Big boat' }).then(() => 'saved', (e: any) => e.code);
        await settle();
        signIn('bob');
        await settle();
        answerSave();
        expect(await how).toBe('RECORD_CHANGED');
        expect(savedBy).toEqual([]);
        expect(names(deal)).toEqual(['Boat']);
    });

    it('does not put the rows of the workspace that was left in the one that is open', async () => {
        const deal = await deals();
        await deal.load();
        const saving = deal.save({ id: 'd1', name: 'Big boat' });
        await settle();
        openWorkspace('w2');
        await settle();
        expect(names(deal)).toEqual(['Tent']);
        answerSave();
        await saving.catch(() => {});
        await settle();
        expect(names(deal)).toEqual(['Tent']);
    });
});

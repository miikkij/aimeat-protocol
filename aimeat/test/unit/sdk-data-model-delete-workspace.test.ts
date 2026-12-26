/**
 * @file test/unit/sdk-data-model-delete-workspace.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description removeUnused() of a team kind (sdk-libs/data/model.js, model-refs.js) reads the kinds that point at
 *   the record before it deletes. When another workspace is opened, or another person signs in, during that read,
 *   the record with the same id there is not deleted. A renewed session, and the same workspace announced again,
 *   delete the record that was meant.
 *
 *   FIRST FAIL: against the code before the change, the record of the workspace that was opened is deleted.
 * @usage cd aimeat && pnpm exec vitest run test/unit/sdk-data-model-delete-workspace.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 84).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

let session: any;
let heard: Record<string, (() => void)[]>;
let windowHeard: Record<string, ((ev: any) => void)[]>;
let recalled: Record<string, { orgId: string; wsId: string }>;
/** workspace → space → records by id. */
let spaces: Record<string, Record<string, Record<string, any>>>;
let removed: string[];
/** While set, a read of the loans waits for it. */
let slow: Promise<void> | null;

const signIn = (name: string) => { session = { owner: name, ghii: name + '@node-1' }; for (const fn of heard.login ?? []) fn(); };
const openWorkspace = (wsId: string) => {
    recalled[session.owner] = { orgId: 'o', wsId };
    for (const fn of windowHeard['aimeat-workspace-change'] ?? []) fn({ detail: { app: 'crm', orgId: 'o', wsId } });
};
const settle = async () => { for (let i = 0; i < 200; i++) await Promise.resolve(); };

async function items(): Promise<any> {
    const g = globalThis as any;
    const name = { name: { type: 'text', label: 'Name' } };
    const block = { app: 'crm', what: 'x', usedFor: 'y', kinds: {
        item: { label: 'Item', store: 'team', why: 'x', title: 'name', fields: name },
        loan: { label: 'Loan', store: 'team', why: 'x', title: 'name', fields: { ...name, item: { type: 'ref', to: 'item', label: 'Item' } } },
    } };
    g.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
    g.document = { querySelector: () => null, getElementById: (id: string) => (id === 'aimeat-model' ? { textContent: JSON.stringify(block) } : null), addEventListener() {}, documentElement: { lang: 'en', getAttribute: () => 'en' } };
    g.location = { origin: 'https://node.test', href: 'https://node.test/', protocol: 'https:', pathname: '/', search: '', hash: '' };
    g.window = {
        AIMEAT: {
            auth: { getSession: () => session, getLang: () => 'en', on: (e: string, fn: () => void) => (heard[e] ??= []).push(fn), off() {} },
            organism: {
                recall: async () => recalled[session.owner] ?? null,
                read: async (_o: string, ws: string, o: { spaces: string[] }) => {
                    if (slow && o.spaces.includes('loan')) await slow;
                    return { spaces: o.spaces.map((namespace) => ({ namespace, items: Object.entries(spaces[ws]![namespace] ?? {}).map(([id, value]) => ({ id, latest: { ...value, _version: 1 } })) })) };
                },
                deleteRecords: async (_o: string, ws: string, ns: string, ids: string[]) => { for (const id of ids) { removed.push(session.owner + ' ' + ws + '/' + id); delete spaces[ws]![ns]![id]; } return {}; },
            },
        },
        __AIMEAT_SDK_CFG__: { nodeId: 'node-1', baseUrl: 'https://node.test', defaultLocale: 'en' }, dispatchEvent() {}, location: g.location,
        addEventListener: (e: string, fn: (ev: any) => void) => { (windowHeard[e] ??= []).push(fn); },
    };
    // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
    await import('../../src/static/sdk-libs/data/index.js');
    const item = g.window.AIMEAT.data.model().item;
    await item.load();
    return item;
}
/** Delete the item, and let something happen while the loans are read. */
const removeDuring = async (item: any, during: () => void) => {
    let go: () => void = () => {};
    slow = new Promise<void>((r) => { go = r; });
    const how = item.removeUnused(item.get('hall')).then((r: any) => (r ? 'deleted ' + r.name : 'nothing'), (e: any) => e.code);
    await settle();
    slow = null;
    during();
    await settle();
    go();
    return how;
};

beforeEach(() => {
    vi.resetModules();
    heard = {}; windowHeard = {}; removed = []; slow = null;
    session = { owner: 'alice', ghii: 'alice@node-1' };
    recalled = { alice: { orgId: 'o', wsId: 'north' }, bob: { orgId: 'o', wsId: 'south' } };
    // An app may give a record an id of its own, so two workspaces have one under the same id.
    spaces = { north: { item: { hall: { name: 'Hall of the north' } } }, south: { item: { hall: { name: 'Hall of the south' } } } };
});

describe('a deletion that first reads what points at the record', () => {
    it.each([['another workspace is opened', () => openWorkspace('south')], ['another person signs in', () => signIn('bob')]])('deletes nothing when %s meanwhile', async (_when, during) => {
        const item = await items();
        expect(await removeDuring(item, during)).toBe('RECORD_CHANGED');
        expect(removed).toEqual([]);
        expect(item.items().map((r: any) => r.name)).toEqual(['Hall of the south']);
    });

    it.each([['the session is renewed', () => signIn('alice')], ['the same workspace is announced again', () => openWorkspace('north')], ['nothing happens', () => {}]])('deletes the record that was meant when %s', async (_when, during) => {
        const item = await items();
        expect(await removeDuring(item, during)).toBe('deleted Hall of the north');
        expect(removed).toEqual(['alice north/hall']);
        expect(item.items()).toEqual([]);
    });

    it('still refuses a record that another one uses', async () => {
        spaces.north!.loan = { l1: { name: 'June', item: 'hall' } };
        const item = await items();
        expect(await removeDuring(item, () => signIn('alice'))).toBe('INVALID_RECORD');
        expect(removed).toEqual([]);
    });
});

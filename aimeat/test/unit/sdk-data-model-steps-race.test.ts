/**
 * @file test/unit/sdk-data-model-steps-race.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A step of a choice is taken by one: of two people who press "Take" at the same moment, the
 *   second is refused and the record keeps the first one's name. And "me" in a person field is the one who
 *   takes the step on the page (an agent's: app-model-tools-shared-id.test.ts).
 * @version-history
 *   v1.1.0 — 2026-12-28 — A step that leaves the state as it is, from the app's code and from the kit's button.
 *   v1.0.0 — 2026-12-28 — Initial (wish-uusi-sovellus-ei-julkaistu-ilman-tietomallia-ja-tietomalli-n).
 */
import { describe, it, expect, beforeEach } from 'vitest';

let team: Record<string, any>;
let versions: Record<string, number>;

const KINDS = {
    task: {
        label: 'Task', store: 'team', title: 'name', why: 'Everybody sees what is being done',
        fields: {
            name: { type: 'text', label: 'Task' }, note: { type: 'text', label: 'Note' }, maker: { type: 'person', label: 'Maker', readonly: true },
            state: {
                type: 'choice', label: 'State', readonly: true, default: 'free', options: { free: 'Free', taken: 'In progress', done: 'Done' },
                moves: [{ id: 'take', label: 'Take', from: 'free', to: 'taken', set: { maker: 'me' } }, { id: 'finish', label: 'Finish', from: 'taken', to: 'done' },
                    { id: 'reserve', label: 'Reserve', from: 'free', to: 'free', set: { maker: 'me' }, when: { maker: false } }],
            },
        },
    },
};

async function person(owner: string): Promise<any> {
    const { vi } = await import('vitest');
    vi.resetModules();
    const g = globalThis as any;
    const session = { owner, ghii: `${owner}@node-1`, jwt: 'j', fetch: async () => ({ ok: true, data: { items: [] } }) };
    g.document = { querySelector: () => null, getElementById: (id: string) => (id === 'aimeat-model' ? { textContent: JSON.stringify({ app: 'tasks', what: 'x', usedFor: 'y', kinds: KINDS }) } : null), addEventListener() {}, documentElement: { lang: 'en', getAttribute: () => 'en' } };
    g.location = { origin: 'https://node.test', href: 'https://node.test/', protocol: 'https:', pathname: '/', search: '', hash: '' };
    g.window = {
        AIMEAT: {
            auth: { getSession: () => session, getLang: () => 'en' },
            organism: {
                recall: async () => ({ orgId: 'o', wsId: 'w' }),
                read: async () => ({ spaces: [{ namespace: 'task', items: Object.entries(team).map(([id, v]) => ({ id, latest: { ...structuredClone(v), _version: versions[id] ?? 1 } })) }] }),
                publishRecords: async (_o: string, _w: string, _n: string, recs: any[], expected?: Record<string, number>) => ({ results: recs.map((r) => {
                    const at = r.id in team ? versions[r.id] ?? 1 : 0;
                    if (typeof expected?.[r.id] === 'number' && expected[r.id] !== at) return { instance: r.id, ok: false, code: 'VERSION_CONFLICT', violations: [] };
                    team[r.id] = structuredClone(r.value); versions[r.id] = at + 1;
                    return { instance: r.id, ok: true };
                }) }),
            },
        },
        __AIMEAT_SDK_CFG__: { nodeId: 'node-1', baseUrl: 'https://node.test' }, addEventListener() {}, dispatchEvent() {}, location: g.location,
    };
    // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
    await import('../../src/static/sdk-libs/data/index.js');
    const model = g.window.AIMEAT.data.model();
    const aimeat = g.window;
    // Two people in one process: each acts with their own page in place.
    const as = <T>(fn: () => T): T => { g.window = aimeat; return fn(); };
    await model.task.load();
    return { model, as };
}

describe('a step that two people take at the same moment', () => {
    beforeEach(() => { team = { a: { name: 'Book the hall', state: 'free' } }; versions = {}; });

    it('is the first one\'s, and the second is told and changes nothing', async () => {
        const alice = await person('alice');
        const bob = await person('bob');
        await alice.as(() => alice.model.task.save({ id: 'a', state: 'taken', maker: 'me' }));
        expect(team.a).toMatchObject({ state: 'taken', maker: 'alice' });
        await expect(bob.as(() => bob.model.task.save({ id: 'a', state: 'taken', maker: 'me' }))).rejects.toMatchObject({ code: 'STEP_TAKEN', field: 'state' });
        expect(team.a).toMatchObject({ state: 'taken', maker: 'alice' });
        // What stands now is on the second one's screen, so the button is gone there.
        expect(bob.model.task.get('a')).toMatchObject({ state: 'taken', maker: 'alice' });
        expect(bob.model.task.moves(bob.model.task.get('a')).map((m: any) => m.id)).toEqual(['finish']);
    });

    it('is one\'s also when it leaves the state as it is, from the app\'s own code and from the kit\'s button', async () => {
        // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
        const { boundActions } = await import('../../src/static/sdk-libs/atelier/model-bind.js');
        const press = (p: any) => p.as(() => boundActions(p.model.task, ['moves'], {}).find((x: any) => x.id === 'reserve').run(p.model.task.get('a')));
        const own = (p: any) => p.as(() => p.model.task.step('reserve', 'a'));
        for (const take of [press, own]) {
            team = { a: { name: 'Book the hall', state: 'free' } }; versions = {};
            const alice = await person('alice');
            const bob = await person('bob');
            await take(alice);
            await expect(take(bob)).rejects.toMatchObject({ code: 'STEP_TAKEN', field: 'state' });
            expect(team.a).toMatchObject({ state: 'free', maker: 'alice' });
            expect(JSON.stringify(team.a)).not.toContain('reserve');
        }
    });

    it('a change of another field still goes on the newest record', async () => {
        const alice = await person('alice');
        const bob = await person('bob');
        await alice.as(() => alice.model.task.save({ id: 'a', state: 'taken', maker: 'me' }));
        await bob.as(() => bob.model.task.save({ id: 'a', note: 'Ask for the price' }));
        expect(team.a).toMatchObject({ state: 'taken', maker: 'alice', note: 'Ask for the price' });
    });

    it('is not stopped by another person\'s change of another field', async () => {
        const alice = await person('alice');
        const bob = await person('bob');
        await alice.as(() => alice.model.task.save({ id: 'a', note: 'Ask for the price' }));
        await bob.as(() => bob.model.task.save({ id: 'a', state: 'taken', maker: 'me' }));
        expect(team.a).toMatchObject({ state: 'taken', maker: 'bob', note: 'Ask for the price' });
    });
});

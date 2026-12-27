/**
 * @file test/unit/component-address-pages.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two extensions, and two cortexes, with one short name on one node: the Extensions page and
 *   the two admin pages act on the row that was pressed. The real views are mounted (helpers/mini-dom.ts)
 *   over a small node that resolves a name as the server does on a management call (the caller's own first,
 *   then the plain record), so a call by the short name changes the wrong record here as it did there.
 *   FAILED BEFORE: opening one row opened both, the details of one stood under the other, and the
 *   operator's uninstall of bob's extension removed the operator's own.
 * @usage cd aimeat && pnpm exec vitest run test/unit/component-address-pages.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MiniNode, useMiniDom } from '../helpers/mini-dom.js';
import { nameFieldsOf } from '../../src/services/component-address/address.js';
// @ts-expect-error a browser module under public/ with no declaration file
import { h, options, render } from '../../public/lib/preact.mjs';

interface Held { stored: string; by: string; status: string; visibility: string }
type Kind = 'extensions' | 'cortex';
const ME = 'alice';
let held: Record<Kind, Held[]>;
let calls: string[];

/** The record an address names for ME on a management call: exact, then her own, then the plain one. */
const find = (kind: Kind, address: string): Held | undefined => {
    const exact = held[kind].find(r => nameFieldsOf({ name: r.stored, installedBy: r.by }).full_name === address);
    return exact ?? held[kind].find(r => r.stored === `${ME}/${address}`) ?? held[kind].find(r => r.stored === address);
};
const row = (kind: Kind, r: Held): Record<string, unknown> => {
    const names = nameFieldsOf({ name: r.stored, installedBy: r.by });
    return kind === 'extensions'
        ? { ...names, version: '1.0.0', description: `${kind} made by ${r.by}`, status: r.status, installedBy: r.by, installedAt: '2026-12-01T00:00:00Z', actionCount: 1, actions: [{ id: 'who', method: 'POST' }] }
        : { ...names, name: r.stored, version: '1.0.0', description: `${kind} made by ${r.by}`, status: r.status, installed_by: r.by, installed_at: '2026-12-01T00:00:00Z', visibility: r.visibility, component_types: ['lib'], used_by: { apps: 1, app_names: [`${r.by}/uses.html`] } };
};

/** The node's answers the pages read, and what their buttons do to it. */
function node(method: string, path: string): unknown {
    calls.push(`${method} ${path}`);
    const [bare = '', query = ''] = path.split('?');
    if (bare === '/v1/extensions') return { extensions: held.extensions.map(r => row('extensions', r)) };
    if (bare === '/v1/cortex') return { extensions: held.cortex.map(r => row('cortex', r)), total: held.cortex.length };
    if (bare === '/v1/schedules') return { extensions: held.extensions.map(r => ({ extensionName: r.stored, actionId: 'who', cron: '0 6 * * *', lastRunAt: '2026-12-02T00:00:00Z', lastRunResult: 'success' })) };
    if (bare === '/v1/dependencies') return { used_by: { apps: [{ owner: 'x', filename: `uses-${query.replace('=', '-')}` }], apps_total: 1 } };
    const [, , kind, name = '', rest] = bare.split('/') as [string, string, Kind, string, string?];
    if (!held[kind]) return {};
    const r = find(kind, decodeURIComponent(name));
    if (!r) throw Object.assign(new Error('not found'), { code: 'NOT_FOUND' });
    if (method === 'DELETE') { held[kind] = held[kind].filter(o => o !== r); return {}; }
    if (rest === 'activate' || rest === 'deactivate') { r.status = rest === 'activate' ? 'active' : 'inactive'; return {}; }
    if (rest === 'visibility') { r.visibility = r.visibility === 'public' ? 'private' : 'public'; return {}; }
    if (rest === 'unattended-reader') throw Object.assign(new Error('no'), { code: 'FORBIDDEN' });
    if (rest) return { ontologies: [] };
    // The detail's `name` is the short one for both kinds.
    const detail = { ...row(kind, r), name: nameFieldsOf({ name: r.stored, installedBy: r.by }).name, config: {}, versions: [], components: [{ type: 'lib', filename: 'v.js', api_surface: `api of ${r.by}` }], actions: [{ id: 'who', method: 'POST', description: `answers ${r.by}` }] };
    return kind === 'extensions' ? { extension: detail } : detail;
}
const answer = (method: string) => (path: string) => Promise.resolve().then(() => ({ ok: true, data: node(method, path) }));

const words = (k: string, v?: Record<string, unknown>): string => (v ? `${k} ${Object.values(v).join(' ')}` : k);
vi.mock('/js/i18n.js', () => ({
    t: (k: string, v?: Record<string, unknown>) => words(k, v), tOr: (_k: string, f: string) => f, tn: (k: string) => k, tEn: (k: string) => k,
    getLocale: () => 'en', onLocaleChange: () => () => {}, localText: (v: unknown) => v,
}));
vi.mock('/js/services/auth.js', () => ({ getSession: () => ({ jwt: 'x.e30.x', owner: 'alice' }), getNodeUrl: () => 'https://node.test' }));
vi.mock('/lib/live-updates.js', () => ({ onLiveUpdate: () => () => {} }));
vi.mock('/js/api.js', () => ({
    api: (path: string, o: { method?: string } = {}) => answer(o.method ?? 'GET')(path),
    apiGet: (p: string) => answer('GET')(p), apiPost: (p: string) => answer('POST')(p), apiPut: (p: string) => answer('PUT')(p),
    apiPatch: (p: string) => answer('PATCH')(p), apiDelete: (p: string) => answer('DELETE')(p), apiGetText: async () => '',
}));

const settings = options as { debounceRendering?: (run: () => void) => void };
let page: MiniNode;
const settle = async () => { await vi.advanceTimersByTimeAsync(300); };
const press = async (n: MiniNode | undefined, what: string) => { expect(n, what).toBeDefined(); n!.press(); await settle(); };
/** The smallest element that holds all these words and a button with `button`: a row of a list. */
const rowWith = (button: string, ...said: string[]): MiniNode | undefined =>
    page.all().filter(n => said.every(s => n.textContent.includes(s)) && n.find('button', button)).at(-1);
/** True when some element says exactly these words. */
const says = (text: string) => page.all().some(n => n.textContent.trim() === text);
const storedNames = (kind: Kind) => held[kind].map(r => r.stored).sort();

beforeEach(() => {
    vi.useFakeTimers();
    useMiniDom();
    vi.stubGlobal('requestAnimationFrame', (run: () => void) => setTimeout(run, 0));
    vi.stubGlobal('cancelAnimationFrame', clearTimeout);
    vi.stubGlobal('fetch', async () => { throw new Error('the page called fetch itself'); });
    settings.debounceRendering = run => { setTimeout(run, 0); };
    // bob holds the plain name; alice and carol hold theirs under their accounts.
    const three = (name: string): Held[] => [
        { stored: name, by: 'bob', status: 'active', visibility: 'public' },
        { stored: `alice/${name}`, by: 'alice', status: 'active', visibility: 'public' },
        { stored: `carol/${name}`, by: 'carol', status: 'active', visibility: 'public' },
    ];
    held = { extensions: three('notes'), cortex: three('board') };
    calls = [];
    page = new MiniNode('body');
});
afterEach(() => { render(null, page); delete settings.debounceRendering; vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('the helper every page uses', () => {
    it('names a record by its exact address, its stored name and what a person reads', async () => {
        // @ts-expect-error a browser module under public/ with no declaration file
        const a = await import('../../public/js/component-address.js');
        const [bob, alice, carol] = held.extensions.map(r => row('extensions', r));
        const lone = { ...nameFieldsOf({ name: 'lone', installedBy: 'bob' }) };
        const shared = a.sharedNames([bob, alice, carol, lone]);
        expect([bob, alice, lone].map(a.addressOf)).toEqual(['bob/notes', 'alice/notes', 'bob/lone']);
        expect([bob, alice, lone].map(a.storedNameOf)).toEqual(['notes', 'alice/notes', 'lone']);
        expect([...shared]).toEqual(['notes']);
        expect([bob, alice, lone].map(r => a.shownName(r, shared))).toEqual(['bob/notes', 'alice/notes', 'lone']);
        expect([bob, alice, lone].map(r => a.callName(r, shared))).toEqual(['bob/notes', 'alice/notes', 'lone']);
        // The only one of its name keeps the short one to read, and is called by the name it is stored under.
        expect(a.shownName(alice, a.sharedNames([alice, lone]))).toBe('notes');
        expect(a.callName(alice, a.sharedNames([alice, lone]))).toBe('alice/notes');
        // The cortex list answers the stored name as `name`: the short part is what is compared.
        expect([...a.sharedNames(held.cortex.map(r => row('cortex', r)))]).toEqual(['board']);
        // An older node's answer has the name alone.
        expect([a.addressOf({ name: 'x' }), a.storedNameOf({ name: 'x' })]).toEqual(['x', 'x']);
        expect(a.sharedNames(null).size).toBe(0);
    });

    it('finds what a link names: the exact address, else the person\'s own of that name, else any', async () => {
        // @ts-expect-error a browser module under public/ with no declaration file
        const { findByAddress } = await import('../../public/js/component-address.js');
        const list = held.extensions.map(r => row('extensions', r));
        const by = (id: string, me: string) => findByAddress(list, id, (e: { installedBy: string }) => e.installedBy === me)?.installedBy;
        expect([by('carol/notes', ME), by('notes', ME), by('notes', 'dave'), by('nothing', ME)]).toEqual(['carol', 'alice', 'bob', undefined]);
        expect(findByAddress(null, 'x', () => true)).toBeUndefined();
    });

    it('an extension\'s failed run is found by its stored name', async () => {
        // @ts-expect-error a browser module under public/ with no declaration file
        const { attentionOf } = await import('../../public/views/profile/extensions/frame.js');
        const [bob, alice] = held.extensions.map(r => row('extensions', r));
        const jobs = [{ extensionName: 'alice/notes', lastRunResult: 'error' }, { extensionName: 'notes', lastRunResult: 'success' }];
        expect([attentionOf(bob, jobs), attentionOf(alice, jobs)]).toEqual([null, 'runFailed']);
    });
});

describe('the Extensions page', () => {
    const mount = async () => {
        // @ts-expect-error a browser module under public/ with no declaration file
        const { default: Tab } = await import('../../public/views/profile/extensions-tab.js');
        render(h(Tab, { session: { owner: ME }, showToast: () => {} }), page);
        await settle();
    };
    /** The filter over a list, by its words; `last` for the cortexes', which come after. */
    const filter = async (label: string, last = false) => {
        const all = page.all().filter(n => n.localName === 'button' && n.textContent.trim().startsWith(label));
        await press(last ? all.at(-1) : all[0], label);
    };

    it('an opened row of another account shows that one\'s details, address and memory area, and the other row stays closed', async () => {
        await mount();
        await filter('extpage.facetOthers');
        await press(rowWith('extpage.open', 'extensions made by bob')?.find('button', 'extpage.open'), 'open bob\'s');
        expect(page.all().filter(n => n.localName === 'button' && n.textContent.trim() === 'extpage.close')).toHaveLength(1);
        expect(calls).toContain('GET /v1/extensions/bob%2Fnotes');
        const text = page.textContent;
        expect(text).toContain('answers bob');
        expect(text).toContain('POST https://node.test/v1/ext/bob%2Fnotes/who');
        expect(text).toContain('\'/v1/ext/bob%2Fnotes@1.0.0/who\'');
        expect(says('ext:notes')).toBe(true);
        expect(text).not.toMatch(/answers (alice|carol)/);
        await press(rowWith('extpage.open', 'extensions made by carol')?.find('button', 'extpage.open'), 'open carol\'s');
        expect(page.textContent).toContain('answers carol');
        expect(says('ext:carol/notes')).toBe(true);
        expect(page.textContent).not.toContain('answers bob');
    });

    it('her own row is switched off, asked about and removed as her own', async () => {
        await mount();
        await press(rowWith('extpage.deactivate', 'extensions made by alice')?.find('button', 'extpage.deactivate'), 'switch off');
        expect(held.extensions.map(r => [r.by, r.status])).toEqual([['bob', 'active'], ['alice', 'inactive'], ['carol', 'active']]);
        await press(rowWith('extpage.remove', 'extensions made by alice')?.find('button', 'extpage.remove'), 'remove');
        expect(calls).toContain('GET /v1/dependencies?extension=alice%2Fnotes');
        await press(page.find('button', 'extpage.removeExt'), 'yes');
        expect(calls).toContain('DELETE /v1/extensions/alice%2Fnotes');
        expect(storedNames('extensions')).toEqual(['carol/notes', 'notes']);
    });

    it('a cortex the same: the script tag names whose it is, and the remove takes her own', async () => {
        await mount();
        await filter('extpage.facetOthersPublic', true);
        await press(rowWith('extpage.open', 'cortex made by bob')?.find('button', 'extpage.open'), 'open bob\'s');
        expect(page.textContent).toContain('/v1/cortex/bob%2Fboard@1.0.0/libs/v.js');
        expect(page.textContent).toContain('api of bob');
        await filter('extpage.facetMine', true);
        await press(rowWith('extpage.makePrivate', 'cortex made by alice')?.find('button', 'extpage.makePrivate'), 'make private');
        expect(held.cortex.map(r => r.visibility)).toEqual(['public', 'private', 'public']);
        await press(rowWith('extpage.publish', 'cortex made by alice')?.find('button', 'extpage.remove'), 'remove');
        expect(calls).toContain('GET /v1/dependencies?cortex=alice%2Fboard');
        await press(page.find('button', 'extpage.removeCortex'), 'yes');
        expect(storedNames('cortex')).toEqual(['board', 'carol/board']);
    });
});

describe('the admin pages, for an operator who has one of the same name', () => {
    const mountExt = async () => {
        // @ts-expect-error a browser module under public/ with no declaration file
        const { default: Tab } = await import('../../public/views/admin/extensions-tab.js');
        const draw = () => render(h(Tab, { data: { extensions: node('GET', '/v1/extensions') }, reload: draw }), page);
        draw();
        await settle();
    };
    const O = 'admin.ext.';

    it('each extension of the shared name is told apart, and what is pressed is what changes', async () => {
        await mountExt();
        for (const name of ['alice/notes', 'bob/notes', 'carol/notes']) expect(page.textContent).toContain(name);
        await press(rowWith(`${O}open`, 'extensions made by bob')?.find('button', `${O}open`), 'open bob\'s');
        expect(page.all().filter(n => n.localName === 'button' && n.textContent.trim() === `${O}close`)).toHaveLength(1);
        expect(page.textContent).toContain('/v1/ext/bob%2Fnotes/who');
        expect(says('ext:notes')).toBe(true);
        await press(page.find('button', `${O}switchOff`), 'switch off');
        expect(held.extensions.map(r => [r.by, r.status])).toEqual([['bob', 'inactive'], ['alice', 'active'], ['carol', 'active']]);
        await press(page.find('button', `${O}uninstall`), 'uninstall');
        expect(page.textContent).toContain(`${O}uninstallAsk bob/notes`);
        await press(page.all().filter(n => n.localName === 'button').at(-1), 'yes');
        expect(storedNames('extensions')).toEqual(['alice/notes', 'carol/notes']);
    });

    it('a name only one extension has is shown short, as before', async () => {
        held.extensions = [{ stored: 'alice/notes', by: 'alice', status: 'active', visibility: 'public' }, { stored: 'lone', by: 'bob', status: 'active', visibility: 'public' }];
        await mountExt();
        expect(page.textContent).not.toMatch(/alice\/notes|bob\/lone/);
    });

    it('an open cortex is made private and removed by its own address', async () => {
        const C = 'admin.cortex.';
        // @ts-expect-error a browser module under public/ with no declaration file
        const { default: Tab } = await import('../../public/views/admin/cortex-tab.js');
        render(h(Tab, null), page);
        await settle();
        await press(rowWith(`${C}look`, 'bob/uses.html')?.find('button', `${C}look`), 'open bob\'s');
        expect(calls).toContain('GET /v1/cortex/bob%2Fboard');
        await press(page.find('button', `${C}detail.makePrivate`), 'make private');
        expect(held.cortex.map(r => r.visibility)).toEqual(['private', 'public', 'public']);
        await press(page.find('button', `${C}removeForGood`), 'remove');
        expect(page.textContent).toContain(`${C}dialog.removeTitle bob/board`);
        page.all().filter(n => n.localName === 'input').at(-1)!.write('bob/board');
        await settle();
        await press(page.all().filter(n => n.localName === 'button' && n.textContent.trim() === `${C}removeForGood`).at(-1), 'for good');
        expect(storedNames('cortex')).toEqual(['alice/board', 'carol/board']);
    });
});

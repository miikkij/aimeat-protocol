/**
 * @file test/unit/memory-edit-current-text.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Edit on the Memory page opens the record as it is, and never writes old text over new.
 *   The dialog took its text from the first read of the record and its version from the page's newest
 *   row, so the server's version check passed for a text that was no longer there: a second save, or a
 *   save after an agent's write, put the old text back. The real page is mounted (views/profile/
 *   memory-tab.js) against a small node that keeps one record and checks the version as
 *   PUT /v1/memory/{key} does; its own buttons are pressed. "+ New entry" is held to the same rule: it
 *   replaced a stored entry of the same name without a word. In an agent's view every change names that
 *   agent: with the same key at the owner, it changed the owner's record.
 * @usage cd aimeat && pnpm exec vitest run test/unit/memory-edit-current-text.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MiniNode, useMiniDom } from '../helpers/mini-dom.js';

const KEY = 'plans.summer';
interface Row { value: unknown; version: number; visibility: string; tags: string[] }
const node = vi.hoisted(() => ({ record: null as Row | null, refused: 0, created: [] as { key: string; agent?: string }[], changed: [] as string[], ctx: null as null | Record<string, (...args: unknown[]) => unknown> }));

vi.mock('/js/api.js', () => {
    const meta = () => (node.record ? [{ key: KEY, version: node.record.version, visibility: node.record.visibility, tags: node.record.tags, bytes: 5, updated_at: '2026-12-22T10:00:00Z' }] : []);
    const api = async (path: string, opts: { method?: string; body?: string } = {}) => {
        const url = new URL(path, 'http://localhost');
        if (opts.method === 'PUT' || opts.method === 'DELETE') node.changed.push(`${opts.method} ${url.searchParams.get('agent') ?? 'the owner'}`);
        if (opts.method === 'DELETE') { node.record = null; return { ok: true, data: { key: KEY, deleted: true } }; }
        if (opts.method === 'POST' && url.pathname === '/v1/memory') {
            const { key, expected_version: expected, agent, ...fields } = JSON.parse(opts.body!) as Row & { key: string; expected_version?: number; agent?: string };
            const held = key === KEY ? node.record : null;
            if (expected !== undefined && expected !== (held?.version ?? 0)) {
                const details = { currentVersion: held?.version ?? 0, expectedVersion: expected };
                throw Object.assign(new Error('Expected another version'), { code: 'VERSION_CONFLICT', status: 409, response: { error: { details } } });
            }
            node.created.push({ key, agent });
            if (key === KEY) node.record = { ...fields, tags: fields.tags ?? held?.tags ?? [], version: (held?.version ?? 0) + 1 };
            return { ok: true, data: { key } };
        }
        if (opts.method === 'PUT') {
            const { version, ...fields } = JSON.parse(opts.body!) as Row;
            if (version !== node.record!.version) {
                node.refused += 1;
                throw Object.assign(new Error('Expected another version'), { code: 'VERSION_CONFLICT', status: 409 });
            }
            node.record = { ...node.record!, ...fields, version: version + 1 };
            return { ok: true, data: { key: KEY, version: node.record.version } };
        }
        if (url.pathname === `/v1/memory/${KEY}`) return { ok: true, data: node.record ? { key: KEY, exists: true, ...node.record } : { key: KEY, exists: false, value: null } };
        if (url.pathname === '/v1/memory/search') return { ok: true, data: { results: meta().map(m => ({ ...m, value: node.record!.value })) } };
        if (url.pathname === '/v1/memory') return { ok: true, data: { items: meta(), total: meta().length } };
        if (url.pathname === '/v1/memory/tab') return { ok: true, data: { memory: { summary: { spaces: [], recent: meta() }, total: 1 } } };
        return { ok: true, data: {} };
    };
    return {
        api, apiGet: (path: string) => api(path), apiPost: () => api('/none'), apiPut: () => api('/none'), apiPatch: () => api('/none'),
        apiDelete: (path: string) => api(path, { method: 'DELETE' }), apiGetText: async () => '', hasDotSegment: () => false,
    };
});
vi.mock('/js/i18n.js', () => ({
    t: (key: string) => key, tn: (key: string) => key, tOr: (key: string) => key, tEn: (key: string) => key, tPrefix: () => ({}),
    getLocale: () => 'en', localText: (v: unknown) => String(v), onLocaleChange: () => () => undefined,
}));
vi.mock('/views/profile/memory-tab/cover.js', async (original) => {
    const cover = await original<{ renderMemoryView: (ctx: typeof node.ctx) => unknown }>();
    return { ...cover, renderMemoryView: (ctx: typeof node.ctx) => { node.ctx = ctx; return cover.renderMemoryView(ctx); } };
});

let page: MiniNode;
let win: MiniNode;
let close: () => void;
const said: string[] = [];
const settled = async (): Promise<void> => { for (let i = 0; i < 8; i += 1) await new Promise(done => { setTimeout(done, 5); }); };
const press = async (text: string, where: MiniNode = page): Promise<void> => {
    const button = where.find('button', text);
    if (!button) throw new Error(`no button "${text}" among: ${where.all().filter(n => n.localName === 'button').map(n => n.textContent.trim()).join(' | ')}`);
    button.press();
    await settled();
};
const dialog = (): MiniNode | undefined => page.find('dialog');
const text = (): string => dialog()!.find('textarea')!.value;
const edit = (): Promise<void> => press('profile.memory.editBtn');
const save = async (value: string): Promise<void> => {
    dialog()!.find('textarea')!.write(value);
    await settled();
    await press('profile.save', dialog());
};
/** An agent's write, and the event the node sends about it. */
const elsewhere = async (value: string, heard: boolean): Promise<void> => {
    node.record = { ...node.record!, value, version: node.record!.version + 1 };
    if (heard) { const live = { type: 'aimeat-live-update', detail: { domains: new Set(['memory']) } }; (win as unknown as { dispatch: (e: unknown) => void }).dispatch(live); }
    await settled();
};

beforeEach(async () => {
    win = useMiniDom().window;
    const heard = new Set<(e: unknown) => void>();
    Object.assign(win, {
        addEventListener: (type: string, fn: (e: unknown) => void) => { if (type === 'aimeat-live-update') heard.add(fn); },
        removeEventListener: (_type: string, fn: (e: unknown) => void) => { heard.delete(fn); },
        dispatch: (e: unknown) => { for (const fn of heard) fn(e); },
    });
    node.record = { value: 'first', version: 1, visibility: 'private', tags: [] };
    node.refused = 0;
    node.created.length = 0;
    node.changed.length = 0;
    said.length = 0;
    // @ts-expect-error a browser module under public/ with no declaration file
    const { h, render } = await import('../../public/lib/preact.mjs') as { h: (...a: unknown[]) => unknown; render: (v: unknown, at: MiniNode) => void };
    // @ts-expect-error a browser module under public/ with no declaration file
    const { default: MemoryTab } = await import('../../public/views/profile/memory-tab.js') as { default: unknown };
    page = new MiniNode('body');
    close = () => render(null, page);
    render(h(MemoryTab, { session: { owner: 'alice', jwt: 'token' }, showToast: (msg: string) => { said.push(msg); } }), page);
    await settled();
    node.ctx!.pickView!({ kind: 'record', key: KEY });
    await settled();
});
afterEach(() => { close(); vi.unstubAllGlobals(); });

describe('Edit on the Memory page', () => {
    it('opens the text just saved, and a second save builds on it', async () => {
        await edit();
        expect(text()).toBe('first');
        await save('second');
        expect(node.record).toMatchObject({ value: 'second', version: 2 });
        expect(dialog()).toBeUndefined();

        await edit();
        expect(text()).toBe('second');
        expect(page.textContent).toContain('second');   // the page shows the new text too
        await save(`${text()} and third`);
        expect(node.record).toMatchObject({ value: 'second and third', version: 3 });
    });

    it.each([['the page heard of', true], ['the page did not hear of', false]])('opens the text an agent wrote meanwhile, in a change %s', async (_name, heard) => {
        await elsewhere('from the agent', heard);
        await edit();
        expect(text()).toBe('from the agent');
        if (heard) expect(page.textContent).toContain('from the agent');
    });

    it('does not write over a change made while the dialog is open: it says so and keeps the typed text', async () => {
        await edit();
        await elsewhere('from the agent', true);
        await save('mine');
        expect(node.record).toMatchObject({ value: 'from the agent', version: 2 });
        expect(node.refused).toBe(1);
        expect(text()).toBe('mine');
        expect(dialog()!.textContent).toContain('Expected another version');   // no translations here, so the server's own words
    });

    it.each([
        ['its visibility changed', () => node.ctx!.handleQuickVis!({ key: KEY, version: 1, visibility: 'private' }, 'owner')],
        ['its tags changed', () => node.ctx!.handleUpdateMemoryTags!(KEY, ['a'], 1)],
        ['an import wrote it', async () => { node.record = { ...node.record!, value: 'imported', version: 5 }; node.ctx!.loadMemories!(); }],
    ])('opens the record as it is after %s', async (_name, change) => {
        await change();
        await settled();
        await edit();
        expect(text()).toBe(node.record!.value);
        await save('mine');
        expect(node.record!.value).toBe('mine');
        expect(node.refused).toBe(0);
    });

    it('opens nothing for a record that was deleted meanwhile, and says it', async () => {
        node.record = null;
        await edit();
        expect(dialog()).toBeUndefined();
        expect(said).toEqual(['profile.memory.gone']);
    });
});

describe('a change in the memory that is shown', () => {
    const BOT = 'bot#alice@node';
    const row = () => ({ key: KEY, version: node.record!.version, visibility: 'private' });
    const confirmed = async (): Promise<void> => { await settled(); const yes = dialog()!.all().filter(n => n.localName === 'button').at(-1)!; yes.press(); await settled(); };
    const acts: [string, string, () => Promise<void>][] = [
        ['a save', 'PUT', async () => { await edit(); await save('second'); }],
        ['a visibility', 'PUT', async () => { node.ctx!.handleQuickVis!(row(), 'owner'); await settled(); }],
        ['tags', 'PUT', async () => { node.ctx!.handleUpdateMemoryTags!(KEY, ['a'], 1); await settled(); }],
        ['a delete', 'DELETE', async () => { node.ctx!.handleDeleteMemory!(KEY); await confirmed(); }],
        ['a bulk visibility', 'PUT', async () => { node.ctx!.toggleSelected!(KEY); await settled(); node.ctx!.applyBulkVis!(); await settled(); }],
        ['a bulk delete', 'DELETE', async () => { node.ctx!.toggleSelected!(KEY); await settled(); node.ctx!.bulkDelete!(); await confirmed(); }],
    ];
    it.each(acts)('%s names the agent whose memory is shown, and nobody in the owner\'s own', async (_name, method, act) => {
        node.ctx!.pickView!({ kind: 'page', id: 'all' });   // the full list, which the bulk acts work on
        await settled();
        node.ctx!.pickView!({ kind: 'record', key: KEY });
        await settled();
        const before = { ...node.record! };
        await act();
        expect(node.changed).toEqual([`${method} the owner`]);

        node.record = before;
        node.changed.length = 0;
        node.ctx!.setSelectedAgent!(BOT);
        await settled();
        node.ctx!.pickView!({ kind: 'record', key: KEY });
        await settled();
        await act();
        expect(node.changed).toEqual([`${method} ${BOT}`]);
    });

    it('drops the ticked entries and the search results when another memory is picked', async () => {
        node.ctx!.runServerSearch!('first');
        await settled();
        node.record = null;   // the next memory holds nothing under this key
        node.ctx!.toggleSelected!(KEY);
        await settled();
        node.ctx!.setSelectedAgent!(BOT);
        await settled();
        expect((node.ctx as unknown as { selectedKeys: Set<string> }).selectedKeys.size).toBe(0);
        expect((node.ctx as unknown as { searchResults: unknown[] }).searchResults).toEqual([]);
    });
});

describe('"+ New entry" on the Memory page', () => {
    const open = async (): Promise<void> => { node.ctx!.pickView!({ kind: 'cover' }); node.ctx!.setShowMemForm!(true); await settled(); };
    const field = (label: string): MiniNode => page.find('input', undefined, n => n.getAttribute('placeholder') === label)!;
    const fill = async (key: string, value: string): Promise<void> => {
        field('profile.memory.keyPlaceholder').write(key);
        page.find('textarea')!.write(value);
        await settled();
        await press('profile.memory.saveBtn');
    };

    it('does not replace a stored entry of the same name: it asks, and keeps the typed text', async () => {
        await open();
        await fill(KEY, 'typed');
        expect(node.record).toMatchObject({ value: 'first', version: 1 });
        expect(page.textContent).toContain('profile.memory.exists.title');
        expect(page.find('textarea')!.value).toBe('typed');

        await press('profile.memory.exists.open');
        expect(text()).toBe('first');
        expect(page.find('textarea')!.value).toBe('typed');   // the form is still under the dialog
    });

    it('replaces it when the person says so, and asks again when it changed meanwhile', async () => {
        await open();
        await fill(KEY, 'typed');
        await elsewhere('from the agent', false);
        await press('profile.memory.exists.replace');
        expect(node.record).toMatchObject({ value: 'from the agent', version: 2 });
        await press('profile.memory.exists.replace');
        expect(node.record).toMatchObject({ value: 'typed', version: 3 });
        expect(page.find('button', 'profile.memory.saveBtn')).toBeUndefined();   // stored: the form is closed
    });

    it('stores a new name at once, and the question goes when the name changes', async () => {
        await open();
        await fill(KEY, 'typed');
        field('profile.memory.keyPlaceholder').write('plans.winter');
        await settled();
        expect(page.textContent).not.toContain('profile.memory.exists.title');
        await press('profile.memory.saveBtn');
        expect(node.created).toEqual([{ key: 'plans.winter', agent: undefined }]);
        expect(said).toEqual(['profile.memory.saved']);
    });

    it('stores it in the memory that is shown: an agent\'s, when an agent is picked', async () => {
        node.ctx!.setSelectedAgent!('bot#alice@node');
        await settled();
        await open();
        await fill('plans.winter', 'typed');
        expect(node.created).toEqual([{ key: 'plans.winter', agent: 'bot#alice@node' }]);
    });
});

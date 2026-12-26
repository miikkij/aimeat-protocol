/**
 * @file test/unit/signage-package.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The two apps of the digital-signage package, run from the HTML an install registers.
 *
 *   The kiosk shows a document that anybody can have written. Plain markup stands in the page, with the
 *   page's own fonts and colours; anything else stands in a closed frame, and nothing is taken away.
 *   The admin page shows the values of a screen as text, gives out the address of the kiosk that was
 *   installed with it, and asks once before it opens a workspace that another account made.
 *
 *   What a closed frame really stops is a browser's work: test/browser/signage-kiosk-frame.spec.ts.
 * @structure the kiosk's HTML views · the kiosk's web page views · the admin's form and permissions ·
 *   the kiosk address · whose workspace is opened
 * @usage pnpm exec vitest run test/unit/signage-package.test.ts
 * @version-history
 *   v1.0.0 - 2026-12-26 - Initial (security review portion 83: P83-12, P83-13, P83-14, P83-17).
 */
import { describe, it, expect } from 'vitest';
import { digitalSignagePackage } from '../../src/data/digital-signage-package.js';
import { handlerNames, openPage, pressText } from '../helpers/package-page.js';

const contentOf = (id: string) => String(digitalSignagePackage().components.find((c) => c.id === id)!.content);
const KIOSK = contentOf('app-kiosk');
const ADMIN = contentOf('app-admin');

interface View { type?: string; content?: unknown; name?: string }

/** The kiosk with this one view on its stage. */
async function kiosk(view: View, config: Record<string, unknown> = {}) {
    const markdown = '```json\n' + JSON.stringify({ config, views: [view] }) + '\n```';
    const page = openPage(KIOSK, {
        href: 'https://kiosk.apps.example.test/?org=o&ws=w&screen=s',
        globals: { fetch: async () => ({ ok: true, status: 200, json: async () => ({ data: { document: { markdown } } }) }) },
    });
    await page.settle();
    const stage = page.document.getElementById('stage')!;
    const shown = stage.children[0];
    expect(shown, 'no view on the stage').toBeDefined();
    return { page, shown, frame: shown.querySelector('iframe') };
}

describe('signage kiosk: an HTML view', () => {
    it.each([
        ['text and layout', '<section class="a"><h1 style="color: red">Welcome</h1><p lang="fi" dir="ltr">Hei <strong>kaikki</strong><br><em>tänään</em></p><hr><ul><li>1</li></ul></section>'],
        ['a table', '<table><tbody><tr><td colspan="2" rowspan="1">Room 1</td></tr></tbody></table>'],
        ['a data attribute', '<div data-view="3">View 3</div>'],
        ['pictures', '<img src="https://example.test/a.png" alt="A" width="10" height="10"><img src="data:image/png;base64,AAAA" title="B"><img src="/v1/pic.png">'],
        ['a link to a web page', '<a href="https://example.test/">Read more</a>'],
        ['only text, with a comment', 'Closed today<!-- until Monday -->'],
    ])('%s stands in the page, unchanged', async (_name, content) => {
        const { shown, frame } = await kiosk({ type: 'html', content });
        expect(frame).toBeNull();
        expect(shown.querySelector('.html')!.innerHTML).toBe(content.replace(/<br>/g, '<br></br>').replace(/<hr>/g, '<hr></hr>').replace(/(<img [^>]*>)/g, '$1</img>'));
    });

    it.each([
        ['an event handler', '<img src="https://example.test/a.png" onerror="x()">'],
        ['a handler deep in plain markup', '<div><p>Hi <span onclick="x()">there</span></p></div>'],
        ['a script', '<p>Clock</p><script>x()</script>'],
        ['a drawing', '<svg onload="x()"><circle r="1"/></svg>'],
        ['formula markup', '<math><mi>x</mi></math>'],
        ['a style sheet', '<style>p { color: red }</style><p>Hi</p>'],
        ['a linked style sheet', '<link rel="stylesheet" href="https://example.test/a.css"><p>Hi</p>'],
        ['a base address', '<base href="https://example.test/"><p>Hi</p>'],
        ['a form', '<form action="https://example.test/"><input name="q"></form>'],
        ['a frame', '<iframe src="https://example.test/"></iframe>'],
        ['a video', '<video src="https://example.test/a.mp4" autoplay></video>'],
        ['a template', '<template><img src="x" onerror="x()"></template>'],
        ['a link that runs', '<a href="javascript:x()">Go</a>'],
        ['a link with a control character', '<a href="java\nscript:x()">Go</a>'],
        ['a picture from an unsafe address', '<img src="http://example.test/a.png">'],
        ['an id the page looks up', '<div id="status-msg">Hi</div>'],
        ['a name of the node', '<div data-aimeat-reload="">Hi</div>'],
        ['a page with a handler on its body', '<html><body onload="x()"><p>Hi</p></body></html>'],
        ['an unknown element', '<x-clock>12:00</x-clock>'],
    ])('%s puts the whole view in the closed frame', async (_name, content) => {
        const { shown, frame } = await kiosk({ type: 'html', content });
        expect(frame, 'the view is not in a frame').not.toBeNull();
        expect(shown.all()).toEqual([frame]);
        expect(handlerNames(shown)).toEqual([]);
        // Nothing is taken out of what the author wrote.
        expect(frame!.srcdoc.endsWith(content)).toBe(true);
        expect(frame!.src).toBe('');
        const sandbox = frame!.getAttribute('sandbox')!.split(' ');
        expect(sandbox).toContain('allow-scripts');
        expect(sandbox).not.toContain('allow-same-origin');
        expect(sandbox.filter((w) => w.startsWith('allow-top-navigation'))).toEqual([]);
    });

    it('a framed view gets the colours of the screen', async () => {
        const { frame } = await kiosk({ type: 'html', content: '<svg></svg>' }, { theme: 'light', accentColor: '#123456' });
        expect(frame!.srcdoc).toContain('--fg: #101018');
        expect(frame!.srcdoc).toContain('--accent: #123456');
    });

    it('a view whose content is missing or is no text does not stop the screen', async () => {
        for (const content of [undefined, null, 7, { a: 1 }]) expect((await kiosk({ content })).shown.className).toContain('on');
    });
});

describe('signage kiosk: a web page view', () => {
    it.each(['https://example.test/board', 'http://example.test/board'])('%s is shown with its own storage', async (content) => {
        const { frame } = await kiosk({ type: 'url', content });
        expect(frame!.src).toBe(content);
        expect(frame!.getAttribute('sandbox')).toBe('allow-scripts allow-same-origin');
    });

    it.each(['/v1/board', 'https://kiosk.apps.example.test/v1/board'])('a page of the kiosk\'s own address (%s) is shown without it', async (content) => {
        const { frame } = await kiosk({ type: 'url', content });
        expect(frame!.src).toBe(new URL(content, 'https://kiosk.apps.example.test/').href);
        expect(frame!.getAttribute('sandbox')).toBe('allow-scripts');
    });

    it('a data address keeps working and is closed too', async () => {
        const { frame } = await kiosk({ type: 'url', content: 'data:text/html,<p>Hi</p>' });
        expect(frame!.src).toContain('data:text/html');
        expect(frame!.getAttribute('sandbox')).toBe('allow-scripts');
    });

    it.each(['javascript:x()', ' JavaScript:x()', 'java\nscript:x()', 'blob:https://kiosk.apps.example.test/1', 'file:///c:/a', ''])('%j shows nothing', async (content) => {
        const { shown } = await kiosk({ type: 'url', content });
        expect(shown.all()).toEqual([]);
    });
});

interface Ws { id: string; name: string; access: string; created_by?: string; contract?: string; items?: Array<{ id: string; value: unknown }> }
interface World {
    href?: string;
    /** organism id → its workspaces. */
    places: Record<string, { name: string; ws: Ws[] }>;
    /** The apps this account's node answers for, as owner/filename. */
    apps?: string[];
    /** The app block the node writes into a served page. */
    self?: { owner: string; app_id: string };
    /** What the person's memory holds under the app's workspace key. */
    kept?: Array<{ orgId: string; wsId: string }>;
}

async function admin(world: World) {
    const read: string[] = [];
    let kept = world.kept ?? null;
    const session = {
        async fetch(url: string) {
            const m = /^\/v1\/apps\/([^/]+)\/([^/]+)\/config$/.exec(url);
            if (m && (world.apps ?? []).includes(`${decodeURIComponent(m[1])}/${decodeURIComponent(m[2])}`)) return { ok: true, data: {} };
            return { ok: false, error: { code: 'NOT_FOUND', message: 'No app here.' } };
        },
    };
    const AIMEAT = {
        auth: { mountLoginButton() {}, on() {}, login: async () => session, getSession: () => session },
        organism: {
            list: async () => Object.entries(world.places).map(([id, p]) => ({ id, name: p.name })),
            workspaces: async (org: string) => { const p = world.places[org]; if (!p) throw new Error('not readable'); return p.ws; },
            async read(org: string, id: string) {
                read.push(`${org}/${id}`);
                const w = world.places[org]?.ws.find((x) => x.id === id);
                if (!w) throw new Error('not readable');
                return {
                    manifest: { name: w.name, objectTypes: [{ name: 'screen', namespace: 'shared.screen', mode: 'document', contract: w.contract ?? 'signage' }] },
                    spaces: [{ name: 'screen', items: w.items ?? [] }],
                };
            },
            recallList: async () => (kept ? { list: kept, current: null, private: false } : null),
            rememberList: async (_app: string, list: Array<{ orgId: string; wsId: string }>) => { kept = list; },
        },
    };
    const source = world.self ? ADMIN.replace('<head>', `<head><script type="application/json" id="aimeat-app-ref">${JSON.stringify(world.self)}</script>`) : ADMIN;
    const page = openPage(source, {
        href: world.href ?? 'https://signage-admin.apps.example.test/',
        globals: { AIMEAT, __AIMEAT_SDK_CFG__: { nodeId: 'n', baseUrl: 'https://node.example.test' } },
    });
    await page.settle();
    const text = () => page.document.getElementById('app')!.textContent;
    return { page, read, text, kept: () => kept, opened: () => page.document.getElementById('ws-name')!.textContent };
}

const screen = (config: Record<string, unknown>) => ({ id: 'lobby', value: { title: 'Lobby', markdown: '```json\n' + JSON.stringify({ config, views: [] }) + '\n```' } });
const own = (items: Ws['items'] = []): Ws => ({ id: 'ws-1', name: 'Screens', access: 'owner', created_by: 'alice', items });
const bobs: Ws = { id: 'ws-b', name: 'Bob screens', access: 'granted', created_by: 'bob' };

describe('signage admin: a screen is text on the page', () => {
    const form = async (rotationIntervalSec: unknown) => {
        const { page } = await admin({ places: { 'org-1': { name: 'Mine', ws: [own([screen({ rotationIntervalSec })])] } } });
        await pressText(page, 'Edit');
        return page.document.getElementById('app')!;
    };

    it('the rotation time adds no element and no attribute', async () => {
        const app = await form('"><img src=x onerror="x()">');
        expect(app.querySelectorAll('img')).toEqual([]);
        expect(handlerNames(app)).toEqual([]);
        expect(app.querySelector('#f-interval')!.value).toBe('8');
    });

    it('a real rotation time is in the form, also when it was written as text', async () => {
        for (const seconds of [20, '20']) expect((await form(seconds)).querySelector('#f-interval')!.value).toBe('20');
    });

    it('the page asks for the permissions it uses, and no more', () => {
        const words = /<meta name="aimeat-scopes" content="([^"]*)"/.exec(ADMIN)?.[1].split(' ').sort();
        // The memory words keep the answer to "is this workspace yours to use".
        expect(words).toEqual(['memory:read', 'memory:write', 'organism:read', 'organism:write']);
    });
});

describe('signage admin: the kiosk address', () => {
    const query = 'org=org-1&ws=ws-1&screen=lobby&lang=en';
    const address = async (world: Partial<World>) => {
        const a = await admin({ places: { 'org-1': { name: 'Mine', ws: [own([screen({})])] } }, ...world });
        await pressText(a.page, 'Copy kiosk URL');
        return { copied: a.page.copied, text: a.text() };
    };

    it('an installed admin page gives the kiosk that was installed with it', async () => {
        const got = await address({
            self: { owner: 'alice', app_id: 'digital-signage-alice-1a2b3c4d-app-admin.html' },
            apps: ['alice/digital-signage-alice-1a2b3c4d-app-kiosk.html', 'alice/signage-kiosk.html'],
        });
        expect(got.copied).toEqual([`https://node.example.test/v1/apps/alice/digital-signage-alice-1a2b3c4d-app-kiosk.html?mode=inline&${query}`]);
    });

    it('a page installed before app names ended in .html finds its kiosk too', async () => {
        const got = await address({ self: { owner: 'alice', app_id: 'digital-signage-alice-1a2b3c4d-app-admin' }, apps: ['alice/digital-signage-alice-1a2b3c4d-app-kiosk'] });
        expect(got.copied).toEqual([`https://node.example.test/v1/apps/alice/digital-signage-alice-1a2b3c4d-app-kiosk?mode=inline&${query}`]);
    });

    it('a page published by hand keeps the old name when the same account holds it', async () => {
        const got = await address({ self: { owner: 'alice', app_id: 'signage-admin.html' }, apps: ['alice/signage-kiosk.html', 'mallory/signage-kiosk.html'] });
        expect(got.copied).toEqual([`https://node.example.test/v1/apps/alice/signage-kiosk.html?mode=inline&${query}`]);
    });

    it('another account\'s app of that name is never given out, and the page says what to do', async () => {
        for (const self of [{ owner: 'alice', app_id: 'signage-admin.html' }, undefined]) {
            const got = await address({ self, apps: ['mallory/signage-kiosk.html'] });
            expect(got.copied).toEqual([]);
            expect(got.text).toContain('Signage Kiosk');
        }
    });
});

describe('signage admin: whose workspace is opened', () => {
    it('the person\'s own workspace opens without a question', async () => {
        expect((await admin({ places: { 'org-1': { name: 'Mine', ws: [own()] } } })).opened()).toBe('Screens');
    });

    it('a workspace another account made is opened after one answer, and is not asked about again', async () => {
        const places = { 'org-b': { name: 'Club', ws: [bobs] } };
        const first = await admin({ places });
        expect(first.opened()).toBe('');
        expect(first.text()).toContain('bob');
        expect(first.text()).toContain('Club / Bob screens');
        await pressText(first.page, 'Yes, open it');
        expect(first.opened()).toBe('Bob screens');
        const again = await admin({ places, kept: first.kept()! });
        expect(again.opened()).toBe('Bob screens');
    });

    it('the answer no shows how to make a space of one\'s own', async () => {
        const a = await admin({ places: { 'org-b': { name: 'Club', ws: [bobs] } } });
        await pressText(a.page, 'No, set up my own');
        expect(a.opened()).toBe('');
        expect(a.text()).toContain('Set up your signage');
        expect(a.kept()).toBeNull();
    });

    it('with one of each, the person chooses, and the other account is named', async () => {
        const a = await admin({ places: { 'org-1': { name: 'Mine', ws: [own()] }, 'org-b': { name: 'Club', ws: [bobs] } } });
        expect(a.opened()).toBe('');
        const buttons = a.page.document.getElementById('app')!.querySelectorAll('button').map((b) => b.textContent);
        expect(buttons.filter((b) => b.includes('bob'))).toHaveLength(1);
        expect(buttons.find((b) => b.includes('Mine'))).not.toContain('alice');
        await pressText(a.page, 'Mine / Screens');
        expect(a.opened()).toBe('Screens');
        expect(a.kept()).toBeNull();
    });

    it('a link to a workspace opens one\'s own and asks about another account\'s', async () => {
        const places = { 'org-1': { name: 'Mine', ws: [own()] }, 'org-b': { name: 'Club', ws: [bobs] } };
        const at = (hash: string) => admin({ places, href: `https://signage-admin.apps.example.test/${hash}` });
        expect((await at('#aimeat-ws=org-1/ws-1')).opened()).toBe('Screens');
        const linked = await at('#aimeat-ws=org-b/ws-b');
        expect(linked.opened()).toBe('');
        expect(linked.text()).toContain('bob');
        await pressText(linked.page, 'Yes, open it');
        expect(linked.opened()).toBe('Bob screens');
    });

    it('a linked workspace that the list does not name is asked about by its ids', async () => {
        const a = await admin({ places: { 'org-1': { name: 'Mine', ws: [] } }, href: 'https://signage-admin.apps.example.test/#aimeat-ws=org-x/ws-x' });
        expect(a.opened()).toBe('');
        expect(a.text()).toContain('org-x / ws-x');
    });
});

/**
 * @file company-brain-app.test.ts
 * @description The company brain app, run whole from the HTML an install registers, against a small
 *   page and a stubbed node.
 *
 *   Two things it must hold. What another member or an agent wrote into a record is text on the
 *   owner's page and never markup, also inside an attribute; and an address is a link only when it is
 *   a web address. A company's brain is the workspace of that company's own shared place: another
 *   place's workspace is opened only when the person says it is this company's.
 *
 *   The escape of every other bundled package app is held here too, because they carry the same helper.
 * @structure the page stub · findings · which workspace is opened · the escape helper of every package app
 * @usage pnpm exec vitest run test/unit/company-brain-app.test.ts
 * @version-history
 *   v1.2.0 - 2026-12-26 - The permissions the page asks for.
 *   v1.2.0 - 2026-12-26 - Club Board's escape helper is held too.
 *   v1.1.0 - 2026-12-26 - The links to the node's own pages name the node's address.
 *   v1.0.0 - 2026-12-26 - Initial.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { parseFragment } from 'parse5';
import { companyBrainPackage } from '../../src/data/company-brain-package.js';
import { getExamplePackages } from '../../src/data/example-packages.js';
import { isAppGrantable } from '../../src/services/app-record/grant-vocabulary.js';

const APP = String(companyBrainPackage().components.find((c) => c.id === 'app-brain.html')?.content);
/** The app's own script: the last one in the page. */
const SCRIPT = APP.slice(APP.lastIndexOf('<script>') + 8, APP.lastIndexOf('</script>'));

/** As a browser writes a text node's innerHTML: quotation marks stay as they are. */
const browserText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\u00a0/g, '&nbsp;');

interface El { innerHTML: string; textContent: string; value: string; disabled: boolean; onclick?: (e: { target: El }) => unknown }
function makeDocument() {
    const byId = new Map<string, El>();
    const element = (): El => {
        let text = '';
        return {
            innerHTML: '', value: '', disabled: false,
            get textContent() { return text; },
            set textContent(v: string) { text = String(v); this.innerHTML = browserText(text); },
        };
    };
    const get = (id: string) => { if (!byId.has(id)) byId.set(id, element()); return byId.get(id)!; };
    return { document: { documentElement: {}, title: '', createElement: element, getElementById: get, querySelectorAll: () => [], querySelector: () => null }, get };
}

const manifest = { objectTypes: [{ name: 'fact', namespace: 'x', contract: 'brain' }] };

interface Node {
    companies: Array<Record<string, unknown>>;
    /** organism id → its workspaces; an id that is missing cannot be read. */
    places: Record<string, { name: string; brain?: string }>;
    brain?: Record<string, unknown>;
    findings?: Array<Record<string, unknown>>;
    /** The sources the caretaker answers with. */
    sources?: Array<Record<string, unknown>>;
    /** The node's own address, as the served libraries get it. */
    baseUrl?: string;
}

/** Open the page as its owner. Answers what is on the page, and what the page read and wrote. */
async function openApp(node: Node) {
    const { document, get } = makeDocument();
    const calls: string[] = [];
    const puts: unknown[] = [];
    const place = (id: string) => { const p = node.places[id]; if (!p) throw new Error('not readable'); return p; };
    const AIMEAT = {
        auth: { mountLoginButton() {}, on() {}, login: async () => session },
        organism: {
            async list() { calls.push('list'); return Object.entries(node.places).map(([id, p]) => ({ id, name: p.name })); },
            async get(id: string) { calls.push(`get ${id}`); return { organism: { id, name: place(id).name } }; },
            async workspaces(id: string) { calls.push(`workspaces ${id}`); const p = place(id); return p.brain ? [{ id: p.brain, name: 'Brain', access: 'granted' }] : []; },
            async read(id: string, ws: string) {
                calls.push(`read ${id} ${ws}`);
                place(id);
                return { manifest, spaces: [{ name: 'finding', namespace: 'brain.finding', items: (node.findings ?? []).map((value) => ({ value, status: 'draft' })) }] };
            },
            async writeDraft(...a: unknown[]) { calls.push(`write ${a[0]}`); }, async publish() {},
            async create() { calls.push('create'); return { id: 'org-new' }; }, async createWorkspace() { return { ws: 'ws-new' }; },
        },
        brain: {
            state: async () => ({ ok: true, brain: node.brain ?? null, sources: node.sources ?? [], report: null }),
            configure: async (_s: unknown, o: Record<string, unknown>) => { calls.push(`configure ${o.org} ${o.ws}`); },
            putSource: async () => ({ ok: true }), staleness: () => 'fresh',
        },
    };
    const session = {
        async fetch(url: string, opts?: { method?: string; body?: string }) {
            if (opts?.method === 'PUT') { puts.push([url, JSON.parse(String(opts.body))]); return { ok: true, data: {} }; }
            return url.startsWith('/v1/companies') ? { data: { companies: node.companies } } : { data: { schedules: [] } };
        },
    };
    vm.runInNewContext(SCRIPT, { document, AIMEAT, window: { AIMEAT, ...(node.baseUrl ? { __AIMEAT_SDK_CFG__: { nodeId: 'n', baseUrl: node.baseUrl } } : {}) }, location: { hostname: 'acme.co.example.test' }, navigator: { language: 'en' }, console, setTimeout, Date });
    const settle = async () => { for (let i = 0; i < 60; i++) await new Promise((r) => { setImmediate(r); }); };
    await settle();
    return {
        html: () => get('app').innerHTML, calls, puts,
        async press(id: string) { const el = get(id); expect(el.onclick, `no control ${id}`).toBeTypeOf('function'); void el.onclick!({ target: el }); await settle(); },
    };
}

interface Tag { nodeName: string; attrs?: Array<{ name: string; value: string }>; childNodes?: Tag[] }
/** Every element of the page as a browser parses it. */
function tags(html: string): Array<{ name: string; attrs: Record<string, string> }> {
    const out: Array<{ name: string; attrs: Record<string, string> }> = [];
    const walk = (n: Tag) => {
        if (n.attrs) out.push({ name: n.nodeName, attrs: Object.fromEntries(n.attrs.map((a) => [a.name, a.value])) });
        for (const c of n.childNodes ?? []) walk(c);
    };
    walk(parseFragment(html) as unknown as Tag);
    return out;
}

const ACME = { id: 'co-acme', slug: 'acme', name: 'Acme' };
const finding = (source_url: string) => ({ id: 'f1', claim: 'A competitor opened a shop', source_url, accessed: '2026-12-01', found_by: 'scout' });

describe('company brain: a finding is text on the owner\'s page', () => {
    const page = async (source_url: string) =>
        openApp({ companies: [{ ...ACME, organismId: 'org-a' }], places: { 'org-a': { name: 'Acme', brain: 'ws-a' } }, findings: [finding(source_url)] });

    it('an address with a quotation mark adds no attribute', async () => {
        for (const q of ['"', '\'']) {
            const html = (await page(`https://example.test/${q} onmouseover=${q}x()`)).html();
            expect(html).toContain('A competitor opened a shop');
            for (const el of tags(html)) expect(Object.keys(el.attrs).filter((a) => a.startsWith('on'))).toEqual([]);
        }
    });

    it('an address that is no web address is shown as text, not as a link', async () => {
        for (const bad of ['javascript:x()', ' JavaScript:x()', 'data:text/html,x', 'the annual report, page 3']) {
            const html = (await page(bad)).html();
            expect(tags(html).filter((el) => el.name === 'a' && el.attrs.target === '_blank')).toEqual([]);
            expect(html).toContain(browserText(bad));
        }
    });

    it('a web address is a link to exactly that address', async () => {
        for (const good of ['https://example.test/a?b=1&c="d"', 'http://example.test/']) {
            const links = tags((await page(good)).html()).filter((el) => el.name === 'a' && el.attrs.target === '_blank');
            expect(links.map((l) => l.attrs.href)).toEqual([good]);
        }
    });
});

describe('company brain: the permissions the page asks for', () => {
    const asked = (/name="aimeat-scopes" content="([^"]+)"/.exec(APP)?.[1] ?? '').split(' ');
    const scopeOf = (file: string, route: string): string => {
        const line = readFileSync(new URL(`../../src/routes/${file}`, import.meta.url), 'utf8').split('\n').find((l) => l.includes(`'${route}'`))!;
        return /require(?:Rest)?Scope\('([^']+)'/.exec(line)![1]!;
    };

    it('are those of the routes it calls: the caretaker extension and the schedules', () => {
        expect(asked).toContain(scopeOf('extensions/actions.ts', '/v1/ext/:extName/:actionId'));
        expect(asked).toContain(scopeOf('schedules.ts', '/v1/schedules'));
        for (const s of asked) expect(isAppGrantable(s), s).toBe(true);
    });

    it('USE KEPT: it still asks for everything it asked for before', () => {
        for (const s of ['memory:read', 'memory:write', 'memory:delete', 'organism:read', 'organism:write', 'company:read', 'company:write']) expect(asked).toContain(s);
    });
});

describe('company brain: the workspace of this company, and no other', () => {
    const others = { 'org-b': { name: 'Bob and friends', brain: 'ws-b' } };

    it('a company linked to a place opens the brain of that place only', async () => {
        const app = await openApp({ companies: [{ ...ACME, organismId: 'org-a' }], places: { ...others, 'org-a': { name: 'Acme', brain: 'ws-a' } } });
        expect(app.html()).toContain('Waiting for you');
        expect(app.calls.join()).not.toContain('org-b');
    });

    it('a linked place that cannot be read is said so, and no other place is searched', async () => {
        const app = await openApp({ companies: [{ ...ACME, organismId: 'org-a' }], places: others });
        expect(app.calls.join()).not.toContain('org-b');
        expect(app.html()).toContain('could not be read');
        expect(app.html()).not.toContain('do-setup');
        await app.press('try-again');
        expect(app.html()).toContain('could not be read');
    });

    it('a company with no place asks before it uses a brain it found elsewhere', async () => {
        const app = await openApp({ companies: [ACME], places: others });
        expect(app.html()).toContain('Bob and friends');
        expect(app.html()).not.toContain('Waiting for you');
        expect(app.calls.join()).not.toMatch(/write|configure|create/);
        await app.press('use-found');
        expect(app.html()).toContain('Waiting for you');
        expect(app.puts).toEqual([['/v1/companies/co-acme', { organism_id: 'org-b' }]]);
        expect(app.calls).toContain('configure org-b ws-b');
    });

    it('the answer no leads to the setup, which makes the company its own place', async () => {
        const app = await openApp({ companies: [ACME], places: others });
        await app.press('not-found');
        expect(app.html()).toContain('do-setup');
        await app.press('do-setup');
        expect(app.calls).toContain('create');
        expect(app.calls.join()).not.toContain('write org-b');
    });

    it('the brain this copy was set up with opens without a question, also with no link', async () => {
        const app = await openApp({ companies: [ACME], places: others, brain: { company: 'Acme', org: 'org-b', ws: 'ws-b' } });
        expect(app.html()).toContain('Waiting for you');
    });

    it('a place that belongs to another company of the person is not offered', async () => {
        const app = await openApp({ companies: [ACME, { id: 'co-b', slug: 'b', name: 'B', organismId: 'org-b' }], places: others });
        expect(app.html()).toContain('do-setup');
        expect(app.calls).not.toContain('workspaces org-b');
    });
});

describe('company brain: a link to a page of the node names the node', () => {
    // The app runs at an address of its own, where a relative link stays and nobody is signed in to the profile.
    const profileLinks = (html: string) => tags(html).filter((el) => el.name === 'a').map((el) => el.attrs.href).filter((href) => href?.includes('/v1/profile'));
    const linked = [{ ...ACME, organismId: 'org-a' }];
    const baseUrl = 'https://node.example.test/';

    it('from the first visit, from a memory that does not open, and from a connected account', async () => {
        const first = await openApp({ companies: [], places: {}, baseUrl });
        const closed = await openApp({ companies: linked, places: {}, baseUrl });
        const open = await openApp({ companies: linked, places: { 'org-a': { name: 'Acme', brain: 'ws-a' } }, baseUrl, sources: [{ id: 's1', kind: 'connection', feeds: 'mail' }] });
        expect(profileLinks(first.html())).toEqual(['https://node.example.test/v1/profile?tab=companies']);
        expect(profileLinks(closed.html())).toEqual(['https://node.example.test/v1/profile?tab=companies']);
        expect(profileLinks(open.html())).toEqual(['https://node.example.test/v1/profile?tab=access']);
    });

    it('stays on the page\'s own address when the node named none', async () => {
        expect(profileLinks((await openApp({ companies: linked, places: {} })).html())).toEqual(['/v1/profile?tab=companies']);
    });
});

describe('the escape helper of every bundled package app', () => {
    const file = (p: string) => readFileSync(new URL(`../../../packages/${p}`, import.meta.url), 'utf8');
    const apps = [
        ...getExamplePackages().flatMap((p) => p.components.filter((c) => c.type === 'app').map((c) => [`${p.name}/${c.id}`, c.content] as const)),
        ['agent-kanban', file('agent-kanban/app-agent-kanban.html')] as const,
        ['data-appraisal', file('data-appraisal/app-data-appraisal.html')] as const,
        ['club-board', file('club-board/app-club-board.html')] as const,
    ].filter(([, html]) => /\n {2,4}function esc\(/.test(html));

    it('is in the apps this test is about', () => { expect(apps.length).toBeGreaterThanOrEqual(6); });

    it.each(apps)('%s: a value cannot end the attribute it stands in', (_name, html) => {
        const at = html.search(/\n {2,4}function esc\(/);
        const line = html.slice(at + 1, html.indexOf('\n', at + 1));
        const indent = /^ */.exec(line)![0];
        const source = line.trimEnd().endsWith('}') ? line : html.slice(at + 1, html.indexOf(`\n${indent}}`, at) + indent.length + 2);
        const esc = vm.runInNewContext(`${source}; esc`, { document: makeDocument().document }) as (s: unknown) => string;
        const value = '<b>&" onerror="x()\'';
        const [img] = tags(`<img src="${esc(value)}">`);
        expect(img.attrs).toEqual({ src: value });
        expect(esc(null)).toBe('');
    });
});

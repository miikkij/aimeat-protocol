/**
 * @file test/unit/company-brain-workspace.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which brain of a shared place the company brain app opens. Any member of the place can make
 *   a workspace with the brain contract, so the order that the node lists them in decides nothing: the one
 *   this copy was set up with, then one the person has said yes to, then the person's own. One that another
 *   account made opens after a yes, which is asked once and names the account.
 *
 *   A company that is linked to no place is in company-brain-app.test.ts.
 * @structure the node stub · own brain · another account's brain · a brain that does not open · no linked place
 * @usage pnpm exec vitest run test/unit/company-brain-workspace.test.ts
 * @version-history
 *   v1.0.0 - 2026-12-26 - Initial (security review portion 83: P83-18).
 */
import { describe, it, expect } from 'vitest';
import { companyBrainPackage } from '../../src/data/company-brain-package.js';
import { openPage } from '../helpers/package-page.js';

const PAGE = String(companyBrainPackage().components.find((c) => c.id === 'app-brain.html')!.content);

interface Ws { id: string; name: string; access: string; created_by?: string; closed?: boolean }
interface World {
    linked?: boolean;
    ws: Ws[];
    /** What the caretaker was set up with. */
    brain?: { company: string; org: string; ws: string };
    kept?: Array<{ orgId: string; wsId: string }>;
    language?: string;
}

async function brainApp(world: World) {
    let kept = world.kept ?? null;
    const calls: string[] = [];
    const session = {
        async fetch(url: string, opts?: { method?: string }) {
            if (opts?.method === 'PUT') calls.push('link');
            const company = { id: 'co-acme', slug: 'acme', name: 'Acme', ...(world.linked === false ? {} : { organismId: 'org-a' }) };
            return url.startsWith('/v1/companies') ? { ok: true, data: { companies: [company] } } : { ok: true, data: { schedules: [] } };
        },
    };
    const AIMEAT = {
        auth: { mountLoginButton() {}, on() {}, login: async () => session },
        organism: {
            list: async () => [{ id: 'org-a', name: 'Acme office' }],
            workspaces: async () => world.ws,
            async read(_org: string, id: string) {
                const w = world.ws.find((x) => x.id === id);
                if (!w || w.closed) throw new Error('not readable');
                calls.push(`read ${id}`);
                return { manifest: { objectTypes: [{ name: 'fact', namespace: 'brain.fact', contract: 'brain' }] }, spaces: [] };
            },
            recallList: async () => (kept ? { list: kept, current: null, private: false } : null),
            rememberList: async (_app: string, list: Array<{ orgId: string; wsId: string }>) => { kept = list; },
            writeDraft: async () => null, publish: async () => null,
            create: async () => { calls.push('create'); return { id: 'org-new' }; },
            createWorkspace: async (org: string) => { calls.push(`make in ${org}`); return { ws: 'ws-new' }; },
        },
        brain: {
            state: async () => ({ ok: true, brain: world.brain ?? null, sources: [], report: null }),
            configure: async (_s: unknown, o: Record<string, unknown>) => { calls.push(`configure ${o.org} ${o.ws}`); },
            putSource: async () => ({ ok: true }), staleness: () => 'fresh',
        },
    };
    const page = openPage(PAGE, {
        href: 'https://acme.co.example.test/',
        globals: { AIMEAT, ...(world.language ? { navigator: { language: world.language } } : {}) },
    });
    await page.settle();
    const text = () => page.document.getElementById('app')!.textContent;
    return {
        calls, text, kept: () => kept,
        /** The brain that is open: the workspace read last, when the page shows a brain. */
        opened: () => (text().includes('Waiting for you') ? calls.filter((c) => c.startsWith('read ')).at(-1)!.slice(5) : null),
        async press(id: string) {
            const button = page.document.getElementById(id);
            if (!button?.onclick) throw new Error(`no button ${id} on the page: ${text()}`);
            void button.onclick({ target: button, preventDefault() {} });
            await page.settle();
        },
    };
}

const own: Ws = { id: 'ws-own', name: 'Acme brain', access: 'owner', created_by: 'alice' };
const bobs: Ws = { id: 'ws-bob', name: 'Bob memory', access: 'granted', created_by: 'bob' };
const carols: Ws = { id: 'ws-carol', name: 'Carol memory', access: 'granted', created_by: 'carol' };

describe('company brain: which brain of the linked place is opened', () => {
    it('the person\'s own opens at once, also when another account\'s is listed first', async () => {
        const app = await brainApp({ ws: [bobs, own] });
        expect(app.opened()).toBe('ws-own');
        expect(app.calls.join()).not.toContain('configure');
    });

    it('the one this copy was set up with opens at once, whoever made it', async () => {
        const app = await brainApp({ ws: [own, bobs], brain: { company: 'Acme', org: 'org-a', ws: 'ws-bob' } });
        expect(app.opened()).toBe('ws-bob');
    });

    it('the setup record of another company, or of a brain that is gone, decides nothing', async () => {
        expect((await brainApp({ ws: [own, bobs], brain: { company: 'Other', org: 'org-a', ws: 'ws-bob' } })).opened()).toBe('ws-own');
        expect((await brainApp({ ws: [own, bobs], brain: { company: 'Acme', org: 'org-a', ws: 'ws-gone' } })).opened()).toBe('ws-own');
    });

    it('one that another account made is asked about, with the name of its maker', async () => {
        const app = await brainApp({ ws: [bobs] });
        expect(app.opened()).toBeNull();
        expect(app.text()).toContain('Bob memory');
        expect(app.text()).toContain('was made by bob');
        expect(app.calls.join()).not.toMatch(/configure|create|make|link/);
        await app.press('ws-yes');
        expect(app.opened()).toBe('ws-bob');
        expect(app.calls).toContain('configure org-a ws-bob');
        expect(app.kept()).toEqual([{ orgId: 'org-a', wsId: 'ws-bob' }]);
    });

    it('is asked once', async () => {
        expect((await brainApp({ ws: [carols, bobs], kept: [{ orgId: 'org-a', wsId: 'ws-bob' }] })).opened()).toBe('ws-bob');
    });

    it('a no goes on to the next one, and then to the setup in the same place', async () => {
        const app = await brainApp({ ws: [bobs, carols] });
        await app.press('ws-no');
        expect(app.text()).toContain('was made by carol');
        await app.press('ws-no');
        await app.press('do-setup');
        expect(app.calls).toContain('make in org-a');
        expect(app.calls).not.toContain('create');
        expect(app.kept()).toBeNull();
    });

    it('an own brain that does not open is said so, and another account\'s is not offered instead', async () => {
        const app = await brainApp({ ws: [bobs, { ...own, closed: true }] });
        expect(app.text()).toContain('could not be read');
    });

    it('another account\'s workspace that does not open does not stand in the way of a brain', async () => {
        const app = await brainApp({ ws: [{ ...carols, closed: true }, bobs] });
        expect(app.text()).toContain('was made by bob');
    });

    it('asks in Finnish and in Spanish too', async () => {
        expect((await brainApp({ ws: [bobs], language: 'fi' })).text()).toContain('on tehnyt bob');
        expect((await brainApp({ ws: [bobs], language: 'es' })).text()).toContain('la creó bob');
    });
});

describe('company brain: a brain found while the company has no linked place', () => {
    it('the question names the account that made it, and the person\'s own is offered first', async () => {
        expect((await brainApp({ linked: false, ws: [bobs] })).text()).toContain('It was made by bob.');
        const app = await brainApp({ linked: false, ws: [bobs, own] });
        expect(app.text()).not.toContain('bob');
        await app.press('use-found');
        expect(app.calls).toContain('configure org-a ws-own');
    });

    it('a yes is remembered, so the question is not asked again when the setup record could not be stored', async () => {
        const app = await brainApp({ linked: false, ws: [bobs] });
        await app.press('use-found');
        expect(app.opened()).toBe('ws-bob');
        expect(app.kept()).toEqual([{ orgId: 'org-a', wsId: 'ws-bob' }]);
    });
});

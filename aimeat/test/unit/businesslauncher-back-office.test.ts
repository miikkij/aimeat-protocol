/**
 * @file test/unit/businesslauncher-back-office.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whose shop the back office of the BUSINESSLAUNCHER package opens. The page finds its
 *   workspace by the contract in the manifest, and any member of an organism can make one with that
 *   contract. A shop of the signed-in account opens at once; one that another account made opens after a
 *   yes, which is asked once, and the page names the account that made it.
 * @structure the node stub · own shop · another account's shop · several shops · an address that names a shop
 * @usage pnpm exec vitest run test/unit/businesslauncher-back-office.test.ts
 * @version-history
 *   v1.0.0 - 2026-12-26 - Initial (security review portion 83: P83-17).
 */
import { describe, it, expect } from 'vitest';
import { businesslauncherPackage } from '../../src/data/businesslauncher-package.js';
import { openPage, pressText } from '../helpers/package-page.js';

const PAGE = String(businesslauncherPackage().components.find((c) => c.id === 'app-back-office.html')!.content);

interface Ws { id: string; name: string; access: string; created_by?: string }
interface World {
    hash?: string;
    language?: string;
    places: Record<string, { name: string; ws: Ws[] }>;
    kept?: Array<{ orgId: string; wsId: string }>;
}

async function backOffice(world: World) {
    let kept = world.kept ?? null;
    const session = { fetch: async () => ({ ok: true, data: {} }) };
    const AIMEAT = {
        auth: { mountLoginButton() {}, on() {}, login: async () => session },
        organism: {
            list: async () => Object.entries(world.places).map(([id, p]) => ({ id, name: p.name })),
            workspaces: async (org: string) => { const p = world.places[org]; if (!p) throw new Error('not readable'); return p.ws; },
            async read(org: string, id: string) {
                const w = world.places[org]?.ws.find((x) => x.id === id);
                if (!w) throw new Error('not readable');
                return { manifest: { name: w.name, objectTypes: [{ name: 'catalog', namespace: 'shop.catalog', contract: 'shop' }] }, spaces: [] };
            },
            recallList: async () => (kept ? { list: kept, current: null, private: false } : null),
            rememberList: async (_app: string, list: Array<{ orgId: string; wsId: string }>) => { kept = list; },
        },
        shop: { shop: async () => null, catalog: async () => null, pages: async () => null, availability: async () => null },
    };
    const page = openPage(PAGE, {
        href: `https://back-office.apps.example.test/${world.hash ?? ''}`,
        globals: { AIMEAT, ...(world.language ? { navigator: { language: world.language } } : {}) },
    });
    await page.settle();
    return {
        page, kept: () => kept,
        text: () => page.document.getElementById('app')!.textContent,
        /** The name in the page's bar: empty until a shop is open. */
        opened: () => page.document.getElementById('ws-name')!.textContent,
    };
}

const own: Ws = { id: 'ws-1', name: 'Shop', access: 'owner', created_by: 'alice' };
const bobs: Ws = { id: 'ws-b', name: 'Bob shop', access: 'granted', created_by: 'bob' };
const place = (...ws: Ws[]) => ({ 'org-1': { name: 'Friends', ws } });

describe('back office: whose shop is opened', () => {
    it('the shop of the signed-in account opens at once', async () => {
        const app = await backOffice({ places: place(own) });
        expect(app.opened()).toBe('Shop');
        expect(app.text()).toContain('What is left');
    });

    it('with no shop the setup is shown', async () => {
        const app = await backOffice({ places: place() });
        expect(app.text()).toContain('One step before the shop can hold anything');
    });

    it('a shop that another account made is asked about, with the name of its maker', async () => {
        const app = await backOffice({ places: place(bobs) });
        expect(app.opened()).toBe('');
        expect(app.text()).toContain('Friends / Bob shop');
        expect(app.text()).toContain('was made by bob');
        await pressText(app.page, 'Yes, open it');
        expect(app.opened()).toBe('Bob shop (made by bob)');
        expect(app.kept()).toEqual([{ orgId: 'org-1', wsId: 'ws-b' }]);
    });

    it('is asked once: the next visit opens it and still names the maker', async () => {
        const app = await backOffice({ places: place(bobs), kept: [{ orgId: 'org-1', wsId: 'ws-b' }] });
        expect(app.opened()).toBe('Bob shop (made by bob)');
    });

    it('a no leads to the setup, and nothing is remembered', async () => {
        const app = await backOffice({ places: place(bobs) });
        await pressText(app.page, 'No, set up my own');
        expect(app.text()).toContain('One step before the shop can hold anything');
        expect(app.kept()).toBeNull();
    });

    it('of several shops the person chooses, and the list names the other maker', async () => {
        const app = await backOffice({ places: place(own, bobs) });
        expect(app.text()).toContain('Which shop?');
        const names = app.page.document.querySelectorAll('[data-pick]').map((b) => b.textContent);
        expect(names).toEqual(['Friends / Shop', 'Friends / Bob shop (made by bob)']);
        await pressText(app.page, 'Bob shop');
        expect(app.opened()).toBe('Bob shop (made by bob)');
        expect(app.kept()).toEqual([{ orgId: 'org-1', wsId: 'ws-b' }]);
    });

    it('an address that names a shop follows the same rule', async () => {
        const mine = await backOffice({ places: place(own, bobs), hash: '#aimeat-ws=org-1/ws-1' });
        expect(mine.opened()).toBe('Shop');
        const other = await backOffice({ places: place(own, bobs), hash: '#aimeat-ws=org-1/ws-b' });
        expect(other.opened()).toBe('');
        expect(other.text()).toContain('was made by bob');
        await pressText(other.page, 'No, set up my own');
        expect(other.opened()).toBe('Shop');
    });

    it('asks in Finnish and in Spanish too', async () => {
        const fi = await backOffice({ places: place(bobs), language: 'fi-FI' });
        expect(fi.text()).toContain('Kyllä, avaa se');
        expect(fi.text()).toContain('on tehnyt bob');
        const es = await backOffice({ places: place(bobs), language: 'es' });
        expect(es.text()).toContain('Sí, abrirla');
        expect(es.text()).toContain('la creó bob');
    });
});

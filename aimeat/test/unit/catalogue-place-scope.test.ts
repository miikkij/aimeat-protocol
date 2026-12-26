/**
 * @file test/unit/catalogue-place-scope.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The app catalogue's seller answers and pictures, on real SQLite storage with the
 *   seller and the repository replaced (security review portion 29):
 *   - F-1ca0da9140: a seller's offers answer sets only the packages this node asked it about.
 *   - F-0f6d442735: pressing Buy many times keeps a bounded number of open purchases, newest first,
 *     and each person's own newest stays finishable.
 *   - F-3e097f08ec: a private entry's picture answers only with its picture key, the 404 of an unknown
 *     entry otherwise; a public entry's picture needs no key.
 *   - F-3dd10b9487: misses of one picture at the same moment share one fetch.
 * @usage cd aimeat && pnpm exec vitest run test/unit/catalogue-place-scope.test.ts
 * @version-history
 *   2026-12-21 — Initial (security review portion 29).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';
import { createStorage } from '../../src/storage/storage-factory.js';

const sellerAnswers: Array<(path: string, body: Record<string, unknown>) => unknown> = [];
vi.mock('../../src/services/packages/sale/package-sale-client.js', () => ({
    saleRequest: vi.fn(async (_deps: unknown, req: { path: string; body: Record<string, unknown> }) => {
        const answer = sellerAnswers[0]!(req.path, req.body);
        return { ok: true, status: 200, body: { data: answer } };
    }),
}));

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);
const catalogue = { public: [] as unknown[], private: [] as unknown[] };
vi.mock('../../src/services/packages/catalogue/default-repository.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../src/services/packages/catalogue/default-repository.js')>();
    return {
        ...actual,
        fetchCatalogue: vi.fn(async () => ({ ok: true, repository: { url: 'https://repo.example', nodeId: 'repo-node', publicKey: 'k' }, entries: catalogue.public })),
        fetchPrivateListing: vi.fn(async () => ({ ok: true, entries: catalogue.private })),
    };
});

// Read through the modules, so the suite loads on the code before the fix too and fails at its assertions.
const place = await import('../../src/services/packages/catalogue/internal/place-buy.js');
const { placeOffers, openBuy, placeBuyOf, forgetPlaceOffers } = place;
const { cataloguePicture, forgetPictures } = await import('../../src/services/packages/catalogue/catalogue-pictures.js');
const repository = await import('../../src/services/packages/catalogue/default-repository.js');

type TestStorage = Storage & { close(): void | Promise<void> };
const config = { nodeId: 'test-node', baseUrl: 'http://localhost:40050', federationTimeoutMs: 1000 } as unknown as AimeatConfig;
let storage: TestStorage;
const deps = () => ({ storage, config, peers: new Map() });

beforeEach(async () => {
    storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as TestStorage;
    await storage.setNodeKey('cHVibGljLWtleS1mb3ItdGVzdHM=', 'cHJpdmF0ZS1rZXktZm9yLXRlc3Rz');
    sellerAnswers.length = 0;
    forgetPlaceOffers();
    forgetPictures();
});
afterEach(async () => { await storage.close(); });

const entry = (group: string, seller: string) => ({ group_id: group, sellers: [{ node_id: seller, url: `https://${seller}.example` }] }) as never;

describe('F-1ca0da9140: a seller answers for its own packages only', () => {
    it('a row for a package another seller sells is left out; the seller\'s own row stays', async () => {
        if (!(await storage.getNodeKey())?.publicKey) return expect.fail('the node key was not set');
        sellerAnswers.push((_path, body) => {
            const asked = body.group_ids as string[];
            // seller-a answers for its own group and, falsely, for seller-b's.
            return asked.includes('shop::alice') ? { offers: [{ group_id: 'shop::alice', price: 5 }, { group_id: 'notes::bob', price: 0, held: { updates_until: '2099-01-01' } }] } : { offers: [{ group_id: 'notes::bob', price: 9 }] };
        });
        // seller-b is asked first, so seller-a's answer comes after it.
        const out = await placeOffers(deps(), 'repo-node', [entry('notes::bob', 'seller-b'), entry('shop::alice', 'seller-a')], { fresh: true });
        expect(out['shop::alice']).toMatchObject({ price: 5, seller_node: 'seller-a' });
        // Failed on the old code: seller-a's false row replaced or set seller-b's.
        expect(out['notes::bob']).toMatchObject({ price: 9, seller_node: 'seller-b' });
        expect(out['notes::bob']?.held).toBeUndefined();
    });
});

describe('F-0f6d442735: the open purchases of one package are bounded', () => {
    it('one person pressing Buy many times keeps their newest few, and another person\'s purchase stays', async () => {
        if (!(await storage.getNodeKey())?.publicKey) return expect.fail('the node key was not set');
        let n = 0;
        sellerAnswers.push(() => ({ purchase: `pp_${++n}`, url: 'https://seller.example/pay' }));
        const e = entry('shop::alice', 'seller-a');
        const bob = await openBuy(deps(), 'repo-node', e, { by: 'bob@test-node', act: 'buy', returnUrl: 'https://x.example' });
        expect(bob.ok).toBe(true);
        for (let i = 0; i < 30; i++) await openBuy(deps(), 'repo-node', e, { by: 'carol@test-node', act: 'buy', returnUrl: 'https://x.example' });
        const rec = await placeBuyOf(storage, 'shop::alice');
        const open = Object.entries(rec?.open ?? {});
        // Failed on the old code: 31 open purchases in one record within the day.
        expect(open.filter(([, o]) => o.by === 'carol@test-node')).toHaveLength(place.OPEN_PER_OPENER);
        expect(open.length).toBeLessThanOrEqual(place.OPEN_MAX);
        // Kept: bob's purchase is still there to finish, and carol's newest is the record's last press.
        expect(bob.ok && rec?.open?.[bob.purchase]?.by).toBe('bob@test-node');
        expect(rec?.purchase).toBe(`pp_${n}`);
        expect(rec?.open?.[`pp_${n}`]).toBeDefined();
    });
});

describe('F-3e097f08ec / F-3dd10b9487: the pictures of a private entry, and one fetch per address', () => {
    const shots = (src: string) => ({ catalog: { screenshots: [{ src, form: 'desktop' }] } });

    it('a private entry answers 404 without its key and the picture with it; a public one needs none', async () => {
        catalogue.public = [{ group_id: 'open::alice', ...shots('https://pics.example/open.png') }];
        catalogue.private = [{ group_id: 'secret::alice', visibility: 'private', ...shots('https://pics.example/secret.png') }];
        const fetcher = vi.fn(async () => new Response(PNG, { status: 200, headers: { 'content-type': 'image/png' } }));
        // As the open route asks (`keyed`: the caller may not see the private listing).
        const none = await cataloguePicture({ storage, config }, 'secret::alice', 0, { fetcher, keyed: true });
        // Failed on the old code: 200 with the picture, to a visitor who named the group.
        expect(none.ok).toBe(false);
        if (!none.ok) expect([none.status, none.code]).toEqual([404, 'NOT_FOUND']);
        const wrong = await cataloguePicture({ storage, config }, 'secret::alice', 0, { fetcher, keyed: true, key: 'f'.repeat(32) });
        expect(!wrong.ok && wrong.status).toBe(404);
        expect(fetcher).not.toHaveBeenCalled();
        const unknown = await cataloguePicture({ storage, config }, 'nothing::alice', 0, { fetcher, keyed: true });
        expect(!unknown.ok && [unknown.status, unknown.code]).toEqual([404, 'NOT_FOUND']);
        // Kept: the signed-in view's key opens it, and a public entry opens with none.
        const key = await repository.pictureKeyOf({ storage, config }, 'secret::alice');
        const withKey = await cataloguePicture({ storage, config }, 'secret::alice', 0, { fetcher, keyed: true, key });
        expect(withKey.ok && withKey.type).toBe('image/png');
        const open = await cataloguePicture({ storage, config }, 'open::alice', 0, { fetcher, keyed: true });
        expect(open.ok).toBe(true);
    });

    it('misses at the same moment share one fetch', async () => {
        catalogue.public = [{ group_id: 'open::alice', ...shots('https://pics.example/slow.png') }];
        let release!: () => void;
        const gate = new Promise<void>(r => { release = r; });
        const fetcher = vi.fn(async () => { await gate; return new Response(PNG, { status: 200, headers: { 'content-type': 'image/png' } }); });
        const all = Array.from({ length: 5 }, () => cataloguePicture({ storage, config }, 'open::alice', 0, { fetcher }));
        await new Promise(r => setTimeout(r, 20));
        release();
        const pics = await Promise.all(all);
        expect(pics.every(p => p.ok)).toBe(true);
        // Failed on the old code: five fetches, each holding its own copy.
        expect(fetcher).toHaveBeenCalledTimes(1);
    });
});

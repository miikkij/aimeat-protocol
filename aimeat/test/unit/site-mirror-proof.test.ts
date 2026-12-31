/**
 * @file test/unit/site-mirror-proof.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The layouts of the members' pages leave GET /v1/site/sync only for a mirror that proves
 *   which node it is: a request signed with the key this node holds for an active peer that may copy
 *   memory. Everything else in the feed is public and is answered to anyone, also when a proof fails, so
 *   a mirror never loses the portal over it.
 *
 *   USE KEPT: a mirror with no link, one on an older version and one with an older origin copy the public
 *   portal as before, and a mirror keeps the member pages it already has.
 * @usage cd aimeat && pnpm exec vitest run test/unit/site-mirror-proof.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-31 — Initial (Jouni, 2026-12-31; finding f-portion80-mirror-identity-open).
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { siteRouter } from '../../src/routes/site.js';
import { freeformKey, layoutKey, LAYOUT_KEY_PREFIX } from '../../src/services/surface-layout/keys.js';
import { SurfaceLayoutService } from '../../src/services/surface-layout/service.js';
import { SITE_OWNER_GAII } from '../../src/services/site-record/site-owner.js';
import { signRequestWithKey } from '../../src/services/signed-node-request.js';
import { getSiteSyncState } from '../../src/services/site/site-sync.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { SiteService, siteTemplateKey } from '../../src/services/site/site.js';
import type { PeerInfo } from '../../src/services/federation.js';
import type { Storage } from '../../src/storage/interface.js';
import { NODE_ID, provenanceUnitNode, type Answer, type ProvenanceUnitNode } from '../helpers/provenance-unit-node.js';
import { linkTo, MIRROR_ID, ORIGIN_URL, siteMirror, type SiteMirror } from '../helpers/site-mirror.js';

const HEADING = 'Shifts of the week';
const home = (heading = HEADING) => ({ v: 1 as const, blocks: [{ id: 'home.nameplate', key: 'home.nameplate' }, { id: 'home.feed', key: 'home.feed', titles: { en: heading } }] });
const FUTURE = '2100-01-01T00:00:00.000Z';

const peers = new Map<string, PeerInfo>();
let node: ProvenanceUnitNode;
let mirror: SiteMirror;
let layouts: SurfaceLayoutService;

beforeAll(async () => {
    node = await provenanceUnitNode((config, storage) => [siteRouter(config, storage, undefined, peers)]);
    layouts = new SurfaceLayoutService(node.config, node.storage);
    await layouts.write('portal', { v: 1, blocks: [{ id: 'portal.hero', key: 'portal.hero' }] }, 'alice', 'admin');
    await layouts.write('home', home(), 'alice', 'admin');
    await layouts.write('home-onboarding', home(), 'alice', 'admin');
    const at = new Date().toISOString();
    await node.storage.setMemory({ key: 'portal/about', ownerGaii: SITE_OWNER_GAII, value: 'About us', visibility: 'public', tags: ['site'], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
}, 60_000);
beforeEach(async () => { peers.clear(); mirror = await siteMirror(node, peers); });
afterEach(() => { vi.unstubAllGlobals(); });
afterAll(async () => { await node.close(); });

const keysOf = (a: Answer): string[] => (a.body.data.memory_keys as Array<{ key: string }>).map(k => k.key).sort();
const PUBLIC = ['portal/about', layoutKey('portal')].sort();
const ALL = [...PUBLIC, layoutKey('home'), layoutKey('home-onboarding')].sort();

/** The public feed, whole, and nothing of the members' pages in any part of the answer. */
function expectPublicOnly(a: Answer, code: string): void {
    expect(a.status).toBe(200);
    expect(keysOf(a)).toEqual(PUBLIC);
    expect(JSON.stringify(a.body)).not.toContain(HEADING);
    expect(a.body.data.member_pages).toMatchObject({ sent: false, code });
}

describe('GET /v1/site/sync', () => {
    it('gives a mirror that proves itself every layout', async () => {
        const feed = await mirror.feed();
        expect(feed.status).toBe(200);
        expect(keysOf(feed)).toEqual(ALL);
        expect(feed.body.data.member_pages).toEqual({ sent: true });
    });

    it('gives anyone else the public portal, whatever `since` says, and does not say whether a member layout exists', async () => {
        expectPublicOnly(await node.call('/v1/site/sync'), 'PROOF_REQUIRED');
        const later = await node.call(`/v1/site/sync?since=${FUTURE}`);
        expect(keysOf(later)).toEqual([]);
        expect(later.body.data.member_pages).toEqual((await node.call('/v1/site/sync')).body.data.member_pages);
    });

    it('keeps the layout of a page this version does not know with the members\' pages', async () => {
        const at = new Date().toISOString();
        const key = `${LAYOUT_KEY_PREFIX}team`;
        await node.storage.setMemory({ key, ownerGaii: SITE_OWNER_GAII, value: JSON.stringify(home()), visibility: 'owner', tags: ['site'], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
        try {
            expectPublicOnly(await node.call('/v1/site/sync'), 'PROOF_REQUIRED');
            expect(keysOf(await mirror.feed())).toContain(key);
        } finally {
            await node.storage.deleteMemory(SITE_OWNER_GAII, key);
        }
    });

    it('a proof is good for one request, for this node, for what it asked and for five minutes', async () => {
        const once = await mirror.signed();
        expect(keysOf(await node.call('/v1/site/sync?since=', { headers: once }))).toEqual(ALL);
        expectPublicOnly(await node.call('/v1/site/sync?since=', { headers: once }), 'REPLAYED');

        const fields = { purpose: 'site-mirror', since: '' };
        const elsewhere = await signRequestWithKey(mirror.keys.privateKey, MIRROR_ID, 'another-node', fields);
        expectPublicOnly(await node.call('/v1/site/sync?since=', { headers: elsewhere }), 'UNAUTHORIZED');

        const otherUse = await signRequestWithKey(mirror.keys.privateKey, MIRROR_ID, NODE_ID, { purpose: 'service-summary', since: '' });
        expectPublicOnly(await node.call('/v1/site/sync?since=', { headers: otherUse }), 'UNAUTHORIZED');

        const aged = { ...await mirror.signed(), 'x-timestamp': new Date(Date.now() - 6 * 60_000).toISOString() };
        expectPublicOnly(await node.call('/v1/site/sync?since=', { headers: aged }), 'STALE_TIMESTAMP');
    });

    it('a node id is no proof: another key, no signature and an unknown node get the public portal', async () => {
        const stranger = await generateKeyPair();
        const fields = { purpose: 'site-mirror', since: '' };
        const asMirror = await signRequestWithKey(stranger.privateKey, MIRROR_ID, NODE_ID, fields);
        expectPublicOnly(await node.call('/v1/site/sync?since=', { headers: asMirror }), 'UNAUTHORIZED');
        expectPublicOnly(await node.call('/v1/site/sync', { headers: { 'x-source-node': MIRROR_ID } }), 'UNAUTHORIZED');
        const itself = await signRequestWithKey(stranger.privateKey, 'aimeat-stranger', NODE_ID, fields);
        expectPublicOnly(await node.call('/v1/site/sync?since=', { headers: itself }), 'FORBIDDEN');
    });

    it('a link the operator stopped, or one that may not copy memory, gets the public portal', async () => {
        for (const status of ['suspended', 'pending', 'depeering']) {
            peers.set(MIRROR_ID, linkTo(MIRROR_ID, mirror.keys.publicKey, 'https://mirror.test', { status }));
            expectPublicOnly(await mirror.feed(), 'FORBIDDEN');
        }
        peers.set(MIRROR_ID, linkTo(MIRROR_ID, mirror.keys.publicKey, 'https://mirror.test', { replicateMemory: false }));
        expectPublicOnly(await mirror.feed(), 'POLICY_DENIED');
        peers.set(MIRROR_ID, linkTo(MIRROR_ID, mirror.keys.publicKey, 'https://mirror.test'));
        expect(keysOf(await mirror.feed())).toEqual(ALL);
    });

    it('a peer whose ML-DSA-65 key is pinned must sign with it too', async () => {
        peers.set(MIRROR_ID, linkTo(MIRROR_ID, mirror.keys.publicKey, 'https://mirror.test', { pqPublicKey: 'pinned', pqPinnedAt: '2026-12-01T00:00:00.000Z' }));
        expectPublicOnly(await mirror.feed(), 'PQ_SIGNATURE_REQUIRED');
    });

    it('is not kept by a cache, because the answer depends on who asks', async () => {
        const seen: Array<string | null> = [];
        const real = globalThis.fetch;
        vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => { const r = await real(url, init); seen.push(r.headers.get('cache-control')); return r; });
        await mirror.feed();
        await node.call('/v1/site/sync');
        expect(seen).toEqual(['no-store', 'no-store']);
    });
});

describe('a round of a mirror', () => {
    const stored = async (surface: 'portal' | 'home' | 'home-onboarding') => mirror.storage.getMemory(SITE_OWNER_GAII, layoutKey(surface));

    it('stores the member pages for itself alone and draws them as the origin does', async () => {
        mirror.reachesOrigin();
        expect(await mirror.round()).toMatchObject({ memberPages: { synced: true } });
        expect(getSiteSyncState().memberPages).toEqual({ synced: true });
        for (const surface of ['portal', 'home', 'home-onboarding'] as const) {
            expect((await stored(surface))?.visibility).toBe('owner');
            const drawn = await new SurfaceLayoutService(mirror.config, mirror.storage).resolve(surface);
            expect(drawn).toMatchObject({ source: 'stored', degraded: false });
            expect(drawn.layout.blocks).toEqual((await layouts.resolve(surface)).layout.blocks);
        }
    });

    it('that could not prove itself keeps what it has, and gets what it missed when it can', async () => {
        mirror.reachesOrigin();
        await mirror.round();
        peers.delete(MIRROR_ID);
        await layouts.write('home', home('Shifts of the next week'), 'alice', 'admin');
        try {
            expect(await mirror.round()).toMatchObject({ memberPages: { synced: false, code: 'FORBIDDEN' } });
            expect(String((await stored('home'))?.value)).toContain(HEADING);
            // The layout changed before the last round, so `since` alone would leave it out for good.
            peers.set(MIRROR_ID, linkTo(MIRROR_ID, mirror.keys.publicKey, 'https://mirror.test'));
            expect(await mirror.round()).toMatchObject({ memoryKeysSynced: 1, memberPages: { synced: true } });
            expect(String((await stored('home'))?.value)).toContain('Shifts of the next week');
            // Nothing changed since: the same two layouts come again and nothing is written.
            expect(await mirror.round()).toMatchObject({ memoryKeysSynced: 0, memberPages: { synced: true } });
        } finally {
            await layouts.write('home', home(), 'alice', 'admin');
        }
    });

    it('with no link to its origin asks unsigned, copies the public portal and says what is missing', async () => {
        mirror.links.delete(NODE_ID);
        // Changed after the last round of this process, so the round asks for it.
        const about = (await node.storage.getMemory(SITE_OWNER_GAII, 'portal/about'))!;
        await node.storage.setMemory({ ...about, updatedAt: new Date(Date.now() + 1000).toISOString() });
        mirror.reachesOrigin();
        expect(await mirror.round()).toMatchObject({ memberPages: { synced: false, code: 'ORIGIN_NOT_A_PEER' } });
        expect(await stored('home')).toBeNull();
        expect((await mirror.storage.getMemory(SITE_OWNER_GAII, 'portal/about'))?.value).toBe('About us');
    });

    it('signs for the link in use when another peer row has the origin\'s address', async () => {
        const link = mirror.links.get(NODE_ID)!;
        // Both older than the link in use: the origin before it was installed again, and a visiting node
        // that gave this address as its own.
        const before = linkTo('aimeat-origin-before', 'an-older-key', ORIGIN_URL, { status: 'suspended' });
        const visitor = linkTo('aimeat-visitor', 'another-key', `${ORIGIN_URL}/`, { tier: 'visiting', replicateMemory: false });
        mirror.links.clear();
        for (const peer of [before, visitor, link]) mirror.links.set(peer.nodeId, peer);
        mirror.reachesOrigin();
        expect(await mirror.round()).toMatchObject({ memberPages: { synced: true } });
    });

    it.each(['degraded', 'offline', 'unreachable'])('signs for its origin while that link is %s, not for a visitor at the same address', async (status) => {
        const link = { ...mirror.links.get(NODE_ID)!, status } as PeerInfo;
        const visitor = linkTo('aimeat-visitor', 'another-key', ORIGIN_URL, { tier: 'visiting', replicateMemory: false });
        mirror.links.clear();
        for (const peer of [visitor, link]) mirror.links.set(peer.nodeId, peer);
        mirror.reachesOrigin();
        expect(await mirror.round()).toMatchObject({ memberPages: { synced: true } });
    });

    it('takes the layouts of an origin on an older version, which sends them to anyone', async () => {
        const at = new Date().toISOString();
        const older = { sync_timestamp: at, template: null, memory_keys: [{ key: layoutKey('home'), value: JSON.stringify(home()), updated_at: at }], deleted_memory_keys: [], kv: {}, system_board_posts: [], deleted_post_ids: [] };
        vi.stubGlobal('fetch', async () => Response.json({ data: older }));
        expect(await mirror.round()).toEqual({ templateUpdated: false, memoryKeysSynced: 1 });
        expect(getSiteSyncState().memberPages).toBeNull();
        expect((await stored('home'))?.visibility).toBe('owner');
    });

    describe('what the origin removed', () => {
        const put = async (storage: Storage, key: string, value: string, tags = ['site']) => {
            const at = new Date().toISOString();
            await storage.setMemory({ key, ownerGaii: SITE_OWNER_GAII, value, visibility: 'public', tags, ttlHours: null, version: 1, createdAt: at, updatedAt: at });
        };
        const held = async (key: string) => (await mirror.storage.getMemory(SITE_OWNER_GAII, key))?.value ?? null;
        const page = (text: string) => `<!DOCTYPE html><html lang="en"><head><title>${text}</title></head><body>${text}</body></html>`;

        it('a page put back to the built-in layout is built-in on the mirror too', async () => {
            mirror.reachesOrigin();
            await mirror.round();
            expect(await stored('home')).not.toBeNull();
            await layouts.remove('home', 'alice');
            try {
                await mirror.round();
                expect(await stored('home')).toBeNull();
                expect(await new SurfaceLayoutService(mirror.config, mirror.storage).resolve('home')).toMatchObject({ source: 'default', degraded: false });
                expect(await stored('home-onboarding')).not.toBeNull();
            } finally {
                await layouts.write('home', home(), 'alice', 'admin');
            }
            await mirror.round();
            expect(String((await stored('home'))?.value)).toContain(HEADING);
        });

        it('a copy from before this version goes too, and a layout made on the mirror itself stays', async () => {
            await layouts.remove('home', 'alice');
            await layouts.remove('home-onboarding', 'alice');
            try {
                await put(mirror.storage, layoutKey('home'), JSON.stringify(home('An older copy')));
                await new SurfaceLayoutService(mirror.config, mirror.storage).write('home-onboarding', home('Our own page'), 'bob', 'admin');
                mirror.reachesOrigin();
                await mirror.round();
                expect(await stored('home')).toBeNull();
                expect(String((await stored('home-onboarding'))?.value)).toContain('Our own page');
            } finally {
                await layouts.write('home', home(), 'alice', 'admin');
                await layouts.write('home-onboarding', home(), 'alice', 'admin');
            }
        });

        it('a mirror that could not prove itself removes no member page, because the feed does not name them', async () => {
            mirror.reachesOrigin();
            await mirror.round();
            peers.delete(MIRROR_ID);
            await layouts.remove('home', 'alice');
            try {
                const feed = await node.call('/v1/site/sync');
                expect(feed.body.data.memory_key_names).toEqual(PUBLIC);
                expect(await mirror.round()).toMatchObject({ memberPages: { synced: false } });
                expect(await stored('home')).not.toBeNull();
            } finally {
                await layouts.write('home', home(), 'alice', 'admin');
            }
        });

        it('a removed text and the origin\'s own HTML page go, and what was made on the mirror stays', async () => {
            const origin = new SiteService(node.config, node.storage);
            await put(node.storage, 'portal/hours', 'Open 9 to 16');
            await origin.uploadTemplate(page('The origin'), 'alice');
            await put(mirror.storage, 'portal/own-note', 'Written here before the mirror was on');
            // Later than the last round of this process, so this round asks for both.
            const hours = (await node.storage.getMemory(SITE_OWNER_GAII, 'portal/hours'))!;
            await node.storage.setMemory({ ...hours, updatedAt: new Date(Date.now() + 1000).toISOString() });
            const file = (await node.storage.getStorageFile(SITE_OWNER_GAII, siteTemplateKey()))!;
            await node.storage.createStorageFile({ ...file, createdAt: new Date(Date.now() + 1000).toISOString() });
            mirror.reachesOrigin();
            await mirror.round();
            expect(await held('portal/hours')).toBe('Open 9 to 16');
            expect(await mirror.storage.getStorageFile(SITE_OWNER_GAII, siteTemplateKey())).not.toBeNull();

            await node.storage.deleteMemory(SITE_OWNER_GAII, 'portal/hours');
            await origin.deleteTemplate('alice');
            await mirror.round();
            expect(await held('portal/hours')).toBeNull();
            expect(await mirror.storage.getStorageFile(SITE_OWNER_GAII, siteTemplateKey())).toBeNull();
            expect(await held('portal/own-note')).toBe('Written here before the mirror was on');
        });

        it('an HTML page saved here before the mirror was on stays when the origin has none', async () => {
            await new SiteService(mirror.config, mirror.storage).uploadTemplate(page('Our own front page'), 'bob');
            mirror.reachesOrigin();
            await mirror.round();
            expect((await mirror.storage.getStorageFile(SITE_OWNER_GAII, siteTemplateKey()))?.data.toString('utf-8')).toContain('Our own front page');
        });

        it('its language versions stay with it, and all of them give way to the origin\'s page', async () => {
            const own = new SiteService(mirror.config, mirror.storage);
            await own.uploadTemplate(page('Our own front page'), 'bob');
            await own.uploadTemplate(page('Oma etusivu').replace('lang="en"', 'lang="fi"'), 'bob', 'fi');
            mirror.reachesOrigin();
            await mirror.round();
            expect((await own.listTemplates()).map(p => p.lang)).toEqual([null, 'fi']);

            const origin = new SiteService(node.config, node.storage);
            await origin.uploadTemplate(page('The origin'), 'alice');
            try {
                // Older than the last round, as after a restore on the origin: the mirror asks for it by name.
                const file = (await node.storage.getStorageFile(SITE_OWNER_GAII, siteTemplateKey()))!;
                await node.storage.createStorageFile({ ...file, createdAt: '2026-01-01T00:00:00.000Z' });
                await mirror.round();
                expect(await own.listTemplates()).toMatchObject([{ lang: null, copied: true }]);
            } finally {
                await origin.deleteTemplate('alice');
            }
        });

        it('what the origin put back from its bin, with its old time, comes back in the next round', async () => {
            await put(node.storage, 'portal/hours', 'Open 9 to 16');
            mirror.reachesOrigin();
            await mirror.round();
            const kept = await Promise.all(['portal/hours', layoutKey('portal')].map(async key => (await node.storage.getMemory(SITE_OWNER_GAII, key))!));
            for (const record of kept) await node.storage.deleteMemory(SITE_OWNER_GAII, record.key);
            await mirror.round();
            expect(await held('portal/hours')).toBeNull();
            expect(await stored('portal')).toBeNull();
            for (const record of kept) await node.storage.setMemory(record);
            await mirror.round();
            expect(await held('portal/hours')).toBe('Open 9 to 16');
            expect(await stored('portal')).not.toBeNull();
            expect(await mirror.round(), 'nothing is missing, so nothing is asked again').toMatchObject({ memoryKeysSynced: 0 });
            await node.storage.deleteMemory(SITE_OWNER_GAII, 'portal/hours');
        });

        it('a passage of the mirror is public only while the copied front page shows it', async () => {
            const words = (body: string) => ({ v: 1 as const, blocks: [{ id: 'portal.hero', key: 'portal.hero' }, { id: 'common.freeform', key: 'welcome', body }] });
            const visibility = async (ref: string) => (await mirror.storage.getMemory(SITE_OWNER_GAII, freeformKey(ref)))?.visibility;
            const own = new SurfaceLayoutService(mirror.config, mirror.storage);
            await own.write('portal', { v: 1, blocks: [{ id: 'portal.hero', key: 'portal.hero' }, { id: 'common.freeform', key: 'ours', body: 'Only on our page' }] } as never, 'bob', 'admin');
            expect(await visibility('ours')).toBe('public');
            await own.writeFreeform('welcome', 'Our own words', 'bob');
            await layouts.write('portal', words('The words of the origin') as never, 'alice', 'admin');
            try {
                mirror.reachesOrigin();
                await mirror.round();
                expect(await visibility('ours'), 'the copied page does not show it').toBe('owner');
                expect(await visibility('welcome'), 'the copied page shows it').toBe('public');
                await layouts.remove('portal', 'alice');
                await mirror.round();
                expect((await own.resolve('portal')).source).toBe('default');
                expect(await visibility('welcome')).toBe('owner');
            } finally {
                await layouts.write('portal', { v: 1, blocks: [{ id: 'portal.hero', key: 'portal.hero' }] }, 'alice', 'admin');
            }
        });
    });

    it('sends its proof to the origin alone: a redirect is followed without it', async () => {
        const asked: Array<{ url: string; signature: boolean }> = [];
        const at = new Date().toISOString();
        const answer = { sync_timestamp: at, template: null, memory_keys: [], deleted_memory_keys: [], kv: {}, system_board_posts: [], deleted_post_ids: [], member_pages: { sent: false, code: 'PROOF_REQUIRED' } };
        vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
            const signature = 'x-signature' in ((init?.headers ?? {}) as Record<string, string>);
            asked.push({ url: String(url).split('?')[0], signature });
            if (signature) expect(init?.redirect).toBe('manual');
            return signature ? new Response(null, { status: 302, headers: { location: 'https://elsewhere.test/' } }) : Response.json({ data: answer });
        });
        expect(await mirror.round()).toMatchObject({ memberPages: { synced: false, code: 'ORIGIN_REDIRECTS' } });
        expect(asked).toEqual([{ url: `${ORIGIN_URL}/v1/site/sync`, signature: true }, { url: `${ORIGIN_URL}/v1/site/sync`, signature: false }]);
    });
});

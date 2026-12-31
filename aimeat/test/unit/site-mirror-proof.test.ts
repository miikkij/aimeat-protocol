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
import { layoutKey, LAYOUT_KEY_PREFIX } from '../../src/services/surface-layout/keys.js';
import { SurfaceLayoutService } from '../../src/services/surface-layout/service.js';
import { SITE_OWNER_GAII } from '../../src/services/site-record/site-owner.js';
import { signRequestWithKey } from '../../src/services/signed-node-request.js';
import { getSiteSyncState } from '../../src/services/site/site-sync.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import type { PeerInfo } from '../../src/services/federation.js';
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

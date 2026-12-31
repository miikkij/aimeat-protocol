/**
 * @file test/unit/site-sync-layout-changer.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A page layout leaves GET /v1/site/sync without the name of the person who changed it and
 *   without their message. The feed is read as a mirror that proves itself, because the home layout goes
 *   to no one else (site-mirror-proof.test.ts). A mirror that stores what it gets, as
 *   services/site/site-sync.ts does, draws the same page. The two layout reads give both to the operator and to neither a member nor a
 *   visitor.
 * @usage pnpm exec vitest run test/unit/site-sync-layout-changer.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-31 — The feed is read as a mirror that proves itself.
 *   v1.0.0 — 2026-12-26 — Initial (security review U9, F-843bbd433b).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { siteRouter } from '../../src/routes/site.js';
import { LAYOUT_KEY_PREFIX, layoutKey, syncValueOf } from '../../src/services/surface-layout/keys.js';
import { SurfaceLayoutService } from '../../src/services/surface-layout/service.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { issueJWT } from '../../src/auth/jwt.js';
import { SURFACE_LAYOUT_WRITE_SCOPE } from '../../src/utils/scope-coverage.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { NODE_ID, provenanceUnitNode, type ProvenanceUnitNode } from '../helpers/provenance-unit-node.js';
import { siteMirror } from '../helpers/site-mirror.js';

const NOTE = 'Moved the feed down for the spring audit';
const HOME = { v: 1 as const, blocks: [{ id: 'home.nameplate', key: 'home.nameplate' }, { id: 'home.feed', key: 'home.feed', titles: { en: 'What is new here' } }], meta: { note: NOTE } };
let node: ProvenanceUnitNode;
let sent: Array<{ key: string; value: unknown; updated_at: string }>;

beforeAll(async () => {
    const peers = new Map<string, PeerInfo>();
    node = await provenanceUnitNode((config, storage) => [siteRouter(config, storage, undefined, peers)]);
    await new SurfaceLayoutService(node.config, node.storage).write('home', HOME, 'alice', 'admin');
    const at = new Date().toISOString();
    await node.storage.setMemory({ key: 'portal/greeting', ownerGaii: '__site__', value: 'Welcome, meta and note included', visibility: 'public', tags: ['site'], ttlHours: null, version: 1, createdAt: at, updatedAt: at } as never);
    const r = await (await siteMirror(node, peers)).feed();
    expect(r.status).toBe(200);
    sent = r.body.data.memory_keys;
}, 60_000);
afterAll(async () => { await node.close(); });

describe('the sync feed of a page layout', () => {
    it('names nobody and carries no message, and says all the rest', () => {
        const text = JSON.stringify(sent);
        expect(text).not.toContain('alice');
        expect(text).not.toContain(NOTE);
        const layout = sent.find(k => k.key === layoutKey('home'));
        expect(typeof layout?.value).toBe('string');
        const value = JSON.parse(layout!.value as string);
        expect(value.blocks[1].titles).toEqual({ en: 'What is new here' });
        expect(value.meta).toEqual({ updatedAt: expect.any(String), source: 'admin' });
        expect(sent.find(k => k.key === 'portal/greeting')?.value).toBe('Welcome, meta and note included');
    });

    it('a mirror that stores it draws the same blocks', async () => {
        const storage = new SqliteStorage(':memory:') as unknown as Storage;
        for (const k of sent) {
            await storage.setMemory({ key: k.key, ownerGaii: '__site__', value: k.value, visibility: 'public', tags: ['site'], ttlHours: null, version: 1, createdAt: k.updated_at, updatedAt: k.updated_at } as never);
        }
        const mirror = await new SurfaceLayoutService(node.config, storage).resolve('home');
        const origin = await new SurfaceLayoutService(node.config, node.storage).resolve('home');
        expect(mirror).toMatchObject({ source: 'stored', degraded: false });
        expect(mirror.layout.blocks).toEqual(origin.layout.blocks);
    });

    it('the record of this node keeps both for the operator', async () => {
        const { layout } = await new SurfaceLayoutService(node.config, node.storage).resolve('home');
        expect(layout.meta).toMatchObject({ updatedBy: 'alice', note: NOTE });
    });
});

describe('the layout reads', () => {
    let operator: string, operatorsAgent: string, member: string;
    const layoutOf = async (surface: string, token?: string) => {
        const r = await node.call(`/v1/site/layout/${surface}`, { token });
        expect(r.status).toBe(200);
        return r.body.data.layout;
    };

    beforeAll(async () => {
        await node.owner('alice');
        await node.storage.updateOwner('alice', { roles: ['owner', 'operator'] });
        await node.storage.createSession({ sessionId: 'sess-operator', gaii: 'alice', owner: 'alice', issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3_600_000).toISOString() });
        operator = await issueJWT({ sub: 'alice', owner: 'alice', node: NODE_ID, roles: ['owner', 'operator'] }, 3600, 'sess-operator');
        operatorsAgent = await node.agent('helper', 'alice', [SURFACE_LAYOUT_WRITE_SCOPE]);
        member = await node.owner('bob');
        await new SurfaceLayoutService(node.config, node.storage).write('portal', { v: 1, blocks: [{ id: 'portal.hero', key: 'portal.hero' }], meta: { note: NOTE } }, 'alice', 'admin');
    }, 60_000);

    it('the operator, and their agent that may arrange the pages, read who changed it and the message', async () => {
        for (const token of [operator, operatorsAgent]) {
            for (const surface of ['home', 'portal']) {
                expect((await layoutOf(surface, token)).meta).toMatchObject({ updatedBy: 'alice', note: NOTE });
            }
        }
    });

    it('a member reads neither, and the same blocks', async () => {
        for (const surface of ['home', 'portal']) {
            const layout = await layoutOf(surface, member);
            expect(layout.meta).toEqual({ updatedAt: expect.any(String), source: 'admin' });
            expect(layout.blocks).toEqual((await layoutOf(surface, operator)).blocks);
        }
    });

    it('a visitor of the front page reads neither, and the same blocks', async () => {
        const layout = await layoutOf('portal');
        expect(layout.meta).toEqual({ updatedAt: expect.any(String), source: 'admin' });
        expect(layout.blocks).toEqual((await layoutOf('portal', operator)).blocks);
    });
});

describe('syncValueOf', () => {
    it('keeps the form of a value, and leaves alone what it cannot read or does not own', () => {
        const key = `${LAYOUT_KEY_PREFIX}portal`;
        expect(syncValueOf(key, { v: 1, meta: { updatedBy: 'bob', note: 'n', source: 'mcp' } })).toEqual({ v: 1, meta: { source: 'mcp' } });
        for (const value of ['{broken', '"text"', 'null', null, 7, { v: 1 }, { meta: 'x' }]) expect(syncValueOf(key, value)).toEqual(value);
        const own = { meta: { updatedBy: 'bob', note: 'n' } };
        expect(syncValueOf('portal/other', own)).toEqual(own);
    });
});

/**
 * @file test/unit/data-map-write-rights.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who writes the data map of a hosted app, which decides who reads the app's own space
 *   (security review portion 72). An outside app and a granted app do not write it, over the data map
 *   route or a memory route; an agent opens a part of the space to more people only with app:write or
 *   memory:write-as-owner; two writes at the same time lose neither; the uses that are meant stay.
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Router } from 'express';
import { aiUnitNode, type AiUnitNode } from '../helpers/ai-unit-node.js';
import { dataMapRouter } from '../../src/routes/data-map.js';
import { memoryRouter } from '../../src/routes/memory.js';
import { DATA_MAP_SPEC, type DataMap } from '../../src/services/data-map-record/data-map-types.js';
import { putProgramMap, stateProgramMap, type DataMapCaller } from '../../src/services/compliance/data-map-access.js';
import { tieAgent, untieAgent } from '../../src/services/compliance/data-map-agent-tie.js';
import { closeMapWithApp } from '../../src/services/data-map/data-map-store.js';
import { writeMemoryRecord } from '../../src/services/memory/write.js';
import type { AppRecord, Storage } from '../../src/storage/interface.js';

const NODE = 'aimeat-map-rights';
const ALICE = `alice@${NODE}`;
const FILE = 'shop.html';
const KEY = 'apps.shop.datamap';
const AT = '2026-12-26T10:00:00.000Z';
const PATH = `/v1/datamap/apps/alice/${FILE}`;
const row = (what: string) => ({
    what, holds: 'things', kind: 'register', usedFor: 'shown-as-a-list', where: 'app-space', owner: 'person', readers: 'owner-only',
    writers: ['the-app-for-the-person'], shape: 'one-record', keptFor: 'until-deleted', lossRisk: 'only-copy', personalData: 'no', why: 'because.',
});
const CLOSED = { parts: [{ kind: 'keys', prefix: 'board.', audience: 'members' }], rows: [{ name: 'orders', audience: 'builders', append: 'members' }] };
const OPEN = { parts: [{ kind: 'keys', prefix: '', audience: 'public' }, { kind: 'files', prefix: '', audience: 'public' }] };
const mapOf = (over: Record<string, unknown> = {}): Partial<DataMap> => ({
    spec: DATA_MAP_SPEC, what: 'A shop.', usedFor: 'Selling.', form: 'mixed', arrangement: 'The app space.', machinery: [], leaves: [],
    held: [row('board.*')], elsewhere: [], space: CLOSED, ...over,
} as unknown as Partial<DataMap>);

let node: AiUnitNode;
let auth: Record<string, unknown>;
const inPerson = { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] };
const outsideApp = { sub: `eco:desk#${ALICE}`, owner: 'alice', roles: ['ecosystem'], scopes: ['memory:write', 'memory:read', 'memory:delete'] };
const grantedApp = { sub: ALICE, owner: 'alice', roles: ['app'], scopes: ['memory:write', 'memory:read', 'memory:delete'], app: 'bob/notes.html', app_grant: 'g' };
const agent = (...scopes: string[]) => ({ sub: `claude#${ALICE}`, owner: 'alice', roles: ['agent'], scopes });

async function call(as: Record<string, unknown>, method: string, path: string, body?: unknown): Promise<{ status: number; body: Record<string, any> }> {
    auth = as;
    const res = await fetch(`${node.base}${path}`, { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) as Record<string, any> : {} };
}
const stored = async (): Promise<DataMap> => (await node.storage.getMemory(ALICE, KEY))!.value as DataMap;

beforeEach(async () => {
    node = await aiUnitNode({
        nodeId: NODE, settings: null, config: { aiProvenance: false } as never,
        routers: (config, storage) => {
            const signIn = Router();
            signIn.use((req, _res, next) => { req.auth = auth as never; next(); });
            return [signIn, dataMapRouter(config, storage), memoryRouter(config, storage)];
        },
    });
    await node.storage.createApp({
        ownerGaii: ALICE, ownerName: 'alice', filename: FILE, versionNumber: 1, manifest: { name: 'Shop' } as AppRecord['manifest'],
        mimeType: 'text/html', size: 10, data: Buffer.from('<html></html>'), createdAt: AT,
    } as AppRecord);
    await node.storage.createEcosystemApp({
        app: 'desk', owner: 'alice', geai: `eco:desk#${ALICE}`, displayName: 'Desk', publicKey: 'pk', scopes: ['memory:write'], status: 'active', morselBalance: 0, createdAt: AT, lastSeen: AT,
    } as never);
    await node.storage.createAgent({
        gaii: `claude#${ALICE}`, name: 'claude', owner: 'alice', nodeId: NODE, scopes: ['memory:write'], capabilities: [], publicKey: 'pk-claude', status: 'active', trustScore: 1, morselBalance: 0, createdAt: AT, lastSeen: AT,
    } as never);
    const put = await call(inPerson, 'PUT', PATH, mapOf());
    expect([put.status, put.body.error?.message]).toEqual([200, undefined]);
});
afterEach(() => node.close());

describe('an outside app and the map of a hosted app', () => {
    it('does not state the whole map, and the stored one stays', async () => {
        const r = await call(outsideApp, 'PUT', PATH, mapOf({ space: OPEN }));
        expect(r.status).toBe(403);
        expect((await stored()).space).toMatchObject({ parts: CLOSED.parts });
    });

    it('does not tie or untie an agent', async () => {
        expect((await call(outsideApp, 'PUT', `${PATH}/agents/claude`)).status).toBe(403);
        expect((await call(inPerson, 'PUT', `${PATH}/agents/claude`)).status).toBe(200);
        expect((await call(outsideApp, 'DELETE', `${PATH}/agents/claude`)).status).toBe(403);
        expect((await stored()).held.map(r => r.agent).filter(Boolean)).toEqual(['claude']);
    });
});

describe('a granted app and the map record on the memory routes', () => {
    const value = () => ({ ...mapOf({ space: OPEN }), source: 'declared', at: AT });

    it.each([
        ['POST', '/v1/memory', () => ({ key: KEY, value: value() })],
        ['PUT', `/v1/memory/${KEY}`, () => ({ value: value(), version: 1 })],
        ['PATCH', `/v1/memory/${KEY}`, () => ({ patch: { space: OPEN } })],
        ['DELETE', `/v1/memory/${KEY}`, () => undefined],
    ])('%s %s is refused, and the map stays', async (method, path, body) => {
        const r = await call(grantedApp, method, path, body());
        expect([r.status, r.body.error?.code]).toEqual([403, 'RESERVED_KEY']);
        expect((await stored()).space).toMatchObject({ parts: CLOSED.parts });
    });

    it('the refusal names the route that writes the map', async () => {
        const r = await call(grantedApp, 'POST', '/v1/memory', { key: KEY, value: value() });
        expect(r.body.error?.message).toContain('/v1/datamap/apps/');
    });

    it('the one memory writer refuses it for an app and for an incoming webhook, whatever the surface', async () => {
        for (const roles of [['app'], ['receiver']]) {
            const out = await writeMemoryRecord({ storage: node.storage, config: node.config },
                { principal: ALICE, targetGaii: ALICE, roles, scopes: ['memory:write'] },
                { key: KEY, value: value(), visibility: 'public', tags: [], pipeline: 'test', ownerScoped: true });
            expect([roles[0], out.ok, out.ok ? '' : out.code]).toEqual([roles[0], false, 'RESERVED_KEY']);
        }
    });

    it('the app keeps writing its other records, and the owner and an agent of theirs that writes as the owner write the map as before', async () => {
        expect((await call(grantedApp, 'POST', '/v1/memory', { key: 'apps.shop.state', value: { n: 1 } })).status).toBeLessThan(300);
        const byAgent = await call(agent('memory:write', 'memory:write-as-owner'), 'POST', '/v1/memory', { key: KEY, value: { ...value(), what: 'By the agent.' }, owner_scope: true });
        expect([byAgent.status, byAgent.body.error?.message]).toEqual([expect.any(Number), undefined]);
        expect((await stored()).what).toBe('By the agent.');
        const byOwner = await call(inPerson, 'POST', '/v1/memory', { key: KEY, value: { ...value(), what: 'By the owner.' } });
        expect(byOwner.body.error?.message).toBeUndefined();
        expect((await stored()).what).toBe('By the owner.');
    });
});

describe('an agent and who reads the app space', () => {
    it('without app:write stores the rest of the map, keeps the space and is told so', async () => {
        const r = await call(agent('memory:write'), 'PUT', PATH, mapOf({ what: 'Changed.', space: OPEN }));
        expect(r.status).toBe(200);
        const map = await stored();
        expect(map.what).toBe('Changed.');
        expect(map.space).toMatchObject({ parts: CLOSED.parts });
        expect(r.body.data.space_kept).toContain('app:write');
    });

    it('without app:write does not open a row space to more readers or writers', async () => {
        for (const rows of [
            [{ name: 'orders', audience: 'public', append: 'members' }],
            [{ name: 'orders', audience: 'builders', append: 'users' }],
            [{ ...CLOSED.rows[0] }, { name: 'extra', audience: 'signed-in', append: 'builders' }],
        ]) {
            const r = await call(agent('memory:write'), 'PUT', PATH, mapOf({ space: { parts: CLOSED.parts, rows } }));
            expect(r.body.data.space_kept).toBeTruthy();
            expect((await stored()).space).toMatchObject({ rows: [{ name: 'orders', audience: 'builders', append: 'members' }] });
        }
    });

    it('without app:write narrows a part, and sends an unchanged space back, as before', async () => {
        const same = await call(agent('memory:write'), 'PUT', PATH, mapOf({ what: 'Same space.' }));
        expect([same.status, same.body.data.space_kept]).toEqual([200, undefined]);
        const narrow = { parts: [{ kind: 'keys', prefix: 'board.', audience: 'builders' }] };
        const r = await call(agent('memory:write'), 'PUT', PATH, mapOf({ space: narrow }));
        expect(r.body.data.space_kept).toBeUndefined();
        expect((await stored()).space).toEqual(narrow);
    });

    it.each([['app:write'], ['memory:write-as-owner']])('with %s opens a part, as the owner in person does', async (word) => {
        const r = await call(agent('memory:write', word), 'PUT', PATH, mapOf({ space: OPEN }));
        expect(r.body.data.space_kept).toBeUndefined();
        expect((await stored()).space).toEqual(OPEN);
        await call(inPerson, 'PUT', PATH, mapOf());
        await call(inPerson, 'PUT', PATH, mapOf({ space: OPEN }));
        expect((await stored()).space).toEqual(OPEN);
    });
});

describe('two writes of one map at the same time', () => {
    const owner: DataMapCaller = { principal: ALICE, ownerName: 'alice', roles: ['owner'], scopes: [], member: true };
    /** The storage, with `act` run once just before the first write of the map. */
    const racing = (act: () => Promise<unknown>): Storage => {
        let done = false;
        return new Proxy(node.storage, {
            get(target, name) {
                const value = Reflect.get(target, name, target) as unknown;
                if (typeof value !== 'function') return value;
                if (!['createMemoryIfAbsent', 'setMemoryIfVersion', 'setMemory'].includes(String(name))) return value.bind(target);
                return async (...args: unknown[]) => {
                    if (!done && (args[0] as { key?: string }).key === KEY) { done = true; await act(); }
                    return (value as (...a: unknown[]) => unknown).apply(target, args);
                };
            },
        }) as Storage;
    };
    const close = { parts: [{ kind: 'keys', prefix: 'board.', audience: 'builders' }] };

    it('a tie made while the owner closes a part keeps the part closed and the tie', async () => {
        const storage = racing(() => stateProgramMap(node.storage, node.config, owner, `alice/${FILE}`, mapOf({ space: close }), AT));
        const out = await tieAgent(storage, node.config, owner, `alice/${FILE}`, 'claude', {}, AT);
        expect(out).not.toHaveProperty('refusal');
        const map = await stored();
        expect(map.space).toEqual(close);
        expect(map.held.some(r => r.agent === 'claude')).toBe(true);
    });

    it('a tie taken away while the owner closes a part keeps the part closed', async () => {
        await tieAgent(node.storage, node.config, owner, `alice/${FILE}`, 'claude', {}, AT);
        const held = (await stored()).held;
        const storage = racing(() => stateProgramMap(node.storage, node.config, owner, `alice/${FILE}`, mapOf({ space: close, held }), AT));
        const out = await untieAgent(storage, node.config, owner, `alice/${FILE}`, 'claude', AT);
        expect(out).not.toHaveProperty('refusal');
        const map = await stored();
        expect(map.space).toEqual(close);
        expect(map.held.some(r => r.agent === 'claude')).toBe(false);
    });

    it('a map written while the app is closed does not become public again', async () => {
        const storage = racing(async () => {
            await node.storage.setAppListing(ALICE, FILE, 'unlisted');
            await closeMapWithApp(node.storage, (await node.storage.getApp(ALICE, FILE))!, 'shop');
        });
        const out = await putProgramMap(storage, node.config, owner, ALICE, FILE, mapOf({ what: 'New words.' }), AT);
        expect(out).not.toHaveProperty('refusal');
        expect(await node.storage.getMemory(ALICE, KEY)).toMatchObject({ visibility: 'private', value: { what: 'New words.' } });
    });
});

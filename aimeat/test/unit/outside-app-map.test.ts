/**
 * @file test/unit/outside-app-map.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The data map of an outside app (services/data-map/outside-app-map.ts) on real SQLite and the
 *   real data map route: who reads it, which scopes state it, and a removal of the app while its map is
 *   being stored.
 * @usage cd aimeat && pnpm exec vitest run test/unit/outside-app-map.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { Router } from 'express';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { aiUnitNode, type AiUnitNode } from '../helpers/ai-unit-node.js';
import { dataMapRouter } from '../../src/routes/data-map.js';
import { DATA_MAP_SPEC } from '../../src/services/data-map-record/data-map-types.js';
import { readOutsideAppMap } from '../../src/services/data-map/outside-app-map.js';
import { stateProgramMap } from '../../src/services/compliance/data-map-access.js';
import { revokeOwnerEcosystemApp } from '../../src/services/ecosystem/owner-apps.js';
import type { Storage } from '../../src/storage/interface.js';

const NODE = 'aimeat-outside-map';
const ALICE = `alice@${NODE}`;
const GEAI = `eco:shop-desk#${ALICE}`;
const PATH = '/v1/datamap/apps/alice/eco:shop-desk';
const MAP = {
    spec: DATA_MAP_SPEC, what: 'Shop desk', usedFor: 'Answering customers', form: 'private' as const, arrangement: 'Outside.', machinery: [], held: [], elsewhere: [],
    leaves: [{ what: 'the scrubbed text', to: 'TypeSafe (decision model)', recallable: false }],
};
let node: AiUnitNode;
let auth: Record<string, unknown>;
const itself = (scopes: string[]) => ({ sub: GEAI, owner: 'alice', roles: ['ecosystem'], scopes });

async function connected(): Promise<void> {
    const at = new Date().toISOString();
    await node.storage.createEcosystemApp({
        app: 'shop-desk', owner: 'alice', geai: GEAI, displayName: 'Shop desk', publicKey: 'pk', scopes: ['ai:use'], status: 'active', morselBalance: 0, createdAt: at, lastSeen: at,
    } as never);
}
async function call(as: Record<string, unknown>, method: string, body?: unknown): Promise<{ status: number; body: Record<string, any> }> {
    auth = as;
    const res = await fetch(`${node.base}${PATH}`, { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: res.status, body: await res.json() as Record<string, any> };
}

beforeEach(async () => {
    node = await aiUnitNode({
        nodeId: NODE, settings: null, config: {} as never,
        routers: (config, storage) => {
            const signIn = Router();
            signIn.use((req, _res, next) => { req.auth = auth as never; next(); });
            return [signIn, dataMapRouter(config, storage)];
        },
    });
    await connected();
});
afterEach(() => node.close());

describe('the data map of an outside app', () => {
    it('a hosted app of the account does not read it', async () => {
        expect((await call(itself(['ai:use']), 'PUT', MAP)).status).toBe(200);
        const hosted = { sub: ALICE, owner: 'alice', roles: ['app'], scopes: ['ai:use'], app: 'bob/notes.html', app_grant: 'g' };
        const r = await call(hosted, 'GET');
        expect([r.status, r.body.data?.data_map?.what]).toEqual([404, undefined]);
    });

    it('the app states it on memory:write, held by name or through memory:*', async () => {
        const byName = await call(itself(['memory:write']), 'PUT', MAP);
        const byWildcard = await call(itself(['memory:*']), 'PUT', MAP);
        expect([byName.status, byWildcard.status, byWildcard.body.error?.message]).toEqual([200, 200, undefined]);
    });

    it('a map being stored while the owner removes the app does not stay for the next app of the name', async () => {
        let done = false;
        const racing = new Proxy(node.storage, {
            get(target, name) {
                const value = Reflect.get(target, name, target) as unknown;
                if (typeof value !== 'function') return value;
                if (!['createMemoryIfAbsent', 'setMemoryIfVersion', 'setMemory', 'setMemoryBatch'].includes(String(name))) return value.bind(target);
                return async (...args: unknown[]) => {
                    if (!done) { done = true; await revokeOwnerEcosystemApp({ storage: node.storage, config: node.config }, 'alice', 'shop-desk'); }
                    return (value as (...a: unknown[]) => unknown).apply(target, args);
                };
            },
        }) as Storage;
        await stateProgramMap(racing, node.config, { principal: GEAI, ownerName: 'alice', roles: ['ecosystem'], scopes: ['ai:use'], member: true }, 'alice/eco:shop-desk', MAP, '2026-12-24T10:00:00.000Z');
        expect(done).toBe(true);
        await connected();
        expect(await readOutsideAppMap(node.storage, GEAI)).toBeNull();
    });
});

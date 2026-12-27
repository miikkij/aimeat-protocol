/**
 * @file test/unit/feature-switch-routes.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Every address of a switched feature while the operator has it off (server-bootstrap/
 *   switched-routes.ts; security review portion U8). The real routers are mounted as routes-loader.ts mounts
 *   them and each route they name is asked: it answers 503 with the setting's name, or it is in
 *   OPEN_WHILE_OFF and its own router answers. No route gives the bare 404 of an unknown address, and no
 *   route outside the list answers. A row of the list that names no route fails too.
 *
 *   What goes on by itself while a feature is off can be ended: an active cortex library is turned off and
 *   removed, and an anchored personal node and its push subscription are removed.
 * @usage cd aimeat && pnpm exec vitest run test/unit/feature-switch-routes.test.ts
 * @version-history
 *   2026-12-27 — Initial (security review portion U8, F-869a10c7e8).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import express, { type RequestHandler, type Router } from 'express';
import { provenanceUnitNode, type ProvenanceUnitNode } from '../helpers/provenance-unit-node.js';
import { flaggedMounts } from '../../src/server-bootstrap/flagged-mount.js';
import { OPEN_WHILE_OFF, SWITCHED_ROUTES } from '../../src/server-bootstrap/switched-routes.js';
import { FEATURE_SWITCHES } from '../../src/services/feature-switch/switch.js';
import { portfolioRouter } from '../../src/routes/portfolio.js';
import { extensionsRouter } from '../../src/routes/extensions.js';
import { cortexRouter } from '../../src/routes/cortex.js';
import { packagesRouter } from '../../src/routes/packages.js';
import { packageCatalogueRouter } from '../../src/routes/packages/catalogue.js';
import { packageDistributionRouter } from '../../src/routes/packages/distribution.js';
import { instancesRouter } from '../../src/routes/instances.js';
import { personalRouter } from '../../src/routes/personal.js';
import { connectTunnelRouter } from '../../src/routes/connect-tunnel.js';

type Feature = keyof typeof SWITCHED_ROUTES;
const FEATURES = Object.keys(SWITCHED_ROUTES) as Feature[];
const PERSONAL = 'aimeat-carol-001-laptop';
let node: ProvenanceUnitNode;
let alice: string;
const routes = new Map<Feature, string[]>();

/** `METHOD /path` of every route of a router, the nested ones included. */
function namesOf(router: unknown): string[] {
    const out: string[] = [];
    const walk = (stack: Array<{ route?: { methods: Record<string, boolean>; path: string | string[] }; handle?: { stack?: never[] } }>): void => {
        for (const layer of stack) {
            if (layer.route) for (const m of Object.keys(layer.route.methods)) for (const p of [layer.route.path].flat()) out.push(`${m.toUpperCase()} ${p}`);
            else if (layer.handle?.stack) walk(layer.handle.stack);
        }
    };
    walk((router as { stack: never[] }).stack);
    return out;
}

beforeAll(async () => {
    node = await provenanceUnitNode((config, storage) => {
        const app = express();
        const flagged = flaggedMounts(app, config);
        const peers = new Map();
        const mount = (name: Feature, ...built: RequestHandler[]) => {
            routes.set(name, built.flatMap(namesOf));
            flagged.mountSwitch(name, SWITCHED_ROUTES[name], () => built);
        };
        mount('portfolio', portfolioRouter(config, storage));
        mount('extensions', extensionsRouter(config, storage));
        mount('cortex', cortexRouter(config, storage));
        mount('packages', packageCatalogueRouter(config, storage, peers), packageDistributionRouter(config, storage, peers),
            packagesRouter(config, storage, peers), instancesRouter(config, storage, undefined, peers));
        mount('personalNodes', personalRouter(config, storage, null));
        mount('connectTunnel', connectTunnelRouter(config, storage));
        flagged.finish();
        return [app as unknown as Router];
    }, { portfolioEnabled: true, extensionsEnabled: true, cortexEnabled: true, packagesEnabled: true, personalNodesEnabled: true, connectTunnelEnabled: true });
    alice = await node.owner('alice');
}, 60_000);
afterAll(async () => { await node.close(); });
const turn = (on: boolean) => { for (const f of FEATURES) (node.config as unknown as Record<string, boolean>)[FEATURE_SWITCHES[f].key] = on; };
beforeEach(() => { turn(true); });

describe('every address of a switched feature while it is off', () => {
    for (const name of FEATURES) {
        it(`${name}: the answer names the setting, or the route is one that stays open`, async () => {
            turn(false);
            const open: readonly string[] = (OPEN_WHILE_OFF as Record<string, readonly string[]>)[name] ?? [];
            const named = routes.get(name)!;
            expect(named.length).toBeGreaterThan(0);
            expect(open.filter(row => !named.includes(row)), 'a row that names no route').toEqual([]);
            const wrong: string[] = [];
            for (const route of named) {
                const [method, path] = route.split(' ') as [string, string];
                const { status, body } = await node.call(path.replace(/:[A-Za-z]+/g, 'x'), { method });
                const refused = status === 503 && body?.error?.code === 'FEATURE_DISABLED' && body.error.details.setting === FEATURE_SWITCHES[name].setting;
                const answeredByRouter = !refused && !(status === 404 && typeof body === 'string' && body.includes('Cannot '));
                if (open.includes(route) ? !answeredByRouter : !refused) wrong.push(`${route} -> ${status}`);
            }
            expect(wrong).toEqual([]);
        });
    }
});

describe('what goes on by itself while a feature is off can be ended', () => {
    const now = () => new Date().toISOString();

    it('an active library is turned off and removed, and not turned on again', async () => {
        const manifest = ['apiVersion: cortex.aimeat.org/v1', 'kind: Extension', 'metadata:', '  name: shelf', '  namespace: alice', 'spec:', '  version: 1.0.0',
            '  components:', '    - type: lib', '      name: shelf', '      filename: shelf.js', '      exports: [open]', '      api_surface: AIMEAT.shelf.open(id)'].join('\n');
        const made = await node.call('/v1/cortex', { method: 'POST', token: alice, body: { manifest, libs: { 'shelf.js': 'window.AIMEAT = window.AIMEAT || {}; AIMEAT.shelf = { open: function (id) { return id; } };' } } });
        expect(made.status, JSON.stringify(made.body).slice(0, 400)).toBeLessThan(300);
        const name = (await node.storage.listCortexExtensions()).find(c => c.name.includes('shelf'))!.name;
        const act = (what: string) => node.call(`/v1/cortex/${name}/${what}`, { method: 'POST', token: alice, body: {} });
        const on = await act('activate');
        expect(on.status, JSON.stringify(on.body).slice(0, 400)).toBe(200);

        turn(false);
        expect((await node.call(`/v1/cortex/${name}/libs/shelf.js`)).status, 'served while off').toBe(200);
        const stopped = await act('deactivate');
        expect(stopped.status, JSON.stringify(stopped.body).slice(0, 400)).toBe(200);
        expect((await act('activate')).body.error).toMatchObject({ code: 'FEATURE_DISABLED', details: { setting: 'AIMEAT_CORTEX_ENABLED' } });
        expect((await node.call(`/v1/cortex/${name}`, { method: 'DELETE', token: alice })).status).toBe(200);
        expect(await node.storage.getCortexExtension(name)).toBeNull();
    });

    it('a push subscription and an anchored personal node are removed, by their own owner only', async () => {
        const carol = await node.owner('carol');
        await node.storage.createPersonalNode({
            nodeId: PERSONAL, ownerName: 'carol', anchorNodeId: node.config.nodeId, publicKey: 'pk', status: 'offline', agentGaiis: [],
            mailboxQuotaBytes: 1000, mailboxUsedBytes: 0, visibility: 'private', createdAt: now(), updatedAt: now(), lastSeen: now(),
        });
        await node.storage.createPersonalPushSubscription({
            id: 'sub-1', personalNodeId: PERSONAL, ownerName: 'carol', endpoint: 'https://push.example/abc', keys: { p256dh: 'k', auth: 'a' }, failureCount: 0, createdAt: now(), updatedAt: now(),
        } as never);
        turn(false);
        const end = (path: string, token: string) => node.call(path, { method: 'DELETE', token });
        expect((await end('/v1/personal/push/subscribe/sub-1', alice)).body.error?.code, 'another account').toBe('NOT_FOUND');
        const listed = await node.call(`/v1/personal/push/subscriptions/${PERSONAL}`, { token: carol });
        expect(listed.body.data?.subscriptions?.map((s: { id: string }) => s.id), JSON.stringify(listed.body).slice(0, 300)).toEqual(['sub-1']);
        expect((await end('/v1/personal/push/subscribe/sub-1', carol)).status).toBe(200);
        expect((await end(`/v1/personal/anchor/${PERSONAL}`, carol)).status).toBe(200);
        expect(await node.storage.getPersonalNode(PERSONAL)).toBeNull();
    });
});

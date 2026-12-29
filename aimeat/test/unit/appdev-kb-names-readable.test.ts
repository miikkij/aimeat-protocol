/**
 * @file test/unit/appdev-kb-names-readable.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What sharing an app-building pitfall tells its reporter about the apps and accounts of this
 *   node (services/appdev/kb.ts nodeNamesFor), over the report and the share flag on the real routes:
 *     - a text that names an app the reporter may not list (an owner-only, an unlisted or an organism's
 *       app of somebody else) answers as a text that names no app at all, so a guess is not confirmed;
 *     - a text that names an app the reporter may list, or one of their own hidden ones, is refused;
 *     - an account address is refused for its shape, the same for an account that is there and one that is not;
 *     - a report under an entry its owner keeps private from the agent does not answer that entry's way out.
 * @usage cd aimeat && pnpm exec vitest run test/unit/appdev-kb-names-readable.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { MemoryRecord } from '../../src/storage/interface.js';
import { appdevPitfallsRouter } from '../../src/routes/appdev-pitfalls.js';
import { SHARED_NAMES_NO_APP } from '../../src/services/appdev/internal/kb-quality.js';
import { setThisNodeId } from '../../src/utils/gaii.js';

const NODE = 'test-node';
const ALICE = `alice@${NODE}`;
const BOT = `bot#${ALICE}`;
const ORG = 'c58d1f3b-2222-4333-8444-a55566667777';
const config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'http://localhost:40050', aiProvenance: false } as AimeatConfig;
const owner = { sub: 'alice', owner: 'alice', roles: ['owner'] };
const agent = { sub: BOT, owner: 'alice', roles: ['agent'], scopes: ['memory:read', 'memory:write'] };
const T = '2026-01-01T00:00:00.000Z';

let auth: object = owner;
let storage: SqliteStorage;
let server: http.Server;
let base = '';

async function app(ownerName: string, filename: string, over: object = {}): Promise<void> {
    await storage.createApp({
        ownerGaii: `${ownerName}@${NODE}`, ownerName, filename, versionNumber: 1,
        manifest: { name: filename, description: 'd', version: '1.0.0', category: 'tool', authorDisplay: ownerName, usesCortex: [], tags: [] },
        mimeType: 'text/html', size: 1, data: Buffer.from('x'), createdAt: T, ...over,
    } as never);
}

beforeEach(async () => {
    auth = owner;
    setThisNodeId(NODE);
    storage = new SqliteStorage(':memory:');
    for (const name of ['alice', 'bob']) await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: T });
    await storage.createAgent({ name: 'bot', owner: 'alice', gaii: BOT, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: [], createdAt: T, lastSeen: T } as never);
    await app('bob', 'harbour-desk.html');
    await app('bob', 'cellar-plan.html', { access: 'owner' });
    await app('bob', 'attic-plan.html', { parked: true });
    await app('bob', 'crew-plan.html', { access: `organism:${ORG}` });
    await app('alice', 'garden-plan.html', { access: 'owner', parked: true });
    const web = express();
    web.use(express.json());
    web.use((req, _res, next) => { req.auth = auth as never; next(); });
    web.use(appdevPitfallsRouter(config, storage));
    server = web.listen(0);
    base = `http://localhost:${(server.address() as AddressInfo).port}`;
});
afterEach(() => { server.close(); });

let n = 0;
async function call(method: string, path: string, body: object): Promise<{ status: number; body: any }> {
    const r = await fetch(`${base}/v1/appdev/pitfalls/learned${path}`, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
}
const report = (over: object) => call('POST', '', {
    model: 'x', category: 'data', slug: `zebra-${++n}`, title: 'Zebra quilting halts', symptom: 'The zebra halts', resolution: 'Feed it', confirm_new: true, ...over,
});
/** Share a text in both ways there are: a report with share, and the share flag on an own entry. */
async function shares(text: string): Promise<Array<{ status: number; message?: string }>> {
    const direct = await report({ resolution: text, share: true });
    const kept = await report({ resolution: text });
    expect(kept.status, JSON.stringify(kept.body)).toBe(201);
    const flag = await call('PATCH', `/data/zebra-${n}`, { share: true });
    return [direct, flag].map(r => ({ status: r.status, ...(r.status < 300 ? {} : { message: r.body.error.message }) }));
}
const OPEN = [{ status: 201 }, { status: 200 }];
const REFUSED = [{ status: 400, message: SHARED_NAMES_NO_APP }, { status: 400, message: SHARED_NAMES_NO_APP }];

describe('sharing an entry that names an app of this node in plain words', () => {
    it.each(['cellar-plan', 'attic-plan', 'crew-plan', 'nothing-plan'])('does not say whether %s is an app here', async (name) => {
        for (const as of [owner, agent]) {
            auth = as;
            expect(await shares(`The page of ${name} did it`)).toEqual(OPEN);
        }
    });

    it.each(['harbour-desk', 'garden-plan'])('is refused for %s, which the reporter may list', async (name) => {
        for (const as of [owner, agent]) {
            auth = as;
            expect(await shares(`The page of ${name} did it`)).toEqual(REFUSED);
        }
    });

    it('is refused for an organism\'s app once the reporter is a member', async () => {
        await storage.createMembership({ id: 'm1', organismId: ORG, ghii: 'alice', role: 'member', status: 'active', joinedAt: T } as never);
        expect(await shares('The page of crew-plan did it')).toEqual(REFUSED);
    });
});

it('an account address is refused for its shape, the same for an account that is not there', async () => {
    expect(await shares(`Written by bob@${NODE}`)).toEqual(REFUSED);
    expect(await shares(`Written by nobody-here@${NODE}`)).toEqual(REFUSED);
});

describe('a report under an entry its owner keeps private from the agent', () => {
    async function plant(way_out?: object): Promise<void> {
        await storage.setMemory({
            key: 'packages/appdev-pitfalls/data/zebra', ownerGaii: ALICE, visibility: 'private', tags: ['knowledge-entry', 'pitfall'], ttlHours: null, version: 1, createdAt: T, updatedAt: T,
            value: {
                title: 'Secret', symptom: 's', resolution: 'r', model: 'm', category: 'data', slug: 'zebra', applies_to: [], severity: 'warn', status: 'active',
                reported_by: ALICE, created: T, updated: T, ...(way_out ? { way_out } : {}),
            },
        } as MemoryRecord);
    }
    const kept = { kind: 'fix', ref: 'wish-secret-plan' };
    const entry = async () => (await storage.getMemory(ALICE, 'packages/appdev-pitfalls/data/zebra'))!.value as { way_out?: object };

    it('answers the same whether that entry has a way out or not, and keeps the one it has', async () => {
        auth = agent;
        const answers: unknown[] = [];
        for (const way of [kept, undefined]) {
            await plant(way);
            const r = await report({ slug: 'zebra' });
            expect(r.status).toBe(200);
            expect(JSON.stringify(r.body)).not.toContain('wish-secret-plan');
            answers.push({ way_out: r.body.data.way_out, warnings: r.body.data.warnings });
            if (way) expect((await entry()).way_out).toEqual(kept);
        }
        expect(answers[0]).toEqual(answers[1]);
    });

    it('answers the way out the agent sent, and the owner still reads the one that is kept', async () => {
        auth = agent;
        await plant(kept);
        const sent = { kind: 'keep', ref: 'Nothing can tell the two apart.' };
        expect((await report({ slug: 'zebra', way_out: sent })).body.data.way_out).toEqual(sent);
        auth = owner;
        await plant(kept);
        expect((await report({ slug: 'zebra' })).body.data.way_out).toEqual(kept);
    });
});

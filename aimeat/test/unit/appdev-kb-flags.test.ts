/**
 * @file test/unit/appdev-kb-flags.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description PATCH /v1/appdev/pitfalls/learned/:category/:slug through the real router
 *   (routes/appdev-pitfalls.ts, services/appdev/kb.ts setPitfallFlags). An agent marks and re-checks
 *   the entries of its owner; who may read an entry it reads as absent stays the owner's to change, by
 *   the shared rule (services/owner-scope/scope-read.ts), and the answer carries no words of it. An entry
 *   about one app is not shared here either, with the report's own reason. The flags are written on
 *   the version that was read.
 * @usage cd aimeat && pnpm exec vitest run test/unit/appdev-kb-flags.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { MemoryRecord } from '../../src/storage/interface.js';
import { appdevPitfallsRouter } from '../../src/routes/appdev-pitfalls.js';
import { SHARED_NAMES_NO_APP } from '../../src/services/appdev/internal/kb-quality.js';
import { READ_AS_OWNER_NOTE } from '../../src/services/owner-scope/scope-read.js';
import { setThisNodeId } from '../../src/utils/gaii.js';

const NODE = 'test-node';
const ALICE = `alice@${NODE}`;
const BOT = `bot#alice@${NODE}`;
const config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'http://localhost:40050' } as AimeatConfig;
const KEY = 'packages/appdev-pitfalls/data/zebra';
const PATH = '/v1/appdev/pitfalls/learned/data/zebra';

const owner = { sub: 'alice', owner: 'alice', roles: ['owner'] };
const agent = { sub: BOT, owner: 'alice', roles: ['agent'], scopes: ['memory:read', 'memory:write'] };
const agentAsOwner = { ...agent, scopes: [...agent.scopes, 'memory:read-as-owner'] };

let storage: SqliteStorage;
let server: http.Server;
let base = '';
let auth: object = owner;

beforeEach(async () => {
    setThisNodeId(NODE);
    storage = new SqliteStorage(':memory:');
    const now = '2026-01-01T00:00:00.000Z';
    await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: now });
    await storage.createAgent({ name: 'bot', owner: 'alice', gaii: BOT, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: [], createdAt: now, lastSeen: now } as never);
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.auth = auth as never; next(); });
    app.use(appdevPitfallsRouter(config, storage));
    server = app.listen(0);
    base = `http://localhost:${(server.address() as AddressInfo).port}`;
});
afterEach(() => { server.close(); });

async function plant(ownerGaii: string, visibility: MemoryRecord['visibility'], over: Record<string, unknown> = {}): Promise<void> {
    const now = '2026-01-02T00:00:00.000Z';
    await storage.setMemory({
        key: KEY, ownerGaii, visibility, tags: ['knowledge-entry', 'pitfall'], ttlHours: null, version: 1, createdAt: now, updatedAt: now,
        value: {
            title: 'Secret zebra title', symptom: 'secret symptom', resolution: 'secret resolution', model: 'm', category: 'data', slug: 'zebra',
            applies_to: ['app'], severity: 'warn', status: 'active', reported_by: ownerGaii, created: now, updated: now, ...over,
        },
    } as MemoryRecord);
}

async function patch(as: object, body: object): Promise<{ status: number; body: any }> {
    auth = as;
    const r = await fetch(base + PATH, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
}
const stored = async (gaii = ALICE) => (await storage.getMemory(gaii, KEY))!;

describe('an agent and an entry its owner keeps private', () => {
    it.each([{ share: true }, { share: false }])('does not change who may read it: %j', async (flags) => {
        await plant(ALICE, 'private');
        const r = await patch(agent, { ...flags, status: 'outdated' });
        expect(r.status).toBe(403);
        expect(r.body.error.code).toBe('SCOPE_DENIED');
        expect(r.body.error.message).toContain('memory:read-as-owner');
        const rec = await stored();
        expect(rec.visibility).toBe('private');
        expect(rec.version).toBe(1);
    });

    it('marks it and re-checks it; the answer holds no words of it', async () => {
        await plant(ALICE, 'private');
        const r = await patch(agent, { status: 'outdated', retired_by: 'lint rule 7', verified: true });
        expect(r.status).toBe(200);
        expect(r.body.data.pitfall).toMatchObject({ key: KEY, category: 'data', slug: 'zebra', status: 'outdated', shared: false, note: READ_AS_OWNER_NOTE });
        expect(JSON.stringify(r.body)).not.toMatch(/secret/i);
        const rec = await stored();
        expect((rec.value as { status: string }).status).toBe('outdated');
        expect(rec.visibility).toBe('private');
    });

    it('that holds memory:read-as-owner acts as the owner does', async () => {
        await plant(ALICE, 'private');
        const r = await patch(agentAsOwner, { share: true });
        expect(r.status).toBe(200);
        expect(r.body.data.pitfall.title).toBe('Secret zebra title');
        expect((await stored()).visibility).toBe('public');
    });

    it('shares its own entry of the same key, not the hidden one', async () => {
        await plant(ALICE, 'private');
        await plant(BOT, 'owner', { title: 'The agent\'s own' });
        const r = await patch(agent, { share: true });
        expect(r.status).toBe(200);
        expect(r.body.data.pitfall.title).toBe('The agent\'s own');
        expect((await stored(BOT)).visibility).toBe('public');
        expect((await stored()).visibility).toBe('private');
    });
});

describe('sharing an entry', () => {
    it('is done at once by the owner and by an agent that reads it', async () => {
        await plant(ALICE, 'owner');
        const r = await patch(agent, { share: true, status: 'outdated' });
        expect(r.status).toBe(200);
        expect(r.body.data.pitfall).toMatchObject({ shared: true, status: 'outdated', title: 'Secret zebra title' });
        expect((await patch(owner, { share: false })).body.data.pitfall.shared).toBe(false);
        expect((await stored()).visibility).toBe('owner');
    });

    it.each([
        ['the app it points to', { app_ref: 'alice/notes.html' }],
        ['a file name in its text', { resolution: 'open alice/notes.html first' }],
    ])('is refused with the report\'s reason for %s', async (_what, over) => {
        await plant(ALICE, 'owner', over);
        const r = await patch(owner, { share: true, status: 'outdated' });
        expect(r.status).toBe(400);
        expect(r.body.error.code).toBe('INVALID_INPUT');
        expect(r.body.error.message).toBe(SHARED_NAMES_NO_APP);
        const rec = await stored();
        expect(rec.visibility).toBe('owner');
        expect((rec.value as { status: string }).status).toBe('active');
        // Everything else about it is still set.
        expect((await patch(owner, { status: 'outdated' })).status).toBe(200);
    });

    it.each([
        ['the app it points to', { app_ref: 'alice/notes.html' }, true],
        ['a file name in its text', { resolution: 'open alice/notes.html first' }, true],
        ['no app', {}, undefined],
    ])('the owner\'s list says before that it is about one app: %s', async (_what, over, expected) => {
        await plant(ALICE, 'owner', over);
        auth = owner;
        const r = await (await fetch(`${base}/v1/appdev/pitfalls/learned`)).json() as { data: { pitfalls: Array<{ names_app?: boolean }> } };
        expect(r.data.pitfalls).toHaveLength(1);
        expect(r.data.pitfalls[0]!.names_app).toBe(expected);
    });

    it('that is shared already takes its other flags, and can be made private again', async () => {
        await plant(ALICE, 'public', { app_ref: 'alice/notes.html' });
        expect((await patch(owner, { share: true, verified: true })).status).toBe(200);
        expect((await patch(owner, { share: false })).status).toBe(200);
        expect((await stored()).visibility).toBe('owner');
    });
});

describe('a flag set while the entry changes', () => {
    it('keeps the words written meanwhile', async () => {
        await plant(ALICE, 'owner');
        const list = storage.listMemoryForOwners.bind(storage);
        let once = true;
        storage.listMemoryForOwners = async (...args: Parameters<typeof list>) => {
            const rows = await list(...args);
            if (once) {
                once = false;
                const rec = await stored();
                await storage.setMemory({ ...rec, value: { ...(rec.value as object), resolution: 'the newer words' }, version: 2 });
            }
            return rows;
        };
        const r = await patch(owner, { status: 'outdated' });
        expect(r.status).toBe(200);
        const rec = await stored();
        expect(rec.value).toMatchObject({ status: 'outdated', resolution: 'the newer words' });
        expect(rec.version).toBe(3);
    });

    it('answers not found for an entry deleted meanwhile, and does not bring it back', async () => {
        await plant(ALICE, 'owner');
        const list = storage.listMemoryForOwners.bind(storage);
        storage.listMemoryForOwners = async (...args: Parameters<typeof list>) => {
            const rows = await list(...args);
            await storage.deleteMemory(ALICE, KEY);
            return rows;
        };
        expect((await patch(owner, { status: 'outdated' })).status).toBe(404);
        expect(await storage.getMemory(ALICE, KEY)).toBeNull();
    });
});

/**
 * @file test/unit/appdev-kb-report-hidden-entry.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A report of an app-building pitfall whose key the owner already keeps private
 *   (services/appdev/kb-report.ts), and a delete under such a key (services/appdev/kb.ts): an agent
 *   without memory:read-as-owner does not change who may read that entry, gets no words of it, and
 *   works on its own entry when it holds one under the same key. The owner and an agent that reads as
 *   the owner do as before.
 * @usage cd aimeat && pnpm exec vitest run test/unit/appdev-kb-report-hidden-entry.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { MemoryRecord } from '../../src/storage/interface.js';
import { appdevPitfallsRouter } from '../../src/routes/appdev-pitfalls.js';
import { setThisNodeId } from '../../src/utils/gaii.js';

const NODE = 'test-node';
const ALICE = `alice@${NODE}`;
const BOT = `bot#alice@${NODE}`;
const config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'http://localhost:40050', aiProvenance: false } as AimeatConfig;
const KEY = 'packages/appdev-pitfalls/data/zebra';
const owner = { sub: 'alice', owner: 'alice', roles: ['owner'] };
const agent = { sub: BOT, owner: 'alice', roles: ['agent'], scopes: ['memory:read', 'memory:write'] };
const agentAsOwner = { ...agent, scopes: [...agent.scopes, 'memory:read-as-owner'] };

let auth: object = agent;
let storage: SqliteStorage;
let server: http.Server;
let base = '';

beforeEach(async () => {
    auth = agent;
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
async function report(over: object = {}): Promise<{ status: number; body: any }> {
    const r = await fetch(`${base}/v1/appdev/pitfalls/learned`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'x', category: 'data', slug: 'zebra', title: 'The agent words', symptom: 'agent symptom', resolution: 'agent resolution', confirm_new: true, ...over }),
    });
    return { status: r.status, body: await r.json() };
}

const remove = async (): Promise<number> => (await fetch(`${base}/v1/appdev/pitfalls/learned/data/zebra`, { method: 'DELETE' })).status;

describe('an agent without memory:read-as-owner reports under a key its owner keeps private', () => {
    it.each([{ share: true }, { share: false }])('who may read the owner\'s entry stays: %j', async (over) => {
        await plant(ALICE, 'private');
        const r = await report(over);
        expect(r.status).toBe(403);
        expect(r.body.error.code).toBe('SCOPE_DENIED');
        expect(r.body.error.message).toContain('memory:read-as-owner');
        const rec = (await storage.getMemory(ALICE, KEY))!;
        expect(rec.visibility).toBe('private');
        expect(rec.version).toBe(1);
    });

    it('a report about one app, or one that says nothing of sharing, updates the entry and leaves it private', async () => {
        await plant(ALICE, 'private');
        expect((await report()).status).toBe(200);
        expect((await report({ app_ref: 'alice/zebra.html', title: 'About one app' })).status).toBe(200);
        const rec = (await storage.getMemory(ALICE, KEY))!;
        expect(rec.visibility).toBe('private');
        expect(rec.value).toMatchObject({ title: 'About one app' });
    });

    it.each([['the owner', owner], ['an agent that reads as the owner', agentAsOwner]])('%s shares it, and hears what had retired it', async (_who, as) => {
        auth = as;
        await plant(ALICE, 'private', { status: 'outdated', retired_by: 'lint rule 7' });
        const r = await report({ share: true });
        expect(r.status).toBe(200);
        expect(JSON.stringify(r.body.data.warnings)).toContain('lint rule 7');
        expect((await storage.getMemory(ALICE, KEY))!.visibility).toBe('public');
    });

    it('the answer holds no words of the hidden entry', async () => {
        await plant(ALICE, 'private', { status: 'outdated', retired_by: 'secret-reason' });
        const r = await report();
        expect(r.status).toBe(200);
        expect(JSON.stringify(r.body.data.warnings)).toContain('had been marked outdated');
        expect(JSON.stringify(r.body)).not.toMatch(/secret/i);
    });

    it('its own entry of the same key is the one it deletes', async () => {
        await plant(ALICE, 'private');
        await plant(BOT, 'owner', { title: 'The agent\'s first words' });
        expect(await remove()).toBe(200);
        expect(await storage.getMemory(BOT, KEY)).toBeNull();
        expect((await storage.getMemory(ALICE, KEY))!.value).toMatchObject({ title: 'Secret zebra title' });
    });

    it('its own entry of the same key is the one it updates', async () => {
        await plant(ALICE, 'private');
        await plant(BOT, 'owner', { title: 'The agent\'s first words' });
        const r = await report();
        expect(r.status).toBe(200);
        expect((await storage.getMemory(ALICE, KEY))!.value).toMatchObject({ title: 'Secret zebra title' });
        expect((await storage.getMemory(BOT, KEY))!.value).toMatchObject({ title: 'The agent words' });
    });
});

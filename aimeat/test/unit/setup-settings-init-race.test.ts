/**
 * @file test/unit/setup-settings-init-race.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description POST /v1/setup/settings saved a new node id and asked for the restart while a
 *   POST /v1/setup/init sent on the running settings was still in flight. The init must not create
 *   the first account on the node id the restart is about to drop (services/node/setup-env.ts v1.3.0,
 *   routes/setup.ts POST /v1/setup/settings; wish: ask the name and restart before the account).
 * @usage cd aimeat && pnpm exec vitest run test/unit/setup-settings-init-race.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-16 — Initial.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The init's password hash waits until the test lets it go, so the settings request lands while
// the init is in flight, as it does when the two arrive within the hash's own time.
let releaseHash: () => void = () => {};
let hashEntered: () => void = () => {};
const hashEnteredP = new Promise<void>(r => { hashEntered = r; });
const hashGate = new Promise<void>(r => { releaseHash = r; });
vi.mock('../../src/services/sign-in/password.js', async (orig) => {
    const real = await orig<typeof import('../../src/services/sign-in/password.js')>();
    return {
        ...real,
        hashPassword: async (p: string) => { hashEntered(); await hashGate; return real.hashPassword(p); },
    };
});

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setupRouter } from '../../src/routes/setup.js';
import { setupCodeGateFor } from '../../src/services/node/setup-code.js';
import { recordEnvFileAtStart } from '../../src/config/env-file-at-start.js';
import { setRestarter } from '../../src/services/node/lifecycle.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys } from '../../src/auth/jwt.js';

const VARS = ['AIMEAT_NODE_ID', 'AIMEAT_NODE_TYPE', 'AIMEAT_PORT', 'AIMEAT_GENESIS_URL'];
const saved: Record<string, string | undefined> = {};
let server: Server;
let base = '';
let storage: Storage;
let config: AimeatConfig;
let dir = '';
let restarts = 0;
let code = '';

beforeAll(async () => {
    config = { ...loadConfig().config, nodeId: 'old-node', baseUrl: 'https://node.example', setupAllowedIps: [] };
    for (const v of VARS) { saved[v] = process.env[v]; delete process.env[v]; }
    const kp = await generateKeyPair();
    await initNodeKeys(kp.publicKey, kp.privateKey);
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    dir = mkdtempSync(join(tmpdir(), 'setup-race-'));
    recordEnvFileAtStart({ loaded: null, writeTo: join(dir, '.env') });
    setRestarter(() => { restarts++; });
    code = setupCodeGateFor(config).issue();
    const app = express();
    app.use(express.json());
    app.use(setupRouter(config, storage));
    server = await new Promise<Server>(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 60_000);

afterAll(async () => {
    setRestarter(null);
    for (const v of VARS) { if (saved[v] === undefined) delete process.env[v]; else process.env[v] = saved[v]; }
    await new Promise<void>(r => server.close(() => r()));
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
});

const post = (path: string, body: unknown) => fetch(base + path, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});

describe('setup settings racing the first account', () => {
    it('the init in flight does not create the account on the node id the saved settings drop', async () => {
        const initP = post('/v1/setup/init', {
            setupCode: code, owner: { username: 'alice', password: 'Corr3ctHorse!x' },
        });
        await hashEnteredP;
        const settings = await post('/v1/setup/settings', { setupCode: code, nodeId: 'new-node' });
        const settingsBody = await settings.json() as { data?: { restarting?: boolean } };
        // The settings request is accepted: the new id is in the .env and the restart is asked for.
        expect(settings.status).toBe(202);
        expect(settingsBody.data?.restarting).toBe(true);
        expect(readFileSync(join(dir, '.env'), 'utf8')).toMatch(/AIMEAT_NODE_ID=.*new-node/);
        await new Promise(r => setTimeout(r, 50));
        expect(restarts).toBe(1);
        releaseHash();
        const init = await initP;
        const ghii = await storage.getGHII('alice@old-node');
        // Expected: no first account on the node id the restart is about to drop.
        expect({ initStatus: init.status, ghiiOnOldNodeId: ghii?.ghii ?? null }).toEqual({ initStatus: 409, ghiiOnOldNodeId: null });
    });
});

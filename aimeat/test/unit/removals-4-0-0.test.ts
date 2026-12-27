/**
 * @file test/unit/removals-4-0-0.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Every form node 4.0.0 removed is refused whatever the configuration says (Core 2026-11
 *   HTTP-08; ruling decision-core-2026-11-avoimet-kysymykset-ja-agenttien-automaattinen-l Q14).
 *
 *   The routes are the real routers on in-memory SQLite, mounted behind the request-id middleware
 *   that carries the Deprecation headers. Each removal is tested with the setting that kept it alive
 *   turned ON.
 *
 *   Covered: the owner-key sign-in, `?token=` on a WebSocket upgrade, the federation format without
 *   the audience proof, the optional relay claim, the legacy AI settings routes, the static TURN
 *   pair, costCapMorsels, and the config rows that kept each alive. GET and POST /v1/ai/settings are
 *   NOT removed (the daily budget, the per-app caps and the app allowlist have no other REST route),
 *   and are tested to answer.
 * @usage cd aimeat && pnpm exec vitest run test/unit/removals-4-0-0.test.ts
 * @version-history
 *   2026-12-25 — The sign-in, upgrade, AI settings and TURN cases have no 3.26.1 half either, and the
 *     version mock is gone: no refusal here asks the node's version.
 *   2026-12-25 — The federation cases (FED-09, FED-10) and the config rows have no 3.26.1 half: the
 *     source refuses the old form without asking the node's version.
 *   v1.3.0 — 2026-12-23 — The code behind the legacy AI settings routes is deleted (decision
 *     decision-security-review-portion-31-six-follow-up-changes-approved, D2): their 410 no longer reads
 *     the version or a setting, so the case that ran them as 3.26.1 now expects the 410, and the setting
 *     that kept them on is expected to be gone.
 *   v1.2.1 — 2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   v1.2.0 — 2026-10-13 — 3.26.1 refuses an owner signature from a key the node does not hold and issues
 *     no token; 4.0.0 refuses it as removed (4.0-testimuutokset.md §4 item 1).
 *   v1.1.0 — 2026-10-12 — The real AI routers: the three /v1/openrouter routes answer 410 at 4.0.0, and
 *     GET and POST /v1/ai/settings answer there, GET with limits.voice_msg_max_seconds.
 *   v1.0.0 — 2026-10-12 — Initial (wish-4-0-0-n-poistot-koodiin-versioporttina-ei-kommenttina).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { IncomingMessage } from 'node:http';

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair, sign } from '../../src/auth/keypair.js';
import { initNodeKeys, initRevocationStorage, issueJWT } from '../../src/auth/jwt.js';
import { initSessionAuth } from '../../src/auth/middleware.js';
import { initStats } from '../../src/services/stats.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { requestIdMiddleware } from '../../src/middleware/request-id.js';
import { authRouter } from '../../src/routes/auth.js';
import { authenticateUpgrade } from '../../src/auth/ws-upgrade.js';
import { audienceRefusal, deliveryRefusal } from '../../src/services/signed-node-request.js';
import { parsePeerRelayClaim } from '../../src/services/federation/relay-claim-policy.js';
import { relayGate } from '../../src/middleware/relay-gate.js';
import { openrouterRouter } from '../../src/routes/openrouter.js';
import { aiRouter } from '../../src/routes/ai.js';
import { turnEntryFor } from '../../src/services/realtime/turn-credentials.js';
import { saveWorkflow } from '../../src/services/workflow/store.js';
import { CONFIG_FIELDS } from '../../src/services/config/schema.js';

const NODE_ID = 'aimeat-removals-test';
const OWNER = 'removalowner';

let storage: Storage;
let config: AimeatConfig;
let server: http.Server;
let base = '';
let ownerPrivateKey = '';

async function post(path: string, body: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: any; headers: Headers }> {
    const res = await fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
    const text = await res.text();
    let parsed: unknown = text;
    try { parsed = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, body: parsed, headers: res.headers };
}

async function get(path: string, headers: Record<string, string> = {}): Promise<{ status: number; body: any; headers: Headers }> {
    const res = await fetch(`${base}${path}`, { headers });
    const text = await res.text();
    let parsed: unknown = text;
    try { parsed = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, body: parsed, headers: res.headers };
}

/** An owner session token, as the password sign-in mints one. */
async function ownerJwt(): Promise<string> {
    const sessionId = `sess-${Math.random().toString(36).slice(2)}`;
    const now = new Date();
    await storage.createSession({ sessionId, gaii: OWNER, owner: OWNER, issuedAt: now.toISOString(), expiresAt: new Date(now.getTime() + 600_000).toISOString() });
    return issueJWT({ sub: OWNER, owner: OWNER, node: NODE_ID, roles: ['owner'] }, 600, sessionId);
}

/** A fresh owner-key sign-in body: the owner signs owner + node id + timestamp. */
async function ownerKeyBody(): Promise<Record<string, string>> {
    const timestamp = new Date().toISOString();
    return { owner: OWNER, timestamp, signature: await sign(ownerPrivateKey, OWNER + NODE_ID + timestamp) };
}

beforeAll(async () => {
    setThisNodeId(null);
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    config = { ...loadConfig().config, nodeId: NODE_ID, baseUrl: 'https://node.test' };
    const nodeKeys = await generateKeyPair();
    await initNodeKeys(nodeKeys.publicKey, nodeKeys.privateKey);
    initSessionAuth(storage, config);
    initRevocationStorage(storage, NODE_ID);
    await initStats();

    const now = new Date().toISOString();
    const ownerKeys = await generateKeyPair();
    ownerPrivateKey = ownerKeys.privateKey;
    await storage.createOwner({ name: OWNER, displayName: OWNER, publicKey: ownerKeys.publicKey, roles: ['owner'], createdAt: now } as never);

    const app = express();
    app.use(express.json());
    app.use(requestIdMiddleware());
    // The removals' own settings are ON throughout, so no refusal here can come from a setting.
    const live: AimeatConfig = { ...config, ownerKeyLogin: true, wsQueryToken: true, federationRelayClaim: 'optional' };
    app.use(relayGate(live, storage, new Map()));
    app.use(authRouter(live, storage));
    // The real AI routers, mounted as routes-loader-ai.ts mounts them.
    app.use(openrouterRouter(live, storage));
    app.use(aiRouter(live, storage));
    app.get('/relayed', (_req, res) => { res.json({ ok: true }); });
    app.get('/turn', (_req, res) => {
        const entry = turnEntryFor({ turnServer: 'turn:turn.test:3478', turnUsername: 'u', turnCredential: 'c', turnSecret: null, turnTtlSeconds: 3600 },
            { kind: 'owner', anonymous: false, visitor: false, principal: `${OWNER}@${NODE_ID}` }, Date.now());
        res.json({ entry });
    });
    server = await new Promise<http.Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 60_000);

afterAll(async () => {
    server?.closeAllConnections();
    await new Promise((r) => server.close(() => r(null)));
    setThisNodeId(null);
});

describe('owner-key sign-in (AUTH-05)', () => {
    it('answers 410 OWNER_KEY_LOGIN_OFF although the setting is on', async () => {
        const r = await post('/v1/auth/token', await ownerKeyBody());
        expect(r.status).toBe(410);
        expect(r.body.error.code).toBe('OWNER_KEY_LOGIN_OFF');
        expect(r.body.error.details?.removed_in).toBe('4.0.0');
    });

    it('refuses a signature made with a key the node does not hold the same way, and issues no token', async () => {
        const foreign = await generateKeyPair();
        const timestamp = new Date().toISOString();
        const sessionsBefore = (await storage.listActiveSessions(OWNER)).length;
        const r = await post('/v1/auth/token', { owner: OWNER, timestamp, signature: await sign(foreign.privateKey, OWNER + NODE_ID + timestamp) });
        expect(r.status).toBe(410);
        expect(r.body.error.code).toBe('OWNER_KEY_LOGIN_OFF');
        expect(r.body.error.details?.removed_in).toBe('4.0.0');
        expect(r.body.data).toBeUndefined();
        expect((await storage.listActiveSessions(OWNER)).length).toBe(sessionsBefore);
    });
});

describe('?token= on a WebSocket upgrade (AUTH-24)', () => {
    it('refuses a valid session token with WS_QUERY_TOKEN_DISABLED', async () => {
        const request = { headers: {} } as IncomingMessage;
        const auth = await authenticateUpgrade(request, new URL(`http://node.test/v1/realtime/ws?room=r&token=${await ownerJwt()}`), 'realtime');
        expect(auth.outcome).toBe('refused');
        expect(auth.outcome === 'refused' && auth.code).toBe('WS_QUERY_TOKEN_DISABLED');
    });
});

describe('federation messages without the audience proof (FED-09)', () => {
    const unproven = { signed: 'x', audience: undefined, audienceSignature: undefined, publicKey: 'k', thisNodeId: NODE_ID };

    it('refuses a message and a delivery without the proof', async () => {
        expect((await audienceRefusal(unproven))?.code).toBe('AUDIENCE_REQUIRED');
        expect((await deliveryRefusal({ sourceNode: 'peer', signed: 'x', body: {}, publicKey: 'k', thisNodeId: NODE_ID }))?.code).toBe('AUDIENCE_REQUIRED');
    });

    it('the environment cannot turn the requirement off', () => {
        const saved = process.env.AIMEAT_FEDERATION_AUDIENCE_REQUIRED;
        process.env.AIMEAT_FEDERATION_AUDIENCE_REQUIRED = 'false';
        try {
            expect(loadConfig().config.federationAudienceRequired).toBe(true);
        } finally {
            if (saved === undefined) delete process.env.AIMEAT_FEDERATION_AUDIENCE_REQUIRED;
            else process.env.AIMEAT_FEDERATION_AUDIENCE_REQUIRED = saved;
        }
    });
});

describe('the optional relay claim (FED-10)', () => {
    it('refuses to keep one peer on optional', () => {
        expect(parsePeerRelayClaim('optional').ok).toBe(false);
    });

    it('refuses an unclaimed relay at the gate although the node setting says optional', async () => {
        const r = await get('/relayed', { 'x-forwarded-from': 'old-peer' });
        expect(r.status).toBe(403);
        expect(r.body.error.code).toBe('RELAY_CLAIM_REQUIRED');
    });
});

describe('the AI settings routes from before providers', () => {
    it('answers 410 GONE on each of the three /v1/openrouter routes', async () => {
        const auth = { Authorization: `Bearer ${await ownerJwt()}` };
        const calls: Array<[string, string]> = [
            ['GET', '/v1/openrouter/settings'], ['PUT', '/v1/openrouter/settings'], ['DELETE', '/v1/openrouter/settings'],
            ['GET', '/v1/openrouter/models'], ['POST', '/v1/openrouter/test'],
        ];
        for (const [method, path] of calls) {
            const res = await fetch(`${base}${path}`, { method, headers: { 'Content-Type': 'application/json', ...auth }, ...(method === 'GET' || method === 'DELETE' ? {} : { body: '{}' }) });
            const body = await res.json() as { error?: { code?: string; details?: { successor?: string } } };
            expect(res.status, `${method} ${path}`).toBe(410);
            expect(body.error?.code, `${method} ${path}`).toBe('GONE');
            expect(body.error?.details?.successor, `${method} ${path}`).toBe('/v1/ai/providers');
            expect(res.headers.get('x-aimeat-removed-in'), `${method} ${path}`).toBe('4.0.0');
            expect(res.headers.get('link') ?? '', `${method} ${path}`).toContain('</v1/ai/providers>; rel="successor-version"');
        }
    });

    it('keeps GET and POST /v1/ai/settings: the budget, the per-app caps and the voice limit', async () => {
        const auth = { Authorization: `Bearer ${await ownerJwt()}` };
        const saved = await post('/v1/ai/settings', { daily_budget_usd: 3, app_quotas: { drop: { daily_usd: 0.5 } } }, auth);
        expect(saved.status).toBe(200);
        expect(saved.body.data.saved).toBe(true);
        const r = await get('/v1/ai/settings', auth);
        expect(r.status).toBe(200);
        expect(r.headers.get('deprecation')).toBeNull();
        expect(r.body.data.daily_budget_usd).toBe(3);
        expect(r.body.data.app_quotas.drop.daily_usd).toBe(0.5);
        expect(r.body.data.limits.voice_msg_max_seconds).toBe(config.voiceMsgMaxSeconds);
    });

    it('refuses a caller without a session before the 410', async () => {
        const r = await get('/v1/openrouter/settings');
        expect(r.status).toBe(401);
    });

    it('has no setting that could keep them on', () => {
        expect(CONFIG_FIELDS.filter(f => f.dotPath === 'ai.legacy_settings_routes')).toEqual([]);
        expect(Object.keys(loadConfig().config)).not.toContain('aiLegacySettingsRoutes');
    });
});

describe('the static TURN pair', () => {
    it('is not served', async () => {
        const r = await get('/turn');
        expect(r.body.entry).toEqual({ urls: 'turn:turn.test:3478' });
    });
});

describe('costCapMorsels on a workflow', () => {
    const wf = {
        title: { en_US: 'Morsel cap' }, description: { en_US: 'the old field' },
        trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect', costCapMorsels: 5,
        steps: [{ id: 'ask', description: { en_US: 'Ask' }, required_to_function: 'none',
            action: { kind: 'human-input', question: { prompt: 'Go?', options: [{ id: 'go', label: 'Go' }] } } }],
    };

    it('refuses a save that sets it', async () => {
        const r = await saveWorkflow(storage, config, `${OWNER}@${NODE_ID}`, OWNER, 'cap-new', wf, `${OWNER}@${NODE_ID}`);
        expect(r.ok).toBe(false);
        expect((r.errors ?? []).join(' ')).toContain('costCapMorsels: removed in 4.0.0');
    });
});

describe('a live config change cannot bring a removed form back (HTTP-08)', () => {
    const row = (key: string) => CONFIG_FIELDS.find(f => f.key === key)!;

    it('refuses the values that kept each form alive, and still takes the safe values', () => {
        expect(row('federationRelayClaim').validate('optional')).toBe(false);
        expect(row('federationRelayClaim').validate('required')).toBe(true);
        expect(row('federationAudienceRequired').validate(false)).toBe(false);
        expect(row('federationAudienceRequired').validate(true)).toBe(true);
        expect(row('wsQueryToken').validate(true)).toBe(false);
        expect(row('wsQueryToken').validate(false)).toBe(true);
    });

    it('reads the environment that kept them on as off', () => {
        const keys = ['AIMEAT_OWNER_KEY_LOGIN', 'AIMEAT_WS_QUERY_TOKEN', 'AIMEAT_FEDERATION_RELAY_CLAIM'] as const;
        const saved = Object.fromEntries(keys.map(k => [k, process.env[k]]));
        process.env.AIMEAT_OWNER_KEY_LOGIN = 'true';
        process.env.AIMEAT_WS_QUERY_TOKEN = 'true';
        process.env.AIMEAT_FEDERATION_RELAY_CLAIM = 'optional';
        try {
            const c = loadConfig().config;
            expect([c.ownerKeyLogin, c.wsQueryToken, c.federationRelayClaim]).toEqual([false, false, 'required']);
        } finally {
            for (const k of keys) {
                if (saved[k] === undefined) delete process.env[k];
                else process.env[k] = saved[k];
            }
        }
    });
});

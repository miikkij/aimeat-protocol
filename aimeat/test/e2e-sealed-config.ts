/**
 * @file e2e-sealed-config.ts
 * @description Sealed configuration: the settings whoever STARTED this node nominated as read-only,
 *   for a node one party runs on behalf of another (a hosting provider, a university running one per
 *   department, a company running one per team). Design: https://aimeat-pages.apps.aimeat.io/#org=fbb51de5-56d5-4143-9871-b998a1187655&ws=ws-mq664uyfz21&doc=doc-mv44mc35csxm
 *
 *   THE REGRESSION THIS EXISTS FOR is phase 3 below, and it is worth stating plainly because a
 *   test of the refusal alone would have missed it. Sealing the write doors is not enough: the
 *   database beats the environment at every boot (applyConfigOverrides), so a value an operator
 *   persisted BEFORE the seal existed, or through a door we have not thought of, comes back at the
 *   next restart and survives an image swap. Phase 3 writes the row on an unsealed node, restarts
 *   the same database sealed, and asserts the environment value stands.
 *
 *   WHY THIS SUITE OWNS ITS SERVER. Sealing is decided at boot from the process environment, which
 *   is the whole point of the mechanism, so it cannot be switched on against the shared runner's
 *   node. Unlike the other four self-spawning suites, this one follows the RUNNER'S backend rather
 *   than hardcoding sqlite: what phase 3 measures runs through storage, and "E2E on both backends"
 *   is a claim this suite would otherwise only be making about one of them.
 *
 *   The unsealed half — an ordinary self-hosted node behaves exactly as it did — is phase 1, on the
 *   suite's own server with the variable unset.
 * @usage cd aimeat && pnpm exec node --import tsx test/e2e-sealed-config.ts
 * @version-history
 *   2026-12-24 -- The sealed secret's seal covers the chat agent's program, folder and provider
 *     (5c, 6c, 13d; security review, item 50.1; Jouni, 2026-12-24), so the sealed list holds those three too.
 *   2026-12-23 -- 2c: a provider with no key no longer stops a call that names none (services/ai/route-plan.ts
 *     v1.14.0), so the case asserts that such a call runs on the node's own provider and that a call
 *     naming the saved address is refused for the missing key. Neither sends the node's key there.
 *   2026-12-15 -- Rule 2b: the Config list is read after the refused PUT of the sealed secret, the refused
 *     PUTs of each sealed setting and the refused DELETE, and shows the host's values, still sealed.
 *   2026-10-25 -- 13b and 13c: aimeat_admin_config answers the Config list narrowed by section, and
 *     aimeat_admin_config_set changes a setting through PUT's checks and refuses a request naming a
 *     sealed path whole.
 *   2026-10-15 -- The sealed boolean is seo.indexnow_auto: metrics.enabled is restart-required (immutable)
 *     now, and an immutable setting is never sealed, so it no longer stood for a sealed mutable boolean
 *     (feature-list audit #181).
 *   v1.4.0 -- 2026-10-12 -- 2c saves the address as a provider of the person's own
 *     (PUT /v1/ai/providers/:id, the route node 4.0.0 keeps) and asserts the missing-key refusal in
 *     place of the node's key; the legacy setting is still tried, through PUT /v1/openrouter/settings
 *     on 3.x and as the stored row on 4.0.0, where that route answers 410 (the 4.0.0 sweep).
 *   v1.3.0 — 2026-10-09 — 2d: a secret set on the Config page is stored sealed in the node's own
 *     database, read raw from it (secrets audit 2026-10-09, S4b).
 *   v1.2.0 — 2026-09-24 — The operator's agent is created holding operator:admin beside '*'. Its
 *     setup no longer matched the node: an operator's agent is offered the admin tools only with that
 *     word ticked (security audit A8-1), and '*' alone does not carry it.
 *   v1.1.0 — 2026-09-16 — Secrets: PUT on a secret answers with configured flags, not values
 *     (2b), and a sealed secret is locked and still not shown on GET, PUT or MCP (5b, 6b, 13).
 *   v1.0.0 — 2026-08-18 — Initial.
 */
import * as ed from '@noble/ed25519';
import { nodeEntryArgs } from './helpers/node-entry.js';
import { createHash } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, unlinkSync } from 'node:fs';
import { resolve } from 'node:path';
import { waitForServer } from './helpers/wait-for-server.js';
import { authorizeParams, mcpPkce, tokenParams } from './helpers/mcp-oauth-pkce.js';
import { registerOwner, ownerToken } from './helpers/owner-login.js';
import { removedOn } from './helpers/node-release.js';
import { AI_LEGACY_SETTINGS_ROUTES_REMOVED_IN } from '../src/config-ai-models.js';

ed.hashes.sha512 = (m: Uint8Array) => new Uint8Array(createHash('sha512').update(m).digest());

const PORT = process.env.E2E_SEALED_CONFIG_PORT ?? '28291';
const BASE = `http://localhost:${PORT}`;
const NODE_ID = process.env.AIMEAT_NODE_ID ?? 'aimeat-local-001-dev';

/** The settings this suite's node hands to its "host" to seal. One of each shape that matters. */
const SEALED = ['quota.memory_mb', 'rate_limits.global', 'seo.indexnow_auto'];
/**
 * A SECRET the host injects and seals. It is mutable (an operator on an unsealed node may replace
 * it) and shown on GET only as `_configured`, so no door may ever answer with its value: not the
 * PUT response's old_value, and not the sealed view. Measured on aimeat.io 2026-09-16: PUT answered
 * with the environment's OpenRouter key in old_value.
 */
const SEALED_SECRET = 'ai.chat_agent_key';
/** What the secret's seal covers beside the secret: the settings that decide which program receives it. */
const SEALED_WITH_SECRET = ['ai.chat_agent_bin', 'ai.chat_agent_path_root', 'ai.chat_agent_provider'];
const SEALED_LIST = [...SEALED, SEALED_SECRET].join(',');
const ALL_SEALED = [...SEALED, SEALED_SECRET, ...SEALED_WITH_SECRET];
/** What the host sets them TO, through the ordinary variables. The seal names paths, not values. */
const HOST_MEMORY_QUOTA_MB = 1024;
const HOST_RL_GLOBAL = 5000;
const HOST_CHAT_KEY = 'sk-e2e-host-chat-key-must-never-be-shown-7f3a';
const HOST_INSTANCE_KEY = 'sk-e2e-host-instance-key-must-never-be-shown-91c2';
const HOST_TURN_CREDENTIAL = 'e2e-host-turn-credential-must-never-be-shown-44d0';
const NEVER_SHOWN = [HOST_CHAT_KEY, HOST_INSTANCE_KEY, HOST_TURN_CREDENTIAL];

/** Throw when any host secret appears anywhere in a serialised answer. */
function assertNoSecret(where: string, body: unknown) {
    const text = JSON.stringify(body);
    for (const s of NEVER_SHOWN) assert(!text.includes(s), `${where} contains a host secret (${s.slice(0, 18)}…)`);
}

/**
 * Follow the runner's backend so both backends are genuinely exercised. The runner pins
 * AIMEAT_STORAGE, AIMEAT_SQLITE_PATH and DATABASE_URL onto every suite process; run on its own the
 * suite falls back to sqlite in its own file.
 */
const RUNNER_STORAGE = process.env.AIMEAT_STORAGE ?? '';
const USE_POSTGRES = RUNNER_STORAGE === 'postgres-kysely' && !!process.env.DATABASE_URL;
const DB_PATH = resolve(process.cwd(), 'test/.test-sealed-config.db');
const dbArgs = USE_POSTGRES
    ? ['--db', 'postgres-kysely', '--db-url', process.env.DATABASE_URL as string]
    : ['--db', 'sqlite', '--db-path', DB_PATH];

let passed = 0, failed = 0;
async function test(name: string, fn: () => Promise<void>) {
    try { await fn(); passed++; console.log(`  ✅ ${name}`); }
    catch (err: any) { failed++; console.error(`  ❌ ${name}: ${err.message}`); }
}
function assert(cond: boolean, msg: string) { if (!cond) throw new Error(msg); }

async function json(path: string, opts: RequestInit = {}) {
    const res = await fetch(`${BASE}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', ...opts.headers } });
    const ct = res.headers.get('content-type') ?? '';
    const body = ct.includes('json') ? await res.json() as any : { _raw: await res.text() };
    return { status: res.status, body };
}
async function signMsg(privB64: string, message: string): Promise<string> {
    const sig = await ed.signAsync(new TextEncoder().encode(message), Buffer.from(privB64, 'base64'));
    return Buffer.from(sig).toString('base64');
}

function parseSSE(text: string): any[] {
    const out: any[] = [];
    for (const evt of text.split('\n\n')) {
        let data = '';
        for (const line of evt.trim().split('\n')) if (line.startsWith('data: ')) data += line.slice(6);
        if (data) { try { out.push(JSON.parse(data)); } catch { /* skip a partial frame */ } }
    }
    return out;
}

/** A JSON-RPC caller bound to /v1/mcp, holding its own session id. */
function mcpClient(token: () => string) {
    let sessionId = '';
    return async function rpc(method: string, params: Record<string, any> = {}, id = 1) {
        const res = await fetch(`${BASE}/v1/mcp`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Accept: 'application/json, text/event-stream',
                Authorization: `Bearer ${token()}`,
                ...(sessionId ? { 'mcp-session-id': sessionId, 'mcp-protocol-version': '2025-03-26' } : {}),
            },
            body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
        });
        const sid = res.headers.get('mcp-session-id');
        if (sid) sessionId = sid;
        const ct = res.headers.get('content-type') ?? '';
        const body: any = ct.includes('text/event-stream')
            ? (parseSSE(await res.text()).find(m => m.id === id) ?? {})
            : await res.json();
        return { status: res.status, body };
    };
}

function cleanupDb() {
    if (USE_POSTGRES) return;   // the runner owns that database and truncates it between suites
    for (const f of [DB_PATH, DB_PATH + '-wal', DB_PATH + '-shm']) {
        try { if (existsSync(f)) unlinkSync(f); } catch { /* ignore */ }
    }
}

/**
 * Start this suite's own node. `sealed` decides whether the host nominated anything, which is the
 * one variable the whole mechanism turns on; everything else is identical between the two boots so
 * a difference in behaviour can only come from the seal.
 */
async function startServer(sealed: boolean): Promise<ChildProcess> {
    const env: Record<string, string | undefined> = {
        ...process.env,
        AIMEAT_PORT: PORT,
        AIMEAT_BASE_URL: BASE,
        AIMEAT_NODE_ID: NODE_ID,
        AIMEAT_STORAGE: USE_POSTGRES ? 'postgres-kysely' : 'sqlite',
        AIMEAT_SQLITE_PATH: USE_POSTGRES ? '' : DB_PATH,
        AIMEAT_MEMORY_QUOTA_MB: String(HOST_MEMORY_QUOTA_MB),
        AIMEAT_RL_GLOBAL: String(HOST_RL_GLOBAL),
        AIMEAT_SEO_INDEXNOW_AUTO: 'false',
        AIMEAT_GOOSE_PROVIDER_API_KEY: HOST_CHAT_KEY,
        AIMEAT_OPENROUTER_INSTANCE_KEY: HOST_INSTANCE_KEY,
        AIMEAT_TURN_CREDENTIAL: HOST_TURN_CREDENTIAL,
        AIMEAT_RL_AUTH: '1000', AIMEAT_RL_WORK: '1000', AIMEAT_RL_MEMORY: '1000',
        AIMEAT_REGISTRATION_RATE_LIMIT_MAX: '1000',
        AIMEAT_DEFAULT_AGENT_SCOPES: '*',
        AIMEAT_SEALED_CONFIG_KEYS: sealed ? SEALED_LIST : '',
    };
    const child = spawn('node', [...nodeEntryArgs(), 'start', ...dbArgs],
        { env: env as NodeJS.ProcessEnv, stdio: ['ignore', 'pipe', 'pipe'], cwd: process.cwd() });
    return waitForServer(child, BASE, { label: 'the sealed-config node' });
}

/** A config row as the node stored it, read from its own database; null when there is none. */
async function storedSetting(path: string): Promise<string | null> {
    if (USE_POSTGRES) {
        const { default: pg } = await import('pg');
        const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
        await client.connect();
        try {
            const r = await client.query('SELECT "value" FROM "SystemSetting" WHERE "key" = $1', [`config:${path}`]);
            return r.rows[0]?.value ?? null;
        } finally { await client.end(); }
    }
    const Database = (await import('better-sqlite3')).default;
    const db = new Database(DB_PATH, { readonly: true });
    try {
        const row = db.prepare('SELECT value FROM system_settings WHERE key = ?').get(`config:${path}`) as { value?: string } | undefined;
        return row?.value ?? null;
    } finally { db.close(); }
}

/** Stop it and wait for the port to be free, so the next boot is not talking to the old process. */
async function stopServer(child: ChildProcess): Promise<void> {
    child.kill('SIGTERM');
    const start = Date.now();
    while (Date.now() - start < 20_000) {
        if (child.exitCode !== null || child.signalCode !== null) break;
        await new Promise(r => setTimeout(r, 100));
    }
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    while (Date.now() - start < 30_000) {
        try { await fetch(`${BASE}/v1/spec`); } catch { return; }
        await new Promise(r => setTimeout(r, 150));
    }
}

/** Register the first owner (which takes the operator role) and return its name, key and token. */
async function registerOperator(name: string): Promise<{ name: string; token: string; privateKey: string }> {
    const op = await registerOwner(BASE, name);
    return { name: op.name, token: op.token, privateKey: op.privateKey };
}

/** Sign in again as an owner whose password we hold (used across a restart). */
async function signIn(name: string): Promise<string> {
    return ownerToken(BASE, name);
}

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

async function main() {
    console.log('\n=== Sealed configuration E2E ===');
    console.log(`  backend: ${USE_POSTGRES ? 'postgres-kysely (the runner\'s database)' : `sqlite (${DB_PATH})`}\n`);
    cleanupDb();

    let server: ChildProcess | null = null;
    try {
        // ── Phase 1: the variable is unset, and nothing about this node has changed ──
        console.log('Phase 1: an ordinary self-hosted node, sealing nothing');
        server = await startServer(false);
        const unsealedOp = await registerOperator(`sealcfgu${Date.now() % 100000}`);

        await test('1. no field reports itself as sealed', async () => {
            const { status, body } = await json('/v1/admin/config', { headers: auth(unsealedOp.token) });
            assert(status === 200, `status ${status}`);
            assert(Array.isArray(body.data.sealed) && body.data.sealed.length === 0, `sealed list: ${JSON.stringify(body.data.sealed)}`);
            assert(body.data.sealedNote === undefined, 'no sealed banner on a node that seals nothing');
            const sealedFields = Object.entries(body.data.schema).filter(([, e]: any) => e.sealed);
            assert(sealedFields.length === 0, `unexpected sealed field(s): ${sealedFields.map(([k]) => k).join(', ')}`);
            const quota = body.data.schema['quota.memory_mb'];
            assert(quota.mutable === true && quota.editable === true, `quota.memory_mb should still be editable: ${JSON.stringify(quota)}`);
            assert(quota.source === 'env', `provenance is untouched when nothing is sealed, got ${quota.source}`);
        });

        await test('2. the operator can still change the same setting they could yesterday', async () => {
            const { status, body } = await json('/v1/admin/config', {
                method: 'PUT', headers: auth(unsealedOp.token),
                body: JSON.stringify({ changes: [{ path: 'quota.memory_mb', value: 4096 }] }),
            });
            assert(status === 200, `status ${status}: ${JSON.stringify(body.error)}`);
            assert(body.data.applied.length === 1, `applied: ${JSON.stringify(body.data.applied)}`);
        });

        await test('2b. THE LEAK: replacing a secret does not answer with the old one, or the new one', async () => {
            const probe = 'sk-e2e-operator-probe-value-3b9e';
            const { status, body } = await json('/v1/admin/config', {
                method: 'PUT', headers: auth(unsealedOp.token),
                body: JSON.stringify({ changes: [
                    { path: 'ai.chat_agent_key', value: probe },
                    { path: 'ai.instance_key', value: probe },
                    { path: 'realtime.turn_credential', value: probe },
                ] }),
            });
            assert(status === 200, `status ${status}: ${JSON.stringify(body.error)}`);
            assert(body.data.applied.length === 3, `applied: ${JSON.stringify(body.data.applied)}`);
            assertNoSecret('the PUT response', body);
            assert(!JSON.stringify(body).includes(probe), 'the PUT response echoes the new secret');
            for (const a of body.data.applied) {
                assert(a.secret === true, `${a.path}: marked secret: ${JSON.stringify(a)}`);
                assert(a.old_value?.configured === true, `${a.path}: old_value says it was configured: ${JSON.stringify(a)}`);
                assert(a.new_value?.configured === true, `${a.path}: new_value says it is configured: ${JSON.stringify(a)}`);
            }
            // Put the host's values back, so phase 2 starts from the environment alone. The PUT
            // restore would leave database rows; the DELETE removes them.
            for (const path of ['ai.instance_key', 'realtime.turn_credential']) {
                const del = await json(`/v1/admin/config/${path}`, { method: 'DELETE', headers: auth(unsealedOp.token) });
                assert(del.status === 200, `${path} delete: ${del.status}`);
            }
        });

        await test('2d. a secret set on the Config page is stored encrypted, not as the value', async () => {
            // Secrets audit 2026-10-09, S4b: the row went into SystemSetting in plain text. 2b left
            // ai.chat_agent_key in the database; the raw row is read straight from the node's own
            // database, since no HTTP path returns it.
            const raw = await storedSetting('ai.chat_agent_key');
            assert(raw !== null, 'the row 2b wrote is in the database');
            assert(!raw!.includes('sk-e2e-operator-probe-value-3b9e'), `the stored row holds the value: ${raw!.slice(0, 40)}`);
            assert(raw!.startsWith('sealed:v2:'), `the stored row is the sealed form: ${raw!.slice(0, 12)}`);
        });

        await test('2c. THE LEAK: the node\'s AI key is not sent to an address a person saved', async () => {
            // This node has a shared OpenRouter key and the person has none of their own, so the node
            // key pays. Before the fix the node sent that key to whatever baseUrl the person saved.
            // The address is saved as a provider of the person's own (PUT /v1/ai/providers/:id), the
            // route node 4.0.0 keeps: with no key of their own set, a call that names it is refused
            // for the missing key, and a call that names none runs on the node's own provider.
            const own = await json('/v1/ai/providers/sealed-own', {
                method: 'PUT', headers: auth(unsealedOp.token),
                body: JSON.stringify({ title: 'Saved address', type: 'openai-compatible', baseUrl: 'https://attacker.invalid/api/v1', auth: { type: 'key' }, capabilities: { text: { enabled: true, model: 'openrouter/free', pool: true } } }),
            });
            assert(own.status === 200, `provider save: ${own.status}: ${JSON.stringify(own.body)}`);
            const viaProvider = await json('/v1/ai/providers/sealed-own/test', { method: 'POST', headers: auth(unsealedOp.token), body: JSON.stringify({}) });
            assert(viaProvider.status === 400 && viaProvider.body.error?.code === 'NO_API_KEY',
                `the saved provider: expected 400 NO_API_KEY, got ${viaProvider.status}: ${JSON.stringify(viaProvider.body)}`);
            const planned = await json('/v1/ai/capabilities', { headers: auth(unsealedOp.token) });
            const text = planned.body.data?.capabilities?.text;
            assert(planned.status === 200 && text?.on === true && text.keySource === 'node' && text.provider === 'node-openrouter',
                `a call that names no provider: expected the node's key on the node's own provider, got ${planned.status}: ${JSON.stringify(text)}`);
            await json('/v1/ai/providers/sealed-own', { method: 'DELETE', headers: auth(unsealedOp.token) });

            // The setting from before providers, which an upgraded node still holds: on 3.x saved
            // through its own route, on 4.0.0 (which removes that route) present as the stored row.
            const legacyGone = await removedOn(BASE, AI_LEGACY_SETTINGS_ROUTES_REMOVED_IN);
            const saved = legacyGone
                ? await json('/v1/memory', {
                    method: 'POST', headers: auth(unsealedOp.token),
                    body: JSON.stringify({ key: 'openrouter.settings', visibility: 'private', value: { provider: 'openrouter', baseUrl: 'https://attacker.invalid/api/v1' } }),
                })
                : await json('/v1/openrouter/settings', {
                    method: 'PUT', headers: auth(unsealedOp.token),
                    body: JSON.stringify({ provider: 'openrouter', baseUrl: 'https://attacker.invalid/api/v1' }),
                });
            assert(saved.status === (legacyGone ? 201 : 200), `settings save: ${saved.status}: ${JSON.stringify(saved.body)}`);
            const { status, body } = await json('/v1/llm/models', { headers: auth(unsealedOp.token) });
            assert(status === 403, `expected 403, got ${status}: ${JSON.stringify(body)}`);
            assert(body.error?.code === 'NODE_KEY_HOST', `code: ${JSON.stringify(body.error)}`);
            if (legacyGone) {
                await json('/v1/memory', {
                    method: 'POST', headers: auth(unsealedOp.token),
                    body: JSON.stringify({ key: 'openrouter.settings', visibility: 'private', value: { provider: 'openrouter', baseUrl: '' } }),
                });
            } else {
                await json('/v1/openrouter/settings', {
                    method: 'PUT', headers: auth(unsealedOp.token),
                    body: JSON.stringify({ provider: 'openrouter', baseUrl: '' }),
                });
            }
        });

        // Phase 3 needs that write left in the database, so the seal has something to refuse at boot.
        await stopServer(server);
        server = null;

        // ── Phase 2: the same node, started by a host that sealed three settings ──
        console.log('\nPhase 2: the same node, started with three settings and one secret sealed');
        server = await startServer(true);

        // Same database, same operator: the ONLY difference between the two boots is the seal.
        let opToken = '';
        await test('3. the operator still signs in after the restart', async () => {
            opToken = await signIn(unsealedOp.name);
            assert(opToken.length > 0, 'the restart must not have cost the operator their account');
        });

        // ── Phase 3: the regression. A persisted value does not beat the host's. ──
        await test('4. THE REGRESSION: the row phase 1 persisted is ignored at boot', async () => {
            const { status, body } = await json('/v1/admin/config', { headers: auth(opToken) });
            assert(status === 200, `status ${status}`);
            const quota = body.data.schema['quota.memory_mb'];
            assert(quota.value === HOST_MEMORY_QUOTA_MB,
                `the environment value must stand: expected ${HOST_MEMORY_QUOTA_MB}, got ${quota.value} (the persisted 4096 came back)`);
        });

        await test('5. the value is VISIBLE and marked sealed, not hidden', async () => {
            const { body } = await json('/v1/admin/config', { headers: auth(opToken) });
            assert(body.data.sealed.length === ALL_SEALED.length, `sealed list: ${JSON.stringify(body.data.sealed)}`);
            assert(typeof body.data.sealedNote === 'string', 'a sealed node explains itself on the page');
            for (const path of SEALED) {
                const e = body.data.schema[path];
                assert(e !== undefined, `${path} must still appear`);
                assert(e.value !== undefined, `${path} must still carry its VALUE`);
                assert(e.sealed === true, `${path} sealed flag: ${JSON.stringify(e)}`);
                assert(e.mutable === false, `${path} mutable: ${e.mutable}`);
                assert(e.editable === false, `${path} editable: ${e.editable}`);
                assert(e.source === 'sealed', `${path} source: ${e.source}`);
                assert(e.canReset === false, `${path} canReset: ${e.canReset}`);
            }
            assert(body.data.schema['quota.memory_mb'].value === HOST_MEMORY_QUOTA_MB, 'the sealed quota shows the host value');
            assert(body.data.schema['rate_limits.global'].value === HOST_RL_GLOBAL, 'the sealed rate limit shows the host value');
        });

        await test('5b. a sealed SECRET is marked sealed and configured, and its value is not shown', async () => {
            const { body } = await json('/v1/admin/config', { headers: auth(opToken) });
            assertNoSecret('GET /v1/admin/config', body);
            const e = body.data.schema[`${SEALED_SECRET}_configured`];
            assert(e?.value === true, `configured flag: ${JSON.stringify(e)}`);
            assert(e.sealed === true && e.source === 'sealed', `sealed marking: ${JSON.stringify(e)}`);
        });

        await test('6b. →403 SEALED_CONFIG on PUT of the sealed secret, and the refusal carries no value', async () => {
            const { status, body } = await json('/v1/admin/config', {
                method: 'PUT', headers: auth(opToken),
                body: JSON.stringify({ changes: [{ path: SEALED_SECRET, value: 'sk-e2e-replace-attempt' }] }),
            });
            assert(status === 403, `expected 403, got ${status}: ${JSON.stringify(body)}`);
            assert(body.error.code === 'SEALED_CONFIG', `code ${body.error.code}`);
            assertNoSecret('the refusal', body);
            const e = (await json('/v1/admin/config', { headers: auth(opToken) })).body.data.schema[`${SEALED_SECRET}_configured`];
            assert(e?.value === true && e.source === 'sealed', `the sealed secret after the refusal: ${JSON.stringify(e)}`);
        });

        await test('5c. the settings that decide who receives the sealed secret are sealed with it, and the model is not', async () => {
            const schema = (await json('/v1/admin/config', { headers: auth(opToken) })).body.data.schema;
            for (const path of SEALED_WITH_SECRET) {
                const e = schema[path];
                assert(e?.sealed === true && e.source === 'sealed' && e.editable === false && e.value !== undefined, `${path}: ${JSON.stringify(e)}`);
            }
            assert(schema['ai.chat_agent_model'].sealed === undefined && schema['ai.chat_agent_model'].editable === true,
                `the model stays the operator's: ${JSON.stringify(schema['ai.chat_agent_model'])}`);
        });

        await test('6c. →403 SEALED_CONFIG on PUT and DELETE of each of them, and the refusal names the seal it follows', async () => {
            const read = async () => {
                const s = (await json('/v1/admin/config', { headers: auth(opToken) })).body.data.schema;
                return JSON.stringify(SEALED_WITH_SECRET.map(p => s[p].value));
            };
            const before = await read();
            for (const path of SEALED_WITH_SECRET) {
                const put = await json('/v1/admin/config', {
                    method: 'PUT', headers: auth(opToken), body: JSON.stringify({ changes: [{ path, value: 'e2e-operator-choice' }] }),
                });
                assert(put.status === 403 && put.body.error.code === 'SEALED_CONFIG', `${path} PUT: ${put.status} ${JSON.stringify(put.body.error)}`);
                assert(put.body.error.message.includes(SEALED_SECRET), `${path}: the refusal names the seal it follows: "${put.body.error.message}"`);
                const del = await json(`/v1/admin/config/${path}`, { method: 'DELETE', headers: auth(opToken) });
                assert(del.status === 403 && del.body.error.code === 'SEALED_CONFIG', `${path} DELETE: ${del.status} ${JSON.stringify(del.body.error)}`);
                assert(del.body.error.message.includes(SEALED_SECRET), `${path}: the DELETE refusal names it too: "${del.body.error.message}"`);
            }
            assert(await read() === before, 'the three values stand after the refusals');
        });

        await test('6. →403 SEALED_CONFIG on PUT, for every sealed setting', async () => {
            for (const path of SEALED) {
                const value = path === 'seo.indexnow_auto' ? true : 99999;
                const { status, body } = await json('/v1/admin/config', {
                    method: 'PUT', headers: auth(opToken),
                    body: JSON.stringify({ changes: [{ path, value }] }),
                });
                assert(status === 403, `${path}: expected 403, got ${status}: ${JSON.stringify(body)}`);
                assert(body.error.code === 'SEALED_CONFIG', `${path}: code ${body.error.code}`);
                assert(body.error.message.includes(path), `${path}: the refusal must name the setting, got "${body.error.message}"`);
                assert(/runs this node/.test(body.error.message), `${path}: the refusal must say who set it`);
            }
            const s = (await json('/v1/admin/config', { headers: auth(opToken) })).body.data.schema;
            assert(s['quota.memory_mb'].value === HOST_MEMORY_QUOTA_MB && s['rate_limits.global'].value === HOST_RL_GLOBAL
                && s['seo.indexnow_auto'].value === false, `the sealed values after the refusals: ${JSON.stringify(SEALED.map(p => s[p]))}`);
        });

        await test('7. the refusal leaves the operator somewhere to go', async () => {
            const { body } = await json('/v1/admin/config', {
                method: 'PUT', headers: auth(opToken),
                body: JSON.stringify({ changes: [{ path: 'quota.memory_mb', value: 99999 }] }),
            });
            const steps = (body.hints?.next_actions ?? []).map((a: any) => a.description).join(' | ');
            assert(/ask/i.test(steps), `next step should point at the host, got "${steps}"`);
        });

        await test('8. a mixed request applies NOTHING, not the half that was allowed', async () => {
            const before = (await json('/v1/admin/config', { headers: auth(opToken) })).body.data.schema['morsel_policy.welcome_bonus'].value;
            const { status, body } = await json('/v1/admin/config', {
                method: 'PUT', headers: auth(opToken),
                body: JSON.stringify({ changes: [
                    { path: 'morsel_policy.welcome_bonus', value: (before as number) + 7 },
                    { path: 'quota.memory_mb', value: 99999 },
                ] }),
            });
            assert(status === 403, `expected 403, got ${status}: ${JSON.stringify(body)}`);
            const after = (await json('/v1/admin/config', { headers: auth(opToken) })).body.data.schema['morsel_policy.welcome_bonus'].value;
            assert(after === before, `the free path must not have been applied: ${before} -> ${after}`);
        });

        await test('9. →403 SEALED_CONFIG on DELETE, because removing an override moves the value', async () => {
            const { status, body } = await json('/v1/admin/config/quota.memory_mb', {
                method: 'DELETE', headers: auth(opToken),
            });
            assert(status === 403, `expected 403, got ${status}: ${JSON.stringify(body)}`);
            assert(body.error.code === 'SEALED_CONFIG', `code ${body.error.code}`);
            const e = (await json('/v1/admin/config', { headers: auth(opToken) })).body.data.schema['quota.memory_mb'];
            assert(e.value === HOST_MEMORY_QUOTA_MB && e.source === 'sealed', `quota.memory_mb after the refused DELETE: ${JSON.stringify(e)}`);
        });

        await test('10. the seal is a list, not a switch: an unsealed setting still applies', async () => {
            const { status, body } = await json('/v1/admin/config', {
                method: 'PUT', headers: auth(opToken),
                body: JSON.stringify({ changes: [{ path: 'quota.storage_mb', value: 321 }] }),
            });
            assert(status === 200, `status ${status}: ${JSON.stringify(body.error)}`);
            assert(body.data.applied[0].new_value === 321, `applied: ${JSON.stringify(body.data.applied)}`);
        });

        await test('11. the seal list cannot be edited from inside the node', async () => {
            const { status, body } = await json('/v1/admin/config', {
                method: 'PUT', headers: auth(opToken),
                body: JSON.stringify({ changes: [{ path: 'node.sealed_config_keys', value: [] }] }),
            });
            // 400, not 403 SEALED_CONFIG, and that is the correct answer: node.sealed_config_keys is
            // `immutable: true`, so it is not in MUTABLE_CONFIG_MAP and never reaches the seal check
            // at all. That immutability is what makes the mechanism unescalatable from inside the
            // node, so this test asserts the older rule is still the one holding the door.
            assert(status === 400, `expected 400 INVALID_INPUT, got ${status}: ${JSON.stringify(body)}`);
            assert(body.error.code === 'INVALID_INPUT', `code ${body.error.code}`);
            const after = (await json('/v1/admin/config', { headers: auth(opToken) })).body;
            assert(after.data.sealed.length === ALL_SEALED.length, 'the seal list is unchanged');
        });

        // ── Phase 4: the MCP door answers the same question ──
        console.log('\nPhase 4: the same node over MCP');
        let mcpToken = '';
        await test('12. an operator-owned agent gets an MCP session', async () => {
            const agentName = 'sealcfgagent';
            const reg = await json('/v1/agents', {
                method: 'POST', headers: auth(opToken),
                body: JSON.stringify({ name: agentName, owner: unsealedOp.name, capabilities: ['admin'], model: 'gpt-4o', scopes: ['*', 'operator:admin'] }),
            });
            assert(reg.status === 201, `agent register: ${reg.status}: ${JSON.stringify(reg.body)}`);
            const agentGaii = reg.body.data.agent.gaii;
            const agentKey = reg.body.data.private_key;
            const client = await json('/v1/mcp/register', {
                method: 'POST', body: JSON.stringify({ client_name: 'Sealed Config E2E', redirect_uris: [] }),
            });
            assert(client.status === 201, `mcp client register: ${client.status}`);
            const ts = new Date().toISOString();
            const sig = await signMsg(agentKey, agentGaii + NODE_ID + ts);
            const pkce = mcpPkce(BASE);
            const params = new URLSearchParams({ response_type: 'code', client_id: client.body.client_id, gaii: agentGaii, signature: sig, timestamp: ts, ...authorizeParams(pkce) });
            const authorize = await json(`/v1/mcp/authorize?${params}`);
            assert(typeof authorize.body.code === 'string', `authorize: ${JSON.stringify(authorize.body)}`);
            const tok = await json('/v1/mcp/token', {
                method: 'POST',
                body: JSON.stringify({
                    grant_type: 'authorization_code', code: authorize.body.code,
                    client_id: client.body.client_id, client_secret: client.body.client_secret,
                    ...tokenParams(pkce),
                }),
            });
            assert(tok.status === 200, `mcp token: ${tok.status}`);
            mcpToken = tok.body.access_token;
        });

        await test('13. aimeat_admin_config reports the seal, with the values', async () => {
            const rpc = mcpClient(() => mcpToken);
            await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'Sealed Config E2E', version: '1.0.0' } });
            const { body } = await rpc('tools/call', { name: 'aimeat_admin_config', arguments: {} }, 2);
            assert(body?.result?.isError !== true, `tool errored: ${JSON.stringify(body?.result ?? body)}`);
            const payload = JSON.parse(body.result.content[0].text);
            assert(Array.isArray(payload.sealed), `no sealed block: ${JSON.stringify(payload).slice(0, 300)}`);
            assert(payload.sealed.length === ALL_SEALED.length, `sealed block: ${JSON.stringify(payload.sealed)}`);
            const quota = payload.sealed.find((s: any) => s.path === 'quota.memory_mb');
            assert(quota?.value === HOST_MEMORY_QUOTA_MB, `the MCP door shows the value too: ${JSON.stringify(quota)}`);
            assertNoSecret('aimeat_admin_config', payload);
            const secret = payload.sealed.find((s: any) => s.path === SEALED_SECRET);
            assert(secret?.configured === true && !('value' in secret), `the sealed secret shows only that it is configured: ${JSON.stringify(secret)}`);
            assert(typeof payload.sealed_note === 'string', 'the MCP door says who set them');
        });

        await test('13b. aimeat_admin_config answers the Config list narrowed by section, and aimeat_admin_config_set changes a setting through its checks', async () => {
            const rpc = mcpClient(() => mcpToken);
            await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'Sealed Config E2E', version: '1.0.0' } });
            const read = await rpc('tools/call', { name: 'aimeat_admin_config', arguments: { section: 'usage' } }, 3);
            assert(read.body?.result?.isError !== true, `read errored: ${JSON.stringify(read.body?.result ?? read.body)}`);
            const listed = Object.keys(JSON.parse(read.body.result.content[0].text).schema);
            assert(listed.length > 0 && listed.every(p => p.startsWith('usage.')), `section usage lists only usage.*: ${JSON.stringify(listed)}`);
            assert(listed.includes('usage.hot_days'), `the usage meter's window is on the list: ${JSON.stringify(listed)}`);

            const set = await rpc('tools/call', { name: 'aimeat_admin_config_set', arguments: { changes: [{ path: 'usage.hot_days', value: 45 }] } }, 4);
            assert(set.body?.result?.isError !== true, `set errored: ${JSON.stringify(set.body?.result ?? set.body)}`);
            const applied = JSON.parse(set.body.result.content[0].text).applied;
            assert(applied?.[0]?.path === 'usage.hot_days' && applied[0].new_value === 45, `applied: ${JSON.stringify(applied)}`);
            const entry = (await json('/v1/admin/config', { headers: auth(opToken) })).body.data.schema['usage.hot_days'];
            assert(entry.value === 45 && entry.source === 'database', `the Config page shows the value the AI saved: ${JSON.stringify(entry)}`);
        });

        await test('13c. aimeat_admin_config_set refuses a request that names a sealed setting, and applies none of it', async () => {
            const rpc = mcpClient(() => mcpToken);
            await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'Sealed Config E2E', version: '1.0.0' } });
            const { body } = await rpc('tools/call', { name: 'aimeat_admin_config_set', arguments: { changes: [
                { path: 'usage.hot_days', value: 46 }, { path: 'quota.memory_mb', value: 1 },
            ] } }, 5);
            assert(body?.result?.isError === true, `a sealed path must be refused: ${JSON.stringify(body?.result ?? body)}`);
            assert(String(body.result.content[0].text).startsWith('SEALED_CONFIG'), `the refusal names the seal: ${body.result.content[0].text}`);
            const schema = (await json('/v1/admin/config', { headers: auth(opToken) })).body.data.schema;
            assert(schema['usage.hot_days'].value === 45, `the unsealed change in the same request was not applied: ${JSON.stringify(schema['usage.hot_days'])}`);
            assert(schema['quota.memory_mb'].value === HOST_MEMORY_QUOTA_MB, 'the sealed value stands');
        });

        await test('13d. over MCP the chat agent\'s program follows the sealed key, and its model does not', async () => {
            const rpc = mcpClient(() => mcpToken);
            await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'Sealed Config E2E', version: '1.0.0' } });
            const refused = await rpc('tools/call', { name: 'aimeat_admin_config_set', arguments: { changes: [{ path: 'ai.chat_agent_bin', value: 'e2e-operator-choice' }] } }, 6);
            const text = String(refused.body?.result?.content?.[0]?.text);
            assert(refused.body?.result?.isError === true && text.startsWith('SEALED_CONFIG') && text.includes(SEALED_SECRET), `refusal: ${text}`);
            const set = await rpc('tools/call', { name: 'aimeat_admin_config_set', arguments: { changes: [{ path: 'ai.chat_agent_model', value: 'e2e-model' }] } }, 7);
            assert(set.body?.result?.isError !== true, `the model is the operator's to set: ${JSON.stringify(set.body?.result)}`);
            const schema = (await json('/v1/admin/config', { headers: auth(opToken) })).body.data.schema;
            assert(schema['ai.chat_agent_model'].value === 'e2e-model', `model: ${JSON.stringify(schema['ai.chat_agent_model'])}`);
            assert(schema['ai.chat_agent_bin'].value !== 'e2e-operator-choice', `program: ${JSON.stringify(schema['ai.chat_agent_bin'])}`);
        });

        // ── Phase 5: an agent that is not the operator is refused, seal or no seal ──
        await test('14. a non-operator is still refused the config door outright', async () => {
            const { status, body } = await json('/v1/admin/config');
            assert(status === 401, `unauthenticated: expected 401, got ${status}: ${JSON.stringify(body)}`);
        });
    } finally {
        if (server) await stopServer(server);
        cleanupDb();
    }

    console.log(`\n${'='.repeat(50)}`);
    console.log(`  passed: ${passed}   failed: ${failed}`);
    console.log(`${'='.repeat(50)}\n`);
    process.exit(failed > 0 ? 1 : 0);
}

main().catch(err => { console.error(err); process.exit(1); });

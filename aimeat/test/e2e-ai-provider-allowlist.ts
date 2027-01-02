/**
 * @file e2e-ai-provider-allowlist.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description AIMEAT_AI_PROVIDER_ALLOWLIST, on the two doors that decide where a decrypted AI key
 *   may be sent. .env.example says what the setting is for in as many words: restrict WHERE a
 *   decrypted AI key goes, so a poisoned baseUrl cannot carry it out. Every completion, image and
 *   transcription path asked that question through prepareAiCall. Two doors did not.
 *
 *   GET /v1/openrouter/models is the model picker's own door, and it sends the key in an
 *   Authorization header exactly as a completion does. PUT /v1/openrouter/settings stored the
 *   address without consulting the list at all, so a person could save a provider the node would
 *   then refuse to use, and find out later somewhere else.
 *
 *   Both are no-ops where no allowlist is configured, which is the default and what aimeat.io runs,
 *   so this suite spawns a node WITH one. That is the whole reason it owns a port: the setting is
 *   read from the environment at boot and cannot be changed per request.
 *
 *   No call leaves the machine. The allowed host is localhost and the port behind it is closed, so
 *   "got past the gate" is proved by a connection failure rather than by reaching a real provider.
 * @usage cd aimeat && pnpm exec node --import tsx test/run-e2e-ci.ts --test=e2e-ai-provider-allowlist
 * @version-history
 *   2027-01-02 -- An owner's own decision provider: refused at the save and at the call, kept at a listed host.
 *   2026-12-25 -- The old model picker is asserted gone; the branches for a 3.x node are gone.
 *   2026-12-15 -- Rule 2b: the provider saved inside the allowlist is read back on GET /v1/ai/providers.
 *   2026-10-16 -- The node(s) this suite starts follow the run's backend (test/helpers/own-node-db.ts); they were SQLite on both runs (QA audit P1-02).
 *   v1.1.0 -- 2026-10-12 -- Node 4.0.0 removes /v1/openrouter/settings and /models (the 4.0.0 sweep).
 *     The write half saves through PUT /v1/ai/providers/:id, which asks the same allowlist, and
 *     "wrote nothing" reads GET /v1/ai/providers (it had passed on 4.0.0 only because the legacy read
 *     answered 410). The read half adds the provider test (POST /v1/ai/providers/custom/test, a call
 *     to the predated row's address) on both releases, and keeps the legacy model picker's answer on
 *     3.x and its 410 GONE on 4.0.0.
 *   v1.0.0 — 2026-09-13 — Initial, with the two doors it covers.
 */
import { nodeEntryArgs } from './helpers/node-entry.js';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pinnedEnv } from './run-e2e-server.js';
import { ownNodeDb } from './helpers/own-node-db.js';
import { waitForServer } from './helpers/wait-for-server.js';
import { ownerSignIn } from './helpers/owner-login.js';
import { assert, finishWhenIdle, jsonAt, test } from './helpers/harness.js';

// 28420 is this suite's own port and 28421 is the closed one it points the allowed host at;
// check:suite-ports holds both. 28322/28323 were the first choice and belong to
// e2e-federation-settlements-sync, which that gate said out loud before this suite ever ran.
const PORT = process.env.E2E_AI_PROVIDER_ALLOWLIST_PORT ?? '28420';
const BASE = `http://localhost:${PORT}`;
const PASSWORD = 'AllowlistTest1234';

/** The one host this node's operator permits. Everything else must be refused at both doors. */
const ALLOWED_HOST = 'localhost';
/** Allowed by the list, and nothing listens there, so reaching it proves only that the gate passed. */
const ALLOWED_URL = 'http://localhost:28421/v1';
/** A perfectly ordinary provider address that this node's operator has not permitted. */
const OUTSIDE_URL = 'https://api.openai.com/v1';

const json = jsonAt(BASE);
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

const dbDir = mkdtempSync(join(tmpdir(), 'aimeat-ai-allowlist-'));
const DB_PATH = join(dbDir, 'ai-allowlist.db');

async function startServer(): Promise<ChildProcess> {
    const db = await ownNodeDb(PORT, { sqlitePath: DB_PATH });
    const target = { port: PORT, baseUrl: BASE, dbType: db.provider, dbPath: db.sqlitePath, dbUrl: db.dbUrl, external: false };
    const env: Record<string, string | undefined> = {
        ...process.env,
        ...pinnedEnv(target),
        ...db.env,
        AIMEAT_DEV_MODE: 'true',
        AIMEAT_TEST_MODE: 'true',
        // The point of this suite. Empty is the default everywhere else, and an empty list allows
        // every host, so without this line there is nothing here to prove.
        AIMEAT_AI_PROVIDER_ALLOWLIST: ALLOWED_HOST,
        AIMEAT_RL_OPENROUTER: '1000',
        AIMEAT_RL_GLOBAL: '10000',
        AIMEAT_RL_AUTH: '1000', AIMEAT_RL_MEMORY: '1000',
        AIMEAT_REGISTRATION_RATE_LIMIT_MAX: '1000',
    };
    const child = spawn('node', [...nodeEntryArgs(), 'start', ...db.args],
        { env: env as NodeJS.ProcessEnv, stdio: ['ignore', 'pipe', 'pipe'], cwd: process.cwd() });
    return waitForServer(child, BASE, { label: 'the allowlisted AI node' });
}

async function stopServer(child: ChildProcess): Promise<void> {
    if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGTERM');
        const timer = setTimeout(() => child.kill('SIGKILL'), 10_000);
        await once(child, 'exit');
        clearTimeout(timer);
    }
}

/** The owner's own provider the write door is tried with. */
const OWN_PROVIDER = 'allow-own';

/** Save a provider of the owner's own at `baseUrl` (PUT /v1/ai/providers/:id), with a key to protect. */
async function saveProvider(token: string, baseUrl: string) {
    return json(`/v1/ai/providers/${OWN_PROVIDER}`, {
        method: 'PUT', headers: auth(token),
        body: JSON.stringify({ title: 'Own provider', type: 'openai-compatible', baseUrl, auth: { type: 'key' }, capabilities: { text: { enabled: true, model: 'stub/model' } } }),
    });
}

/** Write the settings row straight to memory, which is how a row predating the allowlist exists. */
async function storeSettings(token: string, baseUrl: string) {
    return json('/v1/memory', {
        method: 'POST', headers: auth(token),
        body: JSON.stringify({
            key: 'openrouter.settings', visibility: 'private',
            value: { provider: 'custom', baseUrl, model: 'stub/model' },
        }),
    });
}

async function main() {
    console.log('\n=== AI provider allowlist E2E ===\n');
    const server = await startServer();
    let token = '';

    try {
        console.log('Phase 0: Setup');

        await test('an owner on a node whose operator permits one provider host', async () => {
            const name = `allowlist${Date.now() % 1000000}`;
            const reg = await json('/v1/ghii', {
                method: 'POST',
                body: JSON.stringify({ username: name, display_name: name, password: PASSWORD }),
            });
            assert(reg.status === 201, `register: ${reg.status} ${JSON.stringify(reg.body)}`);
            const tok = await ownerSignIn(BASE, name, PASSWORD);
            assert(tok.body.ok === true, `owner token: ${JSON.stringify(tok.body.error)}`);
            token = tok.body.data.token as string;
        });

        console.log('\nPhase 1: The write door refuses an address this node will not use');

        await test('saving a provider outside the allowlist is refused, and the refusal names the host', async () => {
            const r = await saveProvider(token, OUTSIDE_URL);
            assert(r.status === 403, `expected 403, got ${r.status} ${JSON.stringify(r.body)}`);
            assert(r.body.error?.code === 'PROVIDER_NOT_ALLOWED', `expected PROVIDER_NOT_ALLOWED, got ${r.body.error?.code}`);
            assert(String(r.body.error?.message).includes('api.openai.com'),
                `the message should name the host that was refused: ${r.body.error?.message}`);
        });

        await test('the refusal wrote nothing: no provider record was created', async () => {
            // Refuse before you write. A 403 that had already stored the address would leave the
            // node holding a provider it declines to use, which is the defect on the read door.
            const r = await json('/v1/ai/providers', { headers: auth(token) });
            assert(r.status === 200, `providers ${r.status} ${JSON.stringify(r.body?.error)}`);
            const saved = (r.body.data.providers as any[]).find(p => p.id === OWN_PROVIDER);
            assert(!saved, `the refused address was stored anyway: ${JSON.stringify(saved)}`);
        });

        await test('saving a provider inside the allowlist still works', async () => {
            const r = await saveProvider(token, ALLOWED_URL);
            assert(r.status === 200, `expected the save to succeed, got ${r.status} ${JSON.stringify(r.body)}`);
            const list = await json('/v1/ai/providers', { headers: auth(token) });
            const saved = (list.body.data.providers as any[]).find(p => p.id === OWN_PROVIDER);
            assert(saved && JSON.stringify(saved).includes(ALLOWED_URL), `the saved provider reads back: ${JSON.stringify(saved)}`);
        });

        console.log('\nPhase 2: The read door refuses to send the key to a host the list excludes');

        await test('a settings row that predates the allowlist does not get the key sent to it: the provider test is refused, and the old model picker is 410 GONE', async () => {
            // The write door only guards new writes. This row is what an existing account looks
            // like on the day an operator adds the setting, and it is why the read door needs its
            // own test rather than trusting the one on the way in.
            const w = await storeSettings(token, OUTSIDE_URL);
            assert(w.status === 201, `storing the row directly: ${w.status} ${JSON.stringify(w.body)}`);

            // The row becomes the owner's provider `custom` on the first read (provider-store.ts),
            // and a test of it is a call to its address: refused before anything is sent.
            const t = await json('/v1/ai/providers/custom/test', { method: 'POST', headers: auth(token), body: JSON.stringify({ capability: 'text' }) });
            assert(t.status === 403, `provider test: expected 403, got ${t.status} ${JSON.stringify(t.body)}`);
            assert(t.body.error?.code === 'PROVIDER_NOT_ALLOWED', `provider test: expected PROVIDER_NOT_ALLOWED, got ${t.body.error?.code}`);

            const r = await json('/v1/openrouter/models', { headers: auth(token) });
            assert(r.status === 410 && r.body.error?.code === 'GONE', `the model picker's legacy route: expected 410 GONE, got ${r.status} ${JSON.stringify(r.body?.error)}`);
        });

        await test('an allowed host gets past the gate, and fails on its own merits instead, on the provider test; the old model picker is 410 GONE', async () => {
            // Nothing listens on 28421, so the only thing this proves is that the allowlist let the
            // call through: a connection failure is a different answer from a refusal, and telling
            // the two apart is the whole assertion.
            const w = await storeSettings(token, ALLOWED_URL);
            assert(w.status === 200, `storing the allowed row: ${w.status}`);

            const t = await json('/v1/ai/providers/custom/test', { method: 'POST', headers: auth(token), body: JSON.stringify({ capability: 'text' }) });
            assert(t.status === 502 && t.body.error?.code === 'PROVIDER_ERROR', `provider test: an allowed host with nothing listening answered ${t.status}: ${JSON.stringify(t.body)}`);

            const r = await json('/v1/openrouter/models', { headers: auth(token) });
            assert(r.status === 410 && r.body.error?.code === 'GONE', `the model picker's legacy route: expected 410 GONE, got ${r.status} ${JSON.stringify(r.body?.error)}`);
        });

        console.log('\nPhase 3: An owner\'s own decision provider follows the same list');

        const decider = (url: string) => json('/v1/ai/decide/providers/allow-decider', {
            method: 'PUT', headers: auth(token),
            body: JSON.stringify({ title: 'Own decider', kind: 'local', url, model: 'stub-1', auth: { type: 'none' } }),
        });
        const ask = () => json('/v1/ai/decide', {
            method: 'POST', headers: auth(token),
            body: JSON.stringify({ provider: 'allow-decider', state: 'The sky was clear.', questions: { sky: { type: 'noul', instructions: 'The sky was clear.' } }, cache: false }),
        });
        const deciders = async () => ((await json('/v1/ai/decide/providers', { headers: auth(token) })).body.data.providers as any[]).filter(p => p.id === 'allow-decider');

        await test('a decision provider at a host outside the list is refused, and nothing is stored', async () => {
            const r = await decider('http://127.0.0.1:28421/v1/systemone');
            assert(r.status === 403 && r.body.error?.code === 'PROVIDER_NOT_ALLOWED', `expected 403 PROVIDER_NOT_ALLOWED, got ${r.status} ${JSON.stringify(r.body?.error)}`);
            assert(String(r.body.error.message).includes('127.0.0.1'), `the message names the host: ${r.body.error.message}`);
            assert((await deciders()).length === 0, 'the refused provider was stored anyway');
        });

        await test('one at a listed host is saved, read back and called: the closed port answers, not the list', async () => {
            const r = await decider('http://localhost:28421/v1/systemone');
            assert(r.status === 200, `save: ${r.status} ${JSON.stringify(r.body?.error)}`);
            assert((await deciders()).length === 1, 'the saved provider does not read back');
            const a = await ask();
            assert(a.status === 502 && a.body.error?.code === 'PROVIDER_ERROR', `call: ${a.status} ${JSON.stringify(a.body?.error)}`);
        });

        await test('one stored with an address outside the list is refused at the call', async () => {
            const row = (await json('/v1/memory/decide.providers.allow-decider', { headers: auth(token) })).body.data;
            const w = await json('/v1/memory', {
                method: 'POST', headers: auth(token),
                body: JSON.stringify({ key: 'decide.providers.allow-decider', visibility: 'private', value: { ...row.value, url: 'http://127.0.0.1:28421/v1/systemone' } }),
            });
            assert(w.status === 200, `storing the row directly: ${w.status} ${JSON.stringify(w.body?.error)}`);
            const stored = await json('/v1/memory/decide.providers.allow-decider', { headers: auth(token) });
            assert(stored.body.data.value.url.includes('127.0.0.1'), `the row holds the other address: ${JSON.stringify(stored.body.data?.value)}`);
            const a = await ask();
            assert(a.status === 403 && a.body.error?.code === 'PROVIDER_NOT_ALLOWED', `call: ${a.status} ${JSON.stringify(a.body?.error)}`);
        });
    } finally {
        await stopServer(server);
        try { rmSync(dbDir, { recursive: true, force: true }); } catch { /* the OS keeps the handle a moment on Windows */ }
    }

    finishWhenIdle();
}

main().catch(err => { console.error(err); process.exit(1); });

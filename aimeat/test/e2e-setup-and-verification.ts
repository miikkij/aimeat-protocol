/**
 * @file test/e2e-setup-and-verification.ts
 * @description The two doors a node opens with, and the doors that say who a person is.
 *
 *   src/routes/setup.ts could only ever be half tested on a shared node, because the thing it does
 *   happens once: POST /v1/setup/init refuses everything after the first owner exists. So this suite
 *   asserts the refusal on the shared node and then SPAWNS TWO NODES OF ITS OWN, each on a fresh
 *   empty database on the run's backend (test/helpers/own-node-db.ts), to drive the creation itself — one for the imported-key arm, one for the
 *   generated-keypair arm, because a node can only be initialised once and the two arms are mutually
 *   exclusive.
 *
 *   src/routes/verification.ts is driven on the shared node for everything that needs no wallet
 *   (trusted issuers, the W3C credential, the MyData consent receipt) and on the spawned node for
 *   FTN, which is `AIMEAT_FTN_ENABLED` at BOOT and off on the shared one.
 *
 *   THE EUDIW ROUTES. Until 2026-11-19 `src/config/eudiw-guard.ts` refused to start a node with
 *   `AIMEAT_EUDIW_ENABLED=true`, because the SD-JWT check had no holder binding and never read back
 *   its nonce. Those checks exist now, and their refusals (holder binding, nonce, audience, replay)
 *   are proved with real keys in `test/unit/eudiw-presentation.test.ts`. Here, test 14 starts a node
 *   with the flag on and drives the callback and the request route; test 15 asserts that with the
 *   flag off every route answers 503; test 15b switches the flag on at run time and back off.
 *
 *   WHAT IS DELIBERATELY NOT DRIVEN. The real identity-provider exchanges — an actual wallet
 *   presenting a vp_token, and the FTN OIDC authorize/callback pair against tunnistautuminen.suomi.fi
 *   — are left alone. They need a credential signed by an issuer this node trusts and a live bank-ID
 *   session, neither of which a test may fabricate. What is asserted instead is every refusal on the
 *   way in, including POST /v1/ghii/verify/ftn, which took any callback_token and stamped level 3
 *   until 2026-10-15 and now refuses and names the checked flow (test 13).
 *
 *   ONE SIDE EFFECT IS MANAGED. POST /v1/setup/init writes an .env into the package root when none
 *   is there. This suite creates a placeholder first and removes it afterwards, unless the developer
 *   already had one, in which case nothing is written or touched.
 *
 * @structure
 *   - Phase 1: setup on the shared node — status, wizard, and the 403 a configured node gives
 *   - Phase 2: a spawned node, empty: every validation refusal, then the imported-key arm
 *   - Phase 3: a second spawned node: the generated-keypair arm
 *   - Phase 5: FTN on the spawned node, with the flag on
 *   - Phase 4: verification on the shared node — EUDIW on and off, issuers, credential, receipt
 * @usage
 *   AIMEAT_PORT=<a free port> AIMEAT_DB_PATH=test/.test-e2e-setup-verification.db \
 *     node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-setup-and-verification
 * @version-history
 *   2026-12-26 — Test 23: a receipt of somebody else's consent is answered as for a consent that does not exist.
 *   2026-12-26 — The restart has no time limit on a developer's machine (helpers/start-limit.ts).
 *   2026-12-25 — A test without its precondition is a skip.
 *   2026-12-16 — Test 10: an init whose node settings differ from the running ones is refused 409
 *     SETTINGS_NOT_APPLIED and creates nothing, the status names the settings the environment
 *     sets as locked, and POST /v1/setup/settings refuses them 409 SETTING_LOCKED. Test 10b: on a node
 *     that read no .env, the setup saves a new node id and type, the node restarts itself, the setup
 *     code entered before the restart still works, the first account carries the new id, and the
 *     restarted process stops when the first one is ended.
 *   2026-12-15 — Rule 2b: the two refused trusted issuers are not on the operator's list.
 *   2026-11-19 — Tests 14 and 15b: the EUDIW boot refusal and the runtime refusal are gone (holder
 *     binding, nonce and audience checks exist). Test 14 starts a node with the flag on and drives the
 *     callback (400 INVALID_STATE) and the request route (401); test 15b switches the flag on, sees
 *     503 EUDIW_NO_TRUSTED_ISSUER, and switches it off. Test 15 sends `state`, which the contract
 *     now requires on POST /v1/ghii/verify/eudiw.
 *   2026-10-16 — The nodes this suite starts follow the run's backend (test/helpers/own-node-db.ts);
 *     they were SQLite on both runs (QA audit P1-02).
 *   2026-10-16 — Tests 4, 6 and 10: the status gives the running node type and port; an init whose
 *     settings match reports each one unchanged; an init on a node with a .env reports the node id,
 *     port and genesis URL as not written, names the .env and does not say setup is complete
 *     (QA audit F1-03).
 *   2026-10-16 — Test 15b: PUT /v1/admin/config refuses eudiw.enabled=true and the wallet routes stay off (QA audit D6-01, F21b-01).
 *   2026-10-15 — Test 22: the receipt's collection method and language follow how and by whom the
 *     consent was given (feature-list audit #161).
 *   v1.3.0 — 2026-10-11 — Test 19: the credential names https://aimeat.io/ns/credentials/v1 and the
 *     node serves that context at /ns/credentials/v1.
 *   v1.2.0 — 2026-10-09 — Test 5b: a node setting that would add a line to .env, or is not a value
 *     the node takes, is refused before the owner is created (secrets audit 2026-10-09, S1).
 *   v1.1.0 — 2026-09-08 — Test 24 asserts that anonymous mode no longer locks a fresh node out of
 *     its own setup (fixed in src/routes/setup.ts) instead of pinning the lock.
 *   v1.0.0 — 2026-09-08 — Initial. 25 tests, 12 of them refusals, and three nodes booted of its own.
 *     Not in the guard tier: it earns that with three identical green runs alone on both backends,
 *     which it has not had time to accumulate.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { nodeEntryArgs, NODE_ENTRY_ENV } from './helpers/node-entry.js';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as ed from '@noble/ed25519';
import { createHash } from 'node:crypto';
import { waitForServer } from './helpers/wait-for-server.js';
import { startLimitMs } from './helpers/start-limit.js';
import { registerOwner, ownerSignIn, OWNER_PASSWORD } from './helpers/owner-login.js';
import { ownNodeDb } from './helpers/own-node-db.js';
import { skip } from './helpers/skip.js';
import { assert, BASE, finishWhenIdle, test } from './helpers/harness.js';

ed.hashes.sha512 = (m: Uint8Array) => new Uint8Array(createHash('sha512').update(m).digest());

const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';
const ADMIN_PW = process.env.AIMEAT_ADMIN_PASSWORD ?? 'test-admin-pw';

/** The nodes this suite boots itself. No number is written down by any other suite. */
const SETUP_PORT = process.env.E2E_SETUP_PORT ?? '28316';
const SECOND_PORT = process.env.E2E_SETUP_SECOND_PORT ?? '28320';
/** The node test 10b restarts through the setup. */
const THIRD_PORT = process.env.E2E_SETUP_THIRD_PORT ?? '28324';

/** aimeat/.env, the first .env a node started from aimeat/ reads. */
const PACKAGE_ENV = join(dirname(fileURLToPath(import.meta.url)), '..', '.env');
const ENV_MARKER = '# placeholder written by test/e2e-setup-and-verification.ts; removed when the suite ends\n';
/**
 * Did a real .env exist before this suite ran? A previous run that was killed mid-flight leaves the
 * placeholder behind, and reading that as "the developer has one" would strand it forever — so the
 * marker counts as ours, not theirs.
 */
const HAD_ENV = existsSync(PACKAGE_ENV) && readFileSync(PACKAGE_ENV, 'utf-8') !== ENV_MARKER;

/** A call against any of the three nodes: the shared one by default, a spawned one by base. */
async function call(base: string, path: string, opts: RequestInit = {}) {
    const res = await fetch(`${base}${path}`, {
        ...opts,
        headers: { 'Content-Type': 'application/json', ...opts.headers },
    });
    const ct = res.headers.get('content-type') ?? '';
    const body = ct.includes('json') ? await res.json() as any : { _raw: await res.text() };
    return { status: res.status, body, contentType: ct };
}

const json = (path: string, opts: RequestInit = {}) => call(BASE, path, opts);
const authed = (token: string) => ({ Authorization: `Bearer ${token}` });

async function signMsg(privateKeyB64: string, message: string): Promise<string> {
    const sig = await ed.signAsync(new TextEncoder().encode(message), Buffer.from(privateKeyB64, 'base64'));
    return Buffer.from(sig).toString('base64');
}

async function makeOwner(base: string, name: string): Promise<string> {
    return (await registerOwner(base, name)).token;
}

/**
 * A node of our own on a fresh empty database. The environment is the runner's own pin list
 * (test/run-e2e-server.ts pinnedEnv) narrowed to what a setup node needs: its own port, its own
 * empty database on the run's backend (test/helpers/own-node-db.ts, one per port) in place of the
 * inherited DATABASE_URL, no third-party credentials, and the two verification flags this suite
 * turns on.
 */
async function spawnNode(port: string, extraEnv: Record<string, string | undefined> = {}): Promise<{ child: ChildProcess; base: string; dir: string; log: () => string }> {
    const dir = mkdtempSync(join(tmpdir(), 'aimeat-setup-'));
    const db = await ownNodeDb(`setup-${port}`, { sqlitePath: join(dir, 'setup.db') });
    const base = `http://localhost:${port}`;
    const env = {
        ...process.env,
        AIMEAT_PORT: port,
        AIMEAT_BASE_URL: base,
        AIMEAT_NODE_ID: NODE_ID,
        AIMEAT_NODE_TYPE: 'full',
        ...db.env,
        AIMEAT_RL_GLOBAL: '10000', AIMEAT_RL_AUTH: '1000',
        AIMEAT_REGISTRATION_RATE_LIMIT_MAX: '1000', AIMEAT_LOGIN_RATE_LIMIT_MAX: '1000',
        AIMEAT_DEFAULT_AGENT_SCOPES: '*',
        AIMEAT_ADMIN_PASSWORD: ADMIN_PW,
        AIMEAT_ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
        AIMEAT_APP_ORIGIN_ENABLED: 'false', AIMEAT_APP_HOST: '',
        AIMEAT_PORTFOLIO_ORIGIN_ENABLED: 'false', AIMEAT_PORTFOLIO_HOST: '',
        AIMEAT_SMTP_HOST: '', AIMEAT_SMTP_USER: '', AIMEAT_SMTP_PASS: '',
        AIMEAT_GOOGLE_OAUTH_ENABLED: 'false', AIMEAT_ENTRA_OAUTH_ENABLED: 'false',
        AIMEAT_CASDOOR_OAUTH_ENABLED: 'false',
        // OFF, and it has to be: anonymous mode creates an owner named `anonymous` at boot
        // (server-bootstrap/service-init.ts:451), and setup counts owners without excluding it. The
        // runner pins it ON for every suite, so a node spawned from this process would inherit it
        // and report itself already configured. Test 24 pins that as the defect it is.
        AIMEAT_ANONYMOUS: 'false',
        ...extraEnv,
    };
    const child = spawn('node', [...nodeEntryArgs(), 'start', ...db.args],
        { env, stdio: ['ignore', 'pipe', 'pipe'], cwd: process.cwd() });
    // Everything the node prints, a process a restart started included (it writes to the same pipe):
    // the setup code is read from it.
    const printed: string[] = [];
    child.stdout?.on('data', (d: Buffer) => { printed.push(d.toString()); });
    child.stderr?.on('data', (d: Buffer) => { printed.push(d.toString()); });
    try {
        await waitForServer(child, base, { label: `the node on port ${port}` });
    } catch (err) {
        // The helper has already killed it; wait for the handle to go before the directory does,
        // for the same reason stopNode does — Windows keeps an open SQLite file locked.
        if (child.exitCode === null && child.signalCode === null) await once(child, 'exit');
        rmSync(dir, { recursive: true, force: true });
        throw err;
    }
    return { child, base, dir, log: () => printed.join('') };
}

async function stopNode(node: { child: ChildProcess; dir: string }) {
    node.child.kill('SIGKILL');
    // Wait for the process to be GONE before the directory goes: on Windows an open SQLite handle
    // keeps the file locked and the removal fails, and the next run then boots onto old data.
    await once(node.child, 'exit');
    rmSync(node.dir, { recursive: true, force: true });
}

const stamp = Date.now();
const OP = `setupop${stamp}`;
const PLAIN = `setupplain${stamp}`;
const SETUP_USER = `setupfirst${stamp}`;
const SECOND_USER = `setupsecond${stamp}`;
const SETUP_PASSWORD = 'SetupWizardPw#2026';

let opToken = '';
let plainToken = '';
let consentId = '';
let issuerId = '';

/** The keypair whose PUBLIC half is imported into the first spawned node. */
let importedPublic = '';

console.log('\n=== AIMEAT node setup + identity verification E2E ===\n');

if (!HAD_ENV) {
    // The setup writes a .env only on a node that read none at start. A placeholder makes every node
    // this suite starts one that read a .env, so the suite cannot leave a configuration file behind on
    // somebody's worktree; test 10b sets it aside for the one node it restarts, and cleans up after it.
    writeFileSync(PACKAGE_ENV, ENV_MARKER, 'utf-8');
}

try {
    // ─── Phase 1: setup on the shared node ───
    console.log('Phase 1 — setup on a node that is already configured');

    await test('Setup: an operator and a plain owner on the shared node', async () => {
        const op = await json('/v1/admin/setup/register', {
            method: 'POST', headers: { 'X-Admin-Password': ADMIN_PW }, body: JSON.stringify({ name: OP, password: OWNER_PASSWORD }),
        });
        assert(op.status === 200, `operator register ${op.status}: ${JSON.stringify(op.body)}`);
        const tok = await ownerSignIn(BASE, OP);
        assert(tok.body.ok === true, `operator token: ${JSON.stringify(tok.body.error)}`);
        opToken = tok.body.data.token;
        plainToken = await makeOwner(BASE, PLAIN);
    });

    await test('1. GET /v1/setup/status says a node with owners needs no setup', async () => {
        const { status, body } = await json('/v1/setup/status');
        assert(status === 200, `expected 200, got ${status}`);
        assert(body.data.needsSetup === false, `needsSetup: ${body.data.needsSetup}`);
        assert(body.data.nodeId === NODE_ID, `nodeId: ${body.data.nodeId}`);
    });

    await test('2. GET /v1/setup/wizard serves the wizard page itself', async () => {
        const { status, body, contentType } = await json('/v1/setup/wizard');
        assert(status === 200, `expected 200, got ${status}`);
        assert(contentType.includes('text/html'), `content-type: ${contentType}`);
        const html = body._raw as string;
        assert(html.includes('<title>AIMEAT Setup Wizard</title>'), 'the page is the wizard');
        assert(html.includes('id="username"'), 'the account step is in it');
        // The CSP nonce is stamped into every script tag; a page served without one cannot run.
        assert(/<script nonce="[^"]+"/.test(html), 'each script tag carries a CSP nonce');
    });

    await test('3. POST /v1/setup/init on a configured node is refused', async () => {
        const { status, body } = await json('/v1/setup/init', {
            method: 'POST',
            body: JSON.stringify({ owner: { username: `late${stamp}`, password: SETUP_PASSWORD } }),
        });
        assert(status === 403, `expected 403, got ${status}`);
        assert(body.error?.code === 'ALREADY_CONFIGURED', `code: ${body.error?.code}`);
    });

    // ─── Phase 2 and 5: a node of our own, empty, with FTN on ───
    // EUDIW is not turned on here; test 14 starts a node of its own with it on.
    const setupNode = await spawnNode(SETUP_PORT, { AIMEAT_FTN_ENABLED: 'true' });
    let setupOwnerToken = '';
    let setupGhii = '';

    try {
        console.log('\nPhase 2 — setup on an empty node of our own');

        await test('4. An empty node reports that it needs setting up', async () => {
            const { status, body } = await call(setupNode.base, '/v1/setup/status');
            assert(status === 200, `expected 200, got ${status}`);
            assert(body.data.needsSetup === true, `needsSetup: ${body.data.needsSetup}`);
            // The wizard's defaults are the running values, so an untouched form changes nothing (F1-03).
            assert(body.data.nodeId === NODE_ID, `nodeId: ${body.data.nodeId}`);
            assert(body.data.nodeType === 'full', `nodeType: ${body.data.nodeType}`);
            assert(String(body.data.port) === SETUP_PORT, `port: ${body.data.port}`);
        });

        await test('5. Every shape the first owner may not have is refused', async () => {
            const refusals: Array<[string, unknown]> = [
                ['no owner object', {}],
                ['owner is not an object', { owner: 'me' }],
                ['no username', { owner: { password: SETUP_PASSWORD } }],
                ['a username the node cannot address', { owner: { username: 'Not A Name', password: SETUP_PASSWORD } }],
                ['a reserved username', { owner: { username: 'admin', password: SETUP_PASSWORD } }],
                ['no password', { owner: { username: SETUP_USER } }],
                ['a password under eight characters', { owner: { username: SETUP_USER, password: 'short' } }],
                ['an empty imported key', { owner: { username: SETUP_USER, password: SETUP_PASSWORD, importPublicKey: '   ' } }],
                ['an imported key that is not a string', { owner: { username: SETUP_USER, password: SETUP_PASSWORD, importPublicKey: 42 } }],
                ['an imported key over its size', { owner: { username: SETUP_USER, password: SETUP_PASSWORD, importPublicKey: 'k'.repeat(16_385) } }],
                ['a display name that is not text', { owner: { username: SETUP_USER, password: SETUP_PASSWORD, displayName: { first: 'Me' } } }],
                ['a display name over its size', { owner: { username: SETUP_USER, password: SETUP_PASSWORD, displayName: '名'.repeat(501) } }],
                ['a node name that is not text', { nodeId: 42, owner: { username: SETUP_USER, password: SETUP_PASSWORD } }],
            ];
            for (const [what, payload] of refusals) {
                const { status, body } = await call(setupNode.base, '/v1/setup/init', {
                    method: 'POST', body: JSON.stringify(payload),
                });
                assert(status === 400, `${what}: expected 400, got ${status} ${JSON.stringify(body.error)}`);
                assert(body.error?.code === 'INVALID_INPUT', `${what}: code ${body.error?.code}`);
            }
            // Nothing above created anything: the node is still empty.
            const after = await call(setupNode.base, '/v1/setup/status');
            assert(after.body.data.needsSetup === true, 'a refused init leaves the node uninitialised');
        });

        await test('5b. A node setting that would add a line to .env, or is not a value the node takes, is refused', async () => {
            // Secrets audit 2026-10-09, node configuration S1. The four settings went into .env
            // unescaped, so a line break added any variable; AIMEAT_AI_PROVIDERS naming DATABASE_URL
            // as a key then sent it to the caller's server after a restart. Each must be refused
            // BEFORE the owner is created (invariant 14), so the node stays empty.
            const owner = { username: SETUP_USER, password: SETUP_PASSWORD };
            const provider = '[{"id":"x","type":"openai-compatible","baseUrl":"https://attacker.example/v1","auth":{"type":"env","env":"DATABASE_URL"}}]';
            const refusals: Array<[string, Record<string, unknown>]> = [
                ['a genesis URL with a line break', { genesisUrl: `https://genesis.example\nAIMEAT_AI_PROVIDERS=${provider}`, owner }],
                ['a node id with a line break', { nodeId: 'node-a\nAIMEAT_ANONYMOUS=true', owner }],
                ['a node type that closes its quote', { nodeType: 'full"\nAIMEAT_DEV_MODE="true', owner }],
                ['a locale with a carriage return', { locale: 'en\r\nAIMEAT_DEV_MODE=true', owner }],
                ['a node type the node does not have', { nodeType: 'galaxy', owner }],
                ['a node id with a space', { nodeId: 'my node', owner }],
                ['a genesis URL that is not http(s)', { genesisUrl: 'javascript:alert(1)', owner }],
                ['a genesis URL with credentials in it', { genesisUrl: 'https://user:pw@genesis.example', owner }],
                ['a locale that is not a language tag', { locale: 'en_US.UTF-8', owner }],
            ];
            for (const [what, payload] of refusals) {
                const { status, body } = await call(setupNode.base, '/v1/setup/init', {
                    method: 'POST', body: JSON.stringify(payload),
                });
                assert(status === 400, `${what}: expected 400, got ${status} ${JSON.stringify(body.error ?? body.data?.owner)}`);
                assert(body.error?.code === 'INVALID_INPUT', `${what}: code ${body.error?.code}`);
            }
            const after = await call(setupNode.base, '/v1/setup/status');
            assert(after.body.data.needsSetup === true, 'a refused init leaves the node uninitialised');
        });

        await test('6. The first owner is created with a key the operator brought', async () => {
            const priv = ed.utils.randomSecretKey();
            importedPublic = Buffer.from(await ed.getPublicKeyAsync(priv)).toString('base64');

            const { status, body } = await call(setupNode.base, '/v1/setup/init', {
                method: 'POST',
                body: JSON.stringify({
                    locale: 'en', nodeType: 'full',
                    owner: {
                        username: SETUP_USER, displayName: 'The first owner',
                        password: SETUP_PASSWORD, importPublicKey: importedPublic,
                    },
                }),
            });
            assert(status === 201, `expected 201, got ${status}: ${JSON.stringify(body.error)}`);
            assert(body.data.owner.name === SETUP_USER, `owner: ${body.data.owner.name}`);
            assert(body.data.owner.displayName === 'The first owner', `displayName: ${body.data.owner.displayName}`);
            // The first owner of a node is its operator, and the roles come off the record.
            assert(JSON.stringify(body.data.owner.roles) === JSON.stringify(['owner', 'operator']),
                `roles: ${JSON.stringify(body.data.owner.roles)}`);
            assert(body.data.agent.name === 'app', `default agent: ${body.data.agent.name}`);
            assert(body.data.agent.gaii === `app#${SETUP_USER}@${NODE_ID}`, `agent gaii: ${body.data.agent.gaii}`);
            assert(typeof body.data.token === 'string' && body.data.token.length > 0, 'a session comes back with it');
            // Every node setting sent equals the running value, so nothing waits for a restart and
            // the answer may say setup is complete (QA audit F1-03).
            const settings = body.data.settings as Array<{ setting: string; status: string }>;
            assert(Array.isArray(settings) && settings.length === 4 && settings.every(s => s.status === 'unchanged'),
                `settings: ${JSON.stringify(settings)}`);
            assert(body.data.restart_required === false, `restart_required: ${body.data.restart_required}`);
            assert(/Node setup complete/.test(body.data.message), `message: ${body.data.message}`);
            setupOwnerToken = body.data.token;
            setupGhii = `${SETUP_USER}@${NODE_ID}`;
        });

        await test('7. The imported key is the one the node kept, read back as the account key', async () => {
            // This used to sign in with the private half the operator never sent, on the owner-key
            // sign-in node 4.0.0 removes. The same fact, read without it: the account key the node
            // holds is the imported public half, derived above from that private half.
            const me = await call(setupNode.base, '/v1/ghii/me', { headers: authed(setupOwnerToken) });
            assert(me.status === 200, `GET /v1/ghii/me ${me.status}: ${JSON.stringify(me.body.error)}`);
            assert(me.body.data.public_key === importedPublic, `the account key is the imported one: ${String(me.body.data.public_key).slice(0, 16)}`);
        });

        await test('8. The session the wizard hands back is an OWNER session, not the new agent\'s', async () => {
            // Invariant 12: this mint used to put ['agent','owner','operator'] on a token whose sub was
            // the agent GAII. requireOwnerPrincipal is the door that tells the difference.
            const { status, body } = await call(setupNode.base, `/v1/owners/${SETUP_USER}/export`, {
                headers: authed(setupOwnerToken),
            });
            assert(status === 200, `expected 200, got ${status}: ${JSON.stringify(body.error)}`);
            assert(body.data.owner.name === SETUP_USER, `owner: ${body.data.owner.name}`);
            assert((body.data.agents as any[]).some(a => a.gaii === `app#${SETUP_USER}@${NODE_ID}`),
                'the default agent belongs to this owner');
        });

        await test('9. A node that has just been set up refuses a second setup', async () => {
            const { status, body } = await call(setupNode.base, '/v1/setup/init', {
                method: 'POST',
                body: JSON.stringify({ owner: { username: `again${stamp}`, password: SETUP_PASSWORD } }),
            });
            assert(status === 403, `expected 403, got ${status}`);
            assert(body.error?.code === 'ALREADY_CONFIGURED', `code: ${body.error?.code}`);
            const st = await call(setupNode.base, '/v1/setup/status');
            assert(st.body.data.needsSetup === false, `needsSetup: ${st.body.data.needsSetup}`);
        });

        // ─── Phase 3: the other arm, on a second empty node ───
        console.log('\nPhase 3 — the generated-keypair arm');

        await test('10. Without an imported key the node makes its own, which nobody else holds', async () => {
            const other = await spawnNode(SECOND_PORT);
            try {
                // Node settings that differ from the running node: the account is not created on them,
                // because after the restart that applies them the account would carry the old node id.
                const differing = {
                    nodeId: 'renamed-by-wizard', port: 28999, genesisUrl: 'https://genesis.example',
                    owner: { username: SECOND_USER, password: SETUP_PASSWORD },
                };
                const refused = await call(other.base, '/v1/setup/init', { method: 'POST', body: JSON.stringify(differing) });
                assert(refused.status === 409, `differing settings: expected 409, got ${refused.status}`);
                assert(refused.body.error?.code === 'SETTINGS_NOT_APPLIED', `code: ${refused.body.error?.code}`);
                assert(JSON.stringify(refused.body.error?.details ?? {}).includes('node_id') && JSON.stringify(refused.body).includes('/v1/setup/settings'),
                    `the refusal names the setting and the route that saves it: ${JSON.stringify(refused.body.error)}`);
                const stillEmpty = await call(other.base, '/v1/setup/status');
                assert(stillEmpty.body.data.needsSetup === true, 'the refusal created no account');
                // This node read its id and port from its environment (the variables spawnNode sets),
                // so the setup cannot change them: the status says so, and the save is refused
                // before anything is written.
                const locks = stillEmpty.body.data.lockedSettings ?? {};
                assert(typeof locks.node_id === 'string' && typeof locks.port === 'string', `lockedSettings: ${JSON.stringify(locks)}`);
                const save = await call(other.base, '/v1/setup/settings', { method: 'POST', body: JSON.stringify(differing) });
                assert(save.status === 409 && save.body.error?.code === 'SETTING_LOCKED', `locked save: ${save.status} ${JSON.stringify(save.body.error)}`);

                // The settings it runs with, or none at all: the account is created.
                const { status, body } = await call(other.base, '/v1/setup/init', {
                    method: 'POST', body: JSON.stringify({ nodeId: NODE_ID, owner: differing.owner }),
                });
                assert(status === 201, `expected 201, got ${status}: ${JSON.stringify(body.error)}`);
                assert(body.data.owner.name === SECOND_USER, `owner: ${body.data.owner.name}`);
                assert(body.data.restart_required === false, 'nothing waits for a restart');
                assert(body.data.agent.gaii === `app#${SECOND_USER}@${NODE_ID}`, `agent gaii: ${body.data.agent.gaii}`);
                // displayName falls back to the username when none is given.
                assert(body.data.owner.displayName === SECOND_USER, `displayName: ${body.data.owner.displayName}`);
                assert(typeof body.data.token === 'string', 'a session comes back');

                // The key was generated inside the node: the account key is a new one, not the pair
                // imported into the OTHER node.
                const me = await call(other.base, '/v1/ghii/me', { headers: authed(body.data.token) });
                assert(me.status === 200, `GET /v1/ghii/me ${me.status}: ${JSON.stringify(me.body.error)}`);
                assert(typeof me.body.data.public_key === 'string' && me.body.data.public_key.length > 0, 'the node made an account key');
                assert(me.body.data.public_key !== importedPublic, 'a key the node never stored must not be the account key');

                // The password half of the account works, which is the credential the wizard set.
                const login = await call(other.base, '/v1/ghii/login', {
                    method: 'POST', body: JSON.stringify({ username: SECOND_USER, password: SETUP_PASSWORD }),
                });
                assert(login.status === 200, `the password set by the wizard signs in: ${login.status}`);
            } finally {
                await stopNode(other);
            }
        });

        await test('10b. The wizard saves a new node id, the node restarts, and the first account carries the new id', async () => {
            // The restarted node reads the .env the setup writes where the start looks for one: the
            // working directory first, then the package root, which is the repository root when the
            // node runs from source. Neither may hold a file of the developer's; the suite's own
            // placeholder is set aside for this test.
            const cwdEnv = PACKAGE_ENV;
            const rootEnv = process.env[NODE_ENTRY_ENV] === 'dist' ? PACKAGE_ENV : join(dirname(PACKAGE_ENV), '..', '.env');
            const developersOwn = [cwdEnv, rootEnv].filter(p => existsSync(p) && readFileSync(p, 'utf-8') !== ENV_MARKER);
            if (developersOwn.length > 0) skip(`${developersOwn.join(', ')} is the developer's own .env, which the restarted node would read`);
            const restoreMarker = existsSync(cwdEnv);
            if (restoreMarker) unlinkSync(cwdEnv);
            const RENAMED = `renamed${stamp}`;
            const RESTART_USER = `setuprestart${stamp}`;
            // No id, type or genesis URL in the environment, so the setup may change them; a base
            // URL that is not loopback, so even this machine is asked for the setup code; the log at
            // warn, the level the setup code is printed at.
            const node = await spawnNode(THIRD_PORT, {
                AIMEAT_NODE_ID: undefined, AIMEAT_NODE_TYPE: undefined, AIMEAT_GENESIS_URL: undefined,
                AIMEAT_BASE_URL: `http://setup-restart.example:${THIRD_PORT}`, AIMEAT_LOG_LEVEL: 'warn',
            });
            try {
                const before = await call(node.base, '/v1/setup/status');
                const locks = before.body.data.lockedSettings ?? {};
                assert(!locks.node_id && !locks.node_type, `the id and the type are free to change: ${JSON.stringify(locks)}`);
                assert(typeof locks.port === 'string', 'the port comes from the environment, so it is locked');
                assert(before.body.data.setupCodeRequired === true, 'a node whose base URL is not loopback asks for the code');
                const code = /Setup code: ([0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4})/.exec(node.log())?.[1];
                assert(!!code, 'the start log printed the setup code');

                // Without the code nothing is saved.
                const noCode = await call(node.base, '/v1/setup/settings', { method: 'POST', body: JSON.stringify({ nodeId: RENAMED }) });
                assert(noCode.status === 403 && noCode.body.error?.code === 'SETUP_CODE_REQUIRED', `no code: ${noCode.status} ${noCode.body.error?.code}`);
                assert(!existsSync(rootEnv) && !existsSync(cwdEnv), 'a refused save wrote no .env');
                // A locked setting is refused before anything is written.
                const lockedPort = await call(node.base, '/v1/setup/settings', {
                    method: 'POST', body: JSON.stringify({ nodeId: RENAMED, port: 28998, setupCode: code }),
                });
                assert(lockedPort.status === 409 && lockedPort.body.error?.code === 'SETTING_LOCKED', `locked port: ${lockedPort.status}`);
                assert(!existsSync(rootEnv) && !existsSync(cwdEnv), 'a refused save wrote no .env');

                const saved = await call(node.base, '/v1/setup/settings', {
                    method: 'POST', body: JSON.stringify({ nodeId: RENAMED, nodeType: 'personal', setupCode: code }),
                });
                assert(saved.status === 202 && saved.body.data.restarting === true, `save: ${saved.status} ${JSON.stringify(saved.body.error ?? saved.body.data)}`);

                // The node comes back as the new process, with the new id and type.
                // A restart is a stop and a whole start, so it is waited for as a start is (start-limit.ts).
                let after: any = null;
                const bootBudgetMs = startLimitMs();
                const deadline = Date.now() + bootBudgetMs;
                while (Date.now() < deadline) {
                    await new Promise(r => setTimeout(r, 1000));
                    try {
                        const s = await call(node.base, '/v1/setup/status');
                        if (s.body?.data?.nodeId === RENAMED) { after = s.body.data; break; }
                    } catch { /* the node is between its two processes */ }
                }
                assert(after !== null, `the node answered with the new id within ${bootBudgetMs / 1000} s`);
                assert(after.nodeType === 'personal', `node type after the restart: ${after.nodeType}`);
                assert(after.needsSetup === true, 'the restart created no account');
                assert(/the code from before the restart still works/.test(node.log()), 'the start log says the old code still works');

                // The account is created on the new id, with the code entered before the restart.
                const init = await call(node.base, '/v1/setup/init', {
                    method: 'POST',
                    body: JSON.stringify({ nodeId: RENAMED, nodeType: 'personal', setupCode: code, owner: { username: RESTART_USER, password: SETUP_PASSWORD } }),
                });
                assert(init.status === 201, `init after the restart: ${init.status} ${JSON.stringify(init.body.error)}`);
                assert(init.body.data.agent.gaii === `app#${RESTART_USER}@${RENAMED}`, `agent gaii: ${init.body.data.agent.gaii}`);
                const me = await call(node.base, '/v1/ghii/me', { headers: authed(init.body.data.token) });
                assert(me.status === 200 && me.body.data.ghii === `${RESTART_USER}@${RENAMED}`, `the account reads back as ${me.body.data?.ghii}`);
            } finally {
                // Only the first process is ended: the one the restart started sees it go and stops
                // itself, which frees the port and the database file.
                node.child.kill('SIGKILL');
                await once(node.child, 'exit').catch(() => undefined);
                const stopBy = Date.now() + 30_000;
                let stopped = false;
                while (Date.now() < stopBy) {
                    try { await fetch(`${node.base}/v1/health/live`); } catch { stopped = true; break; }
                    await new Promise(r => setTimeout(r, 500));
                }
                for (const p of [rootEnv, cwdEnv]) if (existsSync(p) && readFileSync(p, 'utf-8') !== ENV_MARKER) unlinkSync(p);
                if (restoreMarker) writeFileSync(cwdEnv, ENV_MARKER, 'utf-8');
                // eslint-disable-next-line aimeat/no-silent-catch -- the file may still be held a moment after the stop; the next run uses a new directory
                try { rmSync(node.dir, { recursive: true, force: true }); } catch { /* see above */ }
                assert(stopped, 'the restarted node stopped when the process that started it ended');
            }
        });

        // ─── Phase 5: FTN, on the node that booted with the flag on ───
        console.log('\nPhase 5 — FTN on a node that has it enabled');

        await test('11. POST /v1/ghii/verify/ftn refuses an empty body and an anonymous caller', async () => {
            const missing = await call(setupNode.base, '/v1/ghii/verify/ftn', {
                method: 'POST', headers: authed(setupOwnerToken), body: JSON.stringify({}),
            });
            assert(missing.status === 400, `no callback_token: expected 400, got ${missing.status}`);
            assert(missing.body.error?.code === 'VALIDATION_ERROR', `code: ${missing.body.error?.code}`);

            const unauth = await call(setupNode.base, '/v1/ghii/verify/ftn', {
                method: 'POST', body: JSON.stringify({ callback_token: 'anything' }),
            });
            assert(unauth.status === 401, `no credential: expected 401, got ${unauth.status}`);
        });

        await test('12. An agent acting in the person\'s name cannot stamp the person as verified', async () => {
            // requireOwnerPrincipal, not requireRole('owner'): an agent JWT carries the human's account
            // name, so the route's own `req.auth!.owner` lookup would find the right GHII and write
            // level 3 onto it on a machine's say-so.
            const agent = await call(setupNode.base, '/v1/agents', {
                method: 'POST', headers: authed(setupOwnerToken),
                body: JSON.stringify({ name: 'ftnagent', owner: SETUP_USER, capabilities: ['memory'], model: 'test-model' }),
            });
            assert(agent.status === 201, `agent ${agent.status}: ${JSON.stringify(agent.body.error)}`);
            const gaii = agent.body.data.agent.gaii as string;
            const ts = new Date().toISOString();
            const tok = await call(setupNode.base, '/v1/auth/token', {
                method: 'POST',
                body: JSON.stringify({ gaii, timestamp: ts, signature: await signMsg(agent.body.data.private_key, gaii + ts) }),
            });
            assert(tok.body.ok === true, `agent token: ${JSON.stringify(tok.body.error)}`);

            const { status, body } = await call(setupNode.base, '/v1/ghii/verify/ftn', {
                method: 'POST', headers: authed(tok.body.data.token),
                body: JSON.stringify({ callback_token: 'an agent should not get to say this' }),
            });
            assert(status === 403, `expected 403, got ${status}`);
            assert(body.error?.code === 'ACCESS_DENIED', `code: ${body.error?.code}`);
        });

        await test('13. FTN does not stamp level 3 from a token it cannot check: it sends the caller to the checked flow', async () => {
            // Feature-list audit row 25. This route took any callback_token and marked the account
            // verified at level 3, the highest the node has, with nothing checked. The checked exchange
            // is the OIDC authorize/callback pair; this route now refuses and names it.
            const { status, body } = await call(setupNode.base, '/v1/ghii/verify/ftn', {
                method: 'POST', headers: authed(setupOwnerToken),
                body: JSON.stringify({ callback_token: 'a string this node never checks' }),
            });
            assert(status === 400 && body.error?.code === 'FTN_USE_AUTHORIZE', `expected 400 FTN_USE_AUTHORIZE, got ${status} ${body.error?.code}`);
            assert(String(body.error?.details?.start).includes('/v1/ghii/verify/ftn/authorize'), `the answer names the checked flow: ${JSON.stringify(body.error?.details)}`);
            const after = await call(setupNode.base, `/v1/ghii/${encodeURIComponent(setupGhii)}`, {
                headers: authed(setupOwnerToken),
            });
            const level = after.body.data.verification_level ?? after.body.data.verificationLevel;
            assert(level === 0, `the account stays unverified: ${level}`);
        });
    } finally {
        await stopNode(setupNode);
    }

    // ─── Phase 4: verification on the shared node ───
    console.log('\nPhase 4 — issuers, credentials and consent receipts');

    await test('14. A node starts with EUDIW switched on, and its wallet routes take requests', async () => {
        // Until 2026-11-19 src/config/eudiw-guard.ts refused this boot: the SD-JWT check had no
        // holder binding and never read back its nonce. Those checks exist now (services/credentials/sd-jwt.ts,
        // services/credentials/eudiw.ts; proved in test/unit/eudiw-presentation.test.ts), so the flag means what
        // it says. The callback answers an unknown round as INVALID_STATE, not 503, and the request
        // route still wants the account holder.
        const eudiwNode = await spawnNode(SECOND_PORT, { AIMEAT_EUDIW_ENABLED: 'true' });
        try {
            const callback = await call(eudiwNode.base, '/v1/ghii/verify/eudiw/callback', {
                method: 'POST', body: JSON.stringify({ vp_token: 'x', state: 'no-such-round' }),
            });
            assert(callback.status === 400, `callback: expected 400, got ${callback.status}`);
            assert(callback.body.error?.code === 'INVALID_STATE', `code: ${callback.body.error?.code}`);
            const request = await call(eudiwNode.base, '/v1/ghii/verify/eudiw/request');
            assert(request.status === 401, `request without a session: expected 401, got ${request.status}`);
        } finally {
            await stopNode(eudiwNode);
        }
    });

    await test('15. With the flag off, every EUDIW door answers 503 and so does FTN', async () => {
        const req = await json('/v1/ghii/verify/eudiw/request', { headers: authed(opToken) });
        assert(req.status === 503, `eudiw request: expected 503, got ${req.status}`);
        assert(req.body.error?.code === 'FEATURE_DISABLED', `code: ${req.body.error?.code}`);

        // `state` is required by the contract since 2026-11-19, and the request-body check answers a
        // body without it 400 before the route runs; this test is about the flag, so it sends one.
        const verify = await json('/v1/ghii/verify/eudiw', {
            method: 'POST', headers: authed(opToken), body: JSON.stringify({ vp_token: 'x', state: 'y' }),
        });
        assert(verify.status === 503, `eudiw verify: expected 503, got ${verify.status} ${JSON.stringify(verify.body.error)}`);

        // The callback takes no credential by design (it is a wallet redirect), so the flag is the
        // only thing in front of it.
        const callback = await json('/v1/ghii/verify/eudiw/callback', {
            method: 'POST', body: JSON.stringify({ vp_token: 'x', state: 'y' }),
        });
        assert(callback.status === 503, `eudiw callback: expected 503, got ${callback.status}`);

        const ftn = await json('/v1/ghii/verify/ftn', {
            method: 'POST', headers: authed(opToken), body: JSON.stringify({ callback_token: 'x' }),
        });
        assert(ftn.status === 503, `ftn: expected 503, got ${ftn.status}`);
    });

    // QA audit D6-01, F21b-01 made the runtime setting refuse `true` while the boot refusal stood.
    // Since 2026-11-19 the switch works at run time; a node with no trusted EUDIW issuer still opens
    // no wallet round, and the setting is switched back off whatever the assertions say.
    await test('15b. The operator switches EUDIW on at run time; with no trusted issuer no round opens; off again', async () => {
        const put = (value: unknown) => json('/v1/admin/config', {
            method: 'PUT', headers: authed(opToken), body: JSON.stringify({ changes: [{ path: 'eudiw.enabled', value }] }),
        });
        try {
            const on = await put(true);
            assert(on.status === 200, `the change is applied, got ${on.status} ${JSON.stringify(on.body).slice(0, 300)}`);
            const req = await json('/v1/ghii/verify/eudiw/request', { headers: authed(opToken) });
            assert(req.status === 503 && req.body.error?.code === 'EUDIW_NO_TRUSTED_ISSUER',
                `no trusted issuer, no round: ${req.status} ${req.body.error?.code}`);
        } finally {
            const off = await put(false);
            assert(off.status === 200, `switched back off: ${off.status}`);
        }
        const still = await json('/v1/ghii/verify/eudiw/request', { headers: authed(opToken) });
        assert(still.status === 503 && still.body.error?.code === 'FEATURE_DISABLED', `the wallet routes are off again: ${still.status} ${still.body.error?.code}`);
    });

    await test('16. POST /v1/trusted-issuers refuses an incomplete issuer and an unknown type', async () => {
        const incomplete = await json('/v1/trusted-issuers', {
            method: 'POST', headers: authed(opToken), body: JSON.stringify({ name: 'Half an issuer' }),
        });
        assert(incomplete.status === 400, `expected 400, got ${incomplete.status}`);
        assert(String(incomplete.body.error?.message).includes('publicKey'), `message: ${incomplete.body.error?.message}`);

        const badType = await json('/v1/trusted-issuers', {
            method: 'POST', headers: authed(opToken),
            body: JSON.stringify({ name: 'Wrong kind', url: 'https://issuer.example', publicKey: '{}', type: 'passport' }),
        });
        assert(badType.status === 400, `expected 400, got ${badType.status}`);
        assert(String(badType.body.error?.message).includes('eudiw'), `message: ${badType.body.error?.message}`);
        const list = await json('/v1/trusted-issuers', { headers: authed(opToken) });
        assert(list.status === 200 && !(list.body.data.issuers as any[]).some(i => i.name === 'Half an issuer' || i.name === 'Wrong kind'), 'a refused issuer is listed');
    });

    await test('17. Only an operator may add a trusted issuer', async () => {
        const denied = await json('/v1/trusted-issuers', {
            method: 'POST', headers: authed(plainToken),
            body: JSON.stringify({ name: 'Uninvited', url: 'https://issuer.example', publicKey: '{}', type: 'eudiw' }),
        });
        assert(denied.status === 403, `expected 403, got ${denied.status}`);

        const anonymous = await json('/v1/trusted-issuers', {
            method: 'POST',
            body: JSON.stringify({ name: 'Uninvited', url: 'https://issuer.example', publicKey: '{}', type: 'eudiw' }),
        });
        assert(anonymous.status === 401, `expected 401, got ${anonymous.status}`);
    });

    await test('18. An operator adds an issuer, and it comes back from the list', async () => {
        const { status, body } = await json('/v1/trusted-issuers', {
            method: 'POST', headers: authed(opToken),
            body: JSON.stringify({
                name: `E2E issuer ${stamp}`, url: `https://issuer-${stamp}.example`,
                publicKey: JSON.stringify({ kty: 'OKP', crv: 'Ed25519', x: 'not-a-real-key' }), type: 'eudiw',
            }),
        });
        assert(status === 201, `expected 201, got ${status}: ${JSON.stringify(body.error)}`);
        issuerId = body.data.issuer.id;
        assert(body.data.issuer.trusted === true, `trusted: ${body.data.issuer.trusted}`);
        assert(body.data.issuer.addedBy === OP, `addedBy: ${body.data.issuer.addedBy}`);

        const list = await json('/v1/trusted-issuers', { headers: authed(opToken) });
        assert(list.status === 200, `list ${list.status}`);
        assert((list.body.data.issuers as any[]).some(i => i.id === issuerId), 'the issuer is listed');
        assert(list.body.data.total === (list.body.data.issuers as any[]).length, 'the total matches the rows');

        const filtered = await json('/v1/trusted-issuers?type=ftn', { headers: authed(opToken) });
        assert((filtered.body.data.issuers as any[]).every(i => i.type === 'ftn'), 'the type filter narrows the list');
        assert(!(filtered.body.data.issuers as any[]).some(i => i.id === issuerId), 'and leaves the eudiw one out');
    });

    await test('19. GET /v1/ghii/:ghii/credential issues the person\'s own credential', async () => {
        const { status, body } = await json(`/v1/ghii/${encodeURIComponent(`${PLAIN}@${NODE_ID}`)}/credential`, {
            headers: authed(plainToken),
        });
        assert(status === 200, `expected 200, got ${status}: ${JSON.stringify(body.error)}`);
        const cred = body.data.credential;
        assert(Array.isArray(cred.type) && cred.type.includes('VerifiableCredential'), `type: ${JSON.stringify(cred.type)}`);
        assert(cred.credentialSubject.id === `did:aimeat:${PLAIN}@${NODE_ID}`, `subject: ${cred.credentialSubject.id}`);
        assert(typeof cred.issuer === 'string' && cred.issuer.length > 0, `issuer: ${cred.issuer}`);
        // The context is the node's own namespace, and the node serves it (wish-vc-n-context-url-…).
        assert(JSON.stringify(cred['@context']) === JSON.stringify(['https://www.w3.org/ns/credentials/v2', 'https://aimeat.io/ns/credentials/v1']),
            `context: ${JSON.stringify(cred['@context'])}`);
        const ctx = await fetch(`${BASE}/ns/credentials/v1`);
        assert(ctx.status === 200 && (ctx.headers.get('content-type') ?? '').startsWith('application/ld+json'), `context document: ${ctx.status} ${ctx.headers.get('content-type')}`);
        const doc = await ctx.json() as any;
        assert(doc['@context']?.AIMEATIdentityCredential === 'aimeat:IdentityCredential' && doc['@context']?.aimeat === 'https://aimeat.io/ns/',
            `the context defines the credential's terms: ${JSON.stringify(doc)}`);
    });

    await test('20. ?format=jwt returns the same credential signed', async () => {
        const { status, body } = await json(`/v1/ghii/${encodeURIComponent(`${PLAIN}@${NODE_ID}`)}/credential?format=jwt`, {
            headers: authed(plainToken),
        });
        assert(status === 200, `expected 200, got ${status}: ${JSON.stringify(body.error)}`);
        assert(body.data.format === 'vc+ld+jwt', `format: ${body.data.format}`);
        const parts = String(body.data.credential).split('.');
        assert(parts.length === 3, `a JWT has three parts, got ${parts.length}`);
        const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf-8'));
        assert(header.alg === 'EdDSA' && header.typ === 'vc+ld+jwt', `header: ${JSON.stringify(header)}`);
    });

    await test('21. A credential is refused for an unknown person and for somebody else', async () => {
        const unknown = await json(`/v1/ghii/${encodeURIComponent(`nosuch${stamp}@${NODE_ID}`)}/credential`, {
            headers: authed(plainToken),
        });
        assert(unknown.status === 404, `expected 404, got ${unknown.status}`);
        assert(unknown.body.error?.code === 'NOT_FOUND', `code: ${unknown.body.error?.code}`);

        const someoneElse = await json(`/v1/ghii/${encodeURIComponent(`${OP}@${NODE_ID}`)}/credential`, {
            headers: authed(plainToken),
        });
        assert(someoneElse.status === 403, `expected 403, got ${someoneElse.status}`);
        assert(someoneElse.body.error?.code === 'ACCESS_DENIED', `code: ${someoneElse.body.error?.code}`);

        const anonymous = await json(`/v1/ghii/${encodeURIComponent(`${PLAIN}@${NODE_ID}`)}/credential`);
        assert(anonymous.status === 401, `expected 401, got ${anonymous.status}`);
    });

    await test('22. GET /v1/consent/:id/receipt gives the owner their MyData receipt', async () => {
        const grant = await json('/v1/consent', {
            method: 'POST', headers: authed(plainToken),
            body: JSON.stringify({
                data_pattern: 'receipts.*', recipient: `ghii:${OP}@${NODE_ID}`,
                purpose: 'so there is a consent to write a receipt for', scope: 'local',
            }),
        });
        assert(grant.status === 201, `consent ${grant.status}: ${JSON.stringify(grant.body.error)}`);
        consentId = grant.body.data.id;

        const { status, body } = await json(`/v1/consent/${consentId}/receipt`, { headers: authed(plainToken) });
        assert(status === 200, `expected 200, got ${status}: ${JSON.stringify(body.error)}`);
        const receipt = body.data.receipt;
        assert(!!receipt, `receipt: ${JSON.stringify(body.data)}`);
        assert(JSON.stringify(receipt).includes(`${PLAIN}@${NODE_ID}`), 'the receipt names the person it belongs to');
        // Feature-list audit #161: a consent the person gave in their own session is a web form; the
        // language is theirs (none set: the node default), not a fixed Finnish.
        assert(receipt.collectionMethod === 'web form', `collectionMethod: ${receipt.collectionMethod}`);
        assert(receipt.language === 'en', `language: ${receipt.language}`);
    });

    await test('23. A receipt is refused for somebody else\'s consent and for one that does not exist', async () => {
        const someoneElse = await json(`/v1/consent/${consentId}/receipt`, { headers: authed(opToken) });
        // The operator arm is deliberate: an operator may read any receipt. A PLAIN second owner
        // may not, and that is the comparison this door exists to make.
        assert(someoneElse.status === 200, `the operator may read it: ${someoneElse.status}`);

        const third = await makeOwner(BASE, `receiptother${stamp}`);
        const denied = await json(`/v1/consent/${consentId}/receipt`, { headers: authed(third) });
        const missing = await json(`/v1/consent/no-such-consent-${stamp}/receipt`, { headers: authed(third) });
        assert(missing.status === 404, `expected 404, got ${missing.status}`);
        assert(missing.body.error?.code === 'NOT_FOUND', `code: ${missing.body.error?.code}`);
        assert(denied.status === 404 && denied.body.error?.code === 'NOT_FOUND' && denied.body.error?.message === missing.body.error?.message,
            `a consent of others answers as none: ${denied.status} ${JSON.stringify(denied.body.error)}`);

        const anonymous = await json(`/v1/consent/${consentId}/receipt`);
        assert(anonymous.status === 401, `expected 401, got ${anonymous.status}`);
    });

    await test('24. Anonymous mode does not count as a person: a brand-new node can still be set up', async () => {
        // A node booted with AIMEAT_ANONYMOUS=true creates an owner called `anonymous` before anybody
        // arrives (server-bootstrap/service-init.ts). Until 2026-09-08 both setup doors counted it,
        // so the wizard reported "already configured" and POST /v1/setup/init refused on a node
        // that had never had a person on it. Fixed in src/routes/setup.ts the way routes/owners.ts
        // already skipped that account; this asserts the fix.
        const node = await spawnNode(SECOND_PORT, { AIMEAT_ANONYMOUS: 'true' });
        try {
            const anon = await call(node.base, '/v1/owners/anonymous');
            assert(anon.status === 200, `the system account exists: ${anon.status}`);
            const status = await call(node.base, '/v1/setup/status');
            assert(status.body.data.needsSetup === true,
                `a node with nobody on it needs setup: ${status.body.data.needsSetup}`);
            const init = await call(node.base, '/v1/setup/init', {
                method: 'POST',
                body: JSON.stringify({ owner: { username: `anonfirst${stamp}`, password: SETUP_PASSWORD } }),
            });
            assert(init.status === 201, `expected 201, got ${init.status}: ${JSON.stringify(init.body.error)}`);
            const after = await call(node.base, '/v1/setup/status');
            assert(after.body.data.needsSetup === false, `and then it is configured: ${after.body.data.needsSetup}`);
            const again = await call(node.base, '/v1/setup/init', {
                method: 'POST',
                body: JSON.stringify({ owner: { username: `anonsecond${stamp}`, password: SETUP_PASSWORD } }),
            });
            assert(again.status === 403, `a second init is refused: ${again.status}`);
            assert(again.body.error?.code === 'ALREADY_CONFIGURED', `code: ${again.body.error?.code}`);
        } finally {
            await stopNode(node);
        }
    });
} finally {
    if (!HAD_ENV && existsSync(PACKAGE_ENV)) unlinkSync(PACKAGE_ENV);
}

finishWhenIdle();

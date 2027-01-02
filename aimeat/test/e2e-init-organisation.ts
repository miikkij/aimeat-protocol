/**
 * @file test/e2e-init-organisation.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A node started with what `aimeat init` writes for the choice "organisation"
 *   (src/cli/init-wizard/presets.ts ORGANISATION_SETTINGS) can be taken into use, and is closed to
 *   everyone it was not opened to:
 *     - the first account needs the setup code of the start log, and is the operator;
 *     - the operator's next password sign-in asks for two-step sign-in to be set up, and then works;
 *     - nobody registers alone, and an invitation makes an account;
 *     - a caller with no account reads no published record and no statistics, search engines are turned
 *       away, and the invited member reads what the operator published;
 *     - only the operator installs an extension.
 *
 *   It runs one node of its own on port 28540, on the run's backend (test/helpers/own-node-db.ts).
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.postgres-kysely --import tsx test/run-e2e-ci.ts --test=e2e-init-organisation
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { TOTP, Secret } from 'otpauth';
import { nodeEntryArgs } from './helpers/node-entry.js';
import { ownNodeDb } from './helpers/own-node-db.js';
import { waitForServer } from './helpers/wait-for-server.js';
import { assert, finish, test } from './helpers/harness.js';
import { tokenRoles } from './helpers/owner-login.js';
import { ORGANISATION_SETTINGS, NEW_NODE_CONTENT_DEFAULTS } from '../src/cli/init-wizard/presets.js';

const PORT = 28540;
const BASE = `http://127.0.0.1:${PORT}`;
const STAMP = Date.now().toString(36).slice(-6);
const PASSWORD = `Organisation-${STAMP}-Pw7!`;
const NODE_ID = `aimeat-test-001-org${STAMP}`;
const operator = `orgop${STAMP}`;
const member = `orgmember${STAMP}`;

// Runtime assertions below check the HTTP contract at this untyped JSON boundary.
type Body = Record<string, any>;

let child: ChildProcess | null = null;
let log = '';

async function call(method: string, path: string, token?: string, body?: unknown): Promise<{ status: number; body: Body; headers: Headers }> {
    const res = await fetch(`${BASE}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    let parsed: Body;
    try { parsed = JSON.parse(text); } catch { parsed = { _raw: text }; }
    return { status: res.status, body: parsed, headers: res.headers };
}
const why = (r: { status: number; body: Body }) => `${r.status} ${JSON.stringify(r.body?.error ?? r.body).slice(0, 300)}`;

async function start(): Promise<void> {
    const db = await ownNodeDb(String(PORT));
    // Only what the wizard writes reaches the node: the runner's own AIMEAT_* values are dropped.
    const env: Record<string, string | undefined> = { ...process.env };
    for (const k of Object.keys(env)) if (k.startsWith('AIMEAT_') || k === 'DATABASE_URL') delete env[k];
    Object.assign(env, db.env, NEW_NODE_CONTENT_DEFAULTS, ORGANISATION_SETTINGS, {
        AIMEAT_PUBLISH_GATE: 'agents-and-apps',
        AIMEAT_DATA_INTERMEDIATION: 'none',
        AIMEAT_PORT: String(PORT),
        AIMEAT_BASE_URL: 'https://organisation.example.test',
        AIMEAT_NODE_ID: NODE_ID,
        AIMEAT_ADMIN_PASSWORD: `Organisation-Admin-${STAMP}-Pw!`,
        AIMEAT_TOTP_ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
        AIMEAT_KEY_PASSPHRASE: `organisation-node-key-${STAMP}`,
    });
    child = spawn('node', [...nodeEntryArgs(), 'start', ...db.args], { env: env as NodeJS.ProcessEnv, stdio: ['ignore', 'pipe', 'pipe'], cwd: process.cwd() });
    child.stdout?.on('data', (d: Buffer) => { log += d.toString(); });
    child.stderr?.on('data', (d: Buffer) => { log += d.toString(); });
    await waitForServer(child, BASE, { label: 'the organisation node' });
    for (let i = 0; i < 50 && !log.includes('Setup code:'); i++) await new Promise(r => setTimeout(r, 100));
}

async function stop(): Promise<void> {
    if (!child || child.exitCode !== null) return;
    child.kill('SIGTERM');
    await Promise.race([once(child, 'exit'), new Promise(r => setTimeout(r, 10_000))]);
}

console.log('\n=== A node set up with `aimeat init`, choice "organisation" ===\n');

let opToken = '';
let memberToken = '';
const RECORD = `orgnotes.hello-${STAMP}`;

try {
    await start();

    await test('the first account needs the setup code of the start log, and is the operator', async () => {
        // The setup wizard's call, at the address the start log prints. Plain registration is closed here
        // from the first start, also for the first account.
        const init = (setupCode?: string) => call('POST', '/v1/setup/init', undefined, {
            locale: 'en', owner: { username: operator, password: PASSWORD }, ...(setupCode ? { setupCode } : {}),
        });
        const without = await init();
        assert(without.status === 403 && without.body.error?.code === 'SETUP_CODE_REQUIRED', `without the code: ${why(without)}`);
        const code = /Setup code:\s*(\S+?)\.\s/.exec(log)?.[1];
        assert(!!code && log.includes('/v1/setup/wizard'), `the start log shows the code and the wizard: ${log.slice(-600)}`);
        const made = await init(code);
        assert(made.status === 201, `with the code: ${why(made)}`);
    });

    await test('the operator signs in with the password, sets two-step sign-in up, and is in', async () => {
        const first = await call('POST', '/v1/ghii/login', undefined, { username: operator, password: PASSWORD });
        assert(first.status === 403 && first.body.error?.code === 'TWO_STEP_SETUP_REQUIRED', `password alone: ${why(first)}`);
        const setupToken = first.body.error.details?.setup_token;
        const early = await call('GET', '/v1/stats', setupToken);
        assert(early.status === 401, `the setup token is no session: ${why(early)}`);
        const begun = await call('POST', '/v1/ghii/login/two-step/start', undefined, { setup_token: setupToken });
        assert(begun.status === 200, `start: ${why(begun)}`);
        const code = new TOTP({ secret: Secret.fromBase32(begun.body.data.secret), algorithm: 'SHA1', digits: 6, period: 30 }).generate();
        const done = await call('POST', '/v1/ghii/login/two-step/finish', undefined, { setup_token: setupToken, code });
        assert(done.status === 200, `finish: ${why(done)}`);
        opToken = done.body.data.token;
        assert(tokenRoles(opToken).includes('operator'), 'the session is the operator\'s');
        const mine = await call('GET', '/v1/auth/sessions', opToken);
        // The setup wizard signed the first person in, and this sign-in is the second.
        assert(mine.status === 200 && mine.body.data.sessions.length === 2, `the refused password left no session of its own: ${why(mine)} ${JSON.stringify(mine.body.data)}`);
    });

    await test('nobody registers alone, and an invitation makes an account', async () => {
        const alone = await call('POST', '/v1/ghii', undefined, { username: `orgstranger${STAMP}`, display_name: 'Stranger', password: PASSWORD });
        assert(alone.status === 403 && alone.body.error?.code === 'REGISTRATION_CLOSED', `a stranger: ${why(alone)}`);
        const org = await call('POST', '/v1/organisms', opToken, { name: 'Team', type: 'project', join_policy: 'invite_only' });
        assert(org.status === 201, `organism: ${why(org)}`);
        const invited = await call('POST', `/v1/organisms/${org.body.data.organism.id}/invitations/email`, opToken, { email: `${member}@example.com`, orgRole: 'member' });
        assert(invited.status === 201, `invite: ${why(invited)}`);
        const token = new URL(invited.body.data.accept_url).searchParams.get('token');
        const joined = await call('POST', `/v1/invitations/${token}/accept`, undefined, { username: member, password: PASSWORD, display_name: 'Member' });
        assert(joined.status === 200 && joined.body.data.created_account === true, `accept: ${why(joined)}`);
        memberToken = joined.body.data.token;
    });

    await test('what the operator publishes opens to the member and not to a caller with no account', async () => {
        const wrote = await call('POST', '/v1/memory', opToken, { key: RECORD, value: { text: `hello ${STAMP}` }, visibility: 'public' });
        assert(wrote.status === 201, `write: ${why(wrote)}`);
        const path = `/v1/memory/${encodeURIComponent(`${operator}@${NODE_ID}`)}/${encodeURIComponent(RECORD)}`;
        const read = await call('GET', path, memberToken);
        assert(read.status === 200 && JSON.stringify(read.body.data).includes(`hello ${STAMP}`), `the member: ${why(read)}`);
        const outside = await call('GET', path);
        assert(outside.status === 401 && !JSON.stringify(outside.body).includes(`hello ${STAMP}`), `no account: ${why(outside)}`);
    });

    await test('no statistics for an outsider or a member, and no search engine', async () => {
        const [outside, asMember, asOperator] = await Promise.all([call('GET', '/v1/stats'), call('GET', '/v1/stats', memberToken), call('GET', '/v1/stats', opToken)]);
        assert(outside.status === 401, `outsider: ${why(outside)}`);
        assert(asMember.status === 403, `member: ${why(asMember)}`);
        assert(asOperator.status === 200, `operator: ${why(asOperator)}`);
        const robots = await call('GET', '/robots.txt');
        assert(/Disallow:\s*\/\s*$/m.test(robots.body._raw ?? ''), `robots.txt: ${JSON.stringify(robots.body).slice(0, 200)}`);
    });

    await test('a member installs no extension; the operator is not stopped by that rule', async () => {
        const body = {
            manifest: JSON.stringify({
                metadata: { name: `orgext${STAMP}`, version: '1.0.0', description: 'organisation node e2e', author: 'e2e' },
                actions: [{ id: 'hello', method: 'POST', path: '/hello', script: 'hello' }],
            }),
            scripts: { hello: 'export default async function () { return { hello: true }; }' },
        };
        const asMember = await call('POST', '/v1/extensions', memberToken, body);
        assert(asMember.status === 403, `member: ${why(asMember)}`);
        const absent = await call('GET', `/v1/extensions/orgext${STAMP}`, opToken);
        assert(absent.status === 404, `the refused install left nothing: ${why(absent)}`);
        const asOperator = await call('POST', '/v1/extensions', opToken, body);
        assert(asOperator.status === 201, `operator: ${why(asOperator)}`);
        const present = await call('GET', `/v1/extensions/orgext${STAMP}`, opToken);
        assert(present.status === 200, `the operator's install reads back: ${why(present)}`);
    });
} finally {
    await stop();
}

finish();

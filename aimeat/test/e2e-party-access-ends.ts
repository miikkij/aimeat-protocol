/**
 * @file e2e-party-access-ends.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E for what an app's own users and an owner's outside parties may do, and where it ends
 *   (security review portion 30). The suite runs its own node with mail on, pointed at a fake SMTP
 *   server in this process, because the sign-in link reaches the person by mail.
 *   F-96604a6eff: a visitor signed in to an app holds the app's token and does not write what the app
 *     shares to its registered people; the owner does, in person, in the app and through an agent.
 *   F-818fd414cd: the use that is kept. A link a person received opens, whoever asks for links meanwhile
 *     (the hourly count and the repeated mail are in test/unit/app-parties-sign-in-limits.test.ts).
 *   F-b11eeb15a8: an app the operator hid answers as a missing app on every party endpoint, the
 *     registered person's session included, and works again when it is shown.
 *   F-63eadc0cf5: over REST and MCP, the operator's resume leaves the owner's stop.
 *   F-459b11bc09: a key rotated twice at once gives one key. Lead: a party's download address has the
 *     lifetime of a reader who does not own the file.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=party-access-ends
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { createHash, randomBytes } from 'node:crypto';
import { assert, finish, test } from './helpers/harness.js';
import { nodeEntryArgs } from './helpers/node-entry.js';
import { ownNodeDb } from './helpers/own-node-db.js';
import { startFakeSmtp, type FakeSmtp } from './helpers/fake-smtp.js';
import { waitForServer } from './helpers/wait-for-server.js';
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';

const PORT = Number(process.env.E2E_PARTY_ENDS_PORT ?? 28574);
const SMTP_PORT = PORT + 1;
const BASE = `http://127.0.0.1:${PORT}`;
const stamp = Date.now() % 1_000_000;

// Runtime assertions below check the HTTP contract at this untyped JSON boundary.
type Body = Record<string, any>;
interface Answer { status: number; body: Body; text: string }
async function call(path: string, opts: { token?: string; basic?: string; body?: unknown; method?: string } = {}): Promise<Answer> {
    const method = opts.method ?? (opts.body === undefined ? 'GET' : 'POST');
    const authorization = opts.basic ? `Basic ${Buffer.from(opts.basic, 'utf8').toString('base64')}` : opts.token ? `Bearer ${opts.token}` : undefined;
    const res = await fetch(BASE + path, {
        method, redirect: 'manual',
        headers: { 'Content-Type': 'application/json', ...(authorization ? { Authorization: authorization } : {}) },
        ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
        signal: AbortSignal.timeout(60_000),
    });
    const text = await res.text();
    let body: Body = { _raw: text, _location: res.headers.get('location') ?? '' };
    try { body = JSON.parse(text) as Body; } catch { /* a non-JSON body stays raw */ }
    return { status: res.status, body, text };
}
const show = (r: Answer) => `${r.status} ${r.text.slice(0, 400)}`;
const codeOf = (r: Answer) => r.body?.error?.code;

let node: ChildProcess | null = null;
let smtp: FakeSmtp | null = null;
let OP = { name: '', token: '' }, A = { name: '', token: '' }, B = { name: '', token: '' };
const APP = 'club.html', PKG = `ends${stamp}`;
const P = (suffix: string) => `/v1/apps/${A.name}/${APP}${suffix}`;
const emailX = `xena${stamp}@example.test`;
let person = '', key = '', csv = '';

const linkIn = async (to: string): Promise<string> => {
    const mail = await smtp!.waitForMail(to, /aimeat_party_link=/, 20_000);
    return decodeURIComponent(/aimeat_party_link=([A-Za-z0-9_%-]+)/.exec(mail.text)?.[1] ?? '');
};

/** The token the app holds for `user` after the sign-in on its page: role 'app', bound to the app. */
async function appTokenFor(user: { token: string }): Promise<string> {
    const verifier = randomBytes(32).toString('base64url');
    const redirect = 'http://localhost:9911/callback';
    const q = new URLSearchParams({
        app: `${A.name}/${APP}`, response_type: 'code', scope: 'memory:read', redirect_uri: redirect,
        code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
    });
    const res = await call(`/v1/app-grants/authorize?${q}`);
    const requestId = decodeURIComponent(/req=([^&]+)/.exec(String(res.body._location))?.[1] ?? '');
    const con = await call('/v1/app-grants/authorize-consent', { token: user.token, body: { request_id: requestId } });
    assert(con.body?.data?.redirect_url, `consent: ${show(con)}`);
    const code = new URL(con.body.data.redirect_url).searchParams.get('code') ?? '';
    const tok = await call('/v1/app-grants/token', { body: { grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirect } });
    assert(tok.body?.data?.access_token, `app token: ${show(tok)}`);
    return String(tok.body.data.access_token);
}

async function startNode(): Promise<void> {
    smtp = await startFakeSmtp({ port: SMTP_PORT });
    const db = await ownNodeDb(String(PORT));
    node = spawn('node', [...nodeEntryArgs(), 'start', ...db.args, '--port', String(PORT)], {
        cwd: process.cwd(),
        env: {
            ...process.env, ...db.env,
            AIMEAT_PORT: String(PORT), AIMEAT_BASE_URL: BASE, AIMEAT_ADMIN_PASSWORD: 'party-ends-admin-pw', AIMEAT_ANONYMOUS: 'false',
            AIMEAT_PARTY_SELF_REGISTRATION: 'on',
            AIMEAT_SMTP_HOST: '127.0.0.1', AIMEAT_SMTP_PORT: String(SMTP_PORT), AIMEAT_SMTP_SECURE: 'false',
            AIMEAT_SMTP_REJECT_UNAUTHORIZED: 'false', AIMEAT_SMTP_FROM: 'AIMEAT Test <noreply@aimeat.test>',
            AIMEAT_DEFAULT_AGENT_SCOPES: '*',
            AIMEAT_RL_GLOBAL: '100000', AIMEAT_RL_AUTH: '1000', AIMEAT_RL_MEMORY: '10000', AIMEAT_RL_GHII: '10000', AIMEAT_RL_OWNERS: '10000',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    await waitForServer(node, BASE, { label: 'the party access node' });
}

async function stopAll(): Promise<void> {
    if (node) { const dying = node; node = null; dying.kill(); await Promise.race([once(dying, 'exit'), new Promise(r => setTimeout(r, 15_000))]); }
    if (smtp) { await smtp.close(); smtp = null; }
}

async function run(): Promise<void> {
    await startNode();
    console.log('\n=== AIMEAT party access E2E ===\n');

    await test('Setup: an operator, owner A with an app people register to and a shared package, and B', async () => {
        const op = await registerOwner(BASE, `peop${stamp}`); OP = { name: op.name, token: op.token };
        assert(op.roles?.includes('operator'), 'the first owner is the operator');
        const a = await registerOwner(BASE, `pea${stamp}`); A = { name: a.name, token: a.token };
        const b = await registerOwner(BASE, `peb${stamp}`); B = { name: b.name, token: b.token };
        const app = await call('/v1/apps', { token: A.token, body: { filename: APP, name: 'Club', description: 'party access e2e', content: Buffer.from('<!doctype html><title>c</title><p>club', 'utf8').toString('base64') } });
        assert([200, 201].includes(app.status), `publish: ${show(app)}`);
        assert((await call(P('/parties/registration'), { token: A.token, method: 'PUT', body: { open: true } })).status === 200, 'the signup is open');
        const pkg = await call('/v1/datapackages', { token: A.token, body: { name: PKG, changes: 'first', visibility: 'private', resources: [{ name: 'items', rows: [{ id: 1, label: 'one' }] }] } });
        assert(pkg.status === 201, `package: ${show(pkg)}`);
        csv = new URL(pkg.body.data.resources[0].url).pathname;
        const shared = await call('/v1/parties/share', { token: A.token, body: { name: 'matti', package: PKG, purpose: 'Budget report', kind: 'program' } });
        assert([200, 201].includes(shared.status) && shared.body.data.connection.key, `share: ${show(shared)}`);
        key = shared.body.data.connection.key as string;
    });

    await test('USE: a link a person received signs them in, also when others ask for links to the address (F-818fd414cd)', async () => {
        assert((await call(P('/parties/signup'), { body: { email: emailX } })).status === 202, 'signup');
        const first = await linkIn(emailX);
        // Within the minute nothing more is mailed, and the link received stays good whoever asks.
        for (let i = 0; i < 3; i++) assert((await call(P('/parties/signin'), { body: { email: emailX } })).status === 202, 'a request by anybody');
        const v = await call(P('/parties/verify'), { body: { token: first } });
        assert(v.status === 200 && v.body.data.party.status === 'active', `the link opens: ${show(v)}`);
        person = v.body.data.token as string;
        assert((await call(P('/parties/me'), { token: person })).body.data.party.email === emailX, 'signed in');
    });

    await test('A visitor\'s app token does not write or delete what the app shares; the owner\'s does (F-96604a6eff)', async () => {
        const read = async () => (await call(P('/party-data/prices?shared=true'), { token: person })).body.data.value as Body | null;
        const put = (token: string, value: unknown) => call(P('/party-data-shared/prices'), { token, method: 'PUT', body: { value } });
        const inApp = await appTokenFor(A);
        const agent = await makeAgent(BASE, A, ['app:write']);
        for (const [who, token] of [['the owner', A.token], ['the owner in the app', inApp], ['the owner\'s agent', agent.token]] as const) {
            const r = await put(token, { by: who });
            assert(r.status === 200, `${who} writes: ${show(r)}`);
            assert((await read())?.by === who, `the registered person reads what ${who} shared`);
        }
        const visitor = await appTokenFor(B);
        for (const value of [{ by: 'forged' }, null]) {
            const r = await put(visitor, value);
            assert(r.status === 403 && codeOf(r) === 'FORBIDDEN', `a visitor writes ${JSON.stringify(value)}: ${show(r)}`);
            assert((await read())?.by === 'the owner\'s agent', 'what the owner shared stands');
        }
    });

    await test('An app the operator hid answers its party endpoints as a missing app, and works again after (F-b11eeb15a8)', async () => {
        const hide = (hidden: boolean) => call(`/v1/admin/apps/${A.name}/${APP}/moderate`, { token: OP.token, body: { hidden } });
        const h = await hide(true);
        assert(h.status === 200, `hide: ${show(h)}`);
        const asked: Array<[string, Answer]> = [
            ['signup', await call(P('/parties/signup'), { body: { email: `new${stamp}@example.test` } })],
            ['signin', await call(P('/parties/signin'), { body: { email: emailX } })],
            ['verify', await call(P('/parties/verify'), { body: { token: 'x'.repeat(43) } })],
            ['me', await call(P('/parties/me'), { token: person })],
            ['data', await call(P('/party-data/cart'), { token: person, method: 'PUT', body: { value: { n: 1 } } })],
        ];
        for (const [what, r] of asked) assert(r.status === 404 && codeOf(r) === 'NOT_FOUND', `${what} on a hidden app: ${show(r)}`);
        assert((await call(P('/parties/registration'))).body.data.open === false, 'the signup reads as closed');
        const list = await call(P('/parties'), { token: A.token });
        assert(list.status === 200 && list.body.data.total === 1, `the owner still sees the one person, and nobody new: ${show(list)}`);
        assert((await hide(false)).status === 200, 'shown again');
        const me = await call(P('/parties/me'), { token: person });
        assert(me.status === 200 && me.body.data.party.email === emailX, `the same session works: ${show(me)}`);
        assert((await call(P('/party-data/cart'), { token: person })).body.data.value === null, 'the refused write stored nothing');
    });

    await test('The operator\'s resume leaves the owner\'s stop, over REST and MCP (F-63eadc0cf5)', async () => {
        const basic = () => `${A.name}/matti:${key}`;
        const read = () => call(`/v1/datapackages/${A.name}/${PKG}`, { basic: basic() });
        assert((await read()).status === 200, 'the party reads');
        const admin = (what: string) => call(`/v1/admin/parties/${A.name}/matti/${what}`, { token: OP.token, body: {} });
        assert((await call('/v1/parties/matti/stop', { token: A.token, body: {} })).status === 200, 'the owner stops it');
        assert((await admin('stop')).status === 200, 'the operator stops it too');
        const back = await admin('resume');
        assert(back.status === 200 && back.body.data.party.status === 'stopped' && back.body.data.party.stopped_by === 'owner', `the operator resumes: ${show(back)}`);
        const still = await read();
        assert(still.status === 403 && codeOf(still) === 'PARTY_STOPPED', `the owner's stop holds: ${show(still)}`);
        const opAgent = await makeAgent(BASE, OP, ['operator:admin', 'party:manage']);
        const session = await openSession(BASE, opAgent.token, 'party-ends-operator');
        const over = await callTool(session, 'aimeat_party', { action: 'resume', name: 'matti', owner: A.name });
        assert(over.isError && /STOPPED_BY_OWNER/.test(over.text), `the operator ends the owner's stop over MCP: ${over.text.slice(0, 300)}`);
        assert((await read()).status === 403, 'still stopped');
        assert((await call('/v1/parties/matti/resume', { token: A.token, body: {} })).status === 200, 'the owner resumes');
        assert((await read()).status === 200, 'the party reads again');
    });

    await test('A party\'s download address is short-lived and gives the file; one key rotates into one key (lead, F-459b11bc09)', async () => {
        const h = await call(`${csv}?mode=handle`, { basic: `${A.name}/matti:${key}` });
        assert(h.status === 200 && h.body.data.expires_in_seconds === 900, `the party's handle: ${show(h)}`);
        const bytes = await fetch(BASE + new URL(h.body.data.download_url).pathname);
        assert(bytes.status === 200 && (await bytes.text()).includes('one'), `the address gives the file: ${bytes.status}`);
        const own = await call(`${csv}?mode=handle`, { token: A.token });
        assert(own.status === 200 && own.body.data.expires_in_seconds === 3600, `the owner's own handle keeps its hour: ${show(own)}`);
        const turns = await Promise.all(Array.from({ length: 5 }, () => call('/v1/parties/me/keys/rotate', { basic: `${A.name}/matti:${key}`, body: {} })));
        const won = turns.filter(r => r.status === 200);
        assert(won.length === 1 && turns.filter(r => r.status === 401).length === 4, `five rotations at once: ${turns.map(r => r.status).join(' ')}`);
        const p = await call('/v1/parties/matti', { token: A.token });
        assert(p.body.data.party.keys.length === 1, `the party holds one key: ${show(p)}`);
        assert((await call(`/v1/datapackages/${A.name}/${PKG}`, { basic: `${A.name}/matti:${won[0]!.body.data.key}` })).status === 200, 'the new key reads');
        assert((await call(`/v1/datapackages/${A.name}/${PKG}`, { basic: `${A.name}/matti:${key}` })).status === 401, 'the old key does not');
    });
}

try { await run(); }
catch (err) { await test('the suite runs to its end', () => { assert(false, (err as Error).message); }); }
finally { await stopAll(); }
finish();

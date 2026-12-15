/**
 * @file test/e2e-owner-deactivation.ts
 * @description Deactivating an account ends everything acting in its name, NOW (BR-04 criterion 3).
 *
 *   Until this change an owner had exactly one off switch: erasure. An organisation's identity
 *   provider needs the other one — a person leaves, and their browser sessions, their agents'
 *   90-day JWTs, their PATs, their app grants and their MCP sessions all stop, while the account
 *   and its knowledge remain for the day they come back.
 *
 *   Every assertion here is a refusal or an isolation boundary: each credential family answers 401
 *   after the operator presses disable, new logins answer 403 ACCOUNT_DISABLED, the federation
 *   attestation refuses so deactivation holds on other nodes too, and reactivation lets the person
 *   back in WITHOUT resurrecting the credentials that were ended. The MCP door gets its own
 *   assertions because it was the pre-existing hole: it asked only exact-token revocation, so a
 *   revoked session or app grant (and now a deactivated owner) stayed alive there while dead on
 *   every REST route — including the session-resume branch, which asked nothing at all.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=owner-deactivation
 * @version-history
 *   2026-12-15 — Rule 2b: after each refused disable the account's own session still reads /v1/ghii/me.
 *   2026-11-24 — Core FED-16: the peer that asks this node to act for its people gets allow_federated_auth, which the node now needs as well as the tier.
 *   v1.1.0 -- 2026-10-25 -- A schedule of the account is skipped while it is deactivated, with a run-log
 *     line naming the deactivation, is kept, and runs again after reactivation (secaudit2026oct22,
 *     owner-deactivation:background-work-keeps-acting).
 *   v1.0.4 -- 2026-10-13 -- The owner-key /v1/auth/token answer is chosen by the node's release and
 *     security.owner_key_login: 403 ACCOUNT_DISABLED on 3.x with the sign-in on, 410 OWNER_KEY_LOGIN_OFF
 *     otherwise. It accepted either one before (4.0-testimuutokset.md §4 item 2).
 *   v1.0.3 -- 2026-10-12 -- The federation attestation request carries the audience proof for this
 *     node. Node 4.0.0 refuses one without it (401 AUDIENCE_REQUIRED, UNPROVEN_FORMAT_REMOVED_IN), so
 *     the test failed there on the proof and not on the deactivation it is about.
 *   v1.0.2 — 2026-10-05 — The federation attestation test asks as an active peer, signs as it would,
 *     and the victim's auth consent for that peer is set up before deactivation (secaudit 2026-10,
 *     D1). Green after the change because the old setup no longer matched the route, which had
 *     taken any requesting_node on the body's word.
 *   v1.0.1 — 2026-09-26 — The app grant's redirect is the app's own path with its owner: a node several
 *     people share with no app origin now takes only an address bound to the requesting app.
 *   v1.0.0 — 2026-08-23 — Initial, with the deactivation feature itself (BR-04 phase 0).
 */
const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';
const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';

let passed = 0;
let failed = 0;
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

import * as ed from '@noble/ed25519';
import { createHash, randomBytes } from 'node:crypto';
import { ownerSignIn } from './helpers/owner-login.js';
import { removedOn } from './helpers/node-release.js';
import { ownerKeySignInOn, OWNER_KEY_LOGIN_REMOVED_IN } from './helpers/owner-key-sign-in.js';
import { audienceProof } from '../src/services/signed-node-request.js';
ed.hashes.sha512 = (m: Uint8Array) => new Uint8Array(createHash('sha512').update(m).digest());
async function sign(privB64: string, message: string): Promise<string> {
    return Buffer.from(await ed.signAsync(new TextEncoder().encode(message), Buffer.from(privB64, 'base64'))).toString('base64');
}
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');

/** Can this bearer still act? memory list works for every principal family here. */
async function stillWorks(token: string): Promise<{ ok: boolean; status: number }> {
    const { status } = await json('/v1/memory?limit=1', { headers: bearer(token) });
    return { ok: status === 200, status };
}

const PASSWORD = 'Deactivate123456';

/** Register an owner with a password (so password login is testable) + an owner JWT. */
async function setupOwner(label: string) {
    const owner = `odact${label}${Date.now()}`;
    let r = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: owner, display_name: 'T', password: PASSWORD }) });
    for (let i = 0; r.status === 429 && i < 8; i++) {
        await new Promise(res => setTimeout(res, 1500));
        r = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: owner, display_name: 'T', password: PASSWORD }) });
    }
    assert(r.status === 201, `ghii ${r.status}: ${JSON.stringify(r.body?.error)}`);
    const privateKey = r.body.data.private_key as string;
    const tok = await ownerSignIn(BASE, owner, PASSWORD);
    assert(tok.status === 200, `auth/token ${tok.status}: ${JSON.stringify(tok.body?.error)}`);
    return { owner, privateKey, ownerToken: tok.body.data.token as string };
}

/** Connect an agent through device authorization (auto-approved by its own owner). */
async function connectAgent(owner: string, ownerToken: string, agentName: string) {
    const start = await json('/v1/agents/device-authorize', {
        method: 'POST', headers: bearer(ownerToken),
        body: JSON.stringify({ owner, agent_name: agentName }),
    });
    assert(start.status === 200, `device-authorize ${start.status}: ${JSON.stringify(start.body?.error)}`);
    const poll = await json('/v1/agents/device-token', {
        method: 'POST',
        body: JSON.stringify({ device_code: start.body.data.device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }),
    });
    assert(poll.status === 200, `device-token ${poll.status}: ${JSON.stringify(poll.body)}`);
    return { name: agentName, gaii: poll.body.gaii as string, token: poll.body.access_token as string };
}

/** POST /v1/mcp — returns { status, sessionId } for an initialize, plain status otherwise. */
async function mcpInitialize(token: string): Promise<{ status: number; sessionId: string | null }> {
    const res = await fetch(`${BASE}/v1/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...bearer(token) },
        body: JSON.stringify({
            jsonrpc: '2.0', id: 1, method: 'initialize',
            params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'deactivation probe', version: '1.0.0' } },
        }),
    });
    res.body?.cancel().catch(() => { /* stream body is irrelevant here */ });
    return { status: res.status, sessionId: res.headers.get('mcp-session-id') };
}

async function mcpResume(token: string, sessionId: string): Promise<number> {
    const res = await fetch(`${BASE}/v1/mcp`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
            'mcp-session-id': sessionId, ...bearer(token),
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
    });
    res.body?.cancel().catch(() => { /* stream body is irrelevant here */ });
    return res.status;
}

console.log('\n=== Owner deactivation ends every credential family (BR-04) ===\n');

async function run() {
    // The FIRST owner of a clean suite database becomes operator (self-heal).
    const op = await setupOwner('op');
    const victim = await setupOwner('v');
    const bystander = await setupOwner('b');

    const agent = await connectAgent(victim.owner, victim.ownerToken, 'doomed-agent');
    const bystanderAgent = await connectAgent(bystander.owner, bystander.ownerToken, 'safe-agent');

    // PAT in the victim's name.
    let pat = '';
    await test('setup: the victim mints a PAT', async () => {
        const r = await json('/v1/access/tokens', {
            method: 'POST', headers: bearer(victim.ownerToken),
            body: JSON.stringify({ label: 'doomed-pat', grant_owner: true }),
        });
        assert(r.status === 201 || r.status === 200, `pat mint ${r.status}: ${JSON.stringify(r.body?.error)}`);
        pat = r.body.data.token;
        assert(typeof pat === 'string' && pat.startsWith('aimeat_pat_'), 'raw PAT returned once');
    });

    // App grant in the victim's name (published app + PKCE consent flow).
    let appToken = '';
    const FILENAME = 'doomed-app.html';
    // The app's own path, owner included: on a node several people share with no app origin, the
    // authorize door takes only an address bound to the requesting app (services/app/frame-redirect.ts).
    const REDIRECT = `${BASE}/v1/apps/${victim.owner}/${FILENAME}`;
    await test('setup: the victim grants an app', async () => {
        const pub = await json('/v1/apps', {
            method: 'POST', headers: bearer(victim.ownerToken),
            body: JSON.stringify({ filename: FILENAME, content: b64('<!DOCTYPE html><html><body>x</body></html>'), name: 'Doomed', description: 'deactivation probe', category: 'utility' }),
        });
        assert(pub.status === 201, `publish ${pub.status}: ${JSON.stringify(pub.body?.error)}`);
        const codeVerifier = randomBytes(32).toString('base64url');
        const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');
        const q = new URLSearchParams({
            app: `${victim.owner}/${FILENAME}`, response_type: 'code', scope: 'memory:read',
            redirect_uri: REDIRECT, state: 'x', code_challenge: codeChallenge, code_challenge_method: 'S256',
        });
        const auth = await fetch(`${BASE}/v1/app-grants/authorize?${q}`, { redirect: 'manual' });
        assert(auth.status === 302, `authorize ${auth.status}`);
        const rid = decodeURIComponent(/req=([^&]+)/.exec(auth.headers.get('location') ?? '')![1]);
        const con = await json('/v1/app-grants/authorize-consent', {
            method: 'POST', headers: bearer(victim.ownerToken), body: JSON.stringify({ request_id: rid }),
        });
        assert(con.status === 200, `consent ${con.status}: ${JSON.stringify(con.body?.error)}`);
        const code = new URL(con.body.data.redirect_url).searchParams.get('code') ?? '';
        const tok = await json('/v1/app-grants/token', {
            method: 'POST', body: JSON.stringify({ grant_type: 'authorization_code', code, code_verifier: codeVerifier, redirect_uri: REDIRECT }),
        });
        assert(tok.status === 200, `grant token ${tok.status}: ${JSON.stringify(tok.body?.error)}`);
        appToken = tok.body.data.access_token;
    });

    // An OPEN MCP session, so the resume branch is asserted too (the pre-existing hole).
    let mcpSession = '';
    await test('setup: every credential family works, MCP session open', async () => {
        for (const [label, t] of [['owner', victim.ownerToken], ['agent', agent.token], ['pat', pat], ['app', appToken]] as const) {
            const r = await stillWorks(t);
            assert(r.ok, `${label} credential should work before deactivation, got ${r.status}`);
        }
        const mcp = await mcpInitialize(agent.token);
        assert(mcp.status === 200, `mcp initialize ${mcp.status}`);
        assert(!!mcp.sessionId, 'mcp session id issued');
        mcpSession = mcp.sessionId!;
    });

    // Since secaudit 2026-10 (D1) the home node answers only an active peer's signed request, and only
    // for a person whose auth consent names that peer. Both are set up while the victim can still act.
    const fedSecret = ed.utils.randomSecretKey();
    const fedPeerId = `aimeat-deact-peer-${Date.now()}`;
    await test('setup: a peer that may ask for sign-ins, and the victim\'s auth consent for it', async () => {
        const add = await json('/v1/federation/peers', { method: 'POST', headers: bearer(op.ownerToken),
            body: JSON.stringify({ node_id: fedPeerId, url: 'http://localhost:9999', public_key: Buffer.from(await ed.getPublicKeyAsync(fedSecret)).toString('base64') }) });
        assert(add.status === 201, `add peer ${add.status} ${JSON.stringify(add.body?.error)}`);
        // allow_federated_auth: a sign-in check is answered only for a peer the operator allowed (Core FED-16).
        const act = await json(`/v1/federation/peers/${fedPeerId}`, { method: 'PUT', headers: bearer(op.ownerToken), body: JSON.stringify({ status: 'active', allow_federated_auth: true }) });
        assert(act.status === 200, `activate peer ${act.status} ${JSON.stringify(act.body?.error)}`);
        const consent = await json('/v1/consent', { method: 'POST', headers: bearer(victim.ownerToken),
            body: JSON.stringify({ data_pattern: '_identity', recipient: `node:${fedPeerId}`, scope: 'auth', purpose: 'federation_login' }) });
        assert(consent.status === 201, `consent ${consent.status} ${JSON.stringify(consent.body?.error)}`);
    });

    // A schedule of the account, so the background half of deactivation is asserted too: its fire is
    // skipped while the account is deactivated, and it runs again after reactivation (secaudit2026oct22).
    let scheduleId = '';
    await test('setup: the victim schedules a task for their agent', async () => {
        const made = await json(`/v1/agents/${agent.name}/schedules`, {
            method: 'POST', headers: bearer(victim.ownerToken),
            body: JSON.stringify({
                kind: 'agent_task', cron: '0 7 1 1 *', timezone: 'Europe/Helsinki', display_name: 'Yearly run', purpose: 'deactivation e2e',
                task_template: { title: 'DEACT_OCCURRENCE', description: 'the scheduled run' },
            }),
        });
        assert(made.status === 201, `schedule ${made.status}: ${JSON.stringify(made.body?.error)}`);
        scheduleId = made.body.data.schedule.id;
    });
    /** The operator runs the schedule now and reads the newest run-log line. */
    async function operatorRunsSchedule(): Promise<{ result: string; message: string }> {
        const t = await json(`/v1/admin/scheduler/jobs/${encodeURIComponent(scheduleId)}/trigger`, { method: 'POST', headers: bearer(op.ownerToken) });
        assert(t.status === 200, `trigger ${t.status}: ${JSON.stringify(t.body?.error)}`);
        const log = await json(`/v1/admin/scheduler/execution-log?jobId=${encodeURIComponent(scheduleId)}&limit=1`, { headers: bearer(op.ownerToken) });
        assert(log.status === 200 && log.body.data.entries.length === 1, `log ${log.status}: ${JSON.stringify(log.body?.error)}`);
        return { result: log.body.data.entries[0].result, message: log.body.data.entries[0].errorMessage ?? '' };
    }

    // ── Failure paths on the door itself ──
    /** The account still signs in: its own session reads GET /v1/ghii/me. */
    const stillActive = async (token: string) => (await json('/v1/ghii/me', { headers: bearer(token) })).status === 200;
    await test('a non-operator cannot deactivate anyone: 403', async () => {
        const r = await json(`/v1/admin/owners/${victim.owner}/disable`, { method: 'POST', headers: bearer(bystander.ownerToken) });
        assert(r.status === 403, `expected 403, got ${r.status}`);
        assert(await stillActive(victim.ownerToken), 'the refused disable ended the victim\'s session');
    });
    await test('anonymous cannot deactivate anyone: 401', async () => {
        const r = await json(`/v1/admin/owners/${victim.owner}/disable`, { method: 'POST' });
        assert(r.status === 401, `expected 401, got ${r.status}`);
        assert(await stillActive(victim.ownerToken), 'the refused disable ended the victim\'s session');
    });
    await test('an operator cannot deactivate THEMSELVES: 400', async () => {
        const r = await json(`/v1/admin/owners/${op.owner}/disable`, { method: 'POST', headers: bearer(op.ownerToken) });
        assert(r.status === 400, `expected 400, got ${r.status}`);
        assert(await stillActive(op.ownerToken), 'the refused self-disable ended the operator\'s session');
    });

    // ── The act ──
    await test('the operator deactivates the account and is told what ended', async () => {
        const r = await json(`/v1/admin/owners/${victim.owner}/disable`, { method: 'POST', headers: bearer(op.ownerToken) });
        assert(r.status === 200, `disable ${r.status}: ${JSON.stringify(r.body?.error)}`);
        assert(r.body.data.disabled === true, 'reported disabled');
        assert(r.body.data.sessions_revoked >= 2, `owner + agent sessions ended, got ${r.body.data.sessions_revoked}`);
        assert(r.body.data.pats_revoked >= 1, `PAT ended, got ${r.body.data.pats_revoked}`);
        assert(r.body.data.grants_revoked >= 1, `app grant ended, got ${r.body.data.grants_revoked}`);
    });

    // ── Background work waits, and nothing is deleted ──
    await test('the account\'s schedule is skipped with a sentence that names the deactivation, and kept', async () => {
        const run = await operatorRunsSchedule();
        assert(run.result === 'skipped', `expected a skipped run, got ${run.result}: ${run.message}`);
        assert(/deactivated/.test(run.message), `the run-log line names the deactivation: ${run.message}`);
        const job = await json(`/v1/admin/scheduler/jobs/${encodeURIComponent(scheduleId)}`, { headers: bearer(op.ownerToken) });
        assert(job.status === 200 && job.body.data.job.enabled === true, `the schedule is kept and on: ${job.status} ${JSON.stringify(job.body.data?.job?.enabled)}`);
    });
    await test('a person who is not an operator reads neither the schedule nor its run log: 403', async () => {
        const job = await json(`/v1/admin/scheduler/jobs/${encodeURIComponent(scheduleId)}`, { headers: bearer(bystander.ownerToken) });
        assert(job.status === 403, `GET /v1/admin/scheduler/jobs/{id} as a non-operator: ${job.status}`);
        const log = await json(`/v1/admin/scheduler/execution-log?jobId=${encodeURIComponent(scheduleId)}`, { headers: bearer(bystander.ownerToken) });
        assert(log.status === 403, `GET /v1/admin/scheduler/execution-log as a non-operator: ${log.status}`);
    });

    // ── Every credential family is dead, immediately ──
    await test('the owner session token answers 401', async () => {
        const r = await stillWorks(victim.ownerToken);
        assert(!r.ok && r.status === 401, `expected 401, got ${r.status}`);
    });
    await test('the agent token answers 401', async () => {
        const r = await stillWorks(agent.token);
        assert(!r.ok && r.status === 401, `expected 401, got ${r.status}`);
    });
    await test('the PAT answers 401', async () => {
        const r = await stillWorks(pat);
        assert(!r.ok && r.status === 401, `expected 401, got ${r.status}`);
    });
    await test('the app-grant token answers 401', async () => {
        const r = await stillWorks(appToken);
        assert(!r.ok && r.status === 401, `expected 401, got ${r.status}`);
    });
    await test('the MCP door refuses a new session: 401 (the pre-existing hole, closed)', async () => {
        const r = await mcpInitialize(agent.token);
        assert(r.status === 401, `expected 401, got ${r.status}`);
    });
    await test('the MCP door refuses the OPEN session too: 401 (the resume branch asked nothing)', async () => {
        const status = await mcpResume(agent.token, mcpSession);
        assert(status === 401, `expected 401, got ${status}`);
    });

    // ── No new way in ──
    await test('password login answers 403 ACCOUNT_DISABLED', async () => {
        const r = await json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ username: victim.owner, password: PASSWORD }) });
        assert(r.status === 403, `expected 403, got ${r.status}: ${JSON.stringify(r.body?.error)}`);
        assert(r.body.error?.code === 'ACCOUNT_DISABLED', `expected ACCOUNT_DISABLED, got ${r.body.error?.code}`);
    });
    // The owner-key sign-in is deprecated and removed in 4.0.0 (OWNER_KEY_LOGIN_REMOVED_IN). While a
    // node still has it on (the 3.x default) it refuses a deactivated account with 403; on a node
    // that switched it off, and on every 4.0.0 node, the route itself is gone (410). The node's
    // release and setting say which of the two applies, so a 3.x node that answered 410 with the
    // sign-in on, or a 4.0.0 node that still reached the account check, fails here.
    await test('the signed /v1/auth/token route refuses: 403 ACCOUNT_DISABLED while the owner-key sign-in is on, 410 OWNER_KEY_LOGIN_OFF once it is gone', async () => {
        const removed = await removedOn(BASE, OWNER_KEY_LOGIN_REMOVED_IN);
        const on = await ownerKeySignInOn(BASE, op.ownerToken);
        const ts = new Date().toISOString();
        const r = await json('/v1/auth/token', {
            method: 'POST',
            body: JSON.stringify({ owner: victim.owner, timestamp: ts, signature: await sign(victim.privateKey, victim.owner + NODE_ID + ts) }),
        });
        const want = on ? { status: 403, code: 'ACCOUNT_DISABLED' } : { status: 410, code: 'OWNER_KEY_LOGIN_OFF' };
        const state = on ? 'on (3.x)' : removed ? 'removed (4.0.0)' : 'off (3.x)';
        assert(r.status === want.status && r.body.error?.code === want.code, `sign-in ${state}: expected ${want.status} ${want.code}, got ${r.status} ${r.body.error?.code}`);
        // removed_in is in the 410 of a node at or after the removal, and in no other answer.
        assert((r.body.error?.details?.removed_in === OWNER_KEY_LOGIN_REMOVED_IN) === removed,
            `sign-in ${state}: removed_in ${removed ? 'expected' : 'not expected'}, got ${JSON.stringify(r.body.error?.details)}`);
        assert(typeof r.body.data?.token !== 'string', 'a deactivated account got a token');
    });
    await test('the federation attestation refuses: deactivation holds on other nodes', async () => {
        const timestamp = new Date().toISOString();
        const signed = JSON.stringify({ purpose: 'federation-auth-verify', username: victim.owner, requesting_node: fedPeerId, timestamp });
        const signature = await sign(Buffer.from(fedSecret).toString('base64'), signed);
        // The audience proof a peer of this version sends (required from 4.0.0), so the refusal comes
        // from the deactivation and not from a missing proof.
        const proof = await audienceProof(Buffer.from(fedSecret).toString('base64'), signed, NODE_ID);
        const r = await json('/v1/federation/auth/verify', {
            method: 'POST',
            body: JSON.stringify({ username: victim.owner, password: PASSWORD, requesting_node: fedPeerId, timestamp, signature, ...proof }),
        });
        assert(r.status === 403 && r.body.error?.code === 'ACCOUNT_DISABLED', `expected 403 ACCOUNT_DISABLED, got ${r.status} ${r.body.error?.code}`);
    });

    // ── Isolation: the bystander is untouched ──
    await test('another owner and their agent are untouched', async () => {
        const a = await stillWorks(bystander.ownerToken);
        const b = await stillWorks(bystanderAgent.token);
        assert(a.ok, `bystander owner token, got ${a.status}`);
        assert(b.ok, `bystander agent token, got ${b.status}`);
    });

    // ── Reactivation: the person returns, their old credentials do not ──
    await test('reactivation lets the person log in fresh', async () => {
        const en = await json(`/v1/admin/owners/${victim.owner}/enable`, { method: 'POST', headers: bearer(op.ownerToken) });
        assert(en.status === 200 && en.body.data.disabled === false, `enable ${en.status}`);
        const login = await json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ username: victim.owner, password: PASSWORD }) });
        assert(login.status === 200, `login after enable ${login.status}: ${JSON.stringify(login.body?.error)}`);
    });
    await test('reactivation resumes the account\'s schedule without recreating it', async () => {
        const run = await operatorRunsSchedule();
        assert(run.result === 'success', `expected a successful run after reactivation, got ${run.result}: ${run.message}`);
    });
    await test('…but the credentials ended by deactivation stay dead', async () => {
        for (const [label, t] of [['owner', victim.ownerToken], ['agent', agent.token], ['pat', pat], ['app', appToken]] as const) {
            const r = await stillWorks(t);
            assert(!r.ok && r.status === 401, `${label} credential must stay dead after reactivation, got ${r.status}`);
        }
    });

    console.log(`\n${passed} passed, ${failed} failed\n`);
    process.exit(failed > 0 ? 1 : 0);
}

run().catch(err => { console.error('Suite crashed:', err); process.exit(1); });

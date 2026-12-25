/**
 * @file test/e2e-federated-sign-in-at-home.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A federated sign-in in which the person's password never reaches the visited node
 *   (decision 2026-12-13, P5), between TWO REAL NODES booted in this process: H, the person's home,
 *   and V, the node they sign in on. Each holds the other as an active member peer that may carry a
 *   sign-in.
 *
 *   WHAT IT ASSERTS:
 *     - H signs an attestation for a person signed in on H, for V alone, once the person has let V
 *       sign them in (POST /v1/federation/auth/attest); without the consent the answer names the
 *       consent to make; an unknown node, a link that may not carry a sign-in, a return address
 *       that is not a path and a caller with no session are refused.
 *     - V takes the attestation and mints the same visitor session the password relay minted (POST
 *       /v1/ghii/login/federated): role `federated`, the home GHII as `sub`, V's scopes. It refuses
 *       a second presentation, a changed text, one signed for another node, an expired one, one that
 *       is not a sign-in attestation, one naming a person of another node, and one from a peer V does
 *       not take sign-ins from.
 *     - The password relay is closed with a peer that reported 4.7.0 or newer, at both ends: V
 *       answers 409 FEDERATED_SIGN_IN_AT_HOME and reads no password, and H's verify endpoint answers
 *       403 PASSWORD_RELAY_CLOSED before it reads one. Inside the window (a peer on an older
 *       release) the relay still signs the person in, so their people keep working while their
 *       operator upgrades; past PASSWORD_RELAY_REMOVED_IN it is closed for every peer.
 *     - GET /v1/ghii/login/federated/start sends the browser to H's front page with the step, V's
 *       node id and the path back, and refuses with `?auth_error=` what it cannot start.
 *
 *     - From a page, V takes an attestation only for a sign-in this browser started (the one-time state
 *       of the start route) or after the person's press; a client that is no browser sends neither.
 *
 *   The two nodes follow the run's backend (test/helpers/own-node-db.ts).
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-federated-sign-in-at-home
 * @version-history
 *   v1.1.0 — 2026-12-25 — The sign-in of a page needs the browser's own start or a press, and a return
 *     path that ends on another site is refused (security review portion 55).
 *   v1.0.0 — 2026-12-13 — Initial (decision 2026-12-13, P5).
 */
import type { Server } from 'node:http';
import { sign } from '../src/auth/keypair.js';
import { audienceProof } from '../src/services/signed-node-request.js';
import { pqRequestHeaders } from '../src/auth/pq-request.js';
import { PASSWORD_RELAY_REMOVED_IN, HOME_SIGN_IN_PEER_FROM } from '../src/config/federation.js';
import { HOME_ATTESTATION_KIND } from '../src/services/federation/home-attestation.js';
import { getSoftwareVersion, versionAtLeast } from '../src/utils/version.js';
import { bootNode, setupOperator, addPeer, auth, type NodeState } from './helpers/federation-two-node.js';
import { suitePort } from './helpers/free-port.js';
import { registerOwner } from './helpers/owner-login.js';
import { BASE as RUNNER_BASE, test, assert, expectRefusal, finish } from './helpers/harness.js';

const stamp = Date.now().toString(36);
const H_ID = `aimeat-home-h-${stamp}`;
const V_ID = `aimeat-visit-v-${stamp}`;
/** The relay is still a format on this build only before PASSWORD_RELAY_REMOVED_IN. */
const windowOpen = !versionAtLeast(getSoftwareVersion(), PASSWORD_RELAY_REMOVED_IN);

function claims(token: string): Record<string, any> {
    return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
}

let H!: NodeState;
let V!: NodeState;
let personName = '';
let personPassword = '';
let personToken = '';

/** `from` tells `to` its version in a signed heartbeat, the only place a peer's version is read from. */
async function heartbeat(from: NodeState, to: NodeState, softwareVersion: string): Promise<void> {
    const payload = { node_id: from.nodeId, timestamp: new Date().toISOString(), version: 'v1', software_version: softwareVersion, stats: { uptime_hours: 1 } };
    const signed = JSON.stringify(payload);
    const body = JSON.stringify({ ...payload, signature: await sign(from.nodeKey.privateKey, signed), ...await audienceProof(from.nodeKey.privateKey, signed, to.nodeId) });
    const r = await to.json('/v1/federation/ping', {
        method: 'POST', body, headers: pqRequestHeaders(`${to.baseUrl}/v1/federation/ping`, { method: 'POST', body }),
    });
    assert(r.status === 200, `signed heartbeat ${from.nodeId} → ${to.nodeId}: ${r.status} ${JSON.stringify(r.body)}`);
}

const attest = (body: Record<string, unknown>, token = personToken) =>
    H.json('/v1/federation/auth/attest', { method: 'POST', headers: auth(token), body: JSON.stringify(body) });
const present = (attestation: string, signature: string) =>
    V.json('/v1/ghii/login/federated', { method: 'POST', body: JSON.stringify({ attestation, signature }) });

/** An attestation signed by hand with H's own key, for the refusals a real H never produces. */
async function forged(over: Record<string, unknown>): Promise<{ attestation: string; signature: string }> {
    const now = Date.now();
    const body = {
        kind: HOME_ATTESTATION_KIND, verified: true, ghii: `${personName}@${H_ID}`, owner: personName,
        display_name: personName, home_node: H_ID, home_url: H.baseUrl, audience: V_ID,
        issued_at: new Date(now).toISOString(), expires_at: new Date(now + 300_000).toISOString(), ...over,
    };
    const attestation = JSON.stringify(body);
    return { attestation, signature: await sign(H.nodeKey.privateKey, attestation) };
}

console.log('\n=== A federated sign-in in which the password stays at home ===\n');

const servers: Server[] = [];
try {
    await test('H and V boot with keys of their own, and each holds the other as a member peer that may carry a sign-in', async () => {
        H = await bootNode(suitePort(31500, RUNNER_BASE), H_ID, { federationAuthPolicy: 'all_peers' });
        servers.push(H.server);
        V = await bootNode(suitePort(31600, RUNNER_BASE), V_ID, { federationAuthPolicy: 'all_peers' });
        servers.push(V.server);
        assert(H.nodeKey.publicKey !== V.nodeKey.publicKey, 'H and V hold the same node key; no signature test below would mean anything');
        await setupOperator(H, `homeop${stamp}`);
        await setupOperator(V, `visitop${stamp}`);
        await addPeer(H, V_ID, V.baseUrl, V.nodeKey.publicKey, { tier: 'member', allow_federated_auth: true });
        await addPeer(V, H_ID, H.baseUrl, H.nodeKey.publicKey, { tier: 'member', allow_federated_auth: true });
        const p = await registerOwner(H.baseUrl, `fedhome${stamp}`);
        personName = p.name; personPassword = p.password; personToken = p.token;
        // Both name a release that signs attestations: the password relay is closed between them.
        await heartbeat(H, V, HOME_SIGN_IN_PEER_FROM);
        await heartbeat(V, H, HOME_SIGN_IN_PEER_FROM);
    });

    // ─── H: the attestation ───
    await test('H refuses an attestation to a caller with no session', async () => {
        const r = await H.json('/v1/federation/auth/attest', { method: 'POST', body: JSON.stringify({ audience: V_ID }) });
        expectRefusal(r, 401);
        assert(!r.body?.data?.attestation, 'nothing signed for a caller with no session');
    });

    await test('H refuses until the person has let V sign them in, and names the consent to make', async () => {
        const r = await attest({ audience: V_ID });
        assert(r.status === 403 && r.body.error?.code === 'CONSENT_REQUIRED', `no consent: ${r.status} ${JSON.stringify(r.body)}`);
        const c = r.body.error?.details?.consent;
        assert(c?.recipient === `node:${V_ID}` && c?.scope === 'auth' && c?.data_pattern === '_identity', `the consent to make: ${JSON.stringify(c)}`);
        const made = await H.json('/v1/consent', { method: 'POST', headers: auth(personToken), body: JSON.stringify(c) });
        assert(made.status === 201, `the consent the answer named is made as named: ${made.status} ${JSON.stringify(made.body?.error)}`);
    });

    await test('H refuses a node it has no active link to, and a return address that is not a path on that node', async () => {
        const unknown = await attest({ audience: `aimeat-nobody-${stamp}` });
        assert(unknown.status === 404 && unknown.body.error?.code === 'PEER_NOT_FOUND', `unknown node: ${unknown.status} ${JSON.stringify(unknown.body)}`);
        for (const back of ['//evil.example/x', 'https://evil.example/', 'x', '/\\evil']) {
            const r = await attest({ audience: V_ID, back });
            assert(r.status === 400 && r.body.error?.code === 'VALIDATION_ERROR', `back ${JSON.stringify(back)}: ${r.status} ${JSON.stringify(r.body)}`);
        }
    });

    await test('H refuses while its operator has not let the link to V carry a sign-in', async () => {
        const off = await H.json(`/v1/federation/peers/${V_ID}`, { method: 'PUT', headers: auth(H.ownerToken), body: JSON.stringify({ allow_federated_auth: false }) });
        assert(off.status === 200, `switch off: ${off.status}`);
        const r = await attest({ audience: V_ID });
        assert(r.status === 403 && r.body.error?.code === 'FEDERATION_AUTH_NOT_ALLOWED', `link closed: ${r.status} ${JSON.stringify(r.body)}`);
        const on = await H.json(`/v1/federation/peers/${V_ID}`, { method: 'PUT', headers: auth(H.ownerToken), body: JSON.stringify({ allow_federated_auth: true }) });
        assert(on.status === 200, `switch back on: ${on.status}`);
    });

    let first = { attestation: '', signature: '' };
    await test('H signs an attestation for V alone, and the address it answers is V\'s own, carrying it in the fragment', async () => {
        const r = await attest({ audience: V_ID, back: '/v1/home?tab=x' });
        assert(r.status === 200, `attest: ${r.status} ${JSON.stringify(r.body)}`);
        const d = r.body.data;
        const parsed = JSON.parse(d.attestation);
        assert(parsed.kind === HOME_ATTESTATION_KIND && parsed.audience === V_ID && parsed.home_node === H_ID, `what H signed: ${d.attestation}`);
        assert(parsed.ghii === `${personName}@${H_ID}` && parsed.owner === personName, `who: ${d.attestation}`);
        assert(!('password' in parsed), 'no password in an attestation');
        assert(String(d.continue_url).startsWith(`${V.baseUrl}/?auth_step=federated_signin#fed=`), `continue_url: ${d.continue_url}`);
        const frag = new URLSearchParams(String(d.continue_url).split('#')[1]);
        assert(Buffer.from(frag.get('fed') ?? '', 'base64url').toString() === d.attestation, 'the fragment carries the signed text unchanged');
        assert(frag.get('sig') === d.signature && frag.get('back') === '/v1/home?tab=x', `the fragment: ${d.continue_url}`);
        first = { attestation: d.attestation, signature: d.signature };
    });

    // ─── V: taking it ───
    await test('V takes it and mints a visitor session: role federated, the home GHII, V\'s own scopes', async () => {
        const r = await present(first.attestation, first.signature);
        assert(r.status === 200, `present: ${r.status} ${JSON.stringify(r.body)}`);
        const c = claims(r.body.data.token);
        assert(c.sub === `${personName}@${H_ID}` && c.owner === `${personName}@${H_ID}`, `sub/owner: ${c.sub}/${c.owner}`);
        assert(JSON.stringify(c.roles) === '["federated"]' && c.federated === true && c.homeNode === H_ID, `claims: ${JSON.stringify(c)}`);
        assert(c.node === V_ID && c.exp - c.iat <= 3600, `node ${c.node}, ttl ${c.exp - c.iat}`);
        assert(r.body.data.federated === true && r.body.data.home_node === H_ID, `answer: ${JSON.stringify(r.body.data)}`);
    });

    await test('V refuses the same attestation a second time', async () => {
        const r = await present(first.attestation, first.signature);
        assert(r.status === 401 && r.body.error?.code === 'ATTESTATION_USED', `second time: ${r.status} ${JSON.stringify(r.body)}`);
    });

    await test('V refuses a changed text: the signature covers the text as H wrote it', async () => {
        const fresh = await attest({ audience: V_ID });
        assert(fresh.status === 200, `attest: ${fresh.status}`);
        const changed = fresh.body.data.attestation.replace(`"display_name":"`, `"display_name":"X`);
        const r = await present(changed, fresh.body.data.signature);
        assert(r.status === 401 && r.body.error?.code === 'INVALID_ATTESTATION', `changed text: ${r.status} ${JSON.stringify(r.body)}`);
        const ok = await present(fresh.body.data.attestation, fresh.body.data.signature);
        assert(ok.status === 200, `the unchanged one was not used up by the forged one: ${ok.status} ${JSON.stringify(ok.body)}`);
    });

    await test('V refuses one signed for another node, an expired one, one of another kind, and one naming a person of another node', async () => {
        const cases: Array<[string, Record<string, unknown>, string]> = [
            ['another audience', { audience: `aimeat-other-${stamp}` }, 'WRONG_AUDIENCE'],
            ['expired', { expires_at: new Date(Date.now() - 1000).toISOString() }, 'ATTESTATION_EXPIRED'],
            ['another kind', { kind: 'aimeat.something-else/v1' }, 'INVALID_ATTESTATION'],
            ['not verified', { verified: false }, 'INVALID_ATTESTATION'],
            ['a person of another node', { ghii: `${personName}@${V_ID}` }, 'INVALID_ATTESTATION'],
            // An owner carrying an '@' passed the ghii comparison and named V's own account (change-prover, 2026-12-13).
            ['an owner naming V\'s own account', { owner: `${personName}@${V_ID}`, ghii: `${personName}@${V_ID}@${H_ID}` }, 'INVALID_ATTESTATION'],
        ];
        for (const [label, over, code] of cases) {
            const f = await forged(over);
            const r = await present(f.attestation, f.signature);
            assert(r.status === 401 && r.body.error?.code === code, `${label}: ${r.status} ${JSON.stringify(r.body)}`);
        }
        const unsigned = await present((await forged({})).attestation, 'AAAA');
        assert(unsigned.status === 401 && unsigned.body.error?.code === 'INVALID_ATTESTATION', `a signature that is not H's: ${unsigned.status}`);
        const missing = await V.json('/v1/ghii/login/federated', { method: 'POST', body: JSON.stringify({}) });
        assert(missing.status === 400 && missing.body.error?.code === 'VALIDATION_ERROR', `nothing sent: ${missing.status}`);
    });

    await test('V refuses an attestation from a peer it does not take sign-ins from, and takes none at all with the policy off', async () => {
        // The visited node's two answers are the password relay's (routes/ghii/register-login.ts):
        // under `specific_peers` the peer's own switch decides, and `disabled` admits nobody. Under
        // `all_peers` every peer whose tier may carry a sign-in is taken; the per-peer permission of
        // Core FED-16 is the home node's, asked in the attestation test above.
        const policy = V.config.federationAuthPolicy;
        try {
            V.config.federationAuthPolicy = 'specific_peers';
            const off = await V.json(`/v1/federation/peers/${H_ID}`, { method: 'PUT', headers: auth(V.ownerToken), body: JSON.stringify({ allow_federated_auth: false }) });
            assert(off.status === 200, `switch off: ${off.status}`);
            const f = await forged({});
            const r = await present(f.attestation, f.signature);
            assert(r.status === 403 && r.body.error?.code === 'FEDERATION_AUTH_NOT_ALLOWED', `closed for this peer: ${r.status} ${JSON.stringify(r.body)}`);
            const on = await V.json(`/v1/federation/peers/${H_ID}`, { method: 'PUT', headers: auth(V.ownerToken), body: JSON.stringify({ allow_federated_auth: true }) });
            assert(on.status === 200, `switch back on: ${on.status}`);
            V.config.federationAuthPolicy = 'disabled';
            const g = await forged({});
            const d = await present(g.attestation, g.signature);
            assert(d.status === 403 && d.body.error?.code === 'FEDERATION_AUTH_DISABLED', `policy off: ${d.status} ${JSON.stringify(d.body)}`);
        } finally {
            V.config.federationAuthPolicy = policy;
        }
    });

    // ─── The password relay, closed between nodes that sign attestations ───
    await test('V does not send a password to a home node on 4.7.0 or newer: 409 FEDERATED_SIGN_IN_AT_HOME, with where to start', async () => {
        const r = await V.json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ username: `${personName}@${H_ID}`, password: personPassword }) });
        assert(r.status === 409 && r.body.error?.code === 'FEDERATED_SIGN_IN_AT_HOME', `relay closed on V: ${r.status} ${JSON.stringify(r.body)}`);
        assert(r.body.error?.details?.start_url === `/v1/ghii/login/federated/start?home=${encodeURIComponent(H_ID)}`, `start_url: ${JSON.stringify(r.body.error?.details)}`);
    });

    const verifyAsV = async () => {
        const timestamp = new Date().toISOString();
        const signed = JSON.stringify({ purpose: 'federation-auth-verify', username: personName, requesting_node: V_ID, timestamp });
        const signature = await sign(V.nodeKey.privateKey, signed);
        const proof = await audienceProof(V.nodeKey.privateKey, signed, H_ID);
        return H.json('/v1/federation/auth/verify', {
            method: 'POST',
            body: JSON.stringify({ username: personName, password: personPassword, requesting_node: V_ID, timestamp, signature, ...proof }),
        });
    };

    await test('H does not check a password sent by a node on 4.7.0 or newer: 403 PASSWORD_RELAY_CLOSED', async () => {
        const r = await verifyAsV();
        assert(r.status === 403 && r.body.error?.code === 'PASSWORD_RELAY_CLOSED', `relay closed on H: ${r.status} ${JSON.stringify(r.body)}`);
    });

    // ─── Inside the window: a peer on an older release keeps the relay ───
    await test(windowOpen
        ? 'inside the window, a home node on an older release still signs its person in through the relay'
        : 'past the window, the relay is closed with a peer on an older release too', async () => {
        await heartbeat(H, V, '4.6.0');
        await heartbeat(V, H, '4.6.0');
        const r = await V.json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ username: `${personName}@${H_ID}`, password: personPassword }) });
        // Inside the window the relay signs the same visitor the attestation mints; past it, both ends refuse.
        const relayed = r.status === 200 && r.body.data?.federated === true && claims(r.body.data.token).sub === `${personName}@${H_ID}`;
        const refusedOnV = r.status === 409 && r.body.error?.code === 'FEDERATED_SIGN_IN_AT_HOME';
        assert(windowOpen ? relayed : refusedOnV, `relay ${windowOpen ? 'inside' : 'past'} the window: ${r.status} ${JSON.stringify(r.body)}`);
        const h = await verifyAsV();
        const refusedOnH = h.status === 403 && h.body.error?.code === 'PASSWORD_RELAY_CLOSED';
        assert(windowOpen ? !refusedOnH : refusedOnH, `verify ${windowOpen ? 'inside' : 'past'} the window: ${h.status} ${JSON.stringify(h.body?.error)}`);
    });

    // ─── The start route ───
    const start = (query: string) => fetch(`${V.baseUrl}/v1/ghii/login/federated/start?${query}`, { redirect: 'manual' });

    await test('the start route sends a home node on an older release back with HOME_SIGN_IN_UNAVAILABLE, inside the window', async () => {
        const r = await start(`home=${H_ID}&back=%2Fv1%2Fhome`);
        assert(r.status === 302, `status ${r.status}`);
        const where = r.headers.get('location') ?? '';
        const backHere = where === `${V.baseUrl}/v1/home?auth_error=HOME_SIGN_IN_UNAVAILABLE`;
        const atHome = where.startsWith(`${H.baseUrl}/?auth_step=federated_start`);
        assert(windowOpen ? backHere : atHome, `location ${windowOpen ? 'inside' : 'past'} the window: ${where}`);
    });

    await test('the start route sends the browser to H\'s front page with the step, V\'s node id and the path back', async () => {
        await heartbeat(H, V, HOME_SIGN_IN_PEER_FROM);
        const r = await start(`home=${H_ID}&back=%2Fv1%2Fhome%3Ftab%3Dx`);
        assert(r.status === 302, `status ${r.status}`);
        const where = new URL(r.headers.get('location') ?? '');
        assert(where.origin === new URL(H.baseUrl).origin && where.pathname === '/', `to H's front page: ${where}`);
        assert(where.searchParams.get('auth_step') === 'federated_start' && where.searchParams.get('audience') === V_ID, `step: ${where}`);
        assert(where.searchParams.get('back') === '/v1/home?tab=x', `back: ${where}`);
    });

    // ─── In a browser: a sign-in this browser started, or a press (security review portion 55) ───
    /** What V's own page sends: a browser sets both headers on every POST, and page script cannot change them. */
    const pageHeaders = (cookie = '') => ({ Origin: V.baseUrl, 'Sec-Fetch-Site': 'same-origin', ...(cookie ? { Cookie: cookie } : {}) });
    const fromPage = (body: Record<string, unknown>, cookie = '') =>
        V.json('/v1/ghii/login/federated', { method: 'POST', headers: pageHeaders(cookie), body: JSON.stringify(body) });
    /** The start as V's own page makes it: the state it put on the return path, and the cookie it set. */
    const startFromPage = async (back: string, site = 'same-origin') => {
        const r = await fetch(`${V.baseUrl}/v1/ghii/login/federated/start?home=${H_ID}&back=${encodeURIComponent(back)}`, {
            redirect: 'manual', headers: { 'Sec-Fetch-Site': site },
        });
        const sent = new URL(r.headers.get('location') ?? '').searchParams.get('back') ?? '';
        const set = r.headers.getSetCookie();
        return { status: r.status, back: sent, state: new URL(sent || '/', V.baseUrl).searchParams.get('fed_state') ?? '', set, cookie: (set[0] ?? '').split(';')[0] };
    };

    await test('from a page, V refuses an attestation that this browser did not ask for and nobody confirmed: 409 SIGN_IN_NOT_CONFIRMED, and the attestation is not used up', async () => {
        const f = await forged({});
        const r = await fromPage(f);
        assert(r.status === 409 && r.body.error?.code === 'SIGN_IN_NOT_CONFIRMED', `no state, no press: ${r.status} ${JSON.stringify(r.body)}`);
        assert(!r.body?.data?.token, 'no session in the refusal');
        const pressed = await fromPage({ ...f, confirmed: true });
        assert(pressed.status === 200 && claims(pressed.body.data.token).sub === `${personName}@${H_ID}`, `after the press: ${pressed.status} ${JSON.stringify(pressed.body?.error)}`);
    });

    await test('from a page, a sign-in that this browser started goes through with no press, once', async () => {
        const s = await startFromPage('/v1/home?tab=x#top');
        assert(s.status === 302 && s.state.length >= 20 && s.back === `/v1/home?tab=x&fed_state=${s.state}#top`, `start: ${JSON.stringify(s)}`);
        assert(s.set.length === 1 && /HttpOnly/i.test(s.set[0]) && /SameSite=Lax/i.test(s.set[0]), `the cookie: ${JSON.stringify(s.set)}`);
        // H hands the return path on as it got it, state included, so a home on an older release works too.
        const a = await attest({ audience: V_ID, back: s.back });
        assert(a.status === 200, `attest: ${a.status} ${JSON.stringify(a.body?.error)}`);
        assert(new URLSearchParams(String(a.body.data.continue_url).split('#')[1]).get('back') === s.back, `continue_url: ${a.body.data.continue_url}`);
        const body = { attestation: a.body.data.attestation, signature: a.body.data.signature, state: s.state };
        const elsewhere = await fromPage(body);
        assert(elsewhere.status === 409 && elsewhere.body.error?.code === 'SIGN_IN_NOT_CONFIRMED', `another browser with the state: ${elsewhere.status} ${JSON.stringify(elsewhere.body)}`);
        const done = await fetch(`${V.baseUrl}/v1/ghii/login/federated`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...pageHeaders(s.cookie) }, body: JSON.stringify(body) });
        assert(done.status === 200, `the browser that started: ${done.status} ${await done.text()}`);
        assert(done.headers.getSetCookie().some(c => c.startsWith(s.cookie.split('=')[0]) && /Expires=Thu, 01 Jan 1970/i.test(c)), `the state is taken once: ${JSON.stringify(done.headers.getSetCookie())}`);
    });

    await test('a start that another site or a link in a message made sets no state, so its return asks for the press', async () => {
        for (const site of ['cross-site', 'same-site', 'none']) {
            const s = await startFromPage('/v1/home', site);
            assert(s.status === 302 && s.back === '/v1/home' && s.set.length === 0, `${site}: ${JSON.stringify(s)}`);
        }
        // Too long to carry a state and still be a return path the home node takes: no state either.
        const long = await startFromPage(`/${'a'.repeat(500)}`);
        assert(long.status === 302 && long.state === '' && long.set.length === 0, `a long path: ${JSON.stringify(long)}`);
    });

    await test('neither the start route nor H\'s attest route takes a return path that ends on another site once its dot parts are removed', async () => {
        const s = await startFromPage('/.//evil.example');
        assert(s.status === 302 && s.back.startsWith('/?fed_state='), `start: ${JSON.stringify(s)}`);
        const r = await attest({ audience: V_ID, back: '/.//evil.example' });
        assert(r.status === 400 && r.body.error?.code === 'VALIDATION_ERROR', `attest: ${r.status} ${JSON.stringify(r.body)}`);
    });

    await test('the start route refuses an unknown home node and keeps a return address on V', async () => {
        const r = await start(`home=aimeat-nobody-${stamp}&back=%2F%2Fevil.example%2F`);
        assert(r.status === 302, `status ${r.status}`);
        assert(r.headers.get('location') === `${V.baseUrl}/?auth_error=FEDERATION_UNREACHABLE`, `location: ${r.headers.get('location')}`);
    });
} finally {
    for (const s of servers) await new Promise<void>(r => s.close(() => r()));
}

finish();

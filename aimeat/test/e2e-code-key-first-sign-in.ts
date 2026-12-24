/**
 * @file test/e2e-code-key-first-sign-in.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A code key's first sign-in replaces the key, whichever way the holder signs in, and a
 *   code key acts only on the account it made (secaudit2026nov08 round 14).
 *
 *   WHY. An organism owner mints a code key: the node makes an account whose password is the code, and
 *   the owner who minted it knows the code. The holder's first sign-in replaces it with a password only
 *   the holder sees. (1) That replacement ran only on a password or passkey sign-in with a login count
 *   of 0, so a holder whose first sign-in was an emailed link (or an identity provider) kept the code as
 *   a working password, and the key could no longer be cancelled
 *   (key-credentials:rotation-gated-on-login-count-not-pending-invitation). (2) The key's invitation
 *   names its account by the bare name, which is released when the account is erased, so a key whose
 *   account was erased cancelled (erased) the next account of that name, and a cancelled key replaced
 *   the password of a later account of the name at its first sign-in
 *   (routes/organisms/workspace-access.ts:code-invitation-provisionedOwner-survives-account-erasure).
 *
 *   WHAT IT PROVES. A link sign-in as the key's first sign-in goes to the sign-in details screen
 *   (`/?auth_step=key_credentials`), the code stops signing in, and that session (only it, only once)
 *   gets a new password at POST /v1/ghii/key-credentials, which signs in. A key whose account was
 *   erased does not touch the next account of the name; a cancelled key does not replace the
 *   password of a later account of the name. Kept: a key's first password sign-in still answers the
 *   new password and the code stops working; cancelling an un-used key still removes its account; the
 *   owner of another organism is refused the cancel (403).
 *
 *   (3) An agent key POST /v1/ghii/verify-email handed out before the first sign-in, to whoever proved
 *   an address with the code, stops at that sign-in: it mints no token and its tokens are refused, and
 *   the answer says so (`agent_keys_ended`). Kept: no line when no such key exists, and a sign-in link
 *   after the first sign-in, or on an account no key made, gives an agent key that works.
 *
 *   Runs on the runner's node (no mail needed): the address is marked verified and the link issued
 *   behind the server's back (helpers/seed-password.ts seedSignInLink).
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-code-key-first-sign-in
 * @version-history
 *   v1.4.1 — 2026-12-24 — The account is erased with its new password, which the erasure asks for now.
 *   v1.4.0 — 2026-12-21 — A code under 20 characters does not sign in alone and still signs in with the
 *     username; the mint answers key_alone. The key-alone codes are 20 characters or more.
 *   v1.3.0 — 2026-12-21 — The key alone (POST /v1/ghii/login with `key`) signs the key's account in, answers
 *     the new details, and stops after that first sign-in; a key that names no account answers as a
 *     wrong password, and a key with a username is refused.
 *   v1.2.0 — 2026-12-15 — The first sign-in closes the open MCP stream of an agent key from before it,
 *     and the holder's new agent key opens one that stays (coherence C4).
 *   v1.1.1 — 2026-12-01 — openLink presses Sign in after the GET, which no longer spends the link.
 *   v1.1.0 — 2026-11-08 — (3), secaudit2026nov08b round 15 (pre-first-sign-in-app-agent-key-survives-rotation).
 *   v1.0.0 — 2026-11-08 — Initial (secaudit2026nov08 round 14).
 */
import { registerOwner } from './helpers/owner-login.js';
import { seedSignInLink } from './helpers/seed-password.js';
import { seedEmailVerification } from './helpers/verified-email.js';
import { openSignInLink } from './helpers/open-sign-in-link.js';
import { sign } from '../src/auth/keypair.js';
import { openListenStream } from './helpers/mcp-listen.js';

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';
const STAMP = `${Date.now() % 1_000_000}${Math.floor(Math.random() * 100)}`;

let passed = 0, failed = 0;
async function test(name: string, fn: () => Promise<void>) {
    try { await fn(); passed++; console.log(`  ✅ ${name}`); }
    catch (err) { failed++; console.error(`  ❌ ${name}: ${(err as Error).message}`); }
}
function assert(cond: boolean, msg: string) { if (!cond) throw new Error(msg); }
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

async function json(path: string, opts: RequestInit = {}): Promise<{ status: number; body: any }> {
    const res = await fetch(`${BASE}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', ...opts.headers } });
    const ct = res.headers.get('content-type') ?? '';
    return { status: res.status, body: ct.includes('json') ? await res.json() : { _raw: await res.text() } };
}
const login = (username: string, password: string) => json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ username, password }) });

async function organismOf(token: string, label: string): Promise<string> {
    const org = await json('/v1/organisms', { method: 'POST', headers: auth(token),
        body: JSON.stringify({ name: `Key ${label} ${STAMP}`, type: 'project', join_policy: 'invite_only', visibility: 'public' }) });
    assert(org.status === 201, `organism ${org.status}: ${JSON.stringify(org.body?.error)}`);
    return org.body.data.organism.id as string;
}

async function mintKey(token: string, orgId: string, username: string, code: string): Promise<string> {
    const r = await json(`/v1/organisms/${orgId}/invitations/code`, { method: 'POST', headers: auth(token),
        body: JSON.stringify({ email: `${username}@example.test`, username, code, display_name: username }) });
    assert(r.status === 201, `mint ${username} ${r.status}: ${JSON.stringify(r.body?.error)}`);
    return r.body.data.invitation.id as string;
}

/** Open a sign-in link as a browser does: the redirect and the session's access token. */
async function openLink(username: string): Promise<{ location: string; token: string }> {
    const link = await seedSignInLink(BASE, username, `${username}@example.test`);
    const opened = await openSignInLink(link);
    const rt = /(?:^|;\s*)aimeat_rt=([^;]*)/m.exec(opened.headers.getSetCookie().join('\n'))?.[1];
    assert(opened.status === 302 && !!rt, `the link opened no session: ${opened.status} ${opened.headers.get('location')}`);
    const refreshed = await fetch(`${BASE}/v1/auth/refresh`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: `aimeat_rt=${rt}`, 'X-AIMEAT-Refresh': '1' },
    });
    const body = await refreshed.json() as { data?: { token?: string } };
    assert(refreshed.status === 200 && typeof body.data?.token === 'string', `refresh ${refreshed.status}`);
    return { location: opened.headers.get('location') ?? '', token: body.data!.token! };
}

console.log('\n=== A code key\'s first sign-in, every way in ===\n');

const alice = await registerOwner(BASE, `ckalice${STAMP}`);
const bob = await registerOwner(BASE, `ckbob${STAMP}`);
const aliceOrg = await organismOf(alice.token, 'alice');
const bobOrg = await organismOf(bob.token, 'bob');

await test('a key whose first sign-in is an emailed link stops being the password, and that session gets the new one once', async () => {
    const holder = `cklink${STAMP}`, code = 'LinkKeyCode-1234';
    await mintKey(alice.token, aliceOrg, holder, code);
    const first = await openLink(holder);
    const byCode = await login(holder, code);
    assert(byCode.status === 401, `the key still signs in after the holder's first sign-in by a link: ${byCode.status}`);
    assert(/\/\?auth_step=key_credentials$/.test(first.location), `the first sign-in goes to the sign-in details screen: ${first.location}`);
    const shown = await json('/v1/ghii/key-credentials', { method: 'POST', headers: auth(first.token), body: '{}' });
    assert(shown.status === 200 && typeof shown.body.data?.key_credentials?.password === 'string',
        `the screen gets the new details: ${shown.status} ${JSON.stringify(shown.body?.error)}`);
    assert(shown.body.data.key_credentials.username === holder, `the details name the account: ${shown.body.data.key_credentials.username}`);
    assert(shown.body.data.key_credentials.email_sent === false, 'the details are shown, not mailed');
    const again = await json('/v1/ghii/key-credentials', { method: 'POST', headers: auth(first.token), body: '{}' });
    assert(again.status === 404, `the details are given once: ${again.status}`);
    const fresh = await login(holder, shown.body.data.key_credentials.password);
    assert(fresh.status === 200 && !fresh.body.data.key_credentials, `the new password signs in: ${fresh.status} ${JSON.stringify(fresh.body?.error)}`);
});

await test('the details wait only for the session that signed in: another session of the account gets none', async () => {
    const holder = `cklink2${STAMP}`, code = 'LinkKeyCode-5678';
    await mintKey(alice.token, aliceOrg, holder, code);
    await openLink(holder);
    const other = await openLink(holder);
    assert(!/auth_step=key_credentials/.test(other.location), `a later sign-in is not a first one: ${other.location}`);
    const shown = await json('/v1/ghii/key-credentials', { method: 'POST', headers: auth(other.token), body: '{}' });
    assert(shown.status === 404, `another session gets the details: ${shown.status}`);
});

await test('kept: a key\'s first password sign-in answers the new password, and the code stops working', async () => {
    const holder = `ckpw${STAMP}`, code = 'PwKeyCode-12345';
    await mintKey(alice.token, aliceOrg, holder, code);
    const first = await login(holder, code);
    assert(first.status === 200 && typeof first.body.data.key_credentials?.password === 'string',
        `first sign-in ${first.status}: ${JSON.stringify(first.body.data?.key_credentials ?? first.body.error)}`);
    assert((await login(holder, code)).status === 401, 'the code still signs in');
    const later = await openLink(holder);
    assert(!/auth_step=key_credentials/.test(later.location), `a link after the first sign-in is a plain sign-in: ${later.location}`);
});

// decision-a-code-key-signs-in-in-the-node-s-own-window (2026-12-21): the holder types the key alone in
// the node's window, which posts it as `key` (services/owner/code-key-lookup.ts).
await test('the code key alone signs in, answers the new details, and stops after that first sign-in', async () => {
    const holder = `ckkey${STAMP}`, code = `KeyAlone-${STAMP}-abcdefgh`;
    const keyLogin = (body: Record<string, unknown>) => json('/v1/ghii/login', { method: 'POST', body: JSON.stringify(body) });
    const minted = await json(`/v1/organisms/${aliceOrg}/invitations/code`, { method: 'POST', headers: auth(alice.token),
        body: JSON.stringify({ email: `${holder}@example.test`, username: holder, code, display_name: holder }) });
    assert(minted.status === 201 && minted.body.data.key_alone === true, `the mint says a long code signs in alone: ${minted.status} ${minted.body.data?.key_alone}`);
    const wrong = await keyLogin({ key: `Not-the-key-${STAMP}` });
    assert(wrong.status === 401 && wrong.body.error?.message === 'Invalid username or password', `a key that names no account answers as a wrong password: ${wrong.status} ${JSON.stringify(wrong.body.error)}`);
    const both = await keyLogin({ key: code, username: holder, password: code });
    assert(both.status === 400 && both.body.error?.code === 'VALIDATION_ERROR', `a key with a username is refused: ${both.status} ${both.body.error?.code}`);
    const first = await keyLogin({ key: code });
    const kc = first.body.data?.key_credentials;
    assert(first.status === 200 && typeof first.body.data?.token === 'string' && kc?.username === holder && typeof kc?.password === 'string',
        `the key alone signs in and answers the details: ${first.status} ${JSON.stringify(kc ?? first.body.error)}`);
    const me = await json('/v1/ghii/me', { headers: auth(first.body.data.token) });
    assert(me.status === 200 && JSON.stringify(me.body.data ?? {}).includes(holder), `the session is the key's account: ${me.status}`);
    assert((await login(holder, kc.password)).status === 200, 'the new password signs in');
    const again = await keyLogin({ key: code });
    assert(again.status === 401, `the key no longer signs in after the first sign-in: ${again.status}`);
});

// Two owners can choose the same code for two keys. The key alone then names no single account, so it
// signs nobody in, and each holder still signs in with the username and the code (change-prover run
// of 2026-12-21: the key alone signed Bob's holder in to Alice's holder's account).
await test('a code two keys share signs in nobody by itself, and each holder still signs in with the username', async () => {
    const shared = `Shared-${STAMP}-code-long-enough`, aliceHolder = `ckdupa${STAMP}`, bobHolder = `ckdupb${STAMP}`;
    const keyLogin = (body: Record<string, unknown>) => json('/v1/ghii/login', { method: 'POST', body: JSON.stringify(body) });
    await mintKey(alice.token, aliceOrg, aliceHolder, shared);
    await mintKey(bob.token, bobOrg, bobHolder, shared);
    const alone = await keyLogin({ key: shared });
    assert(alone.status === 401, `the shared code alone signs in as ${alone.body.data?.key_credentials?.username ?? '?'}: ${alone.status}`);
    const bobIn = await login(bobHolder, shared);
    assert(bobIn.status === 200 && bobIn.body.data?.key_credentials?.username === bobHolder,
        `Bob's holder signs in to their own account with the username: ${bobIn.status} ${JSON.stringify(bobIn.body.data?.key_credentials?.username ?? bobIn.body.error)}`);
    const bobMe = await json('/v1/ghii/me', { headers: auth(bobIn.body.data.token) });
    assert(bobMe.status === 200 && JSON.stringify(bobMe.body.data ?? {}).includes(bobHolder), `Bob's holder's session is their own account: ${bobMe.status}`);
    const aliceIn = await login(aliceHolder, shared);
    assert(aliceIn.status === 200 && aliceIn.body.data?.key_credentials?.username === aliceHolder,
        `Alice's holder's account was left alone: ${aliceIn.status} ${JSON.stringify(aliceIn.body.data?.key_credentials?.username ?? aliceIn.body.error)}`);
    const aliceMe = await json('/v1/ghii/me', { headers: auth(aliceIn.body.data.token) });
    assert(aliceMe.status === 200 && JSON.stringify(aliceMe.body.data ?? {}).includes(aliceHolder), `Alice's holder's session is their own account: ${aliceMe.status}`);
});

// Without the username a guess may hit any pending key on the node, so only a code of 20 characters or
// more signs in alone (decision of 2026-12-21). A shorter code still signs in with the username.
await test('a code under 20 characters does not sign in alone, and its holder signs in with the username', async () => {
    const holder = `ckshort${STAMP}`, code = `Short-${STAMP}`.slice(0, 19);
    const keyLogin = (body: Record<string, unknown>) => json('/v1/ghii/login', { method: 'POST', body: JSON.stringify(body) });
    const r = await json(`/v1/organisms/${aliceOrg}/invitations/code`, { method: 'POST', headers: auth(alice.token),
        body: JSON.stringify({ email: `${holder}@example.test`, username: holder, code, display_name: holder }) });
    assert(r.status === 201 && r.body.data.key_alone === false, `the mint says the short code needs the username: ${r.status} ${r.body.data?.key_alone}`);
    const alone = await keyLogin({ key: code });
    assert(alone.status === 401, `the short code alone signs in as ${alone.body.data?.key_credentials?.username ?? '?'}: ${alone.status}`);
    const withName = await login(holder, code);
    assert(withName.status === 200 && withName.body.data?.key_credentials?.username === holder,
        `the holder signs in with the username and the code: ${withName.status} ${JSON.stringify(withName.body.data?.key_credentials?.username ?? withName.body.error)}`);
    const me = await json('/v1/ghii/me', { headers: auth(withName.body.data.token) });
    assert(me.status === 200 && JSON.stringify(me.body.data ?? {}).includes(holder), `the session is the holder's account: ${me.status}`);
});

await test('a key whose account was erased leaves the next account of the name alone when it is cancelled', async () => {
    const name = `ckreuse${STAMP}`;
    const oldKey = await mintKey(alice.token, aliceOrg, name, 'ReuseKeyCode-111');
    const first = await login(name, 'ReuseKeyCode-111');
    assert(first.status === 200, `first sign-in ${first.status}`);
    // The first sign-in replaced the code with a password of the account's own, which confirms the deletion.
    const del = await json(`/v1/owners/${name}`, { method: 'DELETE', headers: auth(first.body.data.token), body: JSON.stringify({ password: first.body.data.key_credentials.password }) });
    assert(del.status === 200, `self delete ${del.status}: ${JSON.stringify(del.body?.error)}`);
    await mintKey(bob.token, bobOrg, name, 'ReuseKeyCode-222');
    await json(`/v1/organisms/${aliceOrg}/invitations/code/${oldKey}/cancel`, { method: 'POST', headers: auth(alice.token), body: '{}' });
    const bobs = await login(name, 'ReuseKeyCode-222');
    assert(bobs.status === 200, `the next account of the name was removed by the old key's cancel: ${bobs.status} ${JSON.stringify(bobs.body?.error)}`);
    assert(typeof bobs.body.data.key_credentials?.password === 'string', 'the new key\'s own first sign-in still replaces its code');
});

await test('a cancelled key does not replace the password of a later account of the name', async () => {
    const name = `ckcancel${STAMP}`;
    const key = await mintKey(alice.token, aliceOrg, name, 'CancelKeyCode-11');
    const cancel = await json(`/v1/organisms/${aliceOrg}/invitations/code/${key}/cancel`, { method: 'POST', headers: auth(alice.token), body: '{}' });
    assert(cancel.status === 200, `kept: an un-used key is cancelled and its account removed: ${cancel.status} ${JSON.stringify(cancel.body?.error)}`);
    assert((await login(name, 'CancelKeyCode-11')).status === 401, 'kept: the cancelled key\'s account is gone');
    const chosen = 'Chosen-Password-77';
    const reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: name, display_name: name, password: chosen }) });
    assert(reg.status === 201, `a later account of the name registers: ${reg.status} ${JSON.stringify(reg.body?.error)}`);
    const first = await login(name, chosen);
    assert(first.status === 200 && !first.body.data.key_credentials,
        `the old key replaced a later account's password at its first sign-in: ${first.status} ${JSON.stringify(first.body.data?.key_credentials)}`);
    const second = await login(name, chosen);
    assert(second.status === 200, `the chosen password no longer signs in: ${second.status}`);
});

await test('the owner of another organism cannot cancel this organism\'s key, and its account stays', async () => {
    const name = `ckother${STAMP}`;
    const key = await mintKey(alice.token, aliceOrg, name, 'OtherKeyCode-123');
    const r = await json(`/v1/organisms/${aliceOrg}/invitations/code/${key}/cancel`, { method: 'POST', headers: auth(bob.token), body: '{}' });
    assert(r.status === 403, `another organism's owner cancelled the key: ${r.status} ${JSON.stringify(r.body?.error)}`);
    const first = await login(name, 'OtherKeyCode-123');
    assert(first.status === 200, `the key's account is gone after a refused cancel: ${first.status}`);
});

await test('POST /v1/ghii/key-credentials refuses a caller with no sign-in', async () => {
    const r = await json('/v1/ghii/key-credentials', { method: 'POST', body: '{}' });
    assert(r.status === 401, `no token: ${r.status}`);
});

// ── An agent key handed out with the code before the first sign-in (secaudit2026nov08b round 15) ──

/** Mint an agent token with the agent's private key, as a program does at POST /v1/auth/token. */
async function agentTokenWith(gaii: string, privateKey: string): Promise<{ status: number; body: any }> {
    const timestamp = new Date().toISOString();
    const signature = await sign(privateKey, gaii + timestamp);
    return json('/v1/auth/token', { method: 'POST', body: JSON.stringify({ gaii, timestamp, signature }) });
}

await test('an agent key given out with the code before the holder\'s first sign-in stops at that sign-in, and the answer says so', async () => {
    const holder = `ckagent${STAMP}`, code = 'AgentKeyCode-1234';
    await mintKey(alice.token, aliceOrg, holder, code);
    // Whoever knows the code proves an address of their own on the account before the holder signs in.
    const other = `minter-${holder}@example.test`;
    const attach = await json('/v1/ghii/login/attach-email', { method: 'POST', body: JSON.stringify({ username: holder, password: code, email: other }) });
    assert(attach.status === 200, `attach-email with the code ${attach.status}: ${JSON.stringify(attach.body?.error)}`);
    const id = await seedEmailVerification(holder, other, '515151');
    const proved = await json('/v1/ghii/verify-email', { method: 'POST', body: JSON.stringify({ verification_id: id, code: '515151' }) });
    assert(proved.status === 200 && typeof proved.body.data?.agent_private_key === 'string', `verify-email ${proved.status}: ${JSON.stringify(proved.body?.error)}`);
    const gaii = proved.body.data.agent.gaii as string, privateKey = proved.body.data.agent_private_key as string;
    const early = proved.body.data.token as string;
    const before = await agentTokenWith(gaii, privateKey);
    assert(before.status === 200, `the agent key mints a token before the first sign-in: ${before.status}`);
    const first = await login(holder, code);
    assert(first.status === 200 && typeof first.body.data.key_credentials?.password === 'string', `first sign-in ${first.status}: ${JSON.stringify(first.body?.error)}`);
    const after = await agentTokenWith(gaii, privateKey);
    assert(after.status === 401, `the agent key from before the first sign-in still mints a token: ${after.status}`);
    for (const t of [early, before.body.data?.token as string]) {
        const read = await json('/v1/memory', { headers: auth(t) });
        assert(read.status === 401, `an agent token from before the first sign-in still reads: ${read.status}`);
    }
    assert(first.body.data.key_credentials.agent_keys_ended === 1, `the answer says an agent key stopped: ${JSON.stringify(first.body.data.key_credentials)}`);
});

// Coherence C4: the first sign-in closed the agent's tunnel and left its open MCP streams, which went on
// hearing the agent's change events until they went idle.
await test('the first sign-in closes the open MCP stream of an agent key from before it, and the holder\'s new agent connects', async () => {
    const holder = `ckmcp${STAMP}`, code = 'McpStreamCode-1234';
    await mintKey(alice.token, aliceOrg, holder, code);
    const other = `minter-${holder}@example.test`;
    const attach = await json('/v1/ghii/login/attach-email', { method: 'POST', body: JSON.stringify({ username: holder, password: code, email: other }) });
    assert(attach.status === 200, `attach-email with the code ${attach.status}: ${JSON.stringify(attach.body?.error)}`);
    const id = await seedEmailVerification(holder, other, '626262');
    const proved = await json('/v1/ghii/verify-email', { method: 'POST', body: JSON.stringify({ verification_id: id, code: '626262' }) });
    assert(proved.status === 200 && typeof proved.body.data?.token === 'string', `verify-email ${proved.status}: ${JSON.stringify(proved.body?.error)}`);
    const stream = await openListenStream(BASE, proved.body.data.token as string);
    try {
        assert(!(await stream.ended(300)), 'the stream is open before the first sign-in');
        const first = await login(holder, code);
        assert(first.status === 200 && first.body.data.key_credentials?.agent_keys_ended === 1, `first sign-in ${first.status}: ${JSON.stringify(first.body?.data?.key_credentials ?? first.body?.error)}`);
        assert(await stream.ended(3000), 'the agent\'s open MCP stream from before the first sign-in is still open');
    } finally { await stream.cancel(); }
    // Kept: the holder's agent key from a sign-in link after the first sign-in opens a stream that stays.
    const link = await seedSignInLink(BASE, holder, other);
    const entered = await json(`/v1/ghii/magic-link/verify?token=${encodeURIComponent(new URL(link).searchParams.get('token') ?? '')}`);
    assert(entered.status === 200 && typeof entered.body.data?.agent_private_key === 'string', `magic-link/verify ${entered.status}: ${JSON.stringify(entered.body?.error)}`);
    const minted = await agentTokenWith(entered.body.data.agent.gaii, entered.body.data.agent_private_key);
    assert(minted.status === 200, `the new agent key mints a token: ${minted.status}`);
    const again = await openListenStream(BASE, minted.body.data.token as string);
    try { assert(!(await again.ended(1000)), 'the stream the new key opened stays open'); } finally { await again.cancel(); }
});

await test('kept: a holder with no agent key from before the first sign-in is told of none', async () => {
    const holder = `cknoagent${STAMP}`, code = 'NoAgentKeyCode-12';
    await mintKey(alice.token, aliceOrg, holder, code);
    const first = await login(holder, code);
    assert(first.status === 200 && typeof first.body.data.key_credentials?.password === 'string', `first sign-in ${first.status}`);
    assert(first.body.data.key_credentials.agent_keys_ended === undefined, `no agent key, no line: ${JSON.stringify(first.body.data.key_credentials)}`);
});

await test('kept: after the first sign-in, a sign-in link gives the holder an agent key that works', async () => {
    const holder = `ckagent${STAMP}`;
    const link = await seedSignInLink(BASE, holder, `minter-${holder}@example.test`);
    const token = new URL(link).searchParams.get('token') ?? '';
    const entered = await json(`/v1/ghii/magic-link/verify?token=${encodeURIComponent(token)}`);
    assert(entered.status === 200 && typeof entered.body.data?.agent_private_key === 'string', `magic-link/verify ${entered.status}: ${JSON.stringify(entered.body?.error)}`);
    const minted = await agentTokenWith(entered.body.data.agent.gaii, entered.body.data.agent_private_key);
    assert(minted.status === 200, `the agent key given after the first sign-in mints a token: ${minted.status}`);
    const read = await json('/v1/memory', { headers: auth(minted.body.data.token) });
    assert(read.status === 200, `its token reads: ${read.status}`);
});

await test('kept: an account that is no code key gets a working agent key from a sign-in link', async () => {
    const plain = await registerOwner(BASE, `ckplain${STAMP}`);
    const link = await seedSignInLink(BASE, plain.name, `${plain.name}@example.test`);
    const token = new URL(link).searchParams.get('token') ?? '';
    const entered = await json(`/v1/ghii/magic-link/verify?token=${encodeURIComponent(token)}`);
    assert(entered.status === 200, `magic-link/verify ${entered.status}: ${JSON.stringify(entered.body?.error)}`);
    const minted = await agentTokenWith(entered.body.data.agent.gaii, entered.body.data.agent_private_key);
    assert(minted.status === 200, `the agent key mints a token: ${minted.status}`);
});

console.log(`\nResults: ${passed} passed, ${failed} failed, ${passed + failed} total`);
if (failed > 0) process.exit(1);

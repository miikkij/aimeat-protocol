/**
 * @file e2e-invitations.ts
 * @description E2E for EMAIL invitations (invite people not yet on the node). Covers: creating an
 *   invite (organism role + a workspace at contributor), the public GET details, a NEW user
 *   registering + joining via the token in one step, the applied membership + workspace read, the
 *   single-use guard, cancel-then-rejected, an already-logged-in user accepting, and the failure
 *   modes (non-admin invite, invalid email, bogus token, taken username).
 *   Also covers PROVISIONED-CODE invitations ("keys"): mint provisions a verified, joined account
 *   whose emailed code is its password (C1–C2), activation is derived from first login and blocks
 *   cancel (C3), the per-inviter quota caps a plain member at 3 (C4), cancelling an un-activated key
 *   deletes the account + frees a slot (C5), input validation (C6), and non-members are refused (C7).
 * @version-history
 *   2026-12-15 — Rule 2b: the accepted invitation reads back on the roster; refused email and code
 *     invitations read back as no new item on the owner's lists; the refused cancel of an activated
 *     key reads it still activated.
 *   v1.0.0 — 2026-07-04 — Initial (email invitations for unregistered users).
 *   v1.1.0 — 2026-07-05 — Add provisioned-code invitation ("key") coverage (C1–C7).
 *   v1.2.0 — 2026-07-07 — Cover first-login durable credentials (C2 + C2b): the response issues a
 *     dash-free, validator-clean password once, rotating away the bootstrap code (TARGET-011).
 *   v1.3.0 — 2026-07-18 — Recipient-binding on a signed-in accept (invite-hijack fix): matched verified
 *     email → 200 (10), different verified email → 403 EMAIL_MISMATCH + invite stays pending (10b), no
 *     verified email → 403 (10c), GET `viewer` verdict (10d). Part C return_url: allowlisted target
 *     round-trips (10e), non-allowlisted target is dropped to the default redirect (10f).
 *   v1.4.0 — 2026-08-23 — S1: organism:invite is ENFORCED on the four email-invite doors (invariant
 *     15). A scopeless agent of the org admin's owner gets 403 on every door; the same owner's agent
 *     holding the scope passes. Fails against the pre-fix requireRoleOrScope source.
 *   v1.5.0 — 2026-10-02 — C5c: the email-invitation cancel and edit answer 404 for a key, which
 *     stays pending; the cancel had marked it cancelled and left the provisioned account a member.
 *   v1.6.0 — 2026-10-06 — Only an owner of the organism mints a key, and a key's account starts with its
 *     address unverified (secaudit 2026-10 follow-up, A1): C4 is a plain member's refused mint that
 *     makes no account, C4d the unverified address, C5 to C5c run on the owner's keys, and
 *     registerVerified marks the address verified with helpers/verified-email.ts.
 *   v1.7.0 — 2026-10-31 — 11 and 11b: the bell notice of an email invitation to an existing account
 *     gives a machine of the account nothing to register a new account with, and the invited person
 *     opens it signed in and joins as before (secaudit2026oct31w2 round 10, R-f-2026sec-07-d7).
 *   v1.7.1 — 2026-11-15 — Audit M134: C6b, a key minted for a taken username answers 409 NAME_TAKEN
 *     and the existing account still signs in with its own password.
 */
// Run: cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=invitations

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';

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

import * as ed from '@noble/ed25519';
import { createHash } from 'node:crypto';
import { markEmailVerified } from './helpers/verified-email.js';
import { ownerSignIn } from './helpers/owner-login.js';
ed.hashes.sha512 = (m: Uint8Array) => new Uint8Array(createHash('sha512').update(m).digest());
async function sign(privB64: string, msg: string): Promise<string> {
    return Buffer.from(await ed.signAsync(new TextEncoder().encode(msg), Buffer.from(privB64, 'base64'))).toString('base64');
}

async function setupOwner(label: string) {
    const name = `inv${label}${Date.now()}`;
    const reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: name, display_name: 'Invite', password: 'InvPass1234' }) });
    assert(reg.status === 201, `ghii ${reg.status}`);
    const tok = await ownerSignIn(BASE, name, 'InvPass1234');
    return { name, token: tok.body.data.token as string };
}
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const tokenFrom = (url: string) => new URL(url).searchParams.get('token') || '';

console.log('\n=== AIMEAT Email Invitations E2E ===\n');

let A: Awaited<ReturnType<typeof setupOwner>>; // creator/admin
let B: Awaited<ReturnType<typeof setupOwner>>; // existing user (accepts via session)
let orgId = '';
const WS = 'ws-inv1';
const email1 = `alice.${Date.now()}@example.com`;
let token1 = '';
let newUserToken = '';
const newUsername = `invnew${Date.now()}`;

await test('Setup owners A (creator) + B (existing)', async () => { A = await setupOwner('a'); B = await setupOwner('b'); });

await test('A creates an organism + a workspace (registry + manifest)', async () => {
    const o = await json('/v1/organisms', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ name: 'Hero Play', description: 'project', type: 'project', join_policy: 'invite_only', visibility: 'private' }) });
    assert(o.status === 201, `org ${o.status}`); orgId = o.body.data.organism.id;
    await json('/v1/memory', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ key: `organism.${orgId}.meta.workspaces`, value: { workspaces: [{ id: WS, name: 'Coordination', createdAt: new Date().toISOString(), createdBy: A.name }] }, visibility: 'private' }) });
    const manifest = { manifestVersion: '1.0', id: orgId, name: 'Coordination', kind: 'project', status: 'active', objectTypes: [{ name: 'task', schemaRef: 'schema:task@1', namespace: 'shared.tasks', backing: 'memory', writeRole: 'member', cardinality: 'many', versioned: true, mode: 'records' }] };
    const mr = await json('/v1/memory', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ key: `organism.${orgId}.w.${WS}.meta.manifest`, value: manifest, visibility: 'private' }) });
    assert(mr.status === 201 || mr.status === 200, `manifest ${mr.status}: ${JSON.stringify(mr.body.error)}`);
});

await test('1. A invites an external email (member + WS as contributor)', async () => {
    const r = await json(`/v1/organisms/${orgId}/invitations/email`, { method: 'POST', headers: auth(A.token), body: JSON.stringify({ email: email1, orgRole: 'member', workspaces: [{ ws: WS, role: 'contributor' }], message: 'welcome aboard' }) });
    assert(r.status === 201, `invite ${r.status}: ${JSON.stringify(r.body.error)}`);
    assert(r.body.data.invitation.email === email1, 'invitation echoes the email');
    assert(typeof r.body.data.accept_url === 'string', 'returns an accept_url');
    token1 = tokenFrom(r.body.data.accept_url);
    assert(token1.length > 0, 'accept_url carries a token');
});

await test('2. A lists pending email invites (contains the email, no token)', async () => {
    const r = await json(`/v1/organisms/${orgId}/invitations/email`, { headers: auth(A.token) });
    assert(r.status === 200, `list ${r.status}`);
    const inv = (r.body.data.invitations || []).find((i: any) => i.email === email1);
    assert(!!inv, 'pending invite listed');
    assert(inv.token_hash === undefined && inv.tokenHash === undefined, 'token hash never leaked');
});

await test('3. Public GET returns invite details (registered:false, workspace named)', async () => {
    const r = await json(`/v1/invitations/${token1}`); // no auth
    assert(r.status === 200, `get ${r.status}: ${JSON.stringify(r.body.error)}`);
    const d = r.body.data.invitation;
    assert(d.email === email1, 'shows invited email');
    assert(d.registered === false, 'email not yet registered');
    assert(d.organism && d.organism.id === orgId, 'shows organism');
    assert((d.workspaces || []).some((w: any) => w.ws === WS && w.name === 'Coordination' && w.role === 'contributor'), 'shows workspace grant + name');
});

await test('4. A NEW user registers + joins in one accept', async () => {
    const r = await json(`/v1/invitations/${token1}/accept`, { method: 'POST', body: JSON.stringify({ username: newUsername, password: 'NewJoin1234', display_name: 'New Joiner' }) });
    assert(r.status === 200, `accept ${r.status}: ${JSON.stringify(r.body.error)}`);
    assert(r.body.data.status === 'joined', 'joined');
    assert(r.body.data.created_account === true, 'created a new account');
    assert((r.body.data.workspaces || []).includes(WS), 'workspace grant applied');
    assert(typeof r.body.data.token === 'string', 'returns a session token');
    newUserToken = r.body.data.token;
});

await test('5. The new user is an active member of the organism', async () => {
    const r = await json(`/v1/organisms/${orgId}/members`, { headers: auth(A.token) });
    assert(r.status === 200, `members ${r.status}`);
    const m = (r.body.data.members || []).find((x: any) => x.ghii === newUsername);
    assert(m && m.status === 'active' && m.role === 'member', `new user is an active member (got ${JSON.stringify(m)})`);
});

await test('6. The new user can READ the workspace (contributor grant works)', async () => {
    const r = await json(`/v1/organisms/${orgId}/workspace?ws=${WS}`, { headers: auth(newUserToken) });
    assert(r.status === 200, `read ${r.status}`);
    assert(r.body.data.manifest && r.body.data.manifest.name === 'Coordination', 'manifest readable after joining with a grant');
});

await test('7. The invite is single-use (re-accept → 410)', async () => {
    const r = await json(`/v1/invitations/${token1}/accept`, { method: 'POST', body: JSON.stringify({ username: `dupe${Date.now()}`, password: 'Dupe1234x' }) });
    assert(r.status === 410, `expected 410, got ${r.status}`);
});

await test('8. Accepted invite no longer appears in the pending list', async () => {
    const r = await json(`/v1/organisms/${orgId}/invitations/email`, { headers: auth(A.token) });
    assert(!(r.body.data.invitations || []).some((i: any) => i.email === email1), 'accepted invite is gone from pending');
});

await test('9. Cancel invalidates an invite before use', async () => {
    const email2 = `bob.${Date.now()}@example.com`;
    const c = await json(`/v1/organisms/${orgId}/invitations/email`, { method: 'POST', headers: auth(A.token), body: JSON.stringify({ email: email2 }) });
    assert(c.status === 201, `invite ${c.status}`);
    const t2 = tokenFrom(c.body.data.accept_url);
    const invId = c.body.data.invitation.id;
    const cancel = await json(`/v1/organisms/${orgId}/invitations/email/${invId}/cancel`, { method: 'POST', headers: auth(A.token), body: '{}' });
    assert(cancel.status === 200 && cancel.body.data.status === 'cancelled', `cancel ${cancel.status}`);
    const get = await json(`/v1/invitations/${t2}`);
    assert(get.status === 404, `cancelled GET expected 404, got ${get.status}`);
    const acc = await json(`/v1/invitations/${t2}/accept`, { method: 'POST', body: JSON.stringify({ username: `x${Date.now()}`, password: 'Xxxx1234y' }) });
    assert(acc.status === 404, `cancelled accept expected 404, got ${acc.status}`);
});

// ── Recipient binding: a signed-in session may accept ONLY if its verified email == the invited
//    address (invite-hijack guard). Since 2026-10-05 an account registered from an invitation link
//    starts with its email UNVERIFIED (secaudit 2026-10, APP-2), so the verified-email accounts here
//    are minted with an organism code key, which provisions the address as verified, as the roster
//    suite does. ──

/** A separate organism for the code keys, so the organism under test holds no invitation for the address. */
let verOrgId = '';
/** A fresh account whose email is verified (an organism code key, then helpers/verified-email.ts), signed in. */
async function registerVerified(email: string): Promise<{ name: string; token: string; email: string }> {
    if (!verOrgId) {
        const org = await json('/v1/organisms', { method: 'POST', headers: auth(A.token),
            body: JSON.stringify({ name: `Verified accounts ${Date.now()}`, type: 'project', join_policy: 'invite_only', visibility: 'public' }) });
        assert(org.status === 201, `helper organism ${org.status}: ${JSON.stringify(org.body?.error)}`);
        verOrgId = org.body.data.organism.id as string;
    }
    const name = `ver${Date.now()}${Math.floor(Math.random() * 1e4)}`;
    const code = 'VerCode12345';
    const mint = await json(`/v1/organisms/${verOrgId}/invitations/code`, { method: 'POST', headers: auth(A.token), body: JSON.stringify({ email, username: name, code }) });
    assert(mint.status === 201, `registerVerified code key ${mint.status}: ${JSON.stringify(mint.body?.error)}`);
    // A key's address starts unverified since 2026-10-06 (A1); this helper's accounts need it verified.
    await markEmailVerified(name, email);
    const login = await json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ username: name, password: code }) });
    assert(login.status === 200 && typeof login.body.data.token === 'string', `registerVerified login ${login.status}: ${JSON.stringify(login.body?.error)}`);
    return { name, token: login.body.data.token, email };
}

await test('4b. An account made from an invitation link starts with its email unverified (secaudit 2026-10, APP-2)', async () => {
    // The link reaches whoever holds it: when the mail does not go out, the inviter. Opening it must
    // not make the address theirs.
    const r = await json('/v1/ghii/me', { headers: auth(newUserToken) });
    assert(r.status === 200, `profile ${r.status}`);
    assert(!r.body.data.email_verified_at && r.body.data.verification_level === 0, `the address is not verified: ${JSON.stringify({ at: r.body.data.email_verified_at, level: r.body.data.verification_level })}`);
    assert(r.body.data.notification_email === email1, `the invited address is kept, to be verified: ${r.body.data.notification_email}`);
});

let V: { name: string; token: string; email: string };
await test('10. Logged-in account whose verified email MATCHES accepts as self (200)', async () => {
    const matchEmail = `match.${Date.now()}@example.com`;
    V = await registerVerified(matchEmail); // verified email = matchEmail, already a member
    // A second invite to the SAME email — the matched, signed-in account may absorb it.
    const c = await json(`/v1/organisms/${orgId}/invitations/email`, { method: 'POST', headers: auth(A.token), body: JSON.stringify({ email: matchEmail, orgRole: 'member' }) });
    const t = tokenFrom(c.body.data.accept_url);
    const acc = await json(`/v1/invitations/${t}/accept`, { method: 'POST', headers: auth(V.token), body: '{}' });
    assert(acc.status === 200 && acc.body.data.status === 'joined', `matched authed accept ${acc.status}: ${JSON.stringify(acc.body.error)}`);
    assert(acc.body.data.created_account === false, 'did not create a new account');
    const m = await json(`/v1/organisms/${orgId}/members`, { headers: auth(A.token) });
    assert((m.body.data.members || []).some((x: any) => x.ghii === V.name), 'V is a member');
});

// The signed-in branch is the person's own decision, since 2026-09-04. `req.auth.owner` is the
// ACCOUNT NAME, carried alike by an agent JWT, an ecosystem token and an app grant, so an agent of V
// passed the same test V does — and the recipient binding above did not stop it, because the
// invitation genuinely was addressed to V's verified email. What it could do was walk its human into
// an organism and take the inviter's chosen role and workspace grants with them. The refusal must
// also leave the invitation alone, or a machine that cannot accept could still burn it.
await test('10a-i. An AGENT of the matched account cannot accept for them (invite stays pending)', async () => {
    const inviteEmail = `agentaccept.${Date.now()}@example.com`;
    const W = await registerVerified(inviteEmail);
    const c = await json(`/v1/organisms/${orgId}/invitations/email`, { method: 'POST', headers: auth(A.token), body: JSON.stringify({ email: inviteEmail, orgRole: 'member' }) });
    const t = tokenFrom(c.body.data.accept_url);

    const da = await json('/v1/agents/device-authorize', { method: 'POST', body: JSON.stringify({ agent_name: 'joiner', owner: W.name }) });
    const v = await json('/v1/agents/verify', { method: 'POST', body: JSON.stringify({ user_code: da.body.data.user_code, action: 'approve', scopes: ['*'], owner_token: W.token }) });
    assert(v.status === 200, `verify ${v.status}: ${JSON.stringify(v.body?.error)}`);
    const tk = await json('/v1/agents/device-token', { method: 'POST', body: JSON.stringify({ device_code: da.body.data.device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }) });
    const agentTok = tk.body.token as string;

    // Full access, so what refuses it is the principal and not a missing word.
    const asAgent = await json(`/v1/invitations/${t}/accept`, { method: 'POST', headers: auth(agentTok), body: '{}' });
    assert(asAgent.status === 403, `an agent joined its human to an organism: ${asAgent.status} ${JSON.stringify(asAgent.body?.data ?? asAgent.body?.error)}`);
    assert(asAgent.body.error?.code === 'ACCESS_DENIED', `refused for the wrong reason: ${JSON.stringify(asAgent.body.error)}`);

    // Not consumed, and the person it was for can still use it.
    const still = await json(`/v1/invitations/${t}`);
    assert(still.status === 200, `the refusal burned the invite: ${still.status}`);
    const asPerson = await json(`/v1/invitations/${t}/accept`, { method: 'POST', headers: auth(W.token), body: '{}' });
    assert(asPerson.status === 200 && asPerson.body.data.status === 'joined',
        `the person it was addressed to could no longer accept: ${asPerson.status} ${JSON.stringify(asPerson.body?.error)}`);
});

// A signed-in accept joins the account it already has a credential for; it mints no new session
// (secaudit2026oct22, invite-accept/signed-in-branch-mints-owner-session-with-record-roles). The
// signed-in branch admits an owner-level PAT and an agent holding account:security by design, and it
// used to answer them with a fresh owner session carrying the account record's roles (operator
// included) and a refresh cookie, wider than the credential that asked. The join itself is the
// designed use and stays; registering from the link (test 4) still returns its session.
await test('10a-ii. A signed-in accept joins without minting a new session (PAT and person)', async () => {
    const inviteEmail = `patjoin.${Date.now()}@example.com`;
    const P = await registerVerified(inviteEmail);
    const mint = await json('/v1/access/tokens', { method: 'POST', headers: auth(P.token), body: JSON.stringify({ label: 'invite test', grant_owner: true }) });
    assert(mint.status === 201 && typeof mint.body.data?.token === 'string', `owner PAT ${mint.status}: ${JSON.stringify(mint.body?.error)}`);
    const pat = mint.body.data.token as string;

    const c1 = await json(`/v1/organisms/${orgId}/invitations/email`, { method: 'POST', headers: auth(A.token), body: JSON.stringify({ email: inviteEmail, orgRole: 'member' }) });
    const r1 = await fetch(`${BASE}/v1/invitations/${tokenFrom(c1.body.data.accept_url)}/accept`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...auth(pat) }, body: '{}' });
    const b1 = await r1.json() as any;
    assert(r1.status === 200 && b1.data?.status === 'joined', `the owner PAT could not join its account: ${r1.status} ${JSON.stringify(b1?.error)}`);
    assert(b1.data.token === undefined, 'a signed-in accept by an owner PAT minted a new session token');
    assert(!(r1.headers.get('set-cookie') ?? '').includes('aimeat_rt'), 'a signed-in accept by an owner PAT set a refresh cookie');

    const c2 = await json(`/v1/organisms/${orgId}/invitations/email`, { method: 'POST', headers: auth(A.token), body: JSON.stringify({ email: inviteEmail, orgRole: 'member' }) });
    const r2 = await fetch(`${BASE}/v1/invitations/${tokenFrom(c2.body.data.accept_url)}/accept`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...auth(P.token) }, body: '{}' });
    const b2 = await r2.json() as any;
    assert(r2.status === 200 && b2.data?.status === 'joined' && typeof b2.data.redirect === 'string', `the person could not join: ${r2.status} ${JSON.stringify(b2?.error)}`);
    assert(b2.data.token === undefined, 'a signed-in accept by the person minted a second session token');
    assert(!(r2.headers.get('set-cookie') ?? '').includes('aimeat_rt'), 'a signed-in accept by the person set a second refresh cookie');
});

await test('10b. Logged-in account with a DIFFERENT verified email → 403 EMAIL_MISMATCH (invite stays pending)', async () => {
    const otherEmail = `other.${Date.now()}@example.com`;
    const c = await json(`/v1/organisms/${orgId}/invitations/email`, { method: 'POST', headers: auth(A.token), body: JSON.stringify({ email: otherEmail, orgRole: 'member' }) });
    const t = tokenFrom(c.body.data.accept_url);
    const acc = await json(`/v1/invitations/${t}/accept`, { method: 'POST', headers: auth(V.token), body: '{}' }); // V's verified email ≠ otherEmail
    assert(acc.status === 403, `expected 403, got ${acc.status}`);
    assert(acc.body.error?.code === 'EMAIL_MISMATCH', `expected EMAIL_MISMATCH, got ${acc.body.error?.code}`);
    // NOT consumed — the right party can still use it.
    const get = await json(`/v1/invitations/${t}`);
    assert(get.status === 200, `invite should still be pending, got ${get.status}`);
});

await test('10c. Logged-in account with NO verified email → 403 (invite not consumed)', async () => {
    const noVerEmail = `nover.${Date.now()}@example.com`;
    const c = await json(`/v1/organisms/${orgId}/invitations/email`, { method: 'POST', headers: auth(A.token), body: JSON.stringify({ email: noVerEmail, orgRole: 'member' }) });
    const t = tokenFrom(c.body.data.accept_url);
    const acc = await json(`/v1/invitations/${t}/accept`, { method: 'POST', headers: auth(B.token), body: '{}' }); // B (POST /v1/ghii) has no verified email
    assert(acc.status === 403 && acc.body.error?.code === 'EMAIL_MISMATCH', `expected 403 EMAIL_MISMATCH, got ${acc.status} ${acc.body.error?.code}`);
    const get = await json(`/v1/invitations/${t}`);
    assert(get.status === 200, `invite should still be pending, got ${get.status}`);
});

await test('10d. GET details carries a per-session viewer verdict (match true / mismatch false)', async () => {
    const vEmail = `viewer.${Date.now()}@example.com`;
    const c = await json(`/v1/organisms/${orgId}/invitations/email`, { method: 'POST', headers: auth(A.token), body: JSON.stringify({ email: V.email, orgRole: 'member' }) });
    const tMatch = tokenFrom(c.body.data.accept_url);
    const gMatch = await json(`/v1/invitations/${tMatch}`, { headers: auth(V.token) });
    assert(gMatch.body.data.viewer?.email_matches === true && gMatch.body.data.viewer?.has_verified_email === true, `viewer should match: ${JSON.stringify(gMatch.body.data.viewer)}`);
    assert(gMatch.body.data.viewer?.owner === V.name, 'viewer.owner is the session owner');
    // A different invited email → the same session is a mismatch; an anon GET returns no viewer.
    const c2 = await json(`/v1/organisms/${orgId}/invitations/email`, { method: 'POST', headers: auth(A.token), body: JSON.stringify({ email: vEmail, orgRole: 'member' }) });
    const tMiss = tokenFrom(c2.body.data.accept_url);
    const gMiss = await json(`/v1/invitations/${tMiss}`, { headers: auth(V.token) });
    assert(gMiss.body.data.viewer?.email_matches === false, 'viewer should be a mismatch for a different email');
    const gAnon = await json(`/v1/invitations/${tMiss}`);
    assert(gAnon.status === 200 && !gAnon.body.data.viewer, 'anon GET carries no viewer verdict');
});

await test('10e. Part C — an allowlisted return_url round-trips to the accept redirect', async () => {
    const rEmail = `ret.${Date.now()}@example.com`;
    const ret = 'https://experience-center.apps.localhost/'; // app-origin subdomain — allowlisted on a localhost node
    const c = await json(`/v1/organisms/${orgId}/invitations/email`, { method: 'POST', headers: auth(A.token), body: JSON.stringify({ email: rEmail, orgRole: 'member', return_url: ret }) });
    assert(c.status === 201, `invite ${c.status}: ${JSON.stringify(c.body.error)}`);
    const t = tokenFrom(c.body.data.accept_url);
    const uname = `retu${Date.now()}${Math.floor(Math.random() * 1e4)}`;
    const acc = await json(`/v1/invitations/${t}/accept`, { method: 'POST', body: JSON.stringify({ username: uname, password: 'RetPass1234' }) });
    assert(acc.status === 200, `accept ${acc.status}: ${JSON.stringify(acc.body.error)}`);
    assert(acc.body.data.redirect === ret, `redirect should be the return target, got ${acc.body.data.redirect}`);
    const roster = await json(`/v1/organisms/${orgId}/members`, { headers: auth(A.token) });
    assert((roster.body.data.members || []).some((m: any) => m.ghii === uname), `the accepted invitee is on the roster: ${JSON.stringify((roster.body.data.members || []).map((m: any) => m.ghii))}`);
});

/** The owner's email-invitation and code-key lists, as A reads them. */
const emailInvites = async (): Promise<any[]> => (await json(`/v1/organisms/${orgId}/invitations/email`, { headers: auth(A.token) })).body.data.invitations || [];
const codeKeys = async (): Promise<any[]> => (await json(`/v1/organisms/${orgId}/invitations/code`, { headers: auth(A.token) })).body.data.items || [];

await test('10f. Part C — a non-allowlisted return_url is dropped (no open redirect)', async () => {
    const eEmail = `evil.${Date.now()}@example.com`;
    const c = await json(`/v1/organisms/${orgId}/invitations/email`, { method: 'POST', headers: auth(A.token), body: JSON.stringify({ email: eEmail, orgRole: 'member', return_url: 'https://evil.example.com/phish' }) });
    assert(c.status === 201, `invite ${c.status}: ${JSON.stringify(c.body.error)}`);
    const t = tokenFrom(c.body.data.accept_url);
    const uname = `evilu${Date.now()}${Math.floor(Math.random() * 1e4)}`;
    const acc = await json(`/v1/invitations/${t}/accept`, { method: 'POST', body: JSON.stringify({ username: uname, password: 'EvilPass1234' }) });
    assert(acc.status === 200, `accept ${acc.status}: ${JSON.stringify(acc.body.error)}`);
    // The default landing is INSIDE the invited-to organism, flagged as a fresh join — not the
    // generic profile an invited member measurably bounced off (UX-remake v3, P8).
    assert(acc.body.data.redirect === `/v1/profile?tab=organisms&org=${encodeURIComponent(orgId)}&joined=1`,
        `non-allowlisted target must fall back to the in-organism landing, got ${acc.body.data.redirect}`);
});

await test('10g. A direct-adds B as a plain member (code-key quota tests below mint as B)', async () => {
    // Recipient binding means B (no verified email) can no longer join by accepting an email invite —
    // so make B a member the operator way (direct add), which is exactly the flow those customers use.
    const r = await json(`/v1/organisms/${orgId}/members`, { method: 'POST', headers: auth(A.token), body: JSON.stringify({ ghii: B.name, role: 'member' }) });
    assert(r.status === 200 || r.status === 201, `direct-add B ${r.status}: ${JSON.stringify(r.body.error)}`);
    const m = await json(`/v1/organisms/${orgId}/members`, { headers: auth(A.token) });
    assert((m.body.data.members || []).some((x: any) => x.ghii === B.name && x.status === 'active'), 'B is now an active member');
});

await test('11. Non-admin cannot invite (403)', async () => {
    const r = await json(`/v1/organisms/${orgId}/invitations/email`, { method: 'POST', headers: auth(B.token), body: JSON.stringify({ email: `d${Date.now()}@example.com` }) });
    assert(r.status === 403, `expected 403, got ${r.status}`);
    assert(!(await emailInvites()).some((i) => /^d\d+@example\.com$/.test(i.email)), 'the refused invitation is listed');
});

await test('12. Invalid email is rejected (400)', async () => {
    const r = await json(`/v1/organisms/${orgId}/invitations/email`, { method: 'POST', headers: auth(A.token), body: JSON.stringify({ email: 'not-an-email' }) });
    assert(r.status === 400, `expected 400, got ${r.status}`);
    assert(!(await emailInvites()).some((i) => i.email === 'not-an-email'), 'the refused address is listed');
});

await test('13. Bogus token GET → 404', async () => {
    const r = await json('/v1/invitations/deadbeefdeadbeef');
    assert(r.status === 404, `expected 404, got ${r.status}`);
});

await test('14. A taken username on accept → 409 (invite not consumed)', async () => {
    const email5 = `erin.${Date.now()}@example.com`;
    const c = await json(`/v1/organisms/${orgId}/invitations/email`, { method: 'POST', headers: auth(A.token), body: JSON.stringify({ email: email5 }) });
    const t5 = tokenFrom(c.body.data.accept_url);
    const acc = await json(`/v1/invitations/${t5}/accept`, { method: 'POST', body: JSON.stringify({ username: A.name, password: 'Taken1234z' }) });
    assert(acc.status === 409, `expected 409, got ${acc.status}`);
    // The invite must still be usable (not consumed by a failed accept).
    const get = await json(`/v1/invitations/${t5}`);
    assert(get.status === 200, `invite should still be pending, got ${get.status}`);
});

// ── Provisioned-code invitations ("keys"): the emailed code IS the account password ──
const provisioned: { u: string; c: string }[] = []; // for cleanup (login + delete self)
const codeUser1 = `e2ekey1${Date.now()}`;
const codeCode1 = 'EXC91-ABCD-EFGH-JKLM';
let codeInvId1 = '';

await test('C1. A (creator) mints a code key → provisions a joined account (unlimited)', async () => {
    const r = await json(`/v1/organisms/${orgId}/invitations/code`, { method: 'POST', headers: auth(A.token), body: JSON.stringify({ email: `key1.${Date.now()}@example.com`, username: codeUser1, code: codeCode1, display_name: 'EXC_VIP_91', locale: 'en', message: 'welcome', landing_url: 'https://m-room.apps.aimeat.io/', workspaces: [{ ws: WS, role: 'viewer' }] }) });
    assert(r.status === 201, `mint ${r.status}: ${JSON.stringify(r.body.error)}`);
    assert(r.body.data.invitation.type === 'code', 'invitation type is code');
    assert(r.body.data.invitation.status === 'pending', 'pending');
    assert(r.body.data.invitation.provisioned_owner === codeUser1, 'links the provisioned owner');
    codeInvId1 = r.body.data.invitation.id;
    provisioned.push({ u: codeUser1, c: codeCode1 });
});

let codeCred1: { username: string; password: string; email_sent: boolean } | null = null;
await test('C2. The code IS the password: the provisioned account logs in and reads the room', async () => {
    const lg = await json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ username: codeUser1, password: codeCode1 }) });
    assert(lg.status === 200, `login ${lg.status}: ${JSON.stringify(lg.body.error)}`); // the suite's node runs without the email gate
    const tok = lg.body.data.token as string;
    assert(typeof tok === 'string' && tok.length > 0, 'login returns a session token');
    const read = await json(`/v1/organisms/${orgId}/workspace?ws=${WS}`, { headers: auth(tok) });
    assert(read.status === 200 && !!read.body.data.manifest, `keyholder can read the room with a viewer grant (${read.status})`);
    // TARGET-011: first sign-in issues durable credentials in the response (username + clean password).
    codeCred1 = lg.body.data.key_credentials;
    assert(!!codeCred1, 'first login returns key_credentials');
    assert(codeCred1!.username === codeUser1, `credential username is the exact login name (got ${codeCred1!.username})`);
    provisioned[0].c = codeCred1!.password; // keep cleanup working after the rotation
});

await test('C2b. First-login credential: dash-free, validator-clean; old code dies, new password logs in', async () => {
    assert(!!codeCred1, 'need credentials from C2');
    const pw = codeCred1!.password;
    assert(!pw.includes('-') && !/\s/.test(pw), `issued password has no dashes/spaces (got ${pw})`);
    assert(pw.length >= 8 && /[A-Z]/.test(pw) && /[a-z]/.test(pw) && /[0-9]/.test(pw), `issued password passes strength rules (got ${pw})`);
    assert(typeof codeCred1!.email_sent === 'boolean', 'email_sent is reported');
    // The dash-carrying bootstrap code is now dead; the issued password is the durable login.
    const old = await json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ username: codeUser1, password: codeCode1 }) });
    assert(old.status !== 200, `old code should no longer log in, got ${old.status}`);
    const fresh = await json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ username: codeUser1, password: pw }) });
    assert(fresh.status === 200, `issued password logs in, got ${fresh.status}: ${JSON.stringify(fresh.body.error)}`);
    // Idempotent: a later login does NOT re-issue credentials.
    assert(!fresh.body.data.key_credentials, 'credentials are issued once, not on every login');
});

await test('C3. After activation the key shows activated and cannot be cancelled (409)', async () => {
    const list = await json(`/v1/organisms/${orgId}/invitations/code`, { headers: auth(A.token) });
    assert(list.status === 200, `list ${list.status}`);
    const it = (list.body.data.items || []).find((x: any) => x.id === codeInvId1);
    assert(it && it.activated === true, `key is activated after login (got ${JSON.stringify(it)})`);
    const cancel = await json(`/v1/organisms/${orgId}/invitations/code/${codeInvId1}/cancel`, { method: 'POST', headers: auth(A.token), body: '{}' });
    assert(cancel.status === 409, `activated cancel expected 409, got ${cancel.status}`);
    const kept = (await codeKeys()).find((x) => x.id === codeInvId1);
    assert(kept?.activated === true && kept.status !== 'cancelled', `the refused cancel changed the key: ${JSON.stringify(kept)}`);
});

const bMints: { u: string; c: string; id: string }[] = [];
await test('C4b. A plain member cannot mint a key that joins somebody as an ORG ADMIN', async () => {
    // B mints three keys at C4 with only email/username/code, never with org_role, so the
    // `orgRole === 'admin' && !unlimited` refusal in routes/organisms/workspace-access.ts is
    // exercised by nothing. Delete it and any active member mints a key that provisions a brand-new
    // account joined as an ORG ADMIN. The handler's own comment records that as live behaviour once.
    const r = await json(`/v1/organisms/${orgId}/invitations/code`, {
        method: 'POST', headers: auth(B.token),
        body: JSON.stringify({ email: `adm.${Date.now()}@example.com`, username: `e2eadm${Date.now()}`, code: 'EXC91-ABCD-EFGH-JKLM', org_role: 'admin' }),
    });
    assert(r.status === 403, `a plain member minted an ADMIN key: ${r.status} ${JSON.stringify(r.body?.data?.invitation ?? r.body?.error)}`);
    assert(!(await codeKeys()).some((x) => String(x.email).startsWith('adm.')), 'the refused ADMIN key is listed');

    // The creator may, because they are unlimited — so the refusal is about standing, not about the
    // parameter being rejected outright.
    const u = `e2eadmok${Date.now()}`, c = 'EXC92-ABCD-EFGH-JKLM';
    const mine = await json(`/v1/organisms/${orgId}/invitations/code`, {
        method: 'POST', headers: auth(A.token),
        body: JSON.stringify({ email: `adm2.${Date.now()}@example.com`, username: u, code: c, org_role: 'admin' }),
    });
    assert(mine.status === 201, `the creator could not mint an admin key: ${mine.status} ${JSON.stringify(mine.body?.error)}`);
    provisioned.push({ u, c });
});

await test('C4c. A plain member cannot grant a workspace they do not manage', async () => {
    // Only A, the creator and quota-unlimited, ever mints with a `workspaces` array (C1). Delete the
    // authorizeWorkspaceGrants call and a plain member mints a key granting contributor access to a
    // workspace they do not manage — and because applyInvitationWorkspaceGrants writes the consent on
    // the workspace CREATOR's behalf, the resulting grant carries no trace of who asked for it.
    const r = await json(`/v1/organisms/${orgId}/invitations/code`, {
        method: 'POST', headers: auth(B.token),
        body: JSON.stringify({
            email: `wsg.${Date.now()}@example.com`, username: `e2ewsg${Date.now()}`,
            code: 'EXC93-ABCD-EFGH-JKLM', workspaces: [{ ws: WS, role: 'contributor' }],
        }),
    });
    assert(r.status === 403, `a plain member granted a workspace they do not manage: ${r.status} ${JSON.stringify(r.body?.data?.invitation ?? r.body?.error)}`);
    assert(!(await codeKeys()).some((x) => String(x.email).startsWith('wsg.')), 'the refused workspace key is listed');
});

await test('C4. A plain member cannot mint a key at all (403), and the refusal made no account', async () => {
    // Only an owner of the organism mints since 2026-10-06 (secaudit 2026-10 follow-up, A1): a key
    // makes an ACCOUNT on the node. Any member used to mint three, under a per-member quota.
    const u = `e2eqm${Date.now()}`;
    const r = await json(`/v1/organisms/${orgId}/invitations/code`, { method: 'POST', headers: auth(B.token), body: JSON.stringify({ email: `qm.${Date.now()}@example.com`, username: u, code: 'EXC80-ABCD-EFGH-JKLM' }) });
    assert(r.status === 403 && r.body.error?.code === 'ACCESS_DENIED', `a plain member minted a key: ${r.status} ${JSON.stringify(r.body?.error)}`);
    const lg = await json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ username: u, password: 'EXC80-ABCD-EFGH-JKLM' }) });
    assert(lg.status !== 200, `the refused key made an account anyway: ${lg.status}`);
    // The owner mints with no quota.
    for (let i = 0; i < 4; i++) {
        const ou = `e2eq${i}${Date.now()}`;
        const oc = `EXC8${i}-ABCD-EFGH-JKLM`;
        const m = await json(`/v1/organisms/${orgId}/invitations/code`, { method: 'POST', headers: auth(A.token), body: JSON.stringify({ email: `q${i}.${Date.now()}@example.com`, username: ou, code: oc }) });
        assert(m.status === 201, `owner mint ${i} ${m.status}: ${JSON.stringify(m.body.error)}`);
        bMints.push({ u: ou, c: oc, id: m.body.data.invitation.id }); provisioned.push({ u: ou, c: oc });
    }
});

await test('C4d. A key\'s account starts with its address unverified', async () => {
    // A key's address was marked verified at mint, so the minter could make an account that owned
    // somebody else's address (secaudit 2026-10 follow-up, A1; as APP-2 decided for the link).
    const email = `unver.${Date.now()}@example.com`;
    const u = `e2eunv${Date.now()}`, c = 'EXC86-ABCD-EFGH-JKLM';
    const m = await json(`/v1/organisms/${orgId}/invitations/code`, { method: 'POST', headers: auth(A.token), body: JSON.stringify({ email, username: u, code: c }) });
    assert(m.status === 201, `mint ${m.status}: ${JSON.stringify(m.body.error)}`);
    provisioned.push({ u, c });
    const lg = await json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ username: u, password: c }) });
    assert(lg.status === 200, `key login ${lg.status}: ${JSON.stringify(lg.body?.error)}`);
    provisioned[provisioned.length - 1].c = lg.body.data.key_credentials?.password ?? c;
    const me = await json('/v1/ghii/me', { headers: auth(lg.body.data.token) });
    assert(me.status === 200, `me ${me.status}`);
    const meText = JSON.stringify(me.body.data);
    assert(meText.includes('"email_verified_at":null'), `the key's address came out verified: ${meText.slice(0, 300)}`);
    // And the address finds no account until it is verified.
    const found = await json('/v1/contacts/resolve', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ email }) });
    assert(found.body.data?.found !== true, `an unverified key address resolves to the account: ${JSON.stringify(found.body.data)}`);
});

await test('C5. Cancelling an un-activated key deletes the account', async () => {
    const target = bMints[0];
    const cancel = await json(`/v1/organisms/${orgId}/invitations/code/${target.id}/cancel`, { method: 'POST', headers: auth(A.token), body: '{}' });
    assert(cancel.status === 200 && cancel.body.data.status === 'cancelled', `cancel ${cancel.status}: ${JSON.stringify(cancel.body.error)}`);
    // The provisioned account is gone (login now fails).
    const lg = await json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ username: target.u, password: target.c }) });
    assert(lg.status !== 200, `deleted account should not log in, got ${lg.status}`);
});

await test('C5b. A member cannot cancel a key somebody else minted', async () => {
    // C5 has the owner cancel the owner's OWN key. Delete the `inv.invitedBy !== inviter &&
    // !gate.unlimited` refusal and any active member cancels another person's key — which on this
    // path erases the account it made, revokes its workspace grants and drops its membership.
    // NOT bMints[0]: C5 cancels that one, which deletes the account behind it.
    const target = bMints[1];
    assert(!!target, 'the owner has an un-cancelled key to protect');

    // A THIRD member who is neither the inviter nor the creator: the account A's own key provisioned
    // in C1, which is already joined. It logs in with the credential C2 rotated it to.
    assert(!!codeCred1, 'need the provisioned account from C2');
    const keyLogin = await json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ username: codeUser1, password: codeCred1!.password }) });
    assert(keyLogin.status === 200, `keyholder login ${keyLogin.status}: ${JSON.stringify(keyLogin.body?.error)}`);
    const third = keyLogin.body.data.token as string;

    const cancel = await json(`/v1/organisms/${orgId}/invitations/code/${target!.id}/cancel`, {
        method: 'POST', headers: auth(third), body: '{}',
    });
    assert(cancel.status === 403, `a member cancelled another member's key: ${cancel.status} ${JSON.stringify(cancel.body?.error)}`);

    // And the account behind it is still there, which is what the cancel would have deleted.
    const lg = await json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ username: target!.u, password: target!.c }) });
    assert(lg.status === 200, `the refused cancel deleted the account anyway: ${lg.status}`);
});

await test('C5c. The email-invitation cancel and edit do not reach a key', async () => {
    // A key has its own cancel, which deletes the account it provisioned. Through the email door it
    // was marked cancelled and the account stayed a member of the organism; the edit door rewrote
    // the grants the key cancel later revokes.
    const target = bMints[2];
    assert(!!target, 'the owner has a third, un-activated key');
    const edit = await json(`/v1/organisms/${orgId}/invitations/email/${target!.id}`, {
        method: 'PATCH', headers: auth(A.token), body: JSON.stringify({ orgRole: 'admin' }),
    });
    assert(edit.status === 404, `the email edit reached a key: ${edit.status} ${JSON.stringify(edit.body?.error)}`);
    const cancel = await json(`/v1/organisms/${orgId}/invitations/email/${target!.id}/cancel`, { method: 'POST', headers: auth(A.token), body: '{}' });
    assert(cancel.status === 404, `the email cancel reached a key: ${cancel.status} ${JSON.stringify(cancel.body?.error)}`);
    const list = await json(`/v1/organisms/${orgId}/invitations/code`, { headers: auth(A.token) });
    const still = (list.body.data.items || []).find((x: any) => x.id === target!.id);
    assert(still && still.status === 'pending', `the key is still pending: ${JSON.stringify(still)}`);
});

await test('C6. Mint validates: bad email → 400, short code → 400', async () => {
    const bad1 = await json(`/v1/organisms/${orgId}/invitations/code`, { method: 'POST', headers: auth(A.token), body: JSON.stringify({ email: 'nope', username: `e2ebad${Date.now()}`, code: 'EXC90-ABCD-EFGH-JKLM' }) });
    assert(bad1.status === 400, `bad email expected 400, got ${bad1.status}`);
    const bad2 = await json(`/v1/organisms/${orgId}/invitations/code`, { method: 'POST', headers: auth(A.token), body: JSON.stringify({ email: `ok.${Date.now()}@example.com`, username: `e2ebad2${Date.now()}`, code: 'short' }) });
    assert(bad2.status === 400, `short code expected 400, got ${bad2.status}`);
    assert(!(await codeKeys()).some((x) => x.email === 'nope' || /^ok\.\d+@example\.com$/.test(String(x.email))), 'a refused key is listed');
});

await test('C6b. Mint with a username that is already registered → 409 NAME_TAKEN, and that account is untouched (audit M134)', async () => {
    // The code is the new account's password, so a mint that fell through for a taken name would
    // provision over an existing person with a password the minter chose.
    const r = await json(`/v1/organisms/${orgId}/invitations/code`, { method: 'POST', headers: auth(A.token), body: JSON.stringify({ email: `taken.${Date.now()}@example.com`, username: A.name, code: 'EXC91-ABCD-EFGH-JKLM' }) });
    assert(r.status === 409 && r.body?.error?.code === 'NAME_TAKEN', `taken username: ${r.status} ${JSON.stringify(r.body?.error)}`);
    const lg = await json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ username: A.name, password: 'InvPass1234' }) });
    assert(lg.status === 200, `the existing account's own password stopped working: ${lg.status}`);
});

await test('C7. A non-member cannot mint a key (403)', async () => {
    const D = await setupOwner('d');
    const r = await json(`/v1/organisms/${orgId}/invitations/code`, { method: 'POST', headers: auth(D.token), body: JSON.stringify({ email: `z.${Date.now()}@example.com`, username: `e2ez${Date.now()}`, code: 'EXC99-ABCD-EFGH-JKLM' }) });
    assert(r.status === 403, `non-member mint expected 403, got ${r.status}`);
    await json(`/v1/owners/${D.name}`, { method: 'DELETE', headers: auth(D.token) });
});

// Invariant 15 (2026-08-23, audit AI-triage): the four email-invitation doors used
// requireRoleOrScope('agent', 'organism:invite'), whose role path runs first — so ANY agent passed
// and the scope word was decorative on HTTP while the MCP surface filtered tools on the same word.
// Against the pre-fix source the first half of this test fails: the scopeless agent gets 200.
await test('S1. organism:invite is enforced on the email-invite doors', async () => {
    const mk = async (agentName: string, scopes: string[]) => {
        const reg = await json('/v1/agents', {
            method: 'POST', headers: auth(A.token),
            body: JSON.stringify({ name: agentName, owner: A.name, capabilities: ['memory'], scopes }),
        });
        assert(reg.status === 201, `agent ${agentName}: ${reg.status}`);
        const ts = new Date().toISOString();
        const gaii = reg.body.data.agent.gaii as string;
        const tok = await json('/v1/auth/token', {
            method: 'POST',
            body: JSON.stringify({ gaii, timestamp: ts, signature: await sign(reg.body.data.private_key, gaii + ts) }),
        });
        assert(tok.body.ok === true, `token ${agentName}: ${JSON.stringify(tok.body.error)}`);
        return tok.body.data.token as string;
    };

    // An agent of the ORG ADMIN's owner, without the invite scope: every door refuses with 403.
    const scopeless = await mk('invprobe', ['memory:read']);
    const doors: Array<[string, string, string?]> = [
        ['POST', `/v1/organisms/${orgId}/invitations/email`, JSON.stringify({ email: `p.${Date.now()}@example.com` })],
        ['GET', `/v1/organisms/${orgId}/invitations/email`],
        ['PATCH', `/v1/organisms/${orgId}/invitations/email/none`, JSON.stringify({ orgRole: 'admin' })],
        ['POST', `/v1/organisms/${orgId}/invitations/email/none/cancel`, '{}'],
    ];
    for (const [method, path, body] of doors) {
        const r = await json(path, { method, headers: auth(scopeless), ...(body ? { body } : {}) });
        assert(r.status === 403, `${method} ${path} let a scopeless agent through: ${r.status}`);
    }

    // The same owner's agent WITH the scope passes the gate (list door proves the grant works).
    const scoped = await mk('invprobe2', ['organism:invite']);
    const ok = await json(`/v1/organisms/${orgId}/invitations/email`, { headers: auth(scoped) });
    assert(ok.status === 200, `the scoped agent should list invitations, got ${ok.status}`);
});

// R-f-2026sec-07-d7 (secaudit2026oct31w2 round 10): the in-app notice of an email invitation to an
// existing account carried the raw invitation token, and GET /v1/notifications serves the notice to
// any principal of the account holding memory:read. The signed-out accept then made a NEW account
// with that token and joined it with the inviter's role and workspace grants.
let noticeLink = '';
let N: { name: string; token: string; email: string };
const hijackName = `invhijack${Date.now()}`;
let hijackToken = '';
await test('11. The bell notice of an invitation carries nothing a machine of the account can register a new account with', async () => {
    const email = `notice.${Date.now()}@example.com`;
    N = await registerVerified(email);
    const reg = await json('/v1/agents', {
        method: 'POST', headers: auth(N.token),
        body: JSON.stringify({ name: 'bellreader', owner: N.name, capabilities: ['memory'], scopes: ['memory:read'] }),
    });
    assert(reg.status === 201, `agent: ${reg.status}`);
    const ts = new Date().toISOString();
    const gaii = reg.body.data.agent.gaii as string;
    const tok = await json('/v1/auth/token', { method: 'POST', body: JSON.stringify({ gaii, timestamp: ts, signature: await sign(reg.body.data.private_key, gaii + ts) }) });
    assert(tok.body.ok === true, `agent token: ${JSON.stringify(tok.body.error)}`);
    const c = await json(`/v1/organisms/${orgId}/invitations/email`, { method: 'POST', headers: auth(A.token), body: JSON.stringify({ email, orgRole: 'admin', workspaces: [{ ws: WS, role: 'contributor' }] }) });
    assert(c.status === 201, `invite: ${c.status} ${JSON.stringify(c.body.error)}`);
    const bell = await json('/v1/notifications', { headers: auth(tok.body.data.token) });
    assert(bell.status === 200, `the agent reads the bell: ${bell.status}`);
    const notice = (bell.body.data.notifications as any[]).find(n => n.type === 'organism_invitation' && String(n.link).startsWith('/v1/invite?token='));
    assert(!!notice, `the notice is in the bell: ${JSON.stringify(bell.body.data.notifications.map((n: any) => n.type))}`);
    noticeLink = notice.link as string;
    const t = tokenFrom(`${BASE}${noticeLink}`);
    const hijack = await json(`/v1/invitations/${t}/accept`, { method: 'POST', body: JSON.stringify({ username: hijackName, password: 'InvPass1234' }) });
    if (hijack.status === 200) hijackToken = hijack.body.data.token ?? '';
    assert(hijack.status !== 200, `SECURITY: the bell notice's link made a new account and joined it: ${hijack.status} ${JSON.stringify(hijack.body.data ?? hijack.body.error)}`);
    const m = await json(`/v1/organisms/${orgId}/members`, { headers: auth(A.token) });
    assert(!(m.body.data.members || []).some((x: any) => x.ghii === hijackName), 'the new account is a member');
});

await test('11b. usage: the invited person opens the bell notice signed in and joins, as before', async () => {
    const email = `noticeown.${Date.now()}@example.com`;
    const P = await registerVerified(email);
    const c = await json(`/v1/organisms/${orgId}/invitations/email`, { method: 'POST', headers: auth(A.token), body: JSON.stringify({ email, orgRole: 'member', workspaces: [{ ws: WS, role: 'contributor' }] }) });
    assert(c.status === 201, `invite: ${c.status} ${JSON.stringify(c.body.error)}`);
    const bell = await json('/v1/notifications', { headers: auth(P.token) });
    const notice = (bell.body.data.notifications as any[]).find(n => n.type === 'organism_invitation' && String(n.link).startsWith('/v1/invite?token='));
    assert(!!notice, `the notice is in the person's bell: ${JSON.stringify(bell.body.data.notifications.map((n: any) => n.type))}`);
    const t = tokenFrom(`${BASE}${notice.link}`);
    const shown = await json(`/v1/invitations/${t}`, { headers: auth(P.token) });
    assert(shown.status === 200 && shown.body.data.viewer?.email_matches === true, `the page for the notice: ${shown.status} ${JSON.stringify(shown.body.data?.viewer ?? shown.body.error)}`);
    const acc = await json(`/v1/invitations/${t}/accept`, { method: 'POST', headers: auth(P.token), body: '{}' });
    assert(acc.status === 200 && acc.body.data.status === 'joined' && acc.body.data.created_account === false, `the invited person joins from the notice: ${acc.status} ${JSON.stringify(acc.body.error)}`);
    const m = await json(`/v1/organisms/${orgId}/members`, { headers: auth(A.token) });
    assert((m.body.data.members || []).some((x: any) => x.ghii === P.name), 'the invited person is a member');
    // The emailed link of the same invitation is used up by the join, as a link always was.
    const link = tokenFrom(c.body.data.accept_url);
    assert((await json(`/v1/invitations/${link}`)).status === 410, 'the emailed link of a joined invitation is spent');
});

await test('Cleanup', async () => {
    if (hijackToken) await json(`/v1/owners/${hijackName}`, { method: 'DELETE', headers: auth(hijackToken) });
    // Delete any provisioned key accounts that still exist (login with the code, then delete self).
    for (const p of provisioned) {
        const lg = await json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ username: p.u, password: p.c }) });
        if (lg.status === 200) await json(`/v1/owners/${p.u}`, { method: 'DELETE', headers: auth(lg.body.data.token) });
    }
    await json(`/v1/owners/${A.name}`, { method: 'DELETE', headers: auth(A.token) });
    await json(`/v1/owners/${B.name}`, { method: 'DELETE', headers: auth(B.token) });
    await json(`/v1/owners/${newUsername}`, { method: 'DELETE', headers: auth(newUserToken) });
});

console.log(`\n${passed} passed, ${failed} failed out of ${passed + failed}`);
process.exit(failed > 0 ? 1 : 0);

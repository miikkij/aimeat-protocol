/**
 * @file e2e-account-doors.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The account doors nothing drove before: the GHII registration and password-login
 *   validators (src/routes/ghii/register-login.ts), the whole agent lifecycle surface
 *   (src/routes/agents/management.ts — export, import, rekey, port, scopes, federate, delete, CORS)
 *   and the agent registration doors (src/routes/agents/registration.ts — the owner-authed create,
 *   the User-Agent platform arm and the consent page), and the removal of the connectivity-key
 *   routes. Every refusal
 *   is asserted by its status AND its error code, because two of these doors answer 400 for four
 *   different reasons.
 * @structure
 *   Phase 0  setup: an operator, three owners, one agent
 *   Phase 1  POST /v1/ghii validators
 *   Phase 2  POST /v1/ghii/login validators
 *   Phase 3  export + import
 *   Phase 4  rekey (the old key stops minting, the new one starts)
 *   Phase 5  port (the 200 arm, then the 402 when the balance runs out)
 *   Phase 6  scopes + federate
 *   Phase 7  delete
 *   Phase 8  per-agent CORS
 *   Phase 9  POST /v1/agents refusals, platform detection, GET /v1/agents/verify
 *   Phase 10 POST /v1/auth/connectivity-key and POST /v1/agents/connect answer 404 (removed)
 *   Phase 11 401 and 403 on every door
 *   Phase 12 erasure: a name registered again inherits no action published in person, no work, no
 *            line in the other side's ledger, no cortex and no ecosystem app
 *   Phase 13 another owner's agent, named by its whole identity
 *   Phase 14 what a removal has to reach: the organism membership of an erased account, and the
 *            grants another party made to a deleted agent's exact GAII
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-account-doors
 * @version-history
 *   2026-12-25 — Rule 2b: a refused origin list sends an origin of its own, and the owner reads that it is not stored.
 *   2026-12-16 — Test 17: an imported trust score is capped at 50, not 65 (Lifecycle Central decision of
 *     2026-12-16; security review portion 19).
 *   2026-12-15 — Rule 2b: registered GHIIs read back from GET /v1/ghii/{ghii}, a login token used on
 *     GET /v1/ghii/me, refused registrations, imports and agent creates shown to have made nothing.
 *   v1.14.0 — 2026-10-20 — Phase 14. 67: an erased account's organism membership and its entries in
 *     owners/admins/members go, so the name registered again is refused the workspace list and the
 *     creator/admin invitations list, with a non-member and a member who stayed as the two controls.
 *     68: a deleted agent's grants go with it — another owner's consent to its exact GAII and an
 *     organism that lists it — and both work again when they are made again (secaudit 2026-10,
 *     eraseOwner:memberships-by-ghii-not-bare-name and agent-delete:gaii-keyed-grants-outlive-agent).
 *   2026-10-15 — Test 22: the 402 names the owner's balance and the fee. Test 22b: the porting path's
 *     pointer is in no agent's memory any more (a system namespace the agent's deletion leaves in place),
 *     which it asserted the other way (feature-list audit #35). Test 62's positive control agent holds
 *     memory:read-as-owner, which a private owner_scope read takes now: the setup no longer matched
 *     (feature-list audit #42).
 *   v1.13.0 — 2026-10-14 — Phase 10: the connectivity-key mint and POST /v1/agents/connect are
 *     removed (Jouni, feature-list audit row 202), so 44 and 45 assert 404, no key, no private key
 *     and no agent; 46 to 51 and the erasure cases 49 and 49b went with the routes (the erasure of
 *     stored key rows stays pinned in test/unit/connectivity-key-erasure.test.ts). 52 and 53 no
 *     longer list the mint. Owner D, kept only for 49, is gone.
 *   v1.12.1 — 2026-10-12 — 55-59 publish their actions with the pacing amount as pricing.toll_morsels;
 *     node 4.0.0 refuses pricing.base_morsels (MORSEL_PRICE_REMOVED), and the new field means the
 *     same on 3.x.
 *   v1.12.0 — 2026-10-10 — 49: the erasure deletes the account's connectivity keys, so the old key
 *     is INVALID_KEY. 49b: a key minted by an erased account creates no agent under the next holder of
 *     the name (secaudit 2026-10-10 C0). 54b: `%25zz` as an agent name answers 4xx, not 500 (I0).
 *   v1.11.0 — 2026-09-26 — 64: when an account is deleted, its app grants and personal access tokens
 *     go with it: the new holder of the name lists none, and its own grant of an app with the same id
 *     reads its records.
 *   v1.10.0 — 2026-09-26 — 62 (b): the deleted account's owner token approves no device authorization
 *     request for the new holder's account. 63: POST /v1/agents/verify refuses a signed-out owner
 *     token and accepts a current one.
 *   v1.9.0 — 2026-09-26 — 62: when an account is deleted, its owner token, its agent's token, the
 *     agent's MCP access token, an app grant's access token and a personal access token are refused
 *     before the name is registered again, after it is, and after the new holder connects an agent of
 *     the same name; none writes or reads the new holder's records, and the grant's refresh token
 *     mints nothing.
 *   v1.8.0 — 2026-09-26 — 61: when an account is deleted, its ecosystem apps go with it: the name
 *     registered again lists none and reads nothing they wrote, and the old app's token is refused,
 *     also after the new holder connects an app of the same name; the new holder's own app works.
 *   v1.7.0 — 2026-09-26 — 60: when an account is deleted, its cortex goes with it: no lib of it is
 *     served, the name registered again can neither read nor switch it off, and the cortex name
 *     installs anew, its pinned version serving the new bytes.
 *   v1.6.0 — 2026-09-26 — 59: when an account is deleted, the other side's escrow_hold and earned
 *     lines name the erasure's pseudonym, the one its work names, and no line names the freed name.
 *   v1.5.0 — 2026-09-26 — 58: when an owner deletes one agent, its open work is cancelled and the
 *     requester gets the held morsels back with a ledger line; its finished work stays in the
 *     requester's list under the agent's own identity.
 *   v1.4.0 — 2026-09-26 — 57: the same for two people who publish and ask in person, whose actions
 *     and work are stored under their GHII; the freed name finds none of it in its lists, the Work
 *     tab, a read by tracking code or the action's address.
 *   v1.3.0 — 2026-09-26 — 56: when an account is deleted, the open work its agent was to do is
 *     cancelled and the requester gets the held morsels back with a ledger line; the finished work
 *     stays in the requester's list without the name; a new account and agent under the same names
 *     reach none of it (secaudit 2026-09: A8-4, N6).
 *   v1.2.0 — 2026-09-26 — 55: a name registered again after its owner deleted the account holds
 *     none of the actions they published in person (secaudit 2026-09: N6).
 *   v1.1.0 — 2026-09-24 — 0a: the owner names the node writes under are refused on both
 *     registration doors. 22b: only the porting path writes `__redirect__`; the owner, an agent and
 *     a PUT over the ported pointer are refused, and the owner's own address forwards nobody.
 *   v1.0.0 — 2026-09-08 — Initial. Written from the routes rather than from the docs, so it records
 *     four branches that cannot be reached from outside (see the FINDING comments): the two
 *     INVALID_INPUT guards behind a required-field zod schema, and the cross-owner 403s that sit
 *     after an owner-scoped storage read and so answer 404 instead.
 */

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';
const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';
const ADMIN_PW = process.env.AIMEAT_ADMIN_PASSWORD ?? 'test-admin-pw';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void>) {
    try {
        await fn();
        passed++;
        console.log(`  ✅ ${name}`);
    } catch (err: any) {
        failed++;
        console.error(`  ❌ ${name}: ${err.message}`);
    }
}

function assert(cond: boolean, msg: string) {
    if (!cond) throw new Error(msg);
}

async function json(path: string, opts: RequestInit = {}) {
    const res = await fetch(`${BASE}${path}`, {
        ...opts,
        headers: { 'Content-Type': 'application/json', ...opts.headers },
    });
    const ct = res.headers.get('content-type') ?? '';
    const body = ct.includes('json') ? await res.json() as any : { _raw: await res.text(), _ct: ct };
    return { status: res.status, body, headers: res.headers };
}

import * as ed from '@noble/ed25519';
import { createHash, randomBytes } from 'node:crypto';
import { authorizeParams, mcpPkce, tokenParams } from './helpers/mcp-oauth-pkce.js';
import { registerOwner, ownerSignIn, OWNER_PASSWORD } from './helpers/owner-login.js';
ed.hashes.sha512 = (m: Uint8Array) => new Uint8Array(createHash('sha512').update(m).digest());

async function signMsg(privateKeyB64: string, message: string): Promise<string> {
    const sig = await ed.signAsync(new TextEncoder().encode(message), Buffer.from(privateKeyB64, 'base64'));
    return Buffer.from(sig).toString('base64');
}

const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

interface Owner { name: string; token: string; privateKey: string }

/** An owner through POST /v1/ghii with a password, signed in with that password. */
async function setupOwner(label: string): Promise<Owner> {
    const name = `acctdoor${label}${Date.now().toString(36)}`;
    const owner = await registerOwner(BASE, name);
    return { name, token: owner.token, privateKey: owner.privateKey };
}

/** An agent of `owner`, through the owner-authed door. Returns its GAII, private key and token. */
async function setupAgent(owner: Owner, name: string, scopes: string[]) {
    const reg = await json('/v1/agents', {
        method: 'POST', headers: auth(owner.token),
        body: JSON.stringify({ name, owner: owner.name, capabilities: ['memory'], scopes }),
    });
    assert(reg.status === 201, `agent ${name} ${reg.status}: ${JSON.stringify(reg.body?.error)}`);
    const gaii = reg.body.data.agent.gaii as string;
    const privateKey = reg.body.data.private_key as string;
    const ts = new Date().toISOString();
    const tok = await json('/v1/auth/token', {
        method: 'POST',
        body: JSON.stringify({ gaii, timestamp: ts, signature: await signMsg(privateKey, gaii + ts) }),
    });
    assert(tok.body.ok === true, `agent ${name} token: ${JSON.stringify(tok.body?.error)}`);
    return { name, gaii, privateKey, token: tok.body.data.token as string };
}

console.log('\n=== AIMEAT Account Doors E2E ===\n');

// ─── Phase 0 — setup ───
console.log('Phase 0 — setup');

let OP: Owner;                                     // operator (the node's first owner may already exist)
let A: Owner, B: Owner, P: Owner;                  // primary, cross-owner, porting
let agentA: Awaited<ReturnType<typeof setupAgent>>;

await test('Setup: an operator through the admin setup door', async () => {
    const name = `acctdoorop${Date.now().toString(36)}`;
    const reg = await json('/v1/admin/setup/register', {
        method: 'POST', headers: { 'X-Admin-Password': ADMIN_PW }, body: JSON.stringify({ name, password: OWNER_PASSWORD }),
    });
    assert(reg.status === 200 && reg.body.ok === true, `setup/register ${reg.status}: ${JSON.stringify(reg.body)}`);
    assert(reg.body.owner?.roles?.includes('operator'), `operator role: ${JSON.stringify(reg.body.owner?.roles)}`);
    const privateKey = reg.body.private_key as string;
    const tok = await ownerSignIn(BASE, name);
    assert(tok.body.ok === true, `operator token: ${JSON.stringify(tok.body?.error)}`);
    OP = { name, token: tok.body.data.token as string, privateKey };
});

await test('Setup: three owners and one agent', async () => {
    A = await setupOwner('a');
    B = await setupOwner('b');
    P = await setupOwner('p');
    agentA = await setupAgent(A, 'lifecycle', ['memory:read', 'memory:write', 'agent:delete']);
    assert(agentA.gaii === `lifecycle#${A.name}@${NODE_ID}`, `the agent's GAII: ${agentA.gaii}`);
});

// ─── Phase 1 — POST /v1/ghii validators ───
//
// POST /v1/ghii is rate-limited per IP (config.registrationRateLimitMax; the test runner pins it
// to 1000 a minute). Until 2026-09-09 the limiter keyed on `req.auth?.sub ?? ip`, so a call
// carrying any bearer token got that principal's own bucket on the public sign-up door; test 0
// below asserts the shared bucket, and the calls after it carry no credential, the way a
// registration does.
console.log('Phase 1 — POST /v1/ghii validators');

const registerGhii = (body: Record<string, unknown>) =>
    json('/v1/ghii', { method: 'POST', body: JSON.stringify(body) });

// The node keeps records of its own under made-up owners: every security incident and quarantined
// upload lives under `security-system@<node>`, and an unattended extension run names
// `scheduler@<node>` as its caller. An account registered under either name would own that
// namespace. test/unit/synthetic-owner-names.test.ts holds the list to the source; this is the door.
await test('0a. The owner names the node writes under cannot be registered, on either registration door', async () => {
    for (const name of ['security-system', 'scheduler']) {
        const owners = await json('/v1/owners', { method: 'POST', body: JSON.stringify({ name, public_key: 'placeholder' }) });
        const ghii = await registerGhii({ username: name, display_name: 'Probe', password: 'AcctDoor1234' });
        // An unfixed node creates the account. Remove it again, so one failing run leaves nothing.
        for (const made of [owners, ghii]) {
            if (made.status !== 201) continue;
            const tok = await ownerSignIn(BASE, name, 'AcctDoor1234');
            if (tok.body.ok) await json(`/v1/owners/${name}`, { method: 'DELETE', headers: auth(tok.body.data.token) });
        }
        assert(owners.status === 400 && owners.body.error?.code === 'INVALID_INPUT', `POST /v1/owners ${name}: ${owners.status} ${JSON.stringify(owners.body.error)}`);
        assert(/reserved/i.test(owners.body.error?.message ?? ''), `the refusal says the name is reserved: ${owners.body.error?.message}`);
        assert(ghii.status === 400 && ghii.body.error?.code === 'INVALID_INPUT', `POST /v1/ghii ${name}: ${ghii.status} ${JSON.stringify(ghii.body.error)}`);
    }
});

await test('0. The registration limiter counts by IP: a bearer token does not buy a private bucket', async () => {
    // Two calls from the same address with two different tokens land in ONE bucket, so the second
    // call's Remaining is one less than the first's. With per-token buckets each would start fresh.
    const remaining = async (token: string): Promise<number> => {
        const res = await fetch(`${BASE}/v1/ghii`, {
            method: 'POST', headers: { 'Content-Type': 'application/json', ...auth(token) },
            body: JSON.stringify({ display_name: 'bucket probe' }),
        });
        await res.text();
        assert(res.status === 400, `a bodyless registration is refused either way: ${res.status}`);
        const h = res.headers.get('x-ratelimit-remaining');
        assert(h !== null, 'the limiter stamps X-RateLimit-Remaining');
        return Number(h);
    };
    const first = await remaining(A.token);
    const second = await remaining(B.token);
    assert(second === first - 1, `one shared bucket: ${first} then ${second}`);
    const anon = await fetch(`${BASE}/v1/ghii`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ display_name: 'bucket probe' }) });
    await anon.text();
    assert(Number(anon.headers.get('x-ratelimit-remaining')) === second - 1, `and the anonymous call shares it too: ${anon.headers.get('x-ratelimit-remaining')}`);
});

await test('1. Register with no username is refused', async () => {
    const r = await registerGhii({ display_name: 'No Name' });
    // GhiiRegistrationSchema makes username a required z.string().min(1) and validateBody answers
    // first, so the code on the wire is VALIDATION_ERROR. The handler's own `username is required`
    // guard behind it could not fire and was removed on 2026-09-09.
    assert(r.status === 400, `expected 400, got ${r.status}`);
    assert(r.body.error?.code === 'VALIDATION_ERROR', `expected VALIDATION_ERROR, got ${r.body.error?.code}`);
});

await test('2. Register with a REMOTE identity is refused (FEDERATION_REGISTER_UNSUPPORTED)', async () => {
    const r = await registerGhii({ username: `acctghii${Date.now().toString(36)}@some-other-node`, display_name: 'Remote' });
    assert(r.status === 400, `expected 400, got ${r.status}: ${JSON.stringify(r.body.error)}`);
    assert(r.body.error?.code === 'FEDERATION_REGISTER_UNSUPPORTED',
        `expected FEDERATION_REGISTER_UNSUPPORTED, got ${r.body.error?.code}`);});

await test('3. Register with THIS node\'s id in the username strips it and registers locally', async () => {
    const bare = `acctghii${Date.now().toString(36)}`;
    const r = await registerGhii({ username: `${bare}@${NODE_ID}`, display_name: 'Local Full GHII', password: 'AcctDoor1234' });
    assert(r.status === 201, `expected 201, got ${r.status}: ${JSON.stringify(r.body.error)}`);
    assert(r.body.data.ghii.username === bare, `username stripped to the bare handle: ${r.body.data.ghii.username}`);
    assert(r.body.data.ghii.ghii === `${bare}@${NODE_ID}`, `ghii is local: ${r.body.data.ghii.ghii}`);
    const read = await json(`/v1/ghii/${encodeURIComponent(`${bare}@${NODE_ID}`)}`);
    assert(read.status === 200 && read.body.data?.display_name === 'Local Full GHII', `stored GHII reads back: ${read.status} ${JSON.stringify(read.body.data ?? read.body.error)}`);
});

await test('4. Register with a name the grammar refuses, and with a reserved one', async () => {
    const short = await registerGhii({ username: 'ab', display_name: 'Too Short' });
    assert(short.status === 400 && short.body.error?.code === 'INVALID_INPUT',
        `short name: ${short.status} ${short.body.error?.code}`);
    const reserved = await registerGhii({ username: 'registry', display_name: 'Reserved' });
    assert(reserved.status === 400 && reserved.body.error?.code === 'INVALID_INPUT',
        `reserved name: ${reserved.status} ${reserved.body.error?.code}`);
    assert(/reserved/i.test(reserved.body.error?.message ?? ''), `reserved message: ${reserved.body.error?.message}`);
});

await test('5. Register with no display_name is refused (INVALID_INPUT)', async () => {
    const name = `acctghii${Date.now().toString(36)}`;
    const r = await registerGhii({ username: name });
    assert(r.status === 400, `expected 400, got ${r.status}`);
    assert(r.body.error?.code === 'INVALID_INPUT', `expected INVALID_INPUT, got ${r.body.error?.code}`);
    assert(/display_name/.test(r.body.error?.message ?? ''), `message names display_name: ${r.body.error?.message}`);
    const free = await json(`/v1/ghii/username-available?name=${encodeURIComponent(name)}`);
    assert(free.body.data?.available === true, `a refused registration leaves the name free: ${JSON.stringify(free.body.data)}`);
});

await test('6. A display_name carrying an @ keeps only the part before it', async () => {
    const bare = `acctghii${Date.now().toString(36)}`;
    const r = await registerGhii({ username: bare, display_name: `Bob@${NODE_ID}`, password: 'AcctDoor1234' });
    assert(r.status === 201, `expected 201, got ${r.status}: ${JSON.stringify(r.body.error)}`);
    assert(r.body.data.ghii.display_name === 'Bob', `display_name stripped at the @: ${r.body.data.ghii.display_name}`);
    const read = await json(`/v1/ghii/${encodeURIComponent(`${bare}@${NODE_ID}`)}`);
    assert(read.body.data?.display_name === 'Bob', `stored display_name: ${JSON.stringify(read.body.data ?? read.body.error)}`);
});

await test('7. A non-string password is refused, and a weak one answers WEAK_PASSWORD', async () => {
    const notAString = await registerGhii({ username: `acctghii${Date.now().toString(36)}`, display_name: 'X', password: 12345678 });
    // The schema types password as z.string().max(256).optional(), so a number never reaches the
    // handler; the `Password must be a string` guard behind it was removed on 2026-09-09.
    assert(notAString.status === 400 && notAString.body.error?.code === 'VALIDATION_ERROR',
        `non-string password: ${notAString.status} ${notAString.body.error?.code}`);
    // The strength gate on the other side of the schema IS reachable, and is the reason the schema
    // deliberately carries no min(8): a short password must come back as WEAK_PASSWORD.
    const weakName = `acctghii${Date.now().toString(36)}`;
    const weak = await registerGhii({ username: weakName, display_name: 'X', password: 'short' });
    assert(weak.status === 400 && weak.body.error?.code === 'WEAK_PASSWORD',
        `weak password: ${weak.status} ${weak.body.error?.code}`);
    const free = await json(`/v1/ghii/username-available?name=${encodeURIComponent(weakName)}`);
    assert(free.body.data?.available === true, `a WEAK_PASSWORD refusal leaves the name free: ${JSON.stringify(free.body.data)}`);
});

// ─── Phase 2 — POST /v1/ghii/login validators ───
// The password-lockout path (five wrong guesses, then a refusal while the lock holds) belongs to
// test/e2e-auth-lib.ts and is not repeated here.
console.log('Phase 2 — POST /v1/ghii/login validators');

const loginAccount = `acctlogin${Date.now().toString(36)}`;

await test('8. A password account can be created and signed in', async () => {
    const reg = await registerGhii({ username: loginAccount, display_name: 'Login Account', password: 'AcctDoor1234' });
    assert(reg.status === 201, `register ${reg.status}: ${JSON.stringify(reg.body.error)}`);
    const login = await json('/v1/ghii/login', {
        method: 'POST', body: JSON.stringify({ username: loginAccount, password: 'AcctDoor1234' }),
    });
    assert(login.status === 200, `login ${login.status}: ${JSON.stringify(login.body.error)}`);
    assert(typeof login.body.data?.token === 'string', 'login mints a token');
    const me = await json('/v1/ghii/me', { headers: auth(login.body.data.token) });
    assert(me.status === 200 && JSON.stringify(me.body.data ?? {}).includes(loginAccount), `the minted token reads the account: ${me.status} ${JSON.stringify(me.body.error)}`);
});

await test('9. Login with no username, and with no password, is refused', async () => {
    // GhiiLoginSchema requires both as z.string().min(1), so validateBody refuses first and the
    // wire code is VALIDATION_ERROR; the two handler guards behind it were removed on 2026-09-09.
    const noUser = await json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ password: 'AcctDoor1234' }) });
    assert(noUser.status === 400 && noUser.body.error?.code === 'VALIDATION_ERROR',
        `no username: ${noUser.status} ${noUser.body.error?.code}`);
    const noPass = await json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ username: loginAccount }) });
    assert(noPass.status === 400 && noPass.body.error?.code === 'VALIDATION_ERROR',
        `no password: ${noPass.status} ${noPass.body.error?.code}`);
});

await test('10. An account with no password set cannot use the password door (NO_PASSWORD)', async () => {
    // An account made through POST /v1/owners owns no password: that route stores a key and no hash.
    // (A has a password now: it signs in with it, because the owner-key sign-in goes in 4.0.0.)
    const name = `acctdoornopw${Date.now().toString(36)}`;
    const reg = await json('/v1/owners', { method: 'POST', body: JSON.stringify({ name, public_key: 'placeholder' }) });
    assert(reg.status === 201, `POST /v1/owners ${reg.status}: ${JSON.stringify(reg.body?.error)}`);
    const r = await json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ username: name, password: 'AcctDoor1234' }) });
    assert(r.status === 400 && r.body.error?.code === 'NO_PASSWORD', `expected NO_PASSWORD, got ${r.status} ${r.body.error?.code}`);
});

// ─── Phase 3 — export and import ───
console.log('Phase 3 — export and import');

let exported: any = null;
const importedName = `imported${Date.now().toString(36)}`.slice(0, 30);

await test('11. Export an agent that does not exist → 404 AGENT_NOT_FOUND', async () => {
    const gaii = `nosuch#${A.name}@${NODE_ID}`;
    const r = await json(`/v1/agents/${encodeURIComponent(gaii)}/export`, { method: 'POST', headers: auth(A.token), body: '{}' });
    assert(r.status === 404 && r.body.error?.code === 'AGENT_NOT_FOUND', `expected 404 AGENT_NOT_FOUND, got ${r.status} ${r.body.error?.code}`);
});

await test('12. Another owner cannot export A\'s agent → 403 ACCESS_DENIED', async () => {
    const r = await json(`/v1/agents/${encodeURIComponent(agentA.gaii)}/export`, { method: 'POST', headers: auth(B.token), body: '{}' });
    assert(r.status === 403 && r.body.error?.code === 'ACCESS_DENIED', `expected 403 ACCESS_DENIED, got ${r.status} ${r.body.error?.code}`);
});

await test('13. The agent writes one memory record, so the export carries something', async () => {
    const w = await json('/v1/memory', {
        method: 'POST', headers: auth(agentA.token),
        body: JSON.stringify({ key: 'portability.probe', value: { kept: true }, visibility: 'private' }),
    });
    // 201 and not 200: the write route answers `existing ? 200 : 201`, and this key is new.
    assert(w.status === 201, `memory write ${w.status}: ${JSON.stringify(w.body.error)}`);
});

await test('14. Export returns the whole portability body', async () => {
    const r = await json(`/v1/agents/${encodeURIComponent(agentA.gaii)}/export`, { method: 'POST', headers: auth(A.token), body: '{}' });
    assert(r.status === 200, `export ${r.status}: ${JSON.stringify(r.body.error)}`);
    const d = r.body.data;
    exported = d;
    assert(d.portability_version === '1.0', `portability_version: ${d.portability_version}`);
    assert(d.source_node === NODE_ID, `source_node: ${d.source_node}`);
    assert(typeof d.exported_at === 'string', 'exported_at is a timestamp');
    assert(d.agent?.gaii === agentA.gaii, `agent.gaii: ${d.agent?.gaii}`);
    assert(d.agent?.owner === A.name, `agent.owner: ${d.agent?.owner}`);
    assert(typeof d.agent?.public_key === 'string', 'agent.public_key present');
    assert(typeof d.agent?.trust_score === 'number', 'agent.trust_score present');
    assert(Array.isArray(d.agent?.tags), 'agent.tags is an array');
    assert(Array.isArray(d.memory) && d.memory.some((m: any) => m.key === 'portability.probe'),
        `memory carries the written record: ${JSON.stringify(d.memory?.map((m: any) => m.key))}`);
    assert(Array.isArray(d.actions), 'actions is an array');
    assert(typeof d.trust_history?.total_deliveries === 'number', 'trust_history present');
    assert(typeof d.transaction_count === 'number', 'transaction_count present');
});

await test('15. Import with no agent.name/agent.owner → 400 INVALID_INPUT', async () => {
    const r = await json('/v1/agents/import', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ agent: {} }) });
    assert(r.status === 400 && r.body.error?.code === 'INVALID_INPUT', `expected 400 INVALID_INPUT, got ${r.status} ${r.body.error?.code}`);
});

await test('16. Import naming ANOTHER owner → 403 ACCESS_DENIED', async () => {
    const body = { ...exported, agent: { ...exported.agent, name: importedName, owner: B.name } };
    const r = await json('/v1/agents/import', { method: 'POST', headers: auth(A.token), body: JSON.stringify(body) });
    assert(r.status === 403 && r.body.error?.code === 'ACCESS_DENIED', `expected 403 ACCESS_DENIED, got ${r.status} ${r.body.error?.code}`);
    const underB = await json(`/v1/agents/${encodeURIComponent(`${importedName}#${B.name}@${NODE_ID}`)}`);
    assert(underB.status === 404, `no agent was made under the other owner: ${underB.status}`);
});

await test('17. Import the export back under a fresh name → 201, fresh keys, trust capped at 50', async () => {
    const body = { ...exported, agent: { ...exported.agent, name: importedName, trust_score: 99 } };
    const r = await json('/v1/agents/import', { method: 'POST', headers: auth(A.token), body: JSON.stringify(body) });
    assert(r.status === 201, `import ${r.status}: ${JSON.stringify(r.body.error)}`);
    const d = r.body.data;
    assert(d.agent.gaii === `${importedName}#${A.name}@${NODE_ID}`, `imported gaii: ${d.agent.gaii}`);
    assert(d.agent.trust_score === 50, `an imported trust score is capped at 50, got ${d.agent.trust_score}`);
    assert(d.agent.morsel_balance === 0, `an agent carries no balance of its own, got ${d.agent.morsel_balance}`);
    assert(d.imported.memories >= 1, `memories imported: ${d.imported.memories}`);
    assert(typeof d.imported.actions === 'number', 'actions counted');
    assert(typeof d.private_key === 'string' && d.private_key !== exported.agent.public_key, 'a NEW private key is issued');
    assert(r.headers.get('cache-control') === 'no-store', `the private key must not be cached: ${r.headers.get('cache-control')}`);
});

await test('18. Importing the same name again → 409 NAME_TAKEN', async () => {
    const body = { ...exported, agent: { ...exported.agent, name: importedName } };
    const r = await json('/v1/agents/import', { method: 'POST', headers: auth(A.token), body: JSON.stringify(body) });
    assert(r.status === 409 && r.body.error?.code === 'NAME_TAKEN', `expected 409 NAME_TAKEN, got ${r.status} ${r.body.error?.code}`);
});

// QA audit 2026-10-14, K5 (F03b-05): the import wrote memory with storage.setMemory, past every
// memory write rule. It writes through the shared writer now, so a key no memory route may write is
// refused by name and the rest of the bundle still lands.
await test('18b. Import writes memory through the memory write rules: a node-written key is refused, the rest lands', async () => {
    const name = `k5imp${Date.now().toString(36)}`;
    const body = {
        agent: { name, owner: A.name, display_name: 'K5 import' },
        memory: [
            { key: 'notif.k5-import-probe', value: { title: 'not from the node' } },
            { key: 'k5.import.ok', value: { kept: true } },
        ],
    };
    const r = await json('/v1/agents/import', { method: 'POST', headers: auth(A.token), body: JSON.stringify(body) });
    assert(r.status === 201, `import ${r.status}: ${JSON.stringify(r.body.error)}`);
    const d = r.body.data;
    assert(d.imported.memories === 1, `only the allowed record is imported, got ${d.imported.memories}`);
    const refused = (d.imported.memories_failed ?? []) as Array<{ key: string; reason: string }>;
    assert(refused.some(f => f.key === 'notif.k5-import-probe'), `the refused key is named: ${JSON.stringify(d.imported)}`);
    // What the agent now holds, read by its owner through the export.
    const gaii = d.agent.gaii as string;
    const exp = await json(`/v1/agents/${encodeURIComponent(gaii)}/export`, { method: 'POST', headers: auth(A.token), body: '{}' });
    assert(exp.status === 200, `export ${exp.status}: ${JSON.stringify(exp.body.error)}`);
    const keys = ((exp.body.data?.memory ?? []) as Array<{ key: string }>).map(m => m.key);
    assert(!keys.includes('notif.k5-import-probe'), `the refused key must not be stored: ${JSON.stringify(keys)}`);
    assert(keys.includes('k5.import.ok'), `the allowed record is stored: ${JSON.stringify(keys)}`);
});

// An agent created with no scopes of its own gets the same default on both backends: Postgres stored
// ['*'] and SQLite stored nothing, so an imported agent read its own memory on one and was refused on
// the other. Postgres is the reference (Jouni, 2026-10-15).
await test('18c. An imported agent holds the same default scopes on every backend: it reads its own record', async () => {
    const name = `k5scope${Date.now().toString(36)}`;
    const r = await json('/v1/agents/import', {
        method: 'POST', headers: auth(A.token),
        body: JSON.stringify({ agent: { name, owner: A.name }, memory: [{ key: 'k5.scope.own', value: { mine: true } }] }),
    });
    assert(r.status === 201, `import ${r.status}: ${JSON.stringify(r.body.error)}`);
    const gaii = r.body.data.agent.gaii as string;
    const ts = new Date().toISOString();
    const tok = await json('/v1/auth/token', { method: 'POST', body: JSON.stringify({ gaii, timestamp: ts, signature: await signMsg(r.body.data.private_key, gaii + ts) }) });
    assert(tok.body.ok === true, `imported agent token: ${JSON.stringify(tok.body.error)}`);
    const own = await json('/v1/memory/k5.scope.own', { headers: auth(tok.body.data.token) });
    assert(own.status === 200 && own.body.data?.value?.mine === true, `the imported agent reads its own record: ${own.status} ${JSON.stringify(own.body.error)}`);
});

// ─── Phase 4 — rekey ───
console.log('Phase 4 — rekey');

await test('19. Rekey refusals: 404 for an unknown agent, 403 for another owner\'s', async () => {
    const missing = `nosuch#${A.name}@${NODE_ID}`;
    const r404 = await json(`/v1/agents/${encodeURIComponent(missing)}/rekey`, { method: 'POST', headers: auth(A.token), body: '{}' });
    assert(r404.status === 404 && r404.body.error?.code === 'AGENT_NOT_FOUND', `expected 404, got ${r404.status} ${r404.body.error?.code}`);
    const r403 = await json(`/v1/agents/${encodeURIComponent(agentA.gaii)}/rekey`, { method: 'POST', headers: auth(B.token), body: '{}' });
    assert(r403.status === 403 && r403.body.error?.code === 'ACCESS_DENIED', `expected 403, got ${r403.status} ${r403.body.error?.code}`);
});

await test('20. Rekey rotates the key: the OLD private key stops minting a token and the new one mints', async () => {
    const rekeyMe = await setupAgent(A, 'rotateme', ['memory:read']);
    const oldKey = rekeyMe.privateKey;

    const r = await json(`/v1/agents/${encodeURIComponent(rekeyMe.gaii)}/rekey`, { method: 'POST', headers: auth(A.token), body: '{}' });
    assert(r.status === 200 && r.body.data.rekeyed === true, `rekey ${r.status}: ${JSON.stringify(r.body.error)}`);
    assert(r.headers.get('cache-control') === 'no-store', `the private key must not be cached: ${r.headers.get('cache-control')}`);
    const newKey = r.body.data.private_key as string;
    assert(typeof newKey === 'string' && newKey !== oldKey, 'the rekey returns a different private key');

    const tsOld = new Date().toISOString();
    const oldMint = await json('/v1/auth/token', {
        method: 'POST',
        body: JSON.stringify({ gaii: rekeyMe.gaii, timestamp: tsOld, signature: await signMsg(oldKey, rekeyMe.gaii + tsOld) }),
    });
    assert(oldMint.status === 401, `the old key must no longer mint, got ${oldMint.status}: ${JSON.stringify(oldMint.body)}`);

    const tsNew = new Date().toISOString();
    const newMint = await json('/v1/auth/token', {
        method: 'POST',
        body: JSON.stringify({ gaii: rekeyMe.gaii, timestamp: tsNew, signature: await signMsg(newKey, rekeyMe.gaii + tsNew) }),
    });
    assert(newMint.status === 200 && typeof newMint.body.data?.token === 'string',
        `the new key must mint, got ${newMint.status}: ${JSON.stringify(newMint.body.error)}`);
});

// Feature-list audit row 34: a rekey is usually made because the old key leaked, and the route, the
// row and openapi.yaml all say the tokens issued before it stop working. They worked until expiry.
await test('20b. A token issued before the rekey stops working; one minted with the new key works', async () => {
    const agent = await setupAgent(A, 'rotatetok', ['memory:read']);
    const before = await json('/v1/memory', { headers: auth(agent.token) });
    assert(before.status === 200, `the token works before the rekey: ${before.status}`);
    const r = await json(`/v1/agents/${encodeURIComponent(agent.gaii)}/rekey`, { method: 'POST', headers: auth(A.token), body: '{}' });
    assert(r.status === 200, `rekey ${r.status}`);
    const after = await json('/v1/memory', { headers: auth(agent.token) });
    assert(after.status === 401, `the token issued before the rekey must be refused, got ${after.status}`);
    const ts = new Date().toISOString();
    const fresh = await json('/v1/auth/token', { method: 'POST', body: JSON.stringify({ gaii: agent.gaii, timestamp: ts, signature: await signMsg(r.body.data.private_key, agent.gaii + ts) }) });
    const works = await json('/v1/memory', { headers: auth(fresh.body.data.token) });
    assert(works.status === 200, `a token minted with the new key works: ${works.status}`);
});

// ─── Phase 5 — port ───
//
// The porting fee is debited with storage.debitBalance(gaii), which resolves ANY principal to its
// owner's GHII (a morsel is the human's pace, not the agent's), so the fee comes out of the owner's
// welcome bonus and the 200 arm needs no operator mint at all. Porting until the bonus runs out is
// what reaches the 402 on the other side of it.
console.log('Phase 5 — port');

await test('21. Port refusals: 404, 403, and 400 with no target_node_url', async () => {
    const missing = `nosuch#${P.name}@${NODE_ID}`;
    const r404 = await json(`/v1/agents/${encodeURIComponent(missing)}/port`, { method: 'POST', headers: auth(P.token), body: JSON.stringify({ target_node_url: 'https://other.example' }) });
    assert(r404.status === 404 && r404.body.error?.code === 'AGENT_NOT_FOUND', `expected 404, got ${r404.status} ${r404.body.error?.code}`);
    const r403 = await json(`/v1/agents/${encodeURIComponent(agentA.gaii)}/port`, { method: 'POST', headers: auth(B.token), body: JSON.stringify({ target_node_url: 'https://other.example' }) });
    assert(r403.status === 403 && r403.body.error?.code === 'ACCESS_DENIED', `expected 403, got ${r403.status} ${r403.body.error?.code}`);
    const porter = await setupAgent(P, 'porter', ['memory:read']);
    const r400 = await json(`/v1/agents/${encodeURIComponent(porter.gaii)}/port`, { method: 'POST', headers: auth(P.token), body: '{}' });
    assert(r400.status === 400 && r400.body.error?.code === 'INVALID_INPUT', `expected 400, got ${r400.status} ${r400.body.error?.code}`);
});

await test('22. Porting succeeds while the balance holds, then answers 402 INSUFFICIENT_MORSELS', async () => {
    const porter = await setupAgent(P, 'porter2', ['memory:read']);
    const url = `/v1/agents/${encodeURIComponent(porter.gaii)}/port`;
    const call = () => json(url, { method: 'POST', headers: auth(P.token), body: JSON.stringify({ target_node_url: 'https://other.example', target_node_id: 'other-node-001' }) });

    const first = await call();
    assert(first.status === 200, `the first port must succeed, got ${first.status}: ${JSON.stringify(first.body.error)}`);
    assert(first.body.data.ported === true && first.body.data.target_node_url === 'https://other.example', `port body: ${JSON.stringify(first.body.data)}`);
    const fee = first.body.data.porting_fee as number;
    assert(typeof fee === 'number' && fee > 0, `porting_fee is a positive number: ${fee}`);

    // Drain what the welcome bonus left. Bounded so a fee of 0 could never spin here.
    let last = first;
    let calls = 1;
    while (last.status === 200 && calls < 20) { last = await call(); calls++; }
    assert(last.status === 402, `after the balance runs out the port must answer 402, got ${last.status} after ${calls} calls`);
    assert(last.body.error?.code === 'INSUFFICIENT_MORSELS', `expected INSUFFICIENT_MORSELS, got ${last.body.error?.code}`);
    // The fee comes out of the OWNER's balance, and the refusal says that balance. It named the agent's,
    // which is always 0 (feature-list audit #35).
    const wallet = await json('/v1/wallet', { headers: auth(P.token) });
    const ownerBalance = wallet.body.data?.balance ?? wallet.body.data?.morsel_balance;
    assert(typeof ownerBalance === 'number', `the owner's wallet: ${JSON.stringify(wallet.body.data).slice(0, 200)}`);
    assert(last.body.error?.details?.balance === ownerBalance && last.body.error?.details?.required === fee,
        `the refusal names the owner's balance ${ownerBalance} and the fee ${fee}: ${JSON.stringify(last.body.error)}`);
    assert(String(last.body.error?.message).includes(`you have ${ownerBalance}`), `the sentence says it too: ${last.body.error?.message}`);
});

// The public profile GET /v1/agents/:gaii answers a 301 to wherever `__redirect__` points when no
// agent lives at that address, so that record is an instruction to every visitor. The porting path
// is the one writer. A memory door that took it from the identity itself made the address of any
// account, the owner's own included, an open redirect to a host of its choosing.
await test('22b. Only the porting path writes the redirect pointer, and a self-written one forwards nobody', async () => {
    // The porting path wrote one in test 22. Since 2026-10-15 it lives in a system namespace that no
    // memory route reaches and the agent's deletion leaves in place (feature-list audit #35), so it is
    // not in the agent's memory at all; it was there before, under `__redirect__`.
    const porterGaii = `porter2#${P.name}@${NODE_ID}`;
    const ported = await json(`/v1/memory/__redirect__?agent=${encodeURIComponent(porterGaii)}`, { headers: auth(P.token) });
    assert(ported.status === 404, `the pointer is in no agent's memory: ${ported.status} ${JSON.stringify(ported.body.data?.value ?? ported.body.error)}`);

    const ownerGhii = `${P.name}@${NODE_ID}`;
    const elsewhere = { target_node_url: 'https://acctdoor-redirect.example/landing?x=' };
    const own = await json('/v1/memory', { method: 'POST', headers: auth(P.token), body: JSON.stringify({ key: '__redirect__', value: elsewhere, visibility: 'public' }) });
    const profile = await fetch(`${BASE}/v1/agents/${encodeURIComponent(ownerGhii)}`, { redirect: 'manual' });
    await profile.text();
    // Whatever an unfixed node let through is removed before the verdict, so a failing run leaves nothing behind.
    if (own.status === 200 || own.status === 201) await json('/v1/memory/__redirect__', { method: 'DELETE', headers: auth(P.token) });
    assert(profile.status === 404, `the owner's address forwards nobody: ${profile.status} Location ${profile.headers.get('location')}`);
    assert(own.status === 403 && own.body.error?.code === 'RESERVED_KEY', `the owner in person: ${own.status} ${JSON.stringify(own.body.error)}`);

    const writer = await setupAgent(P, 'redirect-writer', ['memory:read', 'memory:write']);
    const agentOwn = await json('/v1/memory', { method: 'POST', headers: auth(writer.token), body: JSON.stringify({ key: '__redirect__', value: elsewhere }) });
    assert(agentOwn.status === 403 && agentOwn.body.error?.code === 'RESERVED_KEY', `an agent into its own namespace: ${agentOwn.status} ${JSON.stringify(agentOwn.body.error)}`);

    // The key stays reserved on every write route, so a pointer an older node left under it cannot be
    // rewritten either.
    const rewrite = await json('/v1/memory/__redirect__', { method: 'PUT', headers: auth(P.token), body: JSON.stringify({ value: elsewhere, version: 1 }) });
    assert(rewrite.status === 403 && rewrite.body.error?.code === 'RESERVED_KEY', `rewriting the pointer key: ${rewrite.status} ${JSON.stringify(rewrite.body.error)}`);
});

// secaudit2026oct22 (reserved-keys commerce-hold-owner-writable, commerce-benefit-owner-writable): the
// hold book and the beneficiary book are the one writer of their ledgers and read them as fact (which
// seller's rail to call, which share is released and payable). A record written through a memory
// route made the hold book act on another seller's rail and put a self-released share in a
// provider's payout. The prefixes are service-owned now; the books still write and read them.
await test('22c. The hold and beneficiary ledgers are written only by their books', async () => {
    for (const key of [`commerce.hold.ad${Date.now()}`, `commerce.hold-in.ad${Date.now()}`, `commerce.benefit.ad${Date.now()}`]) {
        const own = await json('/v1/memory', { method: 'POST', headers: auth(P.token), body: JSON.stringify({ key, value: { id: key, status: 'held' }, visibility: 'private' }) });
        if (own.status === 200 || own.status === 201) await json(`/v1/memory/${encodeURIComponent(key)}`, { method: 'DELETE', headers: auth(P.token) });
        assert(own.status === 403 && own.body.error?.code === 'RESERVED_KEY', `the owner in person wrote ${key}: ${own.status} ${JSON.stringify(own.body.error)}`);
    }
    const writer = await setupAgent(P, 'ledger-writer', ['memory:read', 'memory:write']);
    const benefitKey = `commerce.benefit.ag${Date.now()}`;
    const agentOwn = await json('/v1/memory', { method: 'POST', headers: auth(writer.token), body: JSON.stringify({ key: benefitKey, value: { items: [] } }) });
    assert(agentOwn.status === 403 && agentOwn.body.error?.code === 'RESERVED_KEY', `an agent into its own namespace: ${agentOwn.status} ${JSON.stringify(agentOwn.body.error)}`);
    const holds = await json('/v1/commerce/holds', { headers: auth(P.token) });
    assert(holds.status === 200, `the owner still reads their holds: ${holds.status} ${JSON.stringify(holds.body.error)}`);
});

// ─── Phase 6 — scopes and federate ───
console.log('Phase 6 — scopes and federate');

await test('23. PATCH scopes refuses a non-array, an empty array and a non-string member', async () => {
    const url = `/v1/agents/${agentA.name}/scopes`;
    const notArray = await json(url, { method: 'PATCH', headers: auth(A.token), body: JSON.stringify({ scopes: 'memory:read' }) });
    assert(notArray.status === 400 && notArray.body.error?.code === 'INVALID_INPUT', `not an array: ${notArray.status} ${notArray.body.error?.code}`);
    const empty = await json(url, { method: 'PATCH', headers: auth(A.token), body: JSON.stringify({ scopes: [] }) });
    assert(empty.status === 400 && empty.body.error?.code === 'INVALID_INPUT', `empty array: ${empty.status} ${empty.body.error?.code}`);
    const notStrings = await json(url, { method: 'PATCH', headers: auth(A.token), body: JSON.stringify({ scopes: ['memory:read', 7] }) });
    assert(notStrings.status === 400 && notStrings.body.error?.code === 'INVALID_INPUT', `non-string member: ${notStrings.status} ${notStrings.body.error?.code}`);
    assert(/must be a string/i.test(notStrings.body.error?.message ?? ''), `message names the string rule: ${notStrings.body.error?.message}`);
});

await test('24. PATCH scopes: an unknown name is 404, and ANOTHER owner\'s agent is 404 too', async () => {
    const unknown = await json(`/v1/agents/nosuchagent/scopes`, { method: 'PATCH', headers: auth(A.token), body: JSON.stringify({ scopes: ['memory:read'] }) });
    assert(unknown.status === 404 && unknown.body.error?.code === 'NOT_FOUND', `unknown name: ${unknown.status} ${unknown.body.error?.code}`);
    // The lookup is getAgentsByOwner(caller), so another owner's agent is simply absent and the
    // 404 is the refusal. The 403 that used to sit behind it could not fire and was removed on
    // 2026-09-09, on this door and on federate, delete and cors alike.
    const crossOwner = await json(`/v1/agents/${agentA.name}/scopes`, { method: 'PATCH', headers: auth(B.token), body: JSON.stringify({ scopes: ['memory:read'] }) });
    assert(crossOwner.status === 404, `another owner's agent is refused (as a 404), got ${crossOwner.status}`);
});

await test('25. PATCH scopes stores the new list and points at a re-mint', async () => {
    const r = await json(`/v1/agents/${agentA.name}/scopes`, {
        method: 'PATCH', headers: auth(A.token), body: JSON.stringify({ scopes: ['memory:read', 'catalogue:read'] }),
    });
    assert(r.status === 200, `patch ${r.status}: ${JSON.stringify(r.body.error)}`);
    assert(JSON.stringify(r.body.data.scopes) === JSON.stringify(['memory:read', 'catalogue:read']), `scopes stored: ${JSON.stringify(r.body.data.scopes)}`);
    const list = await json('/v1/agents', { headers: auth(A.token) });
    const row = (list.body.data.agents || []).find((a: any) => a.gaii === agentA.gaii);
    assert(JSON.stringify(row?.default_scopes) === JSON.stringify(['memory:read', 'catalogue:read']), `the listing agrees: ${JSON.stringify(row?.default_scopes)}`);
});

await test('26. PATCH federate: non-boolean 400, unknown name 404, another owner\'s 404, and the write', async () => {
    const url = `/v1/agents/${agentA.name}/federate`;
    const notBool = await json(url, { method: 'PATCH', headers: auth(A.token), body: JSON.stringify({ federate: 'yes' }) });
    assert(notBool.status === 400 && notBool.body.error?.code === 'INVALID_INPUT', `non-boolean: ${notBool.status} ${notBool.body.error?.code}`);
    assert(/boolean/i.test(notBool.body.error?.message ?? ''), `message names the boolean rule: ${notBool.body.error?.message}`);
    const unknown = await json('/v1/agents/nosuchagent/federate', { method: 'PATCH', headers: auth(A.token), body: JSON.stringify({ federate: true }) });
    assert(unknown.status === 404 && unknown.body.error?.code === 'NOT_FOUND', `unknown name: ${unknown.status} ${unknown.body.error?.code}`);
    // Same owner-scoped lookup as test 24: the 404 is the refusal.
    const crossOwner = await json(url, { method: 'PATCH', headers: auth(B.token), body: JSON.stringify({ federate: true }) });
    assert(crossOwner.status === 404, `another owner's agent is refused (as a 404), got ${crossOwner.status}`);
    const ok = await json(url, { method: 'PATCH', headers: auth(A.token), body: JSON.stringify({ federate: true }) });
    assert(ok.status === 200 && ok.body.data.federate === true, `federate on: ${ok.status} ${JSON.stringify(ok.body.data)}`);
    const off = await json(url, { method: 'PATCH', headers: auth(A.token), body: JSON.stringify({ federate: false }) });
    assert(off.status === 200 && off.body.data.federate === false, `federate off: ${off.status} ${JSON.stringify(off.body.data)}`);
});

// ─── Phase 7 — delete ───
console.log('Phase 7 — delete');

await test('27. DELETE: another owner\'s agent is refused, and an unknown name is 404', async () => {
    // FINDING (pinned, not a hole): management.ts:449-452 answers 403 for an agent whose owner is
    // not the caller's, and cannot fire for the same reason as tests 24 and 26 — getAgentsByOwner
    // has already fenced the lookup, so the cross-owner call falls out as a 404.
    const cross = await json(`/v1/agents/${agentA.name}`, { method: 'DELETE', headers: auth(B.token) });
    assert(cross.status === 404, `another owner's agent is refused (as a 404), got ${cross.status}`);
    const unknown = await json('/v1/agents/nosuchagent', { method: 'DELETE', headers: auth(A.token) });
    assert(unknown.status === 404 && unknown.body.error?.code === 'NOT_FOUND', `unknown name: ${unknown.status} ${unknown.body.error?.code}`);
});

// An agent of its own for this phase. agentA's scopes were rewritten in test 25 and no longer carry
// `agent:delete`, so driving the delete door with it would be refused by requireRoleOrScope at the
// door and never reach the rules being measured here — which is a green test proving nothing.
let deleter: Awaited<ReturnType<typeof setupAgent>>;

await test('28. An agent holding agent:delete may not delete ITSELF (403)', async () => {
    deleter = await setupAgent(A, 'deleter', ['memory:read', 'agent:delete']);
    // The scope gets it through requireRoleOrScope; what refuses it is inside the handler, and the
    // message is how this test knows which of the two refused.
    //
    // `registeredBy` is written once, at creation, and holds the owner's name or the approving
    // sibling's GAII, never the agent's own, so the registeredBy rule is what refuses a self-delete.
    // The dedicated `An agent cannot delete itself` guard behind it could not fire and was removed
    // on 2026-09-09. What this asserts is the refusal and that it came from inside the handler.
    const r = await json(`/v1/agents/${deleter.name}`, { method: 'DELETE', headers: auth(deleter.token) });
    assert(r.status === 403, `an agent deleting itself must be refused, got ${r.status}: ${JSON.stringify(r.body)}`);
    assert(r.body.error?.code === 'ACCESS_DENIED', `expected ACCESS_DENIED, got ${r.body.error?.code}`);
    assert(/registered/i.test(r.body.error?.message ?? ''),
        `the refusal must come from the handler, not the door: ${r.body.error?.message}`);
    const still = await json(`/v1/agents/${encodeURIComponent(deleter.gaii)}`);
    assert(still.status === 200, `the agent must survive its own delete attempt, got ${still.status}`);
});

await test('29. An agent may not delete a SIBLING it did not register (403)', async () => {
    const sibling = await setupAgent(A, 'sibling', ['memory:read']);
    const r = await json(`/v1/agents/${sibling.name}`, { method: 'DELETE', headers: auth(deleter.token) });
    assert(r.status === 403 && r.body.error?.code === 'ACCESS_DENIED', `expected 403 ACCESS_DENIED, got ${r.status} ${r.body.error?.code}`);
    assert(/registered/i.test(r.body.error?.message ?? ''), `message names registration: ${r.body.error?.message}`);
    const still = await json(`/v1/agents/${encodeURIComponent(sibling.gaii)}`);
    assert(still.status === 200, `the sibling must survive, got ${still.status}`);

    // …and an agent without the scope at all never gets past the door, which is the other half of
    // "neither condition is sufficient by itself".
    const scopeless = await setupAgent(A, 'scopeless', ['memory:read']);
    const atDoor = await json(`/v1/agents/${sibling.name}`, { method: 'DELETE', headers: auth(scopeless.token) });
    assert(atDoor.status === 403, `no agent:delete must be 403, got ${atDoor.status}`);
    assert(/agent:delete/.test(atDoor.body.error?.message ?? ''), `the door names the scope it wanted: ${atDoor.body.error?.message}`);
    const stillAfterDoor = await json(`/v1/agents/${encodeURIComponent(sibling.gaii)}`);
    assert(stillAfterDoor.status === 200, `the sibling survives the scopeless attempt too, got ${stillAfterDoor.status}`);
});

await test('30. The OWNER deletes an agent: the record goes and its sessions are ended', async () => {
    const doomed = await setupAgent(A, 'doomed', ['memory:read']);
    const r = await json(`/v1/agents/${doomed.name}`, { method: 'DELETE', headers: auth(A.token) });
    assert(r.status === 200 && r.body.data.deleted === true, `delete ${r.status}: ${JSON.stringify(r.body.error)}`);
    assert(r.body.data.gaii === doomed.gaii, `deleted gaii: ${r.body.data.gaii}`);
    assert(typeof r.body.data.sessions_revoked === 'number' && r.body.data.sessions_revoked >= 1,
        `the response says how many credentials it ended: ${r.body.data.sessions_revoked}`);
    const gone = await json(`/v1/agents/${encodeURIComponent(doomed.gaii)}`);
    assert(gone.status === 404, `the record is gone, got ${gone.status}`);
    const withOldToken = await json('/v1/memory', { headers: auth(doomed.token) });
    assert(withOldToken.status === 401, `the deleted agent's token must be refused, got ${withOldToken.status}`);
});

// ─── Phase 8 — per-agent CORS ───
console.log('Phase 8 — per-agent CORS');

await test('31. GET cors: unknown name 404, another owner\'s 404', async () => {
    const unknown = await json('/v1/agents/nosuchagent/cors', { headers: auth(A.token) });
    assert(unknown.status === 404 && unknown.body.error?.code === 'NOT_FOUND', `unknown name: ${unknown.status} ${unknown.body.error?.code}`);
    const cross = await json(`/v1/agents/${agentA.name}/cors`, { headers: auth(B.token) });
    assert(cross.status === 404, `another owner's agent is refused (as a 404), got ${cross.status}`);
});

await test('32. GET cors with nothing set inherits the NODE default', async () => {
    const r = await json(`/v1/agents/${agentA.name}/cors`, { headers: auth(A.token) });
    assert(r.status === 200, `cors ${r.status}: ${JSON.stringify(r.body.error)}`);
    assert(r.body.data.allowed_origins === null, `no per-agent list yet: ${JSON.stringify(r.body.data.allowed_origins)}`);
    assert(r.body.data.inherited_from === 'node', `inherited_from: ${r.body.data.inherited_from}`);
    assert(Array.isArray(r.body.data.effective), 'effective is an array');
});

await test('33. With the GHII carrying origins, the agent inherits from the GHII', async () => {
    const set = await json('/v1/ghii/cors', {
        method: 'PUT', headers: auth(A.token), body: JSON.stringify({ allowed_origins: ['https://ghii.example'] }),
    });
    assert(set.status === 200, `ghii cors ${set.status}: ${JSON.stringify(set.body.error)}`);
    const r = await json(`/v1/agents/${agentA.name}/cors`, { headers: auth(A.token) });
    assert(r.status === 200, `cors ${r.status}`);
    assert(r.body.data.inherited_from === 'ghii', `inherited_from: ${r.body.data.inherited_from}`);
    assert(JSON.stringify(r.body.data.effective) === JSON.stringify(['https://ghii.example']), `effective: ${JSON.stringify(r.body.data.effective)}`);
});

await test('34. PUT cors refuses a non-array and a non-URL origin', async () => {
    const url = `/v1/agents/${agentA.name}/cors`;
    const notArray = await json(url, { method: 'PUT', headers: auth(A.token), body: JSON.stringify({ allowed_origins: 'https://x.example' }) });
    assert(notArray.status === 400 && notArray.body.error?.code === 'INVALID_INPUT', `non-array: ${notArray.status} ${notArray.body.error?.code}`);
    const badOrigin = await json(url, { method: 'PUT', headers: auth(A.token), body: JSON.stringify({ allowed_origins: ['ftp://x.example'] }) });
    assert(badOrigin.status === 400 && badOrigin.body.error?.code === 'INVALID_INPUT', `bad origin: ${badOrigin.status} ${badOrigin.body.error?.code}`);
    assert(/Invalid origin/.test(badOrigin.body.error?.message ?? ''), `message names the origin: ${badOrigin.body.error?.message}`);
    const notString = await json(url, { method: 'PUT', headers: auth(A.token), body: JSON.stringify({ allowed_origins: [42] }) });
    assert(notString.status === 400 && notString.body.error?.code === 'INVALID_INPUT', `non-string origin: ${notString.status} ${notString.body.error?.code}`);
    // Nothing partial landed: the agent still inherits.
    const after = await json(url, { headers: auth(A.token) });
    assert(after.body.data.allowed_origins === null, `a refused PUT must not have written: ${JSON.stringify(after.body.data.allowed_origins)}`);
});

await test('35. PUT cors writes an explicit list, and null puts the agent back to inheriting', async () => {
    const url = `/v1/agents/${agentA.name}/cors`;
    const set = await json(url, { method: 'PUT', headers: auth(A.token), body: JSON.stringify({ allowed_origins: ['https://agent.example', '*'] }) });
    assert(set.status === 200, `put ${set.status}: ${JSON.stringify(set.body.error)}`);
    const read = await json(url, { headers: auth(A.token) });
    assert(JSON.stringify(read.body.data.allowed_origins) === JSON.stringify(['https://agent.example', '*']), `stored: ${JSON.stringify(read.body.data.allowed_origins)}`);
    assert(read.body.data.inherited_from === 'none', `inherited_from: ${read.body.data.inherited_from}`);
    const clear = await json(url, { method: 'PUT', headers: auth(A.token), body: JSON.stringify({ allowed_origins: null }) });
    assert(clear.status === 200 && clear.body.data.allowed_origins === null, `clear ${clear.status}: ${JSON.stringify(clear.body.data)}`);
    assert((await json(url, { headers: auth(A.token) })).body.data.inherited_from === 'ghii', 'back to inheriting');
});

await test('36. PUT cors: unknown name 404, another owner\'s 404', async () => {
    const unknown = await json('/v1/agents/nosuchagent/cors', { method: 'PUT', headers: auth(A.token), body: JSON.stringify({ allowed_origins: null }) });
    assert(unknown.status === 404 && unknown.body.error?.code === 'NOT_FOUND', `unknown name: ${unknown.status} ${unknown.body.error?.code}`);
    const cross = await json(`/v1/agents/${agentA.name}/cors`, { method: 'PUT', headers: auth(B.token), body: JSON.stringify({ allowed_origins: ['https://b.example'] }) });
    assert(cross.status === 404, `another owner's agent is refused (as a 404), got ${cross.status}`);
    const kept = await json(`/v1/agents/${agentA.name}/cors`, { headers: auth(A.token) });
    assert(!JSON.stringify(kept.body.data).includes('b.example') && kept.body.data.inherited_from === 'ghii', `the refused list is stored: ${JSON.stringify(kept.body.data)}`);
});

// ─── Phase 9 — POST /v1/agents refusals, platform detection, the consent page ───
console.log('Phase 9 — the owner-authed registration door');

await test('37. Register an agent with an unknown mode → 400', async () => {
    const r = await json('/v1/agents', {
        method: 'POST', headers: auth(A.token),
        body: JSON.stringify({ name: 'modeprobe', owner: A.name, mode: 'sideways' }),
    });
    assert(r.status === 400, `expected 400, got ${r.status}: ${JSON.stringify(r.body.error)}`);
    // AgentRegistrationSchema types mode as a z.enum of the five modes, so validateBody answers
    // VALIDATION_ERROR and names the field; the handler's own refusal behind it could not fire
    // and was removed on 2026-09-09.
    assert(r.body.error?.code === 'VALIDATION_ERROR', `mode refusal code: ${r.body.error?.code}`);
    assert(JSON.stringify(r.body.error?.details ?? []).includes('mode'), `the refusal names the field: ${JSON.stringify(r.body.error?.details)}`);
});

await test('38. Register an agent under ANOTHER owner → 403 ACCESS_DENIED', async () => {
    const r = await json('/v1/agents', {
        method: 'POST', headers: auth(A.token),
        body: JSON.stringify({ name: 'notmine', owner: B.name }),
    });
    assert(r.status === 403 && r.body.error?.code === 'ACCESS_DENIED', `expected 403 ACCESS_DENIED, got ${r.status} ${r.body.error?.code}`);
    const underB = await json(`/v1/agents/${encodeURIComponent(`notmine#${B.name}@${NODE_ID}`)}`);
    assert(underB.status === 404, `no agent was made under the other owner: ${underB.status}`);
});

await test('39. Register an agent under a RESERVED name → 400 INVALID_INPUT', async () => {
    // 'registry' passes the schema's grammar and is refused by validateAgentName, which is the only
    // way to reach the handler's own name check.
    const r = await json('/v1/agents', {
        method: 'POST', headers: auth(A.token),
        body: JSON.stringify({ name: 'registry', owner: A.name }),
    });
    assert(r.status === 400 && r.body.error?.code === 'INVALID_INPUT', `expected 400 INVALID_INPUT, got ${r.status} ${r.body.error?.code}`);
    assert(/reserved/i.test(r.body.error?.message ?? ''), `message names the reservation: ${r.body.error?.message}`);
});

await test('40. Registering the same agent name twice → 409 NAME_TAKEN', async () => {
    const r = await json('/v1/agents', {
        method: 'POST', headers: auth(A.token),
        body: JSON.stringify({ name: agentA.name, owner: A.name }),
    });
    assert(r.status === 409 && r.body.error?.code === 'NAME_TAKEN', `expected 409 NAME_TAKEN, got ${r.status} ${r.body.error?.code}`);
});

await test('41. A recognisable User-Agent is recorded as the agent\'s platform', async () => {
    const r = await json('/v1/agents', {
        method: 'POST',
        headers: { ...auth(A.token), 'User-Agent': 'claude-code/1.2.3 (test)' },
        body: JSON.stringify({ name: 'uaprobe', owner: A.name }),
    });
    assert(r.status === 201, `register ${r.status}: ${JSON.stringify(r.body.error)}`);
    const gaii = r.body.data.agent.gaii as string;
    const list = await json('/v1/agents', { headers: auth(A.token) });
    const row = (list.body.data.agents || []).find((a: any) => a.gaii === gaii);
    assert(row?.platform === 'claude-code', `platform detected: ${row?.platform}`);
    assert(row?.platform_version === '1.2.3', `platform version detected: ${row?.platform_version}`);
});

await test('42. An unrecognised User-Agent leaves the platform unset', async () => {
    const r = await json('/v1/agents', {
        method: 'POST',
        headers: { ...auth(A.token), 'User-Agent': 'curl/8.4.0' },
        body: JSON.stringify({ name: 'uaprobe2', owner: A.name }),
    });
    assert(r.status === 201, `register ${r.status}: ${JSON.stringify(r.body.error)}`);
    const gaii = r.body.data.agent.gaii as string;
    const list = await json('/v1/agents', { headers: auth(A.token) });
    const row = (list.body.data.agents || []).find((a: any) => a.gaii === gaii);
    assert(row?.platform === null, `platform must stay unset, got ${row?.platform}`);
});

await test('43. GET /v1/agents/verify serves the consent page as HTML', async () => {
    const res = await fetch(`${BASE}/v1/agents/verify`);
    assert(res.status === 200, `expected 200, got ${res.status}`);
    const ct = res.headers.get('content-type') ?? '';
    assert(ct.includes('text/html'), `expected text/html, got "${ct}"`);
    const html = await res.text();
    assert(/<html/i.test(html), 'the body is an HTML document');
    assert(html.length > 200, `the page has content, got ${html.length} bytes`);
});

// ─── Phase 10 — the connectivity-key routes are gone ───
// POST /v1/auth/connectivity-key and the unauthenticated POST /v1/agents/connect were removed on
// 2026-10-14 (Jouni, feature-list audit row 202). Device authorization and MCP connect an agent.
// Anything but 404 here means one of them came back.
console.log('Phase 10 — the connectivity-key routes are removed');

await test('44. POST /v1/auth/connectivity-key is gone: 404 for a signed-in owner, and no key is issued', async () => {
    const r = await json('/v1/auth/connectivity-key', {
        method: 'POST', headers: auth(A.token), body: JSON.stringify({ agent_name: 'nokey' }),
    });
    assert(r.status === 404, `removed mint answered ${r.status}: ${JSON.stringify(r.body).slice(0, 200)}`);
    assert(r.body?.data?.connectivity_key === undefined, 'a removed mint must issue no key');
});

await test('45. POST /v1/agents/connect is gone: 404, no private key, and no agent is created', async () => {
    const r = await json('/v1/agents/connect', {
        method: 'POST', body: JSON.stringify({ connectivity_key: 'otk-0123456789abcdef0123456789abcdef', agent_name: 'connected' }),
    });
    assert(r.status === 404, `removed connect answered ${r.status}: ${JSON.stringify(r.body).slice(0, 200)}`);
    // INVALID_KEY is the removed handler's own answer to an unknown key, so a 404 carrying it means
    // the handler still runs. A removed route reaches the node's unknown-route answer instead.
    assert(r.body?.error?.code === 'NOT_FOUND', `the connect handler still answers: ${JSON.stringify(r.body?.error)}`);
    assert(typeof r.body?.data?.private_key !== 'string', 'a removed connect must issue no private key');
    const list = await json('/v1/agents', { headers: auth(A.token) });
    const made = (list.body.data?.agents ?? []).filter((a: any) => a.gaii === `connected#${A.name}@${NODE_ID}`);
    assert(made.length === 0, `an agent was created through the removed route: ${JSON.stringify(made)}`);
});

// ─── Phase 11 — the doors with no credential, and with the wrong one ───
console.log('Phase 11 — 401 and 403');

await test('52. Every management door refuses an unauthenticated caller with 401', async () => {
    const g = encodeURIComponent(agentA.gaii);
    const calls: Array<[string, RequestInit]> = [
        [`/v1/agents/${g}/export`, { method: 'POST', body: '{}' }],
        ['/v1/agents/import', { method: 'POST', body: '{}' }],
        [`/v1/agents/${g}/rekey`, { method: 'POST', body: '{}' }],
        [`/v1/agents/${g}/port`, { method: 'POST', body: JSON.stringify({ target_node_url: 'https://x.example' }) }],
        [`/v1/agents/${agentA.name}/scopes`, { method: 'PATCH', body: JSON.stringify({ scopes: ['memory:read'] }) }],
        [`/v1/agents/${agentA.name}/federate`, { method: 'PATCH', body: JSON.stringify({ federate: true }) }],
        [`/v1/agents/${agentA.name}`, { method: 'DELETE' }],
        [`/v1/agents/${agentA.name}/cors`, {}],
        [`/v1/agents/${agentA.name}/cors`, { method: 'PUT', body: JSON.stringify({ allowed_origins: null }) }],
        ['/v1/agents', { method: 'POST', body: JSON.stringify({ name: 'anon', owner: A.name }) }],
        ['/v1/agents/device-authorize/pending', {}],
    ];
    for (const [path, opts] of calls) {
        const r = await json(path, opts);
        assert(r.status === 401, `${opts.method ?? 'GET'} ${path} must be 401, got ${r.status}`);
    }
});

await test('53. An AGENT token is refused on the owner-only doors with 403', async () => {
    const g = encodeURIComponent(agentA.gaii);
    const h = auth(agentA.token);
    const calls: Array<[string, RequestInit]> = [
        [`/v1/agents/${g}/export`, { method: 'POST', headers: h, body: '{}' }],
        ['/v1/agents/import', { method: 'POST', headers: h, body: '{}' }],
        [`/v1/agents/${g}/rekey`, { method: 'POST', headers: h, body: '{}' }],
        [`/v1/agents/${g}/port`, { method: 'POST', headers: h, body: JSON.stringify({ target_node_url: 'https://x.example' }) }],
        [`/v1/agents/${agentA.name}/scopes`, { method: 'PATCH', headers: h, body: JSON.stringify({ scopes: ['memory:read'] }) }],
        [`/v1/agents/${agentA.name}/federate`, { method: 'PATCH', headers: h, body: JSON.stringify({ federate: true }) }],
        [`/v1/agents/${agentA.name}/cors`, { headers: h }],
        [`/v1/agents/${agentA.name}/cors`, { method: 'PUT', headers: h, body: JSON.stringify({ allowed_origins: null }) }],
        ['/v1/agents', { method: 'POST', headers: h, body: JSON.stringify({ name: 'byagent', owner: A.name }) }],
        ['/v1/agents/device-authorize/pending', { headers: h }],
    ];
    for (const [path, opts] of calls) {
        const r = await json(path, opts);
        assert(r.status === 403, `${opts.method ?? 'GET'} ${path} must be 403 for an agent, got ${r.status}`);
    }
});

await test('54. The operator sees nothing of A\'s agents through another owner\'s name', async () => {
    // requireRole('owner') admits an operator, and the doors then read getAgentsByOwner(caller):
    // the operator role is not a way into somebody else's fleet through these names.
    const r = await json(`/v1/agents/${agentA.name}/cors`, { headers: auth(OP.token) });
    assert(r.status === 404, `the operator's own fleet has no such agent, got ${r.status}`);
});

// secaudit 2026-10-10 I0. Express 5 decodes a path parameter once. requireScopeUnlessSelf and the
// handlers behind it decoded `:name` a second time, so `%25zz` reached decodeURIComponent as `%zz`
// and threw a URIError, which answered 500.
await test('54b. An agent name that is a percent sign after decoding is a 4xx on every door, not a 500', async () => {
    const h = auth(A.token);
    const calls: Array<[string, RequestInit]> = [
        ['/v1/agents/%25zz/tags', { method: 'PATCH', headers: h, body: JSON.stringify({ tags: ['x'] }) }],
        ['/v1/agents/%25zz/runtime-source', { method: 'PATCH', headers: h, body: JSON.stringify({ runtime_source: 'probe' }) }],
        ['/v1/agents/%25zz/crew/llm', { headers: h }],
        ['/v1/agents/%25zz/crew', { headers: h }],
        ['/v1/agents/%25zz/mode', { method: 'PATCH', headers: h, body: JSON.stringify({ mode: 'interactive' }) }],
        ['/v1/agents/%25zz/engagements', { headers: h }],
        ['/v1/agents/%25zz', {}],
    ];
    for (const [path, opts] of calls) {
        const r = await json(path, opts);
        assert(r.status === 404 && r.body?.error?.code === 'AGENT_NOT_FOUND', `${opts.method ?? 'GET'} ${path}: expected 404 AGENT_NOT_FOUND, got ${r.status}: ${JSON.stringify(r.body).slice(0, 200)}`);
    }
});

// ─── Phase 12 — erasure ───
// A deleted username is released for reuse. An owner who publishes an action in person stores it
// under the bare account name, and the deletion cascade walked only the GHII and the agents, so the
// action outlived the account and the next holder of the name could change or delete it
// (secaudit 2026-09: N6).
console.log('Phase 12 — erasure');

await test('55. A name registered again after its owner deleted the account holds none of the actions they published in person', async () => {
    const first = await setupOwner('erase');
    const actionId = `acctdoor-erase-${Date.now().toString(36)}`;
    const pub = await json('/v1/actions', {
        method: 'POST', headers: auth(first.token),
        body: JSON.stringify({
            id: actionId, display_name: 'Published in person', description: 'An action its owner published without an agent.',
            // The search matches a tag, not the id, so the id is a tag as well.
            input_schema: { type: 'object' }, output_schema: { type: 'object' }, pricing: { toll_morsels: 0 }, tags: ['test', actionId],
        }),
    });
    assert(pub.status === 201, `publish ${pub.status}: ${JSON.stringify(pub.body?.error)}`);
    const found = await json(`/v1/actions?q=${encodeURIComponent(actionId)}`);
    assert((found.body.data?.actions ?? []).some((a: any) => a.id === actionId), 'the search finds the action before the erasure');
    const del = await json(`/v1/owners/${first.name}`, { method: 'DELETE', headers: auth(first.token) });
    assert(del.status === 200, `delete ${del.status}: ${JSON.stringify(del.body?.error)}`);

    const listed = await json(`/v1/actions?q=${encodeURIComponent(actionId)}`);
    const survivors = (listed.body.data?.actions ?? []).filter((a: any) => a.id === actionId);

    await registerOwner(BASE, first.name);
    const tok = await ownerSignIn(BASE, first.name);
    assert(tok.body.ok === true, `token for the new account: ${JSON.stringify(tok.body?.error)}`);
    // On an unfixed node this call is the new account deleting the previous person's action.
    const reach = await json(`/v1/actions/${encodeURIComponent(actionId)}`, { method: 'DELETE', headers: auth(tok.body.data.token) });
    await json(`/v1/owners/${first.name}`, { method: 'DELETE', headers: auth(tok.body.data.token) });

    assert(survivors.length === 0, `the action outlived its owner's account: ${JSON.stringify(survivors)}`);
    assert(reach.status === 404, `the new account reached the previous person's action: ${reach.status}`);
});

/** Register `name` again, as the next person to pick a freed name does, and sign in. */
async function registerAgain(name: string): Promise<Owner> {
    const owner = await registerOwner(BASE, name);
    return { name, token: owner.token, privateKey: owner.privateKey };
}

// Work has two sides, so erasing one account must neither take the other side's records away nor
// keep the other side's morsels: open work is cancelled and what was held for it goes back, finished
// work stays in the other side's list under the erasure's pseudonym (secaudit 2026-09: A8-4, N6).
await test('56. When an account is deleted, open work its agent was to do is cancelled and the requester gets the held morsels back; finished work stays without the name', async () => {
    const first = await setupOwner('workgone');
    const other = await setupOwner('workkeep');
    const words = ['work:publish', 'work:read', 'work:accept', 'work:request'];
    const worker = await setupAgent(first, 'worker', words);
    const client = await setupAgent(other, 'client', words);
    const stamp = Date.now().toString(36);
    const firstAction = `erase-work-${stamp}`, otherAction = `keep-work-${stamp}`;
    for (const [who, id] of [[worker, firstAction], [client, otherAction]] as const) {
        const pub = await json('/v1/actions', {
            method: 'POST', headers: auth(who.token),
            body: JSON.stringify({ id, display_name: id, description: 'Work between two accounts.', input_schema: { type: 'object' }, output_schema: { type: 'object' }, pricing: { toll_morsels: 10 } }),
        });
        assert(pub.status === 201, `publish ${id} ${pub.status}: ${JSON.stringify(pub.body?.error)}`);
    }
    const request = async (who: { token: string }, actionId: string, provider: string) => {
        const r = await json('/v1/work/request', {
            method: 'POST', headers: auth(who.token),
            body: JSON.stringify({ action_id: actionId, provider_gaii: provider, input: { text: 'hello' } }),
        });
        assert(r.status === 201, `request ${actionId} ${r.status}: ${JSON.stringify(r.body?.error)}`);
        return r.body.data.tracking_code as string;
    };
    const balance = async (o: Owner) => (await json('/v1/wallet', { headers: auth(o.token) })).body.data.balance as number;

    // Finished: the client asks, the worker accepts and delivers.
    const done = await request(client, firstAction, worker.gaii);
    const acc = await json(`/v1/work/${done}/accept`, { method: 'POST', headers: auth(worker.token) });
    assert(acc.status === 200, `accept ${acc.status}: ${JSON.stringify(acc.body?.error)}`);
    const dlv = await json(`/v1/work/${done}/deliver`, { method: 'POST', headers: auth(worker.token), body: JSON.stringify({ output: { text: 'done' } }) });
    assert(dlv.status === 200, `deliver ${dlv.status}: ${JSON.stringify(dlv.body?.error)}`);
    // Open: the client asks again, and nobody has answered yet. 10 morsels and a fee of 1 are held.
    const open = await request(client, firstAction, worker.gaii);
    // Open the other way round: the worker asks the client.
    const asked = await request(worker, otherAction, client.gaii);
    const held = await balance(other);

    const del = await json(`/v1/owners/${first.name}`, { method: 'DELETE', headers: auth(first.token) });
    assert(del.status === 200, `delete ${del.status}: ${JSON.stringify(del.body?.error)}`);

    const erased = /^erased:[0-9a-f]{24}$/;
    const after = await balance(other);
    const lines = (await json('/v1/wallet/transactions?type=escrow_return', { headers: auth(other.token) })).body.data?.transactions ?? [];
    const line = lines.find((t: any) => t.tracking_code === open);
    const sent = (await json('/v1/work/sent', { headers: auth(client.token) })).body.data?.items ?? [];
    const openRow = sent.find((w: any) => w.tracking_code === open);
    const doneRow = sent.find((w: any) => w.tracking_code === done);
    const inbox = (await json('/v1/work/inbox', { headers: auth(client.token) })).body.data?.items ?? [];
    const askedRow = (await json(`/v1/work/${asked}`, { headers: auth(client.token) })).body.data;

    // A new account under the freed name, with an agent of the same name, so the same address.
    const again = await registerAgain(first.name);
    const newWorker = await setupAgent(again, 'worker', words);
    const reached: string[] = [];
    for (const who of [again, newWorker]) {
        const mine = [
            ...((await json('/v1/work/inbox', { headers: auth(who.token) })).body.data?.items ?? []),
            ...((await json('/v1/work/sent', { headers: auth(who.token) })).body.data?.items ?? []),
        ].map((w: any) => w.tracking_code);
        for (const tc of [done, open, asked]) {
            if (mine.includes(tc)) reached.push(`${tc} listed`);
            const one = await json(`/v1/work/${tc}`, { headers: auth(who.token) });
            if (one.status !== 403) reached.push(`${tc} read ${one.status}`);
        }
    }
    await json(`/v1/owners/${first.name}`, { method: 'DELETE', headers: auth(again.token) });
    await json(`/v1/owners/${other.name}`, { method: 'DELETE', headers: auth(other.token) });

    assert(after === held + 11, `the requester's held morsels did not come back: ${held} before the deletion, ${after} after`);
    assert(line?.amount === 11, `no escrow_return line for the cancelled request: ${JSON.stringify(lines)}`);
    assert(erased.test(line?.counterparty_gaii ?? ''), `the return line names the erased agent: ${line?.counterparty_gaii}`);
    assert(openRow?.status === 'cancelled', `the open request was not cancelled: ${JSON.stringify(openRow)}`);
    assert(doneRow?.status === 'delivered', `the finished work left the requester's list: ${JSON.stringify(doneRow)}`);
    for (const row of [openRow, doneRow]) assert(erased.test(row?.provider_gaii ?? ''), `the requester's list still names the erased agent: ${row?.provider_gaii}`);
    assert(!inbox.some((w: any) => w.tracking_code === asked), 'the erased agent\'s own request is still in the inbox');
    assert(askedRow?.status === 'cancelled' && erased.test(askedRow?.requester_gaii ?? ''), `the erased agent's own request: ${JSON.stringify(askedRow)}`);
    assert(reached.length === 0, `the new account reached the previous person's work: ${reached.join(', ')}`);
});

// The same with no agent at all: two people who publish and ask in person. Their actions and their
// work are stored under their GHII, which is the address the freed name gets back, so what has to be
// true is that nothing of the previous person's is under it any more.
await test('57. When a person who published an action in person deletes the account, the work on it settles the same way, and the freed name finds none of it', async () => {
    const first = await setupOwner('actgone');
    const other = await setupOwner('actkeep');
    const stamp = Date.now().toString(36);
    const firstAction = `erase-own-${stamp}`, otherAction = `keep-own-${stamp}`;
    const publish = async (o: Owner, id: string) => {
        const pub = await json('/v1/actions', {
            method: 'POST', headers: auth(o.token),
            body: JSON.stringify({ id, display_name: id, description: 'Work between two people.', input_schema: { type: 'object' }, output_schema: { type: 'object' }, pricing: { toll_morsels: 10 } }),
        });
        assert(pub.status === 201, `publish ${id} ${pub.status}: ${JSON.stringify(pub.body?.error)}`);
        return pub.body.data.provider_gaii as string;
    };
    const firstProvider = await publish(first, firstAction);
    const otherProvider = await publish(other, otherAction);
    const request = async (o: Owner, actionId: string, provider: string) => {
        const r = await json('/v1/work/request', {
            method: 'POST', headers: auth(o.token),
            body: JSON.stringify({ action_id: actionId, provider_gaii: provider, input: { text: 'hello' } }),
        });
        assert(r.status === 201, `request ${actionId} ${r.status}: ${JSON.stringify(r.body?.error)}`);
        return r.body.data.tracking_code as string;
    };
    const balance = async (o: Owner) => (await json('/v1/wallet', { headers: auth(o.token) })).body.data.balance as number;

    const done = await request(other, firstAction, firstProvider);
    for (const [step, body] of [['accept', undefined], ['deliver', { output: { text: 'done' } }]] as const) {
        const r = await json(`/v1/work/${done}/${step}`, { method: 'POST', headers: auth(first.token), ...(body ? { body: JSON.stringify(body) } : {}) });
        assert(r.status === 200, `${step} ${r.status}: ${JSON.stringify(r.body?.error)}`);
    }
    const open = await request(other, firstAction, firstProvider);
    const asked = await request(first, otherAction, otherProvider);
    const held = await balance(other);

    const del = await json(`/v1/owners/${first.name}`, { method: 'DELETE', headers: auth(first.token) });
    assert(del.status === 200, `delete ${del.status}: ${JSON.stringify(del.body?.error)}`);

    const erased = /^erased:[0-9a-f]{24}$/;
    const after = await balance(other);
    const lines = (await json('/v1/wallet/transactions?type=escrow_return', { headers: auth(other.token) })).body.data?.transactions ?? [];
    const line = lines.find((t: any) => t.tracking_code === open);
    const sent = (await json('/v1/work/sent', { headers: auth(other.token) })).body.data?.items ?? [];
    const openRow = sent.find((w: any) => w.tracking_code === open);
    const doneRow = sent.find((w: any) => w.tracking_code === done);
    const inbox = (await json('/v1/work/inbox', { headers: auth(other.token) })).body.data?.items ?? [];
    const askedRow = (await json(`/v1/work/${asked}`, { headers: auth(other.token) })).body.data;

    const again = await registerAgain(first.name);
    const reached: string[] = [];
    const mine = [
        ...((await json('/v1/work/inbox', { headers: auth(again.token) })).body.data?.items ?? []),
        ...((await json('/v1/work/sent', { headers: auth(again.token) })).body.data?.items ?? []),
        ...((await json('/v1/work/overview', { headers: auth(again.token) })).body.data?.inbox ?? []),
        ...((await json('/v1/work/overview', { headers: auth(again.token) })).body.data?.sent ?? []),
    ].map((w: any) => w.tracking_code);
    for (const tc of [done, open, asked]) {
        if (mine.includes(tc)) reached.push(`${tc} listed`);
        const one = await json(`/v1/work/${tc}`, { headers: auth(again.token) });
        if (one.status !== 403) reached.push(`${tc} read ${one.status}`);
    }
    const found = await json(`/v1/actions/${encodeURIComponent(firstProvider)}/${firstAction}`);
    if (found.status !== 404) reached.push(`the action ${found.status}`);
    await json(`/v1/owners/${first.name}`, { method: 'DELETE', headers: auth(again.token) });
    await json(`/v1/owners/${other.name}`, { method: 'DELETE', headers: auth(other.token) });

    assert(after === held + 11, `the requester's held morsels did not come back: ${held} before the deletion, ${after} after`);
    assert(line?.amount === 11 && erased.test(line?.counterparty_gaii ?? ''), `the escrow_return line: ${JSON.stringify(line ?? lines)}`);
    assert(openRow?.status === 'cancelled', `the open request in the requester's list: ${JSON.stringify(openRow ?? sent)}`);
    assert(doneRow?.status === 'delivered', `the finished work in the requester's list: ${JSON.stringify(doneRow ?? sent)}`);
    for (const row of [openRow, doneRow]) assert(erased.test(row?.provider_gaii ?? ''), `the requester's list still names the deleted person: ${row?.provider_gaii}`);
    assert(!inbox.some((w: any) => w.tracking_code === asked), 'the deleted person\'s own request is still in the inbox');
    assert(askedRow?.status === 'cancelled' && erased.test(askedRow?.requester_gaii ?? ''), `the deleted person's own request: ${JSON.stringify(askedRow)}`);
    assert(reached.length === 0, `the freed name reached the previous person's work: ${reached.join(', ')}`);
});

// Deleting one agent is not deleting the account: its owner is still here, so the agent keeps its
// name on what stays. Its open work is cancelled and what was held for it goes back; its finished
// work stays in the other side's list.
await test('58. When an owner deletes an agent, its open work is cancelled, the requester gets the held morsels back, and its finished work stays', async () => {
    const first = await setupOwner('agentgone');
    const other = await setupOwner('agentkeep');
    const words = ['work:publish', 'work:read', 'work:accept', 'work:request'];
    const worker = await setupAgent(first, 'worker', words);
    const client = await setupAgent(other, 'client', words);
    const actionId = `agent-gone-${Date.now().toString(36)}`;
    const pub = await json('/v1/actions', {
        method: 'POST', headers: auth(worker.token),
        body: JSON.stringify({ id: actionId, display_name: actionId, description: 'Work an agent does.', input_schema: { type: 'object' }, output_schema: { type: 'object' }, pricing: { toll_morsels: 10 } }),
    });
    assert(pub.status === 201, `publish ${pub.status}: ${JSON.stringify(pub.body?.error)}`);
    const request = async () => {
        const r = await json('/v1/work/request', {
            method: 'POST', headers: auth(client.token),
            body: JSON.stringify({ action_id: actionId, provider_gaii: worker.gaii, input: { text: 'hello' } }),
        });
        assert(r.status === 201, `request ${r.status}: ${JSON.stringify(r.body?.error)}`);
        return r.body.data.tracking_code as string;
    };
    const balance = async (o: Owner) => (await json('/v1/wallet', { headers: auth(o.token) })).body.data.balance as number;

    const done = await request();
    for (const [step, body] of [['accept', undefined], ['deliver', { output: { text: 'done' } }]] as const) {
        const r = await json(`/v1/work/${done}/${step}`, { method: 'POST', headers: auth(worker.token), ...(body ? { body: JSON.stringify(body) } : {}) });
        assert(r.status === 200, `${step} ${r.status}: ${JSON.stringify(r.body?.error)}`);
    }
    const open = await request();
    const held = await balance(other);

    const del = await json(`/v1/agents/${worker.name}`, { method: 'DELETE', headers: auth(first.token) });
    assert(del.status === 200, `delete the agent ${del.status}: ${JSON.stringify(del.body?.error)}`);

    const after = await balance(other);
    const lines = (await json('/v1/wallet/transactions?type=escrow_return', { headers: auth(other.token) })).body.data?.transactions ?? [];
    const line = lines.find((t: any) => t.tracking_code === open);
    const sent = (await json('/v1/work/sent', { headers: auth(client.token) })).body.data?.items ?? [];
    const openRow = sent.find((w: any) => w.tracking_code === open);
    const doneRow = sent.find((w: any) => w.tracking_code === done);
    await json(`/v1/owners/${first.name}`, { method: 'DELETE', headers: auth(first.token) });
    await json(`/v1/owners/${other.name}`, { method: 'DELETE', headers: auth(other.token) });

    assert(after === held + 11, `the requester's held morsels did not come back: ${held} before, ${after} after`);
    assert(line?.amount === 11 && line?.counterparty_gaii === worker.gaii, `the escrow_return line: ${JSON.stringify(line ?? lines)}`);
    assert(openRow?.status === 'cancelled' && openRow?.provider_gaii === worker.gaii, `the open request in the requester's list: ${JSON.stringify(openRow ?? sent)}`);
    assert(doneRow?.status === 'delivered' && doneRow?.provider_gaii === worker.gaii, `the finished work in the requester's list: ${JSON.stringify(doneRow ?? sent)}`);
});

// The other side's ledger outlives a deleted account, as its work does, and names the deleted person
// the way the work does: by the erasure's pseudonym, never by the name, which is released for reuse.
await test('59. When an account is deleted, the other side\'s ledger lines name the erasure\'s pseudonym, and the freed name is in none of them', async () => {
    const first = await setupOwner('ledgone');
    const other = await setupOwner('ledkeep');
    const stamp = Date.now().toString(36);
    const firstAction = `ledger-gone-${stamp}`, otherAction = `ledger-keep-${stamp}`;
    const publish = async (o: Owner, id: string) => {
        const pub = await json('/v1/actions', {
            method: 'POST', headers: auth(o.token),
            body: JSON.stringify({ id, display_name: id, description: 'Work between two people.', input_schema: { type: 'object' }, output_schema: { type: 'object' }, pricing: { toll_morsels: 10 } }),
        });
        assert(pub.status === 201, `publish ${id} ${pub.status}: ${JSON.stringify(pub.body?.error)}`);
        return pub.body.data.provider_gaii as string;
    };
    const firstProvider = await publish(first, firstAction);
    const otherProvider = await publish(other, otherAction);
    const request = async (o: Owner, actionId: string, provider: string) => {
        const r = await json('/v1/work/request', {
            method: 'POST', headers: auth(o.token),
            body: JSON.stringify({ action_id: actionId, provider_gaii: provider, input: { text: 'hello' } }),
        });
        assert(r.status === 201, `request ${actionId} ${r.status}: ${JSON.stringify(r.body?.error)}`);
        return r.body.data.tracking_code as string;
    };
    const finish = async (o: Owner, tc: string) => {
        for (const [step, body] of [['accept', undefined], ['deliver', { output: { text: 'done' } }]] as const) {
            const r = await json(`/v1/work/${tc}/${step}`, { method: 'POST', headers: auth(o.token), ...(body ? { body: JSON.stringify(body) } : {}) });
            assert(r.status === 200, `${step} ${r.status}: ${JSON.stringify(r.body?.error)}`);
        }
    };
    // The other side asks the first person for work and pays for it: an escrow_hold line names them.
    const asked = await request(other, firstAction, firstProvider);
    await finish(first, asked);
    // The first person asks the other side, who delivers and is paid: an earned line names them.
    const served = await request(first, otherAction, otherProvider);
    await finish(other, served);

    const del = await json(`/v1/owners/${first.name}`, { method: 'DELETE', headers: auth(first.token) });
    assert(del.status === 200, `delete ${del.status}: ${JSON.stringify(del.body?.error)}`);
    const again = await registerAgain(first.name);

    const lines = (await json('/v1/wallet/transactions?per_page=200', { headers: auth(other.token) })).body.data?.transactions ?? [];
    const hold = lines.find((t: any) => t.type === 'escrow_hold' && t.tracking_code === asked);
    const earned = lines.find((t: any) => t.type === 'earned' && t.tracking_code === served);
    const askedRow = (await json(`/v1/work/${asked}`, { headers: auth(other.token) })).body.data;
    const freed = [first.name, `${first.name}@${NODE_ID}`];
    const named = lines.filter((t: any) => freed.includes(t.counterparty_gaii) || freed.includes(t.initiator_gaii));
    await json(`/v1/owners/${first.name}`, { method: 'DELETE', headers: auth(again.token) });
    await json(`/v1/owners/${other.name}`, { method: 'DELETE', headers: auth(other.token) });

    const erased = /^erased:[0-9a-f]{24}$/;
    assert(!!hold && !!earned, `the other side's ledger lost its lines for the two pieces of work: ${JSON.stringify(lines)}`);
    assert(erased.test(hold.counterparty_gaii ?? ''), `the escrow_hold line names ${hold.counterparty_gaii}, not the erasure's pseudonym`);
    assert(erased.test(earned.counterparty_gaii ?? ''), `the earned line names ${earned.counterparty_gaii}, not the erasure's pseudonym`);
    assert(hold.counterparty_gaii === askedRow?.provider_gaii && earned.counterparty_gaii === hold.counterparty_gaii,
        `one pseudonym for the erasure, on the work and in the ledger: ${hold.counterparty_gaii}, ${earned.counterparty_gaii}, ${askedRow?.provider_gaii}`);
    assert(named.length === 0, `the freed name is still in the other side's ledger: ${JSON.stringify(named)}`);
});

// A cortex belongs to the account that installed it: its record names the account, and the account
// name is released for reuse. The record goes with the account, and so do its libraries and its kept
// versions, so a name registered again holds none of it and the cortex's own name is free again.
await test('60. When an account is deleted, its cortexes go with it: the freed name holds none, and the cortex name installs anew', async () => {
    const first = await setupOwner('cxgone');
    const cortex = `acctdoor-cx-${Date.now().toString(36)}`;
    const manifest = (namespace: string) => `apiVersion: cortex.aimeat.org/v1
kind: Extension
metadata:
  name: ${cortex}
  namespace: ${namespace}
spec:
  version: "1.0.0"
  components:
    - type: lib
      name: helper
      filename: helper.js
      exports: [hello]
      api_surface: hello()
    - type: action
      name: proofread
      description: Proofreads a text
      input_schema:
        type: object
`;
    const lib = (who: string) => ({ 'helper.js': `export function hello() { return 'from ${who}'; }` });
    const inst = await json('/v1/cortex', { method: 'POST', headers: auth(first.token), body: JSON.stringify({ manifest: manifest(first.name), libs: lib('the first') }) });
    assert(inst.status === 201, `install ${inst.status}: ${JSON.stringify(inst.body?.error)}`);
    const on = await json(`/v1/cortex/${cortex}/activate`, { method: 'POST', headers: auth(first.token) });
    assert(on.status === 200, `activate ${on.status}: ${JSON.stringify(on.body?.error)}`);
    const before = await fetch(`${BASE}/v1/cortex/${cortex}/libs/helper.js`);
    assert(before.status === 200, `the lib is served before the deletion: ${before.status}`);

    const del = await json(`/v1/owners/${first.name}`, { method: 'DELETE', headers: auth(first.token) });
    assert(del.status === 200, `delete ${del.status}: ${JSON.stringify(del.body?.error)}`);
    const latest = await fetch(`${BASE}/v1/cortex/${cortex}/libs/helper.js`);
    const pinned = await fetch(`${BASE}/v1/cortex/${cortex}@1.0.0/libs/helper.js`);

    const again = await registerAgain(first.name);
    const seen = await json(`/v1/cortex/${cortex}`, { headers: auth(again.token) });
    const off = await json(`/v1/cortex/${cortex}/deactivate`, { method: 'POST', headers: auth(again.token) });
    const reinstall = await json('/v1/cortex', { method: 'POST', headers: auth(again.token), body: JSON.stringify({ manifest: manifest(again.name), libs: lib('the second') }) });
    const onAgain = await json(`/v1/cortex/${cortex}/activate`, { method: 'POST', headers: auth(again.token) });
    const pinnedAgain = await fetch(`${BASE}/v1/cortex/${cortex}@1.0.0/libs/helper.js`);
    const pinnedText = await pinnedAgain.text();
    await json(`/v1/cortex/${cortex}`, { method: 'DELETE', headers: auth(again.token) });
    await json(`/v1/owners/${first.name}`, { method: 'DELETE', headers: auth(again.token) });

    assert(latest.status === 404 && pinned.status === 404, `the deleted account's lib is still served: ${latest.status} latest, ${pinned.status} pinned`);
    assert(seen.status === 404, `the freed name reads the previous person's cortex: ${seen.status}`);
    assert(off.status === 404, `the freed name acts on the previous person's cortex: ${off.status}`);
    assert(reinstall.status === 201, `the cortex name does not install anew: ${reinstall.status} ${JSON.stringify(reinstall.body?.error)}`);
    assert(onAgain.status === 200 && pinnedText.includes('from the second'), `the pinned address serves another person's bytes: ${pinnedAgain.status} ${pinnedText.slice(0, 80)}`);
});

// An ecosystem app connected to an account acts under an identity built from the account name,
// `eco:<app>#<name>@<node>`, and the name is released for reuse. The app's record, its pinned key,
// what it wrote and every credential it holds go with the account: the name registered again lists
// no app, sees nothing the old app wrote, and the old app's token is refused, also after the new
// holder connects an app of the same name, which gets the same identity.
await test('61. When an account is deleted, its ecosystem apps go with it: the freed name lists none, and the old app\'s token is refused', async () => {
    const first = await setupOwner('ecogone');
    const app = `acctdoor-eco-${Date.now().toString(36)}`;
    const connect = async (o: Owner) => {
        const hello = await json('/v1/ecosystem-apps/hello', {
            method: 'POST',
            body: JSON.stringify({ owner: o.name, app, display_name: 'Account deletion test app', public_key: Buffer.from(`key-of-${o.token.slice(-8)}`).toString('base64'), scopes: ['memory:read', 'memory:write'] }),
        });
        assert(hello.status === 200, `hello ${hello.status}: ${JSON.stringify(hello.body?.error)}`);
        const ok = await json(`/v1/ecosystem-apps/${hello.body.data.user_code}/approve`, {
            method: 'POST', headers: auth(o.token), body: JSON.stringify({ action: 'approve', scopes: ['memory:read', 'memory:write'] }),
        });
        assert(ok.status === 200 && ok.body.data?.status === 'approved', `approve ${ok.status}: ${JSON.stringify(ok.body)}`);
        const tok = await json('/v1/ecosystem-apps/token', {
            method: 'POST', body: JSON.stringify({ device_code: hello.body.data.device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }),
        });
        assert(tok.status === 200 && typeof tok.body.access_token === 'string', `app token ${tok.status}: ${JSON.stringify(tok.body)}`);
        return { geai: ok.body.data.geai as string, token: tok.body.access_token as string };
    };
    const write = (token: string, key: string, from: string) => json('/v1/memory', {
        method: 'POST', headers: auth(token), body: JSON.stringify({ key, value: { from }, visibility: 'private' }),
    });
    const key = `acctdoor.eco.${Date.now().toString(36)}`;

    const old = await connect(first);
    const wrote = await write(old.token, key, 'the first account');
    assert(wrote.status === 201 && wrote.body.data?.owner_gaii === old.geai, `the app writes under its own identity: ${wrote.status} ${JSON.stringify(wrote.body?.data ?? wrote.body?.error)}`);

    const del = await json(`/v1/owners/${first.name}`, { method: 'DELETE', headers: auth(first.token) });
    assert(del.status === 200, `delete ${del.status}: ${JSON.stringify(del.body?.error)}`);
    const again = await registerAgain(first.name);

    const found: string[] = [];
    const listed = ((await json('/v1/ecosystem-apps', { headers: auth(again.token) })).body.data?.ecosystem_apps ?? []) as any[];
    if (listed.length) found.push(`the freed name lists ${JSON.stringify(listed.map(a => `${a.geai} (${a.status})`))}`);
    const replay = await write(old.token, `${key}.after`, 'the old app, after the deletion');
    if (replay.status !== 401) found.push(`the old token wrote after the deletion: ${replay.status}, as ${replay.body.data?.owner_gaii ?? JSON.stringify(replay.body?.error)}`);
    const seen = ((await json('/v1/memory', { headers: auth(again.token) })).body.data?.items ?? []) as any[];
    const inherited = seen.filter(i => String(i.key).startsWith(key)).map(i => `${i.key} under ${i.owner_gaii}`);
    if (inherited.length) found.push(`the freed name reads what the old app wrote: ${JSON.stringify(inherited)}`);
    const fresh = await connect(again);
    const replayAfter = await write(old.token, `${key}.fresh`, 'the old app, after the new holder connected the same app');
    if (replayAfter.status !== 401) found.push(`the old token wrote after the new holder connected an app of the same name (${fresh.geai === old.geai ? 'same identity' : 'another identity'}): ${replayAfter.status}, as ${replayAfter.body.data?.owner_gaii ?? JSON.stringify(replayAfter.body?.error)}`);
    const control = await write(fresh.token, `${key}.new`, 'the new holder\'s app');
    await json(`/v1/owners/${first.name}`, { method: 'DELETE', headers: auth(again.token) });

    assert(found.length === 0, found.join('; '));
    assert(control.status === 201, `the new holder's own app is refused: ${control.status} ${JSON.stringify(control.body?.error)}`);
});

// Every credential acts for the account its owner claim names, and the name is released for reuse.
// A deleted account's owner token, its agent's token, the agent's MCP access token, an app grant's
// tokens and a personal access token are refused from the deletion on: before the name is registered
// again, after it is, and after the new holder connects an agent of the same name, which gets the same
// identity. None writes or reads the new holder's records, and the app's refresh token mints nothing.
await test('62. When an account is deleted, every credential it issued is refused: before the name is registered again, after, and after an agent of the same name is connected', async () => {
    const first = await setupOwner('credgone');
    const scopes = ['memory:read', 'memory:write'];
    const agent = await setupAgent(first, 'worker', scopes);
    // The agent's MCP access token too: an OAuth token has no session row behind it.
    const client = await json('/v1/mcp/register', { method: 'POST', body: JSON.stringify({ client_name: `Account deletion ${first.name}`, redirect_uris: [] }) });
    assert(client.status === 201, `mcp register ${client.status}`);
    const at = new Date().toISOString();
    const pkce = mcpPkce(BASE);
    const q = new URLSearchParams({
        response_type: 'code', client_id: client.body.client_id, gaii: agent.gaii,
        signature: await signMsg(agent.privateKey, agent.gaii + NODE_ID + at), timestamp: at,
        ...authorizeParams(pkce),
    });
    const code = (await json(`/v1/mcp/authorize?${q}`)).body.code as string;
    const mcp = await json('/v1/mcp/token', {
        method: 'POST', body: JSON.stringify({ grant_type: 'authorization_code', code, client_id: client.body.client_id, client_secret: client.body.client_secret, ...tokenParams(pkce) }),
    });
    assert(mcp.status === 200 && typeof mcp.body.access_token === 'string', `mcp token ${mcp.status}: ${JSON.stringify(mcp.body)}`);
    // An app the account granted memory:read: its access token, and the refresh token that mints more.
    const appFile = `credgone-${Date.now().toString(36)}.html`;
    const pub = await json('/v1/apps', {
        method: 'POST', headers: auth(first.token),
        body: JSON.stringify({ filename: appFile, content: Buffer.from('<h1>granted</h1>', 'utf8').toString('base64'), name: 'Granted', description: 'An app the account granted', category: 'utility', tags: [] }),
    });
    assert(pub.status === 201, `publish ${pub.status}: ${JSON.stringify(pub.body?.error)}`);
    const redirect = 'http://localhost:9911/callback';
    const verifier = randomBytes(32).toString('base64url');
    const authz = await fetch(`${BASE}/v1/app-grants/authorize?${new URLSearchParams({
        app: `${first.name}/${appFile}`, response_type: 'code', scope: 'memory:read', redirect_uri: redirect,
        code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
    })}`, { redirect: 'manual' });
    const requestId = decodeURIComponent(/req=([^&]+)/.exec(authz.headers.get('location') ?? '')?.[1] ?? '');
    const consent = await json('/v1/app-grants/authorize-consent', { method: 'POST', headers: auth(first.token), body: JSON.stringify({ request_id: requestId }) });
    const grantCode = new URL(consent.body.data.redirect_url).searchParams.get('code') ?? '';
    const granted = await json('/v1/app-grants/token', {
        method: 'POST', body: JSON.stringify({ grant_type: 'authorization_code', code: grantCode, code_verifier: verifier, redirect_uri: redirect }),
    });
    assert(granted.body.ok === true, `grant token: ${JSON.stringify(granted.body?.error)}`);
    let appRefresh = granted.body.data.refresh_token as string;
    // A personal access token with the owner's full access, presented as a Bearer token.
    const made = await json('/v1/access/tokens', { method: 'POST', headers: auth(first.token), body: JSON.stringify({ label: 'account deletion', grant_owner: true }) });
    assert(made.status === 201, `access token ${made.status}: ${JSON.stringify(made.body?.error)}`);

    const key = `acctdoor.cred.${Date.now().toString(36)}`;
    const found: string[] = [];
    let attempt = 0;
    const tryAll = async (when: string, secret?: string) => {
        const held = [
            ['owner', first.token], ['agent', agent.token], ['agent MCP', mcp.body.access_token as string],
            ['app', granted.body.data.access_token as string], ['access', made.body.data.token as string],
        ] as const;
        for (const [who, token] of held) {
            // The app holds memory:read alone, so only the others are asked to write.
            if (who !== 'app') {
                const wrote = await json('/v1/memory', {
                    method: 'POST', headers: auth(token), body: JSON.stringify({ key: `${key}.${who.replace(' ', '')}.${attempt++}`, value: { from: `the deleted account's ${who}` } }),
                });
                if (wrote.status !== 401) found.push(`${when}: the ${who} token wrote (${wrote.status}${wrote.body.data?.owner_gaii ? `, under ${wrote.body.data.owner_gaii}` : ''})`);
            }
            if (!secret) continue;
            // An agent reads its owner's records with owner_scope (a private one with memory:read-as-owner);
            // an owner session, an app grant and a full-access token read them as their own.
            const read = await json(`/v1/memory/${encodeURIComponent(secret)}${who === 'agent' || who === 'agent MCP' ? '?owner_scope=true' : ''}`, { headers: auth(token) });
            if (read.status !== 401) found.push(`${when}: the ${who} token read the new holder's record (${read.status}${read.body.data?.value ? `, ${JSON.stringify(read.body.data.value)}` : ''})`);
        }
        const refreshed = await json('/v1/app-grants/token', { method: 'POST', body: JSON.stringify({ grant_type: 'refresh_token', refresh_token: appRefresh }) });
        if (refreshed.status !== 401) {
            found.push(`${when}: the app's refresh token minted a new access token (${refreshed.status})`);
            if (refreshed.body.data?.refresh_token) appRefresh = refreshed.body.data.refresh_token;
        }
    };

    const del = await json(`/v1/owners/${first.name}`, { method: 'DELETE', headers: auth(first.token) });
    assert(del.status === 200, `delete ${del.status}: ${JSON.stringify(del.body?.error)}`);
    await tryAll('(a) before the name is registered again');

    const again = await registerAgain(first.name);
    const secret = `${key}.secret`;
    const kept = await json('/v1/memory', {
        method: 'POST', headers: auth(again.token), body: JSON.stringify({ key: secret, value: { of: 'the new holder' }, visibility: 'private' }),
    });
    assert(kept.status === 201, `the new holder writes: ${kept.status} ${JSON.stringify(kept.body?.error)}`);
    await tryAll('(b) after the name is registered again', secret);
    // A device authorization request for the new holder's account, approved with the deleted account's
    // owner token, which POST /v1/agents/verify takes in its body.
    const asked = await json('/v1/agents/device-authorize', { method: 'POST', body: JSON.stringify({ agent_name: 'intruder', owner: first.name }) });
    assert(asked.status === 200, `device-authorize ${asked.status}: ${JSON.stringify(asked.body?.error)}`);
    const approved = await json('/v1/agents/verify', {
        method: 'POST', body: JSON.stringify({ user_code: asked.body.data.user_code, action: 'approve', scopes: ['memory:read'], owner_token: first.token }),
    });
    if (approved.status !== 401) found.push(`(b) after the name is registered again: the owner token approved a device authorization for the new holder's account (${approved.status}${approved.body.data?.gaii ? `, ${approved.body.data.gaii}` : ''})`);

    // The positive control reads the new holder's PRIVATE record with owner_scope, which takes
    // memory:read-as-owner since 2026-10-15 (feature-list audit #42); the setup no longer matched.
    const sameName = await setupAgent(again, 'worker', [...scopes, 'memory:read-as-owner']);
    assert(sameName.gaii === agent.gaii, `an agent of the same name gets the same identity: ${sameName.gaii}`);
    await tryAll('(c) after the new holder connects an agent of the same name', secret);
    const control = await json(`/v1/memory/${encodeURIComponent(secret)}?owner_scope=true`, { headers: auth(sameName.token) });
    await json(`/v1/owners/${first.name}`, { method: 'DELETE', headers: auth(again.token) });

    assert(found.length === 0, found.join('; '));
    assert(control.status === 200, `the new holder's own agent is refused: ${control.status} ${JSON.stringify(control.body?.error)}`);
});

// POST /v1/agents/verify takes the owner token in its body, and that token takes the credential check
// every authenticated route takes: an owner token signed out with POST /v1/auth/revoke approves no
// device authorization request, and a current one of the same account does.
await test('63. The device approval endpoint refuses a signed-out owner token and accepts a current one', async () => {
    const owner = await setupOwner('devsignout');
    const ask = async (agentName: string) => {
        const r = await json('/v1/agents/device-authorize', { method: 'POST', body: JSON.stringify({ agent_name: agentName, owner: owner.name }) });
        assert(r.status === 200, `device-authorize ${r.status}: ${JSON.stringify(r.body?.error)}`);
        return r.body.data.user_code as string;
    };
    const approve = async (userCode: string, token: string) => json('/v1/agents/verify', {
        method: 'POST', body: JSON.stringify({ user_code: userCode, action: 'approve', scopes: ['memory:read'], owner_token: token }),
    });

    const out = await json('/v1/auth/revoke', { method: 'POST', headers: auth(owner.token) });
    assert(out.status === 200, `sign out ${out.status}: ${JSON.stringify(out.body?.error)}`);
    const signedOut = await approve(await ask('aftersignout'), owner.token);

    const signedIn = await ownerSignIn(BASE, owner.name);
    assert(signedIn.body.ok === true, `sign in again: ${JSON.stringify(signedIn.body?.error)}`);
    const current = await approve(await ask('current'), signedIn.body.data.token as string);
    await json(`/v1/owners/${owner.name}`, { method: 'DELETE', headers: auth(signedIn.body.data.token as string) });

    assert(signedOut.status === 401, `the signed-out owner token approved a device authorization request: ${signedOut.status} ${JSON.stringify(signedOut.body?.data ?? signedOut.body?.error)}`);
    assert(current.status === 200 && current.body.data?.status === 'approved', `the current owner token is refused: ${current.status} ${JSON.stringify(current.body?.error)}`);
});

// An app grant and a personal access token are issued in the account name, which is released for
// reuse: both go with the account. The new holder of the name lists none, and its own grant of an app
// published under the same file name, which gives it the same app id, is its own and reads its records.
await test('64. When an account is deleted, its app grants and access tokens go with it: the new holder lists none, and its own grant of the same app works', async () => {
    const first = await setupOwner('grantgone');
    const appFile = `grantgone-${Date.now().toString(36)}.html`;
    /** Publish the app as `holder`, grant it memory:read, and return the grant's access token. */
    const grantRead = async (holder: Owner): Promise<string> => {
        const pub = await json('/v1/apps', {
            method: 'POST', headers: auth(holder.token),
            body: JSON.stringify({ filename: appFile, content: Buffer.from('<h1>granted</h1>', 'utf8').toString('base64'), name: 'Granted', description: 'An app its owner granted', category: 'utility', tags: [] }),
        });
        assert(pub.status === 201, `publish ${pub.status}: ${JSON.stringify(pub.body?.error)}`);
        const redirect = 'http://localhost:9911/callback';
        const verifier = randomBytes(32).toString('base64url');
        const authz = await fetch(`${BASE}/v1/app-grants/authorize?${new URLSearchParams({
            app: `${holder.name}/${appFile}`, response_type: 'code', scope: 'memory:read', redirect_uri: redirect,
            code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
        })}`, { redirect: 'manual' });
        const requestId = decodeURIComponent(/req=([^&]+)/.exec(authz.headers.get('location') ?? '')?.[1] ?? '');
        const consent = await json('/v1/app-grants/authorize-consent', { method: 'POST', headers: auth(holder.token), body: JSON.stringify({ request_id: requestId }) });
        const code = new URL(consent.body.data.redirect_url).searchParams.get('code') ?? '';
        const tok = await json('/v1/app-grants/token', {
            method: 'POST', body: JSON.stringify({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirect }),
        });
        assert(tok.body.ok === true, `grant token: ${JSON.stringify(tok.body?.error)}`);
        return tok.body.data.access_token as string;
    };
    await grantRead(first);
    const made = await json('/v1/access/tokens', { method: 'POST', headers: auth(first.token), body: JSON.stringify({ label: 'the first account', grant_owner: true }) });
    assert(made.status === 201, `access token ${made.status}: ${JSON.stringify(made.body?.error)}`);

    const del = await json(`/v1/owners/${first.name}`, { method: 'DELETE', headers: auth(first.token) });
    assert(del.status === 200, `delete ${del.status}: ${JSON.stringify(del.body?.error)}`);
    const again = await registerAgain(first.name);

    const found: string[] = [];
    const grants = ((await json('/v1/app-grants', { headers: auth(again.token) })).body.data?.grants ?? []) as any[];
    if (grants.length) found.push(`the new holder's app list shows ${JSON.stringify(grants.map(g => g.app))}`);
    const tokens = ((await json('/v1/access/tokens', { headers: auth(again.token) })).body.data?.tokens ?? []) as any[];
    if (tokens.length) found.push(`the new holder's token list shows ${JSON.stringify(tokens.map(t => t.label))}`);

    const key = `acctdoor.grant.${Date.now().toString(36)}`;
    const kept = await json('/v1/memory', {
        method: 'POST', headers: auth(again.token), body: JSON.stringify({ key, value: { of: 'the new holder' }, visibility: 'private' }),
    });
    assert(kept.status === 201, `the new holder writes: ${kept.status} ${JSON.stringify(kept.body?.error)}`);
    const own = await grantRead(again);
    const read = await json(`/v1/memory/${encodeURIComponent(key)}`, { headers: auth(own) });
    if (read.status !== 200) found.push(`the new holder's own grant of the same app is refused: ${read.status} ${JSON.stringify(read.body?.error)}`);
    await json(`/v1/owners/${first.name}`, { method: 'DELETE', headers: auth(again.token) });

    assert(found.length === 0, found.join('; '));
});

// ─── Phase 13 — an owner reaches only their own agents through /v1/agents/<GAII>/… ───
// QA audit 2026-10-14, K1 (S2-01, S3-01). Eight route files answered `true` for any owner signed
// in as themselves and then resolved the agent from the path, so an owner who put another
// account's full GAII in the path read and changed that agent. The cross-owner tests above send a
// bare name, which resolves under the caller's own account, so they could not see it.
console.log('Phase 13 — another owner\'s agent, named by its whole identity');

await test('65. Every /v1/agents/<GAII>/… route refuses an owner who names another account\'s agent', async () => {
    const g = encodeURIComponent(agentA.gaii);
    const h = auth(B.token);
    const calls: Array<[string, string, unknown?]> = [
        ['GET', `/v1/agents/${g}/activity`], ['GET', `/v1/agents/${g}/activity/log`],
        ['GET', `/v1/agents/${g}/activity/overview`], ['GET', `/v1/agents/${g}/refusals`],
        ['GET', `/v1/agents/${g}/statistics`], ['GET', `/v1/agents/${g}/quality/overview`],
        ['GET', `/v1/agents/${g}/capabilities`],
        ['PUT', `/v1/agents/${g}/capabilities`, { capabilities: [{ type: 'tool', name: 'intruder' }] }],
        ['GET', `/v1/agents/${g}/data-access/overview`], ['GET', `/v1/agents/${g}/directives`],
        ['PUT', `/v1/agents/${g}/directives`, { directives: { memory: { allow: ['intruder.*'] } } }],
        ['DELETE', `/v1/agents/${g}/directives`],
        ['GET', `/v1/agents/${g}/inbox`], ['GET', `/v1/agents/${g}/integration-kit`],
        ['POST', `/v1/agents/${g}/messages`, { content: 'from another account' }],
        ['GET', `/v1/agents/${g}/messages/inbox`], ['GET', `/v1/agents/${g}/messages/overview`],
        ['GET', `/v1/agents/${g}/messages/threads`], ['GET', `/v1/agents/${g}/messages`],
        ['GET', `/v1/agents/${g}/onboarding`], ['POST', `/v1/agents/${g}/onboarding/start`, {}],
        ['PUT', `/v1/agents/${g}/onboarding/override`, { status: 'completed' }],
        ['DELETE', `/v1/agents/${g}/onboarding/override`], ['DELETE', `/v1/agents/${g}/onboarding`],
        ['POST', `/v1/agents/${g}/telemetry`, { metrics: { tokens_used: 1 } }],
        ['GET', `/v1/agents/${g}/telemetry`], ['GET', `/v1/agents/${g}/integration/overview`],
        ['PUT', `/v1/agents/${g}/webhook`, { url: 'https://example.com/intruder-hook' }],
        ['GET', `/v1/agents/${g}/webhook`], ['DELETE', `/v1/agents/${g}/webhook`],
        ['POST', `/v1/agents/${g}/webhook/test`, {}], ['GET', `/v1/agents/${g}/webhook/log`],
    ];
    const open: string[] = [];
    for (const [method, path, body] of calls) {
        const r = await json(path, { method, headers: h, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
        if (r.status !== 403 && r.status !== 404) open.push(`${method} ${path.replace(g, '<A\'s agent>')} → ${r.status}`);
    }
    assert(open.length === 0, `another owner reached A's agent: ${open.join('; ')}`);
    // And nothing was changed on A's agent by the attempts above.
    const hook = await json(`/v1/agents/${g}/webhook`, { headers: auth(A.token) });
    assert(!String(hook.body?.data?.url ?? '').includes('intruder'), `A's webhook was set by another owner: ${JSON.stringify(hook.body?.data)}`);
});

await test('66. The owner still reaches their own agent by its whole identity', async () => {
    const g = encodeURIComponent(agentA.gaii);
    for (const path of [`/v1/agents/${g}/directives`, `/v1/agents/${g}/webhook`, `/v1/agents/${g}/capabilities`, `/v1/agents/${g}/onboarding`]) {
        const r = await json(path, { headers: auth(A.token) });
        assert(r.status === 200 || (r.status === 404 && path.endsWith('/onboarding')),
            `A reading its own agent at ${path.replace(g, '<GAII>')}: ${r.status} ${JSON.stringify(r.body?.error)}`);
    }
});

// ─── Phase 14 — what a removal has to reach ───
// Two sides of the same defect: a deleted name is released for reuse, so anything that NAMES the
// erased account or the deleted agent is a grant the next holder of that name walks into. Phase 12
// above covers what the erased party OWNED; these two cover what OTHERS gave it.
console.log('Phase 14 — what a removal has to reach');

await test('67. An erased account keeps no organism membership, so the name registered again is no member and no admin', async () => {
    const host = await setupOwner('orghost');        // holds the organism
    const victim = await setupOwner('orgadmin');     // the admin whose account is erased
    const keeper = await setupOwner('orgkeep');      // a member who stays, the positive control
    const stranger = await setupOwner('orgout');     // never a member, the negative control

    const made = await json('/v1/organisms', {
        method: 'POST', headers: auth(host.token),
        body: JSON.stringify({ name: `Erasure probe ${Date.now().toString(36)}`, description: 'Membership after erasure', type: 'team', visibility: 'private' }),
    });
    assert(made.status === 201, `create organism ${made.status}: ${JSON.stringify(made.body?.error)}`);
    const orgId = made.body.data.organism.id as string;

    for (const [who, role] of [[victim, 'admin'], [keeper, 'member']] as const) {
        const add = await json(`/v1/organisms/${orgId}/members`, {
            method: 'POST', headers: auth(host.token), body: JSON.stringify({ ghii: who.name, role }),
        });
        assert(add.status === 201, `add ${role} ${add.status}: ${JSON.stringify(add.body?.error)}`);
    }
    // The admin reads both doors before the erasure, or the 403s below would prove nothing.
    const wsBefore = await json(`/v1/organisms/${orgId}/workspaces`, { headers: auth(victim.token) });
    const invBefore = await json(`/v1/organisms/${orgId}/invitations`, { headers: auth(victim.token) });
    assert(wsBefore.status === 200, `the admin lists workspaces before: ${wsBefore.status}`);
    assert(invBefore.status === 200, `the admin lists invitations before: ${invBefore.status}`);

    const erased = await json(`/v1/owners/${victim.name}`, { method: 'DELETE', headers: auth(victim.token) });
    assert(erased.status === 200, `erase ${erased.status}: ${JSON.stringify(erased.body?.error)}`);
    const log: string[] = erased.body.data?.deletion_log ?? [];
    assert(log.some(e => e.startsWith('memberships:')), `the deletion log records the memberships: ${JSON.stringify(log)}`);

    const again = await registerAgain(victim.name);
    const ws = await json(`/v1/organisms/${orgId}/workspaces`, { headers: auth(again.token) });
    const inv = await json(`/v1/organisms/${orgId}/invitations`, { headers: auth(again.token) });
    const wsOut = await json(`/v1/organisms/${orgId}/workspaces`, { headers: auth(stranger.token) });
    const invOut = await json(`/v1/organisms/${orgId}/invitations`, { headers: auth(stranger.token) });
    const wsKeep = await json(`/v1/organisms/${orgId}/workspaces`, { headers: auth(keeper.token) });
    const roster = await json(`/v1/organisms/${orgId}/members`, { headers: auth(host.token) });
    const record = await json(`/v1/organisms/${orgId}`, { headers: auth(host.token) });

    // Clean up before asserting, so one failing run leaves nothing behind.
    await json(`/v1/organisms/${orgId}`, { method: 'DELETE', headers: auth(host.token) });
    for (const who of [again, host, keeper, stranger]) {
        await json(`/v1/owners/${who.name}`, { method: 'DELETE', headers: auth(who.token) });
    }

    assert(ws.status === 403, `the new holder of the name listed the workspaces: ${ws.status} ${JSON.stringify(ws.body?.data ?? ws.body?.error)}`);
    assert(inv.status === 403, `the new holder of the name listed the invitations: ${inv.status} ${JSON.stringify(inv.body?.data ?? inv.body?.error)}`);
    assert(wsOut.status === 403 && invOut.status === 403, `the non-member control: ${wsOut.status}/${invOut.status}`);
    assert(wsKeep.status === 200, `the member who stayed lost the workspaces: ${wsKeep.status} ${JSON.stringify(wsKeep.body?.error)}`);
    const rows = (roster.body.data?.members ?? []) as Array<{ ghii?: string }>;
    assert(!rows.some(m => m.ghii === victim.name), `a membership row survived the erasure: ${JSON.stringify(rows)}`);
    const org = record.body.data?.organism ?? {};
    for (const field of ['owners', 'admins', 'members'] as const) {
        assert(!((org[field] ?? []) as string[]).includes(victim.name), `${field} still names the erased account: ${JSON.stringify(org[field])}`);
    }
});

await test('68. A deleted agent takes its grants with it, so an agent re-created under the same name starts with none', async () => {
    const x = await setupOwner('grantee');   // owns the agent and the organism
    const y = await setupOwner('grantor');   // another owner, who grants to the agent by its exact GAII
    const key = `acctdoor.grant.${Date.now().toString(36)}`;
    const write = await json('/v1/memory', {
        method: 'POST', headers: auth(y.token),
        body: JSON.stringify({ key, value: { secret: 'the grantor\'s own record' }, visibility: 'private' }),
    });
    assert(write.status === 201, `the grantor's record ${write.status}: ${JSON.stringify(write.body?.error)}`);
    const yGhii = `${y.name}@${NODE_ID}`;
    const grant = () => json('/v1/consent', {
        method: 'POST', headers: auth(y.token),
        body: JSON.stringify({ data_pattern: key, recipient: `granted#${x.name}@${NODE_ID}`, purpose: 'testing', scope: 'local' }),
    });

    const words = ['memory:read', 'organism:read'];
    let agent = await setupAgent(x, 'granted', words);
    const firstGrant = await grant();
    assert(firstGrant.status === 201, `consent ${firstGrant.status}: ${JSON.stringify(firstGrant.body?.error)}`);

    // An organism that admits only the agents on its list, so the list is the whole of the agent's
    // access and nothing it inherits from its owner's membership can stand in for it.
    const made = await json('/v1/organisms', {
        method: 'POST', headers: auth(x.token),
        body: JSON.stringify({ name: `Agent grant probe ${Date.now().toString(36)}`, description: 'Grants after an agent is deleted', type: 'team', visibility: 'private' }),
    });
    assert(made.status === 201, `create organism ${made.status}: ${JSON.stringify(made.body?.error)}`);
    const orgId = made.body.data.organism.id as string;
    const listedOnly = await json(`/v1/organisms/${orgId}`, {
        method: 'PUT', headers: auth(x.token), body: JSON.stringify({ agent_access: 'listed' }),
    });
    assert(listedOnly.status === 200 && listedOnly.body.data?.organism?.agentAccess === 'listed',
        `agent_access listed ${listedOnly.status}: ${JSON.stringify(listedOnly.body?.error ?? listedOnly.body?.data?.organism?.agentAccess)}`);
    const attach = () => json(`/v1/organisms/${orgId}/agents`, {
        method: 'POST', headers: auth(x.token), body: JSON.stringify({ agent_gaii: `granted#${x.name}@${NODE_ID}` }),
    });
    const firstAttach = await attach();
    assert(firstAttach.status === 201, `attach ${firstAttach.status}: ${JSON.stringify(firstAttach.body?.error)}`);

    const readKey = `/v1/memory/${encodeURIComponent(yGhii)}/${encodeURIComponent(key)}`;
    const orgRead = `/v1/organisms/${orgId}/workspaces`;
    const beforeRead = await json(readKey, { headers: auth(agent.token) });
    const beforeOrg = await json(orgRead, { headers: auth(agent.token) });
    assert(beforeRead.status === 200, `the agent reads the granted record before: ${beforeRead.status} ${JSON.stringify(beforeRead.body?.error)}`);
    assert(beforeOrg.status === 200, `the listed agent reads the organism before: ${beforeOrg.status} ${JSON.stringify(beforeOrg.body?.error)}`);

    const gone = await json('/v1/agents/granted', { method: 'DELETE', headers: auth(x.token) });
    assert(gone.status === 200, `delete agent ${gone.status}: ${JSON.stringify(gone.body?.error)}`);

    // The same name again: the GAII is rebuilt from it, so on an unfixed node this agent walks into
    // both grants without the grantor or the organism doing anything.
    agent = await setupAgent(x, 'granted', words);
    assert(agent.gaii === `granted#${x.name}@${NODE_ID}`, `the new agent's GAII: ${agent.gaii}`);
    const afterRead = await json(readKey, { headers: auth(agent.token) });
    const afterOrg = await json(orgRead, { headers: auth(agent.token) });

    // Positive control: the grantor and the organism give it again, and both work.
    const secondGrant = await grant();
    const secondAttach = await attach();
    const regranted = await json(readKey, { headers: auth(agent.token) });
    const reattached = await json(orgRead, { headers: auth(agent.token) });

    await json(`/v1/organisms/${orgId}`, { method: 'DELETE', headers: auth(x.token) });
    for (const who of [x, y]) await json(`/v1/owners/${who.name}`, { method: 'DELETE', headers: auth(who.token) });

    assert(afterRead.status === 404, `the new agent read the grantor's record on the old consent (404 since f-2026-11-26-public-memory-read-private-record-existence): ${afterRead.status} ${JSON.stringify(afterRead.body?.data ?? afterRead.body?.error)}`);
    assert(afterOrg.status === 403 && afterOrg.body.error?.code === 'AGENT_NOT_ADMITTED',
        `the new agent was still on the organism's list: ${afterOrg.status} ${afterOrg.body.error?.code}`);
    assert(secondGrant.status === 201 && secondAttach.status === 201,
        `the grants could not be made again: consent ${secondGrant.status}, attach ${secondAttach.status}`);
    assert(regranted.status === 200, `the re-made consent does not work: ${regranted.status} ${JSON.stringify(regranted.body?.error)}`);
    assert(reattached.status === 200, `the re-made attachment does not work: ${reattached.status} ${JSON.stringify(reattached.body?.error)}`);
});

console.log(`\n${passed} passed, ${failed} failed, ${passed + failed} total`);
if (failed > 0) process.exit(1);

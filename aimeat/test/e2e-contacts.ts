/**
 * @file e2e-contacts.ts
 * @description E2E for the CONTACTS (address book) API: merged list (saved rows ∪ DM peers with
 *   display names), proactive save (origin 'saved'), gate-safe delete (removing a messaged
 *   contact never resets the DM first-contact gate), blocked-row handling, the q filter,
 *   cross-owner isolation, and exact-match email resolve (found / not-found / invalid / unauth).
 * @version-history
 *   2026-12-14 — 45, 46: a contact invitation is accepted to its end (Rule 2b, stub scan round 2 B1): the
 *     link makes the account and works once, the address is confirmed in the new session, and the
 *     inviter's card for the address reads back as that account, on REST and over aimeat_contact_invite.
 *   2026-10-31 — 44: removing a blocked person who has a card is refused before the card is removed;
 *     after the block is lifted the card is there and the removal goes through (secaudit 2026-10-31 inv-15).
 *   2026-10-17 — 29, 33, 39: messages:read, messages:send and contacts:read are one-press, so the tool
 *     stays listed for an agent without the word (permission ask, mcp/permission-ask-gate.ts) and the
 *     call is asserted as SCOPE_DENIED with the allow address instead of "not offered".
 *   2026-10-16 — A tool the session was not offered answers SCOPE_DENIED with the word it needs (QA audit E5-04);
 *     the not-offered assertions read that answer as well as the SDK's "not found".
 *   2026-10-15 — Tests 41–43: an agent holding messages:send saves and removes a contact on REST in its
 *     owner's book, without the word it is refused, and another owner's agent removes nothing of H's
 *     (feature-list audit #127).
 *   v1.8.1 — 2026-10-06 — The code-key accounts get their address verified by helpers/verified-email.ts:
 *     a key's account starts unverified (secaudit 2026-10 follow-up, A1).
 *   v1.8.0 — 2026-10-01 — Tests 34–40: contacts:read (the developer's ruling of 2026-10-01). An app of
 *     the owner's own and an agent holding the word read the owner's book on GET /v1/contacts, the
 *     agent over aimeat_contact_list too, with the conversation columns empty unless the caller may
 *     read the owner's mailbox; without the word 403 SCOPE_DENIED; the app's writes are refused;
 *     another owner's agent reads its own owner's book only.
 *   v1.7.0 — 2026-09-26 — Test 33: an agent holding messages:send invites on POST /v1/contacts/invite
 *     as over the tool, in its owner's name and on its owner's allowance; an agent without the word
 *     is refused on both doors (the developer's ruling of 2026-09-26: enable safely).
 *   v1.6.0 — 2026-09-26 — Test 32: an invitation draws on the same per-account allowance, on REST and
 *     over aimeat_contact_invite, and past it both refuse RATE_LIMITED (REST with Retry-After);
 *     another account is not slowed (secaudit 2026-09, A5-2).
 *   v1.5.0 — 2026-09-25 — Test 31: saving a person by email draws on the same per-account allowance
 *     as the lookup, on REST and over MCP, and another account is not slowed.
 *   v1.4.0 — 2026-09-25 — Tests 28–30: an agent holding messages:read looks an address up on the REST
 *     door and the tool and gets the owner's answer; an agent without the word is refused on both;
 *     one account has 20 lookups in 10 minutes, the owner and its agents together, and another
 *     account is not slowed. Test 28 asserted the refusal the developer ruled against on 2026-09-25.
 *   v1.3.0 — 2026-09-24 — Test 28 (security audit A5-2): the email lookup over MCP answers an agent
 *     the way POST /v1/contacts/resolve does, refused, where it used to answer any agent holding
 *     messages:read with no owner gate and no limit.
 *   v1.2.0 — 2026-08-30 — The Contacts page in the poster face: the last message on a row, nobody
 *     their own contact, ?include=together and GET /:id/together, POST /invite with its refusals
 *     and its public read, ?include=invites scoped to the inviter, the chat prompt (tests 22–27).
 *   v1.1.0 — 2026-08-17 — TARGET-063: saved PEOPLE (name + email, no account here), the
 *     shape and existence checks that close "any string with an @ is a contact", promotion on
 *     a verified email, card edits, and the cross-owner refusals for both new verbs.
 *   v1.0.0 — 2026-07-16 — Initial.
 */
// Run: cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=contacts

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';
const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';

let passed = 0, failed = 0;
async function test(name: string, fn: () => Promise<void>) {
    try { await fn(); passed++; console.log(`  ✅ ${name}`); }
    catch (err: any) { failed++; console.error(`  ❌ ${name}: ${err.message}`); }
}
function assert(cond: boolean, msg: string) { if (!cond) throw new Error(msg); }
/** A call refused in front of the tool's handler with the address where the person allows it (permission ask, 2026-10-17). */
const refusedWithAllow = (text: string) => text.startsWith('SCOPE_DENIED') && text.includes('/v1/allow?');

async function json(path: string, opts: RequestInit = {}) {
    const res = await fetch(`${BASE}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', ...opts.headers } });
    const ct = res.headers.get('content-type') ?? '';
    const body = ct.includes('json') ? await res.json() as any : { _raw: await res.text() };
    return { status: res.status, body };
}

import * as ed from '@noble/ed25519';
import { createHash, randomBytes } from 'node:crypto';
import { authorizeParams, mcpPkce, tokenParams } from './helpers/mcp-oauth-pkce.js';
import { markEmailVerified, seedEmailVerification } from './helpers/verified-email.js';
import { ownerSignIn } from './helpers/owner-login.js';
ed.hashes.sha512 = (m: Uint8Array) => new Uint8Array(createHash('sha512').update(m).digest());
async function sign(privB64: string, msg: string): Promise<string> {
    return Buffer.from(await ed.signAsync(new TextEncoder().encode(msg), Buffer.from(privB64, 'base64'))).toString('base64');
}

async function setupOwner(label: string) {
    const name = `contx${label}${Date.now()}`;
    let reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: name, display_name: `Contact ${label.toUpperCase()}`, password: 'ContX1234' }) });
    for (let i = 0; reg.status === 429 && i < 8; i++) {
        await new Promise(r => setTimeout(r, 1500));
        reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: name, display_name: `Contact ${label.toUpperCase()}`, password: 'ContX1234' }) });
    }
    assert(reg.status === 201, `ghii ${reg.status}`);
    const tok = await ownerSignIn(BASE, name, 'ContX1234');
    return { name, ghii: `${name}@${NODE_ID}`, token: tok.body.data.token as string };
}
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const contactsOf = async (token: string, qs = '') => {
    const r = await json(`/v1/contacts${qs}`, { headers: auth(token) });
    assert(r.status === 200, `contacts ${r.status}: ${JSON.stringify(r.body.error)}`);
    return r.body.data.contacts as any[];
};

console.log('\n=== AIMEAT Contacts (Address Book) E2E ===\n');

let A: Awaited<ReturnType<typeof setupOwner>>;   // saves B, resolves emails
let B: Awaited<ReturnType<typeof setupOwner>>;   // saved by A; messages C
let C: Awaited<ReturnType<typeof setupOwner>>;   // receives B's DM (gate row), blocks later

await test('Setup owners A + B + C', async () => {
    // The first owner on a fresh node becomes the OPERATOR, and the operator welcomes every new
    // account by message — which gives them a contact row with everyone. A used to be that first
    // owner, so "A's address book" started out holding B and C for reasons this suite is not
    // about. A throwaway owner takes the role, leaving A, B and C as ordinary strangers.
    await setupOwner('op');
    A = await setupOwner('a'); B = await setupOwner('b'); C = await setupOwner('c');
});

// ── Proactive save ──

await test('1. A saves B by bare name → origin saved, state accepted, display name resolved', async () => {
    const r = await json('/v1/contacts', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ contact_id: B.name }) });
    assert(r.status === 201, `save ${r.status}: ${JSON.stringify(r.body.error)}`);
    assert(r.body.data.contact.origin === 'saved' && r.body.data.contact.state === 'accepted', `row: ${JSON.stringify(r.body.data.contact)}`);
    const list = await contactsOf(A.token);
    const row = list.find(c => c.contact_id === B.ghii);
    assert(!!row, `B in A's list: ${JSON.stringify(list.map(c => c.contact_id))}`);
    assert(row.kind === 'ghii' && row.origin === 'saved' && row.has_messages === false, `row shape: ${JSON.stringify(row)}`);
    assert(row.display_name === 'Contact B', `display name resolved at read time, got ${row.display_name}`);
});

await test('2. Saving yourself → 400; saving an unknown local owner → 404', async () => {
    const self = await json('/v1/contacts', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ contact_id: A.name }) });
    assert(self.status === 400, `self expected 400, got ${self.status}`);
    const nope = await json('/v1/contacts', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ contact_id: `no-such-${Date.now()}` }) });
    assert(nope.status === 404 && nope.body.error?.code === 'OWNER_NOT_FOUND', `expected 404 OWNER_NOT_FOUND, got ${nope.status} ${nope.body.error?.code}`);
});

// ── Messaged peers appear (both directions) ──

await test('3. B DMs C → C lists B (gate row, origin message); B lists C (conversation peer)', async () => {
    const dm = await json('/v1/messages', { method: 'POST', headers: auth(B.token), body: JSON.stringify({ to: C.ghii, body: 'hello from B' }) });
    assert(dm.status === 200 || dm.status === 201, `dm ${dm.status}: ${JSON.stringify(dm.body.error)}`);
    const cList = await contactsOf(C.token);
    const bRow = cList.find(c => c.contact_id === B.ghii);
    assert(!!bRow && bRow.origin === 'message' && bRow.has_messages === true, `C sees B via the gate: ${JSON.stringify(bRow)}`);
    const bList = await contactsOf(B.token);
    const cRow = bList.find(c => c.contact_id === C.ghii);
    assert(!!cRow && cRow.has_messages === true, `B sees C via conversations: ${JSON.stringify(cRow)}`);
});

await test('4. Cross-owner isolation: A\'s list never contains C', async () => {
    const list = await contactsOf(A.token);
    assert(!list.some(c => c.contact_id === C.ghii), `A must not see C: ${JSON.stringify(list.map(c => c.contact_id))}`);
});

await test('5. The q filter narrows by name/id', async () => {
    const hit = await contactsOf(A.token, `?q=${encodeURIComponent(B.name.slice(0, 8))}`);
    assert(hit.some(c => c.contact_id === B.ghii), 'prefix q finds B');
    const miss = await contactsOf(A.token, '?q=zzz-no-such-contact');
    assert(miss.length === 0, `nonsense q finds nothing, got ${JSON.stringify(miss)}`);
});

// ── Gate-safe delete ──

await test('6. Deleting a pure saved contact (no messages) removes the row', async () => {
    const r = await json(`/v1/contacts/${encodeURIComponent(B.ghii)}`, { method: 'DELETE', headers: auth(A.token) });
    assert(r.status === 200, `delete ${r.status}: ${JSON.stringify(r.body.error)}`);
    const list = await contactsOf(A.token);
    assert(!list.some(c => c.contact_id === B.ghii), 'B gone from A\'s list');
    const again = await json(`/v1/contacts/${encodeURIComponent(B.ghii)}`, { method: 'DELETE', headers: auth(A.token) });
    assert(again.status === 404, `second delete expected 404, got ${again.status}`);
});

await test('7. Deleting a messaged contact keeps the DM gate (origin flips back to message)', async () => {
    // C saves B (upgrades the gate row to origin 'saved') …
    const save = await json('/v1/contacts', { method: 'POST', headers: auth(C.token), body: JSON.stringify({ contact_id: B.ghii }) });
    assert(save.status === 201 && save.body.data.contact.origin === 'saved', `save ${save.status}`);
    // … then removes it from the address book — the gate row must SURVIVE as origin 'message'.
    const del = await json(`/v1/contacts/${encodeURIComponent(B.ghii)}`, { method: 'DELETE', headers: auth(C.token) });
    assert(del.status === 200, `delete ${del.status}: ${JSON.stringify(del.body.error)}`);
    const list = await contactsOf(C.token);
    const row = list.find(c => c.contact_id === B.ghii);
    assert(!!row && row.origin === 'message' && row.has_messages === true, `gate row survives: ${JSON.stringify(row)}`);
    // The messaging-gate view still knows the pair (state preserved, whatever it was).
    const gate = await json('/v1/messages/contacts', { headers: auth(C.token) });
    assert((gate.body.data.contacts || []).some((c: any) => c.contactId === B.ghii), 'messaging gate row still present');
});

// ── Blocked rows ──

await test('8. A blocked contact is hidden by default, visible via ?state=blocked, and locked (409)', async () => {
    const block = await json(`/v1/messages/contacts/${encodeURIComponent(B.ghii)}/block`, { method: 'POST', headers: auth(C.token), body: '{}' });
    assert(block.status === 200, `block ${block.status}`);
    const def = await contactsOf(C.token);
    assert(!def.some(c => c.contact_id === B.ghii && c.state === 'blocked'), 'blocked row hidden from the default list');
    const blocked = await contactsOf(C.token, '?state=blocked');
    assert(blocked.some(c => c.contact_id === B.ghii), 'visible via ?state=blocked');
    const del = await json(`/v1/contacts/${encodeURIComponent(B.ghii)}`, { method: 'DELETE', headers: auth(C.token) });
    assert(del.status === 409 && del.body.error?.code === 'BLOCKED', `delete expected 409 BLOCKED, got ${del.status}`);
    const save = await json('/v1/contacts', { method: 'POST', headers: auth(C.token), body: JSON.stringify({ contact_id: B.ghii }) });
    assert(save.status === 409 && save.body.error?.code === 'BLOCKED', `save expected 409 BLOCKED, got ${save.status}`);
});

// ── Email resolve ──

await test('9. Resolve: unknown email → found:false; invalid → 400; unauthenticated → 401', async () => {
    const miss = await json('/v1/contacts/resolve', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ email: `nobody-${Date.now()}@example.com` }) });
    assert(miss.status === 200 && miss.body.data.found === false, `miss ${miss.status}: ${JSON.stringify(miss.body.data)}`);
    const bad = await json('/v1/contacts/resolve', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ email: 'not-an-email' }) });
    assert(bad.status === 400, `invalid expected 400, got ${bad.status}`);
    const anon = await json('/v1/contacts/resolve', { method: 'POST', body: JSON.stringify({ email: 'x@example.com' }) });
    assert(anon.status === 401, `unauthenticated expected 401, got ${anon.status}`);
});

await test('10. Resolve finds an owner with a verified email (code-invite provisioned)', async () => {
    // Provision an account with the code-invite flow, then mark its address verified
    // (helpers/verified-email.ts): a key's address starts unverified since 2026-10-06, and the
    // interactive verification flows need real mail delivery.
    const org = await json('/v1/organisms', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ name: 'Resolve Org', type: 'project', join_policy: 'invite_only', visibility: 'public' }) });
    assert(org.status === 201, `org ${org.status}`);
    const email = `resolveme-${Date.now()}@example.com`;
    const uname = `contxr${Date.now()}`;
    const mint = await json(`/v1/organisms/${org.body.data.organism.id}/invitations/code`, {
        method: 'POST', headers: auth(A.token),
        body: JSON.stringify({ email, username: uname, code: 'SuperSecret99', display_name: 'Resolve Target' }),
    });
    assert(mint.status === 201, `code mint ${mint.status}: ${JSON.stringify(mint.body.error)}`);
    await markEmailVerified(uname, email);
    const hit = await json('/v1/contacts/resolve', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ email: email.toUpperCase() }) });
    assert(hit.status === 200 && hit.body.data.found === true, `hit ${hit.status}: ${JSON.stringify(hit.body.data)}`);
    assert(hit.body.data.owner === uname, `resolved owner ${hit.body.data.owner} !== ${uname}`);
    // Resolved owner can be saved straight to contacts.
    const save = await json('/v1/contacts', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ contact_id: hit.body.data.ghii }) });
    assert(save.status === 201, `save resolved ${save.status}: ${JSON.stringify(save.body.error)}`);
});


// -- Saved people: someone with no account on this node (TARGET-063) --

await test('11. A saves a PERSON by name + email -> kind mail, own row, card readable', async () => {
    const email = `person-${Date.now()}@example.com`;
    const r = await json('/v1/contacts', {
        method: 'POST', headers: auth(A.token),
        body: JSON.stringify({
            name: 'Outside Olivia', email, note: 'met at a conference',
            tags: ['lead'], relation: 'to invite',
            links: [{ label: 'LinkedIn', url: 'https://example.com/in/olivia' }],
        }),
    });
    assert(r.status === 201, `save person ${r.status}: ${JSON.stringify(r.body.error)}`);
    assert(r.body.data.kind === 'mail', `kind should be mail, got ${r.body.data.kind}`);
    assert(String(r.body.data.contact_id).startsWith('mail:'), `id should be mail-prefixed: ${r.body.data.contact_id}`);
    const row = (await contactsOf(A.token)).find(c => c.contact_id === r.body.data.contact_id);
    assert(!!row, 'person appears in the address book');
    assert(row.display_name === 'Outside Olivia' && row.saved_name === 'Outside Olivia', `names: ${JSON.stringify(row)}`);
    assert(row.email === email, `email carried: ${row.email}`);
    assert(row.note === 'met at a conference' && row.relation === 'to invite', `card: ${JSON.stringify(row)}`);
    assert(row.tags.includes('lead') && row.links.length === 1, `tags/links: ${JSON.stringify(row)}`);
    assert(row.state === null && row.has_messages === false, `a person has no consent state: ${JSON.stringify(row)}`);
});

await test('12. Person save needs BOTH name and email; neither shape -> 400', async () => {
    const noName = await json('/v1/contacts', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ email: `x-${Date.now()}@example.com` }) });
    assert(noName.status === 400, `email without name expected 400, got ${noName.status}`);
    const nothing = await json('/v1/contacts', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ note: 'nope' }) });
    assert(nothing.status === 400, `neither shape expected 400, got ${nothing.status}`);
    const badEmail = await json('/v1/contacts', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ name: 'X', email: 'not-an-email' }) });
    assert(badEmail.status === 400, `bad email expected 400, got ${badEmail.status}`);
});

await test('13. An email address is REFUSED as an identity id, and says what to do instead', async () => {
    // The defect the research proved against production: contactKind read anything with an '@' as
    // a GHII and a mail host passed as a node name, so the row went in meaning nothing.
    const r = await json('/v1/contacts', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ contact_id: 'someone@example.com' }) });
    assert(r.status === 400 && r.body.error?.code === 'INVALID_INPUT', `expected 400 INVALID_INPUT, got ${r.status} ${r.body.error?.code}`);
    assert(/name and an email/i.test(r.body.error?.message ?? ''), `message should point at the person path: ${r.body.error?.message}`);
    assert(!(await contactsOf(A.token)).some(c => c.contact_id === 'someone@example.com'), 'nothing was stored');
});

await test('14. A nonexistent local agent and a nonexistent local app are both refused', async () => {
    const agent = await json('/v1/contacts', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ contact_id: `nosuch#${A.name}@${NODE_ID}` }) });
    assert(agent.status === 404 && agent.body.error?.code === 'CONTACT_NOT_FOUND', `agent expected 404 CONTACT_NOT_FOUND, got ${agent.status} ${agent.body.error?.code}`);
    const app = await json('/v1/contacts', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ contact_id: `eco:nosuch-app#${A.name}@${NODE_ID}` }) });
    assert(app.status === 404 && app.body.error?.code === 'CONTACT_NOT_FOUND', `app expected 404 CONTACT_NOT_FOUND, got ${app.status} ${app.body.error?.code}`);
    const malformed = await json('/v1/contacts', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ contact_id: 'eco:broken' }) });
    assert(malformed.status === 400, `malformed GEAI expected 400, got ${malformed.status}`);
});

await test('15. An agent contact resolves a display name (it used to read back null)', async () => {
    // Registration creates the owner and GHII only, never an agent, so this suite makes one.
    const made = await json('/v1/agents', {
        method: 'POST', headers: auth(A.token),
        body: JSON.stringify({ name: 'namedbot', owner: A.name, display_name: 'Named Bot', description: 'display-name probe' }),
    });
    assert(made.status === 201, `agent register ${made.status}: ${JSON.stringify(made.body.error)}`);
    const agents = await json('/v1/agents', { headers: auth(A.token) });
    assert(agents.status === 200, `agents ${agents.status}`);
    const own = (agents.body.data.agents ?? []).find((a: any) => a.name === 'namedbot');
    assert(!!own && own.display_name === 'Named Bot', `the agent exists with a name: ${JSON.stringify(own)}`);
    const save = await json('/v1/contacts', { method: 'POST', headers: auth(B.token), body: JSON.stringify({ contact_id: own.gaii }) });
    assert(save.status === 201, `saving a real agent ${save.status}: ${JSON.stringify(save.body.error)}`);
    const row = (await contactsOf(B.token)).find(c => c.contact_id === own.gaii);
    assert(!!row && row.kind === 'gaii', `agent row: ${JSON.stringify(row)}`);
    assert(!!row.display_name && row.display_name === own.display_name, `agent display name: ${JSON.stringify(row)}`);
});

// -- The card --

await test('16. PATCH edits what the owner knows; a stranger cannot (404)', async () => {
    const email = `card-${Date.now()}@example.com`;
    const made = await json('/v1/contacts', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ name: 'Card Carl', email }) });
    assert(made.status === 201, `create ${made.status}`);
    const id = made.body.data.contact_id as string;

    const patch = await json(`/v1/contacts/${encodeURIComponent(id)}`, {
        method: 'PATCH', headers: auth(A.token),
        body: JSON.stringify({ note: 'follows up in March', relation: 'following', links: [{ label: 'site', url: 'https://example.com/carl' }] }),
    });
    assert(patch.status === 200, `patch ${patch.status}: ${JSON.stringify(patch.body.error)}`);
    const row = (await contactsOf(A.token)).find(c => c.contact_id === id);
    assert(row.note === 'follows up in March' && row.relation === 'following', `card updated: ${JSON.stringify(row)}`);
    assert(row.email === email, 'the address is not editable through the card');

    // Cross-owner: absent and not-yours answer identically.
    const theirs = await json(`/v1/contacts/${encodeURIComponent(id)}`, { method: 'PATCH', headers: auth(B.token), body: JSON.stringify({ note: 'mine now' }) });
    assert(theirs.status === 404, `cross-owner patch expected 404, got ${theirs.status}`);
    const del = await json(`/v1/contacts/${encodeURIComponent(id)}`, { method: 'DELETE', headers: auth(B.token) });
    assert(del.status === 404, `cross-owner delete expected 404, got ${del.status}`);
    const still = (await contactsOf(A.token)).find(c => c.contact_id === id);
    assert(still.note === 'follows up in March', 'the card survived both attempts');
});

await test('17. A link that is not http(s) is dropped, not stored', async () => {
    const made = await json('/v1/contacts', {
        method: 'POST', headers: auth(A.token),
        body: JSON.stringify({
            name: 'Link Lena', email: `lena-${Date.now()}@example.com`,
            links: [{ label: 'bad', url: 'javascript:alert(1)' }, { label: 'good', url: 'https://example.com/lena' }],
        }),
    });
    assert(made.status === 201, `create ${made.status}`);
    const row = (await contactsOf(A.token)).find(c => c.contact_id === made.body.data.contact_id);
    assert(row.links.length === 1 && row.links[0].url === 'https://example.com/lena', `links filtered: ${JSON.stringify(row.links)}`);
});

await test('18. Removing a person deletes the card', async () => {
    const made = await json('/v1/contacts', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ name: 'Gone Greta', email: `greta-${Date.now()}@example.com` }) });
    const id = made.body.data.contact_id as string;
    const del = await json(`/v1/contacts/${encodeURIComponent(id)}`, { method: 'DELETE', headers: auth(A.token) });
    assert(del.status === 200, `delete ${del.status}: ${JSON.stringify(del.body.error)}`);
    assert(!(await contactsOf(A.token)).some(c => c.contact_id === id), 'the person is gone');
    const again = await json(`/v1/contacts/${encodeURIComponent(id)}`, { method: 'DELETE', headers: auth(A.token) });
    assert(again.status === 404, `second delete expected 404, got ${again.status}`);
});

// -- Promotion: the person joins --

await test('19. A saved person who later verifies that address becomes ONE row, card intact', async () => {
    const email = `joiner-${Date.now()}@example.com`;
    const made = await json('/v1/contacts', {
        method: 'POST', headers: auth(A.token),
        body: JSON.stringify({ name: 'Future Fiona', email, note: 'wants an account', relation: 'to invite' }),
    });
    assert(made.status === 201 && made.body.data.kind === 'mail', `pre-join save: ${JSON.stringify(made.body.data)}`);
    const mailId = made.body.data.contact_id as string;

    // Provision an account WITH that address verified - the code-invite flow, as in test 10.
    const org = await json('/v1/organisms', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ name: 'Promote Org', type: 'project', join_policy: 'invite_only', visibility: 'public' }) });
    assert(org.status === 201, `org ${org.status}`);
    const uname = `contxp${Date.now()}`;
    const mint = await json(`/v1/organisms/${org.body.data.organism.id}/invitations/code`, {
        method: 'POST', headers: auth(A.token),
        body: JSON.stringify({ email, username: uname, code: 'SuperSecret99', display_name: 'Fiona Real' }),
    });
    assert(mint.status === 201, `code mint ${mint.status}: ${JSON.stringify(mint.body.error)}`);
    await markEmailVerified(uname, email);

    const list = await contactsOf(A.token);
    const ghii = `${uname}@${NODE_ID}`;
    assert(!list.some(c => c.contact_id === mailId), `the mail row is gone: ${JSON.stringify(list.map(c => c.contact_id))}`);
    const row = list.find(c => c.contact_id === ghii);
    assert(!!row, `one row under the identity: ${JSON.stringify(list.map(c => c.contact_id))}`);
    assert(row.kind === 'ghii', `kind is now ghii: ${row.kind}`);
    // The node's own name wins for display; what the owner wrote is kept beside it.
    assert(row.display_name === 'Fiona Real', `profile name wins: ${row.display_name}`);
    assert(row.saved_name === 'Future Fiona', `the owner own name survives: ${row.saved_name}`);
    assert(row.note === 'wants an account' && row.relation === 'to invite', `card survives: ${JSON.stringify(row)}`);
    assert(row.email === email, `address kept: ${row.email}`);
});

await test('20. Saving a person whose address belongs to a BLOCKED identity is refused', async () => {
    const email = `blocked-${Date.now()}@example.com`;
    const uname = `contxb2${Date.now()}`;
    const org = await json('/v1/organisms', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ name: 'Block Org', type: 'project', join_policy: 'invite_only', visibility: 'public' }) });
    assert(org.status === 201, `org ${org.status}`);
    const mint = await json(`/v1/organisms/${org.body.data.organism.id}/invitations/code`, {
        method: 'POST', headers: auth(A.token),
        body: JSON.stringify({ email, username: uname, code: 'SuperSecret99', display_name: 'Blocked Bob' }),
    });
    assert(mint.status === 201, `code mint ${mint.status}: ${JSON.stringify(mint.body.error)}`);
    await markEmailVerified(uname, email);
    const ghii = `${uname}@${NODE_ID}`;
    const block = await json(`/v1/messages/contacts/${encodeURIComponent(ghii)}/block`, { method: 'POST', headers: auth(A.token), body: '{}' });
    assert(block.status === 200, `block ${block.status}: ${JSON.stringify(block.body.error)}`);

    // Same rule as saving the identity directly, and REFUSED BEFORE ANYTHING IS WRITTEN: the
    // address is resolved and the block is checked ahead of the row, not after it.
    const save = await json('/v1/contacts', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ name: 'Bob', email }) });
    assert(save.status === 409 && save.body.error?.code === 'BLOCKED', `expected 409 BLOCKED, got ${save.status} ${save.body.error?.code}`);
    const def = await contactsOf(A.token);
    assert(!def.some(c => c.email === email), `nothing was written: ${JSON.stringify(def.filter(c => c.email === email))}`);
});

await test('21. A person blocked AFTER being saved stays hidden (the card cannot put them back)', async () => {
    // The order that matters: the card exists first, the block comes later. The projection reads
    // three sources, and the two that are not the consent table must not reinstate a row the
    // consent table deliberately hid.
    const email = `laterblock-${Date.now()}@example.com`;
    const uname = `contxlb${Date.now()}`;
    const made = await json('/v1/contacts', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ name: 'Later Lars', email, note: 'kept' }) });
    assert(made.status === 201 && made.body.data.kind === 'mail', `pre-join save: ${JSON.stringify(made.body.data)}`);

    const org = await json('/v1/organisms', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ name: 'Later Org', type: 'project', join_policy: 'invite_only', visibility: 'public' }) });
    assert(org.status === 201, `org ${org.status}`);
    const mint = await json(`/v1/organisms/${org.body.data.organism.id}/invitations/code`, {
        method: 'POST', headers: auth(A.token),
        body: JSON.stringify({ email, username: uname, code: 'SuperSecret99', display_name: 'Lars Real' }),
    });
    assert(mint.status === 201, `code mint ${mint.status}: ${JSON.stringify(mint.body.error)}`);
    await markEmailVerified(uname, email);
    const ghii = `${uname}@${NODE_ID}`;
    assert((await contactsOf(A.token)).some(c => c.contact_id === ghii), 'promoted before the block');

    const block = await json(`/v1/messages/contacts/${encodeURIComponent(ghii)}/block`, { method: 'POST', headers: auth(A.token), body: '{}' });
    assert(block.status === 200, `block ${block.status}: ${JSON.stringify(block.body.error)}`);

    const def = await contactsOf(A.token);
    assert(!def.some(c => c.contact_id === ghii), `blocked identity stays hidden: ${JSON.stringify(def.filter(c => c.contact_id === ghii))}`);
    assert(!def.some(c => c.email === email), `and does not come back as a mail row: ${JSON.stringify(def.filter(c => c.email === email))}`);
    const blocked = await contactsOf(A.token, '?state=blocked');
    assert(blocked.some(c => c.contact_id === ghii), 'still visible under ?state=blocked');
});


// -- The Contacts page in the poster face (2026-08-30): the last message on the row, what two
//    people have in common, an invitation with no organism behind it, the chat prompt --

await test('22. A row carries its last message (when, first line, who wrote it, how many); nobody is their own contact', async () => {
    // C blocked B in test 8, so the thread is read from B's side: B's row for C.
    const bList = await contactsOf(B.token);
    const cRow = bList.find(c => c.contact_id === C.ghii);
    assert(!!cRow, 'B still lists C');
    assert(cRow.last_message === 'hello from B', `first line: ${JSON.stringify(cRow.last_message)}`);
    assert(cRow.last_sender === B.ghii, `sender: ${cRow.last_sender}`);
    assert(cRow.message_count >= 1 && typeof cRow.conversation_id === 'string' && !!cRow.last_message_at, `thread facts: ${JSON.stringify({ n: cRow.message_count, id: cRow.conversation_id, at: cRow.last_message_at })}`);
    assert(cRow.owner === null, `a person has no owner: ${cRow.owner}`);
    for (const who of [A, B, C]) {
        assert(!(await contactsOf(who.token)).some(c => c.contact_id === who.ghii), `${who.name} is not in their own address book`);
    }
});

let sharedOrgId = '';
await test('23. ?include=together says which organisms A and B share; absent without it', async () => {
    const org = await json('/v1/organisms', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ name: 'Together Org', type: 'project', join_policy: 'invite_only', visibility: 'public' }) });
    assert(org.status === 201, `org ${org.status}`);
    sharedOrgId = org.body.data.organism.id;
    const add = await json(`/v1/organisms/${sharedOrgId}/members`, { method: 'POST', headers: auth(A.token), body: JSON.stringify({ ghii: B.name, role: 'member' }) });
    assert(add.status === 201, `direct add ${add.status}: ${JSON.stringify(add.body.error)}`);
    // Test 6 removed B from A's book; save B again so there is a row to read the column on.
    const resave = await json('/v1/contacts', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ contact_id: B.name }) });
    assert(resave.status === 201, `resave B ${resave.status}`);

    const plain = (await contactsOf(A.token)).find(c => c.contact_id === B.ghii);
    assert(plain && !('shared_organisms' in plain), `no column without include: ${JSON.stringify(plain?.shared_organisms)}`);
    const withIt = (await contactsOf(A.token, '?include=together')).find(c => c.contact_id === B.ghii);
    assert(Array.isArray(withIt?.shared_organisms), `column present with include: ${JSON.stringify(withIt)}`);
    const hit = withIt.shared_organisms.find((o: any) => o.id === sharedOrgId);
    assert(hit && hit.name === 'Together Org' && hit.role === 'member', `Together Org shared, B a member: ${JSON.stringify(withIt.shared_organisms)}`);
    // C is in no organism with A: the column is there and empty, which is not the same as absent.
    const cSeenByB = (await contactsOf(B.token, '?include=together')).find(c => c.contact_id === C.ghii);
    assert(cSeenByB && Array.isArray(cSeenByB.shared_organisms) && cSeenByB.shared_organisms.length === 0, `B and C share nothing: ${JSON.stringify(cSeenByB?.shared_organisms)}`);
});

await test('24. GET /:id/together reads organisms, workspaces and agents for a person; refuses a mail id and yourself', async () => {
    const r = await json(`/v1/contacts/${encodeURIComponent(B.ghii)}/together`, { headers: auth(A.token) });
    assert(r.status === 200, `together ${r.status}: ${JSON.stringify(r.body.error)}`);
    const d = r.body.data;
    assert(d.contact_id === B.ghii && d.organisms.some((o: any) => o.id === sharedOrgId), `organisms: ${JSON.stringify(d.organisms)}`);
    assert(Array.isArray(d.workspaces) && Array.isArray(d.agents) && d.agents.length === 0, `shape: ${JSON.stringify({ ws: d.workspaces, agents: d.agents })}`);
    const mail = await json('/v1/contacts/mail%3Anobody/together', { headers: auth(A.token) });
    assert(mail.status === 400, `mail id → 400, got ${mail.status}`);
    const self = await json(`/v1/contacts/${encodeURIComponent(A.ghii)}/together`, { headers: auth(A.token) });
    assert(self.status === 400, `yourself → 400, got ${self.status}`);
});

let inviteEmail = '';
let acceptToken = '';
await test('25. POST /invite: a bad address 400; a person gets a link (no organism); the same address again 409; an address with an account 409', async () => {
    const bad = await json('/v1/contacts/invite', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ email: 'not-an-address' }) });
    assert(bad.status === 400, `bad email → 400, got ${bad.status}`);

    inviteEmail = `invitee-${Date.now()}@example.com`;
    const ok = await json('/v1/contacts/invite', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ email: inviteEmail, message: 'Come and see what I keep here' }) });
    assert(ok.status === 201, `invite ${ok.status}: ${JSON.stringify(ok.body.error)}`);
    const inv = ok.body.data.invitation;
    assert(inv.type === 'link' && inv.organism_id === null && inv.invited_by === A.name && inv.status === 'pending', `record: ${JSON.stringify(inv)}`);
    assert(typeof ok.body.data.accept_url === 'string' && ok.body.data.accept_url.includes('token='), `accept_url: ${ok.body.data.accept_url}`);
    acceptToken = ok.body.data.accept_url.split('token=')[1];

    const again = await json('/v1/contacts/invite', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ email: inviteEmail }) });
    assert(again.status === 409 && again.body.error.code === 'ALREADY_INVITED', `again → 409 ALREADY_INVITED, got ${again.status} ${again.body.error?.code}`);

    // An address that already has a verified account here is added, not invited.
    const org = await json('/v1/organisms', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ name: 'Here Org', type: 'project', join_policy: 'invite_only', visibility: 'public' }) });
    const here = `already-${Date.now()}@example.com`;
    const hereName = `contxh${Date.now()}`;
    const mint = await json(`/v1/organisms/${org.body.data.organism.id}/invitations/code`, {
        method: 'POST', headers: auth(A.token), body: JSON.stringify({ email: here, username: hereName, code: 'SuperSecret99', display_name: 'Already Here' }),
    });
    assert(mint.status === 201, `code mint ${mint.status}`);
    await markEmailVerified(hereName, here);
    const taken = await json('/v1/contacts/invite', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ email: here }) });
    assert(taken.status === 409 && taken.body.error.code === 'ALREADY_HERE', `has an account → 409 ALREADY_HERE, got ${taken.status} ${taken.body.error?.code}`);
});

await test('26. The invitation is readable by its link as a node-level one, in the inviter\'s name; the list says it is open (include=invites), and only to the inviter', async () => {
    const page = await json(`/v1/invitations/${acceptToken}`);
    assert(page.status === 200, `public read ${page.status}: ${JSON.stringify(page.body.error)}`);
    const inv = page.body.data.invitation;
    assert(inv.kind === 'node' && inv.invited_by === A.name && inv.organism === null && inv.email === inviteEmail, `page: ${JSON.stringify(inv)}`);

    const saved = await json('/v1/contacts', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ name: 'Invited Ines', email: inviteEmail, relation: 'to invite' }) });
    assert(saved.status === 201 && saved.body.data.kind === 'mail', `person saved: ${JSON.stringify(saved.body.data)}`);
    const row = (await contactsOf(A.token, '?include=invites')).find(c => c.email === inviteEmail);
    assert(row && row.invitation && typeof row.invitation.expires_at === 'string', `open invitation on the row: ${JSON.stringify(row?.invitation)}`);
    const bare = (await contactsOf(A.token)).find(c => c.email === inviteEmail);
    assert(bare && !('invitation' in bare), 'absent without include');

    // B writes the same address down: A's invitation is A's, and B's row says none.
    const bSaved = await json('/v1/contacts', { method: 'POST', headers: auth(B.token), body: JSON.stringify({ name: 'Ines Too', email: inviteEmail }) });
    assert(bSaved.status === 201, `B saves ${bSaved.status}`);
    const bRow = (await contactsOf(B.token, '?include=invites')).find(c => c.email === inviteEmail);
    assert(bRow && bRow.invitation === null, `B sees no invitation of A's: ${JSON.stringify(bRow?.invitation)}`);
});

await test('27. The chat prompt is served with the owner\'s name; unauthenticated → 401', async () => {
    const r = await json('/v1/templates/contacts-mcp', { headers: auth(A.token) });
    assert(r.status === 200, `template ${r.status}: ${JSON.stringify(r.body.error)}`);
    assert(typeof r.body.data.prompt === 'string' && r.body.data.prompt.includes(A.name) && r.body.data.prompt.includes('aimeat_contact_invite'), 'prompt carries the owner and the tools');
    const anon = await json('/v1/templates/contacts-mcp');
    assert(anon.status === 401, `anon → 401, got ${anon.status}`);
});

/** One MCP call as an agent: OAuth by the agent's signature, a session, one tools/call. */
async function mcpCallAs(gaii: string, key: string, name: string, args: Record<string, unknown>) {
    const reg = await json('/v1/mcp/register', { method: 'POST', body: JSON.stringify({ client_name: 'contacts-e2e' }) });
    const ts = new Date().toISOString();
    const pkce = mcpPkce(BASE);
    const q = new URLSearchParams({ response_type: 'code', client_id: reg.body.client_id, gaii, signature: await sign(key, gaii + NODE_ID + ts), timestamp: ts, ...authorizeParams(pkce) });
    const code = (await json(`/v1/mcp/authorize?${q}`)).body.code as string;
    const tok = await json('/v1/mcp/token', { method: 'POST', body: JSON.stringify({ grant_type: 'authorization_code', code, client_id: reg.body.client_id, client_secret: reg.body.client_secret, ...tokenParams(pkce) }) });
    const token = tok.body.access_token as string;
    assert(typeof token === 'string', `mcp token: ${JSON.stringify(tok.body)}`);
    let session = '';
    const rpc = async (method: string, params: Record<string, unknown>, id: number) => {
        const res = await fetch(`${BASE}/v1/mcp`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${token}`,
                ...(session ? { 'mcp-session-id': session, 'mcp-protocol-version': '2025-03-26' } : {}),
            },
            body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
        });
        session = res.headers.get('mcp-session-id') ?? session;
        const text = await res.text();
        const events = text.split('\n').filter(l => l.startsWith('data:')).map(l => JSON.parse(l.slice(5).trim()));
        return (events.find((e: any) => e.id === id) ?? (events.length ? events[0] : JSON.parse(text))) as any;
    };
    await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'contacts-e2e', version: '1.0.0' } }, 1);
    return rpc('tools/call', { name, arguments: args }, 2);
}

/** An agent of `owner` holding exactly `scopes`, with a REST token and its key for an MCP session. */
async function agentOf(owner: { name: string; token: string }, name: string, scopes: string[]) {
    const made = await json('/v1/agents', {
        method: 'POST', headers: auth(owner.token),
        body: JSON.stringify({ name, owner: owner.name, capabilities: ['messages'], model: 'gpt-4o', scopes }),
    });
    assert(made.status === 201, `agent ${name} ${made.status}: ${JSON.stringify(made.body.error)}`);
    const gaii = made.body.data.agent.gaii as string;
    const key = made.body.data.private_key as string;
    const ts = new Date().toISOString();
    const tok = await json('/v1/auth/token', { method: 'POST', body: JSON.stringify({ gaii, timestamp: ts, signature: await sign(key, gaii + ts) }) });
    assert(tok.body.ok === true, `agent token ${name}: ${JSON.stringify(tok.body.error)}`);
    return { gaii, key, token: tok.body.data.token as string };
}
const lookup = (token: string, email: string) =>
    json('/v1/contacts/resolve', { method: 'POST', headers: auth(token), body: JSON.stringify({ email }) });

await test('28. An agent holding messages:read looks an address up on both doors, and gets the answer the owner gets', async () => {
    // The permission the tool has always declared. The REST door took the owner in person only, so
    // the tool, which asks that door, refused every agent.
    const bot = await agentOf(A, 'resolvebot', ['messages:read']);
    const probe = `probe-${Date.now()}@example.com`;
    const rest = await lookup(bot.token, probe);
    assert(rest.status === 200 && rest.body.data.found === false && typeof rest.body.data.can_invite === 'boolean',
        `the REST door answered the agent ${rest.status} ${JSON.stringify(rest.body.error ?? rest.body.data)}`);

    const over = await mcpCallAs(bot.gaii, bot.key, 'aimeat_contact_resolve_email', { email: probe });
    const answer = over.result?.isError === true ? null : JSON.parse(String(over.result?.content?.[0]?.text ?? 'null'));
    assert(answer?.found === false && typeof answer?.can_invite === 'boolean',
        `the tool answered the agent with ${JSON.stringify(over.result ?? over.error).slice(0, 200)}`);
});

await test('29. An agent without messages:read is refused on both doors', async () => {
    const reader = await agentOf(A, 'noresolvebot', ['memory:read']);
    const rest = await lookup(reader.token, 'probe@example.com');
    assert(rest.status === 403, `the REST door answered an agent without the word: ${rest.status} ${JSON.stringify(rest.body.data ?? rest.body.error)}`);
    // Listed since 2026-10-17 (permission ask): a one-press permission keeps the tool on the list and the call is refused with the allow address.
    const over = await mcpCallAs(reader.gaii, reader.key, 'aimeat_contact_resolve_email', { email: 'probe@example.com' });
    assert(over.result?.isError === true && refusedWithAllow(String(over.result?.content?.[0]?.text)),
        `the tool answered an agent without the word: ${JSON.stringify(over.result ?? over.error).slice(0, 200)}`);
});

await test('30. One account has 20 lookups in 10 minutes, the owner and its agents together; another account is not slowed', async () => {
    // A fresh account, so the lookups above do not count against it.
    const D = await setupOwner('d');
    const bot = await agentOf(D, 'lookupbot', ['messages:read']);
    for (let i = 0; i < 10; i++) {
        const r = await lookup(D.token, `owner-${i}-${Date.now()}@example.com`);
        assert(r.status === 200, `the owner's lookup ${i + 1}: ${r.status} ${JSON.stringify(r.body.error)}`);
    }
    for (let i = 0; i < 9; i++) {
        const r = await lookup(bot.token, `agent-${i}-${Date.now()}@example.com`);
        assert(r.status === 200, `the agent's lookup ${i + 11}: ${r.status} ${JSON.stringify(r.body.error)}`);
    }
    const twentieth = await mcpCallAs(bot.gaii, bot.key, 'aimeat_contact_resolve_email', { email: `mcp-${Date.now()}@example.com` });
    assert(twentieth.result?.isError !== true && twentieth.result?.content?.[0]?.text?.includes('"found"'),
        `the twentieth, over MCP: ${JSON.stringify(twentieth.result ?? twentieth.error).slice(0, 200)}`);

    const res21 = await fetch(`${BASE}/v1/contacts/resolve`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...auth(D.token) }, body: JSON.stringify({ email: 'one-too-many@example.com' }),
    });
    const body21 = await res21.json() as any;
    assert(res21.status === 429 && body21.error?.code === 'RATE_LIMITED', `the 21st: ${res21.status} ${JSON.stringify(body21.error)}`);
    assert(Number(res21.headers.get('retry-after')) > 0, `the 21st says when to try again: ${res21.headers.get('retry-after')}`);
    const viaTool = await mcpCallAs(bot.gaii, bot.key, 'aimeat_contact_resolve_email', { email: 'still-too-many@example.com' });
    assert(viaTool.result?.isError === true && String(viaTool.result?.content?.[0]?.text).startsWith('RATE_LIMITED'),
        `the agent's next one over MCP: ${JSON.stringify(viaTool.result ?? viaTool.error).slice(0, 200)}`);

    const other = await lookup(B.token, `b-${Date.now()}@example.com`);
    assert(other.status === 200, `another account was slowed by this one: ${other.status} ${JSON.stringify(other.body.error)}`);
});

await test('31. Saving a person by email tells the same thing, so it draws on the same allowance: after 20 lookups it is refused on REST and over MCP, and another account is not', async () => {
    const E = await setupOwner('e');
    const saver = await agentOf(E, 'savebot', ['messages:read', 'messages:send']);
    for (let i = 0; i < 20; i++) {
        const r = await lookup(i % 2 ? saver.token : E.token, `e-${i}-${Date.now()}@example.com`);
        assert(r.status === 200, `lookup ${i + 1}: ${r.status} ${JSON.stringify(r.body.error)}`);
    }
    const restEmail = `saved-${Date.now()}@example.com`;
    const rest = await json('/v1/contacts', { method: 'POST', headers: auth(E.token), body: JSON.stringify({ name: 'One Too Many', email: restEmail }) });
    assert(rest.status === 429 && rest.body.error?.code === 'RATE_LIMITED', `REST save: ${rest.status} ${JSON.stringify(rest.body.error ?? rest.body.data)}`);
    const mcpEmail = `mcp-saved-${Date.now()}@example.com`;
    const over = await mcpCallAs(saver.gaii, saver.key, 'aimeat_contact_add', { name: 'Still Too Many', email: mcpEmail });
    assert(over.result?.isError === true && String(over.result?.content?.[0]?.text).startsWith('RATE_LIMITED'),
        `MCP save: ${JSON.stringify(over.result ?? over.error).slice(0, 200)}`);
    const book = await contactsOf(E.token);
    assert(!book.some(c => c.email === restEmail || c.email === mcpEmail), `a refused save was written: ${JSON.stringify(book.map(c => c.email))}`);

    const other = await json('/v1/contacts', { method: 'POST', headers: auth(B.token), body: JSON.stringify({ name: 'Not Slowed', email: `b-saved-${Date.now()}@example.com` }) });
    assert(other.status === 201, `another account's save: ${other.status} ${JSON.stringify(other.body.error)}`);
});

await test('32. An invitation answers whether an address has an account here, so it draws on the same allowance: on REST and over MCP, and another account is not slowed', async () => {
    // Its refusal ALREADY_HERE is the lookup's answer, and aimeat_contact_invite reaches the same
    // service as the REST door, so both count (secaudit 2026-09, A5-2).
    const F = await setupOwner('f');
    const inviter = await agentOf(F, 'invitebot', ['messages:send']);
    const invite = (email: string) => json('/v1/contacts/invite', { method: 'POST', headers: auth(F.token), body: JSON.stringify({ email }) });
    for (let i = 0; i < 10; i++) {
        const r = await invite(`f-rest-${i}-${Date.now()}@example.com`);
        assert(r.status === 201, `the owner's invitation ${i + 1}: ${r.status} ${JSON.stringify(r.body.error)}`);
    }
    for (let i = 0; i < 9; i++) {
        const r = await mcpCallAs(inviter.gaii, inviter.key, 'aimeat_contact_invite', { email: `f-mcp-${i}-${Date.now()}@example.com` });
        assert(r.result?.isError !== true && String(r.result?.content?.[0]?.text).includes('"invited"'),
            `the agent's invitation ${i + 11}: ${JSON.stringify(r.result ?? r.error).slice(0, 200)}`);
    }
    const twentieth = await lookup(F.token, `f-lookup-${Date.now()}@example.com`);
    assert(twentieth.status === 200, `the twentieth, a lookup: ${twentieth.status} ${JSON.stringify(twentieth.body.error)}`);

    const res21 = await fetch(`${BASE}/v1/contacts/invite`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...auth(F.token) }, body: JSON.stringify({ email: `f-one-too-many-${Date.now()}@example.com` }),
    });
    const body21 = await res21.json() as any;
    assert(res21.status === 429 && body21.error?.code === 'RATE_LIMITED', `the 21st, an invitation on REST: ${res21.status} ${JSON.stringify(body21.error ?? body21.data)}`);
    assert(Number(res21.headers.get('retry-after')) > 0, `it says when to try again: ${res21.headers.get('retry-after')}`);
    const over = await mcpCallAs(inviter.gaii, inviter.key, 'aimeat_contact_invite', { email: `f-still-too-many-${Date.now()}@example.com` });
    assert(over.result?.isError === true && String(over.result?.content?.[0]?.text).startsWith('RATE_LIMITED'),
        `the next, an invitation over MCP: ${JSON.stringify(over.result ?? over.error).slice(0, 200)}`);

    const other = await json('/v1/contacts/invite', { method: 'POST', headers: auth(B.token), body: JSON.stringify({ email: `b-invited-${Date.now()}@example.com` }) });
    assert(other.status === 201, `another account's invitation: ${other.status} ${JSON.stringify(other.body.error)}`);
});

await test('33. An agent holding messages:send invites on REST as over MCP, in its owner\'s name and on its owner\'s allowance; without the word it is refused on both', async () => {
    // The REST door took the owner in person only while aimeat_contact_invite took an agent holding
    // messages:send, and the connector's tool asks the REST door: three answers to one question.
    const G = await setupOwner('g');
    const sender = await agentOf(G, 'invitesendbot', ['messages:send']);
    const reader = await agentOf(G, 'invitereadbot', ['messages:read']);
    const invite = (token: string, email: string) => json('/v1/contacts/invite', { method: 'POST', headers: auth(token), body: JSON.stringify({ email }) });

    const first = await invite(sender.token, `g-agent-${Date.now()}@example.com`);
    assert(first.status === 201, `the agent's invitation on REST: ${first.status} ${JSON.stringify(first.body.error)}`);
    assert(first.body.data.invitation.invited_by === G.name, `it goes out in the owner's name: ${JSON.stringify(first.body.data.invitation)}`);

    const refused = await invite(reader.token, `g-reader-${Date.now()}@example.com`);
    assert(refused.status === 403, `an agent without messages:send on REST: ${refused.status} ${JSON.stringify(refused.body.data ?? refused.body.error)}`);
    // Listed since 2026-10-17 (permission ask): a one-press permission keeps the tool on the list and the call is refused with the allow address.
    const over = await mcpCallAs(reader.gaii, reader.key, 'aimeat_contact_invite', { email: `g-reader-mcp-${Date.now()}@example.com` });
    assert(over.result?.isError === true && refusedWithAllow(String(over.result?.content?.[0]?.text)),
        `the tool answered an agent without the word: ${JSON.stringify(over.result ?? over.error).slice(0, 200)}`);

    // The account's allowance: the agent's invitation above was one, the owner's lookups make it 20.
    for (let i = 0; i < 19; i++) {
        const r = await lookup(G.token, `g-lookup-${i}-${Date.now()}@example.com`);
        assert(r.status === 200, `the owner's lookup ${i + 2}: ${r.status} ${JSON.stringify(r.body.error)}`);
    }
    const res21 = await fetch(`${BASE}/v1/contacts/invite`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...auth(sender.token) }, body: JSON.stringify({ email: `g-agent-late-${Date.now()}@example.com` }),
    });
    const body21 = await res21.json() as any;
    assert(res21.status === 429 && body21.error?.code === 'RATE_LIMITED', `the agent's 21st on REST: ${res21.status} ${JSON.stringify(body21.error ?? body21.data)}`);
    assert(Number(res21.headers.get('retry-after')) > 0, `it says when to try again: ${res21.headers.get('retry-after')}`);
});

// -- contacts:read (the developer's ruling of 2026-10-01): an app or an agent of the owner reads the
//    owner's own book on the word; the conversation columns stay with the owner's mailbox --

/** The token an app on the app origin holds for `user`: role 'app', bound to `app`, with `scope`.
 *  Copied from test/e2e-app-members.ts, where the same flow is proven. */
async function appTokenFor(user: { token: string }, app: string, scope: string): Promise<string> {
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const redirect = 'http://localhost:9911/callback';
    const q = new URLSearchParams({ app, response_type: 'code', scope, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: 'S256' });
    const res = await fetch(`${BASE}/v1/app-grants/authorize?${q}`, { redirect: 'manual' });
    const rid = decodeURIComponent(/req=([^&]+)/.exec(res.headers.get('location') ?? '')?.[1] ?? '');
    const con = await json('/v1/app-grants/authorize-consent', { method: 'POST', headers: auth(user.token), body: JSON.stringify({ request_id: rid }) });
    assert(!!con.body?.data?.redirect_url, `consent: ${JSON.stringify(con.body?.error ?? con.body)}`);
    const code = new URL(con.body.data.redirect_url).searchParams.get('code') ?? '';
    const tok = await json('/v1/app-grants/token', { method: 'POST', body: JSON.stringify({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirect }) });
    assert(!!tok.body?.data?.access_token, `app token: ${JSON.stringify(tok.body?.error ?? tok.body)}`);
    return tok.body.data.access_token as string;
}

/** Publish a one-page app for `owner` that declares `scopes` in its aimeat-scopes tag. */
async function publishApp(owner: { token: string }, filename: string, scopes: string) {
    const html = `<!doctype html><meta name="aimeat-scopes" content="${scopes}"><title>book</title><p>book`;
    const pub = await json('/v1/apps', {
        method: 'POST', headers: auth(owner.token),
        body: JSON.stringify({ filename, name: filename, description: 'contacts:read e2e', content: Buffer.from(html, 'utf8').toString('base64') }),
    });
    assert(pub.status === 201, `publish ${filename} ${pub.status}: ${JSON.stringify(pub.body?.error)}`);
}

const listAs = (token: string, qs = '') => json(`/v1/contacts${qs}`, { headers: auth(token) });
const ids = (rows: any[]) => rows.map(r => r.contact_id as string).sort();

let H: Awaited<ReturnType<typeof setupOwner>>;   // the owner whose book is read
let hPersonId = '';
await test('34. setup: H saves a person and B, and writes to B, so H\'s book has a card and a conversation', async () => {
    H = await setupOwner('h');
    const person = await json('/v1/contacts', { method: 'POST', headers: auth(H.token), body: JSON.stringify({ name: 'Hanna Book', email: `hanna-${Date.now()}@example.com`, note: 'from the fair' }) });
    assert(person.status === 201 && person.body.data.kind === 'mail', `person ${person.status}: ${JSON.stringify(person.body.error ?? person.body.data)}`);
    hPersonId = person.body.data.contact_id;
    const saveB = await json('/v1/contacts', { method: 'POST', headers: auth(H.token), body: JSON.stringify({ contact_id: B.name }) });
    assert(saveB.status === 201, `save B ${saveB.status}: ${JSON.stringify(saveB.body.error)}`);
    const dm = await json('/v1/messages', { method: 'POST', headers: auth(H.token), body: JSON.stringify({ to: B.ghii, body: 'private line from H' }) });
    assert(dm.status === 201, `dm ${dm.status}: ${JSON.stringify(dm.body.error)}`);
    const own =(await contactsOf(H.token)).find(c => c.contact_id === B.ghii);
    assert(own?.last_message === 'private line from H' && !!own?.conversation_id, `the owner sees the conversation: ${JSON.stringify(own)}`);
});

await test('35. An app of the owner\'s own holding contacts:read lists the owner\'s book: the card is there, the conversation is not', async () => {
    await publishApp(H, 'book-reader.html', 'contacts:read');
    const app = await appTokenFor(H, `${H.name}/book-reader.html`, 'contacts:read');
    const r = await listAs(app);
    assert(r.status === 200, `the app was refused: ${r.status} ${JSON.stringify(r.body.error)}`);
    const rows = r.body.data.contacts as any[];
    assert(JSON.stringify(ids(rows)) === JSON.stringify(ids(await contactsOf(H.token))), `the app reads the owner's whole book: ${JSON.stringify(ids(rows))}`);
    const person = rows.find(c => c.contact_id === hPersonId);
    assert(person?.display_name === 'Hanna Book' && person?.note === 'from the fair' && typeof person?.email === 'string', `the owner's card on the person: ${JSON.stringify(person)}`);
    const b = rows.find(c => c.contact_id === B.ghii);
    assert(!!b && b.has_messages === true, `B is in the book: ${JSON.stringify(b)}`);
    assert(b.last_message === null && b.last_sender === null && b.conversation_id === null && b.last_message_at === null && b.message_count === 0,
        `the conversation columns are empty without the mailbox word: ${JSON.stringify(b)}`);
    const together = await listAs(app, '?include=together');
    assert(together.status === 200 && !together.body.data.contacts.some((c: any) => 'shared_organisms' in c), `include=together needs organism:read: ${JSON.stringify(together.body.data?.contacts?.[0])}`);
});

await test('36. An app of the owner\'s own without contacts:read is refused 403 SCOPE_DENIED', async () => {
    await publishApp(H, 'book-blind.html', 'memory:read');
    const app = await appTokenFor(H, `${H.name}/book-blind.html`, 'memory:read');
    const r = await listAs(app);
    assert(r.status === 403 && r.body.error?.code === 'SCOPE_DENIED', `expected 403 SCOPE_DENIED, got ${r.status} ${r.body.error?.code}`);
});

await test('37. The book stays read-only for the app: a save, an edit and a removal by its token are refused, and nothing changes', async () => {
    const app = await appTokenFor(H, `${H.name}/book-reader.html`, 'contacts:read');
    const before = ids(await contactsOf(H.token));
    const save = await json('/v1/contacts', { method: 'POST', headers: auth(app), body: JSON.stringify({ contact_id: C.name }) });
    assert(save.status === 403, `a save by the app: ${save.status} ${JSON.stringify(save.body.error ?? save.body.data)}`);
    const edit = await json(`/v1/contacts/${encodeURIComponent(hPersonId)}`, { method: 'PATCH', headers: auth(app), body: JSON.stringify({ note: 'rewritten by the app' }) });
    assert(edit.status === 403, `an edit by the app: ${edit.status}`);
    const del = await json(`/v1/contacts/${encodeURIComponent(hPersonId)}`, { method: 'DELETE', headers: auth(app) });
    assert(del.status === 403, `a removal by the app: ${del.status}`);
    const after = await contactsOf(H.token);
    assert(JSON.stringify(ids(after)) === JSON.stringify(before), `the book changed: ${JSON.stringify(ids(after))}`);
    assert(after.find(c => c.contact_id === hPersonId)?.note === 'from the fair', 'the card is untouched');
});

await test('38. An agent holding contacts:read lists its owner\'s book on REST and over aimeat_contact_list; the mailbox word adds the conversation', async () => {
    const reader = await agentOf(H, 'bookreader', ['contacts:read']);
    const r = await listAs(reader.token);
    assert(r.status === 200, `the agent was refused: ${r.status} ${JSON.stringify(r.body.error)}`);
    assert(JSON.stringify(ids(r.body.data.contacts)) === JSON.stringify(ids(await contactsOf(H.token))), `the agent reads its owner's book: ${JSON.stringify(ids(r.body.data.contacts))}`);
    const b = (r.body.data.contacts as any[]).find(c => c.contact_id === B.ghii);
    assert(b?.last_message === null && b?.conversation_id === null, `no conversation without messages:read-as-owner: ${JSON.stringify(b)}`);

    const over = await mcpCallAs(reader.gaii, reader.key, 'aimeat_contact_list', {});
    const answer = over.result?.isError === true ? null : JSON.parse(String(over.result?.content?.[0]?.text ?? 'null'));
    assert(Array.isArray(answer?.contacts) && answer.contacts.some((c: any) => c.contact_id === hPersonId),
        `the tool answered ${JSON.stringify(over.result ?? over.error).slice(0, 200)}`);
    assert(answer.contacts.find((c: any) => c.contact_id === B.ghii)?.last_message === null, 'the tool shows what the route shows');

    const delegate = await agentOf(H, 'bookdelegate', ['contacts:read', 'messages:read-as-owner']);
    const full = (await listAs(delegate.token)).body.data.contacts.find((c: any) => c.contact_id === B.ghii);
    assert(full?.last_message === 'private line from H' && !!full?.conversation_id, `with the mailbox word the conversation shows: ${JSON.stringify(full)}`);
});

await test('39. An agent without contacts:read is refused on REST, and aimeat_contact_list is refused to it over MCP with the allow address, messages:read or not', async () => {
    const reader = await agentOf(H, 'bookblind', ['messages:read']);
    const r = await listAs(reader.token);
    assert(r.status === 403 && r.body.error?.code === 'SCOPE_DENIED', `expected 403 SCOPE_DENIED, got ${r.status} ${r.body.error?.code}`);
    // Listed since 2026-10-17 (permission ask): a one-press permission keeps the tool on the list and the call is refused with the allow address.
    const over = await mcpCallAs(reader.gaii, reader.key, 'aimeat_contact_list', {});
    assert(over.result?.isError === true && refusedWithAllow(String(over.result?.content?.[0]?.text)),
        `the tool answered an agent without the word: ${JSON.stringify(over.result ?? over.error).slice(0, 200)}`);
});

await test('40. Cross-owner: another owner\'s agent holding contacts:read reads only its own owner\'s book', async () => {
    const theirs = await agentOf(B, 'bookreaderb', ['contacts:read']);
    const r = await listAs(theirs.token);
    assert(r.status === 200, `B's agent: ${r.status} ${JSON.stringify(r.body.error)}`);
    const rows = r.body.data.contacts as any[];
    assert(JSON.stringify(ids(rows)) === JSON.stringify(ids(await contactsOf(B.token))), `B's agent reads B's book: ${JSON.stringify(ids(rows))}`);
    assert(!rows.some(c => c.contact_id === hPersonId), 'H\'s saved person is not in it');
    // No parameter names whose book is read: a query naming H changes nothing.
    const named = await listAs(theirs.token, `?owner=${encodeURIComponent(H.ghii)}&q=${encodeURIComponent('Hanna')}`);
    assert(named.status === 200 && named.body.data.contacts.length === 0, `a query naming H: ${JSON.stringify(named.body.data?.contacts)}`);
});

// -- Feature-list audit #127: saving and removing a contact answers alike on every door. The node's
//    aimeat_contact_add and aimeat_contact_remove took an agent holding messages:send, while the REST
//    route the connector's tool and /local/call go through took the owner in person only. --

await test('41. An agent holding messages:send saves and removes a contact on REST, in its owner\'s book', async () => {
    const saver = await agentOf(H, 'booksaver', ['messages:send']);
    const saved = await json('/v1/contacts', { method: 'POST', headers: auth(saver.token), body: JSON.stringify({ contact_id: C.name }) });
    assert(saved.status === 201, `the agent's save: ${saved.status} ${JSON.stringify(saved.body.error)}`);
    const id = saved.body.data.contact_id as string;
    assert((await contactsOf(H.token)).some(c => c.contact_id === id), `the contact is in the OWNER's book: ${id}`);
    const removed = await json(`/v1/contacts/${encodeURIComponent(id)}`, { method: 'DELETE', headers: auth(saver.token) });
    assert(removed.status === 200, `the agent's removal: ${removed.status} ${JSON.stringify(removed.body.error)}`);
    assert(!(await contactsOf(H.token)).some(c => c.contact_id === id && c.origin === 'saved'), 'the contact is gone from the owner\'s book');
});

await test('42. An agent without messages:send is refused the save and the removal (403), and the book does not change', async () => {
    const reader = await agentOf(H, 'booknosend', ['contacts:read']);
    const before = ids(await contactsOf(H.token));
    const save = await json('/v1/contacts', { method: 'POST', headers: auth(reader.token), body: JSON.stringify({ contact_id: C.name }) });
    assert(save.status === 403, `save without the word: ${save.status} ${JSON.stringify(save.body.error)}`);
    const del = await json(`/v1/contacts/${encodeURIComponent(hPersonId)}`, { method: 'DELETE', headers: auth(reader.token) });
    assert(del.status === 403, `removal without the word: ${del.status}`);
    assert(JSON.stringify(ids(await contactsOf(H.token))) === JSON.stringify(before), 'the book changed');
});

await test('43. Cross-owner: another owner\'s agent holding messages:send removes nothing from H\'s book', async () => {
    const theirs = await agentOf(B, 'bookremoverb', ['messages:send']);
    const del = await json(`/v1/contacts/${encodeURIComponent(hPersonId)}`, { method: 'DELETE', headers: auth(theirs.token) });
    assert(del.status === 404, `B's agent acts on B's own book, where the person is not: ${del.status}`);
    assert((await contactsOf(H.token)).some(c => c.contact_id === hPersonId), 'H\'s saved person is still there');
});

await test('44. Removing a blocked person who has a card is refused before anything is removed (the card stays)', async () => {
    // The card is saved first and the identity blocked later, as in 21. The removal answers 409
    // BLOCKED, and the refusal removes nothing: once the owner lifts the block in Messages, the row
    // carries the card's address and note again (secaudit 2026-10-31 inv-15).
    const email = `blockedcard-${Date.now()}@example.com`;
    const uname = `contxbc${Date.now()}`;
    const made = await json('/v1/contacts', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ name: 'Card Carla', email, note: 'keep me' }) });
    assert(made.status === 201, `save: ${made.status}`);
    const org = await json('/v1/organisms', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ name: 'Card Org', type: 'project', join_policy: 'invite_only', visibility: 'public' }) });
    assert(org.status === 201, `org ${org.status}`);
    const mint = await json(`/v1/organisms/${org.body.data.organism.id}/invitations/code`, {
        method: 'POST', headers: auth(A.token),
        body: JSON.stringify({ email, username: uname, code: 'SuperSecret99', display_name: 'Carla Real' }),
    });
    assert(mint.status === 201, `code mint ${mint.status}: ${JSON.stringify(mint.body.error)}`);
    await markEmailVerified(uname, email);
    const ghii = `${uname}@${NODE_ID}`;
    const block = await json(`/v1/messages/contacts/${encodeURIComponent(ghii)}/block`, { method: 'POST', headers: auth(A.token), body: '{}' });
    assert(block.status === 200, `block ${block.status}: ${JSON.stringify(block.body.error)}`);

    const del = await json(`/v1/contacts/${encodeURIComponent(ghii)}`, { method: 'DELETE', headers: auth(A.token) });
    assert(del.status === 409 && del.body.error?.code === 'BLOCKED', `expected 409 BLOCKED, got ${del.status} ${del.body.error?.code}`);
    const held = (await contactsOf(A.token, '?state=blocked')).find(c => c.contact_id === ghii);
    assert(!!held && held.state === 'blocked', `the block holds: ${JSON.stringify(held)}`);

    const lifted = await json(`/v1/messages/requests/${encodeURIComponent(ghii)}/accept`, { method: 'POST', headers: auth(A.token), body: '{}' });
    assert(lifted.status === 200, `lift the block: ${lifted.status}`);
    const row = (await contactsOf(A.token)).find(c => c.contact_id === ghii);
    assert(!!row && row.email === email && row.note === 'keep me', `the refused removal left the card: ${JSON.stringify(row)}`);
    // And with the block lifted, the removal the owner asked for goes through.
    const removed = await json(`/v1/contacts/${encodeURIComponent(ghii)}`, { method: 'DELETE', headers: auth(A.token) });
    assert(removed.status === 200, `removal after the block is lifted: ${removed.status}`);
    assert(!(await contactsOf(A.token)).some(c => c.email === email), 'the card is gone');
});

// -- The invitation to its end (Rule 2b): the invited person accepts the link, gets an account, proves
//    the address, and the inviter's book then holds that account where it held the address --

/** Prove `who`'s address the way the person does: a pending code, then POST /v1/ghii/email/confirm in their own session. */
async function confirmAddress(who: { name: string; token: string }, email: string) {
    const code = '573910';
    const verificationId = await seedEmailVerification(who.name, email, code);
    const ok = await json('/v1/ghii/email/confirm', { method: 'POST', headers: auth(who.token), body: JSON.stringify({ verification_id: verificationId, code }) });
    assert(ok.status === 200, `email confirm ${ok.status}: ${JSON.stringify(ok.body.error)}`);
}

await test('45. REST: the invited person accepts A\'s link, the account is made and signed in, and once the address is proven A\'s card for it is that account; the link works once', async () => {
    assert(acceptToken.length > 0 && inviteEmail.length > 0, 'test 25 minted the invitation');
    const username = `contxinv${Date.now()}`;
    const accept = await json(`/v1/invitations/${acceptToken}/accept`, { method: 'POST', body: JSON.stringify({ username, password: 'Invited-Ines-9x', display_name: 'Ines Joined' }) });
    assert(accept.status === 200 && accept.body.data.status === 'registered' && accept.body.data.created_account === true && accept.body.data.organism_id === null,
        `accept ${accept.status}: ${JSON.stringify(accept.body.error ?? accept.body.data)}`);
    const newcomer = { name: username, token: accept.body.data.token as string };
    const me = await json('/v1/ghii/me', { headers: auth(newcomer.token) });
    assert(me.status === 200 && JSON.stringify(me.body.data).includes(username), `the session is the new account: ${me.status}`);

    // The invitation is spent: the link answers 410 and A's row no longer shows it open.
    const again = await json(`/v1/invitations/${acceptToken}/accept`, { method: 'POST', body: JSON.stringify({ username: `${username}x`, password: 'Invited-Ines-9x' }) });
    assert(again.status === 410 && again.body.error?.code === 'INVITE_USED', `second accept → 410 INVITE_USED, got ${again.status} ${again.body.error?.code}`);
    const spent = (await contactsOf(A.token, '?include=invites')).find(c => c.email === inviteEmail);
    assert(!!spent && spent.invitation === null, `A's row no longer shows the invitation open: ${JSON.stringify(spent?.invitation)}`);
    const refusedName = await json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ username: `${username}x`, password: 'Invited-Ines-9x' }) });
    assert(refusedName.status === 401, `the refused second accept made no account: ${refusedName.status}`);

    await confirmAddress(newcomer, inviteEmail);
    const ghii = `${username}@${NODE_ID}`;
    const book = await contactsOf(A.token);
    const row = book.find(c => c.contact_id === ghii);
    assert(!!row && row.kind === 'ghii' && row.saved_name === 'Invited Ines' && row.relation === 'to invite' && row.email === inviteEmail,
        `A's card for the address is now the account: ${JSON.stringify(row ?? book.map(c => c.contact_id))}`);
    assert(!book.some(c => c.kind === 'mail' && c.email === inviteEmail), 'no second mail row for the same person');
});

await test('46. MCP: A\'s agent writes the person down and invites them over aimeat_contact_add and aimeat_contact_invite; the returned accept_url works, and the agent reads the person back as the new account', async () => {
    const J = await setupOwner('j');
    const bot = await agentOf(J, 'invitejoinbot', ['messages:send', 'contacts:read']);
    const email = `mcp-joiner-${Date.now()}@example.com`;
    const saved = await mcpCallAs(bot.gaii, bot.key, 'aimeat_contact_add', { name: 'Mika Mcp', email, relation: 'colleague' });
    assert(saved.result?.isError !== true, `aimeat_contact_add: ${JSON.stringify(saved.result ?? saved.error).slice(0, 200)}`);
    const inv = await mcpCallAs(bot.gaii, bot.key, 'aimeat_contact_invite', { email, message: 'Join me here' });
    assert(inv.result?.isError !== true, `aimeat_contact_invite: ${JSON.stringify(inv.result ?? inv.error).slice(0, 200)}`);
    const answer = JSON.parse(String(inv.result.content[0].text));
    assert(answer.status === 'invited' && answer.invitation.invited_by === J.name && typeof answer.accept_url === 'string', `invite answer: ${JSON.stringify(answer)}`);
    const token = new URL(answer.accept_url).searchParams.get('token') ?? '';

    const page = await json(`/v1/invitations/${token}`);
    assert(page.status === 200 && page.body.data.invitation.invited_by === J.name && page.body.data.invitation.email === email, `the link reads as J's invitation: ${page.status}`);
    const username = `contxmcpj${Date.now()}`;
    const accept = await json(`/v1/invitations/${token}/accept`, { method: 'POST', body: JSON.stringify({ username, password: 'Mika-Mcp-Joins-9x' }) });
    assert(accept.status === 200 && accept.body.data.status === 'registered' && accept.body.data.created_account === true, `accept ${accept.status}: ${JSON.stringify(accept.body.error ?? accept.body.data)}`);
    await confirmAddress({ name: username, token: accept.body.data.token as string }, email);

    const ghii = `${username}@${NODE_ID}`;
    const listed = await mcpCallAs(bot.gaii, bot.key, 'aimeat_contact_list', {});
    const text = String(listed.result?.content?.[0]?.text ?? '');
    assert(listed.result?.isError !== true && text.includes(ghii), `the agent reads the person as the new account over aimeat_contact_list: ${text.slice(0, 300)}`);
    const row = (await contactsOf(J.token)).find(c => c.contact_id === ghii);
    assert(!!row && row.saved_name === 'Mika Mcp' && row.relation === 'colleague', `J reads the card as the account: ${JSON.stringify(row)}`);
});

console.log(`\n${passed} passed, ${failed} failed, ${passed + failed} total`);
if (failed > 0) process.exit(1);

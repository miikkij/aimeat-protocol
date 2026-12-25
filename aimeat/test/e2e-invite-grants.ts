/**
 * @file e2e-invite-grants.ts
 * @description E2E for the rich name-invite + direct-add flows: invite-time org role + workspace
 *   grants (applied on accept), pending-invite edit (PATCH) + cancel (DELETE), DIRECT member add
 *   (active immediately, grants applied, notified), and the admin-wide ?all=1 workspace-access
 *   roster. Covers the guardrails: non-admin edits → 403, unknown workspace → 404, direct add of
 *   an existing member → 409, and the plain no-fields invite regression.
 * @version-history
 *   2026-12-25 — Rule 2b: the key list is read after each refused mint.
 *   2026-12-15 — Rule 2b: the edited invite read from the invitation list, refused invites and adds
 *     shown to leave the list and C's admin role as they were, minted keys read from the code list.
 *   2026-11-15 — Audit M148: test 6b has a plain member (B) try PATCH and DELETE on a pending
 *     invitation, which only the admin gate refuses (test 5's outsider is refused earlier).
 *   v1.0.0 — 2026-07-16 — Initial: invite-with-grants / direct-add / edit / cancel / all=1.
 *   v1.1.0 — 2026-08-11 — Tests 15-21 (H-28): a provisioned-code key hands out only what the person
 *     minting it holds. Plain membership opens that door and used to decide nothing else, so a member
 *     could mint a key granting the ADMIN role or a workspace they had no say over.
 *   v1.2.0 — 2026-10-06 — Only an owner mints a key (secaudit 2026-10 follow-up, A1): 19 and 20 assert
 *     that a plain member and an admin who is not an owner are refused, and the owner mints instead.
 */
// Run: cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=invite-grants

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

import { ownerSignIn } from './helpers/owner-login.js';

async function setupOwner(label: string) {
    const name = `invgr${label}${Date.now()}`;
    let reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: name, display_name: 'Invite Grants', password: 'InvGr1234' }) });
    // Registration is rate-limited per IP; creating several owners in a row can trip it.
    for (let i = 0; reg.status === 429 && i < 8; i++) {
        await new Promise(r => setTimeout(r, 1500));
        reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: name, display_name: 'Invite Grants', password: 'InvGr1234' }) });
    }
    assert(reg.status === 201, `ghii ${reg.status}`);
    const tok = await ownerSignIn(BASE, name, 'InvGr1234');
    return { name, token: tok.body.data.token as string };
}
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const hasNotif = async (token: string, type: string) => {
    const r = await json('/v1/notifications', { headers: auth(token) });
    return r.status === 200 && (r.body.data.notifications || []).some((n: any) => n.type === type);
};

console.log('\n=== AIMEAT Invite Grants + Direct Add E2E ===\n');

let A: Awaited<ReturnType<typeof setupOwner>>;   // creator (owns WS1 + WS2)
let B: Awaited<ReturnType<typeof setupOwner>>;   // invited with grants, edited, accepts
let C: Awaited<ReturnType<typeof setupOwner>>;   // cancel target, then DIRECT-added as admin
let D: Awaited<ReturnType<typeof setupOwner>>;   // pending invite upgraded by a direct add
let orgId = '';
const WS1 = 'ws-grants1';
const WS2 = 'ws-grants2';

await test('Setup owners A (creator) + B + C + D', async () => {
    A = await setupOwner('a'); B = await setupOwner('b'); C = await setupOwner('c'); D = await setupOwner('d');
});

await test('A creates an invite_only organism with two workspaces', async () => {
    const o = await json('/v1/organisms', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ name: 'Grants Org', description: 'x', type: 'project', join_policy: 'invite_only', visibility: 'public' }) });
    assert(o.status === 201, `org ${o.status}: ${JSON.stringify(o.body.error)}`);
    orgId = o.body.data.organism.id;
    const reg = await json('/v1/memory', {
        method: 'POST', headers: auth(A.token), body: JSON.stringify({
            key: `organism.${orgId}.meta.workspaces`,
            value: { workspaces: [
                { id: WS1, name: 'Grants One', createdAt: new Date().toISOString(), createdBy: A.name },
                { id: WS2, name: 'Grants Two', createdAt: new Date().toISOString(), createdBy: A.name },
            ] },
            visibility: 'private',
        }),
    });
    assert(reg.status === 200 || reg.status === 201, `registry ${reg.status}`);
    for (const ws of [WS1, WS2]) {
        const manifest = { manifestVersion: '1.0', id: orgId, name: ws, kind: 'project', status: 'active', objectTypes: [{ name: 'task', schemaRef: 'schema:task@1', namespace: 'shared.tasks', backing: 'memory', writeRole: 'member', cardinality: 'many', versioned: true, mode: 'records' }] };
        const mr = await json('/v1/memory', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ key: `organism.${orgId}.w.${ws}.meta.manifest`, value: manifest, visibility: 'private' }) });
        assert(mr.status === 200 || mr.status === 201, `manifest ${ws} ${mr.status}`);
    }
});

// ── Invite with role + workspace grants ──

await test('1. A invites B as admin with WS1 contributor + WS2 viewer', async () => {
    const r = await json(`/v1/organisms/${orgId}/invitations`, {
        method: 'POST', headers: auth(A.token),
        body: JSON.stringify({ invitee: B.name, role: 'admin', workspaces: [{ ws: WS1, role: 'contributor' }, { ws: WS2, role: 'viewer' }] }),
    });
    assert(r.status === 201 && r.body.data.status === 'invited', `invite ${r.status}: ${JSON.stringify(r.body.error)}`);
    assert(r.body.data.invitation.role === 'admin', `role should be admin, got ${r.body.data.invitation.role}`);
    assert((r.body.data.invitation.invitedWorkspaces || []).length === 2, 'carries both ws grants');
    assert(await hasNotif(B.token, 'organism_invitation'), 'B should have an invitation notification');
});

await test('2. Invitation list + /mine show the pending role and grants', async () => {
    const list = await json(`/v1/organisms/${orgId}/invitations`, { headers: auth(A.token) });
    const row = (list.body.data.invitations || []).find((m: any) => m.ghii === B.name);
    assert(row && row.role === 'admin' && (row.invitedWorkspaces || []).length === 2, `list row: ${JSON.stringify(row)}`);
    const mine = await json('/v1/organisms/invitations/mine', { headers: auth(B.token) });
    const m = (mine.body.data.invitations || []).find((x: any) => x.organism.id === orgId);
    assert(m && m.membership.role === 'admin', 'B sees the invited-as role');
});

await test('3. Inviting with an unknown workspace is refused (404 WORKSPACE_NOT_FOUND)', async () => {
    const r = await json(`/v1/organisms/${orgId}/invitations`, {
        method: 'POST', headers: auth(A.token),
        body: JSON.stringify({ invitee: C.name, workspaces: [{ ws: 'no-such-ws', role: 'viewer' }] }),
    });
    assert(r.status === 404 && r.body.error?.code === 'WORKSPACE_NOT_FOUND', `expected 404 WORKSPACE_NOT_FOUND, got ${r.status} ${r.body.error?.code}`);
    const list = await json(`/v1/organisms/${orgId}/invitations`, { headers: auth(A.token) });
    assert(!(list.body.data.invitations || []).some((m: any) => m.ghii === C.name), `the refused invite left no row for C: ${JSON.stringify(list.body.data.invitations)}`);
});

// ── Edit a pending invitation ──

await test('4. A edits the pending invite → role member, WS1 viewer only', async () => {
    const r = await json(`/v1/organisms/${orgId}/invitations/${encodeURIComponent(B.name)}`, {
        method: 'PATCH', headers: auth(A.token),
        body: JSON.stringify({ role: 'member', workspaces: [{ ws: WS1, role: 'viewer' }] }),
    });
    assert(r.status === 200, `patch ${r.status}: ${JSON.stringify(r.body.error)}`);
    assert(r.body.data.invitation.role === 'member', 'role edited to member');
    assert((r.body.data.invitation.invitedWorkspaces || []).length === 1 && r.body.data.invitation.invitedWorkspaces[0].ws === WS1, 'grants replaced');
    const list = await json(`/v1/organisms/${orgId}/invitations`, { headers: auth(A.token) });
    const row = (list.body.data.invitations || []).find((m: any) => m.ghii === B.name);
    assert(row && row.role === 'member' && (row.invitedWorkspaces || []).length === 1 && row.invitedWorkspaces[0].ws === WS1, `list row after the edit: ${JSON.stringify(row)}`);
});

await test('5. A non-admin cannot edit or cancel a pending invite (403)', async () => {
    const p = await json(`/v1/organisms/${orgId}/invitations/${encodeURIComponent(B.name)}`, { method: 'PATCH', headers: auth(C.token), body: JSON.stringify({ role: 'admin' }) });
    assert(p.status === 403, `patch expected 403, got ${p.status}`);
    const d = await json(`/v1/organisms/${orgId}/invitations/${encodeURIComponent(B.name)}`, { method: 'DELETE', headers: auth(C.token) });
    assert(d.status === 403, `delete expected 403, got ${d.status}`);
});

// ── Accept applies the (edited) rights ──

await test('6. B accepts → member role + WS1 viewer grant applied', async () => {
    const r = await json(`/v1/organisms/${orgId}/invitations/accept`, { method: 'POST', headers: auth(B.token), body: '{}' });
    assert(r.status === 200 && r.body.data.status === 'joined', `accept ${r.status}: ${JSON.stringify(r.body.error)}`);
    assert((r.body.data.workspaces || []).includes(WS1), `accept response lists granted ws: ${JSON.stringify(r.body.data.workspaces)}`);
    const m = await json(`/v1/organisms/${orgId}/members`, { headers: auth(A.token) });
    const row = (m.body.data.members || []).find((x: any) => x.ghii === B.name);
    assert(row && row.status === 'active' && row.role === 'member', `B active member: ${JSON.stringify(row)}`);
    const acc = await json(`/v1/organisms/${orgId}/workspace-access?ws=${WS1}`, { headers: auth(A.token) });
    const wsRow = (acc.body.data.members || []).find((x: any) => x.owner === B.name);
    assert(wsRow && wsRow.role === 'viewer' && wsRow.source === 'invite', `WS1 roster has B as viewer via invite: ${JSON.stringify(wsRow)}`);
    const acc2 = await json(`/v1/organisms/${orgId}/workspace-access?ws=${WS2}`, { headers: auth(A.token) });
    assert(!(acc2.body.data.members || []).some((x: any) => x.owner === B.name), 'WS2 grant was removed by the PATCH — must NOT be applied');
});

// Test 5 used C, an outsider at that point, so its 403 came from the membership gate. B is now a
// plain member: the PATCH and DELETE must still refuse B, which only the admin gate does.
await test('6b. A plain member (B) cannot edit or cancel a pending invite (403 ACCESS_DENIED)', async () => {
    const inv = await json(`/v1/organisms/${orgId}/invitations`, { method: 'POST', headers: auth(A.token), body: JSON.stringify({ invitee: D.name, role: 'member' }) });
    assert(inv.status === 201, `invite D ${inv.status}: ${JSON.stringify(inv.body.error)}`);
    const path = `/v1/organisms/${orgId}/invitations/${encodeURIComponent(D.name)}`;
    const p = await json(path, { method: 'PATCH', headers: auth(B.token), body: JSON.stringify({ role: 'admin', workspaces: [{ ws: WS1, role: 'contributor' }] }) });
    assert(p.status === 403 && p.body.error?.code === 'ACCESS_DENIED', `member PATCH: ${p.status} ${p.body.error?.code}`);
    const d = await json(path, { method: 'DELETE', headers: auth(B.token) });
    assert(d.status === 403 && d.body.error?.code === 'ACCESS_DENIED', `member DELETE: ${d.status} ${d.body.error?.code}`);
    const list = await json(`/v1/organisms/${orgId}/invitations`, { headers: auth(A.token) });
    const row = (list.body.data.invitations || []).find((m: any) => m.ghii === D.name);
    assert(row && row.role === 'member' && (row.invitedWorkspaces || []).length === 0, `D's invite is unchanged: ${JSON.stringify(row)}`);
    const cancel = await json(path, { method: 'DELETE', headers: auth(A.token) });
    assert(cancel.status === 200, `A cancels D's invite: ${cancel.status}`);
});

// ── Cancel a pending invitation ──

await test('7. A invites C then cancels → C cannot accept (404), C notified', async () => {
    const inv = await json(`/v1/organisms/${orgId}/invitations`, { method: 'POST', headers: auth(A.token), body: JSON.stringify({ invitee: C.name }) });
    assert(inv.status === 201, `invite C ${inv.status}`);
    const del = await json(`/v1/organisms/${orgId}/invitations/${encodeURIComponent(C.name)}`, { method: 'DELETE', headers: auth(A.token) });
    assert(del.status === 200 && del.body.data.status === 'cancelled', `cancel ${del.status}: ${JSON.stringify(del.body.error)}`);
    const acc = await json(`/v1/organisms/${orgId}/invitations/accept`, { method: 'POST', headers: auth(C.token), body: '{}' });
    assert(acc.status === 404, `accept after cancel expected 404, got ${acc.status}`);
    assert(await hasNotif(C.token, 'organism_invitation_cancelled'), 'C should have a cancellation notification');
    const again = await json(`/v1/organisms/${orgId}/invitations/${encodeURIComponent(C.name)}`, { method: 'DELETE', headers: auth(A.token) });
    assert(again.status === 404, `second cancel expected 404, got ${again.status}`);
});

// ── Direct add ──

await test('8. A DIRECT-adds C as admin with WS2 contributor → active immediately, notified', async () => {
    const r = await json(`/v1/organisms/${orgId}/members`, {
        method: 'POST', headers: auth(A.token),
        body: JSON.stringify({ ghii: C.name, role: 'admin', workspaces: [{ ws: WS2, role: 'contributor' }] }),
    });
    assert(r.status === 201 && r.body.data.status === 'added', `add ${r.status}: ${JSON.stringify(r.body.error)}`);
    const m = await json(`/v1/organisms/${orgId}/members`, { headers: auth(A.token) });
    const row = (m.body.data.members || []).find((x: any) => x.ghii === C.name);
    assert(row && row.status === 'active' && row.role === 'admin', `C active admin: ${JSON.stringify(row)}`);
    const org = await json(`/v1/organisms/${orgId}`, { headers: auth(A.token) });
    assert((org.body.data.organism.admins || []).includes(C.name), 'organism.admins includes C');
    const acc = await json(`/v1/organisms/${orgId}/workspace-access?ws=${WS2}`, { headers: auth(A.token) });
    const wsRow = (acc.body.data.members || []).find((x: any) => x.owner === C.name);
    assert(wsRow && wsRow.role === 'contributor', `WS2 roster has C as contributor: ${JSON.stringify(wsRow)}`);
    assert(await hasNotif(C.token, 'organism_member_added'), 'C should have an added notification');
});

await test('9. Direct-adding an existing member is refused (409 ALREADY_MEMBER)', async () => {
    const r = await json(`/v1/organisms/${orgId}/members`, { method: 'POST', headers: auth(A.token), body: JSON.stringify({ ghii: C.name }) });
    assert(r.status === 409 && r.body.error?.code === 'ALREADY_MEMBER', `expected 409 ALREADY_MEMBER, got ${r.status} ${r.body.error?.code}`);
    const members = await json(`/v1/organisms/${orgId}/members`, { headers: auth(A.token) });
    const c = (members.body.data.members || []).find((m: any) => m.ghii === C.name);
    assert(c?.role === 'admin', `C keeps the admin role after the refused add: ${JSON.stringify(c)}`);
});

await test('10. A member (B, non-admin) cannot direct-add (403)', async () => {
    const r = await json(`/v1/organisms/${orgId}/members`, { method: 'POST', headers: auth(B.token), body: JSON.stringify({ ghii: D.name }) });
    assert(r.status === 403, `expected 403, got ${r.status}`);
});

await test('11. A pending invite is upgraded in place by a direct add', async () => {
    const inv = await json(`/v1/organisms/${orgId}/invitations`, { method: 'POST', headers: auth(A.token), body: JSON.stringify({ invitee: D.name, role: 'member' }) });
    assert(inv.status === 201, `invite D ${inv.status}`);
    const add = await json(`/v1/organisms/${orgId}/members`, { method: 'POST', headers: auth(A.token), body: JSON.stringify({ ghii: D.name, role: 'member', workspaces: [{ ws: WS1, role: 'viewer' }] }) });
    assert(add.status === 201, `add over pending ${add.status}: ${JSON.stringify(add.body.error)}`);
    const m = await json(`/v1/organisms/${orgId}/members`, { headers: auth(A.token) });
    const rows = (m.body.data.members || []).filter((x: any) => x.ghii === D.name);
    assert(rows.length === 1 && rows[0].status === 'active', `exactly one ACTIVE membership row for D: ${JSON.stringify(rows)}`);
    const pend = await json(`/v1/organisms/${orgId}/invitations`, { headers: auth(A.token) });
    assert(!(pend.body.data.invitations || []).some((x: any) => x.ghii === D.name), 'no pending invitation left for D');
});

// ── Plain invite regression + ?all=1 rosters ──

await test('12. Plain invite without role/workspaces still works (regression)', async () => {
    const org2 = await json('/v1/organisms', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ name: 'Plain Org', type: 'project', join_policy: 'invite_only', visibility: 'public' }) });
    assert(org2.status === 201, `org2 ${org2.status}`);
    const id2 = org2.body.data.organism.id;
    const inv = await json(`/v1/organisms/${id2}/invitations`, { method: 'POST', headers: auth(A.token), body: JSON.stringify({ invitee: B.name }) });
    assert(inv.status === 201 && inv.body.data.invitation.role === 'member', `plain invite ${inv.status}: role=${inv.body.data?.invitation?.role}`);
    const acc = await json(`/v1/organisms/${id2}/invitations/accept`, { method: 'POST', headers: auth(B.token), body: '{}' });
    assert(acc.status === 200 && acc.body.data.status === 'joined', `plain accept ${acc.status}`);
});

await test('13. ?all=1 rosters ALL workspaces for an org admin who owns none', async () => {
    // C is an org admin but created neither workspace — the admin-wide all=1 must still list both.
    const r = await json(`/v1/organisms/${orgId}/workspace-access?all=1`, { headers: auth(C.token) });
    assert(r.status === 200, `all=1 ${r.status}: ${JSON.stringify(r.body.error)}`);
    const ids = (r.body.data.workspaces || []).map((w: any) => w.ws);
    assert(ids.includes(WS1) && ids.includes(WS2), `admin sees both rosters, got ${JSON.stringify(ids)}`);
    const ws1 = (r.body.data.workspaces || []).find((w: any) => w.ws === WS1);
    assert((ws1.members || []).some((x: any) => x.owner === B.name), 'WS1 roster carries B');
});

await test('14. ?all=1 stays scoped to owned workspaces for a plain member', async () => {
    const r = await json(`/v1/organisms/${orgId}/workspace-access?all=1`, { headers: auth(B.token) });
    assert(r.status === 200, `all=1 member ${r.status}`);
    assert((r.body.data.workspaces || []).length === 0, `plain member (owns no ws) sees none, got ${JSON.stringify(r.body.data.workspaces)}`);
});

// ── H-28: a provisioned-code key hands out only what the person minting it holds ──
// Since 2026-10-06 only an owner of the organism mints a key (secaudit 2026-10 follow-up, A1): a key
// makes an account on the node. What the key may GRANT is still asked separately, because the grant is
// written on the workspace CREATOR's behalf and looks legitimate after the fact. B is a plain member
// here; C is an org admin; A created the organism, WS1 and WS2.

const KEY_STEM = `keyuser${Date.now()}`;
/** Each key provisions a real account, so every mint that can succeed gets its own name + address. */
const mintKey = (token: string, org: string, who: string, extra: Record<string, unknown> = {}) =>
    json(`/v1/organisms/${org}/invitations/code`, {
        method: 'POST', headers: auth(token),
        body: JSON.stringify({ email: `${KEY_STEM}${who}@example.test`, username: `${KEY_STEM}${who}`, code: 'keycode-12345', ...extra }),
    });
/** The address of every key that waits in the organism, as its owner reads them. */
const keyAddresses = async (): Promise<string[]> => {
    const r = await json(`/v1/organisms/${orgId}/invitations/code?all=1`, { headers: auth(A.token) });
    assert(r.status === 200, `keys ${r.status}`);
    return r.body.data.items.map((i: any) => i.email);
};
/** Cancelling an un-activated key deletes the provisioned account and frees the minter's quota slot. */
const cancelKey = async (token: string, org: string, invId: string) => {
    const r = await json(`/v1/organisms/${org}/invitations/code/${invId}/cancel`, { method: 'POST', headers: auth(token), body: '{}' });
    assert(r.status === 200, `cancel ${r.status}: ${JSON.stringify(r.body.error)}`);
};

await test('15. A plain member cannot mint a key that grants the ADMIN role (403)', async () => {
    const r = await mintKey(B.token, orgId, 'a', { org_role: 'admin' });
    assert(r.status === 403, `expected 403, got ${r.status}: ${JSON.stringify(r.body.error)}`);
    assert(!(await keyAddresses()).includes(`${KEY_STEM}a@example.test`), 'the refused key is in the list');
});

await test('16. A plain member cannot mint a key granting a workspace they do not control (403)', async () => {
    const r = await mintKey(B.token, orgId, 'a', { workspaces: [{ ws: WS1, role: 'contributor' }] });
    assert(r.status === 403, `expected 403, got ${r.status}: ${JSON.stringify(r.body.error)}`);
    assert(!(await keyAddresses()).includes(`${KEY_STEM}a@example.test`), 'the refused key is in the list');
});

await test('17. A key naming a workspace that does not exist is refused (404)', async () => {
    // The owner asks, so the refusal is about the workspace, not about who may mint.
    const r = await mintKey(A.token, orgId, 'a', { workspaces: [{ ws: 'no-such-ws', role: 'viewer' }] });
    assert(r.status === 404, `expected 404, got ${r.status}: ${JSON.stringify(r.body.error)}`);
});

await test('18. A non-member cannot mint a key at all (403, cross-owner)', async () => {
    const outsider = await json('/v1/organisms', { method: 'POST', headers: auth(C.token), body: JSON.stringify({ name: 'Outsider Org', type: 'project', join_policy: 'invite_only', visibility: 'private' }) });
    assert(outsider.status === 201, `org ${outsider.status}`);
    const r = await mintKey(B.token, outsider.body.data.organism.id, 'a');
    assert(r.status === 403, `expected 403, got ${r.status}: ${JSON.stringify(r.body.error)}`);
});

await test('19. A plain member cannot mint even an ordinary key (403), and the refusals provisioned nothing', async () => {
    // Only an owner of the organism mints since 2026-10-06 (secaudit 2026-10 follow-up, A1).
    const refused = await mintKey(B.token, orgId, 'a');
    assert(refused.status === 403, `a plain member minted a key: ${refused.status} ${JSON.stringify(refused.body?.error)}`);
    // Same username the refused attempts used: the owner's 201 proves none of them created an account
    // on the way to being refused (a taken name answers 409 NAME_TAKEN).
    const r = await mintKey(A.token, orgId, 'a');
    assert(r.status === 201, `expected 201, got ${r.status}: ${JSON.stringify(r.body.error)}`);
    assert(r.body.data.invitation.org_role === 'member', `key grants member, got ${r.body.data.invitation.org_role}`);
    const codes = await json(`/v1/organisms/${orgId}/invitations/code`, { headers: auth(A.token) });
    assert((codes.body.data.items || []).some((i: any) => i.id === r.body.data.invitation.id), `the minted key is listed: ${JSON.stringify(codes.body.data ?? codes.body.error)}`);
    await cancelKey(A.token, orgId, r.body.data.invitation.id);
});

await test('20. An admin who is not an owner cannot mint; the owner grants a workspace a member created', async () => {
    const manifest = { objectTypes: [{ name: 'task', schemaRef: 'schema:task@1', namespace: 'shared.tasks', backing: 'memory', writeRole: 'member', cardinality: 'many', versioned: true, mode: 'records' }] };
    const mk = await json(`/v1/organisms/${orgId}/workspaces`, { method: 'POST', headers: auth(B.token), body: JSON.stringify({ name: 'B Own WS', manifest }) });
    assert(mk.status === 201, `B creates a workspace ${mk.status}: ${JSON.stringify(mk.body.error)}`);
    const bWs = mk.body.data.ws as string;
    const byMember = await mintKey(B.token, orgId, 'b', { workspaces: [{ ws: bWs, role: 'contributor' }] });
    assert(byMember.status === 403, `the workspace's creator, a plain member, minted a key: ${byMember.status}`);
    const byAdmin = await mintKey(C.token, orgId, 'b');
    assert(byAdmin.status === 403, `an org admin who is not an owner minted a key: ${byAdmin.status}`);
    const r = await mintKey(A.token, orgId, 'b', { workspaces: [{ ws: bWs, role: 'contributor' }] });
    assert(r.status === 201, `expected 201, got ${r.status}: ${JSON.stringify(r.body.error)}`);
    assert((r.body.data.workspaces || []).includes(bWs), `the grant was applied: ${JSON.stringify(r.body.data.workspaces)}`);
    const codes = await json(`/v1/organisms/${orgId}/invitations/code`, { headers: auth(A.token) });
    assert((codes.body.data.items || []).some((i: any) => i.id === r.body.data.invitation.id), `the minted key is listed: ${JSON.stringify(codes.body.data ?? codes.body.error)}`);
    await cancelKey(A.token, orgId, r.body.data.invitation.id);
});

await test('21. The creator still mints an admin key with a workspace grant (regression)', async () => {
    const r = await mintKey(A.token, orgId, 'c', { org_role: 'admin', workspaces: [{ ws: WS1, role: 'viewer' }] });
    assert(r.status === 201, `expected 201, got ${r.status}: ${JSON.stringify(r.body.error)}`);
    assert(r.body.data.invitation.org_role === 'admin', `key grants admin, got ${r.body.data.invitation.org_role}`);
    assert((r.body.data.workspaces || []).includes(WS1), `WS1 granted: ${JSON.stringify(r.body.data.workspaces)}`);
    const codes = await json(`/v1/organisms/${orgId}/invitations/code`, { headers: auth(A.token) });
    assert((codes.body.data.items || []).some((i: any) => i.id === r.body.data.invitation.id), `the minted key is listed: ${JSON.stringify(codes.body.data ?? codes.body.error)}`);
    await cancelKey(A.token, orgId, r.body.data.invitation.id);
});

console.log(`\n${passed} passed, ${failed} failed, ${passed + failed} total`);
if (failed > 0) process.exit(1);

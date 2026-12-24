/**
 * @file test/e2e-invitation-rights.ts
 * @description What an emailed organism invitation still opens after something changed since it was
 *   sent: the invited person was blocked, the inviter lost the right to invite, or the same link is
 *   accepted several times at once. Each refusal stands beside the use it must not break: a person
 *   whose block was lifted joins, and an invitation from an admin who is still one opens as before.
 *
 *   The same rule for every kind of invitation: emailed, by name, and to a contact. It waits while its
 *   sender's account is deactivated, it has ended when the sender may no longer invite, the list says
 *   which, and an edit by a present admin renews it. Erasing the sender ends what they had sent. An
 *   accept and an approved join request write the membership the same way.
 *
 *   The member limit holds for every way in, and a refused invitation is kept.
 *
 *   An invitation adds rights and never lowers one: a contributor who accepts one as viewer still writes.
 * @structure helpers · the block · the inviter's right · one use · every kind · one membership · erasure ·
 *   the member limit · no lowering
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=invitation-rights
 * @version-history
 *   2026-12-24 — Tests 19 and 20: an accepted invitation never lowers a workspace role (security review,
 *     item 37.6; Jouni, 2026-12-24).
 *   2026-12-22 — Tests 16 to 18: the member limit (coherence C6).
 *   2026-12-22 — Tests 6 to 15: named and contact invitations, the mark and the renewal, the membership
 *     an accept writes, the end date and the erasure of the sender (coherence C1 to C4, F-7e7ef5d457,
 *     F-85759350bd).
 *   2026-12-22 — Initial (security review portion 37).
 */
import { markEmailVerified } from './helpers/verified-email.js';
import { ownerSignIn } from './helpers/owner-login.js';
import { callTool, makeAgent, openSession } from './helpers/mcp-session.js';
import { assert, BASE, finish, json, test } from './helpers/harness.js';

const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const tokenFrom = (url: string) => new URL(url).searchParams.get('token') || '';
const PASSWORD = 'InvPass1234';
interface Account { name: string; token: string; email: string }

/** An account whose address is proven, so it may accept an invitation to that address signed in. */
async function account(label: string): Promise<Account> {
    const name = `ivr${label}${Date.now()}`;
    const email = `${name}@example.com`;
    const reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: name, display_name: label, password: PASSWORD }) });
    assert(reg.status === 201, `account ${label}: ${reg.status} ${JSON.stringify(reg.body.error)}`);
    await markEmailVerified(name, email);
    const signedIn = await ownerSignIn(BASE, name, PASSWORD);
    return { name, token: signedIn.body.data.token as string, email };
}

console.log('\n=== AIMEAT Invitation Rights E2E ===\n');

let alice: Account; let orgId = '';
const made: string[] = [];

async function invite(by: Account, email: string, orgRole: 'member' | 'admin' = 'member'): Promise<string> {
    const r = await json(`/v1/organisms/${orgId}/invitations/email`, { method: 'POST', headers: auth(by.token), body: JSON.stringify({ email, orgRole }) });
    assert(r.status === 201, `invite ${email}: ${r.status} ${JSON.stringify(r.body.error)}`);
    return tokenFrom(r.body.data.accept_url);
}
const accept = (token: string, by: Account) => json(`/v1/invitations/${token}/accept`, { method: 'POST', headers: auth(by.token), body: '{}' });
async function memberRow(name: string): Promise<any> {
    const m = await json(`/v1/organisms/${orgId}/members`, { headers: auth(alice.token) });
    assert(m.status === 200, `members ${m.status}`);
    return (m.body.data.members as any[]).find(x => x.ghii === name);
}
async function addMember(person: Account, role: 'member' | 'admin'): Promise<void> {
    const joined = await accept(await invite(alice, person.email, role), person);
    assert(joined.status === 200, `${person.name} joins: ${joined.status} ${JSON.stringify(joined.body.error)}`);
}

await test('Setup: alice has an organism', async () => {
    alice = await account('alice');
    const o = await json('/v1/organisms', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ name: 'Rights', type: 'project', join_policy: 'invite_only', visibility: 'private' }) });
    assert(o.status === 201, `organism ${o.status}`);
    orgId = o.body.data.organism.id;
});

// ── The block ──
await test('1. A blocked person cannot lift the block with an emailed invitation sent before it', async () => {
    const bob = await account('bob'); made.push(bob.name);
    await addMember(bob, 'member');
    const unused = await invite(alice, bob.email, 'admin');
    const ban = await json(`/v1/organisms/${orgId}/members/${bob.name}?ban=1`, { method: 'DELETE', headers: auth(alice.token) });
    assert(ban.status === 200, `block ${ban.status}`);
    const r = await accept(unused, bob);
    assert(r.status === 403 && r.body.error?.code === 'BANNED', `expected 403 BANNED, got ${r.status} ${JSON.stringify(r.body.error ?? r.body.data)}`);
    assert((await json(`/v1/organisms/${orgId}`, { headers: auth(bob.token) })).status !== 200, 'the blocked person still opens the private organism');
    const lifted = await json(`/v1/organisms/${orgId}/members/${bob.name}/unban`, { method: 'POST', headers: auth(alice.token), body: '{}' });
    assert(lifted.status === 200, `lift ${lifted.status}`);
    const again = await accept(unused, bob);
    assert(again.status === 200, `after the block is lifted the same invitation opens: ${again.status} ${JSON.stringify(again.body.error)}`);
});

// ── The inviter's right ──
await test('2. A removed admin does not come back with an admin invitation they sent themselves', async () => {
    const carol = await account('carol'); made.push(carol.name);
    await addMember(carol, 'admin');
    const second = await account('carolb'); made.push(second.name);
    const kept = await invite(carol, second.email, 'admin');
    const out = await json(`/v1/organisms/${orgId}/members/${carol.name}`, { method: 'DELETE', headers: auth(alice.token) });
    assert(out.status === 200, `remove ${out.status}`);
    const r = await accept(kept, second);
    assert(r.status === 410 && r.body.error?.code === 'INVITE_NOT_VALID', `the removed admin's invitation still made an admin: ${r.status} ${JSON.stringify(r.body.data ?? r.body.error)}`);
    assert(!(await memberRow(second.name)), 'the second account is a member');
});

await test('3. A demoted admin\'s invitation does not make an admin', async () => {
    const dave = await account('dave'); made.push(dave.name);
    await addMember(dave, 'admin');
    const other = await account('daveb'); made.push(other.name);
    const kept = await invite(dave, other.email, 'admin');
    const down = await json(`/v1/organisms/${orgId}/admins/${dave.name}`, { method: 'DELETE', headers: auth(alice.token) });
    assert(down.status === 200, `demote ${down.status} ${JSON.stringify(down.body.error)}`);
    await accept(kept, other);
    assert((await memberRow(other.name))?.role !== 'admin', 'the demoted admin made an admin');
});

await test('4. usage: an invitation from an admin who is still one opens with its role', async () => {
    const erin = await account('erin'); made.push(erin.name);
    await addMember(erin, 'admin');
    const frank = await account('frank'); made.push(frank.name);
    const r = await accept(await invite(erin, frank.email, 'admin'), frank);
    assert(r.status === 200, `accept ${r.status} ${JSON.stringify(r.body.error)}`);
    assert((await memberRow(frank.name))?.role === 'admin', 'the invited admin is an admin');
});

// ── One use ──
await test('5. One link accepted by several new people at once makes one account', async () => {
    const link = await invite(alice, `many.${Date.now()}@example.com`);
    const names = [1, 2, 3, 4].map(n => `ivrmany${n}x${Date.now()}`);
    const all = await Promise.all(names.map(username => json(`/v1/invitations/${link}/accept`, { method: 'POST', body: JSON.stringify({ username, password: PASSWORD }) })));
    const tokens = all.map((r, i) => ({ name: names[i], r })).filter(x => x.r.status === 200);
    for (const x of tokens) await json(`/v1/owners/${x.name}`, { method: 'DELETE', headers: auth(x.r.body.data.token) });
    assert(tokens.length === 1, `one link made ${tokens.length} accounts: ${all.map(r => r.status).join(', ')}`);
});

// ── The same rule for every kind of invitation ──
/** Refused with this status and code, and `who` is still no member of the organism. */
async function refusedJoin(r: { status: number; body: any }, status: number, code: string, who: string): Promise<void> {
    assert(r.status === status && r.body.error?.code === code, `expected ${status} ${code}, got ${r.status} ${JSON.stringify(r.body.error ?? r.body.data)}`);
    assert((await memberRow(who))?.status !== 'active', `${who} is a member after the refusal`);
}
async function inviteName(by: Account, who: Account, body: Record<string, unknown> = {}, org = orgId): Promise<void> {
    const r = await json(`/v1/organisms/${org}/invitations`, { method: 'POST', headers: auth(by.token), body: JSON.stringify({ invitee: who.name, ...body }) });
    assert(r.status === 201, `invite ${who.name}: ${r.status} ${JSON.stringify(r.body.error)}`);
}
const acceptName = (by: Account, org = orgId) => json(`/v1/organisms/${org}/invitations/accept`, { method: 'POST', headers: auth(by.token), body: '{}' });
async function pendingOf(kind: 'name' | 'email', who: Account): Promise<any> {
    const r = await json(`/v1/organisms/${orgId}/invitations${kind === 'email' ? '/email' : ''}`, { headers: auth(alice.token) });
    assert(r.status === 200, `list ${kind}: ${r.status}`);
    return (r.body.data.invitations as any[]).find(i => (kind === 'email' ? i.email === who.email : i.ghii === who.name));
}
async function person(label: string): Promise<Account> { const p = await account(label); made.push(p.name); return p; }
async function setAccount(name: string, act: 'disable' | 'enable'): Promise<void> {
    const r = await json(`/v1/admin/owners/${name}/${act}`, { method: 'POST', headers: auth(alice.token) });
    assert(r.status === 200, `${act} ${name}: ${r.status} ${JSON.stringify(r.body.error)}`);
}

await test('6. While the sender\'s account is deactivated an emailed, a named and a contact invitation wait, and they open when it is active again', async () => {
    const [erin, viaMail, viaName] = [await person('erin6'), await person('mail6'), await person('name6')];
    await addMember(erin, 'admin');
    const link = await invite(erin, viaMail.email);
    await inviteName(erin, viaName);
    // A contact invitation goes to an address with no account here, so this one is accepted by a new person.
    const contactMail = `contact6.${Date.now()}@example.com`;
    const c = await json('/v1/contacts/invite', { method: 'POST', headers: auth(erin.token), body: JSON.stringify({ email: contactMail }) });
    assert(c.status === 201, `contact invitation ${c.status}: ${JSON.stringify(c.body.error)}`);
    const contactLink = tokenFrom(c.body.data.accept_url);
    const newcomer = `ivrnew6${Date.now()}`;
    const acceptContact = () => json(`/v1/invitations/${contactLink}/accept`, { method: 'POST', body: JSON.stringify({ username: newcomer, password: PASSWORD }) });

    await setAccount(erin.name, 'disable');
    await refusedJoin(await accept(link, viaMail), 403, 'INVITE_WAITS', viaMail.name);
    await refusedJoin(await acceptName(viaName), 403, 'INVITE_WAITS', viaName.name);
    const waits = await acceptContact();
    assert(waits.status === 403 && waits.body.error?.code === 'INVITE_WAITS', `contact: ${waits.status} ${JSON.stringify(waits.body.error ?? waits.body.data)}`);
    assert((await json(`/v1/ghii/${newcomer}`)).status === 404, 'the refused contact accept made an account');
    assert((await pendingOf('email', viaMail))?.inviter_standing === 'waits', `the emailed row says it waits: ${JSON.stringify(await pendingOf('email', viaMail))}`);
    assert((await pendingOf('name', viaName))?.inviter_standing === 'waits', `the named row says it waits: ${JSON.stringify(await pendingOf('name', viaName))}`);

    await setAccount(erin.name, 'enable');
    const [m, n, k] = [await accept(link, viaMail), await acceptName(viaName), await acceptContact()];
    assert(m.status === 200 && n.status === 200 && k.status === 200, `after the account is active again: ${m.status} ${n.status} ${k.status} ${JSON.stringify(k.body.error)}`);
    made.push(newcomer);
    assert((await memberRow(viaMail.name))?.status === 'active' && (await memberRow(viaName.name))?.status === 'active', 'both are members');
});

await test('7. A removed admin\'s named invitation ends, the list says so, and a present admin renews it by editing it', async () => {
    const [dave, bob] = [await person('dave7'), await person('bob7')];
    await addMember(dave, 'admin');
    await inviteName(dave, bob, { role: 'admin' });
    assert((await pendingOf('name', bob))?.inviter_standing === 'ok', 'the sender is an admin now');
    const out = await json(`/v1/organisms/${orgId}/members/${dave.name}`, { method: 'DELETE', headers: auth(alice.token) });
    assert(out.status === 200, `remove ${out.status}`);
    await refusedJoin(await acceptName(bob), 410, 'INVITE_NOT_VALID', bob.name);
    assert((await pendingOf('name', bob))?.inviter_standing === 'ended', 'the row stays in the list, marked');
    const edit = await json(`/v1/organisms/${orgId}/invitations/${bob.name}`, { method: 'PATCH', headers: auth(alice.token), body: JSON.stringify({ role: 'member' }) });
    assert(edit.status === 200, `edit ${edit.status} ${JSON.stringify(edit.body.error)}`);
    assert((await pendingOf('name', bob))?.inviter_standing === 'ok', 'the edit made alice its sender');
    const r = await acceptName(bob);
    assert(r.status === 200, `the renewed invitation opens: ${r.status} ${JSON.stringify(r.body.error)}`);
    assert((await memberRow(bob.name))?.role === 'member', 'with the role the renewal gave');
});

await test('8. An emailed invitation of an admin who left ends the same way, and an edit renews it', async () => {
    const [carol, bob] = [await person('carol8'), await person('bob8')];
    await addMember(carol, 'admin');
    const link = await invite(carol, bob.email, 'admin');
    const left = await json(`/v1/organisms/${orgId}/leave`, { method: 'POST', headers: auth(carol.token), body: '{}' });
    assert(left.status === 200, `leave ${left.status} ${JSON.stringify(left.body.error)}`);
    const look = await json(`/v1/invitations/${link}`);
    assert(look.status === 410 && look.body.error?.code === 'INVITE_NOT_VALID', `the page behind the link: ${look.status} ${JSON.stringify(look.body.error)}`);
    // A browser keeps a 410 that says nothing about caching, and the renewed link would stay closed in it.
    const kept = (await fetch(`${BASE}/v1/invitations/${link}`)).headers.get('cache-control');
    assert(kept === 'no-store', `the browser may keep the refusal: ${kept}`);
    await refusedJoin(await accept(link, bob), 410, 'INVITE_NOT_VALID', bob.name);
    const row = await pendingOf('email', bob);
    assert(row?.inviter_standing === 'ended', `the list marks it: ${JSON.stringify(row)}`);
    const edit = await json(`/v1/organisms/${orgId}/invitations/email/${row.id}`, { method: 'PATCH', headers: auth(alice.token), body: JSON.stringify({ orgRole: 'member' }) });
    assert(edit.status === 200, `edit ${edit.status} ${JSON.stringify(edit.body.error)}`);
    const r = await accept(link, bob);
    assert(r.status === 200, `the same link opens after the renewal: ${r.status} ${JSON.stringify(r.body.error)}`);
    assert((await memberRow(bob.name))?.role === 'member', 'with the role the renewal gave');
});

await test('9. MCP: the admin\'s agent reads the mark of an emailed invitation and renews a named one', async () => {
    const [dave, bob, viaMail] = [await person('dave9'), await person('bob9'), await person('mail9')];
    await addMember(dave, 'admin');
    await inviteName(dave, bob);
    await invite(dave, viaMail.email);
    const down = await json(`/v1/organisms/${orgId}/admins/${dave.name}`, { method: 'DELETE', headers: auth(alice.token) });
    assert(down.status === 200, `demote ${down.status}`);
    const agent = await openSession(BASE, (await makeAgent(BASE, alice, ['organism:read', 'organism:invite'])).token);
    const list = await callTool(agent, 'aimeat_organism_invitations_email', { organism_id: orgId });
    assert(!list.isError, `list: ${list.text}`);
    const rows = (Array.isArray(list.data) ? list.data : list.data.invitations) as any[];   // the node tool answers the list, the CLI handler the route's body
    const row = rows.find(i => i.email === viaMail.email);
    assert(row?.inviter_standing === 'ended', `the tool marks it: ${JSON.stringify(row)}`);
    await refusedJoin(await acceptName(bob), 410, 'INVITE_NOT_VALID', bob.name);
    const edit = await callTool(agent, 'aimeat_organism_invitation_update', { organism_id: orgId, invitee: bob.name, role: 'member' });
    assert(!edit.isError, `renew: ${edit.text}`);
    assert((await pendingOf('name', bob))?.inviter_standing === 'ok', 'the agent\'s edit renewed it in its owner\'s name');
    const r = await acceptName(bob);
    assert(r.status === 200, `the renewed invitation opens: ${r.status} ${JSON.stringify(r.body.error)}`);
});

await test('10. usage: handing the organism over keeps the invitations of the person who was its owner', async () => {
    const [olga, heir, bob] = [await person('olga10'), await person('heir10'), await person('bob10')];
    const o = await json('/v1/organisms', { method: 'POST', headers: auth(olga.token), body: JSON.stringify({ name: 'Handed over', type: 'project', join_policy: 'open', visibility: 'public' }) });
    assert(o.status === 201, `organism ${o.status}`);
    const org = o.body.data.organism.id as string;
    assert((await json(`/v1/organisms/${org}/join`, { method: 'POST', headers: auth(heir.token), body: '{}' })).status === 201, 'the heir joins');
    await inviteName(olga, bob, {}, org);
    const over = await json(`/v1/organisms/${org}/transfer`, { method: 'POST', headers: auth(olga.token), body: JSON.stringify({ to: heir.name }) });
    assert(over.status === 200, `transfer ${over.status} ${JSON.stringify(over.body.error)}`);
    const r = await acceptName(bob, org);
    assert(r.status === 200, `accept after the transfer: ${r.status} ${JSON.stringify(r.body.error)}`);
});

// ── One membership, written the same everywhere ──
async function organismAdmins(): Promise<string[]> {
    const r = await json(`/v1/organisms/${orgId}`, { headers: auth(alice.token) });
    assert(r.status === 200, `organism ${r.status}`);
    return r.body.data.organism.admins as string[];
}

await test('11. A member who accepts an admin invitation is an admin on the row, on the list and at the export', async () => {
    const bob = await person('bob11');
    await addMember(bob, 'member');
    // The export reads the membership row: an admin's holds every workspace, a member's the ones they were given.
    const ws = 'ws-rights11';
    const made11 = await json('/v1/memory', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({
        key: `organism.${orgId}.meta.workspaces`, visibility: 'private',
        value: { workspaces: [{ id: ws, name: 'Books', createdAt: new Date().toISOString(), createdBy: alice.name }] } }) });
    assert(made11.status === 201, `workspace ${made11.status}`);
    const exported = async () => {
        const ex = await json(`/v1/organisms/${orgId}/export?format=base64`, { headers: auth(bob.token) });
        assert(ex.status === 200, `the export: ${ex.status} ${JSON.stringify(ex.body.error)}`);
        return Buffer.from(ex.body.data.zip_base64 as string, 'base64').includes(`workspaces/${ws}/`);
    };
    assert(await exported() === false, 'a plain member\'s export holds a workspace nobody gave them');
    const r = await accept(await invite(alice, bob.email, 'admin'), bob);
    assert(r.status === 200, `accept ${r.status} ${JSON.stringify(r.body.error)}`);
    assert((await memberRow(bob.name))?.role === 'admin', `the row: ${JSON.stringify(await memberRow(bob.name))}`);
    assert((await organismAdmins()).includes(bob.name), 'the admin list');
    assert(await exported() === true, 'the export reads them as an admin');
});

await test('12. usage: an admin who accepts a member invitation stays an admin', async () => {
    const erin = await person('erin12');
    await addMember(erin, 'admin');
    const r = await accept(await invite(alice, erin.email, 'member'), erin);
    assert(r.status === 200, `accept ${r.status} ${JSON.stringify(r.body.error)}`);
    assert((await memberRow(erin.name))?.role === 'admin' && (await organismAdmins()).includes(erin.name), 'the role did not go down');
});

await test('13. An approved join request gives what a waiting named invitation promised', async () => {
    const bob = await person('bob13');
    const o = await json('/v1/organisms', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ name: 'Asks first', type: 'project', join_policy: 'approval_required', visibility: 'public' }) });
    assert(o.status === 201, `organism ${o.status}`);
    const org = o.body.data.organism.id as string;
    const ws = 'ws-rights13';
    const reg = await json('/v1/memory', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({
        key: `organism.${org}.meta.workspaces`, visibility: 'private',
        value: { workspaces: [{ id: ws, name: 'Plans', createdAt: new Date().toISOString(), createdBy: alice.name }] } }) });
    assert(reg.status === 201, `workspace ${reg.status}`);
    const ask = await json(`/v1/organisms/${org}/join`, { method: 'POST', headers: auth(bob.token), body: JSON.stringify({ message: 'please' }) });
    assert(ask.status === 202, `ask ${ask.status}`);
    await inviteName(alice, bob, { role: 'admin', workspaces: [{ ws, role: 'contributor' }] }, org);
    const asked = await json(`/v1/organisms/${org}/join-requests`, { headers: auth(alice.token) });
    const request = (asked.body.data.join_requests as any[]).find(q => q.ghii === bob.name);
    assert(!!request, `the request is listed: ${JSON.stringify(asked.body.data)}`);
    const yes = await json(`/v1/organisms/${org}/join-requests/${request.id}/review`, { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ decision: 'approved' }) });
    assert(yes.status === 200, `approve ${yes.status} ${JSON.stringify(yes.body.error)}`);
    const read = await json(`/v1/organisms/${org}`, { headers: auth(alice.token) });
    assert((read.body.data.organism.admins as string[]).includes(bob.name), `the admin list: ${JSON.stringify(read.body.data.organism.admins)}`);
    const access = await json(`/v1/organisms/${org}/workspace-access?ws=${ws}`, { headers: auth(alice.token) });
    const row = (access.body.data.members as any[]).find(x => x.owner === bob.name);
    assert(row?.role === 'contributor', `the workspace role: ${JSON.stringify(row)}`);
});

// ── An outsider's end date ──
await test('14. An invitation with an end date gives it to the account it makes, and not to one the person made some other way meanwhile', async () => {
    const inviteFor30 = async (email: string) => {
        const r = await json(`/v1/organisms/${orgId}/invitations/email`, { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ email, orgRole: 'member', external_days: 30 }) });
        assert(r.status === 201, `invite ${email}: ${r.status} ${JSON.stringify(r.body.error)}`);
        return tokenFrom(r.body.data.accept_url);
    };
    const ownPlace = (token: string) => json('/v1/organisms', { method: 'POST', headers: auth(token), body: JSON.stringify({ name: 'Own place', type: 'project', join_policy: 'invite_only', visibility: 'private' }) });
    const name = `ivrmean14${Date.now()}`;
    const email = `${name}@example.com`;
    const link = await inviteFor30(email);
    const reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: name, display_name: 'Bob', password: PASSWORD }) });
    assert(reg.status === 201, `register ${reg.status}`);
    made.push(name);
    await markEmailVerified(name, email);
    const token = (await ownerSignIn(BASE, name, PASSWORD)).body.data.token as string;
    const joined = await accept(link, { name, token, email });
    assert(joined.status === 200, `accept ${joined.status} ${JSON.stringify(joined.body.error)}`);
    const own = await ownPlace(token);
    assert(own.status === 201, `an account the person made themselves became an outsider: ${own.status} ${JSON.stringify(own.body.error)}`);

    const newcomer = `ivrout14${Date.now()}`;
    const fresh = await json(`/v1/invitations/${await inviteFor30(`${newcomer}@example.com`)}/accept`, { method: 'POST', body: JSON.stringify({ username: newcomer, password: PASSWORD }) });
    assert(fresh.status === 200, `the account the invitation makes: ${fresh.status} ${JSON.stringify(fresh.body.error)}`);
    made.push(newcomer);
    const refused = await ownPlace(fresh.body.data.token);
    assert(refused.status === 403 && refused.body.error?.code === 'EXTERNAL_ACCOUNT', `it is an outsider: ${refused.status} ${JSON.stringify(refused.body.error)}`);
});

// ── The sender's account is erased ──
await test('15. An erased account\'s emailed, named and contact invitations open nothing, and no list names it', async () => {
    const [gina, viaMail, viaName] = [await person('gina14'), await person('mail14'), await person('name14')];
    await addMember(gina, 'admin');
    const link = await invite(gina, viaMail.email);
    await inviteName(gina, viaName);
    const c = await json('/v1/contacts/invite', { method: 'POST', headers: auth(gina.token), body: JSON.stringify({ email: `contact14.${Date.now()}@example.com` }) });
    assert(c.status === 201, `contact invitation ${c.status}`);
    const contactLink = tokenFrom(c.body.data.accept_url);
    const gone = await json(`/v1/owners/${gina.name}`, { method: 'DELETE', headers: auth(gina.token) });
    assert(gone.status === 200, `erase ${gone.status} ${JSON.stringify(gone.body.error)}`);
    made.splice(made.indexOf(gina.name), 1);
    const mail = await accept(link, viaMail);
    assert(mail.status === 404, `emailed: ${mail.status} ${JSON.stringify(mail.body.error ?? mail.body.data)}`);
    const named = await acceptName(viaName);
    assert(named.status === 404 && named.body.error?.code === 'NO_INVITATION', `named: ${named.status} ${JSON.stringify(named.body.error)}`);
    const contact = await json(`/v1/invitations/${contactLink}/accept`, { method: 'POST', body: JSON.stringify({ username: `ivrc14${Date.now()}`, password: PASSWORD }) });
    assert(contact.status === 404, `contact: ${contact.status} ${JSON.stringify(contact.body.error ?? contact.body.data)}`);
    for (const kind of ['', '/email']) {
        const list = await json(`/v1/organisms/${orgId}/invitations${kind}`, { headers: auth(alice.token) });
        assert(list.status === 200 && !JSON.stringify(list.body.data).includes(gina.name), `the ${kind || 'named'} list names the erased account`);
    }
});

// ── The member limit ──
const setLimit = (max: number, by = alice) => json(`/v1/organisms/${orgId}`, { method: 'PUT', headers: auth(by.token), body: JSON.stringify({ max_members: max }) });
const addNow = (name: string) => json(`/v1/organisms/${orgId}/members`, { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ ghii: name }) });
const isFull = (r: { status: number; body: any }, what: string) =>
    assert(r.status === 409 && r.body.error?.code === 'CAPACITY_FULL', `${what}: expected 409 CAPACITY_FULL, got ${r.status} ${JSON.stringify(r.body.error ?? r.body.data)}`);
const newOrganism = async (max: number): Promise<void> => {
    const o = await json('/v1/organisms', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ name: 'Course', type: 'project', join_policy: 'invite_only', visibility: 'private', max_members: max }) });
    assert(o.status === 201, `organism ${o.status}`);
    orgId = o.body.data.organism.id;
};

await test('16. A full organism takes nobody by an emailed or a named invitation, a direct add or a key, and the invitations open when the limit is raised', async () => {
    // A host of its own: alice has used her twenty emailed invitations of these ten minutes above.
    made.push(alice.name);
    alice = await account('host16');
    await newOrganism(1);
    const [byMail, byName, direct] = [await person('mail16'), await person('name16'), await person('direct16')];
    const link = await invite(alice, byMail.email);
    await inviteName(alice, byName);
    isFull(await accept(link, byMail), 'emailed');
    isFull(await acceptName(byName), 'named');
    isFull(await addNow(direct.name), 'direct add');
    const newcomer = `ivrnew16${Date.now()}`;
    const newLink = await invite(alice, `${newcomer}@example.com`);
    isFull(await json(`/v1/invitations/${newLink}/accept`, { method: 'POST', body: JSON.stringify({ username: newcomer, password: PASSWORD }) }), 'a new account');
    assert((await ownerSignIn(BASE, newcomer, PASSWORD)).status !== 200, 'the refused accept left an account behind');
    const keyName = `ivrkey16${Date.now()}`;
    isFull(await json(`/v1/organisms/${orgId}/invitations/code`, { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ email: `${keyName}@example.com`, username: keyName, code: 'Key-For-Test-16-abcdefgh' }) }), 'a key');
    assert(!(await memberRow(byMail.name)) && (await memberRow(byName.name))?.status !== 'active', 'nobody became a member');

    assert((await setLimit(5)).status === 200, 'alice raises the limit');
    assert((await accept(link, byMail)).status === 200, 'the same emailed invitation opens');
    assert((await acceptName(byName)).status === 200, 'the same named invitation opens');
    const added = await addNow(direct.name);
    assert(added.status === 200 || added.status === 201, `the direct add works: ${added.status}`);
});

await test('17. A present member of a full organism is still raised to admin, and a limit under the present number removes nobody', async () => {
    await newOrganism(2);
    const eve = await person('eve17');
    await addMember(eve, 'member');
    const up = await accept(await invite(alice, eve.email, 'admin'), eve);
    assert(up.status === 200 && (await memberRow(eve.name))?.role === 'admin', `raised: ${up.status} ${JSON.stringify(up.body.error)}`);
    assert((await setLimit(1)).status === 200, 'the limit goes under the present number');
    assert((await memberRow(eve.name))?.status === 'active', 'eve is still a member');
    isFull(await addNow((await person('late17')).name), 'the next person');
});

await test('18. Of two people who accept at once, one takes the last place', async () => {
    await newOrganism(2);
    const two = [await person('one18'), await person('two18')];
    const links = [await invite(alice, two[0].email), await invite(alice, two[1].email)];
    const answers = await Promise.all(two.map((p, i) => accept(links[i], p)));
    assert(answers.filter(a => a.status === 200).length === 1, `one joins: ${answers.map(a => a.status)}`);
    isFull(answers.find(a => a.status !== 200)!, 'the other');
    const rows = await Promise.all(two.map(p => memberRow(p.name)));
    assert(rows.filter(r => r?.status === 'active').length === 1, `one is on the member list: ${JSON.stringify(rows)}`);
});

// ── An invitation adds rights and never lowers one (item 37.6) ──
const BOOKS = 'ws-rights19a', PLANS = 'ws-rights19b';
/** An organism with two workspaces of alice's. */
async function twoWorkspaces(): Promise<void> {
    await newOrganism(20);
    const put = async (key: string, value: unknown) => {
        const r = await json('/v1/memory', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ key, value, visibility: 'private' }) });
        assert(r.status === 201, `${key}: ${r.status} ${JSON.stringify(r.body.error)}`);
    };
    await put(`organism.${orgId}.meta.workspaces`, { workspaces: [BOOKS, PLANS].map(id => ({ id, name: id, createdAt: new Date().toISOString(), createdBy: alice.name })) });
    for (const ws of [BOOKS, PLANS]) {
        await put(`organism.${orgId}.w.${ws}.meta.manifest`, { manifestVersion: '1.0', id: orgId, name: ws, kind: 'project', status: 'active', objectTypes: [{ name: 'task', schemaRef: 'schema:task@1', namespace: 'shared.tasks', backing: 'memory', writeRole: 'member', cardinality: 'many', versioned: true, mode: 'records' }] });
    }
}
const wsRole = async (ws: string, name: string): Promise<string | undefined> => {
    const r = await json(`/v1/organisms/${orgId}/workspace-access?ws=${ws}`, { headers: auth(alice.token) });
    assert(r.status === 200, `the roles: ${r.status}`);
    return (r.body.data.members as any[]).find(x => x.owner === name)?.role;
};
const setWsRole = async (ws: string, name: string, role: 'viewer' | 'contributor'): Promise<void> => {
    const r = await json(`/v1/organisms/${orgId}/workspace-access/grant`, { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ ws, grantee: name, role }) });
    assert(r.status === 200, `role ${role}: ${r.status} ${JSON.stringify(r.body.error)}`);
};
let writes = 0;
const writeIn = (ws: string, token: string) => json('/v1/memory', { method: 'POST', headers: auth(token), body: JSON.stringify({ key: `organism.${orgId}.w.${ws}.shared.tasks.t${++writes}`, value: { title: 'A task' }, visibility: 'private' }) });
const inviteAsViewer = async (email: string): Promise<string> => {
    const r = await json(`/v1/organisms/${orgId}/invitations/email`, { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ email, orgRole: 'member', workspaces: [{ ws: BOOKS, role: 'viewer' }, { ws: PLANS, role: 'viewer' }] }) });
    assert(r.status === 201, `invite: ${r.status} ${JSON.stringify(r.body.error)}`);
    return tokenFrom(r.body.data.accept_url);
};

await test('19. An emailed invitation as viewer leaves a contributor a contributor, and adds the workspace they did not have; the member list still lowers a role', async () => {
    await twoWorkspaces();
    const bob = await person('bob19');
    await addMember(bob, 'member');
    await setWsRole(BOOKS, bob.name, 'contributor');
    assert((await writeIn(BOOKS, bob.token)).status === 201, 'bob writes in the workspace before the invitation');
    const r = await accept(await inviteAsViewer(bob.email), bob);
    assert(r.status === 200, `accept: ${r.status} ${JSON.stringify(r.body.error)}`);
    assert(await wsRole(BOOKS, bob.name) === 'contributor', `the higher role stays: ${await wsRole(BOOKS, bob.name)}`);
    assert(await wsRole(PLANS, bob.name) === 'viewer', `the new workspace is added: ${await wsRole(PLANS, bob.name)}`);
    const write = await writeIn(BOOKS, bob.token);
    assert(write.status === 201, `bob still writes: ${write.status} ${JSON.stringify(write.body.error)}`);
    const plans = await writeIn(PLANS, bob.token);
    assert(plans.status === 403, `a viewer does not write: ${plans.status}`);
    // An invitation still raises a role, and the member list still lowers one.
    const up = await json(`/v1/organisms/${orgId}/invitations/email`, { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ email: bob.email, orgRole: 'member', workspaces: [{ ws: PLANS, role: 'contributor' }] }) });
    assert((await accept(tokenFrom(up.body.data.accept_url), bob)).status === 200 && await wsRole(PLANS, bob.name) === 'contributor', `raised: ${await wsRole(PLANS, bob.name)}`);
    await setWsRole(BOOKS, bob.name, 'viewer');
    assert(await wsRole(BOOKS, bob.name) === 'viewer' && (await writeIn(BOOKS, bob.token)).status === 403, 'the member list lowers the role as before');
});

await test('20. A named invitation as viewer, and an approved join request over one, leave a contributor a contributor', async () => {
    // Each way in two steps: what the person does before the invitation is there, and the act that lets them in.
    type LetIn = () => ReturnType<typeof acceptName>;
    const byAccept = async (carol: Account): Promise<LetIn> => () => acceptName(carol);
    const byRequest = async (carol: Account): Promise<LetIn> => {
        const policy = await json(`/v1/organisms/${orgId}`, { method: 'PUT', headers: auth(alice.token), body: JSON.stringify({ join_policy: 'approval_required', visibility: 'public' }) });
        assert(policy.status === 200, `policy: ${policy.status} ${JSON.stringify(policy.body.error)}`);
        // The request comes first: a person with a waiting invitation is told to accept that instead.
        const ask = await json(`/v1/organisms/${orgId}/join`, { method: 'POST', headers: auth(carol.token), body: JSON.stringify({ message: 'please' }) });
        assert(ask.status === 202, `ask: ${ask.status} ${JSON.stringify(ask.body.error)}`);
        const asked = await json(`/v1/organisms/${orgId}/join-requests`, { headers: auth(alice.token) });
        const request = (asked.body.data.join_requests as any[]).find(q => q.ghii === carol.name);
        return () => json(`/v1/organisms/${orgId}/join-requests/${request.id}/review`, { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ decision: 'approved' }) });
    };
    for (const [way, prepare] of [['accept', byAccept], ['request', byRequest]] as const) {
        const carol = await person(`carol20${way}`);
        const join = await prepare(carol);
        // The role first, which sends the invitation to somebody outside the organism; then the invitation as viewer.
        await setWsRole(BOOKS, carol.name, 'contributor');
        const edit = await json(`/v1/organisms/${orgId}/invitations/${carol.name}`, { method: 'PATCH', headers: auth(alice.token), body: JSON.stringify({ role: 'member', workspaces: [{ ws: BOOKS, role: 'viewer' }, { ws: PLANS, role: 'viewer' }] }) });
        assert(edit.status === 200, `${way} edit: ${edit.status} ${JSON.stringify(edit.body.error)}`);
        const yes = await join();
        assert(yes.status === 200, `${way}: ${yes.status} ${JSON.stringify(yes.body.error)}`);
        assert((await memberRow(carol.name))?.status === 'active', `${way}: carol is a member`);
        assert(await wsRole(BOOKS, carol.name) === 'contributor' && await wsRole(PLANS, carol.name) === 'viewer', `${way}: ${await wsRole(BOOKS, carol.name)}, ${await wsRole(PLANS, carol.name)}`);
        assert((await writeIn(BOOKS, carol.token)).status === 201, `${way}: carol writes`);
    }
});

await test('Cleanup', async () => {
    for (const name of [...made, alice.name]) {
        const s = await ownerSignIn(BASE, name, PASSWORD);
        await json(`/v1/owners/${name}`, { method: 'DELETE', headers: auth(s.body.data.token) });
    }
});

finish();

/**
 * @file test/e2e-contacts-invite-accept.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A contact invitation followed to its end (Rule 2b): the invited person accepts the link
 *   (POST /v1/invitations/:token/accept), the account is made and signed in, the address is proven in
 *   the new session (POST /v1/ghii/email/confirm), and the inviter's card for the address then reads as
 *   that account (services/contact/contacts.ts promoteContactsForVerifiedEmail). On REST, and over the node MCP
 *   (aimeat_contact_add, aimeat_contact_invite, aimeat_contact_list).
 *
 *   THE REFUSALS: a second accept of the same link is 410 INVITE_USED and makes no account; an agent
 *   without messages:send is refused the invitation and nothing is written.
 *
 *   THE CANCEL (POST /v1/contacts/invite/cancel, aimeat_contact_invite_cancel): the old link makes no
 *   account and the address can be invited again; somebody else's invitation, an organism's and a used
 *   one stay as they are.
 *
 *   The invitation makes no contact row of its own: the inviter's book holds the account because the
 *   inviter wrote the person down first, and only once the address is proven.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=contacts-invite-accept
 * @version-history
 *   2027-01-02 — An expired invitation is not open, and the address can be invited again.
 *   2026-12-25 — It runs in the CLI surface lane too: an answer the two surfaces give in two forms is held to its own.
 *   2026-12-25 — A waiting request whose agent is gone is neither accepted nor saved, and the answer says so
 *     (security review, item E2).
 *   2026-12-22 — The sender cancels an open invitation, on REST and over MCP (security review portion 37, C10).
 *   2026-12-14 — Initial, moved out of e2e-contacts.ts (45, 46), which is past the 800-line limit (Rule 2b,
 *     stub scan round 2 B1).
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { hashInviteToken } from '../src/services/invitations.js';
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { callTool, makeAgent, openSession } from './helpers/mcp-session.js';
import { onSurface, ON_CLI } from './helpers/surface.js';
import { seedEmailVerification, storageFor } from './helpers/verified-email.js';

const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';
const STAMP = Date.now().toString(36);
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const contactsOf = async (token: string, qs = '') => {
    const r = await json(`/v1/contacts${qs}`, { headers: auth(token) });
    assert(r.status === 200, `contacts ${r.status}: ${JSON.stringify(r.body.error)}`);
    return r.body.data.contacts as any[];
};

/** Prove `who`'s address the way the person does: a pending code, then POST /v1/ghii/email/confirm in their own session. */
async function confirmAddress(who: { name: string; token: string }, email: string) {
    const code = '573910';
    const verificationId = await seedEmailVerification(who.name, email, code);
    const ok = await json('/v1/ghii/email/confirm', { method: 'POST', headers: auth(who.token), body: JSON.stringify({ verification_id: verificationId, code }) });
    assert(ok.status === 200, `email confirm ${ok.status}: ${JSON.stringify(ok.body.error)}`);
}

let A: RegisteredOwner;
let J: RegisteredOwner;

console.log('\n=== A contact invitation, accepted ===\n');

await test('setup: the operator, and two owners who invite', async () => {
    await registerOwner(BASE, `ciop${STAMP}`);   // the operator welcomes every account, so A and J are not it
    A = await registerOwner(BASE, `cia${STAMP}`);
    J = await registerOwner(BASE, `cij${STAMP}`);
    assert(!!A.token && !!J.token, 'two sessions');
});

await test('REST: the invited person accepts A\'s link, the account is made and signed in, and once the address is proven A\'s card for it is that account; the link works once', async () => {
    const email = `invitee-${STAMP}@example.com`;
    const saved = await json('/v1/contacts', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ name: 'Invited Ines', email, relation: 'to invite' }) });
    assert(saved.status === 201 && saved.body.data.kind === 'mail', `person saved: ${JSON.stringify(saved.body.data ?? saved.body.error)}`);
    const inv = await json('/v1/contacts/invite', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ email, message: 'Come and see' }) });
    assert(inv.status === 201 && typeof inv.body.data.accept_url === 'string', `invite ${inv.status}: ${JSON.stringify(inv.body.error)}`);
    const token = inv.body.data.accept_url.split('token=')[1] as string;

    const username = `ciinv${STAMP}`;
    const accept = await json(`/v1/invitations/${token}/accept`, { method: 'POST', body: JSON.stringify({ username, password: 'Invited-Ines-9x', display_name: 'Ines Joined' }) });
    assert(accept.status === 200 && accept.body.data.status === 'registered' && accept.body.data.created_account === true && accept.body.data.organism_id === null,
        `accept ${accept.status}: ${JSON.stringify(accept.body.error ?? accept.body.data)}`);
    const newcomer = { name: username, token: accept.body.data.token as string };
    const me = await json('/v1/ghii/me', { headers: auth(newcomer.token) });
    assert(me.status === 200 && JSON.stringify(me.body.data).includes(username), `the session is the new account: ${me.status}`);

    // The invitation is spent: the link answers 410 and A's row no longer shows it open.
    const again = await json(`/v1/invitations/${token}/accept`, { method: 'POST', body: JSON.stringify({ username: `${username}x`, password: 'Invited-Ines-9x' }) });
    expectRefusal(again, 410, 'INVITE_USED');
    const spent = (await contactsOf(A.token, '?include=invites')).find(c => c.email === email);
    assert(!!spent && spent.invitation === null, `A's row no longer shows the invitation open: ${JSON.stringify(spent?.invitation)}`);
    const refusedName = await json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ username: `${username}x`, password: 'Invited-Ines-9x' }) });
    assert(refusedName.status === 401, `the refused second accept made no account: ${refusedName.status}`);

    await confirmAddress(newcomer, email);
    const ghii = `${username}@${NODE_ID}`;
    const book = await contactsOf(A.token);
    const row = book.find(c => c.contact_id === ghii);
    assert(!!row && row.kind === 'ghii' && row.saved_name === 'Invited Ines' && row.relation === 'to invite' && row.email === email,
        `A's card for the address is now the account: ${JSON.stringify(row ?? book.map(c => c.contact_id))}`);
    assert(!book.some(c => c.kind === 'mail' && c.email === email), 'no second mail row for the same person');
});

await test('MCP: an agent without messages:send is refused the invitation, and no invitation is open for the address', async () => {
    const reader = await makeAgent(BASE, J, ['messages:read']);
    const s = await openSession(BASE, reader.token, 'contacts-invite-reader');
    const email = `refused-${STAMP}@example.com`;
    const refused = await callTool(s, 'aimeat_contact_invite', { email });
    assert(refused.isError && refused.text.startsWith('SCOPE_DENIED'), `an agent without the word: ${refused.text.slice(0, 200)}`);
    const rest = await json('/v1/contacts/invite', { method: 'POST', headers: auth(reader.token), body: JSON.stringify({ email }) });
    assert(rest.status === 403, `and on REST: ${rest.status} ${JSON.stringify(rest.body.error)}`);
    // J writes the address down: the row carries no open invitation, so the refusals wrote none.
    await json('/v1/contacts', { method: 'POST', headers: auth(J.token), body: JSON.stringify({ name: 'Not Invited', email }) });
    const row = (await contactsOf(J.token, '?include=invites')).find(c => c.email === email);
    assert(!!row && row.invitation === null, `no invitation was made: ${JSON.stringify(row?.invitation)}`);
});

await test('MCP: J\'s agent writes the person down and invites them; the returned accept_url works, and the agent reads the person back as the new account', async () => {
    const bot = await makeAgent(BASE, J, ['messages:send', 'contacts:read']);
    const s = await openSession(BASE, bot.token, 'contacts-invite');
    const email = `mcp-joiner-${STAMP}@example.com`;
    const saved = await callTool(s, 'aimeat_contact_add', { name: 'Mika Mcp', email, relation: 'colleague' });
    assert(!saved.isError, `aimeat_contact_add: ${saved.text.slice(0, 200)}`);
    const inv = await callTool(s, 'aimeat_contact_invite', { email, message: 'Join me here' });
    assert(!inv.isError && onSurface({ mcp: inv.data.status === 'invited', cli: inv.data.invitation.status === 'pending' }) && inv.data.invitation.invited_by === J.name && typeof inv.data.accept_url === 'string', `invite answer: ${inv.text.slice(0, 300)}`);
    const token = new URL(inv.data.accept_url).searchParams.get('token') ?? '';

    const page = await json(`/v1/invitations/${token}`);
    assert(page.status === 200 && page.body.data.invitation.invited_by === J.name && page.body.data.invitation.email === email, `the link reads as J's invitation: ${page.status}`);
    const username = `cimcpj${STAMP}`;
    const accept = await json(`/v1/invitations/${token}/accept`, { method: 'POST', body: JSON.stringify({ username, password: 'Mika-Mcp-Joins-9x' }) });
    assert(accept.status === 200 && accept.body.data.status === 'registered' && accept.body.data.created_account === true, `accept ${accept.status}: ${JSON.stringify(accept.body.error ?? accept.body.data)}`);
    await confirmAddress({ name: username, token: accept.body.data.token as string }, email);

    const ghii = `${username}@${NODE_ID}`;
    const listed = await callTool(s, 'aimeat_contact_list', {});
    assert(!listed.isError && listed.text.includes(ghii), `the agent reads the person as the new account over aimeat_contact_list: ${listed.text.slice(0, 300)}`);
    const row = (await contactsOf(J.token)).find(c => c.contact_id === ghii);
    assert(!!row && row.saved_name === 'Mika Mcp' && row.relation === 'colleague', `J reads the card as the account: ${JSON.stringify(row)}`);
});

const invite = async (token: string, email: string) => {
    const r = await json('/v1/contacts/invite', { method: 'POST', headers: auth(token), body: JSON.stringify({ email }) });
    assert(r.status === 201, `invite ${r.status}: ${JSON.stringify(r.body.error)}`);
    return { id: r.body.data.invitation.id as string, link: (r.body.data.accept_url as string).split('token=')[1] };
};
const cancel = (token: string, body: Record<string, unknown>) =>
    json('/v1/contacts/invite/cancel', { method: 'POST', headers: auth(token), body: JSON.stringify(body) });
const accept = (link: string, username: string) =>
    json(`/v1/invitations/${link}/accept`, { method: 'POST', body: JSON.stringify({ username, password: 'Carol-Joins-9x' }) });
const signIn = async (username: string) =>
    (await json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ username, password: 'Carol-Joins-9x' }) })).status;

await test('REST: A cancels the open invitation from its row; the link makes no account, the address can be invited again, and the new link works', async () => {
    const email = `carol-${STAMP}@example.com`;
    const username = `cicarol${STAMP}`;
    const rowOf = async () => (await contactsOf(A.token, '?include=invites')).find(c => c.email === email);
    await json('/v1/contacts', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ name: 'Carol', email }) });
    const first = await invite(A.token, email);
    expectRefusal(await json('/v1/contacts/invite', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ email }) }), 409, 'ALREADY_INVITED');
    const open = await rowOf();
    assert(open?.invitation?.id === first.id, `the row names the invitation: ${JSON.stringify(open?.invitation)}`);

    const done = await cancel(A.token, { invitation_id: open.invitation.id });
    assert(done.status === 200 && done.body.data.invitation.id === first.id && done.body.data.invitation.status === 'cancelled', `cancel ${done.status}: ${JSON.stringify(done.body)}`);
    assert((await rowOf())?.invitation === null, 'the row can be invited again');
    expectRefusal(await json(`/v1/invitations/${first.link}`), 404, 'NOT_FOUND');
    expectRefusal(await accept(first.link, username), 404, 'NOT_FOUND');
    assert(await signIn(username) === 401, 'the cancelled link made no account');
    expectRefusal(await cancel(A.token, { invitation_id: first.id }), 409, 'INVALID_STATE');

    const second = await invite(A.token, email);
    assert((await rowOf())?.invitation?.id === second.id, 'the new invitation is on the row');
    const joined = await accept(second.link, username);
    assert(joined.status === 200 && joined.body.data.created_account === true, `accept ${joined.status}: ${JSON.stringify(joined.body.error)}`);
    // Used: it is no longer A's to cancel, by its id or by the address, and the account stays.
    expectRefusal(await cancel(A.token, { invitation_id: second.id }), 409, 'INVALID_STATE');
    expectRefusal(await cancel(A.token, { email }), 409, 'INVALID_STATE');
    assert(await signIn(username) === 200, 'the account that accepted stays');
});

await test('REST: an invitation that has expired is not open: its link makes no account, the row names none, and the address can be invited again', async () => {
    const email = `dora-${STAMP}@example.com`;
    const username = `cidora${STAMP}`;
    const rowOf = async () => (await contactsOf(A.token, '?include=invites')).find(c => c.email === email);
    await json('/v1/contacts', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ name: 'Dora', email }) });
    const sent = await invite(A.token, email);
    assert((await rowOf())?.invitation?.id === sent.id, 'the row names the open invitation');

    // No route moves the end of an invitation, so the test writes a copy of this one into the server's
    // own database with both dates in the past and its status as it was, and cancels the one it sent.
    const storage = await storageFor();
    const row = await storage.getInvitation(sent.id);
    assert(!!row && row.status === 'pending', `the stored invitation: ${row?.status}`);
    const link = randomBytes(32).toString('hex');
    const day = 86_400_000;
    await storage.createInvitation({
        ...row, id: randomUUID(), tokenHash: hashInviteToken(link),
        createdAt: new Date(Date.now() - 15 * day).toISOString(), expiresAt: new Date(Date.now() - day).toISOString(),
    });
    assert((await cancel(A.token, { invitation_id: sent.id })).status === 200, 'the one that was sent is cancelled');

    assert((await rowOf())?.invitation === null, 'the row names an invitation that has expired');
    const second = await invite(A.token, email);
    assert((await rowOf())?.invitation?.id === second.id, 'the new invitation is on the row');
    expectRefusal(await accept(link, username), 410, 'INVITE_EXPIRED');
    assert(await signIn(username) === 401, 'the expired link made no account');
    const joined = await accept(second.link, username);
    assert(joined.status === 200 && joined.body.data.created_account === true, `accept ${joined.status}: ${JSON.stringify(joined.body.error)}`);
});

await test('REST: another account\'s invitation, an organism\'s, a request with no name and an agent without messages:send change nothing', async () => {
    const email = `dave-${STAMP}@example.com`;
    const mine = await invite(A.token, email);
    expectRefusal(await cancel(J.token, { invitation_id: mine.id }), 404, 'NOT_FOUND');
    expectRefusal(await cancel(J.token, { email }), 404, 'NOT_FOUND');
    expectRefusal(await cancel(A.token, {}), 400, 'INVALID_INPUT');
    expectRefusal(await cancel(A.token, { invitation_id: 'no-such-invitation' }), 404, 'NOT_FOUND');
    const reader = await makeAgent(BASE, A, ['messages:read']);
    expectRefusal(await cancel(reader.token, { invitation_id: mine.id }), 403);
    const page = await json(`/v1/invitations/${mine.link}`);
    assert(page.status === 200 && page.body.data.invitation.email === email, `the link still opens the invitation: ${page.status} ${JSON.stringify(page.body.error ?? page.body.data.invitation)}`);

    const org = await json('/v1/organisms', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ name: `Choir ${STAMP}`, description: 'x', type: 'project' }) });
    assert(org.status === 201, `organism ${org.status}: ${JSON.stringify(org.body.error)}`);
    const orgId = (org.body.data.organism ?? org.body.data).id as string;
    const toOrg = await json(`/v1/organisms/${orgId}/invitations/email`, { method: 'POST', headers: auth(A.token), body: JSON.stringify({ email: `erin-${STAMP}@example.com` }) });
    assert(toOrg.status === 201, `organism invitation ${toOrg.status}: ${JSON.stringify(toOrg.body.error)}`);
    expectRefusal(await cancel(A.token, { invitation_id: toOrg.body.data.invitation.id }), 404, 'NOT_FOUND');
    const list = await json(`/v1/organisms/${orgId}/invitations/email`, { headers: auth(A.token) });
    const kept = list.body.data.invitations.find((i: any) => i.id === toOrg.body.data.invitation.id);
    assert(kept?.status === 'pending', `the organism's invitation is open: ${JSON.stringify(kept)}`);
});

await test('MCP: J\'s agent finds the invitation on the row and cancels it, and one to an unsaved address by the address; an agent without the word is refused', async () => {
    const bot = await openSession(BASE, (await makeAgent(BASE, J, ['messages:send', 'contacts:read'])).token, 'contacts-invite-cancel');
    const reader = await openSession(BASE, (await makeAgent(BASE, J, ['messages:read'])).token, 'contacts-invite-cancel-reader');
    const email = `mcp-carol-${STAMP}@example.com`;
    await callTool(bot, 'aimeat_contact_add', { name: 'Carol', email });
    const inv = await callTool(bot, 'aimeat_contact_invite', { email });
    assert(!inv.isError, `invite: ${inv.text.slice(0, 200)}`);
    const rowOf = async () => {
        const r = await callTool(bot, 'aimeat_contact_list', { include: 'invites', q: email });
        assert(!r.isError, `list: ${r.text.slice(0, 200)}`);
        return r.data.contacts.find((c: any) => c.email === email);
    };
    const id = (await rowOf())?.invitation?.id;
    assert(id === inv.data.invitation.id, `the row names the invitation: ${id}`);

    const refused = await callTool(reader, 'aimeat_contact_invite_cancel', { invitation_id: id });
    assert(refused.isError && refused.text.startsWith('SCOPE_DENIED'), `an agent without the word: ${refused.text.slice(0, 200)}`);
    assert((await rowOf())?.invitation?.id === id, 'still open after the refusal');
    const done = await callTool(bot, 'aimeat_contact_invite_cancel', { invitation_id: id });
    assert(!done.isError && (ON_CLI || done.data.status === 'cancelled') && done.data.invitation.status === 'cancelled', `cancel: ${done.text.slice(0, 300)}`);
    assert((await rowOf())?.invitation === null, 'the row can be invited again');
    const link = new URL(inv.data.accept_url).searchParams.get('token') ?? '';
    expectRefusal(await json(`/v1/invitations/${link}`), 404, 'NOT_FOUND');
    const twice = await callTool(bot, 'aimeat_contact_invite_cancel', { invitation_id: id });
    assert(twice.isError && twice.text.startsWith('INVALID_STATE'), `a second cancel: ${twice.text.slice(0, 200)}`);
    assert((await rowOf())?.invitation === null, 'and nothing is open after it');

    // What the invited person's link answers, before and after.
    const linkStatus = async (answer: { data: any }) =>
        (await json(`/v1/invitations/${new URL(answer.data.accept_url).searchParams.get('token')}`)).status;
    const unsaved = `mcp-dave-${STAMP}@example.com`;
    const other = await callTool(bot, 'aimeat_contact_invite', { email: unsaved });
    assert(!other.isError && await linkStatus(other) === 200, `the first link opens: ${other.text.slice(0, 200)}`);
    const byAddress = await callTool(bot, 'aimeat_contact_invite_cancel', { email: unsaved });
    assert(!byAddress.isError && byAddress.data.invitation.id === other.data.invitation.id, `by the address: ${byAddress.text.slice(0, 300)}`);
    assert(await linkStatus(other) === 404, 'its link is closed');
    const again = await callTool(bot, 'aimeat_contact_invite', { email: unsaved });
    assert(!again.isError && await linkStatus(again) === 200, `invited again, and the new link opens: ${again.text.slice(0, 200)}`);
    assert((await json(`/v1/invitations/${new URL(again.data.accept_url).searchParams.get('token')}`)).body.data.invitation.email === unsaved, 'the new link is the address\'s');
});

await test('A request from an agent that is gone is neither accepted nor saved, and says so', async () => {
    const agent = await makeAgent(BASE, J, ['messages:send'], `gone${STAMP}`);
    const ask = await json('/v1/messages', { method: 'POST', headers: auth(agent.token), body: JSON.stringify({ to: A.ghii, body: 'hello from an agent' }) });
    assert(ask.status < 300, `the agent writes: ${ask.status} ${JSON.stringify(ask.body.error)}`);
    assert((await contactsOf(A.token, '?state=pending')).some(c => c.contact_id === agent.gaii), 'the request waits');
    const removed = await json(`/v1/agents/${encodeURIComponent(agent.gaii.split('#')[0])}`, { method: 'DELETE', headers: auth(J.token) });
    assert(removed.status === 200, `the agent is removed: ${removed.status} ${JSON.stringify(removed.body.error)}`);
    const accepted = await json(`/v1/messages/requests/${encodeURIComponent(agent.gaii)}/accept`, { method: 'POST', headers: auth(A.token), body: '{}' });
    assert(accepted.status === 404 && accepted.body.error?.code === 'CONTACT_NOT_FOUND' && /no longer exists/.test(accepted.body.error.message), `accept: ${accepted.status} ${JSON.stringify(accepted.body.error)}`);
    const saved = await json('/v1/contacts', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ contact_id: agent.gaii }) });
    assert(saved.status === 404 && saved.body.error?.code === 'CONTACT_NOT_FOUND', `save: ${saved.status} ${JSON.stringify(saved.body.error)}`);
    assert(!(await contactsOf(A.token, '?state=accepted')).some(c => c.contact_id === agent.gaii), 'nobody was accepted');
});

finish();

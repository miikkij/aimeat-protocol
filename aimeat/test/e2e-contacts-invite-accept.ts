/**
 * @file test/e2e-contacts-invite-accept.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A contact invitation followed to its end (Rule 2b): the invited person accepts the link
 *   (POST /v1/invitations/:token/accept), the account is made and signed in, the address is proven in
 *   the new session (POST /v1/ghii/email/confirm), and the inviter's card for the address then reads as
 *   that account (services/contacts.ts promoteContactsForVerifiedEmail). On REST, and over the node MCP
 *   (aimeat_contact_add, aimeat_contact_invite, aimeat_contact_list).
 *
 *   THE REFUSALS: a second accept of the same link is 410 INVITE_USED and makes no account; an agent
 *   without messages:send is refused the invitation and nothing is written.
 *
 *   The invitation makes no contact row of its own: the inviter's book holds the account because the
 *   inviter wrote the person down first, and only once the address is proven.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=contacts-invite-accept
 * @version-history
 *   2026-12-14 — Initial, moved out of e2e-contacts.ts (45, 46), which is past the 800-line limit (Rule 2b,
 *     stub scan round 2 B1).
 */
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { callTool, makeAgent, openSession } from './helpers/mcp-session.js';
import { seedEmailVerification } from './helpers/verified-email.js';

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
    assert(!inv.isError && inv.data.status === 'invited' && inv.data.invitation.invited_by === J.name && typeof inv.data.accept_url === 'string', `invite answer: ${inv.text.slice(0, 300)}`);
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

finish();

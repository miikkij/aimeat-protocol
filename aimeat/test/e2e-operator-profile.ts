/**
 * @file test/e2e-operator-profile.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an operator does with a person's public profile, on a running node (security review,
 *   item 45.1; Jouni, 2026-12-24):
 *     - DELETE /v1/admin/ghii/:ghii is refused while the account exists, and the person still signs in;
 *     - the operator, and the operator's agent over REST and the tool aimeat_admin_owner_disable, clear
 *       parts of the profile; the person is told in the bell and in the account log, and writes new
 *       content at once; the account, the sign-in and the data stay;
 *     - a person who is no operator, and an operator's agent without operator:admin, clear nothing.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-operator-profile
 * @version-history
 *   v1.1.0 — 2026-12-25 — An account whose person deleted the profile row (security review, item E6).
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { assert, BASE, expectRefusal, finish, json, test } from './helpers/harness.js';
import { ownerSignIn, registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { callTool, makeAgent, openSession, type McpAgent } from './helpers/mcp-session.js';
import { sameJson } from './helpers/same-json.js';

const stamp = Date.now();
const enc = encodeURIComponent;
const send = (path: string, method: string, token: string, body?: unknown) =>
    json(path, { method, headers: { Authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

console.log('\n=== The operator and a person\'s public profile (security review, item 45.1) ===\n');

let op!: RegisteredOwner, alice!: RegisteredOwner, bob!: RegisteredOwner;
let opAgent!: McpAgent, plainAgent!: McpAgent;
const NAME = `Rude Name ${stamp}`, BIO = `An offensive text ${stamp}`, PICTURE = `https://pictures.example/${stamp}.png`;

/** What everybody reads on the public profile, signed out. */
const publicProfile = async (ghii: string) => {
    const r = await json(`/v1/ghii/${enc(ghii)}`);
    assert(r.status === 200, `profile: ${r.status} ${JSON.stringify(r.body?.error)}`);
    const d = r.body.data;
    return { display_name: d.display_name, bio: d.bio ?? null, avatar: d.avatar ?? null };
};
const publicAccountName = async (name: string) => {
    const r = await json(`/v1/owners/${enc(name)}`);
    assert(r.status === 200, `account card: ${r.status}`);
    return r.body.data.display_name;
};
const writeProfile = async (who: RegisteredOwner, body: unknown) => {
    const r = await send('/v1/ghii', 'PUT', who.token, body);
    assert(r.status === 200, `profile write: ${r.status} ${JSON.stringify(r.body?.error)}`);
};
/** The lines of the profile clears in a person's account log, newest first. */
const clearsOf = async (who: RegisteredOwner): Promise<any[]> => {
    const r = await send('/v1/account/events?limit=200', 'GET', who.token);
    assert(r.status === 200, `account events: ${r.status}`);
    return (r.body.data.events as any[]).filter(e => e.kind === 'operator_acted' && e.data?.action === 'profile-clear');
};
const noticesOf = async (who: RegisteredOwner): Promise<any[]> => {
    const r = await send('/v1/notifications', 'GET', who.token);
    assert(r.status === 200, `notifications: ${r.status}`);
    return (r.body.data.notifications as any[]).filter(n => n.type === 'profile_cleared');
};
const clear = (token: string, ghii: string, body: unknown) => send(`/v1/admin/ghii/${enc(ghii)}/profile/clear`, 'POST', token, body);

await test('Setup: the operator, two people, the operator\'s agent with and without operator:admin, and bob\'s profile', async () => {
    op = await registerOwner(BASE, `opprof${stamp}`);
    alice = await registerOwner(BASE, `alice${stamp}`);
    bob = await registerOwner(BASE, `bob${stamp}`);
    opAgent = await makeAgent(BASE, op, ['memory:read', 'operator:admin'], `oagt${stamp % 100000}`);
    plainAgent = await makeAgent(BASE, op, ['memory:read', 'memory:write'], `plain${stamp % 100000}`);
    await writeProfile(bob, { display_name: NAME, bio: BIO, avatar: PICTURE });
    const note = await send('/v1/memory', 'POST', bob.token, { key: 'opprof.note', value: { note: 'mine' }, visibility: 'private' });
    assert(note.status === 201, `note: ${note.status} ${JSON.stringify(note.body?.error)}`);
    assert(sameJson(await publicProfile(bob.ghii), { display_name: NAME, bio: BIO, avatar: PICTURE }), 'the profile is written');
});

await test('The profile row of an account that exists is not deleted: the refusal names the two acts, and the person still signs in', async () => {
    for (const token of [op.token, opAgent.token]) {
        const r = await send(`/v1/admin/ghii/${enc(bob.ghii)}`, 'DELETE', token);
        expectRefusal(r, 409, 'ACCOUNT_EXISTS');
        const says = String(r.body.error.message);
        assert(says.includes(`/v1/admin/ghii/${enc(bob.ghii)}/profile/clear`) && says.includes(`DELETE /v1/admin/owners/${bob.name}`), `the message: ${says}`);
    }
    const again = await ownerSignIn(BASE, bob.name);
    assert(again.status === 200 && typeof again.body.data.token === 'string', `sign-in: ${again.status}`);
    assert(sameJson(await publicProfile(bob.ghii), { display_name: NAME, bio: BIO, avatar: PICTURE }), 'the profile is as it was');
    expectRefusal(await send(`/v1/admin/ghii/${enc(`nobody${stamp}@nowhere`)}`, 'DELETE', op.token), 404, 'NOT_FOUND');
});

await test('A person who is no operator and an agent without operator:admin neither read nor clear through the admin routes', async () => {
    for (const token of [alice.token, plainAgent.token]) {
        const cleared = await clear(token, bob.ghii, { parts: ['bio'] });
        expectRefusal(cleared, 403);
        const read = await send(`/v1/admin/ghii/${enc(bob.ghii)}/profile`, 'GET', token);
        expectRefusal(read, 403);
    }
    const s = await openSession(BASE, plainAgent.token);
    const tool = await callTool(s, 'aimeat_admin_owner_disable', { name: bob.name, action: 'clear_profile', parts: ['bio'] });
    assert(tool.isError, `the tool cleared for an agent without the permission: ${tool.text.slice(0, 200)}`);
    assert(sameJson(await publicProfile(bob.ghii), { display_name: NAME, bio: BIO, avatar: PICTURE }), 'something was cleared');
    assert((await clearsOf(bob)).length === 0 && (await noticesOf(bob)).length === 0, 'bob was told of a clear that was refused');
});

await test('A wrong request clears nothing: no parts, an unknown part, a reason that is too long, a person who does not exist', async () => {
    expectRefusal(await clear(op.token, bob.ghii, {}), 400);
    expectRefusal(await clear(op.token, bob.ghii, { parts: [] }), 400);
    expectRefusal(await clear(op.token, bob.ghii, { parts: ['password'] }), 400);
    expectRefusal(await clear(op.token, bob.ghii, { parts: ['bio'], reason: 'x'.repeat(501) }), 400);
    expectRefusal(await clear(op.token, `nobody${stamp}@nowhere`, { parts: ['bio'] }), 404, 'NOT_FOUND');
    assert(sameJson(await publicProfile(bob.ghii), { display_name: NAME, bio: BIO, avatar: PICTURE }), 'something was cleared');
});

await test('The operator reads what the profile shows, clears the text and the picture with a reason, and the name stays', async () => {
    const read = await send(`/v1/admin/ghii/${enc(bob.ghii)}/profile`, 'GET', op.token);
    assert(read.status === 200 && read.body.data.bio === BIO && read.body.data.avatar === PICTURE && read.body.data.display_name === NAME, `read: ${read.status} ${JSON.stringify(read.body?.data)}`);
    assert(sameJson(read.body.data.parts, ['display_name', 'bio', 'avatar']), `parts: ${JSON.stringify(read.body.data.parts)}`);
    const r = await clear(op.token, bob.ghii, { parts: ['bio', 'avatar'], reason: 'The text insults a person' });
    assert(r.status === 200 && sameJson(r.body.data.cleared, ['bio', 'avatar']), `clear: ${r.status} ${JSON.stringify(r.body)}`);
    assert(r.body.data.person_told.notice === true, `told: ${JSON.stringify(r.body.data.person_told)}`);
    assert(!JSON.stringify(r.body).includes(BIO), 'the answer repeats the cleared text');
    assert(sameJson(await publicProfile(bob.ghii), { display_name: NAME, bio: null, avatar: null }), `profile: ${JSON.stringify(await publicProfile(bob.ghii))}`);
});

await test('The person reads what was cleared and why in the bell and in the account log, without the cleared text', async () => {
    const [notice, ...more] = await noticesOf(bob);
    assert(!!notice && more.length === 0, `one notice: ${more.length + (notice ? 1 : 0)}`);
    assert(notice.body.includes('The text insults a person') && /bio/i.test(notice.body) && notice.link === '/v1/profile', `notice: ${JSON.stringify(notice)}`);
    const [line, ...others] = await clearsOf(bob);
    assert(others.length === 0 && line.data.parts === 'bio,avatar' && line.data.reason === 'The text insults a person' && line.data.operator === op.ghii, `log: ${JSON.stringify(line)}`);
    assert(![notice, line].some(x => JSON.stringify(x).includes(BIO) || JSON.stringify(x).includes(PICTURE)), 'the cleared content is written in the notice or the log');
    const trail = await send('/v1/admin/usage/calls?limit=200', 'GET', op.token);
    assert(trail.status === 200 && JSON.stringify(trail.body.data).includes('identity.profile-clear'), `the operator trail: ${trail.status}`);
});

await test('The person writes a new text at once, still signs in, and their data is there', async () => {
    await writeProfile(bob, { bio: 'I grow tomatoes' });
    assert(sameJson(await publicProfile(bob.ghii), { display_name: NAME, bio: 'I grow tomatoes', avatar: null }), 'the new text does not show');
    assert((await ownerSignIn(BASE, bob.name)).status === 200, 'bob does not sign in');
    const note = await send('/v1/memory/opprof.note', 'GET', bob.token);
    assert(note.status === 200 && note.body.data.value.note === 'mine', `note: ${note.status}`);
});

await test('The operator\'s agent does the same with the tool: it reads the profile and clears the name, on the account card too', async () => {
    const s = await openSession(BASE, opAgent.token);
    const read = await callTool(s, 'aimeat_admin_owner_disable', { name: bob.name, action: 'profile' });
    assert(!read.isError && read.data.display_name === NAME && read.data.bio === 'I grow tomatoes', `read: ${read.text.slice(0, 300)}`);
    const r = await callTool(s, 'aimeat_admin_owner_disable', { name: bob.name, action: 'clear_profile', parts: ['display_name'] });
    assert(!r.isError && sameJson(r.data.cleared, ['display_name']), `clear: ${r.text.slice(0, 300)}`);
    assert(sameJson(await publicProfile(bob.ghii), { display_name: bob.name, bio: 'I grow tomatoes', avatar: null }), 'the name still shows');
    assert(await publicAccountName(bob.name) === bob.name, `the account card shows ${await publicAccountName(bob.name)}`);
    const lines = await clearsOf(bob);
    assert(lines.length === 2 && lines.some(l => l.data.parts === 'display_name' && l.actorGaii === opAgent.gaii && !l.data.reason), `log: ${JSON.stringify(lines)}`);
    const again = await callTool(s, 'aimeat_admin_owner_disable', { name: bob.name, action: 'clear_profile', parts: ['display_name'] });
    assert(again.isError && again.text.includes('NOTHING_TO_CLEAR'), `a second clear: ${again.text.slice(0, 200)}`);
    assert((await noticesOf(bob)).length === 2, 'the second clear told bob again');
});

await test('The tool never deactivates an account when it was asked about the profile', async () => {
    const s = await openSession(BASE, opAgent.token);
    const mixed = await callTool(s, 'aimeat_admin_owner_disable', { name: bob.name, parts: ['bio'] });
    assert(mixed.isError && mixed.text.includes('INVALID_INPUT'), `parts without the action: ${mixed.text.slice(0, 200)}`);
    assert((await ownerSignIn(BASE, bob.name)).status === 200, 'bob\'s account was deactivated');
    assert((await publicProfile(bob.ghii)).bio === 'I grow tomatoes', 'the text was cleared');
});

await test('An account whose person deleted the profile row: the operator reads and clears the registration name it still shows', async () => {
    const LEFT = `Rude Left Name ${stamp}`;
    const dave = await registerOwner(BASE, `dave${stamp}`, { displayName: LEFT });
    const gone = await send('/v1/ghii', 'DELETE', dave.token);
    assert(gone.status === 200, `the person deletes the row: ${gone.status}`);
    const shows = await publicAccountName(dave.name);
    assert(shows === LEFT, `the account card shows a name of its own before the clear: ${shows}`);

    expectRefusal(await clear(plainAgent.token, dave.name, { parts: ['display_name'] }), 403);
    const read = await send(`/v1/admin/ghii/${enc(dave.name)}/profile`, 'GET', op.token);
    assert(read.status === 200 && read.body.data.registered_name === shows && sameJson(read.body.data.parts, ['display_name']), `read: ${read.status} ${JSON.stringify(read.body?.data ?? read.body?.error)}`);
    const r = await clear(opAgent.token, dave.ghii, { parts: ['display_name'], reason: 'The name insults a person' });
    assert(r.status === 200 && sameJson(r.body.data.cleared, ['display_name']), `clear: ${r.status} ${JSON.stringify(r.body?.data ?? r.body?.error)}`);
    assert(await publicAccountName(dave.name) === dave.name, 'the name still shows');
    assert(r.body.data.person_told.notice === true && r.body.data.person_told.email === 'not_sent', `told: ${JSON.stringify(r.body.data.person_told)}`);
    expectRefusal(await clear(op.token, dave.ghii, { parts: ['display_name'] }), 409, 'NOTHING_TO_CLEAR');
    expectRefusal(await send(`/v1/admin/ghii/${enc(dave.ghii)}`, 'DELETE', op.token), 404, 'NOT_FOUND');
    const lines = await clearsOf(dave);
    assert(lines.length === 1 && lines[0].data.reason === 'The name insults a person', `dave's account log: ${JSON.stringify(lines)}`);
});

await test('An operator clears their own profile without a notice or a line about it', async () => {
    await writeProfile(op, { bio: 'I run this server' });
    const r = await clear(op.token, op.ghii, { parts: ['bio'] });
    assert(r.status === 200 && r.body.data.person_told.notice === false, `clear: ${r.status} ${JSON.stringify(r.body?.data ?? r.body?.error)}`);
    assert((await publicProfile(op.ghii)).bio === null, 'the text is still there');
    assert((await noticesOf(op)).length === 0 && (await clearsOf(op)).length === 0, 'the operator was told of their own act');
});

finish();

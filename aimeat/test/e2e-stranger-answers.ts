/**
 * @file test/e2e-stranger-answers.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What somebody without access is told of a closed thing: exactly what they are told of a
 *   thing that does not exist. For each core kind (an organism, a workspace, an app, an agent, a board and
 *   the rest of kinds-core.ts) alice makes one closed thing with real content, and strangers ask the
 *   node about it and about an id nobody has: bob in person, carol's agent over REST and over MCP, and
 *   a caller signed out. The questions are read from openapi.yaml and from the session's own tool list
 *   (test/helpers/stranger-pairs.ts), so a route or a tool added later is asked too. The two answers
 *   must be equal once the ids are masked, and alice's own two answers must differ.
 *
 *   The kinds are test/helpers/stranger/kinds-core*.ts and the runner is test/helpers/stranger/kind.ts.
 *   The other kinds have a suite per area, and scripts/check-stranger-questions.ts holds that every
 *   route and tool that names a thing is asked by one of them.
 *
 *   The second half holds what must go on working: the refusal that says why to a member, the
 *   permission an owner's own agent lacks, a listed organism, an invitation, a public board, the code
 *   page in a browser, a listed app behind a code, a room by its link, and an unlisted agent by its
 *   address on a node that has not switched the hiding on.
 * @structure setup · one test per kind · designed uses
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.postgres-kysely --import tsx test/run-e2e-ci.ts --test=e2e-stranger-answers
 *   STRANGER_KINDS=board,skill keeps to those kinds while developing.
 * @version-history
 *   2026-12-26 -- Every kind has content, so each question reaches alice's thing; the kinds are in four files.
 *   2026-12-26 -- The kinds, the accounts and the runner moved to test/helpers/stranger/, for the suites of phase 3.
 *   2026-12-25 -- Initial (consumer accounts phase 1, row 7).
 */
import { randomUUID } from 'node:crypto';
import { callTool, makeAgent } from './helpers/mcp-session.js';
import { assert, BASE, finish, test } from './helpers/harness.js';
import { askKinds, askWritesAsOwner } from './helpers/stranger/kind.js';
import { coreKinds, makeBoard } from './helpers/stranger/kinds-core.js';
import { setAgentsHidden } from './helpers/stranger/kinds-core-agent.js';
import { CLOSED, makeOrganism } from './helpers/stranger/kinds-core-organism.js';
import { openWorld } from './helpers/stranger/world.js';

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const show = (r: { status: number; body: any }) => `${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data ?? r.body).slice(0, 260)}`;

console.log('\n=== What a stranger is told of a closed thing and of a made-up one ===\n');

const w = await openWorld('st');
const { S, nodeId, operator, alice, bob, carol, dave, aliceAgent, carolAgent, carolMcp, get, send, post } = w;
await askKinds(w, coreKinds);

/** The designed uses beside the pairs. Left out when STRANGER_KINDS names kinds, because they use what every kind made. */
async function whatGoesOn(): Promise<void> {
    const publicOrg = w.memo.get('publicOrg')!;
    console.log('\n--- What must go on answering as it did');

    await test('An app behind a code: the address gives a browser the code page, the code gives the app, and an API caller learns nothing', async () => {
        const at = `/v1/apps/${alice.name}/closed-${S}.html`;
        const browser = await fetch(`${BASE}${at}`, { headers: { Accept: 'text/html' } });
        const html = await browser.text();
        assert(browser.status === 403 && /name="code"|access code/i.test(html), `the code page: ${browser.status} ${html.slice(0, 200)}`);
        const wrong = await get(`${at}?code=nope`, bob.token);
        assert(wrong.status === 404 && wrong.body.error?.code === 'NOT_FOUND', `a wrong code over the API: ${show(wrong)}`);
        const right = await fetch(`${BASE}${at}?code=sekret99`, { headers: bearer(carol.token) });
        assert(right.status === 200 && (await right.text()).includes('closed content'), `the right code: ${right.status}`);
        const own = await get(`${at}/versions`, alice.token);
        assert(own.status === 200 && own.body.data.total === 1, `the owner's versions: ${show(own)}`);
        for (const [who, token] of [['bob', bob.token], ['carol', carol.token], ['nobody', undefined]] as const) {
            const list = await get(`/v1/apps?limit=200&q=closed-${S}`, token);
            assert(list.status === 200 && !JSON.stringify(list.body.data).includes(`closed-${S}`), `${who} finds it in the list`);
        }
        // A listed app is named by its owner's own choice, so its refusal still says what it needs.
        await post(`/v1/apps/closed-${S}.html`, alice.token, { listing: 'listed' }, 'PATCH');
        const listed = await get(at, bob.token);
        assert(listed.status === 403 && listed.body.error?.code === 'ACCESS_DENIED', `a listed one says what it needs: ${show(listed)}`);
        assert((await get(`${at}/versions`, bob.token)).status === 200, 'a listed one gives its versions');
    });

    await test('A room: its id is the invitation, so whoever holds it reads it, and no list gives it', async () => {
        const id = (await post('/v1/realtime/rooms', alice.token, { app_type: `st${S}`, name: 'closed', is_public: false })).id as string;
        for (const [who, token] of [['bob', bob.token], ['carol', carol.token], ['nobody', undefined]] as const) {
            const held = await get(`/v1/realtime/rooms/${id}`, token);
            assert(held.status === 200 && held.body.data?.is_public === false, `${who} with the link: ${show(held)}`);
            const list = await get(`/v1/realtime/rooms?app_type=st${S}`, token);
            assert(list.status === 200 && !JSON.stringify(list.body.data).includes(id), `${who} finds it in the list: ${show(list)}`);
        }
        assert((await get(`/v1/realtime/rooms/${randomUUID()}`, bob.token)).status === 404, 'a made-up room');
        assert((await send(`/v1/realtime/rooms/${id}`, bob.token, undefined, 'DELETE')).status === 403, 'only its maker ends it');
        assert((await get(`/v1/realtime/rooms/${id}`, bob.token)).status === 200, 'and it is still there');
    });

    await test('A private organism: an invited person sees it, a member reads why an act is refused, two strangers meet nothing', async () => {
        const id = await makeOrganism(w, `Team ${S}`, CLOSED);
        const at = `/v1/organisms/${id}`;
        await post(`${at}/invitations`, alice.token, { invitee: dave.name });
        const names = async (token: string) => (await get('/v1/organisms/invitations/mine', token)).body.data.invitations.map((i: any) => i.organism.name);
        assert((await names(dave.token)).join() === `Team ${S}`, 'the invited person reads the invitation with its name');
        assert((await names(bob.token)).length === 0 && (await names(carolAgent.token)).length === 0, 'and nobody else does');
        await post(`${at}/invitations/accept`, dave.token, {});
        const member = await send(at, dave.token, { name: 'Mine now' }, 'PUT');
        assert(member.status === 403, `a member without the right reads why: ${show(member)}`);
        for (const [who, token] of [['bob', bob.token], ['carol', carolAgent.token]] as const) {
            const r = await send(at, token, { name: 'Mine now' }, 'PUT');
            assert(r.status === 404 && r.body.error?.code === 'NOT_FOUND', `${who}: ${show(r)}`);
        }
        assert((await get(at, dave.token)).body.data.organism.name === `Team ${S}`, 'nobody changed it');
        // The operator knows it is there: the refusal is the organism's own, and shows no content.
        const { ws } = await post(`${at}/workspaces`, alice.token, { name: 'Closed work' });
        for (const part of ['workspace', 'workspace/index', 'workspace/overview']) {
            const seen = await get(`${at}/${part}?ws=${ws}`, operator.token);
            assert(seen.status === 403 && seen.body.error?.code === 'ACCESS_DENIED', `the operator at ${part}: ${show(seen)}`);
            assert((await get(`${at}/${part}?ws=${ws}`, bob.token)).status === 404, `bob at ${part}`);
        }
    });

    await test('A public organism shows itself, and says who may do what', async () => {
        for (const token of [bob.token, carolAgent.token]) {
            const seen = await get(`/v1/organisms/${publicOrg}`, token);
            assert(seen.status === 200 && seen.body.data.organism?.id === publicOrg, `a stranger reads it: ${show(seen)}`);
            const act = await send(`/v1/organisms/${publicOrg}`, token, { name: 'Mine now' }, 'PUT');
            assert(act.status === 403, `a stranger reads why they may not change it: ${show(act)}`);
        }
        assert((await get(`/v1/organisms/${publicOrg}`, alice.token)).body.data.organism.name === `Listed ${S}`, 'nobody changed it');
    });

    await test('The owner\'s own agent without the permission reads which one it needs', async () => {
        const id = await makeOrganism(w, `Own ${S}`, CLOSED);
        const narrow = await makeAgent(BASE, alice, ['memory:read', 'organism:read'], `stnarrow${S}`);
        const rest = await send(`/v1/organisms/${id}`, narrow.token, { name: 'x' }, 'PUT');
        assert(rest.status === 403 && rest.body.error?.code === 'SCOPE_DENIED' && JSON.stringify(rest.body.error).includes('organism:'), `its owner's organism: ${show(rest)}`);
        const board = await makeBoard(w, `Own board ${S}`, 'private');
        const write = await send(`/v1/boards/${board}/posts`, narrow.token, { title: 'x', body: 'x' });
        assert(write.status === 403 && JSON.stringify(write.body.error).includes('social:write'), `its owner's board: ${show(write)}`);
        assert((await get(`/v1/boards/${board}/posts`, alice.token)).body.data.posts.length === 0, 'nothing was posted');
    });

    await test('A public board names itself to two strangers and to a caller signed out', async () => {
        const id = await makeBoard(w, `Open board ${S}`, 'public');
        for (const token of [bob.token, carolAgent.token, undefined]) {
            const r = await get(`/v1/boards/${id}/posts`, token);
            assert(r.status === 200, `the posts of a public board: ${show(r)}`);
        }
        for (const token of [bob.token, carol.token]) {
            const act = await send(`/v1/boards/${id}`, token, undefined, 'DELETE');
            assert(act.status === 403, `a stranger reads that it is not theirs to delete: ${show(act)}`);
        }
        assert((await get(`/v1/boards/${id}/posts`, alice.token)).status === 200, 'the board is still there');
    });

    await test('An unlisted agent: hidden from a stranger, open to a contact, and with the switch off its address answers as before', async () => {
        const at = `/v1/agents/${encodeURIComponent(aliceAgent.gaii)}`;
        const card = `/v1/a2a/${alice.name}/${aliceAgent.name}/agent-card.json`;
        assert((await get(at, bob.token)).status === 404 && (await get(card)).status === 404, 'hidden from bob and from a caller signed out');
        assert((await get(at, alice.token)).status === 200, 'its owner reads it');
        // Saving it tells nothing and opens nothing, and its presence is that of an address nobody has.
        const saved = await send('/v1/contacts', bob.token, { contact_id: aliceAgent.gaii });
        assert(saved.status === 404 && (await get(at, bob.token)).status === 404, `bob saves it: ${show(saved)}`);
        assert((await get('/v1/contacts', bob.token)).body.data.contacts.every((c: any) => c.contact_id !== aliceAgent.gaii), 'and it is not in his book');
        const near = (await get(`/v1/presence/${encodeURIComponent(aliceAgent.gaii)}`, bob.token)).body.data;
        assert(near.status === 'offline' && near.since === null, `its presence: ${JSON.stringify(near)}`);
        await post('/v1/contacts', alice.token, { contact_id: `${bob.name}@${nodeId}` });
        assert((await get(at, bob.token)).status === 200, 'a contact of the owner reads it');
        assert((await get(at, carolAgent.token)).status === 404, 'carol does not');
        // Off is the code default, which every node that ran before this version has.
        await setAgentsHidden(w, false);
        for (const token of [bob.token, carolAgent.token]) assert((await get(at, token)).status === 200, 'the address answers whoever has it');
        assert((await get(card)).status === 200, 'and so does its public card');
        const profile = await callTool(carolMcp, 'aimeat_agent_profile', { gaii: aliceAgent.gaii });
        assert(!profile.isError && profile.text.includes(aliceAgent.name), `the profile over MCP: ${profile.text.slice(0, 200)}`);
    });
}
if (!process.env.STRANGER_KINDS) await whatGoesOn();
await askWritesAsOwner(w, coreKinds);

finish();

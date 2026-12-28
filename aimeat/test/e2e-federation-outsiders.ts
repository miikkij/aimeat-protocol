/**
 * @file test/e2e-federation-outsiders.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Outsiders on a company node (federation phase D, decisions P25 to P27; design Development
 *   doc-mxqhbmxbvjru), between THREE REAL NODES booted in this process: C is the company node and runs a
 *   network as hub; H is an outsider's own node, a peer of C; P is a project node in C's network, in a role
 *   that names its calls.
 *
 *   WHAT IT ASSERTS:
 *     - D.1: an invitation that names the password way and 30 outsider days: the person registers, lists
 *       only the organism they were invited to, and is refused a new organism; an invitation that names
 *       Google is refused to a new password account and stays unused; an invitation for a home account is
 *       taken by that person's member account and refused to another person of the same home.
 *     - D.2: a person of P gets a member account on C but no session (CALLS_ONLY); their forwarded call of
 *       a tool the role names reaches C, and one of a tool it does not name is refused CALL_NOT_IN_ROLE.
 *
 *   The three nodes follow the run's backend (test/helpers/own-node-db.ts).
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-federation-outsiders
 * @version-history
 *   2026-12-28 — An outsider does not join an open organism without an invitation, on REST or MCP (Core FED-57).
 *   2026-12-17 — Outsider days mark only an account made for the invitation; a member account that was here before is not
 *     marked, and a later invitation lengthens an outsider's days.
 *   2026-12-17 — A Google invitation on a node with no Google sign-in is refused when it is made (SIGN_IN_NOT_OFFERED);
 *     one kept from before Google was switched off is accepted the ordinary way.
 *   2026-12-17 — An outsider publishes and follows nothing in the node's name (EXTERNAL_ACCOUNT), and nothing is written.
 *   v1.0.0 — 2026-12-16 — Initial (federation phase D).
 */
import type { Server } from 'node:http';
import { sign } from '../src/auth/keypair.js';
import { audienceProof } from '../src/services/signed-node-request.js';
import { pqRequestHeaders } from '../src/auth/pq-request.js';
import { HOME_SIGN_IN_PEER_FROM } from '../src/config/federation.js';
import { findMemberAccount } from '../src/services/member-account/lookup.js';
import { bootNode, setupOperator, addPeer, auth, type NodeState } from './helpers/federation-two-node.js';
import { suitePort } from './helpers/free-port.js';
import { ownerToken, registerOwner } from './helpers/owner-login.js';
import { randomBytes } from 'node:crypto';
import { hashInviteToken } from '../src/services/invitations.js';
import { isExternalAccount, externalMarkOf } from '../src/services/account/external.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';
import { BASE as RUNNER_BASE, test, assert, expectRefusal, finish } from './helpers/harness.js';

const stamp = Date.now().toString(36);
const C_ID = `aimeat-company-out-${stamp}`;
const H_ID = `aimeat-home-out-${stamp}`;
const P_ID = `aimeat-project-out-${stamp}`;
const NET = `out-${stamp}`.slice(0, 40);

let C!: NodeState;
let H!: NodeState;
let P!: NodeState;
let orgId = '';
let otherOrg = '';

const flags = { shareCatalogue: true, replicateMemory: false, allowRouting: true, allowMessaging: true, allowBroadcast: false, allowSettlement: false, allowFederatedAuth: true };
const PROJEKTI = { id: 'projekti', name: 'Project node', tier: 'member', flags, ttl_days: 30, connects_to: '*', calls: ['aimeat_workspace_list'] };

async function heartbeat(from: NodeState, to: NodeState): Promise<void> {
    const payload = { node_id: from.nodeId, timestamp: new Date().toISOString(), version: 'v1', software_version: HOME_SIGN_IN_PEER_FROM, stats: { uptime_hours: 1 } };
    const signed = JSON.stringify(payload);
    const body = JSON.stringify({ ...payload, signature: await sign(from.nodeKey.privateKey, signed), ...await audienceProof(from.nodeKey.privateKey, signed, to.nodeId) });
    const r = await to.json('/v1/federation/ping', { method: 'POST', body, headers: pqRequestHeaders(`${to.baseUrl}/v1/federation/ping`, { method: 'POST', body }) });
    assert(r.status === 200, `signed heartbeat ${from.nodeId} → ${to.nodeId}: ${r.status} ${JSON.stringify(r.body)}`);
}

/** A person of `home` signs in on `host` through their home: the raw answer. */
async function signInThrough(home: NodeState, host: NodeState, token: string): Promise<{ status: number; body: any }> {
    const consent = { recipient: `node:${host.nodeId}`, scope: 'auth', data_pattern: '_identity', purpose: 'federation_login' };
    assert((await home.json('/v1/consent', { method: 'POST', headers: auth(token), body: JSON.stringify(consent) })).status === 201, 'sign-in consent');
    const a = await home.json('/v1/federation/auth/attest', { method: 'POST', headers: auth(token), body: JSON.stringify({ audience: host.nodeId }) });
    assert(a.status === 200, `attest: ${a.status} ${JSON.stringify(a.body)}`);
    return host.json('/v1/ghii/login/federated', { method: 'POST', body: JSON.stringify({ attestation: a.body.data.attestation, signature: a.body.data.signature }) });
}

/** C's operator invites `email` to the organism; the token from the accept address. */
async function invite(body: Record<string, unknown>): Promise<string> {
    const r = await C.json(`/v1/organisms/${orgId}/invitations/email`, { method: 'POST', headers: auth(C.ownerToken), body: JSON.stringify({ orgRole: 'member', ...body }) });
    assert(r.status === 201, `invite: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
    return new URL(r.body.data.accept_url).searchParams.get('token') as string;
}
const accept = (token: string, body: Record<string, unknown>, bearer?: string) =>
    C.json(`/v1/invitations/${encodeURIComponent(token)}/accept`, { method: 'POST', headers: bearer ? auth(bearer) : {}, body: JSON.stringify(body) });

console.log('\n=== Outsiders on a company node ===\n');

const servers: Server[] = [];
try {
    await test('C, H and P boot; C makes two organisms, H is C\'s peer, and P joins C\'s network as a project node', async () => {
        C = await bootNode(suitePort(31700, RUNNER_BASE), C_ID, { federationAuthPolicy: 'all_peers', federationMemberAccounts: true });
        servers.push(C.server);
        H = await bootNode(suitePort(31800, RUNNER_BASE), H_ID, { federationAuthPolicy: 'all_peers' });
        servers.push(H.server);
        P = await bootNode(suitePort(31900, RUNNER_BASE), P_ID, { federationAuthPolicy: 'all_peers' });
        servers.push(P.server);
        await setupOperator(C, `outcop${stamp}`);
        await setupOperator(H, `outhop${stamp}`);
        await setupOperator(P, `outpop${stamp}`);
        await addPeer(C, H_ID, H.baseUrl, H.nodeKey.publicKey, { tier: 'member', allow_federated_auth: true });
        await addPeer(H, C_ID, C.baseUrl, C.nodeKey.publicKey, { tier: 'member', allow_federated_auth: true });
        await heartbeat(H, C);
        await heartbeat(C, H);
        for (const name of [`Project ${stamp}`, `Other ${stamp}`]) {
            const r = await C.json('/v1/organisms', { method: 'POST', headers: auth(C.ownerToken), body: JSON.stringify({ name, description: 'x', type: 'team', visibility: 'public' }) });
            assert(r.status === 201, `organism: ${r.status} ${JSON.stringify(r.body?.error)}`);
            if (!orgId) orgId = r.body.data.organism.id; else otherOrg = r.body.data.organism.id;
        }
        const made = await C.json('/v1/federation/networks', { method: 'POST', headers: auth(C.ownerToken), body: JSON.stringify({ id: NET, name: 'Company', roles: [PROJEKTI] }) });
        assert(made.status === 201, `network: ${made.status} ${JSON.stringify(made.body)}`);
        const role = (made.body.data.network.roles as any[]).find(r => r.id === 'projekti');
        assert(JSON.stringify(role?.calls) === '["aimeat_workspace_list"]', `the role's calls are read back: ${JSON.stringify(role)}`);
        const code = await C.json(`/v1/federation/networks/${NET}/invites`, { method: 'POST', headers: auth(C.ownerToken), body: JSON.stringify({ role: 'projekti' }) });
        assert(code.status === 201, `invite P: ${code.status}`);
        const joined = await P.json('/v1/federation/network/join', { method: 'POST', headers: auth(P.ownerToken), body: JSON.stringify({ hub_url: C.baseUrl, code: code.body.data.code }) });
        assert(joined.status === 201, `P joins: ${joined.status} ${JSON.stringify(joined.body).slice(0, 300)}`);
        await heartbeat(P, C);
        await heartbeat(C, P);
    });

    await test('D.1: a password invitation with 30 outsider days: the person registers, lists only their organism and makes none', async () => {
        const token = await invite({ email: `ext1-${stamp}@example.test`, sign_in: 'password', external_days: 30 });
        const read = await C.json(`/v1/invitations/${encodeURIComponent(token)}`);
        assert(read.body?.data?.invitation?.sign_in === 'password' && read.body.data.invitation.external_days === 30, `the page reads the way: ${JSON.stringify(read.body?.data?.invitation).slice(0, 300)}`);
        const r = await accept(token, { username: `ext1${stamp}`, password: `Pw-${stamp}-strong!A1`, display_name: 'Ext One' });
        assert(r.status === 200 && r.body.data.status === 'joined' && typeof r.body.data.token === 'string', `accept: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
        const ext = r.body.data.token as string;
        const listed = ((await C.json('/v1/organisms?visibility=public', { headers: auth(ext) })).body?.data?.organisms ?? []).map((o: any) => o.id);
        assert(listed.includes(orgId) && !listed.includes(otherOrg), `an outsider lists only their organism: ${JSON.stringify(listed)}`);
        const made = await C.json('/v1/organisms', { method: 'POST', headers: auth(ext), body: JSON.stringify({ name: `Ext own ${stamp}`, description: 'x', type: 'team' }) });
        expectRefusal(made, 403, 'EXTERNAL_ACCOUNT');
        const all = ((await C.json('/v1/organisms?visibility=public', { headers: auth(C.ownerToken) })).body?.data?.organisms ?? []).map((o: any) => o.name);
        assert(!all.includes(`Ext own ${stamp}`), 'no organism was made');
        // The node signs a publication's use rights with its own key, so an outsider makes none and follows none.
        expectRefusal(await C.json('/v1/publications', { method: 'POST', headers: auth(ext), body: JSON.stringify({ id: `ext-${stamp}`.toLowerCase().slice(0, 40), title: 'Ext' }) }), 403, 'EXTERNAL_ACCOUNT');
        const pubs = await C.json('/v1/publications', { headers: auth(ext) });
        assert(pubs.status === 200 && (pubs.body.data.publications as unknown[]).length === 0, `no publication was made: ${JSON.stringify(pubs.body?.data)}`);
        expectRefusal(await C.json('/v1/publications/following', { method: 'POST', headers: auth(ext), body: JSON.stringify({ publisher_url: P.baseUrl, publication: 'manual', credential: [{ text: '{}', signature: 'x' }] }) }), 403, 'EXTERNAL_ACCOUNT');
        const follows = await C.json('/v1/publications/following', { headers: auth(ext) });
        assert(follows.status === 200 && (follows.body.data.following as unknown[]).length === 0, `nothing is followed: ${JSON.stringify(follows.body?.data)}`);
    });

    await test('D.1: an outsider does not join an open organism they were not invited to, by themselves or through their agent; they may ask one that decides, and others join as before', async () => {
        const make = async (name: string, join_policy: string): Promise<string> => {
            const r = await C.json('/v1/organisms', { method: 'POST', headers: auth(C.ownerToken), body: JSON.stringify({ name: `${name} ${stamp}`, description: 'x', type: 'team', visibility: 'public', join_policy }) });
            assert(r.status === 201 && r.body.data.organism.joinPolicy === join_policy, `${name}: ${r.status} ${JSON.stringify(r.body?.data?.organism ?? r.body?.error).slice(0, 300)}`);
            return r.body.data.organism.id as string;
        };
        const openOrg = await make('Open', 'open');
        const askOrg = await make('Ask', 'approval_required');
        const name = `ext1${stamp}`;
        const ext = await ownerToken(C.baseUrl, name, `Pw-${stamp}-strong!A1`);
        const join = (id: string, token: string) => C.json(`/v1/organisms/${id}/join`, { method: 'POST', headers: auth(token), body: '{}' });
        expectRefusal(await join(openOrg, ext), 403, 'EXTERNAL_ACCOUNT');
        const agent = await makeAgent(C.baseUrl, { name, token: ext }, ['organism:read', 'organism:write', 'social:write'], `extbot${stamp}`.slice(0, 30));
        const mcp = await callTool(await openSession(C.baseUrl, agent.token, 'ext-agent'), 'aimeat_organism_join', { organism_id: openOrg });
        assert(mcp.isError && /EXTERNAL_ACCOUNT|outsider/.test(mcp.text), `their agent is refused: ${mcp.text.slice(0, 300)}`);
        const membersOf = async (id: string) => JSON.stringify((await C.json(`/v1/organisms/${id}/members`, { headers: auth(C.ownerToken) })).body);
        assert(!(await membersOf(openOrg)).includes(name), 'the outsider is not a member of the open organism');
        // One of its owners decides a request, so an outsider may ask.
        const asked = await join(askOrg, ext);
        assert(asked.status === 202 && asked.body.data.status === 'pending', `a request waits for an owner: ${asked.status} ${JSON.stringify(asked.body?.error)}`);
        const greta = await registerOwner(C.baseUrl, `outgreta${stamp}`);
        const joined = await join(openOrg, greta.token);
        assert(joined.status === 201 && (await membersOf(openOrg)).includes(greta.name), `a person who is no outsider joins: ${joined.status} ${JSON.stringify(joined.body?.error)}`);
    });

    await test('D.1: a Google invitation on a node with no Google sign-in is refused when it is made, and nothing is sent', async () => {
        const email = `ext2-${stamp}@example.test`;
        const r = await C.json(`/v1/organisms/${orgId}/invitations/email`, { method: 'POST', headers: auth(C.ownerToken), body: JSON.stringify({ orgRole: 'member', email, sign_in: 'google' }) });
        expectRefusal(r, 400, 'SIGN_IN_NOT_OFFERED');
        const listed = await C.json(`/v1/organisms/${orgId}/invitations/email`, { headers: auth(C.ownerToken) });
        assert(listed.status === 200 && !JSON.stringify(listed.body).includes(email), `no invitation was stored: ${JSON.stringify(listed.body).slice(0, 300)}`);
    });

    await test('D.1: a Google invitation kept from before Google sign-in was switched off is accepted the ordinary way', async () => {
        const sent = await invite({ email: `ext2c-${stamp}@example.test`, sign_in: 'password', external_days: 30 });
        // The invitation as it stays when the operator switches Google sign-in off after sending it: the same
        // record with the Google way, which the node no longer lets anyone make.
        const rec = await C.storage.getInvitationByHash(hashInviteToken(sent));
        const token = randomBytes(32).toString('hex');
        await C.storage.createInvitation({ ...rec!, id: `${rec!.id}g`, tokenHash: hashInviteToken(token), meta: { ...(rec!.meta ?? {}), sign_in: 'google' } });
        const read = await C.json(`/v1/invitations/${encodeURIComponent(token)}`);
        assert(read.status === 200 && read.body.data.invitation.sign_in === null && read.body.data.invitation.external_days === 30, `the page is told no way: ${JSON.stringify(read.body?.data?.invitation).slice(-200)}`);
        const r = await accept(token, { username: `ext2c${stamp}`, password: `Pw-${stamp}-strong!A3`, display_name: 'Ext Three' });
        assert(r.status === 200 && r.body.data.status === 'joined', `accepted the ordinary way: ${r.status} ${JSON.stringify(r.body?.error)}`);
        const members = await C.json(`/v1/organisms/${orgId}/members`, { headers: auth(C.ownerToken) });
        assert(JSON.stringify(members.body).includes(`ext2c${stamp}`), 'the person is a member');
    });


    await test('D.1: a home invitation is taken by that person\'s member account, and refused to another person of the same home', async () => {
        const bob = await registerOwner(H.baseUrl, `outbob${stamp}`);
        const carol = await registerOwner(H.baseUrl, `outcarol${stamp}`);
        const token = await invite({ email: `bob-${stamp}@example.test`, sign_in: 'home', home: `${bob.name}@${H_ID}` });
        const carolIn = await signInThrough(H, C, carol.token);
        assert(carolIn.status === 200 && carolIn.body.data.member_account === true, `carol signs in on C: ${carolIn.status}`);
        const wrong = await accept(token, {}, carolIn.body.data.token);
        assert(wrong.status === 403 && wrong.body?.error?.code === 'SIGN_IN_MISMATCH', `another person of H is refused: ${wrong.status} ${JSON.stringify(wrong.body?.error)}`);
        const bobIn = await signInThrough(H, C, bob.token);
        assert(bobIn.status === 200 && bobIn.body.data.member_account === true, `bob signs in on C: ${bobIn.status}`);
        const ok = await accept(token, {}, bobIn.body.data.token);
        assert(ok.status === 200 && ok.body.data.status === 'joined', `bob joins: ${ok.status} ${JSON.stringify(ok.body).slice(0, 300)}`);
        const account = await findMemberAccount(C.storage, `${bob.name}@${H_ID}`);
        const members = await C.json(`/v1/organisms/${orgId}/members`, { headers: auth(C.ownerToken) });
        assert(!!account && JSON.stringify(members.body).includes(account.ownerName), `bob's member account is in the organism: ${JSON.stringify(members.body).slice(0, 300)}`);
    });

    await test('D.1: outsider days mark only an account made for the invitation; one that was here before joins as before', async () => {
        // Eve's member account on C exists before the invitation is sent.
        const eve = await registerOwner(H.baseUrl, `outeve${stamp}`);
        const eveIn = await signInThrough(H, C, eve.token);
        assert(eveIn.status === 200 && eveIn.body.data.member_account === true, `eve signs in on C first: ${eveIn.status}`);
        await new Promise(r => setTimeout(r, 20));
        const token = await invite({ email: `eve-${stamp}@example.test`, sign_in: 'home', home: `${eve.name}@${H_ID}`, external_days: 30 });
        const ok = await accept(token, {}, eveIn.body.data.token);
        assert(ok.status === 200 && ok.body.data.status === 'joined', `eve joins: ${ok.status} ${JSON.stringify(ok.body?.error)}`);
        const account = await findMemberAccount(C.storage, `${eve.name}@${H_ID}`);
        assert(!!account && !(await isExternalAccount(C.storage, account.ownerName)), 'the account that was here before is not made an outsider');
        // An account made for an invitation with days is one (the password case of the first D.1 test).
    });

    await test('D.1: a later invitation lengthens an outsider\'s days and adds its organism', async () => {
        const frank = await registerOwner(H.baseUrl, `outfrank${stamp}`);
        const home = { sign_in: 'home', home: `${frank.name}@${H_ID}` };
        const first = await invite({ email: `frank-${stamp}@example.test`, ...home, external_days: 7 });
        const frankIn = await signInThrough(H, C, frank.token);
        assert(frankIn.status === 200, `frank signs in on C: ${frankIn.status}`);
        assert((await accept(first, {}, frankIn.body.data.token)).status === 200, 'frank joins for 7 days');
        const account = await findMemberAccount(C.storage, `${frank.name}@${H_ID}`);
        const week = await externalMarkOf(C.storage, account!.ownerName);
        assert(!!week && Date.parse(week.until) < Date.now() + 8 * 86_400_000, `an outsider for 7 days: ${JSON.stringify(week)}`);
        const second = await C.json(`/v1/organisms/${otherOrg}/invitations/email`, { method: 'POST', headers: auth(C.ownerToken), body: JSON.stringify({ orgRole: 'member', email: `frank-${stamp}@example.test`, ...home, external_days: 90 }) });
        assert(second.status === 201, `the second invitation: ${second.status} ${JSON.stringify(second.body?.error)}`);
        const token = new URL(second.body.data.accept_url).searchParams.get('token') as string;
        assert((await accept(token, {}, frankIn.body.data.token)).status === 200, 'frank joins the second organism');
        const longer = await externalMarkOf(C.storage, account!.ownerName);
        assert(!!longer && Date.parse(longer.until) > Date.now() + 80 * 86_400_000 && longer.organisms.includes(otherOrg), `the days are 90 and the second organism is on the mark: ${JSON.stringify(longer)}`);
    });

    await test('D.2: a person of P gets a member account on C but no session; their forwarded call of the named tool reaches C, another tool is refused', async () => {
        const dan = await registerOwner(P.baseUrl, `outdan${stamp}`);
        const danIn = await signInThrough(P, C, dan.token);
        expectRefusal(danIn, 403, 'CALLS_ONLY');
        assert(!!(await findMemberAccount(C.storage, `${dan.name}@${P_ID}`)), 'the member account was made, for the forwarded calls');
        // dan lets P act for them on C, as for any forwarded call.
        const actOk = await P.json('/v1/consent', { method: 'POST', headers: auth(dan.token), body: JSON.stringify({ recipient: `node:${C_ID}`, scope: 'auth', data_pattern: '_act', purpose: 'federation_act' }) });
        assert(actOk.status === 201, `act consent: ${actOk.status} ${JSON.stringify(actOk.body?.error)}`);
        const agent = await makeAgent(P.baseUrl, dan, ['organism:read', 'memory:read', 'social:read'], `outdanagent${stamp}`.slice(0, 30));
        const session = await openSession(P.baseUrl, agent.token, 'outsiders-dan');
        const add = await C.json(`/v1/organisms/${orgId}/members`, { method: 'POST', headers: auth(C.ownerToken), body: JSON.stringify({ ghii: `${dan.name}@${P_ID}`, role: 'member' }) });
        assert(add.status === 201, `C adds dan to the organism: ${add.status} ${JSON.stringify(add.body?.error)}`);
        const named = await callTool(session, 'aimeat_workspace_list', { node: C_ID, organism_id: orgId });
        assert(!named.isError && named.data?.node === C_ID, `the named tool runs on C: ${named.text.slice(0, 300)}`);
        const other = await callTool(session, 'aimeat_board_list', { node: C_ID });
        assert(other.isError && other.text.includes('CALL_NOT_IN_ROLE'), `another tool is refused: ${other.text.slice(0, 300)}`);
    });
} finally {
    for (const s of servers) s.close();
}

finish();

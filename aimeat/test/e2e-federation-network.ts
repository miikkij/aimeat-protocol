/**
 * @file test/e2e-federation-network.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A network of THREE REAL NODES booted in this process (federation phase 1, decisions
 *   P3, P4, P6, P7, P13 of 2026-12-13): K runs the network as hub, A and B join it with one-time
 *   codes that name a role, and A and B connect to each other with no operator pressing anything.
 *
 *   WHAT IT ASSERTS:
 *     - K's operator creates a network with the template roles; a person who is not the operator is
 *       refused; a bad id and an unknown role in a code are refused.
 *     - A joins with a code naming `sisainen`: K holds A as an active member-tier peer, A holds K, and
 *       A keeps the hub-signed credential, rules and revocations. A code is used once; a code whose
 *       role was removed before use is refused while the code stays unused.
 *     - A connects to B (B joined as `kumppani`): each checks the other's credential with K's key and
 *       both hold an active peer at the tier the rules give. A credential signed by anyone but K, and
 *       a real credential in a request signed by another node, are refused before anything is written.
 *     - K publishes new roles (rules version 2) and withdraws B (revocations version 2): K parks its own
 *       link to B at once, A's sync round fetches both documents and parks the link the network made
 *       to B, and B is no longer answered as a member by K.
 *     - A live member renews its credential; a withdrawn one cannot.
 *     - The hub says in one call which members are behind (the rules they hold, their version and
 *       health), and an AIMEAT group tied to the network holds its live members by itself: a withdrawn
 *       member leaves it (federation phase 3, V8 and V9).
 *
 *   The three nodes follow the run's backend (test/helpers/own-node-db.ts).
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-federation-network
 * @version-history
 *   2026-12-28 — The publish of the edited row names the digest of its preview, which node 5.0.0 requires.
 *   v1.2.0 — 2026-12-14 — aimeat_federation_network create and roles over MCP, read back on K's REST list and the
 *     status action; a person's agent is refused the create and no network is left.
 *   v1.1.1 — 2026-12-14 — A's membership is read with getMembership: the record is keyed by hub and
 *     network since federation phase 4 (finding L1); the test's setup no longer matched the node.
 *   v1.1.0 — 2026-12-13 — The members behind, and the network's AIMEAT group (federation phase 3).
 *   v1.0.0 — 2026-12-13 — Initial (federation phase 1, network membership).
 */
import type { Server } from 'node:http';
import { sign } from '../src/auth/keypair.js';
import { signNodeRequest } from '../src/services/signed-node-request.js';
import { pqRequestHeaders } from '../src/auth/pq-request.js';
import { MEMBERSHIP_KIND } from '../src/services/federation/network/documents.js';
import { renewOwnCredential } from '../src/services/federation/network/member.js';
import { getMembership } from '../src/services/federation/network/store.js';
import { bootNode, setupOperator, auth, type NodeState } from './helpers/federation-two-node.js';
import { suitePort } from './helpers/free-port.js';
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';
import { BASE as RUNNER_BASE, test, assert, expectRefusal, finish } from './helpers/harness.js';

const stamp = Date.now().toString(36);
const K_ID = `aimeat-hub-k-${stamp}`;
const A_ID = `aimeat-member-a-${stamp}`;
const B_ID = `aimeat-member-b-${stamp}`;
const NET = `acme-${stamp}`.slice(0, 40);

let K!: NodeState;
let A!: NodeState;
let B!: NodeState;
let codeA = '';
let codeB = '';
let groupId = '';

const peerOf = async (node: NodeState, id: string) => node.storage.getFederationPeer(id);
const invite = (role: string, extra: Record<string, unknown> = {}) =>
    K.json(`/v1/federation/networks/${NET}/invites`, { method: 'POST', headers: auth(K.ownerToken), body: JSON.stringify({ role, ...extra }) });
const join = (node: NodeState, code: string) =>
    node.json('/v1/federation/network/join', { method: 'POST', headers: auth(node.ownerToken), body: JSON.stringify({ hub_url: K.baseUrl, code }) });
const status = async (node: NodeState) => (await node.json('/v1/federation/networks', { headers: auth(node.ownerToken) })).body.data;

/** A connect request to B, signed by `signer` with `fields`, showing `credential`. */
async function connectAs(signer: NodeState, credential: unknown, serial: string): Promise<{ status: number; body: any }> {
    const headers = await signNodeRequest(signer.storage, signer.config, B_ID, { network: NET, serial });
    const body = JSON.stringify({ network: NET, credential });
    return B.json('/v1/federation/network/connect', {
        method: 'POST', body, headers: { ...headers, ...pqRequestHeaders(`${B.baseUrl}/v1/federation/network/connect`, { method: 'POST', body }) },
    });
}

console.log('\n=== A network: a hub, codes with a role, members that connect by themselves ===\n');

const servers: Server[] = [];
try {
    await test('K, A and B boot with keys of their own, and K\'s operator creates a network with the template roles', async () => {
        K = await bootNode(suitePort(31700, RUNNER_BASE), K_ID);
        servers.push(K.server);
        A = await bootNode(suitePort(31800, RUNNER_BASE), A_ID);
        servers.push(A.server);
        B = await bootNode(suitePort(31900, RUNNER_BASE), B_ID);
        servers.push(B.server);
        await setupOperator(K, `hubop${stamp}`);
        await setupOperator(A, `aop${stamp}`);
        await setupOperator(B, `bop${stamp}`);
        const r = await K.json('/v1/federation/networks', { method: 'POST', headers: auth(K.ownerToken), body: JSON.stringify({ id: NET, name: 'Acme' }) });
        assert(r.status === 201, `create: ${r.status} ${JSON.stringify(r.body)}`);
        const net = r.body.data.network;
        assert(net.rules_version === 1 && net.roles.some((x: any) => x.id === 'sisainen') && net.roles.some((x: any) => x.id === 'kumppani'), `template roles: ${JSON.stringify(net.roles)}`);
        const again = await K.json('/v1/federation/networks', { method: 'POST', headers: auth(K.ownerToken), body: JSON.stringify({ id: NET, name: 'Acme' }) });
        expectRefusal(again, 409, 'NETWORK_EXISTS');
    });

    await test('The roles live as rows of the network\'s own organism: an edit there reaches the rules only when published', async () => {
        const net = (await status(K)).hub[0];
        assert(net.organism_id && net.roles_workspace, `the network names its organism: ${JSON.stringify({ o: net.organism_id, w: net.roles_workspace })}`);
        const rowsPath = `/v1/organisms/${net.organism_id}/workspace/rows/network-role?ws=${net.roles_workspace}`;
        const listed = await K.json(rowsPath, { headers: auth(K.ownerToken) });
        assert(listed.status === 200 && (listed.body.data.rows ?? []).length === net.roles.length, `one row per role: ${listed.status} ${JSON.stringify(listed.body).slice(0, 300)}`);
        const sisainen = net.roles.find((r: any) => r.id === 'sisainen');
        const edit = await K.json(rowsPath, { method: 'POST', headers: auth(K.ownerToken), body: JSON.stringify({ row_id: 'sisainen', body: { name: 'Internal staff', tier: sisainen.tier, ttl_days: 20, connects_to: sisainen.connects_to, flags: sisainen.flags } }) });
        assert(edit.status === 200, `edit the role row: ${edit.status} ${JSON.stringify(edit.body)}`);
        assert((await status(K)).hub[0].rules_version === 1, 'an edit alone does not publish');
        const seen = await K.json(`/v1/federation/networks/${NET}/publish/preview`, { headers: auth(K.ownerToken) });
        assert(seen.status === 200, `preview: ${seen.status} ${JSON.stringify(seen.body)}`);
        const pub = await K.json(`/v1/federation/networks/${NET}/publish`, { method: 'POST', headers: auth(K.ownerToken), body: JSON.stringify({ digest: seen.body.data.digest }) });
        assert(pub.status === 200 && pub.body.data.network.rules_version === 2, `publish: ${pub.status} ${JSON.stringify(pub.body)}`);
        const after = pub.body.data.network.roles.find((r: any) => r.id === 'sisainen');
        assert(after.name === 'Internal staff' && after.ttl_days === 20, `the published role is the row: ${JSON.stringify(after)}`);
        const bad = await K.json(rowsPath, { method: 'POST', headers: auth(K.ownerToken), body: JSON.stringify({ row_id: 'broken', body: { name: 'Broken', tier: 'member', ttl_days: 5, connects_to: ['no-such-role'], flags: {} } }) });
        assert(bad.status === 200, `a row naming an unknown role is stored: ${bad.status}`);
        const refused = await K.json(`/v1/federation/networks/${NET}/publish`, { method: 'POST', headers: auth(K.ownerToken) });
        expectRefusal(refused, 400, 'VALIDATION_ERROR');
        assert((await status(K)).hub[0].rules_version === 2, 'a refused publish signs nothing');
        await K.json(`/v1/organisms/${net.organism_id}/workspace/rows/network-role/broken?ws=${net.roles_workspace}`, { method: 'DELETE', headers: auth(K.ownerToken) });
    });

    await test('A person who is not K\'s operator cannot create a network or make a code; a bad id and an unknown role are refused', async () => {
        const person = await registerOwner(K.baseUrl, `kperson${stamp}`);
        expectRefusal(await K.json('/v1/federation/networks', { method: 'POST', headers: auth(person.token), body: JSON.stringify({ id: 'other-net', name: 'X' }) }), 403);
        expectRefusal(await K.json(`/v1/federation/networks/${NET}/invites`, { method: 'POST', headers: auth(person.token), body: JSON.stringify({ role: 'sisainen' }) }), 403);
        expectRefusal(await K.json('/v1/federation/networks', { method: 'POST', headers: auth(K.ownerToken), body: JSON.stringify({ id: 'Bad Id!', name: 'X' }) }), 400);
        expectRefusal(await invite('nonexistent-role'), 400, 'ROLE_UNKNOWN');
    });

    await test('Every operator route refuses a person who is not the operator, and the MCP tool answers the operator and refuses that person', async () => {
        const person = await registerOwner(K.baseUrl, `kp2${stamp}`);
        const calls: Array<[string, string, unknown?]> = [
            ['GET', '/v1/federation/networks'],
            ['POST', '/v1/federation/networks', { id: 'x-net', name: 'X' }],
            ['PUT', `/v1/federation/networks/${NET}/roles`, { roles: [] }],
            ['POST', `/v1/federation/networks/${NET}/publish`, {}],
            ['POST', `/v1/federation/networks/${NET}/invites`, { role: 'sisainen' }],
            ['DELETE', `/v1/federation/networks/${NET}/members/${A_ID}`],
            ['PUT', `/v1/federation/networks/${NET}/distribution`, { group: 'new' }],
            ['POST', '/v1/federation/network/join', { hub_url: K.baseUrl, code: 'x' }],
            ['POST', '/v1/federation/network/connect-to', { network: NET, member_url: B.baseUrl }],
            ['POST', '/v1/federation/network/leave', { network: NET }],
            ['POST', '/v1/federation/network/sync', {}],
        ];
        for (const [method, path, body] of calls) {
            const r = await K.json(path, { method, headers: auth(person.token), ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
            assert(r.status === 403, `${method} ${path} refuses a person who is not the operator: ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
        }
        const opAgent = await makeAgent(K.baseUrl, { name: K.ownerName, token: K.ownerToken }, ['operator:admin']);
        const op = await openSession(K.baseUrl, opAgent.token, 'hub operator');
        const st = await callTool(op, 'aimeat_federation_network', { action: 'status' });
        assert(!st.isError && st.data?.hub?.some((n: any) => n.id === NET), `the tool answers the operator's agent: ${st.text.slice(0, 300)}`);
        const personAgent = await makeAgent(K.baseUrl, person, ['memory:read']);
        const ps = await openSession(K.baseUrl, personAgent.token, 'not the operator');
        const refused = await callTool(ps, 'aimeat_federation_network', { action: 'invite', network: NET, role: 'sisainen' });
        assert(refused.isError || !refused.offered, `the tool refuses a person who is not the operator: ${refused.text.slice(0, 300)}`);
    });

    await test('A joins with a code naming the internal role: both hold an active link, A keeps the hub-signed credential', async () => {
        const r = await invite('sisainen', { label: 'node A' });
        assert(r.status === 201 && typeof r.body.data.code === 'string', `invite: ${r.status} ${JSON.stringify(r.body)}`);
        codeA = r.body.data.code;
        const j = await join(A, codeA);
        assert(j.status === 201, `join: ${j.status} ${JSON.stringify(j.body)}`);
        assert(j.body.data.network.id === NET && j.body.data.network.role === 'sisainen' && j.body.data.network.hub === K_ID, `membership: ${JSON.stringify(j.body.data)}`);
        const kSide = await peerOf(K, A_ID);
        assert(kSide?.status === 'active' && kSide.tier === 'member', `K holds A: ${JSON.stringify(kSide && { status: kSide.status, tier: kSide.tier })}`);
        const aSide = await peerOf(A, K_ID);
        assert(aSide?.status === 'active', `A holds K: ${JSON.stringify(aSide && { status: aSide.status, tier: aSide.tier })}`);
        const k = await status(K);
        assert(k.hub[0].members.some((m: any) => m.node_id === A_ID && m.role === 'sisainen'), `K lists A as member: ${JSON.stringify(k.hub[0].members)}`);
    });

    await test('A code is used once: B cannot join with A\'s code', async () => {
        const j = await join(B, codeA);
        expectRefusal(j, 400, 'INVALID_CODE');
        const kb = await peerOf(K, B_ID);
        assert(kb?.status !== 'active', `B is not admitted with a used code: ${kb?.status}`);
    });

    await test('A code whose role is removed before use is refused, and stays unused', async () => {
        const temp = await invite('lahettilas');
        assert(temp.status === 201, `invite: ${temp.status}`);
        const before = (await status(K)).hub[0];
        const roles = before.roles.filter((r: any) => r.id !== 'lahettilas');
        const put = await K.json(`/v1/federation/networks/${NET}/roles`, { method: 'PUT', headers: auth(K.ownerToken), body: JSON.stringify({ roles }) });
        assert(put.status === 200 && put.body.data.network.rules_version === before.rules_version + 1, `publish roles: ${put.status} ${JSON.stringify(put.body)}`);
        const rows = await K.json(`/v1/organisms/${before.organism_id}/workspace/rows/network-role?ws=${before.roles_workspace}`, { headers: auth(K.ownerToken) });
        assert(!(rows.body.data.rows ?? []).some((r: any) => (r.row_id ?? r.rowId) === 'lahettilas'), 'the organism\'s rows follow the roles sent here');
        const j = await join(B, temp.body.data.code);
        assert(j.status === 409 && j.body.error?.code === 'NETWORK_ROLE_GONE', `role gone: ${j.status} ${JSON.stringify(j.body)}`);
        const invites = await K.json('/v1/federation/link-invites', { headers: auth(K.ownerToken) });
        const rec = (invites.body.data?.invites ?? invites.body.data ?? []).find((i: any) => i.role === 'lahettilas');
        assert(rec && !rec.consumedAt && !rec.consumed_at, `the code stays unused: ${JSON.stringify(rec)}`);
    });

    await test('B joins as partner, and A connects to B with no operator pressing anything', async () => {
        const r = await invite('kumppani');
        codeB = r.body.data.code;
        const j = await join(B, codeB);
        assert(j.status === 201 && j.body.data.network.role === 'kumppani', `B joins: ${j.status} ${JSON.stringify(j.body)}`);
        const c = await A.json('/v1/federation/network/connect-to', { method: 'POST', headers: auth(A.ownerToken), body: JSON.stringify({ network: NET, member_url: B.baseUrl }) });
        assert(c.status === 200 && c.body.data.node_id === B_ID && c.body.data.tier === 'member', `connect: ${c.status} ${JSON.stringify(c.body)}`);
        const ab = await peerOf(A, B_ID);
        const ba = await peerOf(B, A_ID);
        assert(ab?.status === 'active' && ba?.status === 'active', `both hold the link: A→B ${ab?.status}, B→A ${ba?.status}`);
        assert(ab!.replicateMemory === false && ab!.allowMessaging === true, `the partner role's flags hold on A's side: ${JSON.stringify({ replicate: ab!.replicateMemory, messaging: ab!.allowMessaging })}`);
    });

    await test('B refuses a credential not signed by K, and a real credential in a request another node signed', async () => {
        const now = Date.now();
        const fake = JSON.stringify({
            kind: MEMBERSHIP_KIND, network: NET, hub: K_ID, node_id: A_ID, node_url: A.baseUrl, public_key: A.nodeKey.publicKey,
            role: 'sisainen', tags: [], serial: 'forged', rules_version: 1, issued_at: new Date(now).toISOString(), expires_at: new Date(now + 86_400_000).toISOString(),
        });
        const forged = await connectAs(A, { text: fake, signature: await sign(A.nodeKey.privateKey, fake) }, 'forged');
        expectRefusal(forged, 401, 'INVALID_SIGNATURE');
        // The membership is read the way the node reads it: its record is keyed by hub and network
        // since federation phase 4 (finding L1), so the key phase 1 wrote is gone.
        const aMembership = (await getMembership(A.storage, NET, K_ID))!;
        const replayedBy = await connectAs(K, aMembership.credential, aMembership.serial);
        expectRefusal(replayedBy, 401);
    });

    await test('A member checks the hub\'s post-quantum signature: A kept K\'s ML-DSA-65 key from K\'s card', async () => {
        const m = await getMembership(A.storage, NET);
        assert(typeof m?.hubPqPublicKey === 'string' && m.hubPqPublicKey.length > 100, `A holds K's ML-DSA-65 key: ${String(m?.hubPqPublicKey).slice(0, 20)}`);
    });

    await test('A renews while linked to B: A shows B the new credential, and B keeps the link through its sync round', async () => {
        const before = await getMembership(A.storage, NET);
        const renewed = await renewOwnCredential({ storage: A.storage, config: A.config, peers: new Map() }, before!);
        assert(renewed.ok, `renew: ${JSON.stringify(renewed)}`);
        const aNow = await getMembership(A.storage, NET);
        assert(aNow!.serial !== before!.serial, 'A holds a new serial');
        const bView = (await getMembership(B.storage, NET))!.connections!.find(c => c.nodeId === A_ID);
        assert(bView?.serial === aNow!.serial, `B's record of A moved to the new serial: ${bView?.serial} vs ${aNow!.serial}`);
        const sync = await B.json('/v1/federation/network/sync', { method: 'POST', headers: auth(B.ownerToken) });
        assert(sync.status === 200, `B sync: ${sync.status}`);
        assert((await peerOf(B, A_ID))?.status === 'active', 'B keeps its link to A after A renewed');
        const kMembers = (await status(K)).hub[0].members.filter((x: any) => x.node_id === A_ID);
        assert(kMembers.length === 1, `K lists A once after the renewal: ${kMembers.length}`);
    });

    await test('New rules reach links that exist: the partner role loses settlement, and both K\'s and A\'s links to B lose it', async () => {
        assert((await peerOf(A, B_ID))!.allowSettlement === true && (await peerOf(K, B_ID))!.allowSettlement === true, 'settlement is on before');
        const roles = (await status(K)).hub[0].roles.map((r: any) => (r.id === 'kumppani' ? { ...r, flags: { ...r.flags, allowSettlement: false } } : r));
        const put = await K.json(`/v1/federation/networks/${NET}/roles`, { method: 'PUT', headers: auth(K.ownerToken), body: JSON.stringify({ roles }) });
        assert(put.status === 200, `publish: ${put.status} ${JSON.stringify(put.body)}`);
        assert((await peerOf(K, B_ID))!.allowSettlement === false, 'K\'s own link to B follows the new rules at once');
        const sync = await A.json('/v1/federation/network/sync', { method: 'POST', headers: auth(A.ownerToken) });
        assert(sync.status === 200, `A sync: ${sync.status}`);
        const ab = await peerOf(A, B_ID);
        assert(ab?.status === 'active' && ab.allowSettlement === false && ab.allowMessaging === true, `A's link to B follows the new rules: ${JSON.stringify({ s: ab?.status, settle: ab?.allowSettlement, msg: ab?.allowMessaging })}`);
    });

    await test('K sees in one call which members are behind: A synced the new rules, B did not', async () => {
        const hub = (await status(K)).hub[0];
        const a = hub.member_status.find((s: any) => s.node_id === A_ID);
        const b = hub.member_status.find((s: any) => s.node_id === B_ID);
        assert(a && a.rules_version === hub.rules_version && a.rules_behind === false && !!a.last_sync_at, `A holds the newest rules: ${JSON.stringify(a)}`);
        assert(b && b.rules_behind === true, `B is behind: ${JSON.stringify(b)}`);
        assert(hub.behind.includes(B_ID) && !hub.behind.includes(A_ID), `behind names B alone: ${JSON.stringify(hub.behind)}`);
        const op = await makeAgent(K.baseUrl, { name: K.ownerName, token: K.ownerToken }, ['operator:admin'], `kstat${stamp}`.slice(0, 30));
        const s = await openSession(K.baseUrl, op.token, 'k-status');
        const r = await callTool(s, 'aimeat_federation_network', { action: 'status' });
        assert(!r.isError && JSON.stringify(r.data).includes('"behind"'), `the MCP status answers the same: ${r.text.slice(0, 300)}`);
    });

    await test('K ties a new AIMEAT group to the network, and the live members are in it by themselves', async () => {
        const r = await K.json(`/v1/federation/networks/${NET}/distribution`, { method: 'PUT', headers: auth(K.ownerToken), body: JSON.stringify({ group: 'new' }) });
        assert(r.status === 200 && typeof r.body.data.group === 'string' && r.body.data.added === 2, `distribution: ${r.status} ${JSON.stringify(r.body)}`);
        groupId = r.body.data.group;
        const members = await K.storage.listDistributionMembers(groupId);
        assert(members.some(m => m.nodeId === A_ID && m.addedBy === `network:${NET}`) && members.some(m => m.nodeId === B_ID), `group members: ${JSON.stringify(members)}`);
        assert((await status(K)).hub[0].distribution_group === groupId, 'status names the group');
        const bad = await K.json(`/v1/federation/networks/${NET}/distribution`, { method: 'PUT', headers: auth(K.ownerToken), body: JSON.stringify({ group: 'dg-nosuchgroup' }) });
        assert(bad.status === 404, `an unknown group: ${bad.status} ${JSON.stringify(bad.body)}`);
    });

    await test('K withdraws B: K parks its link at once, A drops the network\'s link to B at its sync round, and B is no member to K', async () => {
        const rev = await K.json(`/v1/federation/networks/${NET}/members/${B_ID}`, { method: 'DELETE', headers: auth(K.ownerToken) });
        assert(rev.status === 200 && rev.body.data.revocations_version >= 2, `revoke: ${rev.status} ${JSON.stringify(rev.body)}`);
        assert((await peerOf(K, B_ID))?.status === 'suspended', 'K parks its own link to B');
        const sync = await A.json('/v1/federation/network/sync', { method: 'POST', headers: auth(A.ownerToken) });
        assert(sync.status === 200, `A sync: ${sync.status} ${JSON.stringify(sync.body)}`);
        const mine = sync.body.data.member.find((m: any) => m.id === NET);
        const hubVersion = (await status(K)).hub[0].rules_version;
        assert(mine.rules_version === hubVersion, `A fetched the newest rules: ${mine.rules_version} of ${hubVersion}`);
        assert(mine.connections.some((c: any) => c.node_id === B_ID && c.dropped === 'revoked'), `A marks B withdrawn: ${JSON.stringify(mine.connections)}`);
        assert((await peerOf(A, B_ID))?.status === 'suspended', 'A parks the link the network made to B');
        const headers = await signNodeRequest(B.storage, B.config, K_ID, { network: NET });
        const asked = await K.json(`/v1/federation/networks/${NET}/documents`, { headers });
        expectRefusal(asked, 403, 'NOT_A_MEMBER');
        const members = await K.storage.listDistributionMembers(groupId);
        assert(!members.some(m => m.nodeId === B_ID) && members.some(m => m.nodeId === A_ID), `B left the network's group: ${JSON.stringify(members.map(m => m.nodeId))}`);
    });

    await test('A withdrawn member cannot renew', async () => {
        const body = JSON.stringify({ network: NET });
        const bHeaders = await signNodeRequest(B.storage, B.config, K_ID, { network: NET });
        const refused = await K.json(`/v1/federation/networks/${NET}/renew`, { method: 'POST', body, headers: { ...bHeaders, ...pqRequestHeaders(`${K.baseUrl}/v1/federation/networks/${NET}/renew`, { method: 'POST', body }) } });
        expectRefusal(refused, 403, 'NOT_A_MEMBER');
    });

    await test('A leaves the network: K withdraws it, A forgets the membership and parks the link the join made', async () => {
        const left = await A.json('/v1/federation/network/leave', { method: 'POST', headers: auth(A.ownerToken), body: JSON.stringify({ network: NET }) });
        assert(left.status === 200 && left.body.data.hub_told === true, `leave: ${left.status} ${JSON.stringify(left.body)}`);
        assert(!(await getMembership(A.storage, NET)), 'A no longer holds the membership');
        assert((await peerOf(A, K_ID))?.status === 'suspended', 'A parks its link to K');
        assert(!(await status(K)).hub[0].members.some((x: any) => x.node_id === A_ID), 'K no longer lists A');
        assert((await peerOf(K, A_ID))?.status === 'suspended', 'K parks its link to A');
        expectRefusal(await A.json('/v1/federation/network/leave', { method: 'POST', headers: auth(A.ownerToken), body: JSON.stringify({ network: NET }) }), 404, 'NOT_A_MEMBER');
    });

    // Rule 2b, 2026-12-14: the tool's writes run to their result over MCP and are read back by the hub's
    // REST list and by the node the code admits. Kept last: status(K).hub[0] above is the first network.
    await test('Over MCP the operator\'s agent creates a network and sets its roles; K lists both; a person\'s agent is refused', async () => {
        const NET2 = `net2-${stamp}`.slice(0, 48);
        const person = await registerOwner(K.baseUrl, `kp3${stamp}`);
        const ps = await openSession(K.baseUrl, (await makeAgent(K.baseUrl, person, ['memory:read'])).token, 'not the operator 2');
        const refused = await callTool(ps, 'aimeat_federation_network', { action: 'create', network: NET2, name: 'Refused' });
        assert(refused.isError || !refused.offered, `a person's agent created a network: ${refused.text.slice(0, 200)}`);
        assert(!(await status(K)).hub.some((n: any) => n.id === NET2), 'the refused create left a network');
        const opAgent = await makeAgent(K.baseUrl, { name: K.ownerName, token: K.ownerToken }, ['operator:admin'], `kmcp${stamp}`.slice(0, 30));
        const op = await openSession(K.baseUrl, opAgent.token, 'hub operator 2');
        const made = await callTool(op, 'aimeat_federation_network', { action: 'create', network: NET2, name: 'Second network' });
        assert(!made.isError, `create over MCP: ${made.text.slice(0, 300)}`);
        const listed = (await status(K)).hub.find((n: any) => n.id === NET2);
        assert(listed && listed.name === 'Second network', `K's REST list after the create: ${JSON.stringify(listed)}`);
        const viaTool = await callTool(op, 'aimeat_federation_network', { action: 'status' });
        assert(!viaTool.isError && viaTool.data?.hub?.some((n: any) => n.id === NET2), `the status action after the create: ${viaTool.text.slice(0, 300)}`);
        // The roles action rewrites the role list; K's REST list reads the new name. (A and B are K's peers
        // already, so no node here can take a new invite code; the invite path is the join tests above.)
        const roles = (listed.roles as any[]).map((r: any, i: number) => (i === 0 ? { ...r, name: 'Renamed over MCP' } : r));
        const set = await callTool(op, 'aimeat_federation_network', { action: 'roles', network: NET2, roles });
        assert(!set.isError, `roles over MCP: ${set.text.slice(0, 300)}`);
        const after = (await status(K)).hub.find((n: any) => n.id === NET2);
        assert(after.roles.some((r: any) => r.id === roles[0].id && r.name === 'Renamed over MCP'), `K's REST roles after the tool: ${JSON.stringify(after.roles.map((r: any) => r.name))}`);
    });
} finally {
    for (const s of servers) s.close();
}
finish();

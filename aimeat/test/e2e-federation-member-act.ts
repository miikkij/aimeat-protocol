/**
 * @file test/e2e-federation-member-act.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One MCP for the whole network: a person's AI, connected to their home node only, works in
 *   an organism on another node where the person has a member account (federation phase 3, plan
 *   Development doc-mxm3wlczgwvg, decisions V1 to V7 of 2026-12-13), between TWO REAL NODES booted in
 *   this process: H, the person's home, and V, the node that holds the member account.
 *
 *   WHAT IT ASSERTS:
 *     - V tells H which organisms the member account is in, and H keeps it as the person's own record
 *       `federation.memberships`; a membership that ends leaves the map.
 *     - The person's agent on H calls aimeat_workspace_list for V's organism with no `node`: without the
 *       person's leave it is refused with CONSENT_REQUIRED and the address that allows it with one
 *       press; with it, the call runs on V and the answer names V.
 *     - The agent reads and writes a document in V's workspace through H. On V the call runs as an
 *       agent of the member account (one per agent at home), never as its owner, and V records the call
 *       under it; both nodes write one usage row of the surface `federation` with the other's signature.
 *     - aimeat_discover on H finds the document on V under `other_servers`, each entry naming V.
 *     - The scopes are narrowed and never widened: an agent that may only read is refused a write at H,
 *       and V's own scope list for H narrows the person in person.
 *     - What may not leave an organism stays on V when V classifies its content.
 *     - V refuses a forwarded call that is unsigned, signed by a node that is not its peer, changed after
 *       signing, sent again, for a person of another node, for an agent of another person, for a person
 *       with no member account, for a closed member account, and for a tool that is not forwarded.
 *     - H refuses a membership notice that is unsigned, names a person of another node, or comes from a
 *       node the person never let sign them in.
 *     - A member account made for a former holder of the home name runs nothing for the newcomer
 *       (FED-35; found by the change-prover run of 2026-12-13).
 *
 *     - V5 (federation phase 5.3): a message to the person's member account on V reaches their home as
 *       a copy, and V keeps its own; the home takes a copy whose sender is on a third node only for the
 *       person's own member account on a node their membership map names, and refuses it otherwise.
 *
 *   The two nodes follow the run's backend (test/helpers/own-node-db.ts).
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-federation-member-act
 * @version-history
 *   v1.4.0 — 2026-12-23 — The question how a forwarded call ended: its receipt for the home that sent it, nothing for an
 *     unsigned, a changed or a stranger's question; a call signed again is not run again (security review portion 46).
 *   v1.3.0 — 2026-12-15 — V5: a message to the member account reaches the home as a copy, and the home's rule for a
 *     copy whose sender is on a third node (federation phase 5.3).
 *   v1.2.0 — 2026-12-15 — The CLI dispatch handlers on H reach V's organism with no `node` named, as the node
 *     MCP does: list, write (read back by the reader over the node MCP), the reader's refused write that
 *     leaves nothing on V, and aimeat_discover with V's findings under `other_servers`.
 *   v1.1.0 — 2026-12-14 — The persistent identifier on a forwarded call: found by it, and refused when H does not
 *     vouch for it (federation phase 4, 4.1).
 *   v1.0.1 — 2026-12-14 — The former person's account holds another persistent identifier too, as the
 *     account a lost erasure notice leaves does since federation phase 4.
 *   v1.0.0 — 2026-12-13 — Initial (federation phase 3).
 */
import type { Server } from 'node:http';
import { sign, generateKeyPair } from '../src/auth/keypair.js';
import type { AimeatConfig } from '../src/config.js';
import type { Storage } from '../src/storage/interface.js';
import type { UsageCallRecord } from '../src/storage/types/usage.js';
import { audienceProof, signNodeRequest } from '../src/services/signed-node-request.js';
import { pqRequestHeaders } from '../src/auth/pq-request.js';
import { HOME_SIGN_IN_PEER_FROM } from '../src/config/federation.js';
import { memberAccountName, findMemberAccount, FEDERATION_SINCE_KEY } from '../src/services/federation-accounts/account.js';
import { actSignedFields, receiptQueryFields, type ActBody } from '../src/services/federation/member-act/wire.js';
import { homeLogOf } from '../src/services/identity-record/person-store.js';
import { relayAgentName } from '../src/services/federation/member-act/relay-agent.js';
import { organismsHash } from '../src/services/federation/member-act/memberships.js';
import { MEMBERSHIPS_KEY } from '../src/services/member-account/memberships.js';
import { homeOfMemberAccount } from '../src/services/federation/member-account/forward-home.js';
import { onUsageRecorded } from '../src/services/usage/usage-buffer.js';
import { bootNode, setupOperator, addPeer, auth, sleep, type NodeState } from './helpers/federation-two-node.js';
import { suitePort } from './helpers/free-port.js';
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpSession, type McpAgent } from './helpers/mcp-session.js';
import { BASE as RUNNER_BASE, test, assert, finish } from './helpers/harness.js';
import { CONNECT_CLI_TOOLS } from '../src/cli/connect/tool-call.js';
import { AimeatClient } from '../src/tool-dispatch/api-client.js';

const stamp = Date.now().toString(36);
const H_ID = `aimeat-home-fa-${stamp}`;
const V_ID = `aimeat-visit-fa-${stamp}`;
/** The workspace id V gives the team's workspace. */
let WS = '';
const DOC_TITLE = `Lingonberry plan ${stamp}`;

let H!: NodeState;
let V!: NodeState;
let person = { name: '', token: '' };
let personGhii = '';
let memberName = '';
let orgId = '';
let reader!: McpAgent;
let writer!: McpAgent;
let readerSession!: McpSession;
let writerSession!: McpSession;
const usage: UsageCallRecord[] = [];

async function heartbeat(from: NodeState, to: NodeState): Promise<void> {
    const payload = { node_id: from.nodeId, timestamp: new Date().toISOString(), version: 'v1', software_version: HOME_SIGN_IN_PEER_FROM, stats: { uptime_hours: 1 } };
    const signed = JSON.stringify(payload);
    const body = JSON.stringify({ ...payload, signature: await sign(from.nodeKey.privateKey, signed), ...await audienceProof(from.nodeKey.privateKey, signed, to.nodeId) });
    const r = await to.json('/v1/federation/ping', { method: 'POST', body, headers: pqRequestHeaders(`${to.baseUrl}/v1/federation/ping`, { method: 'POST', body }) });
    assert(r.status === 200, `signed heartbeat ${from.nodeId} → ${to.nodeId}: ${r.status} ${JSON.stringify(r.body)}`);
}

async function eventually(label: string, check: () => Promise<boolean>): Promise<void> {
    for (let i = 0; i < 120; i++) {
        if (await check()) return;
        await sleep(50);
    }
    assert(false, `${label}: not reached in 6 s`);
}

type Signer = Pick<NodeState, 'storage' | 'config'>;

/** A forwarded call sent to V by hand, signed by `signer` over `body`; `sent` is what goes when it differs. */
async function act(signer: Signer, body: ActBody, sent: ActBody = body, headersOverride?: Record<string, string>): Promise<{ status: number; body: any; headers: Record<string, string> }> {
    const url = `${V.baseUrl}/v1/federation/act`;
    const signed = headersOverride ?? await signNodeRequest(signer.storage, signer.config, V_ID, actSignedFields(body));
    const text = JSON.stringify(sent);
    const headers = { 'Content-Type': 'application/json', ...signed };
    const r = await V.json('/v1/federation/act', { method: 'POST', body: text, headers: { ...headers, ...pqRequestHeaders(url, { method: 'POST', body: text, headers }) } });
    return { ...r, headers: signed };
}

function actBody(over: Partial<ActBody> = {}): ActBody {
    return {
        request_id: `fa-${Math.random().toString(36).slice(2, 14)}`, ghii: personGhii, agent: reader.gaii,
        scopes: ['memory:read', 'organism:read'], tool: 'aimeat_workspace_list', input: { organism_id: orgId }, ...over,
    };
}

async function strangerSigner(): Promise<Signer> {
    const key = await generateKeyPair();
    return { storage: { getNodeKey: async () => key } as unknown as Storage, config: { nodeId: `aimeat-stranger-fa-${stamp}` } as AimeatConfig };
}

async function membershipMap(): Promise<any> {
    return (await H.storage.getMemory(personGhii, MEMBERSHIPS_KEY))?.value ?? null;
}

console.log('\n=== One MCP for the whole network: a forwarded tool call ===\n');

const servers: Server[] = [];
const stopUsage = onUsageRecorded(call => { if (call.surface === 'federation') usage.push(call); });
try {
    await test('H and V boot as member peers that carry a sign-in; the person signs in on V once and gets a member account', async () => {
        // The blocks of e2e-federation-member-account, which this suite shares: a lane runs one at a time.
        H = await bootNode(suitePort(31500, RUNNER_BASE), H_ID, { federationAuthPolicy: 'all_peers' });
        servers.push(H.server);
        V = await bootNode(suitePort(31600, RUNNER_BASE), V_ID, { federationAuthPolicy: 'all_peers', federationMemberAccounts: true });
        servers.push(V.server);
        await setupOperator(H, `fahomeop${stamp}`);
        await setupOperator(V, `favisitop${stamp}`);
        await addPeer(H, V_ID, V.baseUrl, V.nodeKey.publicKey, { tier: 'member', allow_federated_auth: true });
        await addPeer(V, H_ID, H.baseUrl, H.nodeKey.publicKey, { tier: 'member', allow_federated_auth: true });
        await heartbeat(H, V);
        await heartbeat(V, H);
        const p = await registerOwner(H.baseUrl, `fahome${stamp}`);
        person = { name: p.name, token: p.token };
        personGhii = `${p.name}@${H_ID}`;
        memberName = memberAccountName(personGhii);
        const consent = { recipient: `node:${V_ID}`, scope: 'auth', data_pattern: '_identity', purpose: 'federation_login' };
        const c = await H.json('/v1/consent', { method: 'POST', headers: auth(person.token), body: JSON.stringify(consent) });
        assert(c.status === 201, `sign-in consent: ${c.status} ${JSON.stringify(c.body?.error)}`);
        const a = await H.json('/v1/federation/auth/attest', { method: 'POST', headers: auth(person.token), body: JSON.stringify({ audience: V_ID }) });
        assert(a.status === 200, `attest: ${a.status} ${JSON.stringify(a.body)}`);
        const s = await V.json('/v1/ghii/login/federated', { method: 'POST', body: JSON.stringify({ attestation: a.body.data.attestation, signature: a.body.data.signature }) });
        assert(s.status === 200 && s.body.data.member_account === true, `member account sign-in: ${s.status} ${JSON.stringify(s.body?.data ?? s.body)}`);
        await eventually('the sign-in puts V on the person\'s map', async () => !!(await membershipMap())?.nodes?.[V_ID]);
    });

    await test('V\'s admin adds the person to a team with a workspace, and H\'s map learns the organism', async () => {
        const made = await V.json('/v1/organisms', {
            method: 'POST', headers: auth(V.ownerToken),
            body: JSON.stringify({ name: `Forwarding team ${stamp}`, description: 'A team across two nodes', type: 'team', visibility: 'private' }),
        });
        assert(made.status === 201, `create organism: ${made.status} ${JSON.stringify(made.body?.error)}`);
        orgId = made.body.data.organism.id;
        const vAgent = await makeAgent(V.baseUrl, { name: V.ownerName, token: V.ownerToken }, ['organism:read', 'organism:write', 'organism:invite', 'memory:read', 'memory:write'], `faadmin${stamp}`.slice(0, 30));
        const vs = await openSession(V.baseUrl, vAgent.token, 'fa-v-admin');
        const ws = await callTool(vs, 'aimeat_workspace_create', {
            organism_id: orgId, name: 'Team notes',
            manifest: { objectTypes: [{ name: 'notes', namespace: 'shared.notes', mode: 'document', writeRole: 'member' }] },
        });
        assert(!ws.isError && typeof ws.data.ws === 'string', `workspace: ${ws.text.slice(0, 300)}`);
        WS = ws.data.ws;
        const doc = await callTool(vs, 'aimeat_workspace_write', { organism_id: orgId, ws: WS, space: 'notes', id: 'plan', value: { title: DOC_TITLE, markdown: 'Pick them in August.' } });
        assert(!doc.isError, `document: ${doc.text.slice(0, 300)}`);
        await callTool(vs, 'aimeat_workspace_publish', { organism_id: orgId, ws: WS, space: 'notes', id: 'plan' });
        const add = await V.json(`/v1/organisms/${orgId}/members`, { method: 'POST', headers: auth(V.ownerToken), body: JSON.stringify({ ghii: personGhii, role: 'member' }) });
        assert(add.status === 201, `add member: ${add.status} ${JSON.stringify(add.body)}`);
        // As for a member of V's own: the workspace is its creator's until the admin lets them in.
        const grant = await callTool(vs, 'aimeat_workspace_member_grant', { organism_id: orgId, ws: WS, grantee: memberName, role: 'contributor' });
        assert(!grant.isError, `workspace grant: ${grant.text.slice(0, 300)}`);
        await eventually('the map names the organism on V', async () => !!(await membershipMap())?.nodes?.[V_ID]?.organisms?.some((o: any) => o.id === orgId));
    });

    await test('V5: a message to the person\'s member account on V reaches their home too, from V\'s writer; V keeps its own copy', async () => {
        const text = `to your member account ${stamp}`;
        const sent = await V.json('/v1/messages', { method: 'POST', headers: auth(V.ownerToken), body: JSON.stringify({ to: `${memberName}@${V_ID}`, body: text }) });
        assert(sent.status === 201, `V's admin writes: ${sent.status} ${JSON.stringify(sent.body?.error ?? sent.body).slice(0, 300)}`);
        const onV = await V.storage.getDirectMessage(sent.body.data.message.id, `${memberName}@${V_ID}`);
        assert(onV?.body === text, 'V keeps the member account\'s copy');
        assert(await homeOfMemberAccount(V.storage, `${memberName}@${V_ID}`) === personGhii, 'V knows the member account\'s home');
        let copy: any = null;
        let seen: any = null;
        for (let i = 0; i < 120 && !copy; i++) {
            const asks = await H.json('/v1/messages/requests', { headers: auth(person.token) });
            const inbox = await H.json('/v1/messages/inbox', { headers: auth(person.token) });
            seen = { asks: asks.body?.data, inbox: inbox.body?.data };
            copy = JSON.stringify(seen).includes(text) ? seen : null;
            if (!copy) await sleep(50);
        }
        assert(!!copy, `the home holds the copy: ${JSON.stringify(seen).slice(0, 500)}`);
        const from = `${V.ownerName}@${V_ID}`;
        assert(JSON.stringify(copy).includes(from), `the copy names V's writer as its sender: ${JSON.stringify(copy).slice(0, 400)}`);
    });

    /** A copy V signs for `home`'s member account, as forward-home.ts sends it, posted to H. */
    async function copyFromV(home: string, id: string, body: string): Promise<{ status: number; body: any }> {
        const account = `${memberAccountName(home)}@${V_ID}`;
        const message = {
            // A sender on a third node: only a copy for the person's own member account may name one.
            id, senderGhii: `mallory@aimeat-third-fa-${stamp}`, recipientGhii: account,
            deliveryGhii: home, subject: null, body, attachments: null, memberAccount: account, createdAt: new Date().toISOString(),
        };
        const payload = { source_node: V_ID, message, timestamp: new Date().toISOString() };
        const signed = JSON.stringify(payload);
        const text = JSON.stringify({ ...payload, signature: await sign(V.nodeKey.privateKey, signed), ...await audienceProof(V.nodeKey.privateKey, signed, H_ID) });
        return H.json('/v1/federation/message', { method: 'POST', body: text, headers: pqRequestHeaders(`${H.baseUrl}/v1/federation/message`, { method: 'POST', body: text }) });
    }

    await test('V5: a copy for the person\'s own member account whose sender is on a third node reaches their home', async () => {
        const r = await copyFromV(personGhii, '00000000-0000-4000-8000-0000000000f4', `from a third node ${stamp}`);
        assert(r.status === 200, `the copy: ${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data)}`);
        const asks = await H.json('/v1/messages/requests', { headers: auth(person.token) });
        assert(JSON.stringify(asks.body).includes(`from a third node ${stamp}`) && JSON.stringify(asks.body).includes(`mallory@aimeat-third-fa-${stamp}`),
            `the home holds it from the third node's sender: ${JSON.stringify(asks.body).slice(0, 400)}`);
    });

    await test('V5: the home refuses a copy for a person whose map does not name V, and nothing lands', async () => {
        const other = await registerOwner(H.baseUrl, `faother${stamp}`);
        const otherGhii = `${other.name}@${H_ID}`;
        const forged = await copyFromV(otherGhii, '00000000-0000-4000-8000-0000000000f5', `forged copy ${stamp}`);
        assert(forged.status === 403 && forged.body?.error?.code === 'SENDER_NOT_OF_PEER', `the forged copy: ${forged.status} ${JSON.stringify(forged.body?.error)}`);
        const none = await H.json('/v1/messages/requests', { headers: auth(other.token) });
        assert(!JSON.stringify(none.body).includes('forged copy'), 'nothing landed for the other person');
    });

    await test('V5: for the same person, a third node\'s sender with no member account named, or another account named, is refused', async () => {
        const send = async (over: Record<string, unknown>, id: string) => {
            const message = {
                id, senderGhii: `mallory@aimeat-third-fa-${stamp}`, recipientGhii: personGhii, deliveryGhii: personGhii,
                subject: null, body: `not a copy ${stamp}`, attachments: null, createdAt: new Date().toISOString(), ...over,
            };
            const payload = { source_node: V_ID, message, timestamp: new Date().toISOString() };
            const signed = JSON.stringify(payload);
            const text = JSON.stringify({ ...payload, signature: await sign(V.nodeKey.privateKey, signed), ...await audienceProof(V.nodeKey.privateKey, signed, H_ID) });
            return H.json('/v1/federation/message', { method: 'POST', body: text, headers: pqRequestHeaders(`${H.baseUrl}/v1/federation/message`, { method: 'POST', body: text }) });
        };
        const plain = await send({}, '00000000-0000-4000-8000-0000000000f6');
        assert(plain.status === 403 && plain.body?.error?.code === 'SENDER_NOT_OF_PEER', `no member account named: ${plain.status} ${JSON.stringify(plain.body?.error)}`);
        const wrong = `fx-notthisone@${V_ID}`;
        const other = await send({ recipientGhii: wrong, memberAccount: wrong }, '00000000-0000-4000-8000-0000000000f7');
        assert(other.status === 403 && other.body?.error?.code === 'SENDER_NOT_OF_PEER', `another account named: ${other.status} ${JSON.stringify(other.body?.error)}`);
        const asks = await H.json('/v1/messages/requests', { headers: auth(person.token) });
        assert(!JSON.stringify(asks.body).includes(`not a copy ${stamp}`), 'nothing landed for the person');
    });

    await test('5.3 over a direct link: the person\'s agent on H asks an agent of V for work; V accepts and delivers, and H reads it delivered', async () => {
        const asker = await makeAgent(H.baseUrl, person, ['*'], `faasker${stamp}`.slice(0, 30));
        const doer = await makeAgent(V.baseUrl, { name: V.ownerName, token: V.ownerToken }, ['*'], `fadoer${stamp}`.slice(0, 30));
        const act = await V.json('/v1/actions', { method: 'POST', headers: auth(doer.token), body: JSON.stringify({
            id: 'direct-work', display_name: 'Direct work', description: 'Work over a direct link',
            input_schema: { type: 'object' }, output_schema: { type: 'object' }, pricing: { toll_morsels: 3 },
        }) });
        assert(act.status === 201, `action: ${act.status} ${JSON.stringify(act.body?.error)}`);
        const mint = await H.json('/v1/admin/mint', { method: 'POST', headers: auth(H.ownerToken), body: JSON.stringify({ gaii: asker.gaii, amount: 50 }) });
        assert(mint.status === 200, `mint: ${mint.status} ${JSON.stringify(mint.body?.error)}`);
        const asked = await H.json('/v1/work', { method: 'POST', headers: auth(asker.token), body: JSON.stringify({ action_id: 'direct-work', provider_gaii: doer.gaii, input: { n: 1 } }) });
        assert(asked.status === 201 && asked.body.data.provider_server === V_ID && asked.body.data.route === 'peer', `ask: ${asked.status} ${JSON.stringify(asked.body?.data ?? asked.body?.error)}`);
        const tc = asked.body.data.tracking_code;
        for (const [verb, body] of [['accept', undefined], ['deliver', { output: { done: true } }]] as const) {
            const r = await V.json(`/v1/work/${tc}/${verb}`, { method: 'POST', headers: auth(doer.token), ...(body ? { body: JSON.stringify(body) } : {}) });
            assert(r.status === 200, `${verb}: ${r.status} ${JSON.stringify(r.body?.error)}`);
        }
        const onH = await H.json(`/v1/work/${tc}`, { headers: auth(asker.token) });
        assert(onH.body?.data?.status === 'delivered' && onH.body.data.output?.done === true && onH.body.data.route === 'peer', `H's item: ${JSON.stringify(onH.body?.data).slice(0, 300)}`);
    });

    await test('without the person\'s leave, a forwarded call is refused with the address that allows it with one press', async () => {
        reader = await makeAgent(H.baseUrl, person, ['organism:read', 'memory:read'], `fareader${stamp}`.slice(0, 30));
        writer = await makeAgent(H.baseUrl, person, ['organism:read', 'organism:write', 'memory:read', 'memory:write'], `fawriter${stamp}`.slice(0, 30));
        readerSession = await openSession(H.baseUrl, reader.token, 'fa-reader');
        writerSession = await openSession(H.baseUrl, writer.token, 'fa-writer');
        const r = await callTool(readerSession, 'aimeat_workspace_list', { organism_id: orgId });
        assert(r.isError && r.text.startsWith('CONSENT_REQUIRED') && r.text.includes(`/v1/allow?act_node=${V_ID}`), `no consent: ${r.text.slice(0, 400)}`);
        const c = await H.json('/v1/consent', { method: 'POST', headers: auth(person.token), body: JSON.stringify({ recipient: `node:${V_ID}`, scope: 'auth', data_pattern: '_act', purpose: 'federation_act' }) });
        assert(c.status === 201, `act consent: ${c.status} ${JSON.stringify(c.body?.error)}`);
    });

    await test('with it, the agent on H lists and reads V\'s workspace with no node named, and the answer names V', async () => {
        const list = await callTool(readerSession, 'aimeat_workspace_list', { organism_id: orgId });
        assert(!list.isError && list.data.node === V_ID, `list: ${list.text.slice(0, 400)}`);
        assert(JSON.stringify(list.data.result).includes(WS), `the workspace is listed: ${list.text.slice(0, 400)}`);
        const read = await callTool(readerSession, 'aimeat_workspace_read', { organism_id: orgId, ws: WS, ids: ['plan'] });
        assert(!read.isError && read.data.node === V_ID && JSON.stringify(read.data.result).includes('Pick them in August.'), `read: ${read.text.slice(0, 400)}`);
    });

    await test('on V the call ran as an agent of the member account, and both nodes recorded it with the other\'s signature', async () => {
        const relay = await V.storage.getAgent(`${relayAgentName(reader.gaii)}#${memberName}@${V_ID}`);
        assert(!!relay && relay.owner === memberName && relay.registeredBy === `federation:${H_ID}`, `relay agent: ${JSON.stringify(relay)}`);
        assert(!(relay!.defaultScopes ?? []).includes('organism:write'), `the relay holds the reader's scopes only: ${JSON.stringify(relay!.defaultScopes)}`);
        const out = usage.find(u => u.ownerGhii === personGhii && u.coordinate === `aimeat_workspace_read@${V_ID}` && u.outcome === 'ok');
        const inn = usage.find(u => u.actorGaii === relay!.gaii && u.coordinate === `aimeat_workspace_read@${H_ID}` && u.outcome === 'ok');
        assert(!!out && !!inn && out.meta.request_id === inn.meta.request_id, `one request id on both: ${JSON.stringify({ out: out?.meta, inn: inn?.meta })}`);
        assert(!!out!.meta.receipt_signature && out!.meta.receipt_signature === inn!.meta.receipt_signature && out!.meta.home_signature === inn!.meta.home_signature,
            `both signatures on both rows: ${JSON.stringify({ out: out!.meta, inn: inn!.meta })}`);
    });

    await test('the writer writes a document on V through H; the reader is refused the write at H', async () => {
        const w = await callTool(writerSession, 'aimeat_workspace_write', { organism_id: orgId, ws: WS, space: 'notes', id: 'from-home', value: { title: 'Written from home', markdown: 'Hello from H.' } });
        assert(!w.isError && w.data.node === V_ID, `write: ${w.text.slice(0, 400)}`);
        const back = await callTool(writerSession, 'aimeat_workspace_read', { organism_id: orgId, ws: WS, ids: ['from-home'] });
        assert(JSON.stringify(back.data.result ?? '').includes('Hello from H.'), `the document is on V: ${back.text.slice(0, 400)}`);
        const refused = await H.json('/v1/federation/forward', { method: 'POST', headers: auth(reader.token), body: JSON.stringify({ node: V_ID, tool: 'aimeat_workspace_write', input: { organism_id: orgId, ws: WS, space: 'notes', id: 'nope', value: { title: 'x', markdown: 'x' } } }) });
        assert(refused.status === 403 && refused.body.error?.code === 'SCOPE_DENIED', `reader write: ${refused.status} ${JSON.stringify(refused.body)}`);
    });

    await test('the CLI handlers on H reach V\'s organism with no node named, as the node MCP does; the reader\'s write is refused and V holds nothing of it', async () => {
        const cli = (tool: string, token: string, input: Record<string, unknown>): Promise<any> => {
            const def = CONNECT_CLI_TOOLS.find(t => t.name === tool);
            assert(def !== undefined, `${tool} is not in the CLI dispatch table`);
            return def.handler({ client: new AimeatClient(H.baseUrl, token), config: { node_url: H.baseUrl, agent: 'e2e', owner: person.name }, agentPath: 'e2e' }, input);
        };
        const list = await cli('aimeat_workspace_list', reader.token, { organism_id: orgId });
        assert(list.ok === true && list.data.node === V_ID && JSON.stringify(list.data.result).includes(WS), `CLI list: ${JSON.stringify(list).slice(0, 400)}`);
        const w = await cli('aimeat_workspace_write', writer.token, { organism_id: orgId, ws: WS, space: 'notes', id: 'from-cli', value: { title: 'Written over the CLI', markdown: `Hello over the CLI ${stamp}.` } });
        assert(w.ok === true && w.data.node === V_ID, `CLI write: ${JSON.stringify(w).slice(0, 400)}`);
        const back = await callTool(readerSession, 'aimeat_workspace_read', { organism_id: orgId, ws: WS, ids: ['from-cli'] });
        assert(!back.isError && JSON.stringify(back.data.result ?? '').includes(`Hello over the CLI ${stamp}.`), `the reader reads it on V: ${back.text.slice(0, 400)}`);
        const refused = await cli('aimeat_workspace_write', reader.token, { organism_id: orgId, ws: WS, space: 'notes', id: 'cli-refused', value: { title: 'x', markdown: `Refused over the CLI ${stamp}.` } });
        assert(refused.ok === false && refused.error?.code === 'SCOPE_DENIED', `the reader's CLI write: ${JSON.stringify(refused).slice(0, 400)}`);
        const none = await callTool(writerSession, 'aimeat_workspace_read', { organism_id: orgId, ws: WS, ids: ['cli-refused'] });
        assert(!JSON.stringify(none.data ?? none.text).includes(`Refused over the CLI ${stamp}.`), `V holds the refused write: ${none.text.slice(0, 400)}`);
        const d = await cli('aimeat_discover', reader.token, { q: 'Lingonberry', scope: 'shared' });
        const other = d.data?.other_servers;
        assert(d.ok === true && other && other.servers.some((s: any) => s.node === V_ID), `CLI discover asked V: ${JSON.stringify(d).slice(0, 400)}`);
        assert(other.entries.some((e: any) => e.node === V_ID && JSON.stringify(e).includes('Lingonberry')), `the entry names V: ${JSON.stringify(other).slice(0, 600)}`);
    });

    await test('V\'s scope list for H narrows even the person in person, and a narrowed write is V\'s refusal', async () => {
        const peers = await V.json(`/v1/federation/peers/${H_ID}`, { method: 'PUT', headers: { ...auth(V.ownerToken), 'Content-Type': 'application/json' }, body: JSON.stringify({ federation_auth_scopes: ['organism:read', 'memory:read'] }) });
        assert(peers.status === 200, `narrow H on V: ${peers.status} ${JSON.stringify(peers.body)}`);
        try {
            const w = await H.json('/v1/federation/forward', { method: 'POST', headers: auth(person.token), body: JSON.stringify({ node: V_ID, tool: 'aimeat_workspace_write', input: { organism_id: orgId, ws: WS, space: 'notes', id: 'narrowed', value: { title: 'x', markdown: 'x' } } }) });
            assert(w.status === 403, `a write within organism:read: ${w.status} ${JSON.stringify(w.body)}`);
            const r = await H.json('/v1/federation/forward', { method: 'POST', headers: auth(person.token), body: JSON.stringify({ node: V_ID, tool: 'aimeat_workspace_list', input: { organism_id: orgId } }) });
            assert(r.status === 200 && r.body.data.node === V_ID, `a read still works: ${r.status} ${JSON.stringify(r.body)}`);
        } finally {
            await V.json(`/v1/federation/peers/${H_ID}`, { method: 'PUT', headers: { ...auth(V.ownerToken), 'Content-Type': 'application/json' }, body: JSON.stringify({ federation_auth_scopes: [] }) });
        }
    });

    await test('aimeat_discover on H finds the document on V under other_servers, each entry naming V', async () => {
        const d = await callTool(readerSession, 'aimeat_discover', { q: 'Lingonberry', scope: 'shared' });
        assert(!d.isError, `discover: ${d.text.slice(0, 300)}`);
        const other = d.data.other_servers;
        assert(other && other.servers.some((s: any) => s.node === V_ID), `V was asked: ${JSON.stringify(other)}`);
        assert(other.entries.some((e: any) => e.node === V_ID && JSON.stringify(e).includes('Lingonberry')), `the entry names V: ${JSON.stringify(other).slice(0, 600)}`);
    });

    await test('what may not leave an organism stays on V when V classifies its content', async () => {
        const mode = V.config.classificationMode;
        V.config.classificationMode = 'all';
        try {
            const read = await callTool(readerSession, 'aimeat_workspace_read', { organism_id: orgId, ws: WS, ids: ['plan'] });
            assert(!JSON.stringify(read.data?.result ?? read.text).includes('Pick them in August.'), `kept on V: ${read.text.slice(0, 400)}`);
        } finally {
            V.config.classificationMode = mode;
        }
    });

    // ─── V's refusals ───
    await test('V refuses a forwarded call unsigned, from a stranger, changed after signing, or sent twice', async () => {
        const unsigned = await V.json('/v1/federation/act', { method: 'POST', body: JSON.stringify(actBody()) });
        assert(unsigned.status === 401, `unsigned: ${unsigned.status} ${JSON.stringify(unsigned.body)}`);
        const stranger = await act(await strangerSigner(), actBody());
        assert(stranger.status === 403 && stranger.body.error?.code === 'NOT_A_PEER', `stranger: ${stranger.status} ${JSON.stringify(stranger.body)}`);
        const b = actBody();
        const changed = await act(H, b, { ...b, input: { organism_id: 'another' } });
        assert(changed.status === 401, `changed input: ${changed.status} ${JSON.stringify(changed.body)}`);
        const widened = await act(H, b, { ...b, scopes: ['organism:read', 'organism:write'] });
        assert(widened.status === 401, `widened scopes: ${widened.status} ${JSON.stringify(widened.body)}`);
        const once = await act(H, b);
        assert(once.status === 200 && once.body.data.ok === true, `the signed call: ${once.status} ${JSON.stringify(once.body).slice(0, 300)}`);
        const twice = await act(H, b, b, once.headers);
        assert(twice.status === 401 && twice.body.error?.code === 'REPLAYED', `sent twice: ${twice.status} ${JSON.stringify(twice.body)}`);
    });

    await test('H asks V how a call ended and gets its receipt; the call runs once, and V tells nothing to an unsigned, a changed or a stranger\'s question', async () => {
        const b = actBody({ tool: 'aimeat_datapackage_export', scopes: ['memory:read'], input: { package_id: `none-${stamp}` } });
        const ran = await act(H, b);
        assert(ran.status === 200 && ran.body.data.receipt?.request_id === b.request_id, `the call: ${ran.status} ${JSON.stringify(ran.body).slice(0, 300)}`);
        const again = await act(H, b);
        assert(again.status === 409 && again.body.error?.code === 'CALL_TAKEN', `signed again: ${again.status} ${JSON.stringify(again.body)}`);

        const ask = async (signer: Signer | null, id: string, sent = id) => {
            const url = `${V.baseUrl}/v1/federation/act/receipt`;
            const text = JSON.stringify({ request_id: sent });
            const headers = { 'Content-Type': 'application/json', ...(signer ? await signNodeRequest(signer.storage, signer.config, V_ID, receiptQueryFields(id)) : {}) };
            return V.json('/v1/federation/act/receipt', { method: 'POST', body: text, headers: { ...headers, ...(signer ? pqRequestHeaders(url, { method: 'POST', body: text, headers }) : {}) } });
        };
        const told = await ask(H, b.request_id);
        assert(told.status === 200 && told.body.data.state === 'done', `H asks: ${told.status} ${JSON.stringify(told.body)}`);
        assert(told.body.data.receipt.signature === ran.body.data.receipt.signature, 'the receipt is the one the call answered with');
        const never = await ask(H, `fa-never${stamp}`);
        assert(never.status === 200 && never.body.data.state === 'unknown', `a call that never came: ${never.status} ${JSON.stringify(never.body)}`);

        const unsigned = await ask(null, b.request_id);
        assert(unsigned.status === 401, `unsigned: ${unsigned.status} ${JSON.stringify(unsigned.body)}`);
        const stranger = await ask(await strangerSigner(), b.request_id);
        assert(stranger.status === 403 && stranger.body.error?.code === 'NOT_A_PEER', `stranger: ${stranger.status} ${JSON.stringify(stranger.body)}`);
        const changed = await ask(H, `fa-never${stamp}`, b.request_id);
        assert(changed.status === 401, `changed after signing: ${changed.status} ${JSON.stringify(changed.body)}`);
        for (const r of [unsigned, stranger, changed]) assert(!JSON.stringify(r.body).includes(ran.body.data.receipt.signature), 'a refusal carries no receipt');
    });

    await test('V refuses a call for another node\'s person, another person\'s agent, a tool that is not forwarded, and a person with no member account', async () => {
        const foreign = await act(H, actBody({ ghii: `${person.name}@aimeat-elsewhere-${stamp}`, agent: `x#${person.name}@aimeat-elsewhere-${stamp}` }));
        assert(foreign.status === 403 && foreign.body.error?.code === 'NOT_THEIR_PERSON', `another node's person: ${foreign.status} ${JSON.stringify(foreign.body)}`);
        const other = await registerOwner(H.baseUrl, `fanever${stamp}`);
        const agentOfOther = await act(H, actBody({ agent: `bot#${other.name}@${H_ID}` }));
        assert(agentOfOther.status === 403 && agentOfOther.body.error?.code === 'NOT_THEIR_AGENT', `another person's agent: ${agentOfOther.status} ${JSON.stringify(agentOfOther.body)}`);
        const wallet = await act(H, actBody({ tool: 'aimeat_wallet_balance', input: {} }));
        assert(wallet.status === 400 && wallet.body.error?.code === 'NOT_FORWARDED', `wallet: ${wallet.status} ${JSON.stringify(wallet.body)}`);
        const none = await act(H, actBody({ ghii: `${other.name}@${H_ID}`, agent: `${other.name}@${H_ID}` }));
        assert(none.status === 404 && none.body.error?.code === 'NO_MEMBER_ACCOUNT', `no member account: ${none.status} ${JSON.stringify(none.body)}`);
    });

    await test('the persistent identifier: V finds the member account by the one H vouches for, and refuses one H does not', async () => {
        const mine = (await homeLogOf(H.storage, H.config, personGhii)).id;
        const ok = await act(H, actBody({ person_id: mine }));
        assert(ok.status === 200, `the person's own identifier: ${ok.status} ${JSON.stringify(ok.body).slice(0, 300)}`);
        const account = await findMemberAccount(V.storage, personGhii);
        assert(account?.externalIdentities?.person === mine, `V's member account holds H's identifier: ${JSON.stringify(account?.externalIdentities)}`);
        const other = await registerOwner(H.baseUrl, `faother${stamp}`);
        const othersId = (await homeLogOf(H.storage, H.config, `${other.name}@${H_ID}`)).id;
        const wrong = await act(H, actBody({ person_id: othersId }));
        assert(wrong.status === 401 && wrong.body.error?.code === 'PERSON_NOT_VOUCHED', `another person's identifier: ${wrong.status} ${JSON.stringify(wrong.body).slice(0, 300)}`);
        const unknown = await act(H, actBody({ person_id: 'ap1-AAAAAAAAAAAAAAAAAAAAAA' }));
        assert(unknown.status === 401 && unknown.body.error?.code === 'PERSON_NOT_VOUCHED', `an identifier H keeps no log for: ${unknown.status} ${JSON.stringify(unknown.body).slice(0, 300)}`);
        const after = await findMemberAccount(V.storage, personGhii);
        assert(after?.externalIdentities?.person === mine && after.ownerName === account!.ownerName, `the member account is unchanged: ${JSON.stringify(after?.externalIdentities)}`);
    });

    await test('a closed member account runs nothing, and opening it again lets the call through', async () => {
        await V.storage.updateOwner(memberName, { disabledAt: new Date().toISOString(), disabledBy: 'test' } as never);
        try {
            const closed = await act(H, actBody());
            assert(closed.status === 403 && closed.body.error?.code === 'ACCOUNT_DISABLED', `closed: ${closed.status} ${JSON.stringify(closed.body)}`);
        } finally {
            await V.storage.updateOwner(memberName, { disabledAt: null, disabledBy: null } as never);
        }
        const open = await act(H, actBody());
        assert(open.status === 200 && open.body.data.ok === true, `opened: ${open.status} ${JSON.stringify(open.body).slice(0, 300)}`);
    });

    // ─── H's refusals, and the end of a membership ───
    await test('H refuses a membership notice that is unsigned or names a person of another node', async () => {
        const unsigned = await H.json('/v1/federation/membership-notice', { method: 'POST', body: JSON.stringify({ ghii: personGhii, organisms: [] }) });
        assert(unsigned.status === 401, `unsigned: ${unsigned.status} ${JSON.stringify(unsigned.body)}`);
        const elsewhere = await H.json('/v1/federation/membership-notice', { method: 'POST', body: JSON.stringify({ ghii: `${person.name}@${V_ID}`, organisms: [] }) });
        assert(elsewhere.status === 400 && elsewhere.body.error?.code === 'NOT_OUR_PERSON', `another node's person: ${elsewhere.status} ${JSON.stringify(elsewhere.body)}`);
    });

    await test('H refuses a membership notice from a node the person never let sign them in', async () => {
        const stranger = await registerOwner(H.baseUrl, `fanosign${stamp}`);
        const ghii = `${stranger.name}@${H_ID}`;
        const organisms = [{ id: 'org-claimed-by-v', name: 'Claimed', role: 'member' }];
        const url = `${H.baseUrl}/v1/federation/membership-notice`;
        const signed = await signNodeRequest(V.storage, V.config, H_ID, { ghii, organisms_hash: organismsHash(organisms) });
        const text = JSON.stringify({ ghii, organisms });
        const headers = { 'Content-Type': 'application/json', ...signed };
        const r = await H.json('/v1/federation/membership-notice', { method: 'POST', body: text, headers: { ...headers, ...pqRequestHeaders(url, { method: 'POST', body: text, headers }) } });
        assert(r.status === 403 && r.body.error?.code === 'CONSENT_REQUIRED', `no sign-in consent for V: ${r.status} ${JSON.stringify(r.body)}`);
        assert(!(await H.storage.getMemory(ghii, MEMBERSHIPS_KEY)), 'nothing was written on that person\'s map');
    });

    await test('the person leaves V\'s team, and the organism leaves H\'s map', async () => {
        const m = await V.storage.getMembership(orgId, memberName);
        assert(!!m, 'the membership is on V');
        await V.storage.deleteMembership(m!.id);
        await eventually('the map forgets the organism', async () => !(await membershipMap())?.nodes?.[V_ID]?.organisms?.some((o: any) => o.id === orgId));
        assert(!!(await membershipMap())?.nodes?.[V_ID], 'V stays on the map: the member account is still there');
    });

    await test('a member account made for a former holder of the home name runs nothing for the newcomer (FED-35)', async () => {
        // The state a lost erasure notice leaves: the account on V was made for a home account of
        // another creation time and another persistent identifier, so it is a former person's.
        const found = await findMemberAccount(V.storage, personGhii);
        await V.storage.updateGHII(found!.ghii, { externalIdentities: { ...(found!.externalIdentities ?? {}), [FEDERATION_SINCE_KEY]: '2020-01-01T00:00:00.000Z', person: 'ap1-AAAAAAAAAAAAAAAAAAAAAA' } });
        const r = await H.json('/v1/federation/forward', { method: 'POST', headers: auth(person.token), body: JSON.stringify({ node: V_ID, tool: 'aimeat_workspace_list', input: { organism_id: orgId } }) });
        assert(r.status === 404 && r.body.error?.code === 'NO_MEMBER_ACCOUNT', `the former person's account: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
        await eventually('V leaves the newcomer\'s map', async () => !(await membershipMap())?.nodes?.[V_ID]);
    });
} finally {
    stopUsage();
    for (const s of servers) s.close();
}

finish();

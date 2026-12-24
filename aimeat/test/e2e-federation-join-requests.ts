/**
 * @file test/e2e-federation-join-requests.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A server that asks to join, and the operator's decision on each surface: REST, the node MCP
 *   and the CLI handler of aimeat_admin_federation_request_decide. One node of this suite (H) and a server
 *   the suite plays (X, with keys of its own).
 *
 *   WHAT IT PROVES. The operator sees both keys before an approval replaces a held server, and the
 *   approval has to name the held key (security review portion 47, F-dae0e7737d); a body of a wrong kind
 *   stores nothing (F-d522c09859); a server the operator removed waits for the operator on a node with an
 *   open join, and the operator's own invite brings it back at once (Jouni, 2026-12-23); an agent without
 *   operator:admin and an owner who is not the operator decide nothing.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-federation-join-requests
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 47).
 */
import type { Server } from 'node:http';
import { generateKeyPair, sign } from '../src/auth/keypair.js';
import { audienceProof } from '../src/services/signed-node-request.js';
import { bootNode, setupOperator, startFakePeer, auth, type NodeState } from './helpers/federation-two-node.js';
import { suitePort } from './helpers/free-port.js';
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpSession } from './helpers/mcp-session.js';
import { callToolOnCli } from './helpers/cli-surface.js';
import { BASE as RUNNER_BASE, test, assert, expectRefusal, finish } from './helpers/harness.js';

type Keys = { publicKey: string; privateKey: string };

const stamp = Date.now().toString(36);
const H_ID = `aimeat-joinhub-${stamp}`;
const DECIDE = 'aimeat_admin_federation_request_decide';

let H!: NodeState;
let farUrl = '';
let operator!: McpSession;
const servers: Server[] = [];

async function introduce(id: string, as: Keys, extra: Record<string, unknown> = {}): Promise<{ status: number; body: any }> {
    const timestamp = new Date().toISOString();
    const text = `${id}${farUrl}${timestamp}`;
    return H.json('/v1/federation/peer/introduce', { method: 'POST', body: JSON.stringify({
        node_id: id, node_url: farUrl, public_key: as.publicKey, role: 'operator', timestamp,
        signature: await sign(as.privateKey, text), ...await audienceProof(as.privateKey, text, H_ID), ...extra,
    }) });
}
const requests = async (): Promise<any[]> => (await H.json('/v1/admin/peering/requests', { headers: auth(H.ownerToken) })).body.data.requests;
const pending = async (id: string): Promise<any[]> => (await requests()).filter(r => r.from_node_id === id && r.status === 'pending');
const peer = async (id: string): Promise<any> => ((await H.json('/v1/federation/peers', { headers: auth(H.ownerToken) })).body.data.peers as any[]).find(p => p.node_id === id);
async function setStatus(id: string, status: string): Promise<void> {
    const put = await H.json(`/v1/federation/peers/${id}`, { method: 'PUT', headers: auth(H.ownerToken), body: JSON.stringify({ status }) });
    assert(put.status === 200, `${id} to ${status}: ${put.status} ${JSON.stringify(put.body)}`);
}

console.log('\n=== A server asks to join, and the operator decides ===\n');

try {
    await test('H boots; its operator has an agent with operator:admin', async () => {
        H = await bootNode(suitePort(32300, RUNNER_BASE), H_ID, { federationOpenJoin: false });
        servers.push(H.server);
        await setupOperator(H, `joinop${stamp}`);
        const far = await startFakePeer();
        servers.push(far.server);
        farUrl = far.url;
        const agent = await makeAgent(H.baseUrl, { name: H.ownerName, token: H.ownerToken }, ['operator:admin', 'memory:read'], `joinadmin${stamp}`.slice(0, 30));
        operator = await openSession(H.baseUrl, agent.token, 'join-requests');
    });

    await test('An introduction with a field of a wrong kind, or an id no server can have, stores nothing', async () => {
        const id = `aimeat-shape-${stamp}`;
        const keys = await generateKeyPair();
        expectRefusal(await introduce(id, keys, { message: { text: 'x' } }), 400, 'INVALID_INPUT');
        expectRefusal(await introduce(`alice@${id}`, keys), 400, 'INVALID_INPUT');
        assert(!(await requests()).some(r => String(r.from_node_id).includes(id)), 'no request is stored');
        const good = await introduce(id, keys, { message: 'Hello from the garden club' });
        assert(good.status === 202, `a right one waits: ${good.status} ${JSON.stringify(good.body)}`);
        assert((await pending(id))[0]?.message === 'Hello from the garden club', 'and the operator reads its note');
    });

    for (const [surface, call] of [
        ['REST', async (id: string, replaceKey?: string) => {
            const r = await H.json(`/v1/admin/peering/requests/${id}`, { method: 'PUT', headers: auth(H.ownerToken), body: JSON.stringify({ decision: 'approve', ...(replaceKey ? { replace_key: replaceKey } : {}) }) });
            return { refused: r.status !== 200, text: JSON.stringify(r.body), status: r.status };
        }],
        ['the node MCP', async (id: string, replaceKey?: string) => {
            const r = await callTool(operator, DECIDE, { request_id: id, decision: 'approve', ...(replaceKey ? { replace_key: replaceKey } : {}) });
            return { refused: r.isError, text: r.text, status: undefined };
        }],
        ['the CLI', async (id: string, replaceKey?: string) => {
            const r = await callToolOnCli(operator, DECIDE, { request_id: id, decision: 'approve', ...(replaceKey ? { replace_key: replaceKey } : {}) });
            assert(r, 'the tool has a CLI handler');
            return { refused: r.isError, text: r.text, status: undefined };
        }],
    ] as const) {
        await test(`${surface}: an approval that would replace a held server names both keys, and replaces it only when the held key is given`, async () => {
            const id = `aimeat-moved-${surface.replace(/\W/g, '').toLowerCase()}-${stamp}`;
            const first = await generateKeyPair();
            const second = await generateKeyPair();
            assert((await introduce(id, first)).status === 202, 'the first introduction waits');
            const plain = await call((await pending(id))[0].id);
            assert(!plain.refused, `designed use: a new server is approved in one step: ${plain.text}`);
            assert((await peer(id))?.status === 'approved', 'the operator reads it as approved');
            await setStatus(id, 'offline');

            assert((await introduce(id, second)).status === 202, 'the same id with another key waits');
            const [ask] = await pending(id);
            assert(ask.replaces_held_peer === true && ask.public_key === second.publicKey && ask.held_peer?.public_key === first.publicKey,
                `the list shows both keys: ${JSON.stringify(ask)}`);
            const refused = await call(ask.id);
            assert(refused.refused && refused.text.includes('PEER_KEY_MISMATCH') && refused.text.includes(first.publicKey) && refused.text.includes(second.publicKey),
                `the refusal names both keys: ${refused.text}`);
            if (refused.status !== undefined) assert(refused.status === 409, `409, got ${refused.status}`);
            assert((await H.storage.getFederationPeer(id))?.publicKey === first.publicKey && (await pending(id)).length === 1, 'nothing changed');

            const done = await call(ask.id, first.publicKey);
            assert(!done.refused, `with the held key it is approved: ${done.text}`);
            assert((await H.storage.getFederationPeer(id))?.publicKey === second.publicKey && (await pending(id)).length === 0, 'the server is held under its new key');
        });
    }

    await test('An agent without operator:admin and an owner who is not the operator decide nothing', async () => {
        const id = `aimeat-others-${stamp}`;
        assert((await introduce(id, await generateKeyPair())).status === 202, 'waits');
        const [ask] = await pending(id);
        const bob = await registerOwner(H.baseUrl, `joinbob${stamp}`);
        expectRefusal(await H.json(`/v1/admin/peering/requests/${ask.id}`, { method: 'PUT', headers: auth(bob.token), body: JSON.stringify({ decision: 'approve' }) }), 403);
        const plain = await makeAgent(H.baseUrl, { name: H.ownerName, token: H.ownerToken }, ['memory:read'], `joinplain${stamp}`.slice(0, 30));
        const s = await openSession(H.baseUrl, plain.token, 'join-requests-plain');
        const refused = await callTool(s, DECIDE, { request_id: ask.id, decision: 'approve' });
        assert(refused.isError, `refused: ${refused.text}`);
        assert((await pending(id)).length === 1 && !(await peer(id)), 'the request still waits and there is no peer');
        const no = await callTool(operator, 'aimeat_admin_federation_request_decide', { request_id: ask.id, decision: 'reject', reason: 'not known' });
        assert(!no.isError, `the operator's agent refuses it: ${no.text}`);
        const after = await requests();
        assert(after.find(r => r.id === ask.id)?.status === 'rejected', 'the request is stored as refused');
    });

    await test('With an open join a new server comes in at once, a removed one waits, and the operator\'s invite brings it back at once', async () => {
        H.config.federationOpenJoin = true;
        const id = `aimeat-back-${stamp}`;
        const keys = await generateKeyPair();
        const first = await introduce(id, keys);
        assert(first.status === 200 && (await peer(id))?.status === 'active', `designed use: the open join: ${first.status} ${JSON.stringify(first.body)}`);

        const gone = await H.json(`/v1/federation/peers/${id}?emergency=true`, { method: 'DELETE', headers: auth(H.ownerToken) });
        assert(gone.status === 200 && !(await peer(id)), `removed: ${gone.status} ${JSON.stringify(gone.body)}`);
        const back = await introduce(id, keys);
        assert(back.status === 202 && !(await peer(id)), `the removed server waits: ${back.status} ${JSON.stringify(back.body)}`);
        assert(typeof (await pending(id))[0]?.removed_before === 'string', 'and the operator reads that it was removed before');

        const invite = await H.json('/v1/federation/link-invites', { method: 'POST', headers: auth(H.ownerToken), body: JSON.stringify({ tier: 'visiting' }) });
        assert(invite.status === 201, `invite: ${invite.status}`);
        const invited = await introduce(id, keys, { invite_token: invite.body.data.token });
        assert(invited.status === 200 && (await peer(id))?.status === 'active', `the invite works at once: ${invited.status} ${JSON.stringify(invited.body)}`);
    });
} finally {
    for (const s of servers) s.close();
}

finish();

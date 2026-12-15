/**
 * @file test/e2e-refusals-federation.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The refusal of the node operator's federation routes that no suite refused yet
 *   (check:denial-coverage): the genesis peers (request, list, approve, suspend, subscriptions,
 *   remove), the one-time link invites (list, revoke), the policy book rebuild, a peer's
 *   activation, the readiness test of another node and the status of an outbound peering request. Each route asks for the node operator
 *   (requireOperator), so the second principal is a signed-in owner who is not the operator: it
 *   gets 403 ACCESS_DENIED, and the operator's same call passes the gate. A refused write changes
 *   nothing: the genesis peer keeps its status and its subscriptions, and the invite stays open.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-refusals-federation
 * @version-history
 *   2026-12-15 — Rule 2b: 4 reads the invite list after the operator's revoke.
 *   v1.1.0 — 2026-12-15 — 7: the status of the operator's outbound peering request is refused to bob
 *     (403) and to an anonymous caller (401); the operator reads it. Red before the route asked
 *     requireOperator: bob read the request's addresses and state with 200.
 *   v1.0.0 — 2026-12-15 — Initial
 */
import * as ed from '@noble/ed25519';
import { BASE, assert, finish, test } from './helpers/harness.js';
import { registerOwner, setupOperator } from './helpers/owner-login.js';

type Body = Record<string, any>;
const ADMIN_PW = process.env.AIMEAT_ADMIN_PASSWORD ?? 'test-admin-pw';
const stamp = Date.now().toString(36).slice(-6);

/** One call as `token`, answering the status, the error code and the parsed body. */
async function call(method: string, path: string, token: string, body?: unknown): Promise<{ status: number; code: string; body: Body }> {
    const res = await fetch(`${BASE}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    let parsed: Body = {};
    try { parsed = JSON.parse(text) as Body; } catch { /* stays empty */ }
    return { status: res.status, code: String(parsed.error?.code ?? parsed.code ?? ''), body: parsed };
}

/** A real Ed25519 public key in base64, which POST /v1/federation/genesis-peer checks. */
async function anyPeerKey(): Promise<string> {
    return Buffer.from(await ed.getPublicKeyAsync(ed.utils.randomSecretKey())).toString('base64');
}

const show = (r: { status: number; code: string }) => `${r.status} ${r.code}`;

console.log('\n=== Federation operator routes: refusals ===\n');

let op = { name: '', token: '' };
let bob = { name: '', token: '' };
let peerId = '';
const peerNode = `aimeat-refusal-genesis-${stamp}`;

await test('Setup: the operator and bob, a signed-in owner who is not the operator', async () => {
    const o = await setupOperator(BASE, ADMIN_PW, `fedrefop${stamp}`);
    op = { name: o.name, token: o.token };
    const b = await registerOwner(BASE, `fedrefbob${stamp}`);
    bob = { name: b.name, token: b.token };
    assert(!b.roles.includes('operator'), `bob must not be the operator: ${JSON.stringify(b.roles)}`);
});

await test('1. a genesis peer: bob may not request one, list them, approve, suspend or remove one; the operator may', async () => {
    const before = await call('GET', '/v1/federation/genesis-peers', op.token);
    assert(before.status === 200, `the operator lists the genesis peers: ${show(before)}`);
    const count = before.body.data.total as number;

    const key = await anyPeerKey();
    const asked = await call('POST', '/v1/federation/genesis-peer', bob.token, { genesisNodeId: peerNode, genesisUrl: 'http://127.0.0.1:9', publicKey: key });
    assert(asked.status === 403 && asked.code === 'ACCESS_DENIED', `bob requests a genesis peer: ${show(asked)}`);
    const unchanged = await call('GET', '/v1/federation/genesis-peers', op.token);
    assert(unchanged.body.data.total === count, `bob's refused request added a peer: ${unchanged.body.data.total} against ${count}`);

    const made = await call('POST', '/v1/federation/genesis-peer', op.token, { genesisNodeId: peerNode, genesisUrl: 'http://127.0.0.1:9', publicKey: key });
    assert(made.status === 201 && made.body.data.peer.status === 'pending', `the operator requests a genesis peer: ${show(made)}`);
    peerId = made.body.data.peer.id as string;

    const list = await call('GET', '/v1/federation/genesis-peers', bob.token);
    assert(list.status === 403 && list.code === 'ACCESS_DENIED', `bob lists the genesis peers: ${show(list)}`);

    const approve = await call('PUT', `/v1/federation/genesis-peer/${peerId}/approve`, bob.token, {});
    assert(approve.status === 403 && approve.code === 'ACCESS_DENIED', `bob approves: ${show(approve)}`);
    const stillPending = await call('GET', '/v1/federation/genesis-peers', op.token);
    const mine = (stillPending.body.data.peers as Body[]).find(p => p.id === peerId);
    assert(mine?.status === 'pending', `bob's refused approval changed the status: ${JSON.stringify(mine)}`);
    const approved = await call('PUT', `/v1/federation/genesis-peer/${peerId}/approve`, op.token, {});
    assert(approved.status === 200 && approved.body.data.peer.status === 'active', `the operator approves: ${show(approved)}`);

    const suspend = await call('PUT', `/v1/federation/genesis-peer/${peerId}/suspend`, bob.token, {});
    assert(suspend.status === 403 && suspend.code === 'ACCESS_DENIED', `bob suspends: ${show(suspend)}`);
    const stillActive = (await call('GET', '/v1/federation/genesis-peers', op.token)).body.data.peers.find((p: Body) => p.id === peerId);
    assert(stillActive?.status === 'active', `bob's refused suspension changed the status: ${JSON.stringify(stillActive)}`);
    const suspended = await call('PUT', `/v1/federation/genesis-peer/${peerId}/suspend`, op.token, {});
    assert(suspended.status === 200 && suspended.body.data.peer.status === 'suspended', `the operator suspends: ${show(suspended)}`);
});

await test('2. a genesis peer\'s subscriptions: bob may neither read nor set them; the operator may', async () => {
    const set = await call('PUT', `/v1/federation/genesis-peer/${peerId}/subscriptions`, op.token, { prefixes: ['public.notes.'] });
    assert(set.status === 200, `the operator sets the subscriptions: ${show(set)}`);

    const read = await call('GET', `/v1/federation/genesis-peer/${peerId}/subscriptions`, bob.token);
    assert(read.status === 403 && read.code === 'ACCESS_DENIED', `bob reads the subscriptions: ${show(read)}`);
    const write = await call('PUT', `/v1/federation/genesis-peer/${peerId}/subscriptions`, bob.token, { prefixes: ['private.'] });
    assert(write.status === 403 && write.code === 'ACCESS_DENIED', `bob sets the subscriptions: ${show(write)}`);

    const kept = await call('GET', `/v1/federation/genesis-peer/${peerId}/subscriptions`, op.token);
    assert(kept.status === 200 && JSON.stringify(kept.body.data.subscribed_prefixes) === '["public.notes."]',
        `bob's refused write changed the subscriptions: ${show(kept)} ${JSON.stringify(kept.body.data?.subscribed_prefixes)}`);
});

await test('3. removing a genesis peer: bob is refused and the peer stays; the operator removes it', async () => {
    const gone = await call('DELETE', `/v1/federation/genesis-peer/${peerId}`, bob.token);
    assert(gone.status === 403 && gone.code === 'ACCESS_DENIED', `bob removes the peer: ${show(gone)}`);
    const still = (await call('GET', '/v1/federation/genesis-peers', op.token)).body.data.peers.some((p: Body) => p.id === peerId);
    assert(still === true, 'bob\'s refused removal took the peer away');
    const removed = await call('DELETE', `/v1/federation/genesis-peer/${peerId}`, op.token);
    assert(removed.status === 200 && removed.body.data.removed === true, `the operator removes the peer: ${show(removed)}`);
});

await test('4. the link invites: bob may neither list nor revoke one, and the invite stays open; the operator may', async () => {
    const minted = await call('POST', '/v1/federation/link-invites', op.token, { tier: 'contact', label: `refusals ${stamp}` });
    assert(minted.status === 201, `the operator mints an invite: ${show(minted)}`);
    const inviteId = minted.body.data.id as string;

    const list = await call('GET', '/v1/federation/link-invites', bob.token);
    assert(list.status === 403 && list.code === 'ACCESS_DENIED', `bob lists the invites: ${show(list)}`);
    const revoke = await call('DELETE', `/v1/federation/link-invites/${inviteId}`, bob.token);
    assert(revoke.status === 403 && revoke.code === 'ACCESS_DENIED', `bob revokes the invite: ${show(revoke)}`);

    const own = await call('GET', '/v1/federation/link-invites', op.token);
    const invite = (own.body.data?.invites as Body[] | undefined)?.find(i => i.id === inviteId);
    assert(own.status === 200 && invite?.state === 'open', `bob's refused revoke changed the invite: ${show(own)} ${JSON.stringify(invite)}`);
    const revoked = await call('DELETE', `/v1/federation/link-invites/${inviteId}`, op.token);
    assert(revoked.status === 200 && revoked.body.data.revoked === true, `the operator revokes the invite: ${show(revoked)}`);
    const after = await call('GET', '/v1/federation/link-invites', op.token);
    const gone = (after.body.data?.invites as Body[] | undefined)?.find(i => i.id === inviteId);
    assert(!gone || gone.state !== 'open', `the revoked invite is still open: ${JSON.stringify(gone)}`);
});

await test('5. the policy book rebuild: bob is refused, the operator rebuilds', async () => {
    const r = await call('POST', '/v1/federation/book/rebuild', bob.token, {});
    assert(r.status === 403 && r.code === 'ACCESS_DENIED', `bob rebuilds the book: ${show(r)}`);
    const own = await call('POST', '/v1/federation/book/rebuild', op.token, {});
    assert(own.status === 200, `the operator rebuilds the book: ${show(own)}`);
});

await test('6. a peer\'s activation and the readiness test of another node: bob is refused, the operator passes the gate', async () => {
    const act = await call('POST', '/v1/federation/peer/activate', bob.token, { peer_node_id: `aimeat-nobody-${stamp}` });
    assert(act.status === 403 && act.code === 'ACCESS_DENIED', `bob activates a peer: ${show(act)}`);
    // A peer that answers a key exchange is a second live node, out of proportion here: the
    // operator's call passes the gate and is answered for the peer this node does not hold.
    const ownAct = await call('POST', '/v1/federation/peer/activate', op.token, { peer_node_id: `aimeat-nobody-${stamp}` });
    assert(ownAct.status === 404 && ownAct.code === 'NOT_FOUND', `the operator activates a peer it does not hold: ${show(ownAct)}`);

    const probe = await call('POST', '/v1/federation/test', bob.token, { target_url: BASE });
    assert(probe.status === 403 && probe.code === 'ACCESS_DENIED', `bob tests another node: ${show(probe)}`);
    const ownProbe = await call('POST', '/v1/federation/test', op.token, { target_url: BASE });
    assert(ownProbe.status === 200, `the operator tests a node: ${show(ownProbe)}`);
});

await test('7. an outbound peering request\'s status: bob is refused and reads nothing of it; the operator reads it', async () => {
    const made = await call('POST', '/v1/federation/peer/request', op.token, {
        target_url: 'http://127.0.0.1:9', target_node_id: `aimeat-refusal-peer-${stamp}`, message: 'refusal test',
    });
    assert(made.status === 201 && /^peer-req-/.test(String(made.body.data?.request_id)), `the operator requests peering: ${show(made)}`);
    const id = made.body.data.request_id as string;

    const asBob = await call('GET', `/v1/federation/peer/request/${id}/status`, bob.token);
    assert(asBob.status === 403 && asBob.code === 'ACCESS_DENIED', `bob reads the operator's peering request: ${show(asBob)}`);
    assert(!JSON.stringify(asBob.body).includes('127.0.0.1:9') && !JSON.stringify(asBob.body).includes(`aimeat-refusal-peer-${stamp}`),
        `the refusal carries the request: ${JSON.stringify(asBob.body).slice(0, 300)}`);
    const anon = await fetch(`${BASE}/v1/federation/peer/request/${id}/status`);
    assert(anon.status === 401, `an anonymous caller reads the status: ${anon.status}`);

    const own = await call('GET', `/v1/federation/peer/request/${id}/status`, op.token);
    assert(own.status === 200 && own.body.data.id === id && own.body.data.status === 'pending'
        && own.body.data.to_node_id === `aimeat-refusal-peer-${stamp}`, `the operator reads the status: ${show(own)} ${JSON.stringify(own.body.data)}`);
});

finish();

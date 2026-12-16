/**
 * @file test/e2e-federation-calls-only-relay.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A person of a calls-only node (federation phase D.2, network/role-calls.ts) gets no session on
 *   the company node by the password relay either: POST /v1/ghii/login with `name@<project node>` inside the
 *   relay window (config/federation.ts passwordRelayAllowed, a peer on a release before 4.7.0) answers
 *   CALLS_ONLY, as POST /v1/ghii/login/federated does. Two in-process nodes: C is the company node and the
 *   network's hub, P a project node in a role that names its calls, which reports release 4.6.0.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-federation-calls-only-relay
 * @version-history
 *   v1.0.0 — 2026-12-16 — Initial (change-prover run on federation phase D).
 */
import type { Server } from 'node:http';
import { sign } from '../src/auth/keypair.js';
import { audienceProof } from '../src/services/signed-node-request.js';
import { pqRequestHeaders } from '../src/auth/pq-request.js';
import { bootNode, setupOperator, auth, type NodeState } from './helpers/federation-two-node.js';
import { suitePort } from './helpers/free-port.js';
import { registerOwner } from './helpers/owner-login.js';
import { findMemberAccount } from '../src/services/federation/member-account/lookup.js';
import { BASE as RUNNER_BASE, test, assert, finish } from './helpers/harness.js';

const stamp = Date.now().toString(36);
const C_ID = `aimeat-company-pw-${stamp}`;
const P_ID = `aimeat-project-pw-${stamp}`;
const NET = `pw-${stamp}`.slice(0, 40);
const OLD_RELEASE = '4.6.0';

let C!: NodeState;
let P!: NodeState;

const flags = { shareCatalogue: true, replicateMemory: false, allowRouting: true, allowMessaging: true, allowBroadcast: false, allowSettlement: false, allowFederatedAuth: true };
const PROJEKTI = { id: 'projekti', name: 'Project node', tier: 'member', flags, ttl_days: 30, connects_to: '*', calls: ['aimeat_workspace_list'] };

async function heartbeat(from: NodeState, to: NodeState, version: string): Promise<void> {
    const payload = { node_id: from.nodeId, timestamp: new Date().toISOString(), version: 'v1', software_version: version, stats: { uptime_hours: 1 } };
    const signed = JSON.stringify(payload);
    const body = JSON.stringify({ ...payload, signature: await sign(from.nodeKey.privateKey, signed), ...await audienceProof(from.nodeKey.privateKey, signed, to.nodeId) });
    const r = await to.json('/v1/federation/ping', { method: 'POST', body, headers: pqRequestHeaders(`${to.baseUrl}/v1/federation/ping`, { method: 'POST', body }) });
    assert(r.status === 200, `signed heartbeat ${from.nodeId} → ${to.nodeId}: ${r.status} ${JSON.stringify(r.body)}`);
}

const servers: Server[] = [];
try {
    await test('C and P boot; P joins C\'s network in a role that names its calls, and reports release 4.6.0', async () => {
        C = await bootNode(suitePort(32000, RUNNER_BASE), C_ID, { federationAuthPolicy: 'all_peers', federationMemberAccounts: true });
        servers.push(C.server);
        P = await bootNode(suitePort(32100, RUNNER_BASE), P_ID, { federationAuthPolicy: 'all_peers' });
        servers.push(P.server);
        await setupOperator(C, `pwcop${stamp}`);
        await setupOperator(P, `pwpop${stamp}`);
        const made = await C.json('/v1/federation/networks', { method: 'POST', headers: auth(C.ownerToken), body: JSON.stringify({ id: NET, name: 'Company', roles: [PROJEKTI] }) });
        assert(made.status === 201, `network: ${made.status} ${JSON.stringify(made.body)}`);
        const code = await C.json(`/v1/federation/networks/${NET}/invites`, { method: 'POST', headers: auth(C.ownerToken), body: JSON.stringify({ role: 'projekti' }) });
        assert(code.status === 201, `invite P: ${code.status}`);
        const joined = await P.json('/v1/federation/network/join', { method: 'POST', headers: auth(P.ownerToken), body: JSON.stringify({ hub_url: C.baseUrl, code: code.body.data.code }) });
        assert(joined.status === 201, `P joins: ${joined.status} ${JSON.stringify(joined.body).slice(0, 300)}`);
        await heartbeat(P, C, OLD_RELEASE);
        await heartbeat(C, P, OLD_RELEASE);
    });

    await test('a person of P is refused a session on C by the password relay, CALLS_ONLY', async () => {
        const dan = await registerOwner(P.baseUrl, `pwdan${stamp}`);
        const consent = { recipient: `node:${C_ID}`, scope: 'auth', data_pattern: '_identity', purpose: 'federation_login' };
        assert((await P.json('/v1/consent', { method: 'POST', headers: auth(dan.token), body: JSON.stringify(consent) })).status === 201, 'sign-in consent');
        const r = await C.json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ username: `${dan.name}@${P_ID}`, password: dan.password }) });
        console.log(`   POST ${C.baseUrl}/v1/ghii/login {username: ${dan.name}@${P_ID}} → ${r.status} ${JSON.stringify(r.body?.error ?? { data_keys: Object.keys(r.body?.data ?? {}) })}`);
        if (r.status === 200 && typeof r.body?.data?.token === 'string') {
            const orgs = await C.json('/v1/organisms?visibility=public', { headers: auth(r.body.data.token) });
            const boards = await C.json('/v1/boards', { headers: auth(r.body.data.token) });
            console.log(`   with that token: GET /v1/organisms → ${orgs.status}, GET /v1/boards → ${boards.status}`);
        }
        assert(r.status === 403 && r.body?.error?.code === 'CALLS_ONLY', `the password relay is refused CALLS_ONLY: ${r.status} ${JSON.stringify(r.body?.error ?? Object.keys(r.body?.data ?? {}))}`);
        // The refusal left nothing on C: no account there carries dan's home identity.
        assert(!(await findMemberAccount(C.storage, `${dan.name}@${P_ID}`)), 'the relay made no account on C');
    });
} finally {
    for (const s of servers) s.close();
}

finish();

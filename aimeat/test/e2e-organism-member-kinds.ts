/**
 * @file e2e-organism-member-kinds.ts
 * @description Pins what the organism read routes and the access request list answer for each kind of
 *   caller, so a change to who counts as a member shows up here. Six read routes (the instruction
 *   block, the workspace overview, the organism graph, the workspace graph, the dangling-refs scan and
 *   the structure timeline) are asked by: the organism's creator in person, an active member in
 *   person, that member's agent, a non-member and its agent, a removed member and its agent, a banned
 *   member, and an organism id that does not exist. A member answers 200; anyone outside answers 403
 *   ACCESS_DENIED "Not an active member of this organism"; a missing organism answers 404 NOT_FOUND
 *   "Organism not found". The access request list of a workspace (GET /v1/organisms/:id/workspace-access,
 *   one workspace and ?all=1) and the decision route are asked by the workspace's creator, the
 *   organism's creator, an organism admin, a plain member and that member's agent.
 * @version-history
 *   v1.0.0 — 2026-12-13 — Initial: written and run green on the code before the six routes asked
 *     organismMemberGate and the access request routes asked mayManageAccessRequests (coherence review
 *     2026-12-13, remarks 1 and 13), and run again after.
 */
// Run: cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=organism-member-kinds

import { BASE, test, assert, json, expectRefusal, finish } from './helpers/harness.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { connectAgentByDevice } from './helpers/agent-device.js';

const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const stamp = Date.now() % 1_000_000;
const AGENT_SCOPES = ['organism:read', 'organism:invite'];

console.log('\n=== AIMEAT Organism Member Kinds E2E ===\n');

let A: RegisteredOwner;   // the organism's creator
let B: RegisteredOwner;   // an active member
let C: RegisteredOwner;   // never a member
let D: RegisteredOwner;   // a member, then removed
let F: RegisteredOwner;   // a member, then banned
let E: RegisteredOwner;   // an active member who creates a workspace
let G: RegisteredOwner;   // an active member promoted to admin
let bAgent = '';
let cAgent = '';
let dAgent = '';
let orgId = '';
let wsA = '';
let wsE = '';

/** The six read routes, each with the query its handler needs past the gate. */
const readRoutes = (org: string): Array<[string, string]> => [
    ['instruction block', `/v1/organisms/${org}/instruction-block`],
    ['workspace overview', `/v1/organisms/${org}/workspace/overview?ws=${encodeURIComponent(wsA)}`],
    ['organism graph', `/v1/organisms/${org}/graph`],
    ['workspace graph', `/v1/organisms/${org}/workspace/graph?ws=${encodeURIComponent(wsA)}`],
    ['dangling refs', `/v1/organisms/${org}/workspace/dangling-refs`],
    ['structure history', `/v1/organisms/${org}/structure/history`],
];

const wsIdOf = (data: any): string => (typeof data?.ws === 'string' ? data.ws : data?.ws?.id ?? data?.entry?.id ?? '');

async function join(who: RegisteredOwner): Promise<void> {
    const j = await json(`/v1/organisms/${orgId}/join`, { method: 'POST', headers: auth(who.token), body: '{}' });
    assert(j.status === 201 && j.body.data.status === 'joined', `${who.name} join ${j.status}: ${JSON.stringify(j.body?.error)}`);
}

await test('Setup: owners, an open organism, members, agents, a removed and a banned member', async () => {
    A = await registerOwner(BASE, `mkinda${stamp}`);
    B = await registerOwner(BASE, `mkindb${stamp}`);
    C = await registerOwner(BASE, `mkindc${stamp}`);
    D = await registerOwner(BASE, `mkindd${stamp}`);
    F = await registerOwner(BASE, `mkindf${stamp}`);
    E = await registerOwner(BASE, `mkinde${stamp}`);
    G = await registerOwner(BASE, `mkindg${stamp}`);
    const o = await json('/v1/organisms', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ name: 'Member Kinds Org', description: 'x', type: 'project', join_policy: 'open', visibility: 'public' }) });
    assert(o.status === 201, `org ${o.status}: ${JSON.stringify(o.body?.error)}`);
    orgId = o.body.data.organism.id;
    for (const who of [B, D, F, E, G]) await join(who);
    const w = await json(`/v1/organisms/${orgId}/workspaces`, { method: 'POST', headers: auth(A.token), body: JSON.stringify({ name: 'Kinds A' }) });
    assert(w.status === 201, `ws A ${w.status}: ${JSON.stringify(w.body?.error)}`);
    wsA = wsIdOf(w.body.data);
    assert(!!wsA, `no workspace id in ${JSON.stringify(w.body.data)}`);
    const we = await json(`/v1/organisms/${orgId}/workspaces`, { method: 'POST', headers: auth(E.token), body: JSON.stringify({ name: 'Kinds E' }) });
    assert(we.status === 201, `ws E ${we.status}: ${JSON.stringify(we.body?.error)}`);
    wsE = wsIdOf(we.body.data);
    assert(!!wsE, `no workspace id in ${JSON.stringify(we.body.data)}`);
    const adm = await json(`/v1/organisms/${orgId}/admins`, { method: 'POST', headers: auth(A.token), body: JSON.stringify({ target_ghii: G.name }) });
    assert(adm.status === 200 && adm.body.data.role === 'admin', `promote ${adm.status}: ${JSON.stringify(adm.body?.error)}`);
    bAgent = (await connectAgentByDevice(BASE, { owner: B.name, ownerToken: B.token, name: `kindsb${stamp}`, scopes: AGENT_SCOPES })).token;
    cAgent = (await connectAgentByDevice(BASE, { owner: C.name, ownerToken: C.token, name: `kindsc${stamp}`, scopes: AGENT_SCOPES })).token;
    dAgent = (await connectAgentByDevice(BASE, { owner: D.name, ownerToken: D.token, name: `kindsd${stamp}`, scopes: AGENT_SCOPES })).token;
    const rm = await json(`/v1/organisms/${orgId}/members/${encodeURIComponent(D.name)}`, { method: 'DELETE', headers: auth(A.token) });
    assert(rm.status === 200, `remove D ${rm.status}: ${JSON.stringify(rm.body?.error)}`);
    const ban = await json(`/v1/organisms/${orgId}/members/${encodeURIComponent(F.name)}?ban=1`, { method: 'DELETE', headers: auth(A.token) });
    assert(ban.status === 200, `ban F ${ban.status}: ${JSON.stringify(ban.body?.error)}`);
});

/** Every read route answers 200 to this caller. */
async function readsAll(token: string, who: string): Promise<void> {
    for (const [name, path] of readRoutes(orgId)) {
        const r = await json(path, { headers: auth(token) });
        assert(r.status === 200, `${who} on ${name}: ${r.status} ${JSON.stringify(r.body?.error)}`);
    }
}

/** Every read route refuses this caller with the membership refusal. */
async function refusedAll(token: string, who: string): Promise<void> {
    for (const [name, path] of readRoutes(orgId)) {
        const r = await json(path, { headers: auth(token) });
        try { expectRefusal(r, 403, 'ACCESS_DENIED'); } catch (e) { throw new Error(`${who} on ${name}: ${(e as Error).message}`, { cause: e }); }
        assert(r.body.error.message === 'Not an active member of this organism', `${who} on ${name}: message ${r.body.error.message}`);
    }
}

await test('1. The organism creator in person reads all six routes', async () => { await readsAll(A.token, 'creator'); });
await test('2. An active member in person reads all six routes', async () => { await readsAll(B.token, 'member'); });
await test('3. An active member\'s agent reads all six routes', async () => { await readsAll(bAgent, 'member agent'); });
await test('4. A non-member is refused on all six routes', async () => { await refusedAll(C.token, 'non-member'); });
await test('5. A non-member\'s agent is refused on all six routes', async () => { await refusedAll(cAgent, 'non-member agent'); });
await test('6. A removed member is refused on all six routes', async () => { await refusedAll(D.token, 'removed member'); });
await test('7. A removed member\'s agent is refused on all six routes', async () => { await refusedAll(dAgent, 'removed member agent'); });
await test('8. A banned member is refused on all six routes', async () => { await refusedAll(F.token, 'banned member'); });

await test('9. A missing organism answers 404 on all six routes, to a member and to its agent', async () => {
    const missing = `org-missing-${stamp}`;
    for (const token of [B.token, bAgent]) {
        for (const [name, path] of readRoutes(missing)) {
            const r = await json(path, { headers: auth(token) });
            try { expectRefusal(r, 404, 'NOT_FOUND'); } catch (e) { throw new Error(`${name}: ${(e as Error).message}`, { cause: e }); }
            assert(r.body.error.message === 'Organism not found', `${name}: message ${r.body.error.message}`);
        }
    }
});

const listOf = (token: string) => json(`/v1/organisms/${orgId}/workspace-access?ws=${encodeURIComponent(wsE)}`, { headers: auth(token) });
const allOf = async (token: string): Promise<string[]> => {
    const r = await json(`/v1/organisms/${orgId}/workspace-access?all=1`, { headers: auth(token) });
    assert(r.status === 200, `all=1 ${r.status}: ${JSON.stringify(r.body?.error)}`);
    return (r.body.data.workspaces ?? []).map((w: any) => w.ws);
};

await test('10. The workspace creator, the organism creator and an admin list the access requests', async () => {
    for (const [who, token] of [['workspace creator', E.token], ['organism creator', A.token], ['admin', G.token]] as const) {
        const r = await listOf(token);
        assert(r.status === 200 && Array.isArray(r.body.data.requests), `${who}: ${r.status} ${JSON.stringify(r.body?.error)}`);
    }
});

await test('11. A plain member and its agent are refused the access request list and the decision', async () => {
    for (const [who, token] of [['member', B.token], ['member agent', bAgent]] as const) {
        const r = await listOf(token);
        try { expectRefusal(r, 403, 'ACCESS_DENIED'); } catch (e) { throw new Error(`${who} list: ${(e as Error).message}`, { cause: e }); }
        assert(r.body.error.message === 'Only the workspace creator or an org admin can see access requests', `${who} list: ${r.body.error.message}`);
        const d = await json(`/v1/organisms/${orgId}/workspace-access/decision`, { method: 'POST', headers: auth(token), body: JSON.stringify({ ws: wsE, requester: C.name, decision: 'deny' }) });
        try { expectRefusal(d, 403, 'ACCESS_DENIED'); } catch (e) { throw new Error(`${who} decision: ${(e as Error).message}`, { cause: e }); }
        assert(d.body.error.message === 'Only the workspace creator or an org admin can decide access', `${who} decision: ${d.body.error.message}`);
    }
});

await test('12. ?all=1 lists the workspace to its creator, the organism creator and an admin, not to a plain member', async () => {
    assert((await allOf(E.token)).includes(wsE), 'workspace creator does not see its workspace');
    assert((await allOf(A.token)).includes(wsE), 'organism creator does not see the workspace');
    assert((await allOf(G.token)).includes(wsE), 'admin does not see the workspace');
    assert(!(await allOf(B.token)).includes(wsE), 'plain member sees a workspace it did not create');
    assert(!(await allOf(bAgent)).includes(wsE), 'plain member agent sees a workspace its owner did not create');
});

finish();

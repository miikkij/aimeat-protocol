/**
 * @file e2e-organism-workspace-engagements.ts
 * @description E2E for first-class contract engagements — the (agent × contract × workspace) binding
 *   with an active/retired lifecycle that lets an owner ADOPT and RETIRE a contract (a real off-switch,
 *   distinct from the derived "active here" trace). Covers: activate → list (by ws + by agent) →
 *   retire → history, the legacy "retire with no prior active" path, and the ownership/authority
 *   failure modes (activate an agent you don't own; retire as a non-owner non-manager).
 * @version-history
 *   v1.1.0 — 2026-12-21 — Tests 11-14: an agent reads its own by-agent engagements with no agent
 *     scope; a sibling agent of the same owner and another owner's agent are refused (403).
 *   v1.0.2 — 2026-12-13 — Test 10 (F-a68a9fd9d4): a row another member holds under an engagement key
 *     of their own, naming A's agent in its value, is not listed as that agent's engagement; A's own
 *     rows still are.
 *   v1.0.1 — 2026-11-15 — Audit M022, L100: B is refused A's agent's by-agent engagements by full GAII
 *     (403 ACCESS_DENIED); the re-adopt is read back from the stored roster.
 *   v1.0.0 — 2026-07-03 — Initial: engagement activate/retire lifecycle + authority checks.
 */
// Run: cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=organism-workspace-engagements

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';

let passed = 0, failed = 0;
async function test(name: string, fn: () => Promise<void>) {
    try { await fn(); passed++; console.log(`  ✅ ${name}`); }
    catch (err: any) { failed++; console.error(`  ❌ ${name}: ${err.message}`); }
}
function assert(cond: boolean, msg: string) { if (!cond) throw new Error(msg); }

async function json(path: string, opts: RequestInit = {}) {
    const res = await fetch(`${BASE}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', ...opts.headers } });
    const ct = res.headers.get('content-type') ?? '';
    const body = ct.includes('json') ? await res.json() as any : { _raw: await res.text() };
    return { status: res.status, body };
}

import { ownerSignIn } from './helpers/owner-login.js';
import { connectAgentByDevice } from './helpers/agent-device.js';

async function setupOwner(label: string) {
    const name = `wseng${label}${Date.now()}`;
    const reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: name, display_name: 'WS Eng', password: 'WsEng1234' }) });
    assert(reg.status === 201, `ghii ${reg.status}`);
    const tok = await ownerSignIn(BASE, name, 'WsEng1234');
    return { name, token: tok.body.data.token as string };
}
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

console.log('\n=== AIMEAT Organism Workspace Engagements E2E ===\n');

let A: Awaited<ReturnType<typeof setupOwner>>;
let B: Awaited<ReturnType<typeof setupOwner>>;
let orgId = '';
let agentName = '';
let agentGaii = '';
const WS = 'ws-eng1';
const root = () => `organism.${orgId}.w.${WS}`;
const engUrl = () => `/v1/organisms/${orgId}/workspace/engagements`;

await test('Setup owners A (creator) + B (other member)', async () => { A = await setupOwner('a'); B = await setupOwner('b'); });

await test('A registers a contract agent + advertises contracts (tags)', async () => {
    agentName = `researcher${Date.now()}`;
    const ag = await json('/v1/agents', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ name: agentName, owner: A.name, capabilities: ['social'], model: 'gpt-4o' }) });
    assert(ag.status === 201, `agent ${ag.status}: ${JSON.stringify(ag.body.error || ag.body)}`);
    agentGaii = ag.body.data.agent.gaii;
    const tg = await json(`/v1/agents/${agentName}/tags`, { method: 'PATCH', headers: auth(A.token), body: JSON.stringify({ tags: ['workspace-contract', 'contract.research', 'contract.market-scan'] }) });
    assert(tg.status === 200, `tags ${tg.status}: ${JSON.stringify(tg.body.error)}`);
});

await test('A creates an OPEN organism + a workspace (A is creator)', async () => {
    const o = await json('/v1/organisms', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ name: 'Engage Org', description: 'x', type: 'project', join_policy: 'open', visibility: 'public' }) });
    assert(o.status === 201, `org ${o.status}`); orgId = o.body.data.organism.id;
    await json('/v1/memory', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ key: `organism.${orgId}.meta.workspaces`, value: { workspaces: [{ id: WS, name: 'Coordination', createdAt: new Date().toISOString(), createdBy: A.name }] }, visibility: 'private' }) });
    const manifest = { manifestVersion: '1.0', id: orgId, name: 'Coordination', kind: 'project', status: 'active', objectTypes: [{ name: 'task', schemaRef: 'schema:task@1', namespace: 'shared.tasks', backing: 'memory', writeRole: 'member', cardinality: 'many', versioned: true, mode: 'records' }] };
    const mr = await json('/v1/memory', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ key: `${root()}.meta.manifest`, value: manifest, visibility: 'private' }) });
    assert(mr.status === 201 || mr.status === 200, `manifest ${mr.status}`);
});

await test('B joins the organism', async () => {
    const j = await json(`/v1/organisms/${orgId}/join`, { method: 'POST', headers: auth(B.token), body: '{}' });
    assert(j.status === 200 || j.status === 201, `join ${j.status}`);
});

await test('0b. a NON-MEMBER is refused on every engagement door', async () => {
    // All three routes are organism-membership gated, and the gate is never exercised: B joins in
    // setup, so test 4's 403 comes from the agent-ownership check and test 5's from the manager check.
    // No non-member ever touches the routes. Delete the memberRole gate from POST and GET and a
    // complete stranger lists a private organism's contract roster and writes engagement records into
    // it under `organism.<id>.*`, with all 15 tests green.
    const C = await setupOwner('c');   // registered, never joined
    const post = await json(engUrl(), {
        method: 'POST', headers: auth(C.token),
        body: JSON.stringify({ ws: WS, agent: agentGaii, contract: 'research' }),
    });
    assert(post.status === 403 || post.status === 404,
        `a non-member adopted a contract: ${post.status} ${JSON.stringify(post.body?.data ?? post.body?.error)}`);

    const retire = await json(`${engUrl()}/retire`, {
        method: 'POST', headers: auth(C.token),
        body: JSON.stringify({ ws: WS, agent: agentGaii, contract: 'research' }),
    });
    assert(retire.status === 403 || retire.status === 404, `a non-member retired one: ${retire.status}`);

    const list = await json(`${engUrl()}?ws=${WS}`, { headers: auth(C.token) });
    assert(list.status === 403 || list.status === 404,
        `a non-member read the contract roster: ${list.status} ${JSON.stringify(list.body?.data ?? list.body?.error)}`);
});

await test('0. no engagements yet', async () => {
    const r = await json(`${engUrl()}?ws=${WS}`, { headers: auth(A.token) });
    assert(r.status === 200, `list ${r.status}`);
    assert(Array.isArray(r.body.data.engagements) && r.body.data.engagements.length === 0, 'empty at start');
});

await test('1. A ADOPTS (activates) the research contract for its agent', async () => {
    const r = await json(engUrl(), { method: 'POST', headers: auth(A.token), body: JSON.stringify({ ws: WS, agent: agentGaii, contract: 'research' }) });
    assert(r.status === 200, `activate ${r.status}: ${JSON.stringify(r.body.error)}`);
    const e = r.body.data.engagement;
    assert(e.state === 'active', `state ${e.state}`);
    assert(e.contract === 'research' && e.agentName === agentName && e.owner === A.name, 'engagement fields');
    assert(!!e.adoptedAt && e.retiredAt === null, 'adoptedAt set, retiredAt null');
});

await test('2. list-by-workspace shows the active engagement', async () => {
    const r = await json(`${engUrl()}?ws=${WS}`, { headers: auth(A.token) });
    const e = (r.body.data.engagements || []).find((x: any) => x.contract === 'research');
    assert(e && e.state === 'active', 'active research engagement listed');
});

await test('3. list-by-agent (A) shows it, enriched with org + ws names', async () => {
    const r = await json(`/v1/agents/${agentName}/engagements`, { headers: auth(A.token) });
    assert(r.status === 200, `by-agent ${r.status}`);
    const e = (r.body.data.engagements || []).find((x: any) => x.ws === WS && x.contract === 'research');
    assert(e && e.state === 'active', 'active engagement in by-agent list');
    assert(e.organismName === 'Engage Org' && e.wsName === 'Coordination', `names enriched: ${e.organismName} / ${e.wsName}`);
});

await test('3b. FAIL: B cannot list A\'s agent\'s engagements by its full GAII (403 ACCESS_DENIED)', async () => {
    const r = await json(`/v1/agents/${encodeURIComponent(agentGaii)}/engagements`, { headers: auth(B.token) });
    assert(r.status === 403 && r.body?.error?.code === 'ACCESS_DENIED',
        `B read A's agent's engagements: ${r.status} ${JSON.stringify(r.body?.data ?? r.body?.error)}`);
});

await test('4. FAIL: B cannot adopt an agent it does not own (403)', async () => {
    const r = await json(engUrl(), { method: 'POST', headers: auth(B.token), body: JSON.stringify({ ws: WS, agent: agentGaii, contract: 'research' }) });
    assert(r.status === 403, `expected 403, got ${r.status}`);
});

await test('5. FAIL: B (member, not creator, not agent owner) cannot retire it (403)', async () => {
    const r = await json(`${engUrl()}/retire`, { method: 'POST', headers: auth(B.token), body: JSON.stringify({ ws: WS, agent: agentGaii, contract: 'research' }) });
    assert(r.status === 403, `expected 403, got ${r.status}`);
});

await test('6. A RETIRES the research contract (real off-switch)', async () => {
    const r = await json(`${engUrl()}/retire`, { method: 'POST', headers: auth(A.token), body: JSON.stringify({ ws: WS, agent: agentGaii, contract: 'research' }) });
    assert(r.status === 200, `retire ${r.status}: ${JSON.stringify(r.body.error)}`);
    const e = r.body.data.engagement;
    assert(e.state === 'retired' && !!e.retiredAt && e.retiredBy === A.name, 'retired with stamp');
    assert(!!e.adoptedAt, 'adoptedAt preserved from the active record');
});

await test('7. list shows research retired (kept as history)', async () => {
    const r = await json(`${engUrl()}?ws=${WS}`, { headers: auth(A.token) });
    const e = (r.body.data.engagements || []).find((x: any) => x.contract === 'research');
    assert(e && e.state === 'retired', 'research now retired in the roster');
});

await test('8. legacy path: retire a contract that was NEVER adopted still writes a retired marker', async () => {
    const r = await json(`${engUrl()}/retire`, { method: 'POST', headers: auth(A.token), body: JSON.stringify({ ws: WS, agent: agentGaii, contract: 'market-scan' }) });
    assert(r.status === 200, `retire ${r.status}`);
    assert(r.body.data.engagement.state === 'retired', 'market-scan retired');
    const l = await json(`${engUrl()}?ws=${WS}`, { headers: auth(A.token) });
    assert((l.body.data.engagements || []).length === 2, 'two engagement records now (research + market-scan)');
});

await test('9. re-adopt flips research back to active + preserves original adoptedAt', async () => {
    const before = await json(`${engUrl()}?ws=${WS}`, { headers: auth(A.token) });
    const prev = (before.body.data.engagements || []).find((x: any) => x.contract === 'research');
    const r = await json(engUrl(), { method: 'POST', headers: auth(A.token), body: JSON.stringify({ ws: WS, agent: agentGaii, contract: 'research' }) });
    assert(r.status === 200 && r.body.data.engagement.state === 'active', 'back to active');
    assert(r.body.data.engagement.adoptedAt === prev.adoptedAt, 'adoptedAt unchanged on re-adopt');
    assert(r.body.data.engagement.retiredAt === null, 'retiredAt cleared');
    // The stored row, read back through the list route, not the POST's own answer.
    const after = await json(`${engUrl()}?ws=${WS}`, { headers: auth(A.token) });
    const row = (after.body.data.engagements || []).find((x: any) => x.contract === 'research');
    assert(row?.state === 'active' && row.adoptedAt === prev.adoptedAt && row.retiredAt === null,
        `stored research row after re-adopt: ${JSON.stringify(row)}`);
});

// F-a68a9fd9d4: B stores a row under an engagement key in B's own name whose value names A's agent.
// The key is in no one's own key space, so the memory write is accepted; the engagement reads must
// not take it as an engagement of A's agent (a retired one stopped the node sending that agent the
// workspace's records, services/connect-tunnel/push.ts).
await test('10. FAIL: a row B holds that names A\'s agent is not listed as an engagement of A\'s agent', async () => {
    const forgedKey = `wsengage.${orgId}.${WS}.${B.name}.decoy._none`;
    const w = await json('/v1/memory', {
        method: 'POST', headers: auth(B.token),
        body: JSON.stringify({ key: forgedKey, visibility: 'private', value: {
            organism_id: orgId, ws: WS, agent: agentGaii, agentName: 'decoy', contract: '', state: 'retired',
            adoptedAt: new Date().toISOString(), adoptedBy: B.name, retiredAt: new Date().toISOString(), retiredBy: B.name,
        } }),
    });
    assert(w.status === 201, `the setup write: ${w.status} ${JSON.stringify(w.body?.error)}`);
    const r = await json(`${engUrl()}?ws=${WS}`, { headers: auth(A.token) });
    assert(r.status === 200, `list ${r.status}`);
    const forAgent = (r.body.data.engagements || []).filter((x: any) => x.agent === agentGaii);
    assert(forAgent.every((x: any) => x.owner === A.name && x.agentName === agentName),
        `a row B holds is listed as A's agent's engagement: ${JSON.stringify(forAgent)}`);
    // Use kept: A's own two rows are still listed, research active.
    assert(forAgent.length === 2 && forAgent.some((x: any) => x.contract === 'research' && x.state === 'active'),
        `A's own engagements: ${JSON.stringify(forAgent)}`);
    await json(`/v1/memory/${encodeURIComponent(forgedKey)}`, { method: 'DELETE', headers: auth(B.token) });
});

// The agent itself reads its own engagements, so a crew runtime learns its workspaces in one call
// (2026-12-21). A sibling agent of the same owner and another owner's agent are still refused.
// Last in the suite: the new agent's engagement would be a second row in the workspace lists above.
let selfAgent: Awaited<ReturnType<typeof connectAgentByDevice>>;
let sibling: Awaited<ReturnType<typeof connectAgentByDevice>>;
let otherOwnersAgent: Awaited<ReturnType<typeof connectAgentByDevice>>;
await test('11. setup: A connects two agents by device, B one; A adopts a contract for the first', async () => {
    const stamp = Date.now();
    selfAgent = await connectAgentByDevice(BASE, { owner: A.name, ownerToken: A.token, name: `crewself${stamp}`, scopes: ['memory:read'] });
    sibling = await connectAgentByDevice(BASE, { owner: A.name, ownerToken: A.token, name: `crewsib${stamp}`, scopes: ['memory:read', 'agent:read'] });
    otherOwnersAgent = await connectAgentByDevice(BASE, { owner: B.name, ownerToken: B.token, name: `crewother${stamp}`, scopes: ['memory:read', 'agent:read'] });
    const r = await json(engUrl(), { method: 'POST', headers: auth(A.token), body: JSON.stringify({ ws: WS, agent: selfAgent.name, contract: 'research' }) });
    assert(r.status === 200 && r.body.data.engagement.state === 'active', `adopt ${r.status}: ${JSON.stringify(r.body.error)}`);
});

await test('12. the agent reads its OWN engagements by its name, with no agent scope, and only its own', async () => {
    const r = await json(`/v1/agents/${selfAgent.name}/engagements`, { headers: auth(selfAgent.token) });
    assert(r.status === 200, `self read ${r.status}: ${JSON.stringify(r.body?.error)}`);
    const rows = r.body.data.engagements || [];
    assert(rows.length === 1 && rows[0].ws === WS && rows[0].contract === 'research' && rows[0].state === 'active',
        `the agent's own rows: ${JSON.stringify(rows)}`);
    assert(rows[0].organismName === 'Engage Org' && rows[0].wsName === 'Coordination', `names: ${rows[0].organismName} / ${rows[0].wsName}`);
    assert(rows.every((x: any) => x.agentName === selfAgent.name), 'no other agent\'s row');
});

await test('13. FAIL: a sibling agent of the same owner cannot read another agent\'s engagements (403)', async () => {
    const r = await json(`/v1/agents/${selfAgent.name}/engagements`, { headers: auth(sibling.token) });
    assert(r.status === 403, `a sibling read another agent's engagements: ${r.status} ${JSON.stringify(r.body?.data ?? r.body?.error)}`);
    const r2 = await json(`/v1/agents/${agentName}/engagements`, { headers: auth(sibling.token) });
    assert(r2.status === 403, `a sibling read the owner's other agent's engagements: ${r2.status}`);
});

await test('14. FAIL: another owner\'s agent cannot read A\'s agent\'s engagements by its GAII (403)', async () => {
    const r = await json(`/v1/agents/${encodeURIComponent(agentGaii)}/engagements`, { headers: auth(otherOwnersAgent.token) });
    assert(r.status === 403, `another owner's agent read them: ${r.status} ${JSON.stringify(r.body?.data ?? r.body?.error)}`);
});

await test('Cleanup A + B', async () => {
    await json(`/v1/owners/${A.name}`, { method: 'DELETE', headers: auth(A.token) });
    await json(`/v1/owners/${B.name}`, { method: 'DELETE', headers: auth(B.token) });
});

console.log(`\n${passed} passed, ${failed} failed out of ${passed + failed}`);
process.exit(failed > 0 ? 1 : 0);

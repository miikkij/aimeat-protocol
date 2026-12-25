/**
 * @file test/e2e-agent-policy.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The AI rules of an organism and a workspace, end to end (services/organism/agent-policy.ts):
 *   with no rules nothing waits; a workspace at L1 holds an agent's draft write, files one approval,
 *   tells the agent its rules on the read, and the same call runs after the agent's own person
 *   approves; another member, the agent itself, a hand-filed approval and an edit are refused; a
 *   workspace never loosens its organism; an agent's change that lets AIs do more always waits; the
 *   person in person is not held; the node's floor holds where nothing else is set; L5 still asks
 *   before a delete until every always-ask box is off; a publish, a reopen or a delete that cannot
 *   happen is answered and files no approval, and a real publish still waits; a change of structure is
 *   free until a person turns that rule on, and then waits on every code path that makes one.
 * @structure t01..t17 in order; each later test reads what the earlier ones made.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=agent-policy
 * @version-history
 *   2026-12-25 — It runs in the CLI surface lane too: an answer the two surfaces give in two forms is held to its own.
 *   v1.4.0 — 2026-12-24 — t15, t16: a change of structure waits only where the rule is on, and there for
 *     `schemas` alone, a space added and a lock over the memory route too; t11 expects that box off.
 *     t17: a lock whose pattern reaches the workspace waits, and an approval holds the lock's mode.
 *   2026-12-15 — Rule 2b: t09 reads back the write alice makes in person.
 *   v1.3.0 — 2026-12-07 — t13: agent_policy { level: null } over REST removes the level, and a held act
 *     then runs (wish-agent-policy-level-null-removes-the-ai-level-as-documented).
 *   v1.2.0 — 2026-12-06 — t12: no approval for a publish with no draft, a reopen that cannot happen or a
 *     delete of nothing, on MCP, REST and the batch routes (wish-a-publish-with-no-draft-is-refused-before-the-node-files-an-).
 *   v1.1.0 — 2026-12-03 — t11: the always-ask boxes, and L5 with none ticked.
 *   v1.0.0 — 2026-12-03 — Initial (wish-organismin-ja-ty-tilan-agenttis-nn-t-ja-kysy-ennen-kuin-toim).
 */
import { registerOwner, setupOperator, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpSession } from './helpers/mcp-session.js';
import { onSurface } from './helpers/surface.js';
import { BASE, assert, finish, json, test } from './helpers/harness.js';

const ADMIN_PW = process.env.AIMEAT_ADMIN_PASSWORD ?? 'TestAdminPw123!';
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const stamp = Date.now().toString(36).slice(-5);
console.log('\n=== AI rules of an organism and a workspace E2E ===\n');

let alice!: RegisteredOwner, bob!: RegisteredOwner;
let orgId = '', wsId = '';
let agent!: { name: string; gaii: string; token: string };
let ai!: McpSession;

const notesManifest = {
    manifestVersion: '1.0', name: 'Notes', kind: 'project', status: 'active',
    objectTypes: [{ name: 'notes', schemaRef: 'schema:notes@1', namespace: 'shared.notes', backing: 'memory', writeRole: 'member', mode: 'document' }],
};
const write = (id: string) => callTool(ai, 'aimeat_workspace_write', { organism_id: orgId, ws: wsId, space: 'notes', id, value: { title: id, markdown: `text ${stamp}` } });
const pending = async (action: string) => {
    const r = await json(`/v1/organisms/${orgId}/approvals?status=pending`, { headers: auth(alice.token) });
    return ((r.body?.data?.approvals ?? []) as any[]).filter(a => a.action === action);
};

await test('t01 setup: alice owns an organism with a document workspace, bob is a member, alice has an agent', async () => {
    alice = await registerOwner(BASE, `apa${stamp}`);
    bob = await registerOwner(BASE, `apb${stamp}`);
    const o = await json('/v1/organisms', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ name: `Policy ${stamp}`, type: 'project', join_policy: 'open', visibility: 'private' }) });
    assert(o.status === 201, `organism ${o.status} ${JSON.stringify(o.body.error ?? '')}`);
    orgId = o.body.data.organism?.id ?? o.body.data.id;
    const w = await json(`/v1/organisms/${orgId}/workspaces`, { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ name: 'Notes', manifest: notesManifest }) });
    assert(w.status === 201, `workspace ${w.status} ${JSON.stringify(w.body.error ?? '')}`);
    wsId = w.body.data.ws;
    const join = await json(`/v1/organisms/${orgId}/join`, { method: 'POST', headers: auth(bob.token), body: '{}' });
    assert(join.status < 300, `bob joins ${join.status} ${JSON.stringify(join.body.error ?? '')}`);
    agent = await makeAgent(BASE, alice, ['organism:read', 'organism:write', 'memory:read', 'memory:write', 'memory:delete']);
    ai = await openSession(BASE, agent.token, 'agent-policy');
});

await test('t02 with no rules anywhere, an agent writes a draft at once and the read names no AI rules', async () => {
    const r = await write(`free-${stamp}`);
    assert(!r.isError, `write: ${r.text.slice(0, 300)}`);
    const read = await callTool(ai, 'aimeat_workspace_read', { organism_id: orgId, ws: wsId });
    assert(!read.isError && read.data.agent_policy === undefined, `no agent_policy: ${read.text.slice(0, 200)}`);
});

await test('t03 alice sets the workspace to L1 with a rule; the agent reads the rule and which acts wait', async () => {
    const set = await json(`/v1/organisms/${orgId}/workspace?ws=${wsId}`, { method: 'PUT', headers: auth(alice.token), body: JSON.stringify({ agent_policy: { level: 'L1', rules: ['Write every name as it is in the contract.'] } }) });
    assert(set.status === 200, `set ${set.status} ${JSON.stringify(set.body.error ?? '')}`);
    const read = await callTool(ai, 'aimeat_workspace_read', { organism_id: orgId, ws: wsId });
    const p = read.data?.agent_policy;
    assert(p?.level === 'L1' && p.asks_first.includes('write') && p.rules.some((r: any) => r.source === 'workspace' && /contract/.test(r.text)), `agent_policy: ${JSON.stringify(p)}`);
});

let approvalId = '';
await test('t04 at L1 the agent\'s draft write waits: one approval, nothing written, alice sees it in what waits', async () => {
    const first = await write(`held-${stamp}`);
    assert(first.isError && first.text.startsWith('AGENT_APPROVAL_REQUIRED'), `first: ${first.text.slice(0, 300)}`);
    const again = await write(`held-${stamp}`);
    assert(again.isError && again.text.startsWith('AGENT_APPROVAL_REQUIRED'), 'asked again');
    const filed = await pending('agent-policy:write');
    assert(filed.length === 1, `one approval: ${JSON.stringify(filed)}`);
    approvalId = filed[0].id;
    assert(filed[0].actor === agent.gaii, `the actor is the agent: ${filed[0].actor}`);
    const read = await json(`/v1/organisms/${orgId}/workspace?ws=${wsId}`, { headers: auth(alice.token) });
    assert(!JSON.stringify(read.body).includes(`held-${stamp}`), 'nothing was written');
    const waiting = await json('/v1/organisms/waiting', { headers: auth(alice.token) });
    assert(waiting.status === 200 && JSON.stringify(waiting.body).includes(orgId), `alice sees it waiting: ${JSON.stringify(waiting.body).slice(0, 300)}`);
});

await test('t05 bob, the agent and an edit are refused; alice approves and the same call then runs', async () => {
    const byBob = await json(`/v1/organisms/${orgId}/approvals/${approvalId}`, { method: 'POST', headers: auth(bob.token), body: JSON.stringify({ decision: 'approve' }) });
    assert(byBob.status === 403, `another member: ${byBob.status}`);
    const byAgent = await json(`/v1/organisms/${orgId}/approvals/${approvalId}`, { method: 'POST', headers: auth(agent.token), body: JSON.stringify({ decision: 'approve' }) });
    assert(byAgent.status === 403, `the agent itself: ${byAgent.status}`);
    const edit = await json(`/v1/organisms/${orgId}/approvals/${approvalId}`, { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ decision: 'edit', editedArguments: {} }) });
    assert(edit.status === 400, `edit: ${edit.status}`);
    const ok = await json(`/v1/organisms/${orgId}/approvals/${approvalId}`, { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ decision: 'approve' }) });
    assert(ok.status === 200, `alice approves ${ok.status} ${JSON.stringify(ok.body.error ?? '')}`);
    const run = await write(`held-${stamp}`);
    assert(!run.isError, `after approval: ${run.text.slice(0, 300)}`);
    const other = await write(`other-${stamp}`);
    assert(other.isError && other.text.startsWith('AGENT_APPROVAL_REQUIRED'), 'a different write needs its own approval');
});

await test('t06 an approval of the policy is not filed by hand', async () => {
    const forged = await json(`/v1/organisms/${orgId}/approvals`, { method: 'POST', headers: auth(agent.token), body: JSON.stringify({ action: 'agent-policy:write', arguments: { fingerprint: 'x' } }) });
    assert(forged.status === 400, `filed by hand: ${forged.status}`);
});

await test('t07 a workspace never loosens its organism: organism L1, workspace L5, the write still waits', async () => {
    const org = await json(`/v1/organisms/${orgId}`, { method: 'PUT', headers: auth(alice.token), body: JSON.stringify({ agent_policy: { level: 'L1', rules: ['Answer in Finnish.'] } }) });
    assert(org.status === 200 && org.body.data.agent_policy?.agentAutonomy === 'L1', `organism ${org.status} ${JSON.stringify(org.body.error ?? org.body.data.agent_policy)}`);
    const ws = await json(`/v1/organisms/${orgId}/workspace?ws=${wsId}`, { method: 'PUT', headers: auth(alice.token), body: JSON.stringify({ agent_policy: { level: 'L5' } }) });
    assert(ws.status === 200, `workspace L5 ${ws.status}`);
    const r = await write(`loose-${stamp}`);
    assert(r.isError && r.text.startsWith('AGENT_APPROVAL_REQUIRED'), `held under the organism: ${r.text.slice(0, 200)}`);
    const read = await callTool(ai, 'aimeat_workspace_read', { organism_id: orgId, ws: wsId });
    const rules = read.data?.agent_policy?.rules ?? [];
    assert(read.data?.agent_policy?.level === 'L1' && rules.some((x: any) => x.source === 'organism') && rules.some((x: any) => x.source === 'workspace'), `merged: ${JSON.stringify(read.data?.agent_policy)}`);
    const get = await json(`/v1/organisms/${orgId}`, { headers: auth(alice.token) });
    assert(get.body.data.agent_policy_settings?.level === 'L1', `settings read: ${JSON.stringify(get.body.data.agent_policy_settings)}`);
});

await test('t08 an agent\'s change that lets AIs do more waits for a person, on the organism and the workspace', async () => {
    const orgUp = await callTool(ai, 'aimeat_organism_update', { organism_id: orgId, agent_policy: { level: 'L5' } });
    assert(orgUp.isError && orgUp.text.startsWith('AGENT_APPROVAL_REQUIRED'), `organism: ${orgUp.text.slice(0, 200)}`);
    const wsUp = await callTool(ai, 'aimeat_workspace_update', { organism_id: orgId, ws: wsId, agent_policy: { always_ask: [] } });
    assert(wsUp.isError && wsUp.text.startsWith('AGENT_APPROVAL_REQUIRED'), `workspace: ${wsUp.text.slice(0, 200)}`);
    assert((await pending('agent-policy:escalate')).length === 2, 'two escalations wait');
    const get = await json(`/v1/organisms/${orgId}`, { headers: auth(alice.token) });
    assert(get.body.data.agent_policy_settings?.level === 'L1', 'the organism kept L1');
});

await test('t09 the person in person is not held', async () => {
    const own = await json('/v1/memory', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ key: `organism.${orgId}.w.${wsId}.shared.notes.mine-${stamp}.draft`, value: { title: 'mine', markdown: 'x' } }) });
    assert(own.status === 201 || own.status === 200, `alice's own write ${own.status} ${JSON.stringify(own.body.error ?? '')}`);
    const read = await json(`/v1/memory/${encodeURIComponent(`organism.${orgId}.w.${wsId}.shared.notes.mine-${stamp}.draft`)}`, { headers: auth(alice.token) });
    assert(read.status === 200 && read.body.data?.value?.title === 'mine', `alice reads her own write: ${read.status} ${JSON.stringify(read.body.data?.value ?? read.body.error)}`);
});

await test('t10 the node\'s floor holds where nothing else is set, and only tightens', async () => {
    const operator = await setupOperator(BASE, ADMIN_PW, `apop${stamp}`);
    const o = await json('/v1/organisms', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ name: `Plain ${stamp}`, type: 'project', join_policy: 'invite', visibility: 'private' }) });
    const plainOrg = o.body.data.organism?.id ?? o.body.data.id;
    const w = await json(`/v1/organisms/${plainOrg}/workspaces`, { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ name: 'Notes', manifest: notesManifest }) });
    const plainWs = w.body.data.ws;
    const on = await json('/v1/admin/config', { method: 'PUT', headers: auth(operator.token), body: JSON.stringify({ changes: [{ path: 'agents.policy_level', value: 'L1' }] }) });
    assert(on.status === 200, `floor on ${on.status} ${JSON.stringify(on.body.error ?? '')}`);
    try {
        const r = await callTool(ai, 'aimeat_workspace_write', { organism_id: plainOrg, ws: plainWs, space: 'notes', id: `floor-${stamp}`, value: { title: 't', markdown: 'x' } });
        assert(r.isError && r.text.startsWith('AGENT_APPROVAL_REQUIRED'), `held by the node: ${r.text.slice(0, 200)}`);
    } finally {
        const off = await json('/v1/admin/config', { method: 'PUT', headers: auth(operator.token), body: JSON.stringify({ changes: [{ path: 'agents.policy_level', value: '' }] }) });
        assert(off.status === 200, `floor off ${off.status}`);
    }
    const after = await callTool(ai, 'aimeat_workspace_write', { organism_id: plainOrg, ws: plainWs, space: 'notes', id: `free2-${stamp}`, value: { title: 't', markdown: 'x' } });
    assert(!after.isError, `without the floor: ${after.text.slice(0, 200)}`);
});

await test('t11 L5 still asks before a delete; with every always-ask box off nothing waits', async () => {
    const o = await json('/v1/organisms', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ name: `Free ${stamp}`, type: 'project', join_policy: 'invite', visibility: 'private' }) });
    const freeOrg = o.body.data.organism?.id ?? o.body.data.id;
    const w = await json(`/v1/organisms/${freeOrg}/workspaces`, { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ name: 'Notes', manifest: notesManifest }) });
    const freeWs = w.body.data.ws;
    const l5 = await json(`/v1/organisms/${freeOrg}`, { method: 'PUT', headers: auth(alice.token), body: JSON.stringify({ agent_policy: { level: 'L5' } }) });
    assert(l5.status === 200, `L5 ${l5.status} ${JSON.stringify(l5.body.error ?? '')}`);
    const on = (await json(`/v1/organisms/${freeOrg}`, { headers: auth(alice.token) })).body.data.agent_policy_settings;
    assert(['delete', 'send', 'pay'].every(a => on?.ask_acts?.[a]?.on === true) && on?.ask_acts?.structure?.on === false, `deleting, sending and paying on by default, structure off: ${JSON.stringify(on)}`);
    const where = { organism_id: freeOrg, ws: freeWs };
    const wr = await callTool(ai, 'aimeat_workspace_write', { ...where, space: 'notes', id: `gone-${stamp}`, value: { title: 't', markdown: 'x' } });
    assert(!wr.isError, `L5 write: ${wr.text.slice(0, 200)}`);
    const pub = await callTool(ai, 'aimeat_workspace_publish', { ...where, namespace: 'shared.notes', id: `gone-${stamp}` });
    assert(!pub.isError, `L5 publish: ${pub.text.slice(0, 200)}`);
    const held = await callTool(ai, 'aimeat_workspace_object_delete', { ...where, namespace: 'shared.notes', id: `gone-${stamp}` });
    assert(held.isError && held.text.startsWith('AGENT_APPROVAL_REQUIRED'), `L5 with the default list holds a delete: ${held.text.slice(0, 200)}`);
    const free = await json(`/v1/organisms/${freeOrg}`, { method: 'PUT', headers: auth(alice.token), body: JSON.stringify({ agent_policy: { always_ask: [] } }) });
    assert(free.status === 200, `boxes off ${free.status} ${JSON.stringify(free.body.error ?? '')}`);
    const off = (await json(`/v1/organisms/${freeOrg}`, { headers: auth(alice.token) })).body.data.agent_policy_settings;
    assert(['structure', 'delete', 'send', 'pay'].every(a => off?.ask_acts?.[a]?.on === false) && off.always_ask?.length === 0, `every box off: ${JSON.stringify(off)}`);
    const read = await callTool(ai, 'aimeat_workspace_read', where);
    assert(read.data?.agent_policy?.asks_first?.length === 0, `nothing asks first: ${JSON.stringify(read.data?.agent_policy)}`);
    const del = await callTool(ai, 'aimeat_workspace_object_delete', { ...where, namespace: 'shared.notes', id: `gone-${stamp}` });
    assert(!del.isError, `the delete runs: ${del.text.slice(0, 200)}`);
});

let held: { org: string; where: { organism_id: string; ws: string }; live: string } | null = null;

await test('t12 at L1 an act that cannot happen is answered and files no approval; a real publish still waits', async () => {
    const o = await json('/v1/organisms', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ name: `Held ${stamp}`, type: 'project', join_policy: 'invite', visibility: 'private' }) });
    const heldOrg = o.body.data.organism?.id ?? o.body.data.id;
    const manifest = { ...notesManifest, objectTypes: [...notesManifest.objectTypes, { name: 'inbound', schemaRef: 'schema:inbound@1', namespace: 'shared.inbound', backing: 'rows', writeRole: 'member' }] };
    const w = await json(`/v1/organisms/${heldOrg}/workspaces`, { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ name: 'Notes', manifest }) });
    assert(w.status === 201, `workspace ${w.status} ${JSON.stringify(w.body.error ?? '')}`);
    const heldWs = w.body.data.ws;
    const l1 = await json(`/v1/organisms/${heldOrg}`, { method: 'PUT', headers: auth(alice.token), body: JSON.stringify({ agent_policy: { level: 'L1' } }) });
    assert(l1.status === 200, `L1 ${l1.status} ${JSON.stringify(l1.body.error ?? '')}`);
    const purger = await makeAgent(BASE, alice, ['organism:read', 'organism:write', 'memory:read', 'memory:write', 'memory:delete', 'memory:purge']);
    const where = { organism_id: heldOrg, ws: heldWs };
    const root = `organism.${heldOrg}.w.${heldWs}.shared.notes`;
    const filed = async () => ((await json(`/v1/organisms/${heldOrg}/approvals?status=pending`, { headers: auth(alice.token) })).body?.data?.approvals ?? []) as any[];
    const missing = `none-${stamp}`, done = `done-${stamp}`, live = `live-${stamp}`;
    // Alice, in person and not held, publishes one record (no draft left) and leaves one draft open.
    for (const id of [done, live]) {
        const d = await json('/v1/memory', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ key: `${root}.${id}.draft`, value: { title: id, markdown: 'x' } }) });
        assert(d.status === 201 || d.status === 200, `alice drafts ${id}: ${d.status} ${JSON.stringify(d.body.error ?? '')}`);
    }
    const pubDone = await json(`/v1/organisms/${heldOrg}/publish`, { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ ws: heldWs, namespace: 'shared.notes', id: done }) });
    assert(pubDone.status === 200, `alice publishes ${pubDone.status} ${JSON.stringify(pubDone.body.error ?? '')}`);

    // Publish with no draft: a record that never was, and one already published. MCP, REST, batch.
    for (const id of [missing, done]) {
        const r = await callTool(ai, 'aimeat_workspace_publish', { ...where, namespace: 'shared.notes', id });
        assert(r.isError && onSurface({ mcp: /No draft at/, cli: /^NOT_FOUND: No draft to publish at/ }).test(r.text), `MCP publish of ${id}: ${r.text.slice(0, 200)}`);
        const rest = await json(`/v1/organisms/${heldOrg}/publish`, { method: 'POST', headers: auth(agent.token), body: JSON.stringify({ ws: heldWs, namespace: 'shared.notes', id }) });
        assert(rest.status === 404, `REST publish of ${id}: ${rest.status} ${JSON.stringify(rest.body.error ?? '')}`);
    }
    const batch = await json(`/v1/organisms/${heldOrg}/workspace/records/publish`, { method: 'POST', headers: auth(agent.token), body: JSON.stringify({ ws: heldWs, namespace: 'shared.notes', instances: [missing, done] }) });
    assert(batch.status === 200 && batch.body.data.published === 0 && (batch.body.data.results as any[]).every(x => x.code === 'NO_DRAFT'), `batch publish: ${batch.status} ${JSON.stringify(batch.body.data ?? batch.body.error)}`);
    // Reopen that cannot happen: nothing published, and a draft already open.
    const reNone = await callTool(ai, 'aimeat_workspace_revert_to_draft', { ...where, namespace: 'shared.notes', id: missing });
    assert(reNone.isError && /No published record/.test(reNone.text), `reopen of nothing: ${reNone.text.slice(0, 200)}`);
    const reOpen = await json(`/v1/organisms/${heldOrg}/revert`, { method: 'POST', headers: auth(agent.token), body: JSON.stringify({ ws: heldWs, namespace: 'shared.notes', id: live }) });
    assert(reOpen.status === 404 || reOpen.status === 409, `reopen over an open draft: ${reOpen.status} ${JSON.stringify(reOpen.body.error ?? '')}`);
    // Delete of nothing: the object, a batch, a memory key, a row, and rows by age in an empty space.
    const objDel = await callTool(ai, 'aimeat_workspace_object_delete', { ...where, namespace: 'shared.notes', id: missing });
    assert(objDel.isError && /Nothing to delete/.test(objDel.text), `object delete: ${objDel.text.slice(0, 200)}`);
    const batchDel = await json(`/v1/organisms/${heldOrg}/workspace/records/delete`, { method: 'POST', headers: auth(agent.token), body: JSON.stringify({ ws: heldWs, namespace: 'shared.notes', ids: [missing] }) });
    assert(batchDel.status === 200 && batchDel.body.data.deleted.length === 0, `batch delete: ${batchDel.status} ${JSON.stringify(batchDel.body.data ?? batchDel.body.error)}`);
    const memDel = await json(`/v1/memory/${encodeURIComponent(`${root}.${missing}.latest`)}`, { method: 'DELETE', headers: auth(agent.token) });
    assert(memDel.status === 404, `memory delete: ${memDel.status} ${JSON.stringify(memDel.body.error ?? '')}`);
    const rowDel = await json(`/v1/organisms/${heldOrg}/workspace/rows/inbound/${missing}?ws=${heldWs}`, { method: 'DELETE', headers: auth(purger.token) });
    assert(rowDel.status === 404, `row delete: ${rowDel.status} ${JSON.stringify(rowDel.body.error ?? '')}`);
    const ageDel = await json(`/v1/organisms/${heldOrg}/workspace/rows/inbound?ws=${heldWs}&before=${encodeURIComponent(new Date().toISOString())}`, { method: 'DELETE', headers: auth(purger.token) });
    assert(ageDel.status === 200 && ageDel.body.data.removed === 0, `rows by age: ${ageDel.status} ${JSON.stringify(ageDel.body.data ?? ageDel.body.error)}`);

    const none = await filed();
    assert(none.length === 0, `no approval was filed: ${JSON.stringify(none.map(a => `${a.action} ${a.prompt}`))}`);
    // The designed use: a publish of a real draft still waits for alice.
    const real = await callTool(ai, 'aimeat_workspace_publish', { ...where, namespace: 'shared.notes', id: live });
    assert(real.isError && real.text.startsWith('AGENT_APPROVAL_REQUIRED'), `a real publish waits: ${real.text.slice(0, 200)}`);
    const one = await filed();
    assert(one.length === 1 && one[0].action === 'agent-policy:publish', `one approval for the real publish: ${JSON.stringify(one.map(a => a.action))}`);
    held = { org: heldOrg, where, live };
});

// The contract declared level and the ai-keys gate nullable with an enum that left null out, so the
// request check answered 400 VALIDATION_ERROR to the null that removes them. The workspace route is
// checked against the contract (PUT /v1/organisms/{id} is listed as exempt in data/openapi-body-modes.ts),
// so against the pre-fix contract this test fails at the workspace PUT with 400.
await test('t13 alice removes a workspace level with null over REST, and the held publish then runs at once', async () => {
    assert(held, 't12 did not set up the held organism');
    const wsPath = `/v1/organisms/${held.org}/workspace?ws=${held.where.ws}`;
    const orgOff = await json(`/v1/organisms/${held.org}`, { method: 'PUT', headers: auth(alice.token), body: JSON.stringify({ agent_policy: { level: null, always_ask: null } }) });
    assert(orgOff.status === 200, `organism level null: ${orgOff.status} ${JSON.stringify(orgOff.body.error ?? '')}`);
    const wsL1 = await json(wsPath, { method: 'PUT', headers: auth(alice.token), body: JSON.stringify({ agent_policy: { level: 'L1' } }) });
    assert(wsL1.status === 200, `workspace L1: ${wsL1.status} ${JSON.stringify(wsL1.body.error ?? '')}`);
    const waits = await callTool(ai, 'aimeat_workspace_publish', { ...held.where, namespace: 'shared.notes', id: held.live });
    assert(waits.isError && waits.text.startsWith('AGENT_APPROVAL_REQUIRED'), `the workspace level holds the publish: ${waits.text.slice(0, 200)}`);

    const off = await json(wsPath, { method: 'PUT', headers: auth(alice.token), body: JSON.stringify({ agent_policy: { level: null, always_ask: null } }) });
    assert(off.status === 200, `workspace level null: ${off.status} ${JSON.stringify(off.body.error ?? '')}`);
    const read = await json(wsPath, { headers: auth(alice.token) });
    assert(read.body.data?.manifest?.policy?.agentAutonomy === undefined, `level removed: ${JSON.stringify(read.body.data?.manifest?.policy)}`);
    const pub = await callTool(ai, 'aimeat_workspace_publish', { ...held.where, namespace: 'shared.notes', id: held.live });
    assert(!pub.isError, `the publish runs with no level: ${pub.text.slice(0, 200)}`);
});

// C1 (portion 7 coherence review): a row append and a row restore asked the agent policy before the
// row checks and the revision lookup, so an agent's write that could only be refused filed an approval.
await test('t14 at L1 a row append or restore that cannot happen is answered and files no approval; a real append still waits', async () => {
    const o = await json('/v1/organisms', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ name: `Rows held ${stamp}`, type: 'project', join_policy: 'invite', visibility: 'private' }) });
    const org = o.body.data.organism?.id ?? o.body.data.id;
    const manifest = { ...notesManifest, objectTypes: [{ name: 'inbound', schemaRef: 'schema:inbound@1', namespace: 'shared.inbound', backing: 'rows', writeRole: 'member' }] };
    const w = await json(`/v1/organisms/${org}/workspaces`, { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ name: 'Inbound', manifest }) });
    assert(w.status === 201, `workspace ${w.status} ${JSON.stringify(w.body.error ?? '')}`);
    const ws = w.body.data.ws;
    const l1 = await json(`/v1/organisms/${org}`, { method: 'PUT', headers: auth(alice.token), body: JSON.stringify({ agent_policy: { level: 'L1' } }) });
    assert(l1.status === 200, `L1 ${l1.status} ${JSON.stringify(l1.body.error ?? '')}`);
    const purger = await makeAgent(BASE, alice, ['organism:read', 'organism:write', 'memory:read', 'memory:write', 'memory:purge']);
    const rows = `/v1/organisms/${org}/workspace/rows/inbound?ws=${ws}`;
    const seeded = await json(rows, { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ row_id: 'r-1', body: { msg: 'by alice' } }) });
    assert(seeded.status === 200, `alice appends in person: ${seeded.status} ${JSON.stringify(seeded.body.error ?? '')}`);
    const filed = async () => ((await json(`/v1/organisms/${org}/approvals?status=pending`, { headers: auth(alice.token) })).body?.data?.approvals ?? []) as any[];

    const bad = await json(rows, { method: 'POST', headers: auth(purger.token), body: JSON.stringify({ rows: [{ row_id: 'r-2', body: 'not an object' }] }) });
    assert(bad.status === 400 && bad.body.error?.code === 'INVALID_ROW', `a malformed row: ${bad.status} ${JSON.stringify(bad.body.error ?? '')}`);
    const restore = await json(`/v1/organisms/${org}/workspace/rows/inbound/r-1/revisions/none-${stamp}/restore?ws=${ws}`, { method: 'POST', headers: auth(purger.token), body: '{}' });
    assert(restore.status === 404 && restore.body.error?.code === 'NOT_FOUND', `a restore of a missing revision: ${restore.status} ${JSON.stringify(restore.body.error ?? '')}`);
    const none = await filed();
    assert(none.length === 0, `no approval was filed: ${JSON.stringify(none.map(a => `${a.action} ${a.prompt}`))}`);

    // The designed use: an append that can happen still waits for alice.
    const real = await json(rows, { method: 'POST', headers: auth(purger.token), body: JSON.stringify({ row_id: 'r-3', body: { msg: 'by the agent' } }) });
    assert(real.body.error?.code === 'AGENT_APPROVAL_REQUIRED', `a real append waits: ${real.status} ${JSON.stringify(real.body.error ?? real.body.data)}`);
    const one = await filed();
    assert(one.length === 1 && one[0].action === 'agent-policy:write', `one approval for the real append: ${JSON.stringify(one.map(a => a.action))}`);
});

// Structure waits only where a person turned that rule on (Jouni, 2026-12-24). The project shape used to
// bring the rule with it, and any level brought it through the default list: on the source before that
// change t15 stops at its first schema change, and t16 at the first call with `schemas` alone.
const goalSchema = (extra: string) => ({ type: 'object', properties: { title: { type: 'string' }, [extra]: { type: 'string' } }, additionalProperties: true });
let project: { org: string; ws: string } | null = null;

await test('t15 in a project made from the shape an agent changes the fields and adds a space at once, with a level set too', async () => {
    const o = await json('/v1/organisms', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ name: `Project ${stamp}`, shape: 'project', visibility: 'private' }) });
    assert(o.status === 201, `organism ${o.status} ${JSON.stringify(o.body.error ?? '')}`);
    const org = o.body.data.organism?.id ?? o.body.data.id;
    const list = await callTool(ai, 'aimeat_workspace_list', { organism_id: org });
    const ws = (list.data?.workspaces ?? [])[0]?.id;
    assert(ws, `the shape's workspace: ${list.text.slice(0, 300)}`);
    const where = { organism_id: org, ws };
    const settings = (await json(`/v1/organisms/${org}/workspace?ws=${ws}`, { headers: auth(alice.token) })).body.data;
    assert(settings?.manifest?.policy === undefined, `the shape sets no AI rules: ${JSON.stringify(settings?.manifest?.policy)}`);
    const fields = await callTool(ai, 'aimeat_workspace_update', { ...where, schemas: { 'meta.goals': goalSchema('owner_note') } });
    assert(!fields.isError, `fields with no rules: ${fields.text.slice(0, 300)}`);
    const l3 = await json(`/v1/organisms/${org}/workspace?ws=${ws}`, { method: 'PUT', headers: auth(alice.token), body: JSON.stringify({ agent_policy: { level: 'L3' } }) });
    assert(l3.status === 200, `L3 ${l3.status} ${JSON.stringify(l3.body.error ?? '')}`);
    const again = await callTool(ai, 'aimeat_workspace_update', { ...where, schemas: { 'meta.goals': goalSchema('deadline') }, add_spaces: [{ name: 'risks', namespace: 'shared.risks', mode: 'records' }] });
    assert(!again.isError, `fields and a space at L3: ${again.text.slice(0, 300)}`);
    const read = await callTool(ai, 'aimeat_workspace_read', where);
    assert(read.data?.schemas?.['meta.goals']?.properties?.deadline && JSON.stringify(read.data).includes('shared.risks'), `both are there: ${JSON.stringify(read.data?.schemas?.['meta.goals'])}`);
    const waiting = (await json(`/v1/organisms/${org}/approvals?status=pending`, { headers: auth(alice.token) })).body?.data?.approvals ?? [];
    assert(waiting.length === 0, `nothing waits: ${JSON.stringify(waiting.map((a: any) => a.action))}`);
    project = { org, ws };
});

await test('t16 with the structure rule on, every way to change the fields or add a space waits; the approved change runs once', async () => {
    assert(project, 't15 did not make the project');
    const { org, ws } = project;
    const where = { organism_id: org, ws };
    const on = await json(`/v1/organisms/${org}/workspace?ws=${ws}`, { method: 'PUT', headers: auth(alice.token), body: JSON.stringify({ agent_policy: { level: 'L5', always_ask: ['structure'] } }) });
    assert(on.status === 200, `rule on ${on.status} ${JSON.stringify(on.body.error ?? '')}`);
    const waits = async () => ((await json(`/v1/organisms/${org}/approvals?status=pending`, { headers: auth(alice.token) })).body?.data?.approvals ?? []) as any[];
    const schemas = { 'meta.goals': goalSchema('budget') };
    const update = () => callTool(ai, 'aimeat_workspace_update', { ...where, schemas });

    const byUpdate = await update();
    assert(byUpdate.isError && byUpdate.text.startsWith('AGENT_APPROVAL_REQUIRED'), `schemas alone: ${byUpdate.text.slice(0, 300)}`);
    const first = await waits();
    assert(first.length === 1 && first[0].action === 'agent-policy:structure', `one approval: ${JSON.stringify(first.map(a => a.action))}`);
    const changed = first[0].context?.change?.spaces?.changed;
    assert(Array.isArray(changed) && changed.length === 1, `it names the space whose fields change: ${JSON.stringify(first[0].context)}`);

    const space = { ...where, spaces: [{ name: 'log', namespace: 'shared.log', mode: 'records' }] };
    const byAdd = await callTool(ai, 'aimeat_workspace_space_add', space);
    assert(byAdd.isError && byAdd.text.startsWith('AGENT_APPROVAL_REQUIRED'), `a space added: ${byAdd.text.slice(0, 300)}`);
    const lockKey = encodeURIComponent(`organism.${org}.w.${ws}.shared.risks`);
    const lock = await json(`/v1/memory/${lockKey}/schema`, { method: 'PUT', headers: auth(agent.token), body: JSON.stringify({ schema: goalSchema('x'), apply_to: 'exact' }) });
    assert(lock.status === 403 && lock.body.error?.code === 'AGENT_APPROVAL_REQUIRED', `a lock over the memory route: ${lock.status} ${JSON.stringify(lock.body.error ?? lock.body.data)}`);

    const before = await callTool(ai, 'aimeat_workspace_read', where);
    assert(!before.data?.schemas?.['meta.goals']?.properties?.budget && !JSON.stringify(before.data).includes('shared.log'), 'nothing was changed');

    const spaceApproval = (await waits()).find(a => a.context?.change?.spaces?.added?.includes('log'));
    assert(spaceApproval, `the new space's approval names it: ${JSON.stringify((await waits()).map(a => a.context?.change))}`);
    for (const id of [first[0].id, spaceApproval.id]) {
        const ok = await json(`/v1/organisms/${org}/approvals/${id}`, { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ decision: 'approve' }) });
        assert(ok.status === 200, `alice approves ${ok.status} ${JSON.stringify(ok.body.error ?? '')}`);
    }
    const run = await update();
    assert(!run.isError, `after the approval: ${run.text.slice(0, 300)}`);
    const added = await callTool(ai, 'aimeat_workspace_space_add', space);
    assert(!added.isError, `the space after the approval: ${added.text.slice(0, 300)}`);
    const after = await callTool(ai, 'aimeat_workspace_read', where);
    assert(after.data?.schemas?.['meta.goals']?.properties?.budget && JSON.stringify(after.data).includes('shared.log'), 'both changes are there');
    const same = await update();
    assert(!same.isError, `the same schema again changes nothing and does not wait: ${same.text.slice(0, 200)}`);
    const other = await callTool(ai, 'aimeat_workspace_update', { ...where, schemas: { 'meta.goals': goalSchema('other') } });
    assert(other.isError && other.text.startsWith('AGENT_APPROVAL_REQUIRED'), 'another change needs its own approval');
    const still = await callTool(ai, 'aimeat_workspace_read', where);
    const fields = still.data?.schemas?.['meta.goals']?.properties;
    assert(fields?.budget && !fields.other, `the refused change is not there: ${JSON.stringify(fields)}`);
});

await test('t17 a lock whose pattern reaches a workspace with the rule waits too, and an approval holds the lock\'s mode', async () => {
    assert(project, 't15 did not make the project');
    const { org, ws } = project;
    const lock = (pattern: string, schema_mode: string, who = agent.token, method = 'PUT') => json(`/v1/memory/${encodeURIComponent(pattern)}/schema`, {
        method, headers: auth(who), ...(method === 'PUT' ? { body: JSON.stringify({ schema: goalSchema('forced'), apply_to: 'prefix', schema_mode }) } : {}),
    });
    const governs = async () => (await json(`/v1/memory/${encodeURIComponent(`organism.${org}.w.${ws}.shared.locked.r1`)}/schema`, { headers: auth(alice.token) })).body?.data;
    for (const pattern of [`organism.${org}.w.*.shared.locked.*`, `organism.${org}.w`, `organism.${org}.w.**`]) {
        const wide = await lock(pattern, 'strict');
        assert(wide.status === 403 && wide.body.error?.code === 'AGENT_APPROVAL_REQUIRED', `${pattern}: ${wide.status} ${JSON.stringify(wide.body.error ?? wide.body.data)}`);
    }
    assert(!JSON.stringify(await governs() ?? null).includes('forced'), `no lock was set: ${JSON.stringify(await governs())}`);

    const one = `organism.${org}.w.${ws}.shared.locked`;
    const asked = await lock(one, 'open');
    assert(asked.status === 403, `the open lock waits: ${asked.status}`);
    const waiting = ((await json(`/v1/organisms/${org}/approvals?status=pending`, { headers: auth(alice.token) })).body?.data?.approvals ?? []) as any[];
    const mine = waiting.find(a => a.id === asked.body.error?.details?.approval_id) ?? waiting.find(a => JSON.stringify(a).includes('allows other fields too'));
    assert(mine, `the approval says what the lock does: ${JSON.stringify(waiting.map(a => a.context ?? a.summary))}`);
    const ok = await json(`/v1/organisms/${org}/approvals/${mine.id}`, { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ decision: 'approve' }) });
    assert(ok.status === 200, `alice approves ${ok.status} ${JSON.stringify(ok.body.error ?? '')}`);
    const stricter = await lock(one, 'strict');
    assert(stricter.status === 403 && stricter.body.error?.code === 'AGENT_APPROVAL_REQUIRED', `another mode asks again: ${stricter.status} ${JSON.stringify(stricter.body.error ?? stricter.body.data)}`);
    const run = await lock(one, 'open');
    assert(run.status === 200 && run.body.data?.schema_mode === 'open', `the approved lock is set: ${run.status} ${JSON.stringify(run.body.error ?? '')}`);

    // The person herself, and a workspace nobody made a rule for, are not asked.
    const other = await callTool(ai, 'aimeat_workspace_create', { organism_id: org, name: 'No rule here', manifest: notesManifest });
    const otherWs = other.data?.ws ?? other.data?.id ?? other.data?.workspace?.id;
    assert(!other.isError && otherWs, `a second workspace: ${other.text.slice(0, 300)}`);
    const free = await lock(`organism.${org}.w.${otherWs}.shared.locked`, 'strict');
    assert(free.status === 200, `no rule, no question: ${free.status} ${JSON.stringify(free.body.error ?? '')}`);
});

finish();

/**
 * @file e2e-organism-delete-tools.ts
 * @description aimeat_organism_delete and aimeat_workspace_delete on the three surfaces: the node MCP,
 *   the CLI dispatch handler run as itself (what the connector MCP and /local/call run), and the REST
 *   routes behind both (DELETE /v1/organisms/:id, DELETE /v1/organisms/:id/workspace?ws=). One
 *   implementation, operations/delete-op.ts of services/organism and services/workspace.
 *
 *   Each delete is read back as the readers who need it: the owner and a member no longer list the
 *   workspace or read its record, or no longer read the organism, while the organism and its other
 *   workspaces stay after a workspace delete. Each refusal (another owner's agent, a member who is not
 *   an admin, the owner's agent without memory:purge, a call without `ws`) is followed by a read that
 *   shows the workspace or the organism is still there. On a team whose approval gate is on, an AI's
 *   delete waits for a lead, and after the approval the same call runs.
 *
 *   Not covered here: the KYC_RECORDS_RETAINED refusal, which needs customer due diligence records a
 *   test node does not hold.
 * @version-history
 *   2026-12-25 — It runs in the CLI surface lane too: an answer the two surfaces give in two forms is held to its own.
 *   v1.0.1 — 2026-12-15 — The shared harness (helpers/harness.ts); the deleted workspace's index is 404 or
 *     a 200 without a manifest, never another status; the MCP organism delete is read back inline.
 *   v1.0.0 — 2026-12-15 — Initial (wish-alusta-salasanat-sis-lt-riskiin-arkistolaskuri-ja-organismin, item 3).
 */
// Run: cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=organism-delete-tools

import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, toolNames, mcpRpc, type McpSession } from './helpers/mcp-session.js';
import { ON_CLI } from './helpers/surface.js';
import { CONNECT_CLI_TOOLS } from '../src/cli/connect/tool-call.js';
import { AimeatClient } from '../src/tool-dispatch/api-client.js';
import { BASE, test, assert, finish } from './helpers/harness.js';

async function json(path: string, token: string, opts: RequestInit = {}) {
    const res = await fetch(`${BASE}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...opts.headers } });
    const ct = res.headers.get('content-type') ?? '';
    const body = ct.includes('json') ? await res.json() as any : { _raw: await res.text() };
    return { status: res.status, body };
}

console.log('\n=== AIMEAT Organism and Workspace Delete Tools E2E ===\n');

const FULL = ['organism:read', 'organism:write', 'memory:read', 'memory:write', 'memory:purge'];
const NO_PURGE = ['organism:read', 'organism:write', 'memory:read', 'memory:write', 'memory:delete'];

let alice!: RegisteredOwner;   // the organisms' owner
let bob!: RegisteredOwner;     // another owner, not a member
let carol!: RegisteredOwner;   // a member of alice's organisms, not an admin
let aliceMcp!: McpSession, aliceNoPurgeMcp!: McpSession, bobMcp!: McpSession, carolMcp!: McpSession;
let aliceAgentTok = '', aliceNoPurgeTok = '', bobAgentTok = '', carolAgentTok = '';

/** The CLI dispatch handler of `name`, run as itself against the test node with `token`. */
async function cli(name: string, token: string, input: Record<string, unknown>): Promise<any> {
    const tool = CONNECT_CLI_TOOLS.find((t) => t.name === name);
    assert(!!tool, `${name} is not in the CLI dispatch table`);
    try {
        return await tool!.handler({ client: new AimeatClient(BASE, token), config: {} as never, agentPath: 'e2e' }, input) as any;
    } catch (err: any) {
        return { ok: false, error: { code: err?.code ?? 'THROWN', message: String(err?.message ?? err) } };
    }
}

/** A new organism of alice's that carol joins. */
async function makeOrganism(label: string): Promise<string> {
    const o = await json('/v1/organisms', alice.token, { method: 'POST', body: JSON.stringify({ name: `Delete tools ${label}`, type: 'project', visibility: 'public', join_policy: 'open' }) });
    assert(o.status === 201, `organism ${label}: ${o.status} ${JSON.stringify(o.body?.error)}`);
    const id = o.body.data.organism.id as string;
    const j = await json(`/v1/organisms/${id}/join`, carol.token, { method: 'POST', body: '{}' });
    assert(j.status === 201, `carol joins ${label}: ${j.status} ${JSON.stringify(j.body?.error)}`);
    return id;
}

/** A new workspace of alice's in `orgId` with one record; answers its id and the record's key. */
async function makeWorkspace(orgId: string, name: string): Promise<{ ws: string; key: string }> {
    const w = await json(`/v1/organisms/${orgId}/workspaces`, alice.token, {
        method: 'POST',
        body: JSON.stringify({ name, manifest: { objectTypes: [{ name: 'note', schemaRef: 'schema:note@1', namespace: 'shared.notes', backing: 'memory', writeRole: 'member', cardinality: 'many', mode: 'records' }] } }),
    });
    assert(w.status === 201, `workspace ${name}: ${w.status} ${JSON.stringify(w.body?.error)}`);
    const ws = w.body.data.ws as string;
    const key = `organism.${orgId}.w.${ws}.shared.notes.n1`;
    const r = await json('/v1/memory', alice.token, { method: 'POST', body: JSON.stringify({ key, value: { id: 'n1', title: `note in ${name}` }, visibility: 'private' }) });
    assert(r.status === 201, `record in ${name}: ${r.status} ${JSON.stringify(r.body?.error)}`);
    return { ws, key };
}

/** The workspace ids `token`'s account lists in `orgId` (GET /v1/organisms/:id/workspaces). */
async function listed(orgId: string, token: string): Promise<string[]> {
    const r = await json(`/v1/organisms/${orgId}/workspaces`, token);
    assert(r.status === 200, `workspace list ${r.status}: ${JSON.stringify(r.body?.error)}`);
    return (r.body.data.workspaces ?? []).map((w: any) => w.id);
}

/** Alice still has the workspace: listed, and its record reads. */
async function workspaceStands(orgId: string, ws: { ws: string; key: string }, after: string): Promise<void> {
    assert((await listed(orgId, alice.token)).includes(ws.ws), `alice no longer lists ${ws.ws} after ${after}`);
    const rec = await json(`/v1/memory/${encodeURIComponent(ws.key)}`, alice.token);
    assert(rec.status === 200, `alice's record went after ${after}: ${rec.status}`);
}

/** The workspace is gone for alice and for carol, and the organism with its other workspace stays. */
async function workspaceGone(orgId: string, ws: { ws: string; key: string }, other: { ws: string; key: string }): Promise<void> {
    assert(!(await listed(orgId, alice.token)).includes(ws.ws), `alice still lists ${ws.ws}`);
    assert(!(await listed(orgId, carol.token)).includes(ws.ws), `carol still lists ${ws.ws}`);
    const rec = await json(`/v1/memory/${encodeURIComponent(ws.key)}`, alice.token);
    assert(rec.status === 404, `alice still reads the deleted workspace's record: ${rec.status}`);
    const idx = await json(`/v1/organisms/${orgId}/workspace/index?ws=${ws.ws}`, alice.token);
    assert(idx.status === 404 || (idx.status === 200 && !idx.body.data?.manifest), `the deleted workspace's index still answers a manifest: ${idx.status}`);
    for (const [who, tok] of [['alice', alice.token], ['carol', carol.token]] as const) {
        const g = await json(`/v1/organisms/${orgId}`, tok);
        assert(g.status === 200, `the organism went for ${who} with the workspace: ${g.status}`);
    }
    await workspaceStands(orgId, other, 'deleting another workspace');
}

/** The organism is gone for alice and for carol, and nothing under its key root is left. */
async function organismGone(orgId: string): Promise<void> {
    for (const [who, tok] of [['alice', alice.token], ['carol', carol.token]] as const) {
        const g = await json(`/v1/organisms/${orgId}`, tok);
        assert(g.status === 404, `${who} still reads the deleted organism: ${g.status}`);
    }
    const left = await json(`/v1/memory?prefix=${encodeURIComponent(`organism.${orgId}.`)}&owner_scope=true`, alice.token);
    assert((left.body.data?.items ?? []).length === 0, `records left under the organism: ${JSON.stringify(left.body.data?.items).slice(0, 200)}`);
    const mine = await json(`/v1/organisms?member=${encodeURIComponent(carol.name)}`, carol.token);
    assert(mine.status === 200, `carol's organism list: ${mine.status}`);
    assert(!JSON.stringify(mine.body.data ?? {}).includes(orgId), 'carol still lists the deleted organism among hers');
}

let org1 = '';
let keep!: { ws: string; key: string };

await test('Setup: three owners, their agents, an organism with workspaces that carol is a member of', async () => {
    const stamp = Date.now().toString(36);
    alice = await registerOwner(BASE, `alicedt${stamp}`);
    bob = await registerOwner(BASE, `bobdt${stamp}`);
    carol = await registerOwner(BASE, `caroldt${stamp}`);
    aliceAgentTok = (await makeAgent(BASE, alice, FULL)).token;
    aliceNoPurgeTok = (await makeAgent(BASE, alice, NO_PURGE)).token;
    bobAgentTok = (await makeAgent(BASE, bob, FULL)).token;
    carolAgentTok = (await makeAgent(BASE, carol, FULL)).token;
    aliceMcp = await openSession(BASE, aliceAgentTok, 'del-alice');
    aliceNoPurgeMcp = await openSession(BASE, aliceNoPurgeTok, 'del-alice-np');
    bobMcp = await openSession(BASE, bobAgentTok, 'del-bob');
    carolMcp = await openSession(BASE, carolAgentTok, 'del-carol');
    org1 = await makeOrganism('one');
    keep = await makeWorkspace(org1, 'Keep');
});

await test('Both tools are offered to an agent holding organism:write and memory:purge, marked destructive', async () => {
    const names = await toolNames(aliceMcp);
    assert(names.includes('aimeat_organism_delete') && names.includes('aimeat_workspace_delete'), 'a tool is not offered');
    const tools: any[] = [];
    let cursor: string | undefined;
    do {
        const page = await mcpRpc(aliceMcp, 'tools/list', cursor ? { cursor } : {});
        tools.push(...(page?.result?.tools ?? []));
        cursor = page?.result?.nextCursor;
    } while (cursor);
    for (const n of ['aimeat_organism_delete', 'aimeat_workspace_delete']) {
        const t = tools.find((x) => x.name === n);
        assert(t?.annotations?.destructiveHint === true && t.annotations.readOnlyHint === false, `${n} annotations: ${JSON.stringify(t?.annotations)}`);
    }
});

// ── aimeat_workspace_delete ──

await test('Node MCP: alice\'s agent deletes a workspace; alice and carol no longer list it or read its record; the organism and the other workspace stay', async () => {
    const doomed = await makeWorkspace(org1, 'Doomed MCP');
    const r = await callTool(aliceMcp, 'aimeat_workspace_delete', { organism_id: org1, ws: doomed.ws });
    assert(!r.isError, `delete: ${r.text.slice(0, 300)}`);
    assert(r.data.deleted === true && (ON_CLI || r.data.ws === doomed.ws) && r.data.memoryKeys >= 2, `answer: ${r.text.slice(0, 300)}`);
    await workspaceGone(org1, doomed, keep);
});

await test('CLI handler: alice\'s agent deletes a workspace; read back as alice and carol', async () => {
    const doomed = await makeWorkspace(org1, 'Doomed CLI');
    const r = await cli('aimeat_workspace_delete', aliceAgentTok, { organism_id: org1, ws: doomed.ws });
    assert(r.ok === true && r.data?.deleted === true && r.data.memoryKeys >= 2, `CLI delete: ${JSON.stringify(r).slice(0, 300)}`);
    await workspaceGone(org1, doomed, keep);
});

await test('REST: alice in person deletes a workspace; read back as alice and carol', async () => {
    const doomed = await makeWorkspace(org1, 'Doomed REST');
    const r = await json(`/v1/organisms/${org1}/workspace?ws=${doomed.ws}`, alice.token, { method: 'DELETE' });
    assert(r.status === 200 && r.body.data.deleted === true, `REST delete: ${r.status} ${JSON.stringify(r.body?.error)}`);
    await workspaceGone(org1, doomed, keep);
});

await test('Refused: another owner\'s agent (node MCP and CLI) and bob in person; the workspace stays', async () => {
    const m = await callTool(bobMcp, 'aimeat_workspace_delete', { organism_id: org1, ws: keep.ws });
    assert(m.isError && /^ACCESS_DENIED/.test(m.text), `bob's agent over MCP: ${m.text.slice(0, 200)}`);
    await workspaceStands(org1, keep, 'bob\'s MCP attempt');
    const c = await cli('aimeat_workspace_delete', bobAgentTok, { organism_id: org1, ws: keep.ws });
    assert(c.ok === false && c.error?.code === 'ACCESS_DENIED', `bob's agent over CLI: ${JSON.stringify(c).slice(0, 200)}`);
    const rest = await json(`/v1/organisms/${org1}/workspace?ws=${keep.ws}`, bob.token, { method: 'DELETE' });
    assert(rest.status === 403, `bob in person: ${rest.status}`);
    await workspaceStands(org1, keep, 'bob\'s CLI and REST attempts');
});

await test('Refused: a member who is not an admin (her agent on MCP and CLI, and in person); the workspace stays', async () => {
    const m = await callTool(carolMcp, 'aimeat_workspace_delete', { organism_id: org1, ws: keep.ws });
    assert(m.isError && /^ACCESS_DENIED/.test(m.text), `carol's agent over MCP: ${m.text.slice(0, 200)}`);
    const c = await cli('aimeat_workspace_delete', carolAgentTok, { organism_id: org1, ws: keep.ws });
    assert(c.ok === false && c.error?.code === 'ACCESS_DENIED', `carol's agent over CLI: ${JSON.stringify(c).slice(0, 200)}`);
    const rest = await json(`/v1/organisms/${org1}/workspace?ws=${keep.ws}`, carol.token, { method: 'DELETE' });
    assert(rest.status === 403, `carol in person: ${rest.status}`);
    await workspaceStands(org1, keep, 'carol\'s attempts');
    assert((await listed(org1, carol.token)).includes(keep.ws), 'carol no longer lists the workspace after her refused attempts');
});

await test('Refused: alice\'s agent without memory:purge (MCP and CLI) is told SCOPE_DENIED; the workspace stays', async () => {
    const m = await callTool(aliceNoPurgeMcp, 'aimeat_workspace_delete', { organism_id: org1, ws: keep.ws });
    assert(m.isError && /SCOPE_DENIED/.test(m.text), `MCP without memory:purge: ${m.text.slice(0, 200)}`);
    const c = await cli('aimeat_workspace_delete', aliceNoPurgeTok, { organism_id: org1, ws: keep.ws });
    assert(c.ok === false && c.error?.code === 'SCOPE_DENIED', `CLI without memory:purge: ${JSON.stringify(c).slice(0, 200)}`);
    await workspaceStands(org1, keep, 'the refused calls without memory:purge');
});

await test('Refused: a call without ws (MCP and CLI) wipes nothing; every workspace stays', async () => {
    const m = await callTool(aliceMcp, 'aimeat_workspace_delete', { organism_id: org1 });
    assert(m.isError, `MCP without ws was accepted: ${m.text.slice(0, 200)}`);
    const c = await cli('aimeat_workspace_delete', aliceAgentTok, { organism_id: org1 });
    assert(c.ok === false, `CLI without ws was accepted: ${JSON.stringify(c).slice(0, 200)}`);
    await workspaceStands(org1, keep, 'the calls without ws');
});

// ── aimeat_organism_delete ──

await test('Refused: another owner\'s agent and a member\'s agent (MCP and CLI); the organism stays for alice and carol', async () => {
    for (const [who, s] of [['bob', bobMcp], ['carol', carolMcp]] as const) {
        const m = await callTool(s, 'aimeat_organism_delete', { organism_id: org1 });
        assert(m.isError && /^ACCESS_DENIED/.test(m.text), `${who}'s agent over MCP: ${m.text.slice(0, 200)}`);
    }
    for (const [who, tok] of [['bob', bobAgentTok], ['carol', carolAgentTok]] as const) {
        const c = await cli('aimeat_organism_delete', tok, { organism_id: org1 });
        assert(c.ok === false && c.error?.code === 'ACCESS_DENIED', `${who}'s agent over CLI: ${JSON.stringify(c).slice(0, 200)}`);
    }
    for (const tok of [alice.token, carol.token]) {
        const g = await json(`/v1/organisms/${org1}`, tok);
        assert(g.status === 200, `the organism went after a refused delete: ${g.status}`);
    }
    await workspaceStands(org1, keep, 'the refused organism deletes');
});

await test('Refused: alice\'s agent without memory:purge (MCP and CLI); the organism stays', async () => {
    const m = await callTool(aliceNoPurgeMcp, 'aimeat_organism_delete', { organism_id: org1 });
    assert(m.isError && /SCOPE_DENIED/.test(m.text), `MCP without memory:purge: ${m.text.slice(0, 200)}`);
    const c = await cli('aimeat_organism_delete', aliceNoPurgeTok, { organism_id: org1 });
    assert(c.ok === false && c.error?.code === 'SCOPE_DENIED', `CLI without memory:purge: ${JSON.stringify(c).slice(0, 200)}`);
    const g = await json(`/v1/organisms/${org1}`, alice.token);
    assert(g.status === 200, `the organism went: ${g.status}`);
});

await test('Node MCP: alice\'s agent deletes an organism; alice and carol no longer read it, and no record under it is left', async () => {
    const org = await makeOrganism('mcp');
    await makeWorkspace(org, 'Inside MCP');
    const r = await callTool(aliceMcp, 'aimeat_organism_delete', { organism_id: org });
    assert(!r.isError && r.data.deleted === true && (ON_CLI || r.data.organism_id === org), `delete: ${r.text.slice(0, 300)}`);
    await organismGone(org);
    const back = await json(`/v1/organisms/${org}`, alice.token);
    assert(back.status === 404, `alice still reads the deleted organism: ${back.status}`);
    const again = await callTool(aliceMcp, 'aimeat_organism_delete', { organism_id: org });
    assert(again.isError && /^NOT_FOUND/.test(again.text), `a second delete: ${again.text.slice(0, 200)}`);
});

await test('CLI handler: alice\'s agent deletes an organism; read back as alice and carol', async () => {
    const org = await makeOrganism('cli');
    await makeWorkspace(org, 'Inside CLI');
    const r = await cli('aimeat_organism_delete', aliceAgentTok, { organism_id: org });
    assert(r.ok === true && r.data?.deleted === true, `CLI delete: ${JSON.stringify(r).slice(0, 300)}`);
    await organismGone(org);
});

await test('REST: alice in person deletes the organism; read back as alice and carol', async () => {
    const r = await json(`/v1/organisms/${org1}`, alice.token, { method: 'DELETE' });
    assert(r.status === 200 && r.body.data.deleted === true, `REST delete: ${r.status} ${JSON.stringify(r.body?.error)}`);
    await organismGone(org1);
});

// ── A team whose approval gate is on: an AI's delete waits for a lead (services/team-record/action-gate.ts) ──
let teamId = '', teamWs = '';

await test('Team gate: alice\'s agent\'s workspace and organism delete wait for a lead (MCP and CLI); nothing goes', async () => {
    const made = await json('/v1/teams/setup', alice.token, { method: 'POST', body: JSON.stringify({ dry_run: false, teams: [{ name: `Delete team ${Date.now().toString(36)}`, language: 'en', members: [] }] }) });
    assert(made.status === 201, `team setup ${made.status}: ${JSON.stringify(made.body?.error)}`);
    teamId = made.body.data.teams[0].organism_id;
    const st = await json(`/v1/teams/status?organism_id=${teamId}`, alice.token);
    assert(st.body.data.teams[0].approval_gate === true, `a new team has the gate on: ${JSON.stringify(st.body.data?.teams?.[0]?.approval_gate)}`);
    teamWs = st.body.data.teams[0].workspaces.shared;
    assert((await listed(teamId, alice.token)).includes(teamWs), 'the team\'s shared workspace is not listed before the delete');

    const m = await callTool(aliceMcp, 'aimeat_workspace_delete', { organism_id: teamId, ws: teamWs });
    assert(m.isError && /^TEAM_APPROVAL_REQUIRED/.test(m.text) && m.text.includes('approval_id'), `MCP: ${m.text.slice(0, 300)}`);
    const c = await cli('aimeat_workspace_delete', aliceAgentTok, { organism_id: teamId, ws: teamWs });
    assert(c.ok === false && c.error?.code === 'TEAM_APPROVAL_REQUIRED', `CLI: ${JSON.stringify(c).slice(0, 300)}`);
    const o = await callTool(aliceMcp, 'aimeat_organism_delete', { organism_id: teamId });
    assert(o.isError && /^TEAM_APPROVAL_REQUIRED/.test(o.text), `MCP organism delete: ${o.text.slice(0, 300)}`);
    assert((await listed(teamId, alice.token)).includes(teamWs), 'the team\'s workspace went while the delete waited');
    const g = await json(`/v1/organisms/${teamId}`, alice.token);
    assert(g.status === 200, `the team went while its delete waited: ${g.status}`);
});

await test('Team gate: alice approves the workspace delete, the same MCP call then runs and the workspace is gone', async () => {
    const m = await callTool(aliceMcp, 'aimeat_workspace_delete', { organism_id: teamId, ws: teamWs });
    const approvalId = /"approval_id":"([^"]+)"/.exec(m.text)?.[1];
    assert(!!approvalId, `no approval id in: ${m.text.slice(0, 300)}`);
    const dec = await json(`/v1/organisms/${teamId}/approvals/${approvalId}`, alice.token, { method: 'POST', body: JSON.stringify({ decision: 'approve' }) });
    assert(dec.status === 200, `approve ${dec.status}: ${JSON.stringify(dec.body?.error)}`);
    const run = await callTool(aliceMcp, 'aimeat_workspace_delete', { organism_id: teamId, ws: teamWs });
    assert(!run.isError && run.data.deleted === true, `after the approval: ${run.text.slice(0, 300)}`);
    assert(!(await listed(teamId, alice.token)).includes(teamWs), 'the approved delete left the workspace listed');
    const del = await json(`/v1/organisms/${teamId}`, alice.token, { method: 'DELETE' });
    assert(del.status === 200, `alice in person deletes the team (a person is not held): ${del.status} ${JSON.stringify(del.body?.error)}`);
    const gone = await json(`/v1/organisms/${teamId}`, alice.token);
    assert(gone.status === 404, `the team is still there: ${gone.status}`);
});

await test('Cleanup owners', async () => {
    for (const o of [alice, bob, carol]) {
        const d = await json(`/v1/owners/${o.name}`, o.token, { method: 'DELETE' });
        assert(d.status === 200 && d.body.data?.deleted === true, `delete ${o.name}: ${d.status} ${JSON.stringify(d.body?.error)}`);
    }
});

finish();

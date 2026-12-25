/**
 * @file test/e2e-mcp-workspace-twins.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A workspace act gives the same answer through an MCP tool and through its REST twin
 *   (security review M16, portion 15). On a node this suite boots, with the workspace-writes limit
 *   lowered to 8 a minute so the limit can be reached.
 *
 *   Designed use: a member's agent asks for access to a workspace over MCP and the workspace's creator
 *   is told, once while the request waits and again after a decision; a member's agent writes drafts
 *   on both surfaces within the limit; a contributor's generic publish, delete and reopen of a
 *   workspace workflow's record are refused with the workflow route named, as before.
 *   Failure modes: the MCP request cut no message and told nobody (F-66e36c94a7, coherence C2); the
 *   MCP twins of the workspace-writes routes did not count against that limit (coherence C4); a ws
 *   with a dot in it, or a space name in place of the namespace, moved a workflow record's key past
 *   the check of the object delete (F-f573d38502, K2). Leads shown not real: a publish through a
 *   dotted ws is refused by the undeclared-space check, and a reopen by the workspace read check,
 *   before anything is published or reopened (gates.ts:217, :361).
 *   The owner's decision on F-2c0686b4f4 (K1, 2026-12-15): a workspace and an organism restored by an
 *   agent are held by the person on both surfaces, and the trail names the agent; REST filed them
 *   under the agent before.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-mcp-workspace-twins
 * @version-history
 *   2026-12-25 — It runs in the CLI surface lane too: an answer the two surfaces give in two forms is held to its own.
 *   v1.0.0 — 2026-12-15 — Initial (security review M16, portion 15).
 *   v1.1.0 — 2026-12-16 — Tests 10 and 11 hold the decision: the person holds the restore on REST too.
 *   v1.1.1 — 2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 */
import { BASE, assert, finish, test } from './helpers/harness.js';
import { bootNode } from './helpers/boot-node.js';
import { suitePort } from './helpers/free-port.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpSession, type McpAgent } from './helpers/mcp-session.js';
import { onSurface } from './helpers/surface.js';

type Body = Record<string, any>;
const stamp = Date.now().toString(36).slice(-5);

console.log('\n=== Workspace acts: the MCP tool and its REST twin ===\n');

// The block of e2e-guess-limits: a lane runs one suite at a time (test/helpers/free-port.ts).
const PORT = suitePort(30600, BASE);
const node = await bootNode({
    port: PORT, nodeId: 'aimeat-twins-001-e2e',
    configure: (c) => {
        // The setting and its tier: the boot copies each rate-limit setting into its tier
        // (services/config/rate-limit-sync.ts), so the tier alone was put back to the default on PostgreSQL.
        (c as unknown as Record<string, unknown>).rlWorkspaceWrites = 8;
        const limits = (c.rateLimits ?? {}) as unknown as Record<string, unknown>;
        c.rateLimits = { ...limits, workspaceWrites: { windowMs: 60_000, max: 8 } } as typeof c.rateLimits;
    },
});
const N = node.baseUrl;

async function call(method: string, path: string, token?: string, body?: unknown): Promise<{ status: number; body: Body; raw: ArrayBuffer | null }> {
    const res = await fetch(`${N}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if ((res.headers.get('content-type') ?? '').includes('zip')) return { status: res.status, body: {}, raw: await res.arrayBuffer() };
    const text = await res.text();
    let parsed: Body; try { parsed = JSON.parse(text); } catch { parsed = { _raw: text }; }
    return { status: res.status, body: parsed, raw: null };
}
const short = (v: unknown): string => String(JSON.stringify(v) ?? v).slice(0, 400);

let alice: RegisteredOwner;
let bob: RegisteredOwner;
let orgId = '';
let ws = '';
const WS_NAME = `Sopimukset ${stamp}`;
const SCOPES = ['organism:read', 'organism:write', 'organism:invite', 'memory:read', 'memory:write', 'memory:delete'];

/** A new agent of bob's with its own MCP session: each limit counts per principal. */
async function bobAgent(): Promise<{ agent: McpAgent; s: McpSession }> {
    const agent = await makeAgent(N, bob, SCOPES);
    return { agent, s: await openSession(N, agent.token, 'twins') };
}

/** The access-request notices alice has for this suite's workspace. */
async function accessNotices(): Promise<Body[]> {
    const r = await call('GET', '/v1/notifications?limit=200', alice.token);
    const list: Body[] = r.body.data?.notifications ?? r.body.data?.items ?? [];
    return list.filter(n => n.type === 'workspace_access_request' && String(n.title ?? '').includes(WS_NAME));
}

/** A workspace workflow of one question, saved as a draft by `who` (PUT /v1/workflows/:id). */
async function workflowDraft(id: string, who: RegisteredOwner = bob): Promise<void> {
    const def = {
        title: { en_US: 'Approve a contract' }, description: { en_US: 'One question' },
        trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect',
        steps: [{
            id: 'approve', description: { en_US: 'Approve' }, required_to_function: 'none', by: { owner: who.name },
            action: { kind: 'human-input', work: 'approve', question: { header: 'Contract', prompt: 'Approve?', options: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }] } },
        }],
    };
    const r = await call('PUT', `/v1/workflows/${id}?organism=${orgId}&ws=${ws}`, who.token, def);
    assert(r.status === 200, `${who.name}'s workflow draft ${id}: ${r.status} ${short(r.body)}`);
}
const bobWorkflowDraft = (id: string): Promise<void> => workflowDraft(id, bob);
/** What GET /v1/workflows/:id says of a workspace workflow: its draft, its definition, its installed copy. */
async function workflowState(id: string): Promise<Body> {
    const r = await call('GET', `/v1/workflows/${id}?organism=${orgId}&ws=${ws}`, bob.token);
    assert(r.status === 200, `read workflow ${id}: ${r.status} ${short(r.body)}`);
    return r.body.data;
}

await test('Setup: alice makes an organism with one workspace; bob is a member with the contributor role', async () => {
    alice = await registerOwner(N, `alice${stamp}`);
    bob = await registerOwner(N, `bob${stamp}`);
    const org = await call('POST', '/v1/organisms', alice.token, { name: `Twins ${stamp}`, description: 'twins', type: 'team', visibility: 'private' });
    assert(org.status === 201, `organism ${org.status} ${short(org.body)}`);
    orgId = org.body.data.organism.id;
    const w = await call('POST', `/v1/organisms/${orgId}/workspaces`, alice.token, {
        name: WS_NAME,
        manifest: { objectTypes: [
            { name: 'muistio', schemaRef: 'schema:muistio@1', namespace: 'muistiot', backing: 'memory', writeRole: 'member', mode: 'records' },
            // A space whose NAME is `shared` and whose namespace is not: the alias trigger of K2.
            { name: 'shared', schemaRef: 'schema:notes@1', namespace: 'notes', backing: 'memory', writeRole: 'member', mode: 'records' },
        ] },
        schemas: { muistiot: { type: 'object', properties: { id: { type: 'string' }, text: { type: 'string' } } } },
    });
    assert(w.status === 201, `workspace ${w.status} ${short(w.body)}`);
    ws = w.body.data.ws;
    const add = await call('POST', `/v1/organisms/${orgId}/members`, alice.token, { ghii: bob.name });
    assert(add.status === 201, `add bob ${add.status} ${short(add.body)}`);
    // The manager's first workflow adds the workflow spaces, so a member's draft is saved at once.
    await workflowDraft('wfopen', alice);
});

// ── C2 and F-66e36c94a7: the MCP access request is the REST request ────────────────────────────
let first: { agent: McpAgent; s: McpSession };
await test('1. an MCP access request tells the workspace creator, and the message is kept to 1000 characters (C2, F-66e36c94a7)', async () => {
    first = await bobAgent();
    const long = 'päästä minut sisään '.repeat(125);
    const r = await callTool(first.s, 'aimeat_workspace_access', { organism_id: orgId, ws, action: 'request', message: long });
    assert(!r.isError && r.data.status === 'requested' && !r.data.already_pending, `request: ${r.text.slice(0, 300)}`);
    const notices = await accessNotices();
    assert(notices.length === 1, `notices to the creator: ${notices.length}, expected 1`);
    assert(String(notices[0].body ?? '').length === 1000, `notice body ${String(notices[0].body ?? '').length} characters`);
    const list = await call('GET', `/v1/organisms/${orgId}/workspace-access?ws=${ws}`, alice.token);
    const row = (list.body.data?.requests ?? []).find((q: Body) => q.requester === bob.name);
    assert(row?.status === 'pending' && String(row.message ?? '').length === 1000, `the request alice reads: ${short(row)}`);
});

await test('2. USE: a repeat while the request waits sends no second notice; after a decision a new request notifies again', async () => {
    const again = await callTool(first.s, 'aimeat_workspace_access', { organism_id: orgId, ws, action: 'request', message: 'vielä kerran' });
    assert(!again.isError && again.data.already_pending === true, `repeat: ${again.text.slice(0, 300)}`);
    assert((await accessNotices()).length === 1, 'a second notice for a request that waits');
    const deny = await call('POST', `/v1/organisms/${orgId}/workspace-access/decision`, alice.token, { ws, requester: bob.name, decision: 'deny' });
    assert(deny.status === 200, `deny ${deny.status} ${short(deny.body)}`);
    const second = await bobAgent();
    const after = await callTool(second.s, 'aimeat_workspace_access', { organism_id: orgId, ws, action: 'request', message: 'uudestaan' });
    assert(!after.isError && !after.data.already_pending, `request after the decision: ${after.text.slice(0, 300)}`);
    assert((await accessNotices()).length === 2, `notices after a decision: ${(await accessNotices()).length}, expected 2`);
});

// ── C4: the MCP twins count in the limit of their REST route ──────────────────────────────────
await test('3. the MCP access request counts in the REST route\'s limit, a quarter of the workspace writes (C4)', async () => {
    const third = await bobAgent();
    // The limit is 8 / 4 = 2 a minute for this principal: one tool call and one REST call fill it.
    const viaTool = await callTool(third.s, 'aimeat_workspace_access', { organism_id: orgId, ws, action: 'request' });
    assert(!viaTool.isError, `the first request: ${viaTool.text.slice(0, 300)}`);
    const viaRest = await call('POST', `/v1/organisms/${orgId}/workspace-access`, third.agent.token, { ws });
    assert(viaRest.status === 201, `the second request, on REST: ${viaRest.status} ${short(viaRest.body)}`);
    const over = await callTool(third.s, 'aimeat_workspace_access', { organism_id: orgId, ws, action: 'request' });
    assert(over.isError && /^RATE_LIMITED: /.test(over.text), `the third request, over the limit: ${over.text.slice(0, 300)}`);
    const overRest = await call('POST', `/v1/organisms/${orgId}/workspace-access`, third.agent.token, { ws });
    assert(overRest.status === 429, `REST after the tool filled the limit: ${overRest.status}`);
    // Once per call, and only for a request: listing is not counted.
    const listed = await callTool(third.s, 'aimeat_workspace_access', { organism_id: orgId, ws, action: 'list' });
    assert(!/RATE_LIMITED/.test(listed.text), `a list was counted: ${listed.text.slice(0, 300)}`);
    assert((await accessNotices()).length === 2, 'a refused request told the creator');
});

await test('4. aimeat_workspace_write counts in the limit of POST /workspace/drafts; a write within it is stored (C4)', async () => {
    const grant = await call('POST', `/v1/organisms/${orgId}/workspace-access/grant`, alice.token, { ws, grantee: bob.name, role: 'contributor' });
    assert(grant.status === 200, `grant ${grant.status} ${short(grant.body)}`);
    const fourth = await bobAgent();
    // Four drafts on REST and four through the tool fill the limit of 8 for this principal.
    for (let i = 1; i <= 4; i++) {
        const restId = `m${2 * i - 1}`;
        const r = await call('POST', `/v1/organisms/${orgId}/workspace/drafts`, fourth.agent.token, { ws, space: 'muistio', id: restId, value: { id: restId, text: `muistio ${restId}` } });
        assert(r.status === 200, `REST draft ${restId}: ${r.status} ${short(r.body)}`);
        const toolId = `m${2 * i}`;
        const t = await callTool(fourth.s, 'aimeat_workspace_write', { organism_id: orgId, ws, space: 'muistio', id: toolId, value: { id: toolId, text: `muistio ${toolId}` } });
        assert(!t.isError, `MCP draft ${toolId}: ${t.text.slice(0, 300)}`);
    }
    const over = await callTool(fourth.s, 'aimeat_workspace_write', { organism_id: orgId, ws, space: 'muistio', id: 'm9', value: { id: 'm9', text: 'liikaa' } });
    assert(over.isError && /^RATE_LIMITED: /.test(over.text), `the ninth write: ${over.text.slice(0, 300)}`);
    const read = await callTool(fourth.s, 'aimeat_workspace_read', { organism_id: orgId, ws, ids: ['m7', 'm8', 'm9'] });
    assert(!read.isError && read.text.includes('muistio m8') && !read.text.includes('liikaa'), `the drafts read back: ${read.text.slice(0, 600)}`);
});

// ── F-f573d38502 and K2: the check reads the key the delete removes ──────────────────────────
let fifth: { agent: McpAgent; s: McpSession };
await test('5. USE: the object delete of a workflow record names the workflow route', async () => {
    fifth = await bobAgent();
    await bobWorkflowDraft('wfdot');
    const r = await callTool(fifth.s, 'aimeat_workspace_object_delete', { organism_id: orgId, ws, namespace: 'shared.workflows', id: 'wfdot' });
    assert(r.isError && /WORKFLOW_SPACE|workspace workflow/.test(r.text), `the delete: ${r.text.slice(0, 300)}`);
    assert((await workflowState('wfdot')).draft, 'the draft is gone');
});

await test('6. a dotted ws does not move a workflow record past the object delete\'s check (F-f573d38502)', async () => {
    const r = await callTool(fifth.s, 'aimeat_workspace_object_delete', { organism_id: orgId, ws: `${ws}.shared`, namespace: 'workflows', id: 'wfdot' });
    assert(r.isError && /workspace workflow/.test(r.text), `the delete through a dotted ws: ${r.text.slice(0, 300)}`);
    assert((await workflowState('wfdot')).draft, 'the workflow draft was deleted past the workflow service');
});

await test('7. a space name in place of the namespace does not move a workflow record past it either (K2)', async () => {
    await bobWorkflowDraft('wfalias');
    const r = await callTool(fifth.s, 'aimeat_workspace_object_delete', { organism_id: orgId, ws, namespace: 'shared', id: 'workflows.wfalias' });
    assert(r.isError && /workspace workflow/.test(r.text), `the delete by the space name: ${r.text.slice(0, 300)}`);
    assert((await workflowState('wfalias')).draft, 'the workflow draft was deleted past the workflow service');
});

// ── Lead gates.ts:217 and :361: publish and reopen through a dotted ws ─────────────────────────
await test('8. a dotted ws does not publish a workflow draft past the workflow service, over MCP or REST: the undeclared-space check refuses first', async () => {
    await bobWorkflowDraft('wfpub');
    const viaTool = await callTool(fifth.s, 'aimeat_workspace_publish', { organism_id: orgId, ws: `${ws}.shared`, namespace: 'workflows', id: 'wfpub' });
    // The publish reads the manifest of the workspace the ws names, and `<ws>.shared` has none: the
    // undeclared-space refusal comes before anything is published, on both surfaces.
    assert(viaTool.isError && /UNDECLARED_SPACE/.test(viaTool.text), `the MCP publish: ${viaTool.text.slice(0, 300)}`);
    const viaRest = await call('POST', `/v1/organisms/${orgId}/publish`, bob.token, { ws: `${ws}.shared`, namespace: 'workflows', id: 'wfpub' });
    assert(viaRest.status === 422 && viaRest.body.error?.code === 'UNDECLARED_SPACE', `the REST publish: ${viaRest.status} ${short(viaRest.body)}`);
    const state = await workflowState('wfpub');
    assert(state.draft && !state.def && !state.installed, `the draft was published past the workflow service: ${short(state)}`);
});

await test('9. a dotted ws does not reopen a published workflow: the workspace read check refuses first', async () => {
    const pub = await call('POST', `/v1/workflows/wfopen/publish?organism=${orgId}&ws=${ws}`, alice.token, {});
    assert(pub.status === 200, `alice publishes ${pub.status} ${short(pub.body)}`);
    const viaRest = await call('POST', `/v1/organisms/${orgId}/revert`, bob.token, { ws: `${ws}.shared`, namespace: 'workflows', id: 'wfopen' });
    // 404, the answer of the workspace read check: `<ws>.shared` names no workspace the caller reads.
    assert(viaRest.status === 404, `the REST reopen: ${viaRest.status} ${short(viaRest.body)}`);
    const viaTool = await callTool(fifth.s, 'aimeat_workspace_revert_to_draft', { organism_id: orgId, ws: `${ws}.shared`, namespace: 'workflows', id: 'wfopen' });
    assert(viaTool.isError, `the MCP reopen: ${viaTool.text.slice(0, 300)}`);
    const state = await workflowState('wfopen');
    assert(state.installed && !state.draft, `the published workflow was reopened: ${short(state)}`);
});

// ── K1 and F-2c0686b4f4: whose name a restore goes under (evidence for the owner's decision) ───
/** The owner of the restored workspace's manifest copy: the holder the restore chose. */
async function manifestHolder(org: string, wsId: string): Promise<string[]> {
    const key = `organism.${org}.w.${wsId}.meta.manifest`;
    return (await node.storage.listAllMemory({ prefix: key, limit: 10 })).items.filter(r => r.key === key).map(r => r.ownerGaii);
}

/** The owner's trail entries for one route or tool, by the actor that made them (GET /v1/build-with-you/trail). */
async function trailActors(code: string): Promise<string[]> {
    const r = await call('GET', '/v1/build-with-you/trail?limit=200', bob.token);
    assert(r.status === 200, `the trail reads: ${r.status} ${short(r.body)}`);
    return ((r.body.data?.entries ?? []) as Array<{ code: string; actor: string }>).filter(e => e.code === code).map(e => e.actor);
}

await test('10. a workspace an agent restores is held by the person on both surfaces, and the trail names the agent (K1)', async () => {
    const exp = await call('GET', `/v1/organisms/${orgId}/workspace/export?ws=${ws}`, alice.token);
    assert(exp.status === 200 && exp.raw, `export ${exp.status} ${short(exp.body)}`);
    const zip = Buffer.from(exp.raw!).toString('base64');
    const viaTool = await callTool(fifth.s, 'aimeat_workspace_transfer', { organism_id: orgId, direction: 'import', zip_base64: zip });
    assert(!viaTool.isError && viaTool.data.ws, `MCP import: ${viaTool.text.slice(0, 300)}`);
    const viaRest = await call('POST', `/v1/organisms/${orgId}/workspace/import`, fifth.agent.token, { zip_base64: zip });
    assert(viaRest.status === 201 && viaRest.body.data?.ws, `REST import: ${viaRest.status} ${short(viaRest.body)}`);
    const listed = await call('GET', `/v1/organisms/${orgId}/workspaces`, bob.token);
    const ids = JSON.stringify(listed.body.data?.workspaces ?? []);
    assert(ids.includes(viaTool.data.ws) && ids.includes(viaRest.body.data.ws), `the restored workspaces are listed: ${ids.slice(0, 300)}`);
    const personGhii = `${bob.name}@${node.config.nodeId}`;
    assert(short(await manifestHolder(orgId, viaTool.data.ws)) === short([personGhii]), `MCP holder: ${short(await manifestHolder(orgId, viaTool.data.ws))}`);
    assert(short(await manifestHolder(orgId, viaRest.body.data.ws)) === short([personGhii]), `REST holder: ${short(await manifestHolder(orgId, viaRest.body.data.ws))}`);
    // The person holds it, and who did it stays on record: the trail names the agent on both surfaces.
    assert((await trailActors('POST /v1/organisms/:id/workspace/import')).includes(fifth.agent.gaii), `the REST restore on the trail: ${short(await trailActors('POST /v1/organisms/:id/workspace/import'))}`);
    const named = (await trailActors(onSurface({ mcp: 'aimeat_workspace_transfer', cli: 'POST /v1/organisms/:id/workspace/import' }))).filter(a => a === fifth.agent.gaii);
    assert(named.length === onSurface({ mcp: 1, cli: 2 }), `the MCP restore on the trail: ${short(await trailActors('aimeat_workspace_transfer'))}`);
});

await test('11. an organism an agent restores: its workspaces are held by the person on both surfaces (K1)', async () => {
    const exp = await call('GET', `/v1/organisms/${orgId}/export`, alice.token);
    assert(exp.status === 200 && exp.raw, `export ${exp.status} ${short(exp.body)}`);
    const zip = Buffer.from(exp.raw!).toString('base64');
    const viaTool = await callTool(fifth.s, 'aimeat_organism_import', { zip_base64: zip });
    assert(!viaTool.isError && viaTool.data.organism_id && viaTool.data.workspaces?.length, `MCP import: ${viaTool.text.slice(0, 300)}`);
    const viaRest = await call('POST', '/v1/organisms/import', fifth.agent.token, { zip_base64: zip });
    assert(viaRest.status === 201 && viaRest.body.data?.workspaces?.length, `REST import: ${viaRest.status} ${short(viaRest.body)}`);
    const readBack = await call('GET', `/v1/organisms/${viaRest.body.data.organism_id}`, bob.token);
    assert(readBack.status === 200, `the restored organism reads back: ${readBack.status}`);
    const personGhii = `${bob.name}@${node.config.nodeId}`;
    const toolWs = viaTool.data.workspaces[0].ws as string;
    const restWs = viaRest.body.data.workspaces[0].ws as string;
    assert(short(await manifestHolder(viaTool.data.organism_id, toolWs)) === short([personGhii]), `MCP holder: ${short(await manifestHolder(viaTool.data.organism_id, toolWs))}`);
    assert(short(await manifestHolder(viaRest.body.data.organism_id, restWs)) === short([personGhii]), `REST holder: ${short(await manifestHolder(viaRest.body.data.organism_id, restWs))}`);
    assert((await trailActors('POST /v1/organisms/import')).includes(fifth.agent.gaii), `the REST restore on the trail: ${short(await trailActors('POST /v1/organisms/import'))}`);
});

await new Promise<void>((r) => node.server.close(() => r()));
finish();

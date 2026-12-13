/**
 * @file e2e-organism-bulk-delete.ts
 * @description E2E for POST /v1/organisms/:id/workspace/records/delete — the Phase 2 batched
 *   record-family delete. Covers the happy path (many records removed in one request, siblings spared),
 *   the append-only (create_only) namespace refusal (409), the input/membership guards, and — the
 *   security invariant (Rule 10) — CROSS-OWNER protection: a member cannot bulk-delete another member's
 *   records (their rows are skipped, not deleted).
 * @version-history
 *   2026-12-14 — The CLI and connector tool aimeat_workspace_object_delete, run as its handler: an agent
 *     deletes its owner's record and the owner no longer reads it, a second delete is NOT_FOUND, the
 *     append-only space refuses the owner and the agent, a revoked member's agent is refused
 *     (incident-cli-aimeat-workspace-object-delete-answers-not-found-to-an-a-mxmciae1).
 *   v1.1.0 — 2026-11-15 — M073: contributor B deletes its own records over aimeat_workspace_object_delete
 *     and this route; once the creator revokes the role, both refuse B with CONSENT_REQUIRED and the
 *     records stay (both deleted them before the fix, E2E audit M073).
 *   v1.0.2 — 2026-11-15 — Audit L095: the cleanup asserts each owner delete and reads it back (404).
 *   v1.0.1 — 2026-10-20 — The cross-owner case grants B the contributor role before B writes: a
 *     workspace role is the member's own permission, so membership alone no longer carries a
 *     content write in person (Core 2026-11 COL-09; secaudit 2026-10, defect 1). The setup changed,
 *     not the assertion the test is about.
 *   v1.0.0 — 2026-07-15 — Initial: batched record delete happy path + append-only + cross-owner denial.
 */
// Run: cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=organism-bulk-delete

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
import { makeAgent, mcpRpc, openSession, toolJson, type McpSession } from './helpers/mcp-session.js';
import { CONNECT_CLI_TOOLS } from '../src/cli/connect/tool-call.js';
import { AimeatClient } from '../src/tool-dispatch/api-client.js';
async function setupOwner(label: string) {
    const name = `bd${label}${Date.now()}`;
    const reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: name, display_name: 'BD', password: 'BulkDel12' }) });
    assert(reg.status === 201, `ghii ${reg.status}`);
    const tok = await ownerSignIn(BASE, name, 'BulkDel12');
    return { name, token: tok.body.data.token as string };
}

console.log('\n=== AIMEAT Organism Bulk Record Delete E2E ===\n');

let A!: Awaited<ReturnType<typeof setupOwner>>;
let B!: Awaited<ReturnType<typeof setupOwner>>;
let orgId = '';
const WS = 'wsbulk';
const authA = () => ({ Authorization: `Bearer ${A.token}` });
const authB = () => ({ Authorization: `Bearer ${B.token}` });
const root = () => `organism.${orgId}.w.${WS}`;
const delUrl = () => `/v1/organisms/${orgId}/workspace/records/delete`;

await test('Setup: owner A + org + workspace (a normal + an append-only namespace) + records', async () => {
    A = await setupOwner('a');
    const o = await json('/v1/organisms', { method: 'POST', headers: authA(), body: JSON.stringify({ name: 'Bulk Delete Org', type: 'project', visibility: 'public', join_policy: 'open' }) });
    assert(o.status === 201, `org ${o.status}`); orgId = o.body.data.organism.id;
    await json('/v1/memory', { method: 'POST', headers: authA(), body: JSON.stringify({ key: `organism.${orgId}.meta.workspaces`, value: { workspaces: [{ id: WS, name: 'WS', createdAt: new Date().toISOString(), createdBy: A.name }] }, visibility: 'private' }) });
    const manifest = { manifestVersion: '1.0', id: orgId, name: 'WS', kind: 'project', status: 'active', objectTypes: [
        { name: 'note', schemaRef: 'schema:note@1', namespace: 'shared.notes', backing: 'memory', writeRole: 'member', cardinality: 'many', mode: 'records' },
        { name: 'logentry', schemaRef: 'schema:log@1', namespace: 'shared.log', backing: 'memory', writeRole: 'member', cardinality: 'many', mode: 'records', create_only: true },
    ] };
    const mr = await json('/v1/memory', { method: 'POST', headers: authA(), body: JSON.stringify({ key: `${root()}.meta.manifest`, value: manifest, visibility: 'private' }) });
    assert(mr.status === 201 || mr.status === 200, `manifest ${mr.status}`);
    for (const n of ['n1', 'n2', 'n3']) {
        await json('/v1/memory', { method: 'POST', headers: authA(), body: JSON.stringify({ key: `${root()}.shared.notes.${n}`, value: { id: n, body: `note ${n}` }, visibility: 'private' }) });
    }
    await json('/v1/memory', { method: 'POST', headers: authA(), body: JSON.stringify({ key: `${root()}.shared.log.l1`, value: { id: 'l1', body: 'append-only' }, visibility: 'private' }) });
});

await test('Bulk delete n1 + n2 → 200, removes exactly those, spares n3', async () => {
    const r = await json(delUrl(), { method: 'POST', headers: authA(), body: JSON.stringify({ ws: WS, namespace: 'shared.notes', ids: ['n1', 'n2'] }) });
    assert(r.status === 200, `status ${r.status}`);
    assert(r.body.data.deleted.length === 2 && r.body.data.rows_removed === 2, `summary ${JSON.stringify(r.body.data)}`);
    const list = await json(`/v1/memory?prefix=${encodeURIComponent(`${root()}.shared.notes`)}`, { headers: authA() });
    const keys = (list.body.data.items || []).map((i: any) => i.key);
    assert(!keys.includes(`${root()}.shared.notes.n1`) && !keys.includes(`${root()}.shared.notes.n2`), 'n1/n2 gone');
    assert(keys.includes(`${root()}.shared.notes.n3`), 'n3 survives');
});

await test('Bulk delete in an append-only (create_only) namespace → 409', async () => {
    const r = await json(delUrl(), { method: 'POST', headers: authA(), body: JSON.stringify({ ws: WS, namespace: 'shared.log', ids: ['l1'] }) });
    assert(r.status === 409, `expected 409, got ${r.status}`);
    const still = await json(`/v1/memory/${encodeURIComponent(`${root()}.shared.log.l1`)}`, { headers: authA() });
    assert(still.status === 200, 'append-only record survives the refused delete');
});

await test('Missing namespace/ids → 400', async () => {
    const r = await json(delUrl(), { method: 'POST', headers: authA(), body: JSON.stringify({ ws: WS, ids: [] }) });
    assert(r.status === 400, `expected 400, got ${r.status}`);
});

await test('Non-member → 403', async () => {
    B = await setupOwner('b');
    const r = await json(delUrl(), { method: 'POST', headers: authB(), body: JSON.stringify({ ws: WS, namespace: 'shared.notes', ids: ['n3'] }) });
    assert(r.status === 403, `expected 403, got ${r.status}`);
});

await test('CROSS-OWNER: a member cannot bulk-delete another member\'s record (Rule 10)', async () => {
    // B joins the open org and writes their OWN record into the shared namespace. Writing workspace
    // content needs the contributor role, in person as through an agent, so A grants it first
    // (Core 2026-11 COL-09, ruled 2026-10-20). Membership alone used to be enough here.
    const j = await json(`/v1/organisms/${orgId}/join`, { method: 'POST', headers: authB() });
    assert(j.status === 200 || j.status === 201, `join ${j.status}`);
    const g = await json(`/v1/organisms/${orgId}/workspace-access/grant`, { method: 'POST', headers: authA(), body: JSON.stringify({ ws: WS, grantee: B.name, role: 'contributor' }) });
    assert(g.status === 200, `grant contributor ${g.status}: ${JSON.stringify(g.body?.error)}`);
    const w = await json('/v1/memory', { method: 'POST', headers: authB(), body: JSON.stringify({ key: `${root()}.shared.notes.b1`, value: { id: 'b1', body: 'B owns this' }, visibility: 'members' }) });
    assert(w.status === 201 || w.status === 200, `B write ${w.status}`);
    // A (a member) tries to bulk-delete B's record — B's rows are NOT owned by A, so nothing is deleted.
    const r = await json(delUrl(), { method: 'POST', headers: authA(), body: JSON.stringify({ ws: WS, namespace: 'shared.notes', ids: ['b1'] }) });
    assert(r.status === 200, `status ${r.status}`);
    assert(r.body.data.rows_removed === 0, `A must not delete B's record, rows_removed=${r.body.data.rows_removed}`);
    assert((r.body.data.failed || []).some((f: any) => f.id === 'b1'), 'b1 reported as not deletable by A');
    // B's record still exists.
    const still = await json(`/v1/memory/${encodeURIComponent(`${root()}.shared.notes.b1`)}?owner_scope=true`, { headers: authB() });
    assert(still.status === 200, 'B\'s record survives A\'s attempted delete');
});

// ── E2E audit M073: removing a record is a write ──
// The batch route and aimeat_workspace_object_delete asked organism membership only, so a member
// whose contributor role the creator revoked still deleted the records they had written. Both now
// ask the rule a write asks (services/organism/namespace-access.ts), as DELETE /v1/memory/:key does.
let mcpA!: McpSession;
let mcpB!: McpSession;
const bWrites = async (id: string) => {
    const w = await json('/v1/memory', { method: 'POST', headers: authB(), body: JSON.stringify({ key: `${root()}.shared.notes.${id}`, value: { id, body: 'B owns this' }, visibility: 'members' }) });
    assert(w.status === 201 || w.status === 200, `B write ${id}: ${w.status} ${JSON.stringify(w.body?.error)}`);
};
const objectDelete = (s: McpSession, id: string) => mcpRpc(s, 'tools/call', { name: 'aimeat_workspace_object_delete', arguments: { organism_id: orgId, ws: WS, namespace: 'shared.notes', id } });
const aSees = async (id: string) => {
    const r = await mcpRpc(mcpA, 'tools/call', { name: 'aimeat_workspace_read', arguments: { organism_id: orgId, ws: WS } });
    return ((toolJson(r).index?.note) || []).some((o: any) => o.id === id);
};

await test('M073 use: contributor B deletes its own records over MCP and over the batch route', async () => {
    // Each owner's agent: a workspace role is the owner's and covers the owner's agents.
    const words = ['memory:read', 'memory:write', 'memory:delete', 'organism:read'];
    mcpA = await openSession(BASE, (await makeAgent(BASE, A, words)).token, 'bulk-del-a');
    mcpB = await openSession(BASE, (await makeAgent(BASE, B, words)).token, 'bulk-del-b');
    for (const id of ['b2', 'b3', 'b4', 'b5']) await bWrites(id);
    const del = await objectDelete(mcpB, 'b2');
    assert(del.result?.isError !== true, `contributor B delete over MCP: ${JSON.stringify(del.result?.content?.[0]?.text ?? del).slice(0, 200)}`);
    const batch = await json(delUrl(), { method: 'POST', headers: authB(), body: JSON.stringify({ ws: WS, namespace: 'shared.notes', ids: ['b3'] }) });
    assert(batch.status === 200 && batch.body.data.rows_removed === 1, `contributor B batch delete ${batch.status}: ${JSON.stringify(batch.body)}`);
    assert(!(await aSees('b2')) && !(await aSees('b3')), 'b2 and b3 are gone');
});

await test('M073 attack: B, whose contributor role was revoked, is refused the delete over MCP', async () => {
    const rv = await json(`/v1/organisms/${orgId}/workspace-access/revoke`, { method: 'POST', headers: authA(), body: JSON.stringify({ ws: WS, grantee: B.name }) });
    assert(rv.status === 200, `revoke ${rv.status}: ${JSON.stringify(rv.body?.error)}`);
    const del = await objectDelete(mcpB, 'b4');
    assert(del.result?.isError === true, `revoked B deleted over MCP: ${JSON.stringify(del.result?.content?.[0]?.text ?? del).slice(0, 200)}`);
    assert(String(del.result.content[0].text).startsWith('CONSENT_REQUIRED'), `the refusal names the missing role: ${del.result.content[0].text.slice(0, 200)}`);
    assert(await aSees('b4'), 'A still reads b4');
});

await test('M073 attack: revoked B is refused the batch delete (403 CONSENT_REQUIRED)', async () => {
    const r = await json(delUrl(), { method: 'POST', headers: authB(), body: JSON.stringify({ ws: WS, namespace: 'shared.notes', ids: ['b5'] }) });
    assert(r.status === 403 && r.body.error?.code === 'CONSENT_REQUIRED', `revoked B batch delete must be 403 CONSENT_REQUIRED, got ${r.status}: ${JSON.stringify(r.body)}`);
    assert(await aSees('b5'), 'A still reads b5');
});

// ── The CLI and connector tool (the handler behind /local/call/aimeat_workspace_object_delete) ──
// It listed the keys with GET /v1/memory and deleted them one by one. An agent's listing does not show
// its owner's rows, so it answered NOT_FOUND for a record that existed, and the guards the MCP tool asks
// were not asked (incident-cli-aimeat-workspace-object-delete-answers-not-found-to-an-a-mxmciae1).
const cliDelete = async (token: string, namespace: string, id: string) => {
    const tool = CONNECT_CLI_TOOLS.find((t) => t.name === 'aimeat_workspace_object_delete');
    assert(!!tool, 'aimeat_workspace_object_delete is not in the CLI dispatch table');
    return await tool!.handler({ client: new AimeatClient(BASE, token), config: {} as never, agentPath: 'e2e' },
        { organism_id: orgId, ws: WS, namespace, id }) as any;
};
let cliAgentA = '';
let cliAgentB = '';

await test('CLI: A\'s agent deletes a record its owner wrote; A no longer reads it; a second delete is NOT_FOUND', async () => {
    const words = ['memory:read', 'memory:write', 'memory:delete', 'organism:read'];
    cliAgentA = (await makeAgent(BASE, A, words)).token;
    cliAgentB = (await makeAgent(BASE, B, words)).token;
    const w = await json('/v1/memory', { method: 'POST', headers: authA(), body: JSON.stringify({ key: `${root()}.shared.notes.c1`, value: { id: 'c1', body: 'owner wrote this' }, visibility: 'private' }) });
    assert(w.status === 201 || w.status === 200, `A write ${w.status}`);
    assert(await aSees('c1'), 'A does not read c1 before the delete');
    const r = await cliDelete(cliAgentA, 'shared.notes', 'c1');
    assert(r.ok === true && r.data?.keys >= 1 && r.data?.deleted === `${root()}.shared.notes.c1`, `CLI delete: ${JSON.stringify(r).slice(0, 300)}`);
    assert(!(await aSees('c1')), 'A still reads c1 after the CLI delete');
    const gone = await json(`/v1/memory?prefix=${encodeURIComponent(`${root()}.shared.notes.c1`)}`, { headers: authA() });
    assert((gone.body.data.items || []).length === 0, `rows left: ${JSON.stringify(gone.body.data.items)}`);
    const again = await cliDelete(cliAgentA, 'shared.notes', 'c1');
    assert(again.ok === false && again.error?.code === 'NOT_FOUND', `second delete: ${JSON.stringify(again).slice(0, 200)}`);
});

await test('CLI: a record in the append-only space is refused (WRITE_CONFLICT), as the owner too, and stays', async () => {
    const asOwner = await cliDelete(A.token, 'shared.log', 'l1');
    assert(asOwner.ok === false && asOwner.error?.code === 'WRITE_CONFLICT', `owner: ${JSON.stringify(asOwner).slice(0, 200)}`);
    const asAgent = await cliDelete(cliAgentA, 'shared.log', 'l1');
    assert(asAgent.ok === false && asAgent.error?.code === 'WRITE_CONFLICT', `agent: ${JSON.stringify(asAgent).slice(0, 200)}`);
    const still = await json(`/v1/memory/${encodeURIComponent(`${root()}.shared.log.l1`)}`, { headers: authA() });
    assert(still.status === 200, 'the append-only record is gone');
});

await test('CLI: B\'s agent, whose owner\'s contributor role was revoked, is refused (CONSENT_REQUIRED); A still reads b4', async () => {
    const r = await cliDelete(cliAgentB, 'shared.notes', 'b4');
    assert(r.ok === false && r.error?.code === 'CONSENT_REQUIRED', `revoked B's agent: ${JSON.stringify(r).slice(0, 200)}`);
    assert(await aSees('b4'), 'A no longer reads b4');
});

await test('Cleanup owners', async () => {
    // Each delete is read back through the public GET /v1/owners/:name, so a delete route that
    // answers 200 without erasing the account fails here.
    for (const [o, auth] of [[A, authA()], [B, authB()]] as const) {
        const d = await json(`/v1/owners/${o.name}`, { method: 'DELETE', headers: auth });
        assert(d.status === 200 && d.body.data?.deleted === true, `delete ${o.name}: ${d.status} ${JSON.stringify(d.body?.error)}`);
        const gone = await json(`/v1/owners/${o.name}`);
        assert(gone.status === 404 && gone.body?.error?.code === 'NOT_FOUND', `${o.name} still readable after delete: ${gone.status}`);
    }
});

console.log(`\n${passed} passed, ${failed} failed out of ${passed + failed}`);
process.exit(failed > 0 ? 1 : 0);

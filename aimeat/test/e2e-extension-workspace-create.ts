/**
 * @file e2e-extension-workspace-create.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description `ctx.workspace.createWorkspace` and `ctx.workspace.addSpace` (manifest
 *   `workspace.structure`): a setup extension in a package makes the workspace itself, AS THE
 *   CALLER, instead of handing the chat an aimeat_workspace_create or aimeat_workspace_update call to
 *   run. Each test names the rule it holds:
 *     - the owner in person creates a workspace with spaces and adds one more (applied)
 *     - an agent token with organism:write does the same; one without it is refused SCOPE_DENIED
 *     - a contributor's added space waits for the creator (pending_approval), as on the route
 *     - a member without the contributor role is refused ACCESS_DENIED, nothing changes
 *     - a person who did not install the extension creates only in their own organism, under their
 *       own name; in an organism they are not in, ACCESS_DENIED
 *     - a visitor on a public action has no ctx.workspace at all
 *     - an extension without the declaration has neither call, and no workspace appears
 *     - a bad manifest declaration is refused on install
 *
 *   FIRST FAIL. On the tree before this capability every "HOLE" assertion fails: the manifest
 *   validator refused `structure` (INVALID_MANIFEST), and ctx.workspace had no createWorkspace, so
 *   a script calling it threw a TypeError (500 EXTENSION_ERROR). The "GUARD" assertions held there
 *   trivially, and say so.
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial.
 */
// Run: cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=extension-workspace-create

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';
const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';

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

type Person = { name: string; ghii: string; token: string };
async function setupOwner(label: string): Promise<Person> {
    const name = `ewc${label}${Date.now()}`;
    const reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: name, display_name: 'Ext WS Create', password: 'ExtWsC12345' }) });
    assert(reg.status === 201, `ghii ${reg.status}: ${JSON.stringify(reg.body?.error)}`);
    const tok = await ownerSignIn(BASE, name, 'ExtWsC12345');
    assert(tok.body?.ok === true, `token: ${JSON.stringify(tok.body?.error)}`);
    return { name, ghii: `${name}@${NODE_ID}`, token: tok.body.data.token as string };
}

/** Device-auth (RFC 8628): an agent token for `owner` carrying exactly `scopes`. */
async function mintAgentToken(owner: Person, agentName: string, scopes: string[]): Promise<string> {
    const da = await json('/v1/agents/device-authorize', { method: 'POST', body: JSON.stringify({ agent_name: agentName, owner: owner.name }) });
    assert(da.status === 200 && da.body?.ok, `device-authorize ${da.status}`);
    const approve = await json('/v1/agents/verify', {
        method: 'POST',
        body: JSON.stringify({ user_code: da.body.data.user_code, action: 'approve', scopes, owner_token: owner.token }),
    });
    assert(approve.status === 200 && approve.body?.ok, `approve ${approve.status} ${JSON.stringify(approve.body?.error)}`);
    const poll = await json('/v1/agents/device-token', {
        method: 'POST',
        body: JSON.stringify({ device_code: da.body.data.device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }),
    });
    assert(poll.status === 200 && typeof poll.body?.token === 'string', `device-token ${poll.status}`);
    return poll.body.token as string;
}
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

console.log('\n=== Extension ctx.workspace.createWorkspace / addSpace E2E ===\n');

const STAMP = Date.now();
const EXT = `wsc${STAMP}`;       // workspace: { read, write, structure }
const EXT_RW = `wsd${STAMP}`;    // workspace: { read, write }, no structure

// Two records spaces, the way a package's setup extension describes its workspace.
const OBJECT_TYPES = [
    { name: 'customer', namespace: 'shared.customer', mode: 'records', backing: 'memory', writeRole: 'member', schemaRef: 'schema:customer@1' },
    { name: 'note', namespace: 'shared.note', mode: 'document', backing: 'memory', writeRole: 'member', schemaRef: 'schema:note@1' },
];
const CUSTOMER_SCHEMA = { type: 'object', required: ['id', 'name'], properties: { id: { type: 'string' }, name: { type: 'string' } } };

const SCRIPTS = {
    probe: `export default async function(ctx){
        var w = ctx.workspace;
        return { has: !!w, create: !!(w && w.createWorkspace), add: !!(w && w.addSpace), anonymous: ctx.caller.anonymous === true };
    }`,
    // The setup a package's chat used to run itself: make the workspace with its spaces, then add one.
    setup: `export default async function(ctx, input){
        var made = await ctx.workspace.createWorkspace(input.org, {
            name: input.name, kind: 'e2e-crm', purpose: 'Customers and notes',
            objectTypes: input.objectTypes, schemas: input.schemas,
        });
        var added = input.extra ? await ctx.workspace.addSpace(input.org, made.ws, input.extra) : null;
        return { made: made, added: added };
    }`,
    create: `export default async function(ctx, input){
        return ctx.workspace.createWorkspace(input.org, { name: input.name });
    }`,
    add: `export default async function(ctx, input){
        return ctx.workspace.addSpace(input.org, input.ws, input.spaces);
    }`,
    // An extension without the declaration: the call is absent, so this throws a TypeError.
    tryCreate: `export default async function(ctx, input){
        return ctx.workspace.createWorkspace(input.org, { name: input.name });
    }`,
};

const manifest = (name: string, workspace: unknown) => JSON.stringify({
    metadata: { name, version: '1.0.0', description: 'ctx.workspace structure e2e', author: 'e2e' },
    actions: Object.keys(SCRIPTS).map(id => ({ id, method: 'POST', path: `/${id}`, script: id, ...(id === 'probe' ? { public: true } : {}) })),
    config: { public_access: { default: true } },
    limits: { timeout_ms: 8000, max_api_calls: 50 },
    workspace,
});

let A!: Person;   // installs both extensions, creates the organism
let B!: Person;   // a member of A's organism, contributor on A's workspace
let C!: Person;   // a member of A's organism without a grant on the workspace
let D!: Person;   // in no organism of A's; has an organism of their own
let agentWrite = '';   // A's agent: organism:write (+ ext:invoke, organism:read)
let agentNoWrite = ''; // A's agent: memory:write and organism:read only (+ ext:invoke)
let orgId = '', dOrgId = '';
let wsByOwner = '';

const invoke = (ext: string, action: string, token: string | null, input: Record<string, unknown> = {}) =>
    json(`/v1/ext/${ext}/${action}`, { method: 'POST', headers: token ? auth(token) : {}, body: JSON.stringify({ org: orgId, ...input }) });
const listWs = async (p: Person, org = orgId) => ((await json(`/v1/organisms/${org}/workspaces`, { headers: auth(p.token) })).body.data?.workspaces ?? []) as any[];
const spacesOf = async (p: Person, ws: string, org = orgId) =>
    (((await json(`/v1/organisms/${org}/workspace?ws=${ws}`, { headers: auth(p.token) })).body.data?.manifest?.objectTypes ?? []) as any[]).map(o => o.name as string);

await test('Setup: four owners, A\'s two agents (one with organism:write, one without)', async () => {
    A = await setupOwner('a'); B = await setupOwner('b'); C = await setupOwner('c'); D = await setupOwner('d');
    agentWrite = await mintAgentToken(A, 'wscwriter', ['ext:invoke', 'organism:read', 'organism:write']);
    agentNoWrite = await mintAgentToken(A, 'wscreader', ['ext:invoke', 'organism:read', 'memory:write']);
});

await test('Setup: A\'s organism, B and C join it; D has an organism of their own', async () => {
    const o = await json('/v1/organisms', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ name: 'Setup e2e', type: 'project', join_policy: 'open', visibility: 'public' }) });
    assert(o.status === 201, `org ${o.status}: ${JSON.stringify(o.body?.error)}`); orgId = o.body.data.organism.id;
    for (const p of [B, C]) {
        const j = await json(`/v1/organisms/${orgId}/join`, { method: 'POST', headers: auth(p.token), body: '{}' });
        assert(j.status === 201, `join ${p.name} ${j.status}: ${JSON.stringify(j.body?.error)}`);
    }
    const d = await json('/v1/organisms', { method: 'POST', headers: auth(D.token), body: JSON.stringify({ name: 'D\'s own', type: 'project', join_policy: 'invite', visibility: 'private' }) });
    assert(d.status === 201, `D's org ${d.status}: ${JSON.stringify(d.body?.error)}`); dOrgId = d.body.data.organism.id;
});

await test('Install: a mis-typed structure is refused (INVALID_MANIFEST)', async () => {
    const bad = await json('/v1/extensions', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ manifest: manifest(`wsx${STAMP}`, { structure: 'yes' }), scripts: SCRIPTS }) });
    assert(bad.status === 400 && bad.body?.error?.code === 'INVALID_MANIFEST', `structure:'yes' → ${bad.status} ${JSON.stringify(bad.body?.error)}`);
    assert(String(bad.body.error.message).includes('workspace.structure must be a boolean'), `the field is named: ${bad.body.error.message}`);
});

await test('Install + activate: one extension with workspace.structure, one without', async () => {
    for (const [name, ws] of [[EXT, { read: true, write: true, structure: true }], [EXT_RW, { read: true, write: true }]] as const) {
        const inst = await json('/v1/extensions', { method: 'POST', headers: auth(A.token), body: JSON.stringify({ manifest: manifest(name, ws), scripts: SCRIPTS }) });
        // HOLE: the validator refused `structure` before this capability.
        assert(inst.status === 201, `install ${name} ${inst.status}: ${JSON.stringify(inst.body?.error)}`);
        const act = await json(`/v1/extensions/${name}/activate`, { method: 'POST', headers: auth(A.token) });
        assert(act.status === 200, `activate ${name} ${act.status}`);
    }
    const detail = await json(`/v1/extensions/${EXT}`);
    assert(detail.body?.data?.extension?.workspace?.structure === true, `detail carries structure: ${JSON.stringify(detail.body?.data?.extension?.workspace)}`);
    const rw = await json(`/v1/extensions/${EXT_RW}`);
    assert(rw.body?.data?.extension?.workspace?.structure === false, `without it: ${JSON.stringify(rw.body?.data?.extension?.workspace)}`);
});

await test('Declaration: with it both calls exist; without it neither does', async () => {
    const some = await invoke(EXT, 'probe', A.token);
    assert(some.status === 200, `probe ${some.status}: ${JSON.stringify(some.body?.error)}`);
    // HOLE: no createWorkspace or addSpace on any extension before this capability.
    assert(some.body.data.create === true && some.body.data.add === true, `declared: ${JSON.stringify(some.body.data)}`);
    const none = await invoke(EXT_RW, 'probe', A.token);
    // GUARD: held on the old tree, where no extension had them.
    assert(none.body.data.has === true && none.body.data.create === false && none.body.data.add === false, `undeclared: ${JSON.stringify(none.body.data)}`);
});

await test('The owner in person: creates a workspace with two spaces and a locked schema, then adds a third (applied)', async () => {
    const r = await invoke(EXT, 'setup', A.token, {
        name: 'Customers', objectTypes: OBJECT_TYPES, schemas: { 'shared.customer': CUSTOMER_SCHEMA },
        extra: { name: 'deal', namespace: 'shared.deal', mode: 'document' },
    });
    // HOLE: 500 EXTENSION_ERROR (TypeError on createWorkspace) before this capability.
    assert(r.status === 200, `setup ${r.status}: ${JSON.stringify(r.body?.error)}`);
    const { made, added } = r.body.data;
    assert(made.created === true && typeof made.ws === 'string', `made: ${JSON.stringify(made)}`);
    assert(JSON.stringify([...made.types].sort()) === JSON.stringify(['customer', 'note']), `types: ${JSON.stringify(made.types)}`);
    assert(JSON.stringify(made.schemas_locked) === JSON.stringify(['shared.customer']), `locked: ${JSON.stringify(made.schemas_locked)}`);
    assert(added.status === 'applied' && JSON.stringify(added.added) === '["deal"]', `added: ${JSON.stringify(added)}`);
    wsByOwner = made.ws;
    const row = (await listWs(A)).find(w => w.id === wsByOwner);
    assert(row && row.name === 'Customers' && row.created_by === A.name, `the organism lists it under A: ${JSON.stringify(row)}`);
    assert(JSON.stringify((await spacesOf(A, wsByOwner)).sort()) === JSON.stringify(['customer', 'deal', 'note']), `spaces: ${JSON.stringify(await spacesOf(A, wsByOwner))}`);
    const ws = await json(`/v1/organisms/${orgId}/workspace?ws=${wsByOwner}`, { headers: auth(A.token) });
    assert(ws.body.data?.manifest?.kind === 'e2e-crm', `the shorthand's kind is on the manifest: ${JSON.stringify(ws.body.data?.manifest?.kind)}`);
    // The locked schema holds: a customer without a name is refused by the same write the tools run.
    const bad = await json(`/v1/organisms/${orgId}/workspace/drafts`, { method: 'POST', headers: auth(A.token), body: JSON.stringify({ ws: wsByOwner, space: 'customer', id: 'c1', value: { id: 'c1' } }) });
    assert(bad.status >= 400 && bad.body?.error?.code === 'SCHEMA_VALIDATION_FAILED', `the schema the call locked refuses a record without a name: ${bad.status} ${JSON.stringify(bad.body?.error)}`);
    const good = await json(`/v1/organisms/${orgId}/workspace/drafts`, { method: 'POST', headers: auth(A.token), body: JSON.stringify({ ws: wsByOwner, space: 'customer', id: 'c1', value: { id: 'c1', name: 'Alice Oy' } }) });
    assert(good.status === 200 || good.status === 201, `a whole record is written: ${good.status} ${JSON.stringify(good.body?.error)}`);
});

await test('No manifest and no objectTypes: an empty workspace, as POST /v1/organisms/{id}/workspaces makes', async () => {
    const r = await invoke(EXT, 'create', A.token, { name: 'Empty one' });
    assert(r.status === 200 && r.body.data.created === true && JSON.stringify(r.body.data.types) === '[]', `empty ${r.status}: ${JSON.stringify(r.body?.error ?? r.body?.data)}`);
    const nameless = await invoke(EXT, 'create', A.token, { name: '  ' });
    assert(nameless.status === 400 && nameless.body?.error?.code === 'INVALID_INPUT', `no name: ${nameless.status} ${JSON.stringify(nameless.body?.error)}`);
});

await test('An agent token with organism:write creates and adds; the workspace is its owner\'s', async () => {
    const r = await invoke(EXT, 'setup', agentWrite, { name: 'Agent made', objectTypes: OBJECT_TYPES, extra: [{ name: 'deal', namespace: 'shared.deal', mode: 'document' }] });
    assert(r.status === 200, `agent setup ${r.status}: ${JSON.stringify(r.body?.error)}`);
    assert(r.body.data.made.created === true && r.body.data.added.status === 'applied', `agent: ${JSON.stringify(r.body.data)}`);
    const row = (await listWs(A)).find(w => w.id === r.body.data.made.ws);
    assert(row && row.created_by === A.name, `held by the agent's owner: ${JSON.stringify(row)}`);
});

await test('An agent token without organism:write → 403 SCOPE_DENIED, nothing created', async () => {
    const before = (await listWs(A)).length;
    const r = await invoke(EXT, 'create', agentNoWrite, { name: 'Must not exist' });
    assert(r.status === 403 && r.body?.error?.code === 'SCOPE_DENIED', `create: ${r.status} ${JSON.stringify(r.body?.error)}`);
    assert(String(r.body.error.message).includes('organism:write'), `the word is named: ${r.body.error.message}`);
    const add = await invoke(EXT, 'add', agentNoWrite, { ws: wsByOwner, spaces: { name: 'nope', namespace: 'shared.nope', mode: 'document' } });
    assert(add.status === 403 && add.body?.error?.code === 'SCOPE_DENIED', `add: ${add.status} ${JSON.stringify(add.body?.error)}`);
    assert((await listWs(A)).length === before, 'no workspace appeared');
    assert(!(await spacesOf(A, wsByOwner)).includes('nope'), 'no space appeared');
});

await test('A contributor adds a space: pending_approval, the creator\'s manifest is unchanged until approved', async () => {
    const g = await json(`/v1/organisms/${orgId}/workspace-access/grant`, { method: 'POST', headers: auth(A.token), body: JSON.stringify({ ws: wsByOwner, grantee: B.name, role: 'contributor' }) });
    assert(g.status === 200, `grant ${g.status}: ${JSON.stringify(g.body?.error)}`);
    const r = await invoke(EXT, 'add', B.token, { ws: wsByOwner, spaces: { name: 'idea', namespace: 'shared.idea', mode: 'document' } });
    assert(r.status === 200, `add ${r.status}: ${JSON.stringify(r.body?.error)}`);
    assert(r.body.data.status === 'pending_approval' && r.body.data.suggestion?.id, `as on the route: ${JSON.stringify(r.body.data)}`);
    assert(!(await spacesOf(A, wsByOwner)).includes('idea'), 'the space waits');
    const sug = await json(`/v1/organisms/${orgId}/workspace/suggestions?ws=${wsByOwner}`, { headers: auth(A.token) });
    assert((sug.body.data?.suggestions ?? []).some((s: any) => s.id === r.body.data.suggestion.id), `the creator sees the suggestion: ${JSON.stringify(sug.body.data)}`);
});

await test('A member without the contributor role → 403 ACCESS_DENIED with the service\'s words', async () => {
    const r = await invoke(EXT, 'add', C.token, { ws: wsByOwner, spaces: { name: 'cspace', namespace: 'shared.cspace', mode: 'document' } });
    assert(r.status === 403 && r.body?.error?.code === 'ACCESS_DENIED', `${r.status} ${JSON.stringify(r.body?.error)}`);
    assert(String(r.body.error.message).includes('contributor role'), `the service's message: ${r.body.error.message}`);
});

await test('Called by someone who did not install it: D creates only in D\'s own organism, under D\'s name', async () => {
    // A's organism: D is not a member, so the call is refused as the route refuses it.
    const theirs = await invoke(EXT, 'create', D.token, { name: 'Into A' });
    assert(theirs.status === 403 && theirs.body?.error?.code === 'ACCESS_DENIED', `A's org: ${theirs.status} ${JSON.stringify(theirs.body?.error)}`);
    assert(!(await listWs(A)).some(w => w.name === 'Into A'), 'nothing in A\'s organism');
    // D's own organism: created, held by D, the installer A plays no part.
    const own = await invoke(EXT, 'create', D.token, { org: dOrgId, name: 'D\'s list' });
    assert(own.status === 200 && own.body.data.created === true, `own org: ${own.status} ${JSON.stringify(own.body?.error)}`);
    const row = (await listWs(D, dOrgId)).find(w => w.id === own.body.data.ws);
    assert(row && row.created_by === D.name, `held by D: ${JSON.stringify(row)}`);
    const missing = await invoke(EXT, 'create', D.token, { org: 'org-does-not-exist', name: 'x' });
    assert(missing.status === 404 && missing.body?.error?.code === 'NOT_FOUND', `no such organism: ${missing.status} ${JSON.stringify(missing.body?.error)}`);
});

await test('A visitor on a public action has no ctx.workspace', async () => {
    const r = await invoke(EXT, 'probe', null);
    assert(r.status === 200 && r.body.data.anonymous === true, `visitor probe ${r.status}: ${JSON.stringify(r.body?.error ?? r.body?.data)}`);
    // GUARD: a visitor never had ctx.workspace; what it asserts now is that the declaration does not give one.
    assert(r.body.data.has === false && r.body.data.create === false, `visitor: ${JSON.stringify(r.body.data)}`);
});

await test('Without the declaration the call is absent and no workspace appears', async () => {
    const before = (await listWs(A)).length;
    const r = await invoke(EXT_RW, 'tryCreate', A.token, { name: 'Undeclared' });
    // GUARD: on the old tree the same TypeError; the point is that read and write do not imply structure.
    assert(r.status >= 400, `refused: ${r.status} ${JSON.stringify(r.body?.error)}`);
    assert((await listWs(A)).length === before && !(await listWs(A)).some(w => w.name === 'Undeclared'), 'no workspace appeared');
});

await test('Cleanup: both extensions are removed', async () => {
    for (const name of [EXT, EXT_RW]) {
        const del = await json(`/v1/extensions/${name}`, { method: 'DELETE', headers: auth(A.token) });
        assert(del.status === 200, `delete ${name} ${del.status}`);
    }
});

console.log(`\n${passed} passed, ${failed} failed\n`);
process.exit(failed > 0 ? 1 : 0);

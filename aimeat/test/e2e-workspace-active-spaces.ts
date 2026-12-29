/**
 * @file test/e2e-workspace-active-spaces.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's limit of active spaces in one workspace (quota.workspace_active_spaces_max;
 *   src/services/place/space-room.ts), set on the Config page's route and met on every surface that adds a
 *   space: REST, a member's suggestion that the creator approves, a direct write of the manifest record,
 *   the node's MCP tools and the CLI's handlers. Each refusal is followed by a read that shows nothing
 *   changed. An archived space makes room, bringing it back is not refused, and a workspace that is over
 *   the limit takes records and an edit of its structure.
 *
 *   It starts its own node in this process (28757), so the setting reaches no other suite.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.postgres-kysely --import tsx test/run-e2e-ci.ts --test=e2e-workspace-active-spaces
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial.
 */
import { bootNode, type BootedNode } from './helpers/boot-node.js';
import { ownNodeDb, runBackend } from './helpers/own-node-db.js';
import { registerOwner, setupOperator } from './helpers/owner-login.js';
import { callTool, makeAgent, openSession, type McpSession } from './helpers/mcp-session.js';
import { callToolOnCli } from './helpers/cli-surface.js';
import { assert, finish, jsonAt, test } from './helpers/harness.js';
import { sameJson } from './helpers/same-json.js';

const PORT = 28757;
const S = Date.now().toString(36).slice(-5);

type Answer = { status: number; body: any };
interface Who { name: string; ghii: string; token: string }

let node!: BootedNode;
let json: ReturnType<typeof jsonAt>;
let op!: Who, alice!: Who, bob!: Who;
let agent!: McpSession;
let org = '', ws = '';

const send = (method: string, path: string, token: string, body?: unknown): Promise<Answer> =>
    json(path, { method, headers: { Authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const said = (r: Answer) => `${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data ?? r.body).slice(0, 400)}`;
const space = (n: string) => ({ name: n, namespace: `shared.${n}`, mode: 'records', backing: 'memory', writeRole: 'member', schemaRef: `schema:${n}@1` });
const manifestKey = () => `organism.${org}.w.${ws}.meta.manifest`;
const manifestRecord = async (): Promise<any> => (await send('GET', `/v1/memory/${encodeURIComponent(manifestKey())}`, alice.token)).body.data.value;
const spaces = async (): Promise<string[]> => (await manifestRecord()).objectTypes.map((o: any) => o.name);
const same = async (want: string[], what: string): Promise<void> => {
    const got = await spaces();
    assert(sameJson(got, want), `${what}: the spaces are ${got.join(', ')}, not ${want.join(', ')}`);
};
const setLimit = async (value: number): Promise<void> => {
    const r = await send('PUT', '/v1/admin/config', op.token, { changes: [{ path: 'quota.workspace_active_spaces_max', value }] });
    assert(r.status === 200, `the operator sets the limit to ${value}: ${said(r)}`);
};
const add = (who: Who, n: string) => send('POST', `/v1/organisms/${org}/workspace/spaces?ws=${ws}`, who.token, { spaces: space(n) });
const archive = (verb: 'archive' | 'unarchive', n: string) =>
    send('POST', `/v1/organisms/${org}/${verb}`, alice.token, { level: 'space', ws, namespace: `shared.${n}` });
const publish = (n: string, id: string) => send('POST', '/v1/memory', alice.token, {
    key: `organism.${org}.w.${ws}.shared.${n}.${id}.latest`, value: { title: id }, visibility: 'private',
});
const refusedFull = (r: Answer, what: string): void => {
    assert(r.status === 413 && r.body?.error?.code === 'QUOTA_EXCEEDED', `${what}: expected 413 QUOTA_EXCEEDED, got ${said(r)}`);
    assert(r.body.error.details?.setting === 'quota.workspace_active_spaces_max', `${what} names the setting: ${said(r)}`);
};

console.log('\n=== THE LIMIT OF ACTIVE SPACES IN A WORKSPACE ===\n');

await test('fixture: a node, its operator, alice with a workspace of three spaces, and bob who may write in it', async () => {
    // On SQLite a file and not memory: a node whose database is in memory keeps no change of a setting.
    const file = runBackend() === 'sqlite' ? (await ownNodeDb('active_spaces')).config : {};
    node = await bootNode({ port: PORT, nodeId: 'active-spaces-001-test', dbTag: 'active_spaces', configure: c => { Object.assign(c, file, { registrationMode: 'open' }); } });
    json = jsonAt(node.baseUrl);
    op = await setupOperator(node.baseUrl, node.adminPw, `asop${S}`);
    alice = await registerOwner(node.baseUrl, `asa${S}`);
    bob = await registerOwner(node.baseUrl, `asb${S}`);
    const a = await makeAgent(node.baseUrl, alice, ['memory:read', 'memory:write', 'organism:read', 'organism:write']);
    agent = await openSession(node.baseUrl, a.token, 'active-spaces');

    const o = await send('POST', '/v1/organisms', alice.token, { name: 'Harbour', description: 'x', type: 'project', join_policy: 'open', visibility: 'public' });
    assert(o.status === 201, `organism ${said(o)}`);
    org = o.body.data.organism.id;
    const w = await send('POST', `/v1/organisms/${org}/workspaces`, alice.token, { name: 'Notes', manifest: { objectTypes: ['a', 'b', 'c'].map(space) } });
    assert(w.status === 201, `workspace ${said(w)}`);
    ws = w.body.data.ws;
    for (const n of ['a', 'b', 'c']) {
        const r = await publish(n, 'one');
        assert(r.status === 201, `a record in ${n}: ${said(r)}`);
    }
    assert((await send('POST', `/v1/organisms/${org}/join`, bob.token, {})).status === 201, 'bob joins');
    const g = await send('POST', `/v1/organisms/${org}/workspace-access/grant`, alice.token, { ws, grantee: bob.name, role: 'contributor' });
    assert(g.status === 200, `bob may write: ${said(g)}`);
});

await test('the setting is 500 until the operator changes it on the Config page, and the change holds at once', async () => {
    const running = (): number => node.config.workspaceActiveSpacesMax;
    assert(running() === 500, `it starts as ${running()}`);
    await setLimit(3);
    assert(running() === 3, `the running node has ${running()}`);
});

await test('REST: a fourth space is refused on both routes that add one, and a new workspace of four is not made', async () => {
    refusedFull(await add(alice, 'd'), 'POST workspace/spaces');
    refusedFull(await send('PUT', `/v1/organisms/${org}/workspace?ws=${ws}`, alice.token, { add_spaces: [space('d')] }), 'PUT workspace');
    await same(['a', 'b', 'c'], 'after the refusals');
    refusedFull(await send('POST', `/v1/organisms/${org}/workspaces`, alice.token, { name: 'Four', manifest: { objectTypes: ['a', 'b', 'c', 'd'].map(space) } }), 'POST workspaces');
    const list = await send('GET', `/v1/organisms/${org}/workspaces`, alice.token);
    assert(list.body.data.workspaces.length === 1, `one workspace is listed, not ${list.body.data.workspaces.length}`);
});

await test('the manifest written as a memory record meets the same limit', async () => {
    const value = await manifestRecord();
    const r = await send('POST', '/v1/memory', alice.token, { key: manifestKey(), value: { ...value, objectTypes: [...value.objectTypes, space('d')] }, visibility: 'private' });
    assert(r.status === 422 && JSON.stringify(r.body.error).includes('workspace_active_spaces_max'), `the record write: ${said(r)}`);
    await same(['a', 'b', 'c'], 'after the record write');
});

await test('MCP and the CLI: the same refusal, and nothing changed', async () => {
    const calls: Array<[string, Record<string, unknown>]> = [
        ['aimeat_workspace_space_add', { organism_id: org, ws, spaces: [space('d')] }],
        ['aimeat_workspace_update', { organism_id: org, ws, add_spaces: [space('d')] }],
        ['aimeat_workspace_create', { organism_id: org, name: 'Four', manifest: { objectTypes: ['a', 'b', 'c', 'd'].map(space) } }],
    ];
    for (const [tool, args] of calls) {
        for (const [surface, r] of [['MCP', await callTool(agent, tool, args)], ['CLI', await callToolOnCli(agent, tool, args)]] as const) {
            assert(!!r && r.isError && r.text.includes('QUOTA_EXCEEDED') && r.text.includes('3 active spaces'), `${tool} on ${surface}: ${r?.text}`);
        }
    }
    await same(['a', 'b', 'c'], 'after the refusals');
});

await test('an archived space makes room for a new one, and bringing it back is not refused', async () => {
    const down = await archive('archive', 'a');
    assert(down.status === 200, `archive a: ${said(down)}`);
    const r = await add(alice, 'd');
    assert(r.status === 200 && r.body.data.status === 'applied', `the new space: ${said(r)}`);
    await same(['a', 'b', 'c', 'd'], 'after the archive');
    refusedFull(await add(alice, 'e'), 'one more');
    const back = await archive('unarchive', 'a');
    assert(back.status === 200, `unarchive a: ${said(back)}`);
    const read = await send('GET', `/v1/organisms/${org}/workspace?ws=${ws}`, alice.token);
    assert((read.body.data.objects.a ?? []).length === 1, `a's record is back: ${JSON.stringify(read.body.data.objects.a)}`);
});

await test('a workspace over the limit takes a record and an edit of its structure, and gives a space away', async () => {
    const rec = await publish('b', 'two');
    assert(rec.status === 201, `a record in b: ${said(rec)}`);
    const value = await manifestRecord();
    const edited = value.objectTypes.map((o: any) => o.name === 'b' ? { ...o, description: 'Letters' } : o);
    const r = await send('PUT', `/v1/organisms/${org}/workspace?ws=${ws}`, alice.token, { manifest: { ...value, objectTypes: edited } });
    assert(r.status === 200, `the edit: ${said(r)}`);
    assert((await manifestRecord()).objectTypes.find((o: any) => o.name === 'b').description === 'Letters', 'the edit is stored');
    const less = await send('PUT', `/v1/organisms/${org}/workspace?ws=${ws}`, alice.token, { manifest: { ...value, objectTypes: edited.filter((o: any) => o.name !== 'd') } });
    assert(less.status === 200, `without d: ${said(less)}`);
    await same(['a', 'b', 'c'], 'after d is taken out');
});

await test('a member\'s suggestion waits; its approval meets the limit, and goes through when there is room', async () => {
    const r = await add(bob, 'e');
    assert(r.status === 202, `bob suggests a space: ${said(r)}`);
    const decide = () => send('POST', `/v1/organisms/${org}/workspace/suggestions/${r.body.data.suggestion.id}`, alice.token, { decision: 'approve' });
    refusedFull(await decide(), 'the approval');
    await same(['a', 'b', 'c'], 'after the refused approval');
    await setLimit(4);
    const ok = await decide();
    assert(ok.status === 200, `the approval with room: ${said(ok)}`);
    await same(['a', 'b', 'c', 'e'], 'after the approval');
});

node?.server.close();
node?.scheduler?.stop?.();
finish();

/**
 * @file test/e2e-row-labels.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A row's classification label holds whatever its row space is called. The label is
 *   stored at the space's namespace, which the rows themselves are stored under, so:
 *     - NAMED BY NAMESPACE: a label set with the space's namespace hides the row, as one set with its
 *       name does;
 *     - RENAME: a space that gets another name keeps the labels of its rows;
 *     - SLASHES: row `b/r1` of space `a` and row `r1` of space `a/b` are two rows with two labels;
 *     - SPACE LABEL: the space's own label covers every row that has none, in a space whose name and
 *       namespace hold a slash too, over REST, MCP, the page read, the single read and the revisions;
 *     - REVIEW: a suggestion on a row whose id holds a slash is accepted from the explorer's own item;
 *     - NOT LOWERED: a weaker label on a row of a labelled space is measured against the space's label,
 *       and a label that only waits for a person does not take the space's label off the row;
 *     - WHO: a contributor labels a row but not the space, a non-member neither, and a space the
 *       workspace does not have is refused. Every request of the non-member gets the same 404 for a
 *       space that exists and one that does not, and a memory space is no row space by its key either.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-row-labels
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial. On the code before it, NAMED BY NAMESPACE, RENAME, SLASHES, SPACE
 *     LABEL and REVIEW are red: bob reads the labelled row, or the call is refused.
 */
import { assert, BASE, finish, json, test } from './helpers/harness.js';
import { sameJson } from './helpers/same-json.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { takeOffAudienceCaps } from './helpers/classification-caps.js';
import { makeAgent, openSession, callTool, type McpAgent, type McpSession } from './helpers/mcp-session.js';

const stamp = Date.now() % 1_000_000;

// Runtime assertions below check the HTTP contract at this untyped JSON boundary.
type Body = Record<string, any>;
const call = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, token?: string, body?: unknown) => json<Body>(path, {
    method,
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(60_000),
});
const why = (r: { status: number; body: Body }) => `${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data).slice(0, 300)}`;

let op!: RegisteredOwner, alice!: RegisteredOwner, bob!: RegisteredOwner, carol!: RegisteredOwner;
let bot!: McpAgent, mcp!: McpSession;
let orgId = '';

const rowType = (name: string, namespace: string) => ({ name, schemaRef: 'schema:log@1', namespace, backing: 'rows', writeRole: 'member' });
async function makeWorkspace(name: string, types: Body[]): Promise<string> {
    const w = await call('POST', `/v1/organisms/${orgId}/workspaces`, alice.token, { name, manifest: { objectTypes: types } });
    assert(w.status === 201, `workspace ${name}: ${why(w)}`);
    const g = await call('POST', `/v1/organisms/${orgId}/workspace-access/grant`, alice.token, { ws: w.body.data.ws, grantee: bob.name, role: 'contributor' });
    assert(g.status === 200, `contributor grant: ${why(g)}`);
    return w.body.data.ws as string;
}
const rowsPath = (ws: string, space: string, rowId?: string, tail = '') =>
    `/v1/organisms/${orgId}/workspace/rows/${encodeURIComponent(space)}${rowId === undefined ? '' : `/${encodeURIComponent(rowId)}`}${tail}?ws=${ws}`;
async function append(ws: string, space: string, ...ids: string[]): Promise<void> {
    const r = await call('POST', rowsPath(ws, space), alice.token, { rows: ids.map(id => ({ row_id: id, body: { msg: `${space} ${id}` } })) });
    assert(r.status === 200, `append to ${space}: ${why(r)}`);
}
async function seen(token: string, ws: string, space: string): Promise<string[]> {
    const r = await call('GET', rowsPath(ws, space), token);
    assert(r.status === 200, `read ${space}: ${why(r)}`);
    return (r.body.data.rows as Body[]).map(x => x.rowId as string).sort();
}
const same = (got: string[], want: string[], msg: string) => assert(sameJson(got, [...want].sort()), `${msg}: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`);
const label = (token: string, ws: string, space: string, rowId: string | undefined, id: string) =>
    call('PUT', '/v1/classification/label', token, { kind: 'row', organism_id: orgId, ws, space, ...(rowId === undefined ? {} : { row_id: rowId }), label: id });
async function labelled(ws: string, space: string, rowId: string | undefined, id = 'johto'): Promise<void> {
    const r = await label(alice.token, ws, space, rowId, id);
    assert(r.status === 200 && r.body.data.applied === true, `label ${space}/${rowId ?? '(the space)'}: ${why(r)}`);
}

console.log('\n=== A row\'s classification label holds whatever its space is called ===\n');

await test('Setup: classification on; alice\'s organism has a label for her eyes only; bob is a member who contributes, carol is not', async () => {
    op = await registerOwner(BASE, `rlop${stamp}`);
    alice = await registerOwner(BASE, `rlalice${stamp}`);
    bob = await registerOwner(BASE, `rlbob${stamp}`);
    carol = await registerOwner(BASE, `rlcarol${stamp}`);
    const on = await call('PUT', '/v1/admin/config', op.token, { changes: [{ path: 'classification.mode', value: 'all' }] });
    assert(on.status === 200, `classification on: ${why(on)}`);
    await takeOffAudienceCaps(BASE, op.token);
    const o = await call('POST', '/v1/organisms', alice.token, { name: `Row labels ${stamp}`, type: 'project', join_policy: 'invite_only', visibility: 'private' });
    assert(o.status === 201, `organism: ${why(o)}`);
    orgId = o.body.data.organism.id;
    const add = await call('POST', `/v1/organisms/${orgId}/members`, alice.token, { ghii: bob.name });
    assert(add.status === 201, `add bob: ${why(add)}`);
    const policy = await call('PUT', '/v1/classification/policy', alice.token, { level: 'organism', organism_id: orgId, policy: {
        enabled: true,
        labels: [{ id: 'johto', rank: 25, name: { en: 'Board only', fi: 'Hallitus', es: 'Junta' }, aiVisibility: 'hidden', audience: { people: [alice.name] } }],
    } });
    assert(policy.status === 200 && policy.body.data.applied === true, `organism policy: ${why(policy)}`);
    bot = await makeAgent(BASE, alice, ['memory:read', 'memory:write', 'organism:read', 'organism:write'], 'rlbot');
    mcp = await openSession(BASE, bot.token);
});

await test('NAMED BY NAMESPACE: a label set with the space\'s namespace hides the row from bob, as one set with its name does', async () => {
    const ws = await makeWorkspace('By namespace', [rowType('log', 'ops.log')]);
    await append(ws, 'log', 'r1', 'r2', 'r3');
    same(await seen(bob.token, ws, 'log'), ['r1', 'r2', 'r3'], 'POSITIVE CONTROL, bob before the labels');
    await labelled(ws, 'log', 'r1');
    await labelled(ws, 'ops.log', 'r2');
    same(await seen(bob.token, ws, 'log'), ['r3'], 'bob reads');
    same(await seen(alice.token, ws, 'log'), ['r1', 'r2', 'r3'], 'USE: alice reads');
});

await test('RENAME: the rows of a space keep their labels when the space gets another name', async () => {
    const ws = await makeWorkspace('Renamed', [rowType('log', 'ops.log')]);
    await append(ws, 'log', 'r1', 'r2');
    await labelled(ws, 'log', 'r1');
    same(await seen(bob.token, ws, 'log'), ['r2'], 'POSITIVE CONTROL, bob before the rename');
    const m = await call('GET', `/v1/memory/${encodeURIComponent(`organism.${orgId}.w.${ws}.meta.manifest`)}`, alice.token);
    assert(m.status === 200, `manifest: ${why(m)}`);
    const manifest = m.body.data.value as Body;
    const up = await call('PUT', `/v1/organisms/${orgId}/workspace?ws=${ws}`, alice.token, { ws, manifest: { ...manifest, objectTypes: [{ ...manifest.objectTypes[0], name: 'Event log / 2026' }] } });
    assert(up.status === 200, `rename: ${why(up)}`);
    same(await seen(bob.token, ws, 'Event log / 2026'), ['r2'], 'bob reads after the rename');
    same(await seen(alice.token, ws, 'Event log / 2026'), ['r1', 'r2'], 'USE: alice reads after the rename');
});

await test('SLASHES: row b/r1 of space a and row r1 of space a/b are two rows with two labels', async () => {
    const ws = await makeWorkspace('Slashes', [rowType('a', 'a'), rowType('a/b', 'a/b')]);
    await append(ws, 'a', 'b/r1');
    await append(ws, 'a/b', 'r1');
    await labelled(ws, 'a', 'b/r1');
    same(await seen(bob.token, ws, 'a'), [], 'bob reads the labelled row\'s space');
    same(await seen(bob.token, ws, 'a/b'), ['r1'], 'bob reads the other space');
    // A lowering of the other row does not lower this one.
    await labelled(ws, 'a/b', 'r1', 'sisainen');
    same(await seen(bob.token, ws, 'a'), [], 'bob reads the labelled row\'s space after the other row was labelled');
});

for (const [name, namespace] of [['log', 'ops.log'], ['Plans / 2026', 'ops/plans']] as const) {
    await test(`SPACE LABEL (${name}): the space's own label covers the rows that have none, on every read, and a row's own label counts first`, async () => {
        const ws = await makeWorkspace(`Space label ${name}`, [rowType(name, namespace), rowType('other', 'ops.other')]);
        await append(ws, name, 'r1', 'x/r2', 'open');
        await append(ws, 'other', 'o1');
        const before = await callTool(mcp, 'aimeat_workspace_rows_read', { organism_id: orgId, ws, space: name });
        assert(!before.isError && before.text.includes('x/r2'), `POSITIVE CONTROL, alice's agent before the label: ${before.text.slice(0, 200)}`);
        await labelled(ws, name, 'open', 'sisainen');
        await labelled(ws, name, undefined);
        same(await seen(bob.token, ws, name), ['open'], 'bob\'s page read');
        const one = await call('GET', rowsPath(ws, name, 'x/r2'), bob.token);
        assert(one.status === 404, `bob's single read of x/r2: ${why(one)}`);
        same(await seen(bob.token, ws, 'other'), ['o1'], 'bob reads the other space');
        same(await seen(alice.token, ws, name), ['open', 'r1', 'x/r2'], 'USE: alice reads');
        const ai = await callTool(mcp, 'aimeat_workspace_rows_read', { organism_id: orgId, ws, space: name });
        assert(!ai.isError && !ai.text.includes('x/r2') && ai.text.includes('open'), `alice's agent, whom the label hides it from: ${ai.text.slice(0, 200)}`);
        // The label read says what the space carries, and what a row takes from it.
        const q = new URLSearchParams({ kind: 'row', organism_id: orgId, ws, space: name });
        const own = await call('GET', `/v1/classification/label?${q}`, alice.token);
        assert(own.status === 200 && own.body.data.label === 'johto', `the space's label: ${why(own)}`);
        q.set('row_id', 'x/r2');
        const row = await call('GET', `/v1/classification/label?${q}`, alice.token);
        assert(row.status === 200 && row.body.data.effective.label === 'johto', `the row's effective label: ${why(row)}`);
    });
}

await test('REVIEW: a suggestion on a row whose id and space hold a slash is accepted from the explorer\'s own item', async () => {
    const ws = await makeWorkspace('Review', [rowType('a/b', 'a/b')]);
    await append(ws, 'a/b', 'c/r1');
    const s = await callTool(mcp, 'aimeat_classification', { action: 'set', kind: 'row', organism_id: orgId, ws, space: 'a/b', row_id: 'c/r1', label: 'luottamuksellinen', confidence: 0.6, reason: 'names people' });
    assert(!s.isError, `the agent's suggestion: ${s.text.slice(0, 300)}`);
    const list = await call('GET', `/v1/classification/labels?level=organism&organism_id=${orgId}&pending=true&kind=row`, alice.token);
    assert(list.status === 200, `explorer: ${why(list)}`);
    const item = (list.body.data.items as Body[]).find(i => (i.key as string).startsWith(`${ws}/`));
    assert(item && item.suggestion, `the explorer lists the row: ${JSON.stringify(list.body.data.items).slice(0, 300)}`);
    const c = await call('POST', '/v1/classification/label/review', carol.token, { kind: 'row', organism_id: orgId, key: item.key, decision: 'accept' });
    assert(c.status === 404, `carol reviews by the key: ${why(c)}`);
    const wrong = await call('POST', '/v1/classification/label/review', alice.token, { kind: 'row', organism_id: orgId, key: `${ws}/nope/r1`, decision: 'accept' });
    assert(wrong.status === 404, `a key of no space: ${why(wrong)}`);
    // The page's own request (public/js/services/classification.js targetBody): the item's key as it is.
    const ok = await call('POST', '/v1/classification/label/review', alice.token, { kind: 'row', organism_id: orgId, key: item.key, decision: 'accept' });
    assert(ok.status === 200 && ok.body.data.label === 'luottamuksellinen', `accept: ${why(ok)}`);
    const q = new URLSearchParams({ kind: 'row', organism_id: orgId, ws, space: 'a/b', row_id: 'c/r1' });
    const back = await call('GET', `/v1/classification/label?${q}`, alice.token);
    assert(back.status === 200 && back.body.data.label === 'luottamuksellinen', `read back: ${why(back)}`);
});

await test('NOT LOWERED: in a labelled space an AI\'s weaker label on a row waits, a waiting suggestion leaves the space\'s label on the row, and a person gives the reason', async () => {
    const ws = await makeWorkspace('Lowering', [rowType('log', 'ops.log')]);
    await append(ws, 'log', 'r1');
    await labelled(ws, 'log', undefined, 'erittain-luottamuksellinen');
    const effective = async () => {
        const r = await call('GET', `/v1/classification/label?${new URLSearchParams({ kind: 'row', organism_id: orgId, ws, space: 'log', row_id: 'r1' })}`, alice.token);
        assert(r.status === 200, `label read: ${why(r)}`);
        return r.body.data.effective.label as string;
    };
    assert(await effective() === 'erittain-luottamuksellinen', `POSITIVE CONTROL, the row takes the space's label: ${await effective()}`);
    const s = await callTool(mcp, 'aimeat_classification', { action: 'set', kind: 'row', organism_id: orgId, ws, space: 'log', row_id: 'r1', label: 'luottamuksellinen', confidence: 1, reason: 'looks harmless' });
    assert(!s.isError && s.text.includes('CANNOT_LOWER'), `the agent's weaker label: ${s.text.slice(0, 300)}`);
    assert(await effective() === 'erittain-luottamuksellinen', `the row while the suggestion waits: ${await effective()}`);
    const bare = await label(bob.token, ws, 'log', 'r1', 'luottamuksellinen');
    assert(bare.status === 400 && bare.body.error.code === 'JUSTIFICATION_REQUIRED', `bob lowers with no reason: ${why(bare)}`);
    assert(await effective() === 'erittain-luottamuksellinen', `the row after the refusal: ${await effective()}`);
    const said = await call('PUT', '/v1/classification/label', bob.token, { kind: 'row', organism_id: orgId, ws, space: 'log', row_id: 'r1', label: 'luottamuksellinen', justification: 'The row names nobody.' });
    assert(said.status === 200 && said.body.data.applied === true, `USE: bob lowers with a reason: ${why(said)}`);
    assert(await effective() === 'luottamuksellinen', `the row's own label counts first: ${await effective()}`);
});

await test('WHO: bob, a contributor, labels a row but not the space; carol, not a member, gets 404 for both; an unknown space is refused', async () => {
    const ws = await makeWorkspace('Who', [rowType('log', 'ops.log'), { name: 'notes', namespace: 'ops.notes', writeRole: 'member' }]);
    await append(ws, 'log', 'r1', 'r2');
    const row = await label(bob.token, ws, 'log', 'r1', 'luottamuksellinen');
    assert(row.status === 200 && row.body.data.applied === true, `USE: bob labels a row: ${why(row)}`);
    const space = await label(bob.token, ws, 'log', undefined, 'luottamuksellinen');
    assert(space.status === 403 && space.body.error.code === 'NOT_ALLOWED', `bob labels the space: ${why(space)}`);
    for (const id of ['r2', undefined]) {
        const c = await label(carol.token, ws, 'log', id, 'luottamuksellinen');
        assert(c.status === 404 && c.body.error.code === 'NOT_FOUND', `carol labels ${id ?? 'the space'}: ${why(c)}`);
    }
    const unknown = await label(alice.token, ws, 'nope', 'r1', 'luottamuksellinen');
    assert(unknown.status === 404, `a space the workspace does not have: ${why(unknown)}`);
    // Whatever else is wrong with carol's request, the answer does not tell a space that exists from one that does not.
    for (const named of [{ ws, space: 'log' }, { ws, space: 'ops.log' }, { ws, space: 'nope' }, { key: `${ws}/ops.log` }, { key: `${ws}/nope` }]) {
        const about = { kind: 'row', organism_id: orgId, ...named };
        const tried = [
            await call('POST', '/v1/classification/exceptions', carol.token, { ...about, action: 'leave', reason: 'x' }),
            await call('PUT', '/v1/classification/label', carol.token, { ...about, label: 'luottamuksellinen', justification: 'x'.repeat(2001) }),
            await call('POST', '/v1/classification/label/review', carol.token, { ...about, decision: 'accept', humanSaid: 'x'.repeat(2001) }),
        ];
        for (const [i, r] of tried.entries()) assert(r.status === 404 && r.body.error.code === 'NOT_FOUND', `carol's request ${i} on ${JSON.stringify(named)}: ${why(r)}`);
    }
    const memory = await call('PUT', '/v1/classification/label', alice.token, { kind: 'row', organism_id: orgId, key: `${ws}/ops.notes/n1`, label: 'luottamuksellinen' });
    assert(memory.status === 404, `a memory space named by a key: ${why(memory)}`);
    const q = new URLSearchParams({ kind: 'row', organism_id: orgId, ws, space: 'log' });
    const after = await call('GET', `/v1/classification/label?${q}`, alice.token);
    assert(after.status === 200 && after.body.data.label === 'sisainen', `the space's label after the refusals: ${why(after)}`);
});

finish();

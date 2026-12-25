/**
 * @file test/e2e-archived-record-publish.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An archived workspace record is read-only for a publish too (security review portion 59,
 *   coherence C1 and C2). A publish read the record without its archived rows, took it for a new one,
 *   wrote over its only stored text and answered "version 1".
 *
 *   Designed use: other records of the same batch are published; a new id in an archived space is
 *   published; after an unarchive the record has its first text and its first version, and a publish goes
 *   on to version 2; an approval asked before the archive publishes once the record is unarchived; a
 *   record written again after a delete is shown and can be written again.
 *   Failure modes, each 409 ARCHIVED (or ARCHIVED for that id of a batch), read back afterwards: a batch
 *   with values, a batch of drafts, a draft of another member, a create_only space, the draft write and
 *   the document edit over MCP, an approval decided after the archive.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-archived-record-publish
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { registerOwner } from './helpers/owner-login.js';
import { callTool, makeAgent, openSession, type McpSession } from './helpers/mcp-session.js';

const STAMP = Date.now().toString(36).slice(-6);
const short = (v: unknown): string => String(JSON.stringify(v) ?? v).slice(0, 600);
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const post = (token: string, path: string, body: unknown = {}) =>
    json(path, { method: 'POST', headers: auth(token), body: JSON.stringify(body) });

let alice = { name: '', token: '' };
let bob = { name: '', token: '' };
let s: McpSession;
let org = '';
let ws = '';
const root = (): string => `organism.${org}.w.${ws}`;

const batch = (body: Record<string, unknown>, token = alice.token) =>
    post(token, `/v1/organisms/${org}/workspace/records/publish`, { ws, ...body });
const publishOne = (namespace: string, id: string, token = alice.token) =>
    post(token, `/v1/organisms/${org}/publish`, { ws, namespace, id });
const archive = async (body: Record<string, unknown>, act: 'archive' | 'unarchive' = 'archive'): Promise<void> => {
    const r = await post(alice.token, `/v1/organisms/${org}/${act}`, { ws, ...body });
    assert(r.status === 200, `${act} ${short(body)}: ${r.status} ${short(r.body)}`);
};
const recordOf = (namespace: string, id: string) => ({ level: 'record', key: `${root()}.${namespace}.${id}` });
const draftOver = (token: string, namespace: string, id: string, text: string) =>
    post(token, '/v1/memory', { key: `${root()}.${namespace}.${id}.draft`, value: { id, text }, visibility: 'private' });
/** What alice's own copy of a key holds: its text and version, or null. */
async function stored(namespace: string, id: string, copy: string): Promise<{ text: string; version: number } | null> {
    const r = await json(`/v1/memory/${encodeURIComponent(`${root()}.${namespace}.${id}.${copy}`)}`, { headers: auth(alice.token) });
    if (r.status === 404) return null;
    assert(r.status === 200, `read ${namespace}.${id}.${copy}: ${r.status} ${short(r.body)}`);
    return { text: r.body.data.value.text ?? r.body.data.value.markdown, version: r.body.data.version };
}
/** The records of a space the workspace read shows bob, id to text. */
async function shown(space: string): Promise<Record<string, string>> {
    const r = await json(`/v1/organisms/${org}/workspace?ws=${ws}`, { headers: auth(bob.token) });
    assert(r.status === 200, `workspace read ${r.status}: ${short(r.body)}`);
    return Object.fromEntries((r.body.data.objects?.[space] ?? []).map((o: any) => [o.id, o.text]));
}
async function untouched(namespace: string, id: string, text: string): Promise<void> {
    for (const copy of ['latest', 'version.1']) {
        const is = await stored(namespace, id, copy);
        assert(is?.text === text && is.version === 1, `${id}.${copy} holds ${short(is)}, expected "${text}" at version 1`);
    }
    assert(await stored(namespace, id, 'version.2') === null, `${id} got a second version`);
}

console.log('\n=== A publish over an archived workspace record ===\n');

await test('setup: alice with her agent, bob a contributor, and three spaces', async () => {
    alice = await registerOwner(BASE, `ara${STAMP}`);
    bob = await registerOwner(BASE, `arb${STAMP}`);
    const made = await post(alice.token, '/v1/organisms', { name: `archived-${STAMP}`, type: 'team', visibility: 'private' });
    assert(made.status === 201, `organism ${made.status}: ${short(made.body)}`);
    org = made.body.data.organism.id;
    const w = await post(alice.token, `/v1/organisms/${org}/workspaces`, {
        name: 'Notes', manifest: { objectTypes: [
            { name: 'task', namespace: 'shared.tasks', mode: 'records', writeRole: 'member' },
            { name: 'ledger', namespace: 'shared.ledger', mode: 'records', writeRole: 'member', create_only: true },
            { name: 'note', namespace: 'shared.notes', mode: 'document', writeRole: 'member' },
        ] },
    });
    assert(w.status === 201, `workspace ${w.status}: ${short(w.body)}`);
    ws = w.body.data.ws;
    const add = await post(alice.token, `/v1/organisms/${org}/members`, { ghii: bob.name });
    assert(add.status === 201, `add bob ${add.status}: ${short(add.body)}`);
    const grant = await post(alice.token, `/v1/organisms/${org}/workspace-access/grant`, { ws, grantee: bob.name, role: 'contributor' });
    assert(grant.status === 200, `grant ${grant.status}: ${short(grant.body)}`);
    const agent = await makeAgent(BASE, alice, ['organism:read', 'organism:write', 'memory:read', 'memory:write', 'memory:delete']);
    s = await openSession(BASE, agent.token);
    const first = await batch({ namespace: 'shared.tasks', records: ['t1', 't2', 't3', 't4'].map(id => ({ id, value: { id, text: `first ${id}` } })) });
    assert(first.status === 200 && first.body.data.published === 4, `first publish ${first.status}: ${short(first.body)}`);
    const led = await batch({ namespace: 'shared.ledger', records: [{ id: 'l1', value: { id: 'l1', text: 'first l1' } }] });
    assert(led.status === 200 && led.body.data.published === 1, `ledger ${led.status}: ${short(led.body)}`);
    await archive(recordOf('shared.tasks', 't1'));
    await archive(recordOf('shared.ledger', 'l1'));
});

await test('1. a batch with values: ARCHIVED for the archived id, and the other ids are published', async () => {
    const r = await batch({ namespace: 'shared.tasks', records: [
        { id: 't1', value: { id: 't1', text: 'over' } }, { id: 't2', value: { id: 't2', text: 'second t2' } }, { id: 'n1', value: { id: 'n1', text: 'new n1' } },
    ] });
    assert(r.status === 200, `batch ${r.status}: ${short(r.body)}`);
    const byId = Object.fromEntries(r.body.data.results.map((x: any) => [x.instance, x]));
    assert(byId.t1.ok === false && byId.t1.code === 'ARCHIVED', `t1: ${short(byId.t1)}`);
    assert(/This record is archived \(read-only\)\. Unarchive it/.test(byId.t1.violations?.[0]?.message ?? ''), `t1's words: ${short(byId.t1)}`);
    assert(byId.t2.ok && byId.t2.version === 2 && byId.n1.ok && byId.n1.version === 1, `the others: ${short(r.body.data)}`);
    assert(r.body.data.published === 2 && r.body.data.failed === 1, `counts: ${short(r.body.data)}`);
    await untouched('shared.tasks', 't1', 'first t1');
    const seen = await shown('task');
    assert(seen.t2 === 'second t2' && seen.n1 === 'new n1' && !('t1' in seen), `what bob sees: ${short(seen)}`);
});

await test('2. a create_only space refuses it as archived too, with and without create_only in the call', async () => {
    for (const more of [{}, { create_only: true }]) {
        const r = await batch({ namespace: 'shared.ledger', records: [{ id: 'l1', value: { id: 'l1', text: 'over' } }], ...more });
        assert(r.status === 200 && r.body.data.results[0].code === 'ARCHIVED', `${short(more)}: ${r.status} ${short(r.body)}`);
    }
    await untouched('shared.ledger', 'l1', 'first l1');
});

await test('3. a draft of another member on it: the publish on REST, in a batch and over MCP is refused', async () => {
    const d = await draftOver(bob.token, 'shared.tasks', 't1', 'from bob');
    assert(d.status === 201, `bob's draft ${d.status}: ${short(d.body)}`);
    expectRefusal(await publishOne('shared.tasks', 't1', bob.token), 409, 'ARCHIVED');
    expectRefusal(await publishOne('shared.tasks', 't1'), 409, 'ARCHIVED');
    const many = await batch({ namespace: 'shared.tasks', instances: ['t1'] }, bob.token);
    assert(many.status === 200 && many.body.data.results[0].code === 'ARCHIVED', `batch of drafts ${many.status}: ${short(many.body)}`);
    const tool = await callTool(s, 'aimeat_workspace_publish', { organism_id: org, ws, namespace: 'shared.tasks', id: 't1' });
    assert(tool.isError && /This record is archived/.test(tool.text), `the tool: ${tool.text.slice(0, 300)}`);
    await untouched('shared.tasks', 't1', 'first t1');
    assert(!('t1' in await shown('task')), 'the workspace shows t1');
});

await test('4. the draft write of the agent is refused, alone and in a batch, and the batch writes nothing', async () => {
    const one = await callTool(s, 'aimeat_workspace_write', { organism_id: org, ws, space: 'task', id: 't1', value: { text: 'over' } });
    assert(one.isError && /This record is archived/.test(one.text), `one: ${one.text.slice(0, 300)}`);
    const r = await post(alice.token, `/v1/organisms/${org}/workspace/drafts`, { ws, space: 'task', items: [{ id: 'n2', value: { text: 'n2' } }, { id: 't1', value: { text: 'over' } }] });
    expectRefusal(r, 409, 'ARCHIVED');
    assert(/^items\[1\]: /.test(r.body.error.message), `names the item: ${short(r.body.error)}`);
    assert(await stored('shared.tasks', 'n2', 'draft') === null, 'the refused batch wrote n2');
    await untouched('shared.tasks', 't1', 'first t1');
});

await test('5. an edit of an archived document says archived, not missing', async () => {
    const w = await callTool(s, 'aimeat_workspace_write', { organism_id: org, ws, space: 'note', id: 'd1', value: { title: 'Plan', markdown: '# Plan' } });
    assert(!w.isError, `write: ${w.text.slice(0, 300)}`);
    const p = await callTool(s, 'aimeat_workspace_publish', { organism_id: org, ws, namespace: 'shared.notes', id: 'd1' });
    assert(!p.isError, `publish: ${p.text.slice(0, 300)}`);
    await archive(recordOf('shared.notes', 'd1'));
    const e = await callTool(s, 'aimeat_workspace_doc_append', { organism_id: org, ws, space: 'note', id: 'd1', markdown: 'more' });
    assert(e.isError && /This document is archived/.test(e.text), `append: ${e.text.slice(0, 300)}`);
    await archive(recordOf('shared.notes', 'd1'), 'unarchive');
    const again = await callTool(s, 'aimeat_workspace_doc_append', { organism_id: org, ws, space: 'note', id: 'd1', markdown: 'more' });
    assert(!again.isError, `append after the unarchive: ${again.text.slice(0, 300)}`);
    const read = await callTool(s, 'aimeat_workspace_read', { organism_id: org, ws, ids: ['d1'] });
    assert(!read.isError && /more/.test(read.text), `the document: ${read.text.slice(0, 300)}`);
});

await test('6. USE: after the unarchive the first text is there, and a publish makes version 2', async () => {
    await archive(recordOf('shared.tasks', 't1'), 'unarchive');
    await untouched('shared.tasks', 't1', 'first t1');
    assert((await shown('task')).t1 === 'first t1', 'bob sees t1 again');
    const r = await batch({ namespace: 'shared.tasks', records: [{ id: 't1', value: { id: 't1', text: 'second t1' } }] });
    assert(r.status === 200 && r.body.data.results[0].version === 2, `publish ${r.status}: ${short(r.body)}`);
    assert((await stored('shared.tasks', 't1', 'version.1'))?.text === 'first t1', 'version 1 keeps its text');
    assert((await shown('task')).t1 === 'second t1', 'bob sees the second text');
});

await test('7. USE: a new id in an archived space is published', async () => {
    await archive({ level: 'space', namespace: 'shared.tasks' });
    const r = await batch({ namespace: 'shared.tasks', records: [{ id: 'n3', value: { id: 'n3', text: 'new n3' } }, { id: 't2', value: { id: 't2', text: 'over' } }] });
    assert(r.status === 200 && r.body.data.results[0].ok === true && r.body.data.results[1].code === 'ARCHIVED', `batch ${r.status}: ${short(r.body)}`);
    assert((await shown('task')).n3 === 'new n3', 'bob sees the new record');
    await archive({ level: 'space', namespace: 'shared.tasks' }, 'unarchive');
    assert((await shown('task')).t2 === 'second t2', 't2 keeps its text');
});

await test('8. with the publish review gate on: no approval for an archived record; one asked before waits', async () => {
    const gate = (enabled: boolean) => post(alice.token, '/v1/memory', { key: `organism.${org}.meta.config`, value: { gates: { publish: { enabled, approverRole: 'owner' } } }, visibility: 'private' });
    const pending = async (): Promise<any[]> => {
        const r = await json(`/v1/organisms/${org}/approvals?status=pending`, { headers: auth(alice.token) });
        assert(r.status === 200, `approvals ${r.status}: ${short(r.body)}`);
        return r.body.data.approvals;
    };
    const on = await gate(true);
    assert(on.status === 201, `gate on ${on.status}: ${short(on.body)}`);
    const d = await draftOver(alice.token, 'shared.tasks', 't3', 'second t3');
    assert(d.status === 201, `draft ${d.status}: ${short(d.body)}`);
    const asked = await publishOne('shared.tasks', 't3');
    assert(asked.status === 202, `ask ${asked.status}: ${short(asked.body)}`);
    const [approval] = await pending();
    assert(!!approval?.id, 'an approval waits');
    // Another archived record with a draft: refused, and nobody is asked.
    await archive(recordOf('shared.tasks', 't2'));
    const other = await draftOver(bob.token, 'shared.tasks', 't2', 'from bob');
    assert(other.status === 201, `bob's draft ${other.status}: ${short(other.body)}`);
    expectRefusal(await publishOne('shared.tasks', 't2', bob.token), 409, 'ARCHIVED');
    assert((await pending()).length === 1, 'an approval was filed for an archived record');

    await archive(recordOf('shared.tasks', 't3'));
    const approve = () => post(alice.token, `/v1/organisms/${org}/approvals/${approval.id}`, { decision: 'approve' });
    expectRefusal(await approve(), 409, 'ARCHIVED');
    assert((await pending()).length === 1, 'the approval no longer waits');
    await untouched('shared.tasks', 't3', 'first t3');

    await archive(recordOf('shared.tasks', 't3'), 'unarchive');
    const done = await approve();
    assert(done.status === 200, `approve after the unarchive ${done.status}: ${short(done.body)}`);
    assert((await shown('task')).t3 === 'second t3', 'the approved draft is published');
    const off = await gate(false);
    assert(off.status === 200, `gate off ${off.status}: ${short(off.body)}`);
});

await test('9. a record archived, deleted and written again is shown, and can be written again (C2)', async () => {
    const key = `${root()}.shared.tasks.t4.latest`;
    const at = `/v1/memory/${encodeURIComponent(key)}`;
    await archive(recordOf('shared.tasks', 't4'));
    const del = await json(at, { method: 'DELETE', headers: auth(alice.token) });
    assert(del.status === 200, `delete ${del.status}: ${short(del.body)}`);
    const gone = await json(at, { headers: auth(alice.token) });
    assert(gone.status === 404, `after the delete ${gone.status}`);
    for (const text of ['again', 'and again']) {
        const w = await post(alice.token, '/v1/memory', { key, value: { id: 't4', text }, visibility: 'private' });
        assert(w.status === (text === 'again' ? 201 : 200), `write "${text}" ${w.status}: ${short(w.body)}`);
        assert((await shown('task')).t4 === text, `bob sees ${short(await shown('task'))}`);
    }
});

finish();

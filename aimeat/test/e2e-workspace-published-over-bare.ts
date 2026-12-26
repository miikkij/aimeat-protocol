/**
 * @file test/e2e-workspace-published-over-bare.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A workspace record written before versions sits under its key without a copy suffix,
 *   and its version counts every write. A publish starts `.latest` at version 1. Every reader answers
 *   the published copy, whatever the older record's version is.
 *
 *   Designed use: the owner's agent rewrites such a record and publishes it; the MCP tool, the index
 *   route and the browser's read answer the new text, and a workspace workflow's question shows the
 *   person the new text to decide on; the delete removes both copies.
 *   Failure mode: a person outside the organism is refused, and reads neither text.
 *   Seen red first: on the tree before the fix the MCP tool and the question answered the old text.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-workspace-published-over-bare
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { BASE, assert, expectHiddenFromOther, finish, json, test } from './helpers/harness.js';
import { registerOwner } from './helpers/owner-login.js';
import { callTool, makeAgent, openSession, type McpSession } from './helpers/mcp-session.js';

const STAMP = Date.now().toString(36).slice(-6);
const short = (v: unknown): string => String(JSON.stringify(v) ?? v).slice(0, 600);
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const post = (token: string, path: string, body: unknown = {}) =>
    json(path, { method: 'POST', headers: auth(token), body: JSON.stringify(body) });

let alice = { name: '', token: '' };
let bob = { name: '', token: '' };
let agentToken = '';
let s: McpSession;
let org = '';
let ws = '';
let version = 0;
const ID = 'terms';
const key = (id: string): string => `organism.${org}.w.${ws}.notes.${id}`;
const indexPath = (): string => `/v1/organisms/${org}/workspace/index?ws=${ws}&ids=${ID}&space=note`;
const readTool = async (args: Record<string, unknown>) => {
    const r = await callTool(s, 'aimeat_workspace_read', { organism_id: org, ws, space: 'note', ...args });
    assert(!r.isError, `aimeat_workspace_read: ${r.text}`);
    return r.data as any;
};

console.log('\n=== A published workspace record over one written before versions ===\n');

await test('setup: alice with her agent, an organism and a workspace; bob, no member', async () => {
    alice = await registerOwner(BASE, `poa${STAMP}`);
    bob = await registerOwner(BASE, `pob${STAMP}`);
    const made = await post(alice.token, '/v1/organisms', { name: `over-bare-${STAMP}`, type: 'team', visibility: 'private' });
    assert(made.status === 201, `organism ${made.status}: ${short(made.body)}`);
    org = made.body.data.organism.id;
    const w = await post(alice.token, `/v1/organisms/${org}/workspaces`, {
        name: 'Notes', manifest: { objectTypes: [{ name: 'note', namespace: 'notes', mode: 'records' }] },
    });
    assert(w.status === 201, `workspace ${w.status}: ${short(w.body)}`);
    ws = w.body.data.ws;
    const agent = await makeAgent(BASE, alice, ['organism:read', 'organism:write', 'memory:read', 'memory:write', 'memory:delete']);
    agentToken = agent.token;
    s = await openSession(BASE, agent.token);
});

await test('a record from before versions, written three times, is what the tool answers', async () => {
    for (const body of ['one', 'two', 'three']) {
        const w = await post(alice.token, '/v1/memory', { key: key(ID), value: { id: ID, title: 'Before versions', body }, visibility: 'private' });
        assert(w.status === (body === 'one' ? 201 : 200), `write "${body}" ${w.status}: ${short(w.body)}`);
    }
    const d = await readTool({ ids: [ID] });
    assert(d.items?.[0]?.value?.body === 'three' && d.items[0].published === true && d.items[0]._version >= 3, `before the publish: ${short(d)}`);
});

await test('after a publish the tool, the index route and the browser\'s read answer the published text', async () => {
    const wrote = await callTool(s, 'aimeat_workspace_write', { organism_id: org, ws, space: 'note', id: ID, value: { title: 'Published', body: 'new' } });
    assert(!wrote.isError, `write: ${wrote.text}`);
    const pub = await callTool(s, 'aimeat_workspace_publish', { organism_id: org, ws, namespace: 'note', id: ID });
    assert(!pub.isError, `publish: ${pub.text}`);
    version = (pub.data as any).version;

    const d = await readTool({ ids: [ID] });
    assert(d.items?.[0]?.value?.body === 'new' && d.items[0]._version === version, `the tool, published ${version}: ${short(d)}`);
    const row = ((await readTool({ q: ID })).index?.note ?? []).find((o: any) => o.id === ID);
    assert(row?.title === 'Published' && row.version === version, `the tool's index row: ${short(row)}`);
    const rest = await json(indexPath(), { headers: auth(agentToken) });
    assert(rest.status === 200 && rest.body.data?.items?.[0]?.value?.body === 'new', `the index route ${rest.status}: ${short(rest.body)}`);
    const page = await json(`/v1/organisms/${org}/workspace?ws=${ws}`, { headers: auth(alice.token) });
    const shown = (page.body.data?.objects?.note ?? []).find((o: any) => o.id === ID);
    assert(page.status === 200 && shown?.title === 'Published', `the browser's read ${page.status}: ${short(shown)}`);
});

await test('a workspace workflow\'s question shows the person the published text', async () => {
    const q = `organism=${org}&ws=${ws}`;
    const save = await json(`/v1/workflows/approve-terms?${q}`, {
        method: 'PUT', headers: auth(alice.token),
        body: JSON.stringify({
            title: { en_US: 'Approve the terms' }, description: { en_US: 'One question about one record' },
            trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect',
            steps: [{
                id: 'approve', by: { owner: alice.name }, description: { en_US: 'Approve' }, required_to_function: 'none',
                action: {
                    kind: 'human-input', work: 'approve', about_key: key(ID),
                    question: { prompt: 'Approve the terms?', options: [{ id: 'yes', label: 'Approve' }, { id: 'no', label: 'Return' }] },
                    answer_to_key: key('answer'),
                },
            }],
        }),
    });
    assert(save.status === 200, `save ${save.status}: ${short(save.body)}`);
    const pub = await post(alice.token, `/v1/workflows/approve-terms/publish?${q}`);
    assert(pub.status === 200, `publish ${pub.status}: ${short(pub.body)}`);
    const run = await post(alice.token, `/v1/workflows/approve-terms/run?${q}`, { mode: 'full', target: 'live' });
    assert(run.status === 200, `run ${run.status}: ${short(run.body)}`);
    const runId = run.body.data.runId;

    let asked: any;
    for (let i = 0; i < 60 && !asked; i++) {
        const r = await json('/v1/workflows/pending-inputs', { headers: auth(alice.token) });
        asked = (r.body.data?.inputs ?? []).find((x: any) => x.runId === runId);
        if (!asked) await new Promise((done) => setTimeout(done, 500));
    }
    assert(asked?.about?.value?.body === 'new', `the question is about: ${short(asked)}`);
    const answer = await post(alice.token, `/v1/workflows/approve-terms/runs/${runId}/steps/approve/answer?${q}`, { picks: ['yes'] });
    assert(answer.status === 200, `answer ${answer.status}: ${short(answer.body)}`);
});

await test('a person outside the organism is refused and reads neither text', async () => {
    const r = await json(indexPath(), { headers: auth(bob.token) });
    expectHiddenFromOther(r, 'a person outside the organism reads the index');
    assert(!/Published|Before versions/.test(JSON.stringify(r.body)), `bob read: ${short(r.body)}`);
});

await test('the delete removes the older record with the published copy', async () => {
    const del = await callTool(s, 'aimeat_workspace_object_delete', { organism_id: org, ws, namespace: 'notes', id: ID });
    assert(!del.isError, `delete: ${del.text}`);
    const gone = await readTool({ ids: [ID] });
    assert((gone.missing ?? []).includes(ID), `after the delete: ${short(gone)}`);
});

finish();

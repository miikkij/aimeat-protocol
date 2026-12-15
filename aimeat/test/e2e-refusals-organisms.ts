/**
 * @file test/e2e-refusals-organisms.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The refusal of the organism and workspace routes that no suite refused yet
 *   (check:denial-coverage), asked of each route with the principal its own check is about:
 *   - bob, a signed-in owner who is not a member of the organism, on every route that reads or
 *     changes the organism's workspaces (agent activity, code invitations, graph, participants,
 *     export, engagements, spaces, sections, suggestions, documents, rows, extensions, unarchive);
 *   - carol, a plain member, where the route is for the workspace creator or an admin (the export,
 *     retiring another member's agent, deciding her own suggestion, unarchiving);
 *   - alice's agent holding memory:read only, where the route asks a permission word
 *     (organism:write, memory:write, memory:purge) or the owner role (the Organisms tab).
 *   Each refusal sits beside the rightful caller's same call answering 2xx, and a refused write
 *   leaves the stored state as it was: the document's text, the row, the section index, the
 *   space list, the suggestion's status and the archived record.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-refusals-organisms
 * @version-history
 *   2026-12-15 — Rule 2b: alice's unarchive reads back as t1 in the workspace again.
 *   v1.0.0 — 2026-12-15 — Initial
 */
import { BASE, assert, finish, test } from './helpers/harness.js';
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, type McpAgent } from './helpers/mcp-session.js';

type Body = Record<string, any>;
const stamp = Date.now().toString(36).slice(-6);

/** One call as `token`, answering the status, the error code and the parsed body. */
async function call(method: string, path: string, token: string, body?: unknown): Promise<{ status: number; code: string; body: Body }> {
    const res = await fetch(`${BASE}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    let parsed: Body = {};
    try { parsed = JSON.parse(text) as Body; } catch { /* stays empty */ }
    return { status: res.status, code: String(parsed.error?.code ?? parsed.code ?? ''), body: parsed };
}
const show = (r: { status: number; code: string; body?: Body }) => `${r.status} ${r.code} ${JSON.stringify(r.body?.error ?? '').slice(0, 200)}`;

console.log('\n=== Organism and workspace routes: refusals ===\n');

let alice = { name: '', token: '' };
let bob = { name: '', token: '' };
let carol = { name: '', token: '' };
let agent!: McpAgent;
let org = '';
let ws = '';
let wsArchive = '';
const EXT = `refx${stamp}`;
const root = () => `organism.${org}.w.${ws}`;
const DOC = ['# Plan', '', 'Intro.', '', '## Steps', '', '- one', ''].join('\n');

/** The document as it is stored. */
async function readDoc(): Promise<string> {
    const r = await call('GET', `/v1/memory/${encodeURIComponent(`${root()}.shared.notes.doc-1.draft`)}`, alice.token);
    assert(r.status === 200, `read the document: ${show(r)}`);
    return String(r.body.data.value.markdown);
}
/** The workspace as its creator reads it. */
async function readWs(): Promise<Body> {
    const r = await call('GET', `/v1/organisms/${org}/workspace?ws=${ws}`, alice.token);
    assert(r.status === 200, `read the workspace: ${show(r)}`);
    return r.body.data as Body;
}
const spaceNames = async () => ((await readWs()).manifest?.objectTypes ?? []).map((o: Body) => o.name as string).sort().join(',');

await test('Setup: alice creates an organism with two workspaces, carol is a plain member, bob is not a member', async () => {
    const a = await registerOwner(BASE, `orgrefa${stamp}`);
    const b = await registerOwner(BASE, `orgrefb${stamp}`);
    const c = await registerOwner(BASE, `orgrefc${stamp}`);
    alice = { name: a.name, token: a.token }; bob = { name: b.name, token: b.token }; carol = { name: c.name, token: c.token };
    agent = await makeAgent(BASE, alice, ['memory:read']);

    const o = await call('POST', '/v1/organisms', alice.token, { name: `Refusals ${stamp}`, description: 'x', type: 'project', join_policy: 'invite_only', visibility: 'private' });
    assert(o.status === 201, `organism: ${show(o)}`);
    org = o.body.data.organism.id;
    const w = await call('POST', `/v1/organisms/${org}/workspaces`, alice.token, {
        name: 'Plans', manifest: { objectTypes: [
            { name: 'note', namespace: 'shared.notes', mode: 'document', backing: 'memory', writeRole: 'member', schemaRef: 'schema:note@1' },
            { name: 'task', namespace: 'shared.tasks', mode: 'records', backing: 'memory', writeRole: 'member', schemaRef: 'schema:task@1' },
            { name: 'log', namespace: 'shared.log', mode: 'records', backing: 'rows', writeRole: 'member', schemaRef: 'schema:log@1' },
        ] },
    });
    assert(w.status === 201, `workspace: ${show(w)}`);
    ws = w.body.data.ws;
    const w2 = await call('POST', `/v1/organisms/${org}/workspaces`, alice.token, {
        name: 'Archive', manifest: { objectTypes: [
            { name: 'task', namespace: 'shared.tasks', mode: 'records', backing: 'memory', writeRole: 'member', schemaRef: 'schema:task@1' },
        ] },
    });
    assert(w2.status === 201, `second workspace: ${show(w2)}`);
    wsArchive = w2.body.data.ws;

    const add = await call('POST', `/v1/organisms/${org}/members`, alice.token, { ghii: carol.name });
    assert(add.status === 201, `add carol: ${show(add)}`);
    const grant = await call('POST', `/v1/organisms/${org}/workspace-access/grant`, alice.token, { ws, grantee: carol.name, role: 'contributor' });
    assert(grant.status === 200, `grant carol: ${show(grant)}`);

    const doc = await call('POST', '/v1/memory', alice.token, { key: `${root()}.shared.notes.doc-1.draft`, value: { id: 'doc-1', title: 'Plan', markdown: DOC }, visibility: 'private' });
    assert(doc.status === 201, `document: ${show(doc)}`);
    const row = await call('POST', `/v1/organisms/${org}/workspace/rows/log?ws=${ws}`, alice.token, { row_id: 'r-1', occurred_at: '2026-01-01T00:00:00.000Z', body: { text: 'kept' } });
    assert(row.status === 200, `row: ${show(row)}`);
});

await test('1. the agents\' activity, the code invitations, the graph and the participants: bob is not a member', async () => {
    const act = await call('GET', `/v1/organisms/${org}/agents/activity`, bob.token);
    assert(act.status === 403 && act.code === 'ACCESS_DENIED', `bob reads the agents' activity: ${show(act)}`);
    const ownAct = await call('GET', `/v1/organisms/${org}/agents/activity`, alice.token);
    assert(ownAct.status === 200, `alice reads the agents' activity: ${show(ownAct)}`);

    const codes = await call('GET', `/v1/organisms/${org}/invitations/code`, bob.token);
    assert(codes.status === 403 && codes.code === 'ACCESS_DENIED', `bob reads the code invitations: ${show(codes)}`);
    const ownCodes = await call('GET', `/v1/organisms/${org}/invitations/code`, alice.token);
    assert(ownCodes.status === 200, `alice reads her code invitations: ${show(ownCodes)}`);

    const graph = await call('GET', `/v1/organisms/${org}/workspace/graph?ws=${ws}`, bob.token);
    assert(graph.status === 403 && graph.code === 'ACCESS_DENIED', `bob reads the graph: ${show(graph)}`);
    const ownGraph = await call('GET', `/v1/organisms/${org}/workspace/graph?ws=${ws}`, alice.token);
    assert(ownGraph.status === 200, `alice reads the graph: ${show(ownGraph)}`);

    const people = await call('GET', `/v1/organisms/${org}/workspace/participants?ws=${ws}`, bob.token);
    assert(people.status === 403 && people.code === 'ACCESS_DENIED', `bob reads the participants: ${show(people)}`);
    const ownPeople = await call('GET', `/v1/organisms/${org}/workspace/participants?ws=${ws}`, alice.token);
    assert(ownPeople.status === 200, `alice reads the participants: ${show(ownPeople)}`);
});

await test('2. the workspace export is the creator\'s or an admin\'s: carol (a plain member) and bob are refused', async () => {
    const byCarol = await call('GET', `/v1/organisms/${org}/workspace/export?ws=${ws}&format=base64`, carol.token);
    assert(byCarol.status === 403 && byCarol.code === 'ACCESS_DENIED', `carol exports: ${show(byCarol)}`);
    const byBob = await call('GET', `/v1/organisms/${org}/workspace/export?ws=${ws}&format=base64`, bob.token);
    assert(byBob.status === 403 && byBob.code === 'ACCESS_DENIED', `bob exports: ${show(byBob)}`);
    const own = await call('GET', `/v1/organisms/${org}/workspace/export?ws=${ws}&format=base64`, alice.token);
    assert(own.status === 200 && typeof own.body.data.zip_base64 === 'string', `alice exports: ${show(own)}`);
});

await test('3. the Organisms tab is the owner\'s: alice\'s agent is refused', async () => {
    const r = await call('GET', '/v1/organisms/tab', agent.token);
    assert(r.status === 403 && r.code === 'ACCESS_DENIED', `the agent reads the Organisms tab: ${show(r)}`);
    const own = await call('GET', '/v1/organisms/tab', alice.token);
    assert(own.status === 200 && Array.isArray(own.body.data.mine), `alice reads the Organisms tab: ${show(own)}`);
});

await test('4. a contract engagement: bob may not adopt one, carol may not retire alice\'s agent; alice may do both', async () => {
    const adopt = await call('POST', `/v1/organisms/${org}/workspace/engagements`, bob.token, { ws, agent: agent.gaii });
    assert(adopt.status === 403 && adopt.code === 'ACCESS_DENIED', `bob adopts an engagement: ${show(adopt)}`);
    const own = await call('POST', `/v1/organisms/${org}/workspace/engagements`, alice.token, { ws, agent: agent.name });
    assert(own.status === 200, `alice adopts an engagement for her agent: ${show(own)}`);

    const byCarol = await call('POST', `/v1/organisms/${org}/workspace/engagements/retire`, carol.token, { ws, agent: agent.gaii });
    assert(byCarol.status === 403 && byCarol.code === 'ACCESS_DENIED', `carol retires alice's agent: ${show(byCarol)}`);
    const byBob = await call('POST', `/v1/organisms/${org}/workspace/engagements/retire`, bob.token, { ws, agent: agent.gaii });
    assert(byBob.status === 403 && byBob.code === 'ACCESS_DENIED', `bob retires alice's agent: ${show(byBob)}`);
    const list = await call('GET', `/v1/organisms/${org}/workspace/engagements?ws=${ws}`, alice.token);
    const mine = ((list.body.data?.engagements ?? []) as Body[]).filter(e => e.agent === agent.gaii);
    assert(list.status === 200 && mine.length === 1 && mine[0]!.state === 'active', `the refused retirements left the engagement active: ${show(list)} ${JSON.stringify(mine)}`);
    const retired = await call('POST', `/v1/organisms/${org}/workspace/engagements/retire`, alice.token, { ws, agent: agent.name });
    assert(retired.status === 200, `alice retires her agent's engagement: ${show(retired)}`);
});

await test('5. adding a space and filing sections: bob is refused and nothing changes; alice changes both', async () => {
    const before = await spaceNames();
    const space = await call('POST', `/v1/organisms/${org}/workspace/spaces?ws=${ws}`, bob.token, { spaces: { name: 'ideas', namespace: 'shared.ideas', mode: 'document' } });
    assert(space.status === 403 && space.code === 'ACCESS_DENIED', `bob adds a space: ${show(space)}`);
    const agentSpace = await call('POST', `/v1/organisms/${org}/workspace/spaces?ws=${ws}`, agent.token, { spaces: { name: 'ideas', namespace: 'shared.ideas', mode: 'document' } });
    assert(agentSpace.status === 403 && agentSpace.code === 'SCOPE_DENIED', `the agent without organism:write adds a space: ${show(agentSpace)}`);
    assert(await spaceNames() === before, 'a refused call changed the spaces');
    const own = await call('POST', `/v1/organisms/${org}/workspace/spaces?ws=${ws}`, alice.token, { spaces: { name: 'ideas', namespace: 'shared.ideas', mode: 'document' } });
    assert(own.status === 200 && own.body.data.status === 'applied', `alice adds a space: ${show(own)}`);

    const sections = [{ id: 'sec-a', name: 'Drafts', parentId: null, documents: [] }];
    const sec = await call('PUT', `/v1/organisms/${org}/workspace/sections/note?ws=${ws}`, bob.token, { sections });
    assert(sec.status === 403 && sec.code === 'ACCESS_DENIED', `bob files sections: ${show(sec)}`);
    assert(!((await readWs()).sections?.note ?? []).some((s: Body) => s.id === 'sec-a'), 'bob\'s refused sections landed');
    const ownSec = await call('PUT', `/v1/organisms/${org}/workspace/sections/note?ws=${ws}`, alice.token, { sections });
    assert(ownSec.status === 200 && ownSec.body.data.status === 'applied', `alice files sections: ${show(ownSec)}`);
});

await test('6. a member\'s suggestion: carol may not decide her own, bob may not decide it; alice approves it', async () => {
    const made = await call('POST', `/v1/organisms/${org}/workspace/spaces?ws=${ws}`, carol.token, { spaces: { name: 'later', namespace: 'shared.later', mode: 'document' } });
    assert(made.status === 202 && typeof made.body.data.suggestion?.id === 'string', `carol suggests a space: ${show(made)}`);
    const sid = made.body.data.suggestion.id as string;

    const own = await call('POST', `/v1/organisms/${org}/workspace/suggestions/${sid}`, carol.token, { decision: 'approve' });
    assert(own.status === 403 && own.code === 'ACCESS_DENIED', `carol decides her own suggestion: ${show(own)}`);
    const stranger = await call('POST', `/v1/organisms/${org}/workspace/suggestions/${sid}`, bob.token, { decision: 'approve' });
    assert(stranger.status === 403 && stranger.code === 'ACCESS_DENIED', `bob decides the suggestion: ${show(stranger)}`);
    assert(!(await spaceNames()).split(',').includes('later'), 'a refused decision added the space');

    const decided = await call('POST', `/v1/organisms/${org}/workspace/suggestions/${sid}`, alice.token, { decision: 'approve' });
    assert(decided.status === 200, `alice approves: ${show(decided)}`);
    assert((await spaceNames()).split(',').includes('later'), 'the approved space is in the workspace');
});

await test('7. a document: bob may neither append nor replace a section, nor may alice\'s agent without memory:write; alice may', async () => {
    const append = await call('POST', `/v1/organisms/${org}/workspace/documents/note/doc-1/append?ws=${ws}`, bob.token, { markdown: 'bob was here' });
    assert(append.status === 403 && append.code === 'ACCESS_DENIED', `bob appends: ${show(append)}`);
    const agentAppend = await call('POST', `/v1/organisms/${org}/workspace/documents/note/doc-1/append?ws=${ws}`, agent.token, { markdown: 'agent was here' });
    assert(agentAppend.status === 403 && agentAppend.code === 'SCOPE_DENIED', `the agent appends: ${show(agentAppend)}`);
    const section = await call('POST', `/v1/organisms/${org}/workspace/documents/note/doc-1/section?ws=${ws}`, bob.token, { section: 'Steps', markdown: '## Steps\n\n- bob\n' });
    assert(section.status === 403 && section.code === 'ACCESS_DENIED', `bob replaces a section: ${show(section)}`);
    const agentSection = await call('POST', `/v1/organisms/${org}/workspace/documents/note/doc-1/section?ws=${ws}`, agent.token, { section: 'Steps', markdown: '## Steps\n\n- agent\n' });
    assert(agentSection.status === 403 && agentSection.code === 'SCOPE_DENIED', `the agent replaces a section: ${show(agentSection)}`);
    assert(await readDoc() === DOC, 'a refused call changed the document');

    const ownAppend = await call('POST', `/v1/organisms/${org}/workspace/documents/note/doc-1/append?ws=${ws}`, alice.token, { markdown: 'alice adds a line' });
    assert(ownAppend.status === 200, `alice appends: ${show(ownAppend)}`);
    const ownSection = await call('POST', `/v1/organisms/${org}/workspace/documents/note/doc-1/section?ws=${ws}`, alice.token, { section: 'Steps', markdown: '## Steps\n\n- three\n' });
    assert(ownSection.status === 200, `alice replaces a section: ${show(ownSection)}`);
    assert((await readDoc()).includes('- three'), 'alice\'s section landed');
});

await test('8. deleting rows by age: bob and alice\'s agent without organism:write are refused, the row stays; alice deletes it', async () => {
    const cutoff = encodeURIComponent('2030-01-01T00:00:00.000Z');
    const byBob = await call('DELETE', `/v1/organisms/${org}/workspace/rows/log?ws=${ws}&before=${cutoff}`, bob.token);
    assert(byBob.status === 403 && byBob.code === 'ACCESS_DENIED', `bob deletes rows: ${show(byBob)}`);
    const byAgent = await call('DELETE', `/v1/organisms/${org}/workspace/rows/log?ws=${ws}&before=${cutoff}`, agent.token);
    assert(byAgent.status === 403 && byAgent.code === 'SCOPE_DENIED', `the agent deletes rows: ${show(byAgent)}`);
    const kept = await call('GET', `/v1/organisms/${org}/workspace/rows/log/r-1?ws=${ws}`, alice.token);
    assert(kept.status === 200, `the row stays after the refused deletes: ${show(kept)}`);
    const own = await call('DELETE', `/v1/organisms/${org}/workspace/rows/log?ws=${ws}&before=${cutoff}`, alice.token);
    assert(own.status === 200 && own.body.data.removed === 1, `alice deletes the row: ${show(own)} ${JSON.stringify(own.body.data)}`);
});

await test('9. naming an extension on a space: bob and alice\'s agent are refused and the list stays empty; alice names her own', async () => {
    const manifest = JSON.stringify({
        metadata: { name: EXT, version: '1.0.0', description: 'refusals e2e', author: 'e2e' },
        actions: [{ id: 'noop', method: 'POST', path: '/noop', script: 'noop' }],
        config: { public_access: { default: true } },
        limits: { timeout_ms: 8000, max_api_calls: 5 },
        workspace: { read: true, write: true },
    });
    const inst = await call('POST', '/v1/extensions', alice.token, { manifest, scripts: { noop: 'export default async function(ctx, input){ return { ok: true }; }' } });
    assert(inst.status === 201, `install the extension: ${show(inst)}`);
    const add = [`${alice.name}/${EXT}`];
    const byBob = await call('POST', `/v1/organisms/${org}/workspace/spaces/task/extensions?ws=${ws}`, bob.token, { add });
    assert(byBob.status === 403 && byBob.code === 'ACCESS_DENIED', `bob names an extension: ${show(byBob)}`);
    const byAgent = await call('POST', `/v1/organisms/${org}/workspace/spaces/task/extensions?ws=${ws}`, agent.token, { add });
    assert(byAgent.status === 403 && byAgent.code === 'SCOPE_DENIED', `the agent names an extension: ${show(byAgent)}`);
    const task = ((await readWs()).manifest?.objectTypes ?? []).find((o: Body) => o.name === 'task');
    assert(!task?.extensions?.length, `a refused call named an extension: ${JSON.stringify(task)}`);
    const own = await call('POST', `/v1/organisms/${org}/workspace/spaces/task/extensions?ws=${ws}`, alice.token, { add });
    assert(own.status === 200 && own.body.data.space?.extensions?.length === 1, `alice names her extension: ${show(own)}`);
    await call('DELETE', `/v1/extensions/${EXT}`, alice.token);
});

await test('10. unarchiving a record: bob and carol are refused and the record stays archived; alice restores it', async () => {
    const key = `organism.${org}.w.${wsArchive}.shared.tasks.t1`;
    const rec = await call('POST', '/v1/memory', alice.token, { key, value: { id: 't1', title: 'Archived task' }, visibility: 'private' });
    assert(rec.status === 201, `record: ${show(rec)}`);
    const arch = await call('POST', `/v1/organisms/${org}/archive`, alice.token, { level: 'record', ws: wsArchive, key });
    assert(arch.status === 200 && arch.body.data.archived >= 1, `alice archives the record: ${show(arch)}`);

    const byBob = await call('POST', `/v1/organisms/${org}/unarchive`, bob.token, { level: 'record', ws: wsArchive, key });
    assert(byBob.status === 403 && byBob.code === 'ACCESS_DENIED', `bob unarchives: ${show(byBob)}`);
    const byCarol = await call('POST', `/v1/organisms/${org}/unarchive`, carol.token, { level: 'record', ws: wsArchive, key });
    assert(byCarol.status === 403 && byCarol.code === 'ACCESS_DENIED', `carol unarchives: ${show(byCarol)}`);
    const read = await call('GET', `/v1/organisms/${org}/workspace?ws=${wsArchive}`, alice.token);
    const ids = ((read.body.data?.objects?.task ?? []) as Body[]).map(x => x.id);
    assert(read.status === 200 && !ids.includes('t1'), `a refused unarchive restored the record: ${JSON.stringify(ids)}`);
    const own = await call('POST', `/v1/organisms/${org}/unarchive`, alice.token, { level: 'record', ws: wsArchive, key });
    assert(own.status === 200 && own.body.data.restored >= 1, `alice restores the record: ${show(own)}`);
    const back = await call('GET', `/v1/organisms/${org}/workspace?ws=${wsArchive}`, alice.token);
    assert(((back.body.data?.objects?.task ?? []) as Body[]).some(x => x.id === 't1'), `the restored record reads back: ${show(back)}`);
});

finish();

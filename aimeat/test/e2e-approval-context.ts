/**
 * @file test/e2e-approval-context.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an approval says to the person who decides it (services/organism/approval-context.ts):
 *   an agent's publish that the workspace's AI rules hold is listed with the workspace's name, the
 *   space, the document's title, new or changed, the lines and the headings that changed, and the
 *   agent's own note; asking again with another note replaces the note; a note over 500 characters
 *   is refused on MCP and REST and files nothing; a record names its changed fields; a member who may
 *   not read the workspace sees the approval without the description; a non-member is refused; the
 *   publish review gate stores the note of a person's publish and is described too. An agent's held
 *   delete names its items (a published page, two drafts) or the whole workspace, and a member who
 *   may not read the workspace sees it without the description.
 *   An agent's structure change names the objective it adds by its statement and measures, to a
 *   reader of the workspace only; the approval passes that manifest and no other, through the
 *   workspace update and through the memory write, and only while the stored manifest is the one it
 *   was compared with.
 * @structure t01..t18 in order; each later test reads what the earlier ones made.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=approval-context
 * @version-history
 *   v1.2.0 — 2026-12-12 — t13..t18: an agent's structure change is described and bound to its whole
 *     manifest (wish-hyv-ksynt-pyynt-n-ytt-muutoksen-ja-kelpaa-vain-siihen).
 *   v1.1.0 — 2026-12-07 — t09..t12: a held delete is described (wish-poistopyynt-kertoo-mit-poistetaan).
 *     The agent holds memory:delete and memory:purge for them.
 *   v1.0.0 — 2026-12-07 — Initial (wish-hyv-ksynt-pyynt-kertoo-mit-hyv-ksyt).
 */
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpSession } from './helpers/mcp-session.js';
import { BASE, assert, finish, json, test, expectRefusal } from './helpers/harness.js';

const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const stamp = Date.now().toString(36).slice(-5);
console.log('\n=== What an approval says to its approver E2E ===\n');

let alice!: RegisteredOwner, bob!: RegisteredOwner, carol!: RegisteredOwner;
let orgId = '', wsId = '';
let agent!: { name: string; gaii: string; token: string };
let ai!: McpSession;

const manifest = {
    manifestVersion: '1.0', name: `Handbook ${stamp}`, kind: 'project', status: 'active',
    objectTypes: [
        { name: 'notes', schemaRef: 'schema:notes@1', namespace: 'shared.notes', backing: 'memory', writeRole: 'member', mode: 'document' },
        { name: 'item', schemaRef: 'schema:item@1', namespace: 'shared.items', backing: 'memory', writeRole: 'member', mode: 'records' },
    ],
};
const DOC = `doc-${stamp}`;
const V1 = `# Plan\n\nIntro line.\n\n## Scope\n\nFirst scope line.\nSecond scope line.\n\n## Risks\n\nOne risk.\n`;
const V2 = `# Plan\n\nIntro line.\n\n## Scope\n\nFirst scope line.\nA changed scope line.\nA new scope line.\n\n## Budget\n\nTen euros.\n`;
const writeDoc = (markdown: string) => callTool(ai, 'aimeat_workspace_write', { organism_id: orgId, ws: wsId, space: 'notes', id: DOC, value: { title: `Plan ${stamp}`, markdown } });
const publish = (id: string, namespace: string, note?: string) => callTool(ai, 'aimeat_workspace_publish', { organism_id: orgId, ws: wsId, namespace, id, ...(note !== undefined ? { note } : {}) });
const pendingAs = async (token: string) => {
    const r = await json(`/v1/organisms/${orgId}/approvals?status=pending`, { headers: auth(token) });
    return { status: r.status, list: (r.body?.data?.approvals ?? []) as any[] };
};
const approve = (id: string) => json(`/v1/organisms/${orgId}/approvals/${id}`, { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ decision: 'approve' }) });

await test('t01 setup: alice owns an organism with a document and a record space at L2, bob is a member, alice has an agent', async () => {
    alice = await registerOwner(BASE, `aca${stamp}`);
    bob = await registerOwner(BASE, `acb${stamp}`);
    carol = await registerOwner(BASE, `acc${stamp}`);
    const o = await json('/v1/organisms', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ name: `Approvals ${stamp}`, type: 'project', join_policy: 'open', visibility: 'private' }) });
    assert(o.status === 201, `organism ${o.status} ${JSON.stringify(o.body.error ?? '')}`);
    orgId = o.body.data.organism?.id ?? o.body.data.id;
    const w = await json(`/v1/organisms/${orgId}/workspaces`, { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ name: manifest.name, manifest }) });
    assert(w.status === 201, `workspace ${w.status} ${JSON.stringify(w.body.error ?? '')}`);
    wsId = w.body.data.ws;
    const join = await json(`/v1/organisms/${orgId}/join`, { method: 'POST', headers: auth(bob.token), body: '{}' });
    assert(join.status < 300, `bob joins ${join.status}`);
    const set = await json(`/v1/organisms/${orgId}/workspace?ws=${wsId}`, { method: 'PUT', headers: auth(alice.token), body: JSON.stringify({ agent_policy: { level: 'L2' } }) });
    assert(set.status === 200, `L2 ${set.status} ${JSON.stringify(set.body.error ?? '')}`);
    agent = await makeAgent(BASE, alice, ['organism:read', 'organism:write', 'memory:read', 'memory:write', 'memory:delete', 'memory:purge']);
    ai = await openSession(BASE, agent.token, 'approval-context');
});

let firstId = '';
await test('t02 a held first publish is listed with the workspace, the space, the title, new, its lines and the agent\'s note', async () => {
    const w = await writeDoc(V1);
    assert(!w.isError, `draft: ${w.text.slice(0, 300)}`);
    const p = await publish(DOC, 'notes', 'First version of the plan, for the kickoff.');
    assert(p.isError && p.text.startsWith('AGENT_APPROVAL_REQUIRED'), `held: ${p.text.slice(0, 300)}`);
    const { list } = await pendingAs(alice.token);
    const a = list.find(x => x.action === 'agent-policy:publish');
    assert(a, `an approval: ${JSON.stringify(list).slice(0, 400)}`);
    firstId = a.id;
    const c = a.context;
    assert(c?.act === 'publish' && c.workspace?.id === wsId && c.workspace?.name === manifest.name, `place: ${JSON.stringify(c)}`);
    assert(c.space?.name === 'notes' && c.space?.namespace === 'shared.notes' && c.space?.mode === 'document', `space: ${JSON.stringify(c?.space)}`);
    const item = c.items?.[0];
    assert(item?.id === DOC && item.title === `Plan ${stamp}` && item.state === 'new' && item.published_version === null, `item: ${JSON.stringify(item)}`);
    assert(item.lines_added === 7 && item.lines_removed === 0, `lines of a new page: ${JSON.stringify(item)}`);
    assert(a.arguments?.note === 'First version of the plan, for the kickoff.', `note: ${JSON.stringify(a.arguments)}`);
});

await test('t03 asking again with another note replaces the note; still one approval', async () => {
    const p = await publish(DOC, 'notes', 'Kickoff version, read the scope.');
    assert(p.isError && p.text.startsWith('AGENT_APPROVAL_REQUIRED'), `held again: ${p.text.slice(0, 200)}`);
    const { list } = await pendingAs(alice.token);
    const mine = list.filter(x => x.action === 'agent-policy:publish');
    assert(mine.length === 1 && mine[0].id === firstId && mine[0].arguments?.note === 'Kickoff version, read the scope.', `replaced: ${JSON.stringify(mine.map(x => x.arguments?.note))}`);
});

await test('t04 a note over 500 characters is refused on MCP and on REST, and files nothing', async () => {
    const long = 'x'.repeat(501);
    // The tool's schema refuses it before the handler runs, naming the field.
    const m = await publish(DOC, 'notes', long);
    assert(m.isError && /note/.test(m.text) && /500/.test(m.text), `MCP: ${m.text.slice(0, 200)}`);
    // REST: the contract's request check refuses it first (openapi.yaml, note maxLength 500).
    const r = await json(`/v1/organisms/${orgId}/publish`, { method: 'POST', headers: auth(agent.token), body: JSON.stringify({ ws: wsId, namespace: 'shared.notes', id: DOC, note: long }) });
    expectRefusal(r, 400, 'VALIDATION_ERROR');
    const typed = await json(`/v1/organisms/${orgId}/publish`, { method: 'POST', headers: auth(agent.token), body: JSON.stringify({ ws: wsId, namespace: 'shared.notes', id: DOC, note: 42 }) });
    expectRefusal(typed, 400, 'VALIDATION_ERROR');
    const { list } = await pendingAs(alice.token);
    assert(list.filter(x => x.action === 'agent-policy:publish').length === 1, 'still one approval');
});

// A published page and record that alice made in person: an agent's change to each is asked about for
// the first time, so it waits (an approved ask passes the same ask again for ten minutes).
const PAGE = `page-${stamp}`;
const REC = `rec-${stamp}`;
const inPerson = async (space: string, namespace: string, id: string, value: Record<string, unknown>) => {
    const d = await json(`/v1/organisms/${orgId}/workspace/drafts`, { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ ws: wsId, space, id, value }) });
    assert(d.status === 200, `alice's draft ${id}: ${d.status} ${JSON.stringify(d.body.error ?? '')}`);
    const p = await json(`/v1/organisms/${orgId}/publish`, { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ ws: wsId, namespace, id }) });
    assert(p.status === 200, `alice publishes ${id}: ${p.status} ${JSON.stringify(p.body.error ?? '')}`);
};

await test('t05 an agent\'s change to a published page names the version, the lines and the headings that changed and went', async () => {
    assert((await approve(firstId)).status === 200, 'alice approves the first');
    const done = await publish(DOC, 'notes');
    assert(!done.isError, `the approved publish runs: ${done.text.slice(0, 300)}`);
    await inPerson('notes', 'shared.notes', PAGE, { title: `Page ${stamp}`, markdown: V1 });
    const w = await callTool(ai, 'aimeat_workspace_write', { organism_id: orgId, ws: wsId, space: 'notes', id: PAGE, value: { title: `Page ${stamp}`, markdown: V2 } });
    assert(!w.isError, `the agent's draft: ${w.text.slice(0, 300)}`);
    const p = await publish(PAGE, 'notes', 'Scope rewritten, risks moved to the budget.');
    assert(p.isError && p.text.startsWith('AGENT_APPROVAL_REQUIRED'), `the change is held: ${p.text.slice(0, 200)}`);
    const { list } = await pendingAs(alice.token);
    const a = list.find(x => x.action === 'agent-policy:publish' && x.context?.items?.[0]?.id === PAGE);
    const item = a?.context?.items?.[0];
    assert(item?.state === 'changed' && typeof item.published_version === 'number', `changed: ${JSON.stringify(item)}`);
    assert(item.lines_added === 4 && item.lines_removed === 3, `lines: ${JSON.stringify(item)}`);
    assert(JSON.stringify(item.sections_changed) === JSON.stringify(['Scope', 'Budget']) && JSON.stringify(item.sections_removed) === JSON.stringify(['Risks']), `headings: ${JSON.stringify(item)}`);
    assert(a.arguments?.note === 'Scope rewritten, risks moved to the budget.', 'the second note');
});

await test('t06 an agent\'s change to a published record names the fields that changed', async () => {
    await inPerson('item', 'shared.items', REC, { id: REC, name: 'Chair', status: 'open', price: 10 });
    const w = await callTool(ai, 'aimeat_workspace_write', { organism_id: orgId, ws: wsId, space: 'item', id: REC, value: { id: REC, name: 'Chair', status: 'sold', price: 12 } });
    assert(!w.isError, `the agent's record draft: ${w.text.slice(0, 200)}`);
    const p = await publish(REC, 'item');
    assert(p.isError && p.text.startsWith('AGENT_APPROVAL_REQUIRED'), `the change is held: ${p.text.slice(0, 200)}`);
    const { list } = await pendingAs(alice.token);
    const a = list.find(x => x.context?.items?.[0]?.id === REC);
    const item = a?.context?.items?.[0];
    assert(a?.context?.space?.mode === 'records' && item?.state === 'changed' && item.title === 'Chair', `record: ${JSON.stringify(a?.context)}`);
    assert(JSON.stringify(item.fields_changed) === JSON.stringify(['price', 'status']), `fields, in alphabetical order: ${JSON.stringify(item)}`);
});

await test('t07 a member who may not read the workspace sees the approval without its description; a non-member is refused', async () => {
    // Bob joined the organism and holds no grant of this workspace: its read hides the manifest from him.
    const wsRead = await json(`/v1/organisms/${orgId}/workspace?ws=${wsId}`, { headers: auth(bob.token) });
    assert(wsRead.status === 200 && wsRead.body.data?.manifest === null, `bob reads the workspace: ${wsRead.status} ${JSON.stringify(wsRead.body.data?.manifest ?? null).slice(0, 80)}`);
    const asBob = await pendingAs(bob.token);
    assert(asBob.status === 200, `bob lists: ${asBob.status}`);
    const held = asBob.list.filter(x => x.action === 'agent-policy:publish');
    assert(held.length > 0 && held.every(x => x.context === undefined), `no description for bob: ${JSON.stringify(held.map(x => x.context))}`);
    const asCarol = await json(`/v1/organisms/${orgId}/approvals?status=pending`, { headers: auth(carol.token) });
    expectRefusal(asCarol, 403, 'ACCESS_DENIED');
});

await test('t08 the publish review gate keeps a person\'s note, and the approval is described', async () => {
    const gate = await json('/v1/memory', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ key: `organism.${orgId}.meta.config`, value: { gates: { publish: { enabled: true, approverRole: 'owner' } } }, visibility: 'private' }) });
    assert(gate.status === 200 || gate.status === 201, `gate on ${gate.status} ${JSON.stringify(gate.body.error ?? '')}`);
    const id = `gated-${stamp}`;
    const d = await json(`/v1/organisms/${orgId}/workspace/drafts`, { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ ws: wsId, space: 'notes', id, value: { title: `Gated ${stamp}`, markdown: '# Gated\n\nOne line.\n' } }) });
    assert(d.status === 200, `draft ${d.status} ${JSON.stringify(d.body.error ?? '')}`);
    const p = await json(`/v1/organisms/${orgId}/publish`, { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ ws: wsId, namespace: 'shared.notes', id, note: 'Please check the numbers.' }) });
    assert(p.status === 202 && p.body.data?.approval?.arguments?.note === 'Please check the numbers.', `gated ${p.status} ${JSON.stringify(p.body.data?.approval?.arguments ?? p.body.error)}`);
    const { list } = await pendingAs(alice.token);
    const a = list.find(x => x.action === 'publish' && x.arguments?.instance === id);
    assert(a?.context?.items?.[0]?.title === `Gated ${stamp}` && a.context.items[0].state === 'new' && a.context.workspace?.name === manifest.name, `described: ${JSON.stringify(a?.context)}`);
});

const deletesAs = async (token: string) => (await pendingAs(token)).list.filter(x => x.action === 'agent-policy:delete');

await test('t09 an agent\'s delete of a published page is listed with its title, the place and the published version', async () => {
    const del = await callTool(ai, 'aimeat_workspace_object_delete', { organism_id: orgId, ws: wsId, namespace: 'shared.notes', id: PAGE });
    assert(del.isError && del.text.startsWith('AGENT_APPROVAL_REQUIRED'), `the delete is held: ${del.text.slice(0, 200)}`);
    const a = (await deletesAs(alice.token)).find(x => x.context?.items?.[0]?.id === PAGE);
    const c = a?.context;
    assert(c?.act === 'delete' && c.workspace?.name === manifest.name && c.space?.namespace === 'shared.notes', `place: ${JSON.stringify(c)}`);
    assert(c.items.length === 1 && c.more === 0, `one item: ${JSON.stringify(c)}`);
    const item = c.items[0];
    assert(item.title === `Page ${stamp}` && item.state === 'published' && typeof item.published_version === 'number', `item: ${JSON.stringify(item)}`);
    assert(a.arguments?.target?.key === `organism.${orgId}.w.${wsId}.shared.notes.${PAGE}`, `stored target: ${JSON.stringify(a.arguments?.target)}`);
});

const D1 = `d1-${stamp}`;
const D2 = `d2-${stamp}`;
await test('t10 an agent\'s delete of two drafts names both titles, each a draft only', async () => {
    for (const [id, title] of [[D1, `Draft one ${stamp}`], [D2, `Draft two ${stamp}`]]) {
        const w = await callTool(ai, 'aimeat_workspace_write', { organism_id: orgId, ws: wsId, space: 'notes', id, value: { title, markdown: `# ${title}\n` } });
        assert(!w.isError, `draft ${id}: ${w.text.slice(0, 200)}`);
    }
    const r = await json(`/v1/organisms/${orgId}/workspace/records/delete`, { method: 'POST', headers: auth(agent.token), body: JSON.stringify({ ws: wsId, namespace: 'shared.notes', ids: [D1, D2] }) });
    expectRefusal(r, 403, 'AGENT_APPROVAL_REQUIRED');
    const a = (await deletesAs(alice.token)).find(x => x.context?.items?.some((i: any) => i.id === D1));
    const c = a?.context;
    assert(c?.act === 'delete' && c.items.length === 2 && c.more === 0, `two items: ${JSON.stringify(c)}`);
    const byId = Object.fromEntries(c.items.map((i: any) => [i.id, i]));
    assert(byId[D1]?.title === `Draft one ${stamp}` && byId[D1].state === 'draft' && byId[D1].published_version === null, `first: ${JSON.stringify(byId[D1])}`);
    assert(byId[D2]?.title === `Draft two ${stamp}` && byId[D2].state === 'draft', `second: ${JSON.stringify(byId[D2])}`);
});

await test('t11 an agent\'s delete of the whole workspace is listed as the whole workspace, by its name', async () => {
    const r = await json(`/v1/organisms/${orgId}/workspace?ws=${wsId}`, { method: 'DELETE', headers: auth(agent.token) });
    expectRefusal(r, 403, 'AGENT_APPROVAL_REQUIRED');
    const a = (await deletesAs(alice.token)).find(x => x.context?.whole_workspace === true);
    assert(a?.context?.act === 'delete' && a.context.workspace?.id === wsId && a.context.workspace?.name === manifest.name, `whole: ${JSON.stringify(a?.context)}`);
    assert(Array.isArray(a.context.items) && a.context.items.length === 0 && a.context.space === undefined, `no items: ${JSON.stringify(a.context)}`);
    // The workspace is still there: nothing was deleted while the approval waits.
    const still = await json(`/v1/organisms/${orgId}/workspace?ws=${wsId}`, { headers: auth(alice.token) });
    assert(still.status === 200 && still.body.data?.manifest?.name === manifest.name, `still there: ${still.status}`);
});

await test('t12 a member who may not read the workspace sees the delete approvals without their description', async () => {
    const held = await deletesAs(bob.token);
    assert(held.length >= 3 && held.every(x => x.context === undefined), `no description for bob: ${JSON.stringify(held.map(x => x.context))}`);
});

// An agent's change of the workspace's structure (services/organism/manifest-change.ts): held at L2,
// described by name to a reader of the workspace, and bound to the whole manifest it would write.
const STATEMENT = `Every plan is published within a week ${stamp}`;
const structuresAs = async (token: string) => (await pendingAs(token)).list.filter(x => x.action === 'agent-policy:structure');
const manifestNow = async () => (await json(`/v1/organisms/${orgId}/workspace?ws=${wsId}`, { headers: auth(alice.token) })).body.data.manifest;
const putManifest = (m: unknown) => json(`/v1/organisms/${orgId}/workspace?ws=${wsId}`, { method: 'PUT', headers: auth(agent.token), body: JSON.stringify({ manifest: m }) });
let withObjective: Record<string, unknown> = {};
let structureId = '';

await test('t13 an agent\'s structure change is listed with the objective it adds and its measures; its one line names no objective', async () => {
    const now = await manifestNow();
    withObjective = { ...now, objectives: [{ id: 'weekly', statement: STATEMENT, kpis: [{ name: 'Published plans', kind: 'outcome', unit: 'count', target: { op: '>=', value: 4 } }] }] };
    const r = await putManifest(withObjective);
    expectRefusal(r, 403, 'AGENT_APPROVAL_REQUIRED');
    const a = (await structuresAs(alice.token))[0];
    assert(a, 'a structure approval waits');
    structureId = a.id;
    const c = a.context;
    assert(c?.act === 'structure' && c.workspace?.id === wsId && c.workspace?.name === manifest.name, `place: ${JSON.stringify(c)}`);
    const added = c.change?.objectives?.added ?? [];
    assert(added.length === 1 && added[0].id === 'weekly' && added[0].label === STATEMENT && JSON.stringify(added[0].kpis) === JSON.stringify(['Published plans']), `the objective: ${JSON.stringify(c.change)}`);
    assert(c.change.spaces.added.length === 0 && c.change.spaces.removed.length === 0 && c.change.policy.length === 0, `nothing else: ${JSON.stringify(c.change)}`);
    assert(a.arguments?.change === undefined, 'the stored copy is given as context, not as an argument');
    assert(a.prompt === 'change this workspace: adds 1 objective' && !a.prompt.includes(stamp), `one line: ${a.prompt}`);
});

await test('t14 a member who may not read the workspace sees the structure approval without what it changes', async () => {
    const a = (await structuresAs(bob.token)).find(x => x.id === structureId);
    assert(a && a.context === undefined && a.arguments?.change === undefined, `bob: ${JSON.stringify(a).slice(0, 300)}`);
    assert(!JSON.stringify(a).includes(STATEMENT), 'no objective text reaches bob');
});

await test('t15 refused: after the approval, another manifest with the same AI rules waits again and changes nothing', async () => {
    assert((await approve(structureId)).status === 200, 'alice approves');
    // Before 2026-12-12 the approval was bound to the manifest's AI rules alone, so this passed.
    const other = { ...withObjective, objectTypes: (withObjective.objectTypes as any[]).filter(o => o.name !== 'item') };
    const r = await putManifest(other);
    expectRefusal(r, 403, 'AGENT_APPROVAL_REQUIRED');
    assert(r.body.error?.details?.approval_id && r.body.error.details.approval_id !== structureId, `a new approval: ${JSON.stringify(r.body.error?.details)}`);
    const now = await manifestNow();
    assert((now.objectTypes as any[]).some(o => o.name === 'item') && !now.objectives, `the stored manifest is unchanged: ${JSON.stringify(now).slice(0, 300)}`);
    const waiting = (await structuresAs(alice.token)).find(x => x.id === r.body.error.details.approval_id);
    assert(JSON.stringify(waiting?.context?.change?.spaces?.removed) === JSON.stringify(['item']), `it names the space it removes: ${JSON.stringify(waiting?.context?.change)}`);
});

await test('t16 the approved manifest itself runs', async () => {
    const r = await putManifest(withObjective);
    assert(r.status === 200, `the approved change runs: ${r.status} ${JSON.stringify(r.body.error ?? '')}`);
    const now = await manifestNow();
    assert((now.objectives as any[])?.[0]?.statement === STATEMENT, `written: ${JSON.stringify(now.objectives)}`);
});

await test('t17 a manifest written through the memory write is bound to its value too', async () => {
    const key = `organism.${orgId}.w.${wsId}.meta.manifest`;
    const now = await manifestNow();
    const write = (m: unknown) => json('/v1/memory', { method: 'POST', headers: auth(agent.token), body: JSON.stringify({ key, value: m, visibility: 'private' }) });
    const first = { ...now, objectives: [...(now.objectives as any[]), { id: 'second', statement: `Second ${stamp}` }] };
    const r1 = await write(first);
    expectRefusal(r1, 403, 'AGENT_APPROVAL_REQUIRED');
    const a = (await structuresAs(alice.token)).find(x => x.id === r1.body.error.details.approval_id);
    assert(a?.context?.change?.objectives?.added?.[0]?.label === `Second ${stamp}`, `described: ${JSON.stringify(a?.context)}`);
    assert((await approve(a.id)).status === 200, 'alice approves');
    const r2 = await write({ ...first, objectives: [...(now.objectives as any[]), { id: 'third', statement: `Third ${stamp}` }] });
    expectRefusal(r2, 403, 'AGENT_APPROVAL_REQUIRED');
    const r3 = await write(first);
    assert(r3.status === 200 || r3.status === 201, `the approved value is written: ${r3.status} ${JSON.stringify(r3.body.error ?? '')}`);
});

await test('t18 refused: an approved change waits again when the manifest changed after the approval, and keeps what was added', async () => {
    const now = await manifestNow();
    const asked = { ...now, objectives: [...((now.objectives as any[]) ?? []), { id: 'fourth', statement: `Fourth ${stamp}` }] };
    const r1 = await putManifest(asked);
    expectRefusal(r1, 403, 'AGENT_APPROVAL_REQUIRED');
    assert((await approve(r1.body.error.details.approval_id)).status === 200, 'alice approves');
    // Alice in person adds a space before the agent uses the approval (change-prover run, 2026-12-12).
    const added = await json(`/v1/organisms/${orgId}/workspace?ws=${wsId}`, { method: 'PUT', headers: auth(alice.token), body: JSON.stringify({ add_spaces: [{ name: 'extra', namespace: 'shared.extra', mode: 'records' }] }) });
    assert(added.status === 200, `alice adds a space: ${added.status} ${JSON.stringify(added.body.error ?? '')}`);
    const r2 = await putManifest(asked);
    expectRefusal(r2, 403, 'AGENT_APPROVAL_REQUIRED');
    const waiting = (await structuresAs(alice.token)).find(x => x.id === r2.body.error.details.approval_id);
    assert(JSON.stringify(waiting?.context?.change?.spaces?.removed) === JSON.stringify(['extra']), `it names the space it would remove: ${JSON.stringify(waiting?.context?.change)}`);
    assert(((await manifestNow()).objectTypes as any[]).some(o => o.name === 'extra'), 'the space alice added stays');
});

finish();

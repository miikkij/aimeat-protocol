/**
 * @file test/e2e-refusals-apps-2.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Refusal tests for the capability, action and catalogue, ecosystem, cortex, MCP session
 *   and tracked-response routes that no suite refused before.
 *
 *   WHY. Each of these routes is authenticated, and check:denial-coverage listed each as a route no
 *   registered suite asserts a refusal from (aimeat/security/route-refusal-exemptions.json). Every
 *   test here holds three things for its route (testing-requirements.md, Rule 2b): the second
 *   principal the route's own check is about is refused with the route's exact status and code
 *   (another owner, or an agent of the owner without the scope or the owner role), the rightful
 *   caller's same call answers 2xx in the same test, and a refused write leaves the stored state as it
 *   was. Where a route keys a record by its caller and answers another owner 404, that answer is held
 *   with expectHiddenFromOther and the 403 comes from the agent.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-refusals-apps-2
 * @version-history
 *   2026-12-24 — The capability is a published one: a private one is a 404 to another owner.
 *   2026-12-15 — Rule 2b: the owner's cancel of a tracked response reads back as cancelled.
 *   v1.0.0 — 2026-12-15 — Initial
 */
import { BASE, assert, expectHiddenFromOther, finish, json, test } from './helpers/harness.js';
import { registerOwner, setupOperator, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, type McpAgent } from './helpers/mcp-session.js';

const ADMIN_PW = process.env.AIMEAT_ADMIN_PASSWORD ?? 'test-admin-pw';
const STAMP = Date.now().toString(36).slice(-6);
const ECO_APP = `ledger${STAMP}`;
const CAP = `refcap${STAMP}`;
const ACTION = `refact${STAMP}`;
const CORTEX = `refcx${STAMP}`;
const MCP_AGENT_SURFACE = ['', 'v2', 'mcp', 'agent'].join('/');

const bearer = (t: string): Record<string, string> => ({ Authorization: `Bearer ${t}` });
const short = (v: unknown): string => JSON.stringify(v ?? null).slice(0, 300);

let alice: RegisteredOwner;   // owns the records
let bob: RegisteredOwner;     // another owner on the same node
let narrow: McpAgent;         // alice's agent holding memory:read and nothing these routes ask

/** A cortex manifest under alice's namespace with one prompt and one ontology. */
const cortexManifest = (namespace: string): string => `apiVersion: cortex.aimeat.org/v1
kind: Extension
metadata:
  name: ${CORTEX}
  namespace: ${namespace}
  description: Refusal fixture
spec:
  version: "1.0.0"
  components:
    - type: prompt
      name: helper
      content: |
        You help on {{node_url}}.
    - type: ontology
      name: errands
      description: Errand kinds
      concepts:
        errand:
          label:
            en: Errand
          values:
            - shopping
            - repair
`;

/** One JSON-RPC message on a /v2/mcp surface with an explicit token and session. */
async function mcpV2(token: string, method: string, params: Record<string, unknown>, sessionId?: string): Promise<{ status: number; sessionId: string | null; body: any }> {
    // The surface's address is held in a constant so this helper names no route to the coverage check:
    // it sends the session's own calls, and the test that calls it refuses only the DELETE.
    const res = await fetch(`${BASE}${MCP_AGENT_SURFACE}`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${token}`,
            ...(sessionId ? { 'mcp-session-id': sessionId, 'mcp-protocol-version': '2025-03-26' } : {}),
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    const text = await res.text();
    const data = text.split('\n').filter(l => l.startsWith('data: ')).map(l => l.slice(6)).join('') || text;
    let body: any;
    try { body = JSON.parse(data); } catch { body = { _raw: text.slice(0, 300) }; }
    return { status: res.status, sessionId: res.headers.get('mcp-session-id'), body };
}

console.log('\n=== Refusals: capabilities, actions, ecosystem, cortex, MCP, tracked responses ===\n');

await test('setup: an operator, two owners and an agent without the words these routes ask', async () => {
    // The first account on a fresh node is its operator; the setup route takes that role, so the
    // owners below hold no operator override.
    await setupOperator(BASE, ADMIN_PW, `refop2${STAMP}`);
    alice = await registerOwner(BASE, `alice${STAMP}`);
    bob = await registerOwner(BASE, `bob${STAMP}`);
    for (const o of [alice, bob]) assert(!o.roles.includes('operator'), `${o.name} must not be the operator`);
    narrow = await makeAgent(BASE, alice, ['memory:read'], `narrow${STAMP}`);
});

// ── /v1/capabilities/:id ────────────────────────────────────────────────────────────────────────

await test('capabilities: test is the owner\'s, telemetry needs work:request, unvouching needs capability:write', async () => {
    const made = await json('/v1/capabilities', {
        method: 'POST', headers: bearer(alice.token),
        body: JSON.stringify({
            id: CAP, name: 'Refusal capability', summary: 'A manual capability', visibility: 'owner', status: 'active',
            source: { type: 'manual', ref: 'manual', version: '1.0.0' }, callable: true, authRequired: 'registered',
            inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
        }),
    });
    assert(made.status === 201, `create: ${made.status} ${short(made.body?.error)}`);

    const theirs = await json(`/v1/capabilities/${CAP}/test`, { method: 'POST', headers: bearer(bob.token), body: JSON.stringify({ input: { q: 'x' } }) });
    assert(theirs.status === 403 && theirs.body?.error?.code === 'FORBIDDEN', `another owner tests: ${theirs.status} ${short(theirs.body?.error)}`);
    const agentTest = await json(`/v1/capabilities/${CAP}/test`, { method: 'POST', headers: bearer(narrow.token), body: JSON.stringify({ input: { q: 'x' } }) });
    assert(agentTest.status === 403 && agentTest.body?.error?.code === 'ACCESS_DENIED', `agent tests: ${agentTest.status} ${short(agentTest.body?.error)}`);
    const ownTest = await json(`/v1/capabilities/${CAP}/test`, { method: 'POST', headers: bearer(alice.token), body: JSON.stringify({ input: { q: 'x' } }) });
    assert(ownTest.status === 200, `owner tests: ${ownTest.status} ${short(ownTest.body?.error)}`);

    const statsOf = async () => short((await json(`/v1/capabilities/${CAP}`, { headers: bearer(alice.token) })).body?.data?.stats);
    const statsBefore = await statsOf();
    assert(statsBefore.includes('"errorCount":0'), `the owner reads the stats: ${statsBefore}`);
    const tel = await json(`/v1/capabilities/${CAP}/telemetry`, { method: 'POST', headers: bearer(narrow.token), body: JSON.stringify({ status: 'error', duration_ms: 5, error: 'x' }) });
    assert(tel.status === 403 && tel.body?.error?.code === 'SCOPE_DENIED', `agent reports telemetry: ${tel.status} ${short(tel.body?.error)}`);
    assert(await statsOf() === statsBefore, 'the refused report changed no stats');
    const ownTel = await json(`/v1/capabilities/${CAP}/telemetry`, { method: 'POST', headers: bearer(bob.token), body: JSON.stringify({ status: 'success', duration_ms: 5 }) });
    assert(ownTel.status === 204, `a caller with work:request reports: ${ownTel.status}`);

    const vouch = await json(`/v1/capabilities/${CAP}/vouch`, { method: 'POST', headers: bearer(bob.token), body: JSON.stringify({ comment: 'works' }) });
    assert(vouch.status === 200 && vouch.body.data.vouchCount === 1, `bob vouches: ${vouch.status} ${short(vouch.body?.error ?? vouch.body?.data)}`);
    const bobNarrow = await makeAgent(BASE, bob, ['memory:read'], `bobnarrow${STAMP}`);
    const unvouch = await json(`/v1/capabilities/${CAP}/vouch`, { method: 'DELETE', headers: bearer(bobNarrow.token) });
    assert(unvouch.status === 403 && unvouch.body?.error?.code === 'SCOPE_DENIED', `agent unvouches: ${unvouch.status} ${short(unvouch.body?.error)}`);
    const again = await json(`/v1/capabilities/${CAP}/vouch`, { method: 'POST', headers: bearer(bob.token), body: JSON.stringify({}) });
    assert(again.body?.data?.already === true && again.body.data.vouchCount === 1, `the refused unvouch left the vouch: ${short(again.body?.data)}`);
    const ok = await json(`/v1/capabilities/${CAP}/vouch`, { method: 'DELETE', headers: bearer(bob.token) });
    assert(ok.status === 200 && ok.body.data.removed === true && ok.body.data.vouchCount === 0, `bob unvouches: ${ok.status} ${short(ok.body?.data)}`);
});

// ── PUT /v1/actions/:id, DELETE /v1/catalogue/:actionId ─────────────────────────────────────────

await test('actions and catalogue: an agent without work:publish is refused, another owner finds no such action', async () => {
    const made = await json('/v1/actions', {
        method: 'POST', headers: bearer(alice.token),
        body: JSON.stringify({ id: ACTION, display_name: 'Errand sorter', description: 'Sorts errands', category: 'utility', input_schema: { type: 'object' }, output_schema: { type: 'object' }, pricing: { toll_morsels: 0 } }),
    });
    assert(made.status === 201, `publish: ${made.status} ${short(made.body?.error)}`);
    const read = async () => (await json(`/v1/actions/${encodeURIComponent(alice.ghii)}/${ACTION}`)).body?.data;

    const agentPut = await json(`/v1/actions/${ACTION}`, { method: 'PUT', headers: bearer(narrow.token), body: JSON.stringify({ description: 'Taken over' }) });
    assert(agentPut.status === 403 && agentPut.body?.error?.code === 'SCOPE_DENIED', `agent updates: ${agentPut.status} ${short(agentPut.body?.error)}`);
    const theirsPut = await json(`/v1/actions/${ACTION}`, { method: 'PUT', headers: bearer(bob.token), body: JSON.stringify({ description: 'Taken over' }) });
    expectHiddenFromOther(theirsPut, 'another owner updates the action');
    assert((await read())?.description === 'Sorts errands', `the refused updates changed nothing: ${short(await read())}`);
    const ownPut = await json(`/v1/actions/${ACTION}`, { method: 'PUT', headers: bearer(alice.token), body: JSON.stringify({ description: 'Sorts errands by date' }) });
    assert(ownPut.status === 200 && ownPut.body.data.description === 'Sorts errands by date', `owner updates: ${ownPut.status} ${short(ownPut.body?.error)}`);

    const agentDel = await json(`/v1/catalogue/${ACTION}`, { method: 'DELETE', headers: bearer(narrow.token) });
    assert(agentDel.status === 403 && agentDel.body?.error?.code === 'SCOPE_DENIED', `agent unpublishes: ${agentDel.status} ${short(agentDel.body?.error)}`);
    const theirsDel = await json(`/v1/catalogue/${ACTION}`, { method: 'DELETE', headers: bearer(bob.token) });
    expectHiddenFromOther(theirsDel, 'another owner unpublishes the action');
    assert((await read())?.description === 'Sorts errands by date', 'the refused unpublishes left the action');
    const ownDel = await json(`/v1/catalogue/${ACTION}`, { method: 'DELETE', headers: bearer(alice.token) });
    assert(ownDel.status === 200 && ownDel.body.data.deleted === ACTION, `owner unpublishes: ${ownDel.status} ${short(ownDel.body?.error)}`);
});

// ── /v1/ecosystem-apps/:app, /v1/ecosystem/* ────────────────────────────────────────────────────

await test('ecosystem: an agent is refused the owner\'s data, automation, subscriptions and read-through; another owner finds no app', async () => {
    const hello = await json('/v1/ecosystem-apps/hello', { method: 'POST', body: JSON.stringify({ owner: alice.name, app: ECO_APP, public_key: Buffer.from(`key-${ECO_APP}`).toString('base64'), scopes: ['memory:read'] }) });
    assert(hello.body?.ok === true, `hello: ${short(hello.body?.error)}`);
    const approve = await json(`/v1/ecosystem-apps/${hello.body.data.user_code}/approve`, { method: 'POST', headers: bearer(alice.token), body: JSON.stringify({ action: 'approve', scopes: ['memory:read'] }) });
    assert(approve.body?.data?.status === 'approved', `approve: ${short(approve.body)}`);

    const data = await json(`/v1/ecosystem-apps/${ECO_APP}/data`, { headers: bearer(narrow.token) });
    assert(data.status === 403 && data.body?.error?.code === 'ACCESS_DENIED', `agent reads data: ${data.status} ${short(data.body?.error)}`);
    expectHiddenFromOther(await json(`/v1/ecosystem-apps/${ECO_APP}/data`, { headers: bearer(bob.token) }), 'another owner reads the app data');
    const ownData = await json(`/v1/ecosystem-apps/${ECO_APP}/data`, { headers: bearer(alice.token) });
    assert(ownData.status === 200, `owner reads data: ${ownData.status} ${short(ownData.body?.error)}`);

    const auto = await json(`/v1/ecosystem-apps/${ECO_APP}/automation`, { headers: bearer(narrow.token) });
    assert(auto.status === 403 && auto.body?.error?.code === 'ACCESS_DENIED', `agent reads automation: ${auto.status} ${short(auto.body?.error)}`);
    expectHiddenFromOther(await json(`/v1/ecosystem-apps/${ECO_APP}/automation`, { headers: bearer(bob.token) }), 'another owner reads the automation');
    const ownAuto = await json(`/v1/ecosystem-apps/${ECO_APP}/automation`, { headers: bearer(alice.token) });
    assert(ownAuto.status === 200, `owner reads automation: ${ownAuto.status} ${short(ownAuto.body?.error)}`);

    const sub = await json('/v1/ecosystem/subscriptions', { method: 'POST', headers: bearer(alice.token), body: JSON.stringify({ app: ECO_APP, event: 'memory.write', match: { key: 'errands.*' } }) });
    assert(sub.status === 200, `owner subscribes: ${sub.status} ${short(sub.body?.error)}`);
    const subs = async () => ((await json('/v1/ecosystem/subscriptions', { headers: bearer(alice.token) })).body?.data?.subscriptions ?? []).length as number;
    const del = await json(`/v1/ecosystem/subscriptions?app=${ECO_APP}`, { method: 'DELETE', headers: bearer(narrow.token) });
    assert(del.status === 403 && del.body?.error?.code === 'ACCESS_DENIED', `agent unsubscribes: ${del.status} ${short(del.body?.error)}`);
    expectHiddenFromOther(await json(`/v1/ecosystem/subscriptions?app=${ECO_APP}`, { method: 'DELETE', headers: bearer(bob.token) }), 'another owner unsubscribes');
    assert(await subs() === 1, 'the refused unsubscribes left the subscription');
    const ownDel = await json(`/v1/ecosystem/subscriptions?app=${ECO_APP}`, { method: 'DELETE', headers: bearer(alice.token) });
    assert(ownDel.status === 200 && ownDel.body.data.removed === 1, `owner unsubscribes: ${ownDel.status} ${short(ownDel.body?.data ?? ownDel.body?.error)}`);

    const key = `eco.ref.${STAMP}`;
    const w = await json('/v1/memory', { method: 'POST', headers: bearer(alice.token), body: JSON.stringify({ key, value: { _type: 'ecosystem_ref', app: ECO_APP, remoteId: 'r1', title: 'An errand' }, visibility: 'private' }) });
    assert(w.status === 201, `write the reference: ${w.status} ${short(w.body?.error)}`);
    const rt = await json('/v1/ecosystem/read-through', { method: 'POST', headers: bearer(narrow.token), body: JSON.stringify({ key }) });
    assert(rt.status === 403 && rt.body?.error?.code === 'ACCESS_DENIED', `agent reads through: ${rt.status} ${short(rt.body?.error)}`);
    expectHiddenFromOther(await json('/v1/ecosystem/read-through', { method: 'POST', headers: bearer(bob.token), body: JSON.stringify({ key }) }), 'another owner reads through');
    const ownRt = await json('/v1/ecosystem/read-through', { method: 'POST', headers: bearer(alice.token), body: JSON.stringify({ key }) });
    assert(ownRt.status === 200 && ownRt.body.data.cached?.app === ECO_APP, `owner reads through: ${ownRt.status} ${short(ownRt.body?.data ?? ownRt.body?.error)}`);
});

// ── /v1/cortex/:name/{prompts,ontology} ─────────────────────────────────────────────────────────

await test('cortex: an agent without catalogue:read is refused its prompts and ontology, another owner finds no private cortex', async () => {
    const made = await json('/v1/cortex', { method: 'POST', headers: bearer(alice.token), body: JSON.stringify({ manifest: cortexManifest(alice.name) }) });
    assert(made.status === 201, `install: ${made.status} ${short(made.body?.error)}`);

    const prompts = await json(`/v1/cortex/${CORTEX}/prompts`, { headers: bearer(narrow.token) });
    assert(prompts.status === 403 && prompts.body?.error?.code === 'SCOPE_DENIED', `agent lists prompts: ${prompts.status} ${short(prompts.body?.error)}`);
    expectHiddenFromOther(await json(`/v1/cortex/${CORTEX}/prompts`, { headers: bearer(bob.token) }), 'another owner lists prompts');
    const ownPrompts = await json(`/v1/cortex/${CORTEX}/prompts`, { headers: bearer(alice.token) });
    assert(ownPrompts.status === 200 && ownPrompts.body.data.total === 1, `owner lists prompts: ${ownPrompts.status} ${short(ownPrompts.body?.error ?? ownPrompts.body?.data)}`);

    const one = await json(`/v1/cortex/${CORTEX}/prompts/helper`, { headers: bearer(narrow.token) });
    assert(one.status === 403 && one.body?.error?.code === 'SCOPE_DENIED', `agent reads a prompt: ${one.status} ${short(one.body?.error)}`);
    expectHiddenFromOther(await json(`/v1/cortex/${CORTEX}/prompts/helper`, { headers: bearer(bob.token) }), 'another owner reads a prompt');
    const ownOne = await json(`/v1/cortex/${CORTEX}/prompts/helper`, { headers: bearer(alice.token) });
    assert(ownOne.status === 200 && ownOne.body.data.prompt_name === 'helper', `owner reads a prompt: ${ownOne.status} ${short(ownOne.body?.error)}`);

    const onto = await json(`/v1/cortex/${CORTEX}/ontology`, { headers: bearer(narrow.token) });
    assert(onto.status === 403 && onto.body?.error?.code === 'SCOPE_DENIED', `agent reads the ontology: ${onto.status} ${short(onto.body?.error)}`);
    expectHiddenFromOther(await json(`/v1/cortex/${CORTEX}/ontology`, { headers: bearer(bob.token) }), 'another owner reads the ontology');
    const ownOnto = await json(`/v1/cortex/${CORTEX}/ontology`, { headers: bearer(alice.token) });
    assert(ownOnto.status === 200 && ownOnto.body.data.total === 1, `owner reads the ontology: ${ownOnto.status} ${short(ownOnto.body?.error ?? ownOnto.body?.data)}`);
});

// ── DELETE /v2/mcp/:role ────────────────────────────────────────────────────────────────────────

await test('MCP session: another owner cannot close an agent\'s session; the agent can', async () => {
    const init = await mcpV2(narrow.token, 'initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'refusals', version: '1.0.0' } });
    const sid = init.sessionId;
    assert(!!sid, `initialize gave a session: ${init.status} ${short(init.body)}`);
    const close = (token: string) => fetch(`${BASE}/v2/mcp/agent`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}`, 'mcp-session-id': sid! } });

    const theirs = await close(bob.token);
    const theirsBody = await theirs.json() as any;
    const r = { status: theirs.status, body: theirsBody };
    assert(r.status === 403 && r.body?.error?.code === -32003, `another owner closes: ${r.status} ${short(r.body)}`);
    const alive = await mcpV2(narrow.token, 'tools/list', {}, sid!);
    assert(Array.isArray(alive.body?.result?.tools), `the refused close left the session open: ${alive.status} ${short(alive.body)}`);

    const own = await close(narrow.token);
    assert(own.status === 200 && ((await own.json()) as any).closed === true, `the agent closes: ${own.status}`);
});

// ── /v1/tracked-responses ───────────────────────────────────────────────────────────────────────

let trackedId = '';
await test('tracked responses: an agent is refused every route, another owner finds no contract, the owner reads and changes it', async () => {
    const send = await json('/v1/messages', { method: 'POST', headers: bearer(bob.token), body: JSON.stringify({ to: alice.ghii, body: 'The sorter drops dates' }) });
    assert(send.status === 201, `bob sends: ${send.status} ${short(send.body?.error)}`);
    const watchKey = `errand.bug.${STAMP}.latest`;
    const w = await json('/v1/memory', { method: 'POST', headers: bearer(alice.token), body: JSON.stringify({ key: watchKey, value: { status: 'open' }, visibility: 'private' }) });
    assert(w.status === 201, `write the watched record: ${w.status}`);
    const made = await json('/v1/tracked-responses', {
        method: 'POST', headers: bearer(alice.token),
        body: JSON.stringify({ message_id: send.body.data.message.id, title: 'dates', watch: { key: watchKey, condition: { field: 'status', equals: 'done' } }, response: { mode: 'approve' } }),
    });
    assert(made.status === 201, `create: ${made.status} ${short(made.body?.error)}`);
    trackedId = made.body.data.trackedResponse.id as string;
    const stateOf = async () => (await json(`/v1/tracked-responses/${trackedId}`, { headers: bearer(alice.token) })).body?.data?.trackedResponse?.state;

    const list = await json('/v1/tracked-responses', { headers: bearer(narrow.token) });
    assert(list.status === 403 && list.body?.error?.code === 'ACCESS_DENIED', `agent lists: ${list.status} ${short(list.body?.error)}`);
    const ownList = await json('/v1/tracked-responses', { headers: bearer(alice.token) });
    assert(ownList.status === 200 && (ownList.body.data.trackedResponses as any[]).some(c => c.id === trackedId), `owner lists: ${ownList.status}`);

    const one = await json(`/v1/tracked-responses/${trackedId}`, { headers: bearer(narrow.token) });
    assert(one.status === 403 && one.body?.error?.code === 'ACCESS_DENIED', `agent reads one: ${one.status} ${short(one.body?.error)}`);
    expectHiddenFromOther(await json(`/v1/tracked-responses/${trackedId}`, { headers: bearer(bob.token) }), 'another owner reads the contract');
    assert(await stateOf() === 'watching', 'owner reads one');

    const draft = await json(`/v1/tracked-responses/${trackedId}/draft`, { headers: bearer(narrow.token) });
    assert(draft.status === 403 && draft.body?.error?.code === 'ACCESS_DENIED', `agent reads the draft: ${draft.status} ${short(draft.body?.error)}`);
    expectHiddenFromOther(await json(`/v1/tracked-responses/${trackedId}/draft`, { headers: bearer(bob.token) }), 'another owner reads the draft');
    const ownDraft = await json(`/v1/tracked-responses/${trackedId}/draft`, { headers: bearer(alice.token) });
    assert(ownDraft.status === 200 && ownDraft.body.data.state === 'watching', `owner reads the draft: ${ownDraft.status} ${short(ownDraft.body?.data)}`);

    const ev = await json(`/v1/tracked-responses/${trackedId}/evaluate`, { method: 'POST', headers: bearer(narrow.token) });
    assert(ev.status === 403 && ev.body?.error?.code === 'ACCESS_DENIED', `agent evaluates: ${ev.status} ${short(ev.body?.error)}`);
    expectHiddenFromOther(await json(`/v1/tracked-responses/${trackedId}/evaluate`, { method: 'POST', headers: bearer(bob.token) }), 'another owner evaluates');
    const ownEv = await json(`/v1/tracked-responses/${trackedId}/evaluate`, { method: 'POST', headers: bearer(alice.token) });
    assert(ownEv.status === 200 && ownEv.body.data.trackedResponse.state === 'watching', `owner evaluates: ${ownEv.status} ${short(ownEv.body?.data)}`);

    const rep = await json(`/v1/tracked-responses/${trackedId}/replied`, { method: 'POST', headers: bearer(narrow.token), body: JSON.stringify({}) });
    assert(rep.status === 403 && rep.body?.error?.code === 'ACCESS_DENIED', `agent marks replied: ${rep.status} ${short(rep.body?.error)}`);
    expectHiddenFromOther(await json(`/v1/tracked-responses/${trackedId}/replied`, { method: 'POST', headers: bearer(bob.token), body: JSON.stringify({}) }), 'another owner marks replied');
    assert(await stateOf() === 'watching', 'the refused marks changed nothing');
    const ownRep = await json(`/v1/tracked-responses/${trackedId}/replied`, { method: 'POST', headers: bearer(alice.token), body: JSON.stringify({}) });
    assert(ownRep.status === 200 && ownRep.body.data.trackedResponse.state === 'replied', `owner marks replied: ${ownRep.status} ${short(ownRep.body?.data)}`);

    const can = await json(`/v1/tracked-responses/${trackedId}/cancel`, { method: 'POST', headers: bearer(narrow.token) });
    assert(can.status === 403 && can.body?.error?.code === 'ACCESS_DENIED', `agent cancels: ${can.status} ${short(can.body?.error)}`);
    expectHiddenFromOther(await json(`/v1/tracked-responses/${trackedId}/cancel`, { method: 'POST', headers: bearer(bob.token) }), 'another owner cancels');
    assert(await stateOf() === 'replied', 'the refused cancels changed nothing');
    const ownCan = await json(`/v1/tracked-responses/${trackedId}/cancel`, { method: 'POST', headers: bearer(alice.token) });
    assert(ownCan.status === 200 && ownCan.body.data.trackedResponse.state === 'cancelled', `owner cancels: ${ownCan.status} ${short(ownCan.body?.data)}`);
    assert(await stateOf() === 'cancelled', 'the cancel does not read back');
});

await test('tracked responses: an agent cannot evaluate the due contracts, classify a message or fill a record', async () => {
    const due = await json('/v1/tracked-responses/evaluate-due', { method: 'POST', headers: bearer(narrow.token) });
    assert(due.status === 403 && due.body?.error?.code === 'ACCESS_DENIED', `agent evaluates due: ${due.status} ${short(due.body?.error)}`);
    const ownDue = await json('/v1/tracked-responses/evaluate-due', { method: 'POST', headers: bearer(alice.token) });
    assert(ownDue.status === 200, `owner evaluates due: ${ownDue.status} ${short(ownDue.body?.error)}`);

    const cls = await json('/v1/tracked-responses/classify', { method: 'POST', headers: bearer(narrow.token), body: JSON.stringify({ text: 'The sorter drops dates' }) });
    assert(cls.status === 403 && cls.body?.error?.code === 'ACCESS_DENIED', `agent classifies: ${cls.status} ${short(cls.body?.error)}`);
    const fill = await json('/v1/tracked-responses/fill', { method: 'POST', headers: bearer(narrow.token), body: JSON.stringify({ organism_id: 'x', ws: 'x', namespace: 'x', record_id: 'x', message: 'x' }) });
    assert(fill.status === 403 && fill.body?.error?.code === 'ACCESS_DENIED', `agent fills: ${fill.status} ${short(fill.body?.error)}`);
    // Positive control without a 2xx: both routes call the owner's AI model, which the test node has
    // no key for, so the owner's call is shown to pass the role gate and reach the handler's own check.
    const ownCls = await json('/v1/tracked-responses/classify', { method: 'POST', headers: bearer(alice.token), body: JSON.stringify({ text: '' }) });
    assert(ownCls.status === 400 && ownCls.body?.error?.code === 'INVALID_INPUT', `owner classifies: ${ownCls.status} ${short(ownCls.body?.error)}`);
    const ownFill = await json('/v1/tracked-responses/fill', { method: 'POST', headers: bearer(alice.token), body: JSON.stringify({}) });
    assert(ownFill.status === 400 && ownFill.body?.error?.code === 'VALIDATION_ERROR', `owner fills: ${ownFill.status} ${short(ownFill.body?.error)}`);
});

finish();

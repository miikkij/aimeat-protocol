/**
 * @file test/e2e-refusals-agents-2.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The refusal of a SECOND principal on the account-level agent routes, the chat
 *   instances, the open items and presence, where no registered suite refused one yet: the agent
 *   connectors (list, rename, forget), the agent-to-agent turns and a task by id, the sign-in
 *   migration preview, the decline of an agent proposal, the model key test, the purchase limit, the
 *   mail read-through, the skill links, the schedules, the workplace, a chat instance by id, the open
 *   items (add, change, switch off, count, stats) and presence (own, batch, one). Each test holds
 *   three things together: the principal the route's own check is about is refused with the route's
 *   exact code (an agent of the owner without the scope or the role; another owner where the record
 *   is per account, as the 404 of a missing record), the owner's same call passes, and a refused write
 *   leaves the stored state as it was. Why: a route that refuses nobody in a suite can lose its check
 *   without a red test.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-refusals-agents-2
 * @version-history
 *   2026-12-16 — Values compared as JSON go through sameJson, so the key order PostgreSQL gives a JSONB value no longer counts (check:json-text-compare).
 *   v1.0.0 — 2026-12-15 — Initial
 */
import { registerOwner, setupOperator } from './helpers/owner-login.js';
import { BASE, assert, expectHiddenFromOther, finish, json, test, type JsonResponse } from './helpers/harness.js';
import { makeAgent } from './helpers/mcp-session.js';
import { sameJson } from './helpers/same-json.js';

const ADMIN_PW = process.env.AIMEAT_ADMIN_PASSWORD ?? 'test-admin-pw';
const STAMP = Date.now().toString(36).slice(-6);

interface Who { name: string; token: string }

/** One request as `who`, with a JSON body when one is given. */
const call = (who: Who, method: string, path: string, body?: unknown): Promise<JsonResponse> =>
    json(path, { method, headers: { Authorization: `Bearer ${who.token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
/** The status and the error, for a failure line. */
const why = (r: JsonResponse): string => `${r.status} ${JSON.stringify(r.body?.error ?? r.body).slice(0, 300)}`;

const DEF = {
    agent_name: 'placeholder',
    agents: [{ role: 'Reporter', goal: 'report', backstory: 'You report.', allow_delegation: false, tools: ['memory'] }],
    tasks: [{ id: 'report', description: 'Report on this: {{ctx.prompt}}', expected_output: 'a report', agent: 'Reporter' }],
};

let A: Who = { name: '', token: '' };       // the owner
let aGhii = '';
let B: Who = { name: '', token: '' };       // another owner on the same node
let bare: Who = { name: '', token: '' };    // an agent of A holding storage:read only
let reader: Who = { name: '', token: '' };  // an agent of A holding social:read, not social:write
let T = '';                                 // A's target agent, by its bare name
let tGaii = '';
let M = '';                                 // A's agent that may use connected accounts
let W = '';                                 // A's worker agent, for the workplace

/** A's agent list entry for one agent. */
async function agentRow(name: string): Promise<any> {
    const r = await call(A, 'GET', '/v1/agents');
    assert(r.status === 200, `agent list: ${why(r)}`);
    return (r.body.data.agents as any[]).find(a => a.name === name);
}

console.log('\n=== Refusals: account-level agent routes, chat instances, open items, presence ===\n');

await test('setup: an operator, owner A with agents of narrow scopes, owner B', async () => {
    await setupOperator(BASE, ADMIN_PW, `rfbop${STAMP}`);
    const a = await registerOwner(BASE, `rfbalice${STAMP}`);
    const b = await registerOwner(BASE, `rfbbob${STAMP}`);
    A = { name: a.name, token: a.token };
    aGhii = a.ghii;
    B = { name: b.name, token: b.token };
    const target = await makeAgent(BASE, A, ['memory:read'], `rfbt${STAMP}`);
    T = target.name;
    tGaii = target.gaii;
    const b0 = await makeAgent(BASE, A, ['storage:read'], `rfbs${STAMP}`);
    bare = { name: b0.name, token: b0.token };
    const r0 = await makeAgent(BASE, A, ['social:read'], `rfbr${STAMP}`);
    reader = { name: r0.name, token: r0.token };
    M = (await makeAgent(BASE, A, ['connections:use'], `rfbm${STAMP}`)).name;
    // A worker (an agent with a run mode) is what the home lists with the place its work goes to.
    W = (await makeAgent(BASE, A, ['memory:read'], `rfbw${STAMP}`)).name;
    const mode = await call(A, 'PATCH', `/v1/agents/${W}/run-mode`, { run_mode: 'spawn' });
    assert(mode.status === 200, `run mode: ${why(mode)}`);
});

await test('the agent connectors: list, rename and forget refuse an agent without memory:read or agent:write', async () => {
    const list = await call(bare, 'GET', '/v1/agents/v2/connectors');
    assert(list.status === 403 && list.body?.error?.code === 'SCOPE_DENIED', `agent connector list: ${why(list)}`);
    const listA = await call(A, 'GET', '/v1/agents/v2/connectors');
    assert(listA.status === 200, `owner connector list: ${why(listA)}`);

    const rename = await call(bare, 'PATCH', '/v1/agents/v2/connectors/laptop-1', { name: 'hijacked' });
    assert(rename.status === 403 && rename.body?.error?.code === 'SCOPE_DENIED', `agent connector rename: ${why(rename)}`);
    const forget = await call(bare, 'DELETE', '/v1/agents/v2/connectors/laptop-1');
    assert(forget.status === 403 && forget.body?.error?.code === 'SCOPE_DENIED', `agent connector forget: ${why(forget)}`);
    // A connector exists only once an agent runtime has dialled the tunnel; the owner's calls pass
    // the gate and find no such connector.
    const renameA = await call(A, 'PATCH', '/v1/agents/v2/connectors/laptop-1', { name: 'Laptop' });
    assert(renameA.status === 404, `owner connector rename: ${why(renameA)}`);
    const forgetA = await call(A, 'DELETE', '/v1/agents/v2/connectors/laptop-1');
    assert(forgetA.status === 404, `owner connector forget: ${why(forgetA)}`);
    const after = await call(A, 'GET', '/v1/agents/v2/connectors');
    assert(sameJson(after.body?.data, listA.body?.data), 'the connector list is unchanged');
});

await test('agent-to-agent turns and a task by id refuse an agent without the read scope', async () => {
    const sent = await call(A, 'POST', '/v1/agents/v2/messages', { to: tGaii, parts: [{ kind: 'text', text: 'Weekly numbers are in.' }] });
    assert(sent.status === 201, `owner turn: ${why(sent)}`);
    const messageId = sent.body.data.message.messageId as string;

    const list = await call(bare, 'GET', '/v1/agents/v2/messages');
    assert(list.status === 403 && list.body?.error?.code === 'SCOPE_DENIED', `agent turn list: ${why(list)}`);
    const listA = await call(A, 'GET', '/v1/agents/v2/messages');
    assert(listA.status === 200 && (listA.body.data.messages as any[]).some(m => m.messageId === messageId), `owner turn list: ${why(listA)}`);

    const one = await call(bare, 'GET', `/v1/agents/v2/messages/${messageId}`);
    assert(one.status === 403 && one.body?.error?.code === 'SCOPE_DENIED', `agent turn read: ${why(one)}`);
    expectHiddenFromOther(await call(B, 'GET', `/v1/agents/v2/messages/${messageId}`), 'other owner turn read');
    const oneA = await call(A, 'GET', `/v1/agents/v2/messages/${messageId}`);
    assert(oneA.status === 200, `owner turn read: ${why(oneA)}`);

    const made = await call(A, 'POST', '/v1/agents/v2/tasks', { assignedTo: tGaii, input: [{ kind: 'text', text: 'Sum the week.' }] });
    assert(made.status === 201, `owner v2 task: ${why(made)}`);
    const taskId = made.body.data.task.taskId as string;
    const task = await call(bare, 'GET', `/v1/agents/v2/tasks/${taskId}`);
    assert(task.status === 403 && task.body?.error?.code === 'SCOPE_DENIED', `agent v2 task read: ${why(task)}`);
    expectHiddenFromOther(await call(B, 'GET', `/v1/agents/v2/tasks/${taskId}`), 'other owner v2 task read');
    const taskA = await call(A, 'GET', `/v1/agents/v2/tasks/${taskId}`);
    assert(taskA.status === 200, `owner v2 task read: ${why(taskA)}`);
});

await test('the sign-in migration preview refuses an agent without agent:read', async () => {
    const r = await call(bare, 'GET', '/v1/agents/v2/migrate');
    assert(r.status === 403 && r.body?.error?.code === 'SCOPE_DENIED', `agent migrate preview: ${why(r)}`);
    const rA = await call(A, 'GET', '/v1/agents/v2/migrate');
    assert(rA.status === 200, `owner migrate preview: ${why(rA)}`);
});

await test('declining an agent proposal is the owner\'s own: an agent is refused and the proposal stays open', async () => {
    const p = await call(A, 'POST', '/v1/agents/v2/agent-proposals', {
        name: `rfbp${STAMP}`, purpose: 'Reads the morning news and writes a short summary.', scopes: ['memory:read'], crew_def: DEF,
    });
    assert(p.status === 201, `owner proposal: ${why(p)}`);
    const id = p.body.data.proposal.id as string;

    const r = await call(bare, 'POST', `/v1/agents/v2/agent-proposals/${id}/decline`, {});
    assert(r.status === 403 && r.body?.error?.code === 'ACCESS_DENIED', `agent decline: ${why(r)}`);
    expectHiddenFromOther(await call(B, 'POST', `/v1/agents/v2/agent-proposals/${id}/decline`, {}), 'other owner decline');
    const open = (await call(A, 'GET', '/v1/agents/v2/agent-proposals')).body?.data?.proposals as any[] ?? [];
    assert(open.find(x => x.id === id)?.state === 'proposed', `the proposal after the refusals: ${JSON.stringify(open.find(x => x.id === id))}`);

    const rA = await call(A, 'POST', `/v1/agents/v2/agent-proposals/${id}/decline`, {});
    assert(rA.status === 200 && rA.body?.data?.declined === true, `owner decline: ${why(rA)}`);
});

await test('the model key test and the purchase limit: an agent is refused, and a refused limit is not stored', async () => {
    const keyTest = await call(bare, 'POST', `/v1/agents/${T}/ai-keys/decide/test`, {});
    assert(keyTest.status === 403 && keyTest.body?.error?.code === 'ACCESS_DENIED', `agent key test: ${why(keyTest)}`);
    const keyTestA = await call(A, 'POST', `/v1/agents/${T}/ai-keys/decide/test`, {});
    assert(keyTestA.status === 200, `owner key test: ${why(keyTestA)}`);

    const set = await call(A, 'PUT', `/v1/agents/${T}/purchase-limit`, { currency: 'EUR', per_day: 20 });
    assert(set.status === 200, `owner purchase limit: ${why(set)}`);
    const put = await call(bare, 'PUT', `/v1/agents/${T}/purchase-limit`, { currency: 'EUR', per_day: 9999 });
    assert(put.status === 403 && put.body?.error?.code === 'ACCESS_DENIED', `agent purchase limit: ${why(put)}`);
    const get = await call(bare, 'GET', `/v1/agents/${T}/purchase-limit`);
    assert(get.status === 403 && get.body?.error?.code === 'SCOPE_DENIED', `agent purchase limit read: ${why(get)}`);
    expectHiddenFromOther(await call(B, 'GET', `/v1/agents/${encodeURIComponent(tGaii)}/purchase-limit`), 'other owner purchase limit read');
    const read = await call(A, 'GET', `/v1/agents/${T}/purchase-limit`);
    const eur = (read.body?.data?.limits as any[] ?? []).find(l => l.currency === 'EUR');
    assert(read.status === 200 && eur?.per_day === 20, `the limit after the refusals: ${why(read)}`);
});

await test('the mail read-through is the owner\'s own: an agent neither grants nor removes it', async () => {
    const grant = await call(bare, 'POST', `/v1/agents/${M}/read-through`, {});
    assert(grant.status === 403 && grant.body?.error?.code === 'ACCESS_DENIED', `agent read-through grant: ${why(grant)}`);
    const before = await agentRow(M);
    assert(!(before?.default_scopes as string[]).includes('connections:read-through'), `scopes after the refusal: ${JSON.stringify(before?.default_scopes)}`);

    const grantA = await call(A, 'POST', `/v1/agents/${M}/read-through`, {});
    assert(grantA.status === 200 && grantA.body?.data?.added === true, `owner read-through grant: ${why(grantA)}`);

    const remove = await call(bare, 'DELETE', `/v1/agents/${M}/read-through`);
    assert(remove.status === 403 && remove.body?.error?.code === 'ACCESS_DENIED', `agent read-through removal: ${why(remove)}`);
    const kept = await agentRow(M);
    assert((kept?.default_scopes as string[]).includes('connections:read-through'), `scopes after the refused removal: ${JSON.stringify(kept?.default_scopes)}`);

    const removeA = await call(A, 'DELETE', `/v1/agents/${M}/read-through`);
    assert(removeA.status === 200 && removeA.body?.data?.removed === true, `owner read-through removal: ${why(removeA)}`);
});

await test('skill links: an agent without memory:read or memory:write neither reads, adds nor removes one', async () => {
    const skill = `rfb-brief-${STAMP}`;
    const md = `---\nname: ${skill}\ndescription: Use when the refusal suite asks for a brief.\n---\n\n# ${skill}\n\nSteps.\n`;
    const pub = await call(A, 'POST', '/v1/skills', { skill_md: md, files: {} });
    assert(pub.status === 201, `owner skill publish: ${why(pub)}`);
    const ref = `user:${A.name}/${skill}`;

    const add = await call(bare, 'POST', `/v1/agents/${T}/skills`, { ref });
    assert(add.status === 403 && add.body?.error?.code === 'SCOPE_DENIED', `agent skill link: ${why(add)}`);
    const linksBefore = await call(A, 'GET', `/v1/agents/${T}/skills/links`);
    assert(linksBefore.status === 200 && (linksBefore.body.data.links as any[]).length === 0, `links after the refused link: ${why(linksBefore)}`);

    const addA = await call(A, 'POST', `/v1/agents/${T}/skills`, { ref });
    assert(addA.status === 200 && (addA.body.data.links as any[]).length === 1, `owner skill link: ${why(addA)}`);

    const links = await call(bare, 'GET', `/v1/agents/${T}/skills/links`);
    assert(links.status === 403 && links.body?.error?.code === 'SCOPE_DENIED', `agent skill links read: ${why(links)}`);
    const unlink = await call(bare, 'DELETE', `/v1/agents/${T}/skills`, { ref });
    assert(unlink.status === 403 && unlink.body?.error?.code === 'SCOPE_DENIED', `agent skill unlink: ${why(unlink)}`);
    const linksKept = await call(A, 'GET', `/v1/agents/${T}/skills/links`);
    assert((linksKept.body?.data?.links as any[] ?? []).length === 1, `links after the refused unlink: ${why(linksKept)}`);

    const unlinkA = await call(A, 'DELETE', `/v1/agents/${T}/skills`, { ref });
    assert(unlinkA.status === 200 && (unlinkA.body.data.links as any[]).length === 0, `owner skill unlink: ${why(unlinkA)}`);
});

await test('the agent\'s schedules and workplace: an agent without the scope is refused and the workplace stays', async () => {
    const schedules = await call(bare, 'GET', `/v1/agents/${T}/schedules`);
    assert(schedules.status === 403 && schedules.body?.error?.code === 'SCOPE_DENIED', `agent schedules read: ${why(schedules)}`);
    const schedulesA = await call(A, 'GET', `/v1/agents/${T}/schedules`);
    assert(schedulesA.status === 200, `owner schedules read: ${why(schedulesA)}`);

    const ws = 'ws-refusals';
    const o = await call(A, 'POST', '/v1/organisms', { name: `Desk ${STAMP}`, description: 'x', type: 'project', join_policy: 'invite', visibility: 'private' });
    assert(o.status === 201, `organism: ${why(o)}`);
    const orgId = o.body.data.organism.id as string;
    const reg = await call(A, 'POST', '/v1/memory', {
        key: `organism.${orgId}.meta.workspaces`, visibility: 'private',
        value: { workspaces: [{ id: ws, name: 'Morning', createdAt: new Date().toISOString(), createdBy: A.name }] },
    });
    assert(reg.status === 201, `workspace registry: ${why(reg)}`);
    const place = await call(A, 'PUT', `/v1/agents/${W}/workplace`, { organism_id: orgId, workspace_id: ws });
    assert(place.status === 200, `owner workplace: ${why(place)}`);
    const goesTo = async () => ((await call(A, 'GET', `/v1/home/agents?agent=${W}`)).body?.data?.workers ?? [])[0]?.work_goes_to ?? null;

    const clear = await call(bare, 'DELETE', `/v1/agents/${W}/workplace`);
    assert(clear.status === 403 && clear.body?.error?.code === 'SCOPE_DENIED', `agent workplace clear: ${why(clear)}`);
    const kept = await goesTo();
    assert(kept?.workspace_id === ws, `the workplace after the refusal: ${JSON.stringify(kept)}`);

    const clearA = await call(A, 'DELETE', `/v1/agents/${W}/workplace`);
    assert(clearA.status === 200, `owner workplace clear: ${why(clearA)}`);
    assert(!(await goesTo()), 'the owner\'s clear took the workplace away');
});

// Registering a chat instance answers per caller (each account registers its own), so it stays out
// of the refusal block below, which would otherwise name it.
let chatId = '';
await test('setup: owner A registers a chat instance', async () => {
    const made = await call(A, 'POST', '/v1/chat-instances', { platform: 'claude', app_name: `rfb-${STAMP}` });
    assert(made.status === 201, `owner chat instance: ${why(made)}`);
    chatId = encodeURIComponent(made.body.data.chat_instance.id as string);
});

await test('a chat instance by id: an agent without the scope is refused, another owner finds none, and it stays', async () => {
    const id = chatId;
    const read = await call(bare, 'GET', `/v1/chat-instances/${id}`);
    assert(read.status === 403 && read.body?.error?.code === 'SCOPE_DENIED', `agent chat instance read: ${why(read)}`);
    expectHiddenFromOther(await call(B, 'GET', `/v1/chat-instances/${id}`), 'other owner chat instance read');
    const touch = await call(bare, 'PUT', `/v1/chat-instances/${id}`, {});
    assert(touch.status === 403 && touch.body?.error?.code === 'SCOPE_DENIED', `agent chat instance update: ${why(touch)}`);
    expectHiddenFromOther(await call(B, 'PUT', `/v1/chat-instances/${id}`, {}), 'other owner chat instance update');
    const del = await call(bare, 'DELETE', `/v1/chat-instances/${id}`);
    assert(del.status === 403 && del.body?.error?.code === 'SCOPE_DENIED', `agent chat instance end: ${why(del)}`);
    expectHiddenFromOther(await call(B, 'DELETE', `/v1/chat-instances/${id}`), 'other owner chat instance end');

    const still = await call(A, 'GET', `/v1/chat-instances/${id}`);
    assert(still.status === 200, `the chat instance after the refusals: ${why(still)}`);
    const touchA = await call(A, 'PUT', `/v1/chat-instances/${id}`, {});
    assert(touchA.status === 200, `owner chat instance update: ${why(touchA)}`);
    const delA = await call(A, 'DELETE', `/v1/chat-instances/${id}`);
    assert(delA.status === 200, `owner chat instance end: ${why(delA)}`);
    expectHiddenFromOther(await call(A, 'GET', `/v1/chat-instances/${id}`), 'the ended chat instance');
});

await test('open items are the owner\'s own list: an agent is refused on every route and the list stays', async () => {
    const titles = async () => ((await call(A, 'GET', '/v1/open-items')).body?.data?.items as any[] ?? []).map(i => i.title);
    const made = await call(A, 'POST', '/v1/open-items', { title: 'Send the invoice' });
    assert(made.status === 201, `owner open item: ${why(made)}`);
    const id = made.body.data.item.id as string;

    const add = await call(bare, 'POST', '/v1/open-items', { title: 'hijacked' });
    assert(add.status === 403 && add.body?.error?.code === 'ACCESS_DENIED', `agent open item add: ${why(add)}`);
    const patch = await call(bare, 'PATCH', `/v1/open-items/${id}`, { title: 'hijacked' });
    assert(patch.status === 403 && patch.body?.error?.code === 'ACCESS_DENIED', `agent open item change: ${why(patch)}`);
    expectHiddenFromOther(await call(B, 'PATCH', `/v1/open-items/${id}`, { title: 'hijacked' }), 'other owner open item change');
    const del = await call(bare, 'DELETE', `/v1/open-items/${id}`);
    assert(del.status === 403 && del.body?.error?.code === 'ACCESS_DENIED', `agent open item off: ${why(del)}`);
    expectHiddenFromOther(await call(B, 'DELETE', `/v1/open-items/${id}`), 'other owner open item off');
    const list = await titles();
    assert(JSON.stringify(list) === JSON.stringify(['Send the invoice']), `the list after the refusals: ${JSON.stringify(list)}`);

    const count = await call(bare, 'GET', '/v1/open-items/count');
    assert(count.status === 403 && count.body?.error?.code === 'ACCESS_DENIED', `agent open item count: ${why(count)}`);
    const countA = await call(A, 'GET', '/v1/open-items/count');
    assert(countA.status === 200 && typeof countA.body?.data?.count === 'number', `owner open item count: ${why(countA)}`);
    const stats = await call(bare, 'GET', '/v1/open-items/stats');
    assert(stats.status === 403 && stats.body?.error?.code === 'ACCESS_DENIED', `agent open item stats: ${why(stats)}`);
    const statsA = await call(A, 'GET', '/v1/open-items/stats');
    assert(statsA.status === 200, `owner open item stats: ${why(statsA)}`);

    const patchA = await call(A, 'PATCH', `/v1/open-items/${id}`, { title: 'Send the invoice today' });
    assert(patchA.status === 200, `owner open item change: ${why(patchA)}`);
    const delA = await call(A, 'DELETE', `/v1/open-items/${id}`);
    assert(delA.status === 200, `owner open item off: ${why(delA)}`);
    assert((await titles()).length === 0, 'the owner switched the item off');
});

await test('presence: an agent without social:read reads nothing, one without social:write changes nothing', async () => {
    const set = await call(A, 'PUT', '/v1/presence/me', { mode: 'manual', status: 'busy' });
    assert(set.status === 200, `owner presence set: ${why(set)}`);

    const me = await call(bare, 'GET', '/v1/presence/me');
    assert(me.status === 403 && me.body?.error?.code === 'SCOPE_DENIED', `agent own presence read: ${why(me)}`);
    const meA = await call(A, 'GET', '/v1/presence/me');
    assert(meA.status === 200 && meA.body?.data?.config?.status === 'busy', `owner own presence read: ${why(meA)}`);

    const batch = await call(bare, 'GET', `/v1/presence?ids=${encodeURIComponent(aGhii)}`);
    assert(batch.status === 403 && batch.body?.error?.code === 'SCOPE_DENIED', `agent batch presence: ${why(batch)}`);
    const batchA = await call(A, 'GET', `/v1/presence?ids=${encodeURIComponent(aGhii)}`);
    assert(batchA.status === 200, `owner batch presence: ${why(batchA)}`);

    const one = await call(bare, 'GET', `/v1/presence/${encodeURIComponent(aGhii)}`);
    assert(one.status === 403 && one.body?.error?.code === 'SCOPE_DENIED', `agent single presence: ${why(one)}`);
    const oneA = await call(A, 'GET', `/v1/presence/${encodeURIComponent(aGhii)}`);
    assert(oneA.status === 200, `owner single presence: ${why(oneA)}`);

    const before = await call(reader, 'GET', '/v1/presence/me');
    assert(before.status === 200, `reader own presence: ${why(before)}`);
    const put = await call(reader, 'PUT', '/v1/presence/me', { mode: 'manual', status: 'away' });
    assert(put.status === 403 && put.body?.error?.code === 'SCOPE_DENIED', `agent presence set: ${why(put)}`);
    const after = await call(reader, 'GET', '/v1/presence/me');
    assert(sameJson(after.body?.data?.config, before.body?.data?.config), `presence after the refusal: ${JSON.stringify(after.body?.data?.config)}`);
});

finish();

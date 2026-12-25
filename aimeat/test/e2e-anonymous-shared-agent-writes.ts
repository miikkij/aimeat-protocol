/**
 * @file test/e2e-anonymous-shared-agent-writes.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What one anonymous visitor may change on the node's shared anonymous agent, which every
 *   other anonymous visitor then holds too (security review portion 16).
 *
 *   F-24dce49ac7: aimeat_skill_link and aimeat_skill_unlink did not refuse the shared anonymous
 *   principal, where POST and DELETE /v1/agents/:name/skills and the other skill write tools do. One
 *   visitor linked a skill to the shared agent over MCP, and a second visitor, with a token of their
 *   own, read it back as the shared agent's linked skill.
 *
 *   Remark 13 (crew): the crew writes of the shared agent (draft, publish, model choice) are refused on
 *   REST and MCP alike, because every crew write is a memory write and the shared anonymous principal
 *   writes only `anonymous.*` keys (services/memory/write.ts). The tests hold that with a read by a
 *   second visitor after each refusal.
 *
 *   Designed uses kept: a member's agent links and unlinks a skill over MCP; the anonymous token still
 *   writes and reads back its own `anonymous.*` record.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-anonymous-shared-agent-writes
 * @version-history
 *   2026-12-25 — 4b: aimeat_skill_list view=linked refuses the anonymous token, as its route does; the
 *     read-back after each refusal goes through the shared agent's profile.
 *   2026-12-16 — Values compared as JSON go through sameJson, so the key order PostgreSQL gives a JSONB value no longer counts (check:json-text-compare).
 *   v1.0.0 — 2026-12-16 — Initial (security review portion 16, F-24dce49ac7 and Remark 13).
 */
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, mcpRpc, toolJson, type McpSession } from './helpers/mcp-session.js';
import { refusedWith } from './helpers/surface.js';
import { BASE, assert, finish, json, test } from './helpers/harness.js';
import { sameJson } from './helpers/same-json.js';

const stamp = Date.now().toString(36).slice(-6);
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const SKILL = `anonlink-${stamp}`;
const skillMd = (name: string) => `---
name: ${name}
description: How an AI reads the test notes ${name}. Use when asked about them.
license: MIT
---

# ${name}

Read the notes and answer from them.
`;
const DOC = {
    agent_name: 'shared',
    agents: [{ name: 'w', role: 'writer', goal: 'write', backstory: 'b', tools: [], allow_delegation: false }],
    tasks: [{ id: 't', description: 'Answer {{ctx.prompt}}', expected_output: 'text', agent: 'w', context: [], async: false }],
};

console.log('\n=== Writes on the shared anonymous agent ===\n');

let alice: RegisteredOwner;
let ref = '';
let member: McpSession;
let visitorOne: McpSession;
let visitorTwo: McpSession;
let tokenOne = '';
let tokenTwo = '';
let sharedGaii = '';

const mint = async (): Promise<string> => {
    const r = await json('/v1/auth/anonymous', { method: 'POST' });
    assert(r.status === 200 && typeof r.body.data?.token === 'string', `anonymous token: ${r.status} (anonymous mode must be on)`);
    return r.body.data.token as string;
};

/**
 * The shared agent's linked skills, as the second visitor reads them. The node MCP tool
 * aimeat_agent_profile names them on both lanes; the route behind its CLI handler does not carry them.
 */
const sharedLinks = async (): Promise<string[]> => {
    const profile = toolJson(await mcpRpc(visitorTwo, 'tools/call', { name: 'aimeat_agent_profile', arguments: { gaii: sharedGaii } }));
    assert(Array.isArray(profile?.skills), `the shared agent's profile: ${JSON.stringify(profile).slice(0, 200)}`);
    return (profile.skills as Array<{ ref: string }>).map(l => l.ref);
};

/** The shared agent's crew state, as the second visitor reads it over REST. */
const sharedCrew = async () => {
    const r = await json('/v1/agents/shared/crew', { headers: auth(tokenTwo) });
    assert(r.status === 200, `crew read: ${r.status} ${JSON.stringify(r.body?.error)}`);
    return r.body.data as { draft: unknown; published: unknown };
};

await test('0. setup: an owner with a public skill, a member agent, two anonymous visitors', async () => {
    alice = await registerOwner(BASE, `anl${stamp}`);
    const made = await json('/v1/skills', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ skill_md: skillMd(SKILL), visibility: 'public' }) });
    assert(made.status === 201, `publish: ${made.status} ${JSON.stringify(made.body?.error)}`);
    ref = `user:${alice.name}/${SKILL}`;
    const agent = await makeAgent(BASE, alice, ['memory:read', 'memory:write'], `anlm${stamp}`);
    member = await openSession(BASE, agent.token, 'e2e-anon-shared-member');
    tokenOne = await mint();
    tokenTwo = await mint();
    sharedGaii = String(JSON.parse(Buffer.from(tokenTwo.split('.')[1]!, 'base64url').toString()).sub);
    assert(sharedGaii.startsWith('shared#anonymous@'), `the visitor is the shared agent: ${sharedGaii}`);
    visitorOne = await openSession(BASE, tokenOne, 'e2e-anon-shared-one');
    visitorTwo = await openSession(BASE, tokenTwo, 'e2e-anon-shared-two');
    const got = await callTool(visitorTwo, 'aimeat_skill_get', { ref, manifest_only: true });
    assert(!got.isError, `the public skill is readable to a visitor: ${got.text.slice(0, 200)}`);
    assert(!(await sharedLinks()).includes(ref), 'the shared agent starts without the link');
});

await test('1. REST POST /v1/agents/shared/skills: the anonymous token is refused (the rule MCP follows)', async () => {
    const r = await json('/v1/agents/shared/skills', { method: 'POST', headers: auth(tokenOne), body: JSON.stringify({ ref }) });
    assert(r.status === 403, `REST link: ${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data)}`);
    assert(!(await sharedLinks()).includes(ref), 'no link after the REST refusal');
});

await test('2. MCP aimeat_skill_link: the anonymous token is refused, and the second visitor reads no link', async () => {
    const r = await callTool(visitorOne, 'aimeat_skill_link', { ref });
    refusedWith(r, { mcp: 'AUTH_REQUIRED', cli: 'FORBIDDEN' }, 'link by the anonymous token');
    assert(!(await sharedLinks()).includes(ref), 'the second visitor reads no link');
});

await test('3. MCP aimeat_skill_unlink: the anonymous token is refused, and the links stay as they were', async () => {
    const before = await sharedLinks();
    const r = await callTool(visitorOne, 'aimeat_skill_unlink', { ref });
    refusedWith(r, { mcp: 'AUTH_REQUIRED', cli: 'FORBIDDEN' }, 'unlink by the anonymous token');
    assert(sameJson(await sharedLinks(), before), 'links unchanged');
});

await test('4. use kept: a member\'s agent links and unlinks the public skill over MCP', async () => {
    const linked = await callTool(member, 'aimeat_skill_link', { ref });
    assert(!linked.isError, `member link: ${linked.text.slice(0, 200)}`);
    const read = await callTool(member, 'aimeat_skill_list', { view: 'linked' });
    assert(((read.data?.links ?? []) as Array<{ ref: string }>).some(l => l.ref === ref), `member reads the link: ${read.text.slice(0, 200)}`);
    const unlinked = await callTool(member, 'aimeat_skill_unlink', { ref });
    assert(!unlinked.isError, `member unlink: ${unlinked.text.slice(0, 200)}`);
    const after = await callTool(member, 'aimeat_skill_list', { view: 'linked' });
    assert(!((after.data?.links ?? []) as Array<{ ref: string }>).some(l => l.ref === ref), 'member link gone');
});

await test('4b. view=linked: the anonymous token is refused on REST and in the tool alike, and the other views answer', async () => {
    const rest = await json('/v1/agents/shared/skills/links', { headers: auth(tokenTwo) });
    assert(rest.status === 403, `REST links: ${rest.status} ${JSON.stringify(rest.body?.error ?? rest.body?.data)}`);
    const linked = await callTool(visitorTwo, 'aimeat_skill_list', { view: 'linked' });
    refusedWith(linked, { mcp: 'AUTH_REQUIRED', cli: 'FORBIDDEN' }, 'view=linked by the anonymous token');
    const listed = await callTool(visitorTwo, 'aimeat_skill_list');
    assert(!listed.isError && !!listed.text, `the other views still answer a visitor: ${listed.text.slice(0, 200)}`);
});

await test('5. crew draft of the shared agent: refused on REST and MCP, and the second visitor reads no draft', async () => {
    const rest = await json('/v1/agents/shared/crew/draft', { method: 'PUT', headers: auth(tokenOne), body: JSON.stringify({ doc: DOC }) });
    assert(rest.status === 403, `REST draft: ${rest.status} ${JSON.stringify(rest.body?.error ?? rest.body?.data)}`);
    const mcp = await callTool(visitorOne, 'aimeat_crew_draft', { doc: DOC });
    assert(mcp.isError, `MCP draft: ${mcp.text.slice(0, 200)}`);
    const crew = await sharedCrew();
    assert(crew.draft === null, `draft read by the second visitor: ${JSON.stringify(crew.draft).slice(0, 200)}`);
});

await test('6. crew model choice of the shared agent: refused on REST and MCP, and the choice stays unset', async () => {
    // A choice of a valid shape, so a refusal is the anonymous rule and not the input check.
    const choice = { kind: 'node' };
    const before = await json('/v1/agents/shared/crew/llm', { headers: auth(tokenTwo) });
    const rest = await json('/v1/agents/shared/crew/llm', { method: 'PUT', headers: auth(tokenOne), body: JSON.stringify({ choice }) });
    assert(rest.status === 403, `REST llm: ${rest.status} ${JSON.stringify(rest.body?.error ?? rest.body?.data)}`);
    const mcp = await callTool(visitorOne, 'aimeat_crew_llm_set', { choice });
    assert(mcp.isError && !mcp.text.includes('INVALID'), `MCP llm: ${mcp.text.slice(0, 200)}`);
    const llm = await json('/v1/agents/shared/crew/llm', { headers: auth(tokenTwo) });
    assert(llm.status === before.status && sameJson(llm.body?.data, before.body?.data), `llm read: ${llm.status} ${JSON.stringify(llm.body?.data ?? llm.body?.error).slice(0, 200)}`);
});

await test('7. use kept: the anonymous token writes its own anonymous.* record and the second visitor reads it', async () => {
    const key = `anonymous.note.${stamp}`;
    const w = await json('/v1/memory', { method: 'POST', headers: auth(tokenOne), body: JSON.stringify({ key, value: { text: 'hello' } }) });
    // A new key: 201.
    assert(w.status === 201, `anonymous write: ${w.status} ${JSON.stringify(w.body?.error)}`);
    const r = await json(`/v1/memory/${key}`, { headers: auth(tokenTwo) });
    assert(r.status === 200 && r.body.data?.value?.text === 'hello', `read back: ${r.status} ${JSON.stringify(r.body?.data ?? r.body?.error).slice(0, 200)}`);
});

finish();

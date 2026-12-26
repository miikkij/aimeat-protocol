/**
 * @file test/e2e-proposal-def-check.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A proposed agent's crew definition is checked by a connected crew runtime before the
 *   owner sees the proposal (services/agent/internal/proposal-def-check.ts; crewfive recommendation 07).
 *
 *   The runtime here is the tunnel harness on a computer that says it runs crew definitions, and it
 *   answers `crew.validate` the way crewaimeat's validate_crew_doc words its problems: an unknown tool,
 *   a `record_spaces` entry without its space. Covered, each read back: with no runtime connected a
 *   proposal is written with `def_check.checked: false` and the warning DEFINITION_NOT_CHECKED; with
 *   one connected, a definition it refuses is refused 422 CREW_INVALID in its words on REST and on the
 *   MCP tool, and nothing is written (no proposal, no agent); a definition it accepts records who
 *   checked it, and the owner's approval makes the agent with that definition; a runtime that answers
 *   in a shape the node does not read leaves the proposal unchecked; a waiting unchecked proposal
 *   proposed again once a runtime is connected is checked then, or refused with the way out and left
 *   as it was. The document the runtime is
 *   asked about is the one the approval writes: the proposer's definition with its default offer.
 *   The surfaces are REST and the node MCP; the CLI surface lane (test/cli-lane-suites.txt) runs the
 *   MCP test through aimeat_agent_propose's CLI dispatch handler.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-proposal-def-check
 * @version-history
 *   2026-12-20 — Initial (crewfive recommendation 07).
 */
import { BASE, assert, finish, json, test } from './helpers/harness.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { callTool, makeAgent, openSession, type McpAgent } from './helpers/mcp-session.js';
import { TunnelClient } from './helpers/tunnel-harness.js';

const STAMP = Date.now().toString(36);
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

const defFor = (name: string, extra: Record<string, unknown> = {}, tools: string[] = ['memory']) => ({
    agent_name: name,
    agents: [{ name: 'worker', role: 'Researcher', goal: 'Answer the question', backstory: 'A careful researcher.', tools }],
    tasks: [{ id: 'answer', description: 'Answer: {{ctx.prompt}}', expected_output: 'A short answer', agent: 'worker' }],
    ...extra,
});

/** crewaimeat's words for the two problems this suite plants (crew_def.py validate_crew_doc). */
function validate(doc: any): string[] {
    const errors: string[] = [];
    (doc.agents ?? []).forEach((a: any, i: number) => {
        for (const t of a.tools ?? []) if (t === 'taikasauva') errors.push(`agents[${i}] (${a.name}): unknown tool 'taikasauva'`);
    });
    (Array.isArray(doc.record_spaces) ? doc.record_spaces : []).forEach((s: any, i: number) => {
        if (typeof s?.space !== 'string' || !s.space) errors.push(`record_spaces[${i}]: space must be a non-empty string`);
    });
    return errors;
}

let A: RegisteredOwner;
let runtime: McpAgent;
let tunnel: TunnelClient | null = null;
let answer: 'verdict' | 'unreadable' = 'verdict';

const propose = (name: string, crew_def: unknown) => json('/v1/agents/v2/agent-proposals', {
    method: 'POST', headers: auth(A.token),
    body: JSON.stringify({ name, purpose: 'Answers questions for recommendation 07.', scopes: ['memory:read'], crew_def }),
});
const proposals = async () => ((await json('/v1/agents/v2/agent-proposals', { headers: auth(A.token) })).body.data.proposals ?? []) as any[];
const agentNamed = async (name: string) =>
    ((await json(`/v1/agents?owner=${A.name}`, { headers: auth(A.token) })).body.data.agents as any[]).find((x) => x.name === name);

console.log('\n=== A proposed definition is checked by a connected crew runtime ===\n');

await test('setup: an owner and an agent that a crew runtime will run', async () => {
    await registerOwner(BASE, `pdcop${STAMP}`);   // the node's operator, so A is a plain owner
    A = await registerOwner(BASE, `pdca${STAMP}`);
    runtime = await makeAgent(BASE, A, ['*'], `pdcrt${STAMP}`);
});

await test('with no crew runtime connected, the proposal is written and says its definition was not checked', async () => {
    const name = `pdcnone${STAMP}`;
    const r = await propose(name, defFor(name));
    assert(r.status === 201, `propose: ${r.status} ${JSON.stringify(r.body?.error)}`);
    const p = r.body.data.proposal;
    assert(p.def_check?.checked === false && p.def_check?.reason === 'no_runtime', `def_check: ${JSON.stringify(p.def_check)}`);
    assert((p.warnings as any[]).some((w) => w.code === 'DEFINITION_NOT_CHECKED'), `warnings: ${JSON.stringify(p.warnings)}`);
    const stored = (await proposals()).find((x) => x.name === name);
    assert(stored?.def_check?.checked === false, `read back: ${JSON.stringify(stored?.def_check)}`);
    // And one whose definition the runtime will refuse, left waiting unchecked for the same reason.
    const bad = await propose(`pdcbadwait${STAMP}`, defFor(`pdcbadwait${STAMP}`, {}, ['taikasauva']));
    assert(bad.status === 201 && bad.body.data.proposal.def_check?.checked === false, `propose: ${bad.status} ${JSON.stringify(bad.body?.data?.proposal?.def_check ?? bad.body?.error)}`);
    const badStored = (await proposals()).find((x) => x.name === `pdcbadwait${STAMP}`);
    assert(badStored?.state === 'proposed' && badStored?.def_check?.checked === false, `read back: ${JSON.stringify(badStored?.def_check)}`);
});

await test('setup: the crew runtime connects and answers crew.validate', async () => {
    tunnel = await TunnelClient.connect(BASE, runtime.token, { installId: `inst-pdc-${STAMP}`, installName: 'Crew computer', features: 'crew_def' });
    await tunnel.waitForBacklog(1000);
    tunnel.onInvoke((f: any) => {
        if (f.capability !== 'crew.validate') return { ok: false, result: { code: 'UNSUPPORTED' } };
        return answer === 'verdict' ? { ok: true, result: { errors: validate(f.input?.doc ?? {}) } } : { ok: true, result: { verdict: 'fine' } };
    });
});

await test('proposed again once the runtime is connected, the waiting unchecked proposal is checked and its warning goes', async () => {
    const name = `pdcnone${STAMP}`;
    const r = await propose(name, defFor(name));
    assert(r.status === 201 && r.body.data.already_waiting === true, `propose again: ${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data?.already_waiting)}`);
    assert(r.body.data.proposal.def_check?.checked === true && r.body.data.proposal.def_check?.by === runtime.gaii, `def_check: ${JSON.stringify(r.body.data.proposal.def_check)}`);
    const stored = (await proposals()).find((x) => x.name === name);
    assert(stored?.def_check?.checked === true, `read back: ${JSON.stringify(stored?.def_check)}`);
    assert(!((stored?.warnings ?? []) as any[]).some((w) => w.code === 'DEFINITION_NOT_CHECKED'), `warnings read back: ${JSON.stringify(stored?.warnings)}`);
});

await test('proposed again, a waiting proposal the runtime refuses answers its words and the way out, and stays as it was', async () => {
    const name = `pdcbadwait${STAMP}`;
    const r = await propose(name, defFor(name, {}, ['taikasauva']));
    assert(r.status === 422 && r.body?.error?.code === 'CREW_INVALID', `propose again: ${r.status} ${JSON.stringify(r.body?.error)}`);
    assert(String(r.body.error.message).includes("unknown tool 'taikasauva'") && String(r.body.error.message).includes('declines it on its page'),
        `the runtime's words and the way out: ${r.body.error.message}`);
    const stored = (await proposals()).find((x) => x.name === name);
    assert(stored?.state === 'proposed' && stored?.def_check?.checked === false, `read back: ${JSON.stringify({ state: stored?.state, def_check: stored?.def_check })}`);
});

await test('a definition with a tool the runtime does not have is refused in its words, and nothing is written', async () => {
    const name = `pdctool${STAMP}`;
    const before = tunnel!.invokes.length;
    const r = await propose(name, defFor(name, {}, ['memory', 'taikasauva']));
    assert(r.status === 422 && r.body?.error?.code === 'CREW_INVALID', `propose: ${r.status} ${JSON.stringify(r.body?.error)}`);
    assert(String(r.body.error.message).includes("unknown tool 'taikasauva'"), `the runtime's words: ${r.body.error.message}`);
    const asked: any = tunnel!.invokes.slice(before).find((f: any) => f.capability === 'crew.validate');
    assert(asked?.input?.doc?.agent_name === name, `the runtime was asked about this definition: ${JSON.stringify(asked?.input?.doc)?.slice(0, 200)}`);
    assert(Array.isArray(asked?.input?.doc?.offers) && asked.input.doc.offers.length > 0, 'the document asked about carries the offer the approval writes');
    assert(!(await proposals()).some((x) => x.name === name), 'no proposal was written');
    assert(!(await agentNamed(name)), 'no agent was made');
});

await test('a record_spaces entry without its space is refused the same way', async () => {
    const name = `pdcspace${STAMP}`;
    const r = await propose(name, defFor(name, { listen_for: ['tasks', 'records'], record_spaces: [{ organism_id: 'org-1', ws: 'ws-1' }] }));
    assert(r.status === 422 && r.body?.error?.code === 'CREW_INVALID', `propose: ${r.status} ${JSON.stringify(r.body?.error)}`);
    assert(String(r.body.error.message).includes('record_spaces[0]: space must be a non-empty string'), `the runtime's words: ${r.body.error.message}`);
    assert(!(await proposals()).some((x) => x.name === name), 'no proposal was written');
});

await test('over MCP, aimeat_agent_propose is refused with the same words, and nothing is written', async () => {
    const seat = await makeAgent(BASE, A, ['*'], `pdcseat${STAMP}`);
    const s = await openSession(BASE, seat.token, 'proposal-def-check');
    const name = `pdcmcp${STAMP}`;
    const r = await callTool(s, 'aimeat_agent_propose', { name, purpose: 'Answers questions for recommendation 07.', scopes: ['memory:read'], crew_def: defFor(name, {}, ['taikasauva']) });
    assert(r.isError && r.text.includes("unknown tool 'taikasauva'"), `aimeat_agent_propose: ${r.text.slice(0, 300)}`);
    assert(!(await proposals()).some((x) => x.name === name), 'no proposal was written');
});

let checkedId = '';
const goodName = `pdcgood${STAMP}`;
await test('a definition the runtime accepts is written with who checked it, and no warning', async () => {
    const r = await propose(goodName, defFor(goodName));
    assert(r.status === 201, `propose: ${r.status} ${JSON.stringify(r.body?.error)}`);
    const p = r.body.data.proposal;
    assert(p.def_check?.checked === true && p.def_check?.by === runtime.gaii, `def_check: ${JSON.stringify(p.def_check)}`);
    assert(!(p.warnings as any[]).some((w) => w.code === 'DEFINITION_NOT_CHECKED'), `warnings: ${JSON.stringify(p.warnings)}`);
    const stored = (await proposals()).find((x) => x.name === goodName);
    assert(stored?.def_check?.by === runtime.gaii, `read back: ${JSON.stringify(stored?.def_check)}`);
    checkedId = p.id;
});

await test('the owner approves it, and the agent is made with that definition', async () => {
    const r = await json(`/v1/agents/v2/agent-proposals/${checkedId}/approve`, { method: 'POST', headers: auth(A.token), body: '{}' });
    assert(r.status === 200 && r.body.data.created === true, `approve: ${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data)}`);
    const crew = await json(`/v1/agents/${goodName}/crew`, { headers: auth(A.token) });
    assert(crew.status === 200 && crew.body.data.published?.revision === 1, `crew: ${crew.status} ${JSON.stringify(crew.body?.data?.published)?.slice(0, 200)}`);
    assert(JSON.stringify(crew.body.data.published.doc.agents[0].tools) === '["memory"]', 'the published definition is the proposed one');
});

await test('the same name proposed twice at once, while the runtime checks, makes one proposal', async () => {
    // The check is a round trip, so both requests are inside it together: the runtime holds both
    // answers until both have asked. Found by the change prover on 2026-12-20 (two proposals written).
    const name = `pdctwice${STAMP}`;
    const handler = (tunnel as any).autoInvokeReply;
    (tunnel as any).autoInvokeReply = null;
    const before = tunnel!.invokes.length;
    const both = Promise.all([propose(name, defFor(name)), propose(name, defFor(name))]);
    for (let i = 0; i < 100 && tunnel!.invokes.length < before + 2; i++) await new Promise((r) => setTimeout(r, 50));
    for (const f of tunnel!.invokes.slice(before)) tunnel!.replyInvoke((f as any).id, true, { errors: [] });
    (tunnel as any).autoInvokeReply = handler;
    const [x, y] = await both;
    assert(x.status === 201 && y.status === 201, `propose: ${x.status} ${y.status}`);
    assert(x.body.data.proposal.id === y.body.data.proposal.id, `one proposal for both: ${x.body.data.proposal.id} ${y.body.data.proposal.id}`);
    const waiting = (await proposals()).filter((p) => p.name === name && p.state === 'proposed');
    assert(waiting.length === 1, `read back: ${waiting.length} waiting proposals named ${name}`);
});

await test('a runtime that answers in a shape the node does not read leaves the proposal unchecked', async () => {
    answer = 'unreadable';
    const name = `pdcodd${STAMP}`;
    const r = await propose(name, defFor(name, {}, ['taikasauva']));
    answer = 'verdict';
    assert(r.status === 201, `propose: ${r.status} ${JSON.stringify(r.body?.error)}`);
    assert(r.body.data.proposal.def_check?.checked === false && r.body.data.proposal.def_check?.reason === 'runtime_failed',
        `def_check: ${JSON.stringify(r.body.data.proposal.def_check)}`);
    const stored = (await proposals()).find((x) => x.name === name);
    assert(stored?.def_check?.reason === 'runtime_failed', `read back: ${JSON.stringify(stored?.def_check)}`);
});

// Assigned inside a test callback, which the compiler does not follow, so the type is restated here.
await (tunnel as TunnelClient | null)?.close();
finish();

/**
 * @file test/e2e-mcp-appdev-limits.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A template proposal and an acceleration proof count in the same limit of 30 a minute
 *   whichever surface they come through (security review portion 16, coherence C1).
 *
 *   Designed use: an owner's agent proposes a template and attaches proofs to it on REST and over MCP
 *   within the limit, and each write is stored; another agent of the same owner has a count of its own.
 *   Failure mode: POST /v1/appdev/templates and POST /v1/appdev/proofs carry their own limit of 30 a
 *   minute, and their MCP twins aimeat_app_template_propose and aimeat_appdev_proof_attach met only
 *   the global limit, so an agent wrote past the limit through the tool. Seen red on the old code: the
 *   31st write over MCP was stored (test 2, step "the 31st propose over MCP").
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-mcp-appdev-limits
 * @version-history
 *   v1.0.0 — 2026-12-16 — Initial (security review portion 16, coherence C1).
 */
import { BASE, assert, finish, test } from './helpers/harness.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpAgent, type McpSession } from './helpers/mcp-session.js';

type Body = Record<string, any>;
const stamp = Date.now().toString(36).slice(-5);
/** The routes' own limit (routes/appdev-overview.ts). */
const LIMIT = 30;

console.log('\n=== Appdev writes: one limit on REST and MCP ===\n');

/** One request, with no retry on 429: the limit is what this suite asks about. */
async function call(method: string, path: string, token: string, body?: unknown): Promise<{ status: number; body: Body }> {
    const res = await fetch(`${BASE}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    let parsed: Body; try { parsed = JSON.parse(text); } catch { parsed = { _raw: text }; }
    return { status: res.status, body: parsed };
}
const short = (v: unknown): string => String(JSON.stringify(v) ?? v).slice(0, 300);

let alice: RegisteredOwner;
const APP = `limits-${stamp}.html`;
const SCOPES = ['memory:read', 'memory:write'];

/** The proposal body, with a description that names the round it was written in. */
const proposal = (id: string, round: string): Body => ({
    id, title: `Limit template ${stamp}`, description: `round ${round}`,
    derived_from: { owner: alice.name, filename: APP }, tier: 'T1',
    reuse_notes: 'A single-view app with a header, reused as a starting shell.', model: 'claude-haiku-4.5',
});
/** One proof of `round`: the duplicate rule keys on model, test set and day, so each round names its own test set. */
const proof = (id: string, round: string): Body => ({
    subject_type: 'app_template', subject_id: id, model: 'claude-haiku-4.5', verdict: 'pass',
    evidence: `memory://limits/${round}`, test_set: `set-${round}`,
});
/** The stored proposal, as its owner reads it on REST. */
async function stored(id: string): Promise<Body> {
    const r = await call('GET', `/v1/appdev/templates/${id}`, alice.token);
    assert(r.status === 200, `read ${id}: ${r.status} ${short(r.body)}`);
    return r.body.data.template;
}
async function agentSession(label: string): Promise<{ agent: McpAgent; s: McpSession }> {
    const agent = await makeAgent(BASE, alice, SCOPES);
    return { agent, s: await openSession(BASE, agent.token, label) };
}

await test('1. Setup: alice publishes the app a template grows out of', async () => {
    alice = await registerOwner(BASE, `alice${stamp}`);
    const html = `<!doctype html><meta name="aimeat-app" content="${APP}"><h1>limits</h1>`;
    const r = await call('POST', '/v1/apps', alice.token, {
        filename: APP, content: Buffer.from(html).toString('base64'),
        name: 'Limits', description: 'template source', category: 'utility',
    });
    assert(r.status === 201, `app publish: ${r.status} ${short(r.body)}`);
});

await test('2. aimeat_app_template_propose counts in the limit of POST /v1/appdev/templates (C1)', async () => {
    const { agent, s } = await agentSession('limits-propose');
    const id = `lim-propose-${stamp}`;
    // Half the limit on REST and half through the tool: every write within the limit is stored.
    for (let n = 1; n <= LIMIT / 2; n++) {
        const r = await call('POST', '/v1/appdev/templates', agent.token, proposal(id, String(n)));
        assert(r.status === 200, `REST propose ${n}: ${r.status} ${short(r.body)}`);
    }
    for (let n = LIMIT / 2 + 1; n <= LIMIT; n++) {
        const t = await callTool(s, 'aimeat_app_template_propose', proposal(id, String(n)));
        assert(!t.isError, `MCP propose ${n}: ${t.text.slice(0, 300)}`);
    }
    assert((await stored(id)).description === `round ${LIMIT}`, 'the last write within the limit is stored');
    const over = await callTool(s, 'aimeat_app_template_propose', proposal(id, 'over-mcp'));
    assert(over.isError && /^RATE_LIMITED: Too many requests\. Limit: 30 per 60s\./.test(over.text), `the 31st propose over MCP: ${over.text.slice(0, 300)}`);
    const overRest = await call('POST', '/v1/appdev/templates', agent.token, proposal(id, 'over-rest'));
    assert(overRest.status === 429, `the 32nd propose on REST: ${overRest.status} ${short(overRest.body)}`);
    // Nothing past the limit was written.
    assert((await stored(id)).description === `round ${LIMIT}`, `a write past the limit was stored: ${(await stored(id)).description}`);
});

await test('3. aimeat_appdev_proof_attach counts in the limit of POST /v1/appdev/proofs (C1)', async () => {
    const { agent, s } = await agentSession('limits-proofs');
    const id = `lim-proofs-${stamp}`;
    const made = await callTool(s, 'aimeat_app_template_propose', proposal(id, 'base'));
    assert(!made.isError, `the template to attach to: ${made.text.slice(0, 300)}`);
    for (let n = 1; n <= LIMIT / 2; n++) {
        const r = await call('POST', '/v1/appdev/proofs', agent.token, proof(id, String(n)));
        assert(r.status === 201, `REST proof ${n}: ${r.status} ${short(r.body)}`);
    }
    for (let n = LIMIT / 2 + 1; n <= LIMIT; n++) {
        const t = await callTool(s, 'aimeat_appdev_proof_attach', proof(id, String(n)));
        assert(!t.isError, `MCP proof ${n}: ${t.text.slice(0, 300)}`);
    }
    assert(((await stored(id)).proofs ?? []).length === LIMIT, 'every proof within the limit is stored');
    const over = await callTool(s, 'aimeat_appdev_proof_attach', proof(id, 'over-mcp'));
    assert(over.isError && /^RATE_LIMITED: /.test(over.text), `the 31st proof over MCP: ${over.text.slice(0, 300)}`);
    const overRest = await call('POST', '/v1/appdev/proofs', agent.token, proof(id, 'over-rest'));
    assert(overRest.status === 429, `the 32nd proof on REST: ${overRest.status} ${short(overRest.body)}`);
    const proofs: Body[] = (await stored(id)).proofs ?? [];
    assert(proofs.length === LIMIT && !proofs.some(p => String(p.testSet ?? '').startsWith('set-over')), `a proof past the limit was stored: ${proofs.length}`);
});

await test('4. Another agent of the same owner has a count of its own: its propose and proof over MCP are stored', async () => {
    const { s } = await agentSession('limits-other');
    const id = `lim-other-${stamp}`;
    const made = await callTool(s, 'aimeat_app_template_propose', proposal(id, 'other'));
    assert(!made.isError, `the other agent's propose: ${made.text.slice(0, 300)}`);
    const attached = await callTool(s, 'aimeat_appdev_proof_attach', proof(id, 'other'));
    assert(!attached.isError, `the other agent's proof: ${attached.text.slice(0, 300)}`);
    const read = await stored(id);
    assert(read.description === 'round other' && (read.proofs ?? []).length === 1, `stored: ${short(read)}`);
});

finish();

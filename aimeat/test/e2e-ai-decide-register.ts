/**
 * @file test/e2e-ai-decide-register.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The register of decisions and the settings of the decision model (security review
 *   portion 42). On a node this suite boots, with a stand-in for the provider that records what it got.
 *
 *   Designed use: an app, an agent and the owner each ask, and another of the owner's identities
 *   reviews the decision; the owner's verdict is the one in force and the earlier ones are kept with
 *   it; the owner and an agent that reads as the owner see every decision and every number; a repeated
 *   question is answered from the record with the names of that question; a run within the limit
 *   finishes and its answers are read; a saved key works, and works again after it is saved anew.
 *   Failure modes: an app reviews its own decision (403 OWN_DECISION, F-bd8c40781d); an agent's verdict
 *   takes the place of the owner's (F-fab52585d1); a correction has no size limit (F-97a0217c93); an agent
 *   without memory:read-as-owner reads the whole register (F-0124176a08); a cached answer names the options
 *   of another question (F-fa71ee9fb4); a run over the limit is stored (413 RUN_TOO_LARGE, F-99776c9d15); a
 *   saved key goes to another host (KEY_HELD).
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-ai-decide-register
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 42).
 */
import { createServer } from 'node:http';
import { BASE, assert, expectRefusal, finish, test } from './helpers/harness.js';
import { bootNode } from './helpers/boot-node.js';
import { suitePort } from './helpers/free-port.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { callTool, makeAgent, openSession, type McpAgent, type McpSession } from './helpers/mcp-session.js';
import { appGrantToken, auth, json, sleep } from './helpers/purpose-kit.js';
import { sameJson } from './helpers/same-json.js';

type Body = Record<string, any>;
const stamp = Date.now().toString(36).slice(-5);

console.log('\n=== The decision register and the decision model settings E2E ===\n');

// ── the provider's stand-in: yes/no 0.91, and the first option of a choice ──
const seen: Array<{ host: string; key: string }> = [];
const stub = createServer((req, res) => {
    let raw = '';
    req.on('data', (c: Buffer) => { raw += c.toString('utf8'); });
    req.on('end', () => {
        seen.push({ host: String(req.headers.host), key: String(req.headers.authorization ?? '') });
        const asked = JSON.parse(raw || '{}') as { model?: string; questions?: Record<string, { type: string; criteria?: Record<string, unknown> }> };
        const answers = Object.fromEntries(Object.entries(asked.questions ?? {}).map(([id, q]) => {
            if (q.type === 'noul') return [id, { type: 'noul', noul: 0.91 }];
            const first = Object.keys(q.criteria ?? {})[0]!;
            return [id, { type: 'choice', choice: first, probabilities: { [first]: 0.9 }, confidence: 0.88 }];
        }));
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ model: asked.model, answers, usage: { input_tokens: 100, output_tokens: 5 } }));
    });
});
await new Promise<void>((resolve) => { stub.listen(0, '127.0.0.1', () => resolve()); });
const stubPort = (stub.address() as { port: number }).port;

process.env.AIMEAT_ALLOW_PRIVATE_EGRESS = 'true';
const node = await bootNode({
    port: suitePort(30700, BASE), nodeId: 'aimeat-decidereg-001-e2e',
    configure: (c) => {
        c.allowPrivateEgress = true;
        c.decideEnabled = true;
        c.decideBaseUrl = `http://127.0.0.1:${stubPort}/v1/systemone`;
        c.decideInstanceKey = 'ts-node-key';
        c.chatFreeAllowanceUsd = 5;
    },
});
const N = node.baseUrl;
const call = (method: string, path: string, token: string, body?: unknown) =>
    json(path, { method, headers: auth(token), ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, N);
const said = (r: { status: number; body: Body }) => `${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data ?? r.body)}`.slice(0, 300);

const FILE = 'choices.html';
const YES_NO = { late: { type: 'noul', instructions: 'The invoice is late.' } };
let alice: RegisteredOwner;
let helper: McpAgent;   // ai:use alone
let deputy: McpAgent;   // ai:use and memory:read-as-owner
let appToken = '';
let helperMcp: McpSession;
let deputyMcp: McpSession;
const ids: Record<'owner' | 'helper' | 'deputy' | 'app', string> = { owner: '', helper: '', deputy: '', app: '' };

async function ask(token: string, body: Body): Promise<Body> {
    const r = await call('POST', '/v1/ai/decide', token, body);
    assert(r.status === 200, `decide ${said(r)}`);
    return r.body.data as Body;
}
const reviewOf = async (id: string): Promise<Body | undefined> => {
    const r = await call('GET', `/v1/ai/decisions/${id}`, alice.token);
    assert(r.status === 200, `read ${id}: ${said(r)}`);
    return r.body.data.record.review as Body | undefined;
};
const idsOf = (rows: Body[]): string[] => rows.map(d => d.id as string).sort();

await test('Seed: the owner, two agents and an app each ask one question', async () => {
    alice = await registerOwner(N, `alice${stamp}`);
    helper = await makeAgent(N, alice, ['ai:use'], 'helper');
    deputy = await makeAgent(N, alice, ['ai:use', 'memory:read', 'memory:read-as-owner'], 'deputy');
    appToken = await appGrantToken(alice, FILE, 'ai:use', '<!DOCTYPE html><html><body>choices</body></html>', N);
    const map = await call('PUT', `/v1/datamap/apps/${alice.name}/${FILE}`, alice.token, {
        spec: 'aimeat.datamap/2', what: 'Invoices', usedFor: 'Sorting invoices', form: 'one-person',
        leaves: [{ what: 'the text of an invoice', to: 'TypeSafe (decision model, USA)', recallable: false }],
    });
    assert(map.status === 200, `data map ${said(map)}`);
    ids.owner = (await ask(alice.token, { state: 'Invoice 1', questions: YES_NO })).decision_id;
    ids.helper = (await ask(helper.token, { state: 'Invoice 2', questions: YES_NO })).decision_id;
    ids.deputy = (await ask(deputy.token, { state: 'Invoice 3', questions: YES_NO })).decision_id;
    ids.app = (await ask(appToken, { state: 'Invoice 4', questions: YES_NO })).decision_id;
    helperMcp = await openSession(N, helper.token);
    deputyMcp = await openSession(N, deputy.token);
});

// ── 1. Who reviews ───────────────────────────────────────────────────────────

await test('1a. REFUSED: an app does not review the decision it asked for', async () => {
    const r = await call('POST', `/v1/ai/decisions/${ids.app}/review`, appToken, { outcome: 'confirmed' });
    expectRefusal(r, 403, 'OWN_DECISION');
    assert(await reviewOf(ids.app) === undefined, 'the decision has no review');
    const row = (await call('GET', `/v1/ai/decisions/${ids.app}`, alice.token)).body.data;
    assert(String(row.principal).startsWith('eco:'),`the app is named as who asked, got ${row.principal}`);
});

await test('1b. REFUSED: an agent does not review its own over MCP; another agent of the owner does', async () => {
    const own = await callTool(helperMcp, 'aimeat_decision_review', { decision_id: ids.helper, outcome: 'confirmed' });
    assert(own.isError && own.text.includes('OWN_DECISION'), `own: ${own.text.slice(0, 200)}`);
    assert(await reviewOf(ids.helper) === undefined, 'the decision has no review');
    const other = await callTool(deputyMcp, 'aimeat_decision_review', { decision_id: ids.helper, outcome: 'confirmed', note: 'Checked against the ledger' });
    assert(!other.isError, `another agent: ${other.text.slice(0, 200)}`);
    const v = await reviewOf(ids.helper);
    assert(v?.outcome === 'confirmed' && v.by === deputy.gaii && v.note === 'Checked against the ledger', `stored: ${JSON.stringify(v)}`);
});

await test('1c. The app still reviews what somebody else asked, and an agent reviews what the app asked', async () => {
    const r = await call('POST', `/v1/ai/decisions/${ids.deputy}/review`, appToken, { outcome: 'confirmed' });
    assert(r.status === 200, `the app: ${said(r)}`);
    assert(String((await reviewOf(ids.deputy))?.by).startsWith('eco:'), 'recorded as the app');
    const a = await call('POST', `/v1/ai/decisions/${ids.app}/review`, helper.token, { outcome: 'overridden', override: 0 });
    assert(a.status === 200, `the agent: ${said(a)}`);
    const v = await reviewOf(ids.app);
    assert(v?.by === helper.gaii && v.override === 0, `stored: ${JSON.stringify(v)}`);
});

await test('1d. The owner\'s verdict stays in force, and what an agent says after it is kept in the history', async () => {
    const own = await call('POST', `/v1/ai/decisions/${ids.helper}/review`, alice.token, { outcome: 'overridden', note: 'It was paid on Monday' });
    assert(own.status === 200, `the owner: ${said(own)}`);
    const late = await call('POST', `/v1/ai/decisions/${ids.helper}/review`, deputy.token, { outcome: 'confirmed' });
    assert(late.status === 200, `the agent after the owner: ${said(late)}`);
    const v = await reviewOf(ids.helper);
    assert(v?.outcome === 'overridden' && v.by === alice.ghii && v.note === 'It was paid on Monday', `in force: ${JSON.stringify(v)}`);
    const past = (v!.history as Body[]).map(h => `${h.outcome} ${h.by}`);
    assert(sameJson(past, [`confirmed ${deputy.gaii}`, `confirmed ${deputy.gaii}`]), `history: ${JSON.stringify(past)}`);
    const again = await call('POST', `/v1/ai/decisions/${ids.helper}/review`, alice.token, { outcome: 'confirmed' });
    assert(again.status === 200, `the owner again: ${said(again)}`);
    assert((await reviewOf(ids.helper))?.outcome === 'confirmed', 'the owner changes their own verdict');
});

await test('1e. REFUSED: a correction over 4 kB is refused and the verdict before it stays', async () => {
    const r = await call('POST', `/v1/ai/decisions/${ids.helper}/review`, alice.token, { outcome: 'overridden', override: 'x'.repeat(5000) });
    expectRefusal(r, 400, 'INVALID_BODY');
    assert((await reviewOf(ids.helper))?.outcome === 'confirmed', 'unchanged');
});

// ── 2. Who sees which decisions ──────────────────────────────────────────────

await test('2a. The owner and an agent that reads as the owner see all four, on REST and MCP', async () => {
    const all = Object.values(ids).sort();
    for (const token of [alice.token, deputy.token]) {
        const l = await call('GET', '/v1/ai/decisions', token);
        assert(l.status === 200 && sameJson(idsOf(l.body.data.decisions), all), `list ${said(l)}`);
        assert(l.body.data.total === 4 && l.body.data.omitted === undefined, 'nothing is left out');
        const s = await call('GET', '/v1/ai/decisions/stats?group_by=principal', token);
        assert(s.status === 200 && s.body.data.omitted === undefined, `stats ${said(s)}`);
        assert(s.body.data.groups.reduce((n: number, g: Body) => n + g.decisions, 0) === 4, `stats count ${said(s)}`);
    }
    const m = await callTool(deputyMcp, 'aimeat_decision_list', {});
    assert(!m.isError && sameJson(idsOf((m.data.data ?? m.data).decisions), all), `MCP ${m.text.slice(0, 200)}`);
});

await test('2b. An agent without that permission sees its own, and is told how many are left out and what to ask for', async () => {
    const l = await call('GET', '/v1/ai/decisions', helper.token);
    assert(l.status === 200 && sameJson(idsOf(l.body.data.decisions), [ids.helper]), `list ${said(l)}`);
    assert(l.body.data.total === 1 && l.body.data.omitted === 3 && String(l.body.data.note).includes('memory:read-as-owner'), `note ${said(l)}`);
    const named = await call('GET', `/v1/ai/decisions?principal=${encodeURIComponent(deputy.gaii)}`, helper.token);
    assert(named.status === 200 && named.body.data.decisions.length === 0 && named.body.data.omitted === 1, `by principal ${said(named)}`);
    const s = await call('GET', '/v1/ai/decisions/stats?group_by=principal', helper.token);
    assert(s.status === 200 && s.body.data.omitted === 3 && s.body.data.groups.length === 1, `stats ${said(s)}`);
    const m = await callTool(helperMcp, 'aimeat_decision_list', {});
    const d = m.data.data ?? m.data;
    assert(!m.isError && sameJson(idsOf(d.decisions), [ids.helper]) && d.omitted === 3, `MCP ${m.text.slice(0, 200)}`);
});

// ── 3. An answer from the record ─────────────────────────────────────────────

const whoTakes = (a: string, b: string) => ({
    state: `${a} and ${b} are at work today.`, names: [a, b],
    questions: { who: { type: 'choice', instructions: 'Who takes the call?', criteria: { [a]: null, [b]: null } } },
});

await test('3a. A cached answer names the options of the question that was asked', async () => {
    const first = await ask(alice.token, whoTakes('Bob Marsh', 'Carol Reed'));
    assert(first.answers.who.value === 'Bob Marsh', `first: ${JSON.stringify(first.answers)}`);
    const other = await ask(alice.token, whoTakes('Dave Holm', 'Erin Voss'));
    assert(other.answers.who.value === 'Dave Holm', `other: ${JSON.stringify(other.answers)}`);
    assert(!JSON.stringify(other).includes('Bob Marsh'), 'no name of the first question is in the answer');
});

await test('3b. The same question again is answered from the record, with no call', async () => {
    const before = seen.length;
    const again = await ask(alice.token, whoTakes('Bob Marsh', 'Carol Reed'));
    assert(again.cached === true && again.answers.who.value === 'Bob Marsh', `again: ${JSON.stringify(again)}`.slice(0, 300));
    assert(seen.length === before, 'nothing was sent');
});

// ── 4. How large a run is ────────────────────────────────────────────────────

const runsOf = async () => (await call('GET', '/v1/ai/decide/runs', alice.token)).body.data.runs as Body[];
const start = (kb: number) => call('POST', '/v1/ai/decide/runs', alice.token, {
    questions: YES_NO, items: [{ subject: 'inv.a', state: 'x'.repeat(kb * 1024) }, { subject: 'inv.b', state: `Invoice 9 of ${kb}` }],
});

await test('4a. REFUSED: a run over the operator\'s limit is refused before it is stored, and the refusal says what to do', async () => {
    node.config.decideMaxRunKb = 8;
    const r = await start(20);
    expectRefusal(r, 413, 'RUN_TOO_LARGE');
    assert(/Split it/.test(r.body.error.message), `message ${said(r)}`);
    assert((await runsOf()).length === 0, 'no run is stored');
});

await test('4b. A run within the limit finishes and its answers are read; 0 sets no limit', async () => {
    for (const [limit, kb] of [[8, 1], [0, 12]] as const) {
        node.config.decideMaxRunKb = limit;
        const r = await start(kb);
        assert(r.status === 202, `start ${said(r)}`);
        let run: Body = {};
        for (let i = 0; i < 100 && run.state !== 'done'; i++) {
            await sleep(100);
            run = (await call('GET', `/v1/ai/decide/runs/${r.body.data.id}`, alice.token)).body.data;
        }
        assert(run.state === 'done' && run.counts.done === 2, `limit ${limit}: ${JSON.stringify({ s: run.state, c: run.counts })}`);
        assert(run.results['inv.b'].values.late === 0.91, `the value of an item ${JSON.stringify(run.results)}`);
        const d = await call('GET', `/v1/ai/decisions/${run.results['inv.b'].decision_id}`, alice.token);
        assert(d.status === 200 && JSON.stringify(d.body.data.record).includes('0.91'), `the answer of an item ${said(d)}`);
    }
});

// ── 5. The owner's own key belongs to the host it was saved for ─────────────

const setKey = (key: string) => call('PUT', '/v1/ai/decide/settings', alice.token, { api_key: key });

await test('5a. The owner\'s own key is the one that is sent', async () => {
    const s = await setKey('ts-alice-key-1');
    assert(s.status === 200, `save ${said(s)}`);
    const r = await ask(alice.token, { state: 'Invoice 20', questions: YES_NO });
    assert(seen.at(-1)?.key === 'Bearer ts-alice-key-1', `sent ${seen.at(-1)?.key}, key source ${r.key_source}`);
});

await test('5b. REFUSED: the operator points the node at another host, and the saved key is not sent there', async () => {
    node.config.decideBaseUrl = `http://localhost:${stubPort}/v1/systemone`;
    const before = seen.length;
    const r = await call('POST', '/v1/ai/decide', alice.token, { state: 'Invoice 21', questions: YES_NO });
    expectRefusal(r, 400, 'NO_API_KEY');
    assert(r.body.error.details?.reason === 'KEY_HELD', `details ${said(r)}`);
    assert(seen.length === before, 'nothing was sent');
});

await test('5c. The key is saved again for the new host and works there', async () => {
    const s = await setKey('ts-alice-key-2');
    assert(s.status === 200, `save ${said(s)}`);
    await ask(alice.token, { state: 'Invoice 22', questions: YES_NO });
    const last = seen.at(-1)!;
    assert(last.key === 'Bearer ts-alice-key-2' && last.host === `localhost:${stubPort}`, `sent ${JSON.stringify(last)}`);
});

node.server.close();
stub.close();
finish();

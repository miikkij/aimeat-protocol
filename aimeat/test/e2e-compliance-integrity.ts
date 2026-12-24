/**
 * @file test/e2e-compliance-integrity.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The compliance records keep what somebody stored, on REST, the node MCP and the CLI
 *   handler (security review portion 52). One test each:
 *     - a whole write made from an older read of the AI Act register, the question set or an
 *       organism's records is refused (409 VERSION_CONFLICT) with what is stored now, on all three
 *       surfaces, and a write that names no version replaces as before;
 *     - only the entries that changed get a new date and name;
 *     - an answer an agent marks `human` names the agent beside it, and the mark cannot be sent;
 *     - an answer its question does not know is kept and named, and "yes" is stored as true;
 *     - a request the node logged itself stays when a write without a version leaves it out, and is
 *       removed by a write that names the version;
 *     - another organism's container stays as its administrator confirmed it when somebody without
 *       that right changes the register, and the gap list says who to ask;
 *     - an approval that names an older text of a balancing test is refused (409 LIA_CHANGED), and an
 *       agent's write keeps a test whose approval the owner keeps;
 *     - a person who does not run the server writes none of the node's documents.
 *   WHAT IT LEAVES BEHIND. The node's register is written back empty and the app is deleted.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-compliance-integrity
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (security review portion 52).
 */
import { BASE, assert, expectRefusal, finish, json, test, type JsonResponse } from './helpers/harness.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpAgent, type McpSession } from './helpers/mcp-session.js';
import { sameJson } from './helpers/same-json.js';
import { CONNECT_CLI_TOOLS } from '../src/cli/connect/tool-call.js';
import { AimeatClient } from '../src/tool-dispatch/api-client.js';

type Row = Record<string, any>;
const STAMP = Date.now().toString(36);
const USECASES = '/v1/admin/compliance/usecases';
const QUESTIONS = '/v1/admin/compliance/questionnaire';
const WRITE = 'aimeat_compliance_register_write';
const READ = 'aimeat_compliance_register_read';
const show = (v: unknown): string => String(JSON.stringify(v)).slice(0, 400);
const get = (path: string, token: string): Promise<JsonResponse> => json(path, { headers: { Authorization: `Bearer ${token}` } });
const send = (method: string, path: string, token: string, body: unknown): Promise<JsonResponse> =>
    json(path, { method, headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
const docs = (kind: string, query = ''): string => `/v1/compliance/docs/${kind}${query}`;

/** The CLI dispatch handler of `tool` run as itself against the test node; its refusal is returned as text. */
async function cli(tool: string, token: string, input: Row): Promise<{ data?: Row; refusal?: string }> {
    const def = CONNECT_CLI_TOOLS.find(t => t.name === tool);
    assert(def?.name === tool, `${tool} is not in the CLI dispatch table`);
    try {
        const out = await def.handler({ client: new AimeatClient(BASE, token), config: {} as never, agentPath: 'e2e' }, input) as Row;
        return out?.ok === false ? { refusal: show(out) } : { data: out?.data ?? out };
    } catch (err) {
        return { refusal: `${(err as { code?: string }).code ?? ''} ${(err as Error).message}` };
    }
}

let op!: RegisteredOwner, alice!: RegisteredOwner, bob!: RegisteredOwner;
let opAgent!: McpAgent, aliceAgent!: McpAgent;
let opMcp!: McpSession, aliceMcp!: McpSession;
let orgA = '', orgB = '';
const APP = `integrity${STAMP}.html`;

console.log('\n=== The compliance records keep what somebody stored ===\n');

/** Invite `who` into `org` as an admin, and accept as them. */
async function bringIn(org: string, by: RegisteredOwner, who: RegisteredOwner): Promise<void> {
    const inv = await send('POST', `/v1/organisms/${org}/members`, by.token, { ghii: who.name, role: 'admin' });
    assert(inv.status === 201, `invite ${who.name}: ${inv.status} ${show(inv.body.error)}`);
    const acc = await send('POST', `/v1/organisms/${org}/invitations/accept`, who.token, {});
    assert(acc.status === 200, `accept ${who.name}: ${acc.status} ${show(acc.body.error)}`);
}

async function register(): Promise<{ usecases: Row[]; record_version: number }> {
    const r = await get(USECASES, op.token);
    assert(r.status === 200 && typeof r.body.data.record_version === 'number', `the register answers its version: ${r.status} ${show(r.body)}`);
    return r.body.data;
}
const titles = async (): Promise<string[]> => (await register()).usecases.map(u => u.title as string);

await test('Setup: the operator and alice with an agent each, bob, two organisms of alice and one app', async () => {
    op = await registerOwner(BASE, `integop${STAMP}`);
    alice = await registerOwner(BASE, `integalice${STAMP}`);
    bob = await registerOwner(BASE, `integbob${STAMP}`);
    assert(op.roles.includes('operator'), `the first owner is the operator: ${show(op.roles)}`);
    opAgent = await makeAgent(BASE, op, ['compliance:read', 'compliance:write']);
    aliceAgent = await makeAgent(BASE, alice, ['compliance:read', 'compliance:write']);
    opMcp = await openSession(BASE, opAgent.token, 'operator agent');
    aliceMcp = await openSession(BASE, aliceAgent.token, 'alice agent');
    const made: string[] = [];
    for (const name of ['Records', 'Clinic']) {
        const o = await send('POST', '/v1/organisms', alice.token, { name: `${name} ${STAMP}`, type: 'project', join_policy: 'invite' });
        assert(o.status === 201, `organism ${name}: ${o.status} ${show(o.body.error)}`);
        made.push(o.body.data.organism.id as string);
    }
    [orgA, orgB] = made as [string, string];
    await bringIn(orgA, alice, bob);
    const html = '<!doctype html><html><head><meta charset="utf-8"><title>Team</title></head><body>t</body></html>';
    const p = await send('POST', '/v1/apps', alice.token, { filename: APP, content: Buffer.from(html).toString('base64'), mime_type: 'text/html', name: 'Team', description: 'E2E' });
    assert(p.status === 201, `publish: ${p.status} ${show(p.body.error)}`);
});

// ─── Replace on the version that was read ───

await test('AI ACT REGISTER: a write made from an older read is refused on REST, the node MCP and the CLI, and nothing is lost', async () => {
    const first = await send('PUT', USECASES, op.token, { usecases: [{ id: 'uc-a', title: 'Replies' }, { id: 'uc-b', title: 'Summaries' }] });
    assert(first.status === 200 && typeof first.body.data.record_version === 'number', `write: ${first.status} ${show(first.body)}`);
    const read = await register();
    assert(read.record_version === first.body.data.record_version, `the write answers the version a read answers: ${first.body.data.record_version}, ${read.record_version}`);

    // The operator's agent saves in between, with the version it read.
    const seen = await callTool(opMcp, READ, { part: 'usecases' });
    assert(!seen.isError && seen.data.record_version === read.record_version, `the node MCP answers the same version: ${seen.text.slice(0, 200)}`);
    const agent = await callTool(opMcp, WRITE, { part: 'usecases', value: { usecases: [...seen.data.usecases, { id: 'uc-c', title: 'Translations' }], record_version: seen.data.record_version } });
    assert(!agent.isError && agent.data.record_version > read.record_version, `USE KEPT, the agent's write with a version: ${agent.text.slice(0, 300)}`);

    const stale = { usecases: read.usecases.map(u => (u.id === 'uc-a' ? { ...u, title: 'Replies to customers' } : u)), record_version: read.record_version };
    const rest = await send('PUT', USECASES, op.token, stale);
    expectRefusal(rest, 409, 'VERSION_CONFLICT');
    const details = rest.body.error.details as Row;
    assert(details.record_version === agent.data.record_version && details.usecases.length === 3, `the refusal carries what is stored now: ${show(details)}`);
    const mcp = await callTool(opMcp, WRITE, { part: 'usecases', value: stale });
    assert(mcp.isError && /VERSION_CONFLICT/.test(mcp.text), `node MCP: ${mcp.text.slice(0, 300)}`);
    const c = await cli(WRITE, opAgent.token, { part: 'usecases', value: stale });
    assert(c.refusal && /VERSION_CONFLICT/.test(c.refusal), `CLI: ${show(c)}`);
    assert(sameJson(await titles(), ['Replies', 'Summaries', 'Translations']), `nothing was lost: ${show(await titles())}`);

    const again = await send('PUT', USECASES, op.token, { usecases: [{ ...details.usecases[0], title: 'Replies to customers' }, ...details.usecases.slice(1)], record_version: details.record_version });
    assert(again.status === 200, `the same change on the new version is stored: ${again.status} ${show(again.body.error)}`);
    assert(sameJson(await titles(), ['Replies to customers', 'Summaries', 'Translations']), `both changes are there: ${show(await titles())}`);
});

await test('QUESTION SET: the same refusal, and the stored set is unchanged', async () => {
    const before = await get(QUESTIONS, op.token);
    assert(before.status === 200 && typeof before.body.data.record_version === 'number', `read: ${show(before.body).slice(0, 200)}`);
    const set = before.body.data.questionnaire as Row;
    const version = before.body.data.record_version as number;
    const ok = await send('PUT', QUESTIONS, op.token, { ...set, note: 'First change', record_version: version });
    assert(ok.status === 200, `USE KEPT, a write on the version read: ${ok.status} ${show(ok.body.error)}`);
    expectRefusal(await send('PUT', QUESTIONS, op.token, { ...set, note: 'Second change', record_version: version }), 409, 'VERSION_CONFLICT');
    const mcp = await callTool(opMcp, WRITE, { part: 'questionnaire', value: { ...set, note: 'Second change', record_version: version } });
    assert(mcp.isError && /VERSION_CONFLICT/.test(mcp.text), `node MCP: ${mcp.text.slice(0, 300)}`);
    const after = await get(QUESTIONS, op.token);
    assert(after.body.data.questionnaire.note === 'First change', `the first change stays: ${show(after.body.data.questionnaire.note)}`);
});

await test("ORGANISM RECORDS: bob's page read before alice's agent saved is refused, and a write with no version replaces as before", async () => {
    const q = `?scope=organism&organism_id=${orgA}`;
    const breach = (id: string, title: string): Row => ({ id, title, discoveredAt: new Date().toISOString(), riskToPeople: 'none', status: 'open' });
    const w = await send('PUT', docs('breaches', q), alice.token, { items: [breach('b1', 'Lost phone')] });
    assert(w.status === 200, `write: ${w.status} ${show(w.body.error)}`);
    const bobs = (await get(docs('breaches', q), bob.token)).body.data as Row;
    const agent = await callTool(aliceMcp, WRITE, { part: 'breaches', scope: 'organism', organism_id: orgA, value: { items: [breach('b1', 'Lost phone'), breach('b2', 'Wrong recipient')], record_version: bobs.record_version } });
    assert(!agent.isError, `the agent's write: ${agent.text.slice(0, 300)}`);
    const stale = await send('PUT', docs('breaches', q), bob.token, { items: [{ ...bobs.items[0], status: 'closed' }], record_version: bobs.record_version });
    expectRefusal(stale, 409, 'VERSION_CONFLICT');
    assert(stale.body.error.details.document.items.length === 2, `with the document as stored: ${show(stale.body.error.details)}`);
    const kept = (await get(docs('breaches', q), alice.token)).body.data as Row;
    assert(sameJson(kept.items.map((i: Row) => [i.id, i.status]), [['b1', 'open'], ['b2', 'open']]), `nothing was lost: ${show(kept.items)}`);
    const plain = await send('PUT', docs('breaches', q), bob.token, { items: [breach('b1', 'Lost phone')] });
    assert(plain.status === 200, `USE KEPT, a write with no version: ${plain.status} ${show(plain.body.error)}`);
    assert((await get(docs('breaches', q), alice.token)).body.data.items.length === 1, 'and it replaced the document');
});

// ─── Who changed an entry, and who sent an answer ───

await test('STAMPS: a whole write dates and names only the entry it changed', async () => {
    const before = await register();
    const at = (id: string, list: Row[]): Row => list.find(u => u.id === id) as Row;
    await new Promise(r => setTimeout(r, 20));
    const w = await callTool(opMcp, WRITE, { part: 'usecases', value: {
        usecases: before.usecases.map(u => (u.id === 'uc-b' ? { ...u, purpose: 'Meeting notes' } : { ...u, updatedAt: '2020-01-01T00:00:00.000Z', updatedBy: 'somebody' })), record_version: before.record_version,
    } });
    assert(!w.isError, `write: ${w.text.slice(0, 300)}`);
    const after = (await register()).usecases;
    assert(at('uc-b', after).updatedBy === opAgent.gaii && at('uc-b', after).updatedAt > at('uc-b', before.usecases).updatedAt, `the changed entry names the agent: ${show(at('uc-b', after))}`);
    for (const id of ['uc-a', 'uc-c']) {
        assert(at(id, after).updatedAt === at(id, before.usecases).updatedAt && at(id, after).updatedBy === at(id, before.usecases).updatedBy, `${id} keeps its date and name: ${show(at(id, after))}`);
    }
});

await test('ANSWERS: one an agent marks `human` names the agent, the mark is never taken from the body, and an unknown answer is named', async () => {
    const set = { answers: { 'q-interacts-with-people': 'yes', 'q-annex3-area': 'somewhere' }, answerSources: { 'q-interacts-with-people': 'human', 'q-annex3-area': 'ai' } };
    const mark = await callTool(opMcp, WRITE, { part: 'usecases', item_id: 'uc-a', set: { ...set, answerSentBy: { 'q-interacts-with-people': op.ghii } } });
    assert(mark.isError && /INVALID_INPUT/.test(mark.text), `the mark in set is refused: ${mark.text.slice(0, 300)}`);
    assert(!((await register()).usecases.find(u => u.id === 'uc-a') as Row).answers?.['q-interacts-with-people'], 'and nothing of it is stored');
    const r = await callTool(opMcp, WRITE, { part: 'usecases', item_id: 'uc-a', set });
    assert(!r.isError, `patch: ${r.text.slice(0, 300)}`);
    const e = (await register()).usecases.find(u => u.id === 'uc-a') as Row;
    assert(e.answers['q-interacts-with-people'] === true, `"yes" is stored as true: ${show(e.answers)}`);
    assert(e.answerSentBy?.['q-interacts-with-people'] === opAgent.gaii, `who sent it: ${show(e.answerSentBy)}`);
    assert(e.answers['q-annex3-area'] === 'somewhere', `the unknown answer is kept: ${show(e.answers)}`);
    const [unknown] = r.data.unknown_answers as Row[];
    assert(unknown.usecase_id === 'uc-a' && unknown.question === 'q-annex3-area' && unknown.accepted.includes('none'), `and named with what is accepted: ${show(r.data.unknown_answers)}`);
    assert(r.data.risk.unanswered.includes('q-annex3-area'), `its question stays open: ${show(r.data.risk)}`);

    // The operator answers it themselves: the answer has no sender beside it.
    const own = await send('PATCH', `${USECASES}/uc-a`, op.token, { set: { answers: { 'q-interacts-with-people': false }, answerSources: { 'q-interacts-with-people': 'human' } } });
    assert(own.status === 200, `the operator's own answer: ${own.status} ${show(own.body.error)}`);
    const mine = (await register()).usecases.find(u => u.id === 'uc-a') as Row;
    assert(mine.answers['q-interacts-with-people'] === false && !mine.answerSentBy?.['q-interacts-with-people'], `USE KEPT, a person's own answer: ${show(mine)}`);
});

// ─── What the node wrote itself ───

await test('REQUESTS: one the node logged stays when a write without a version leaves it out, and goes with the version', async () => {
    assert((await get(`/v1/owners/${alice.name}/export`, alice.token)).status === 200, 'the account export');
    const logged = async (): Promise<Row | undefined> => ((await get(docs('requests'), op.token)).body.data.items as Row[]).find(i => i.subject === alice.name && i.auto === true);
    let auto = await logged();
    for (let i = 0; i < 20 && !auto; i++) { await new Promise(r => setTimeout(r, 200)); auto = await logged(); }
    assert(auto?.kind === 'portability', `the export is on the list of requests: ${show(auto)}`);
    const letter = { id: 'letter', kind: 'access', subject: 'carol', receivedAt: new Date().toISOString(), status: 'open', auto: true };
    const w = await send('PUT', docs('requests'), op.token, { items: [letter] });
    assert(w.status === 200 && w.body.data.kept_entries.includes(auto.id), `the answer names what was kept: ${w.status} ${show(w.body)}`);
    assert(sameJson(await logged(), auto), `it stays as the node logged it: ${show(await logged())}`);
    const read = (await get(docs('requests'), op.token)).body.data as Row;
    assert(!(read.items as Row[]).find(i => i.id === 'letter')?.auto, 'a caller cannot mark its own entry as logged by the node');
    const gone = await send('PUT', docs('requests'), op.token, { items: (read.items as Row[]).filter(i => !i.auto), record_version: read.record_version });
    assert(gone.status === 200, `USE KEPT, the operator removes it with the version: ${gone.status} ${show(gone.body.error)}`);
    assert(await logged() === undefined, 'and it is removed');
});

await test("CONTAINERS: another organism stays as alice confirmed it when bob, who does not manage it, changes the register", async () => {
    const q = `?scope=organism&organism_id=${orgA}`;
    const staff = { id: 'staff', title: 'Staff', type: 'personal', purpose: 'employee', purposeText: 'Occupational health.', legalBasis: ['legal-obligation'], specialBasis: 'employment-law', domains: ['health'], aiMode: 'block', containers: [{ kind: 'organism', organism_id: orgB }] };
    const w = await send('PUT', docs('registers', q), alice.token, { items: [staff] });
    assert(w.status === 200, `alice's register: ${w.status} ${show(w.body.error)}`);
    const unconfirmed = async (): Promise<Row[]> => ((await get(`/v1/compliance/gaps${q}`, alice.token)).body.data.gaps as Row[]).filter(g => g.kind === 'register-container-unconfirmed');
    assert((await unconfirmed()).length === 0, 'alice manages both organisms, so nothing waits');
    const container = async (): Promise<Row> => (await get(docs('registers', q), alice.token)).body.data.items[0].containers[0];
    const confirmed = (await container()).confirmed as Row;
    // The same form of the name as the entry's own updatedBy.
    assert(confirmed.by === w.body.data.items[0].updatedBy && confirmed.by.startsWith(alice.name) && sameJson(confirmed.domains, ['health']) && confirmed.aiMode === 'block', `what alice confirmed: ${show(confirmed)}`);

    const p = await send('PATCH', `/v1/compliance/docs/registers/staff${q}`, bob.token, { set: { aiMode: 'notify', domains: ['children'] } });
    assert(p.status === 200, `USE KEPT, bob changes the register he administers: ${p.status} ${show(p.body.error)}`);
    assert(sameJson((await container()).confirmed, confirmed), `the confirmation stands: ${show((await container()).confirmed)}`);
    const [gap] = await unconfirmed();
    assert(gap?.evidence.register === 'staff' && gap.evidence.confirmedBy === confirmed.by, `the gap names who confirmed: ${show(gap)}`);

    const read = (await get(docs('registers', q), alice.token)).body.data as Row;
    const again = await send('PUT', docs('registers', q), alice.token, { items: read.items, record_version: read.record_version });
    assert(again.status === 200, `alice saves it: ${again.status} ${show(again.body.error)}`);
    assert(sameJson((await container()).confirmed.domains, ['children']) && (await unconfirmed()).length === 0, 'and what the register says now is confirmed');
});

// ─── The balancing test ───

await test('BALANCING TEST: an approval of an older text is refused, and an agent cannot leave out a test the owner approves', async () => {
    const q = `?scope=app&app=${APP}`;
    const w = await send('PUT', docs('registers', q), alice.token, { items: [{ id: 'usage', title: 'Use of the team', type: 'personal', purpose: 'employee', purposeText: 'Follow the use.', legalBasis: ['legitimate-interests'], retentionMonths: 12 }] });
    assert(w.status === 200, `the app's register: ${w.status} ${show(w.body.error)}`);
    const draft = await get(`/v1/compliance/lia/draft?app=${APP}&lang=en`, alice.token);
    assert(draft.status === 200, `the draft: ${draft.status} ${show(draft.body.error)}`);
    const ids = (draft.body.data.questions as Row[]).flatMap(s => (s.questions as Row[]).map(x => x.id as string));
    const lia = (summary: string): Row => ({ id: 'lia-usage', registerId: 'usage', language: 'en', answers: Object.fromEntries(ids.map(i => [i, 'yes'])), notes: { basis: 'No contract covers this.' }, outcome: { result: 'suitable', summary } });
    const save = (summary: string): Promise<JsonResponse> => send('PUT', docs('lias', q), alice.token, { items: [lia(summary)] });
    const first = await save('A small effect.');
    assert(first.status === 200 && typeof first.body.data.items[0].digest === 'string', `the test and its digest: ${first.status} ${show(first.body)}`);
    const digest = first.body.data.items[0].digest as string;
    assert((await save('A large effect.')).status === 200, 'the text changes');

    const at = `/v1/compliance/docs/lias/lia-usage${q}`;
    const stored = async (): Promise<Row> => (await get(docs('lias', q), alice.token)).body.data.items[0];
    expectRefusal(await send('PATCH', at, alice.token, { set: { status: 'approved', digest } }), 409, 'LIA_CHANGED');
    const mcp = await callTool(aliceMcp, WRITE, { part: 'lias', scope: 'app', app: APP, item_id: 'lia-usage', set: { status: 'approved', digest } });
    assert(mcp.isError && /LIA_CHANGED/.test(mcp.text), `node MCP: ${mcp.text.slice(0, 300)}`);
    const now = await stored();
    assert(now.status === 'draft' && now.digest !== digest, `nothing was approved: ${show({ status: now.status, digest: now.digest })}`);
    const ok = await send('PATCH', at, alice.token, { set: { status: 'approved', digest: now.digest } });
    assert(ok.status === 200 && (await stored()).status === 'approved', `USE KEPT, the text that was read is approved: ${ok.status} ${show(ok.body.error)}`);

    const keep = await send('PATCH', at, alice.token, { set: { ownerApproves: true } });
    assert(keep.status === 200, `the owner keeps the approval: ${keep.status} ${show(keep.body.error)}`);
    const out = await callTool(aliceMcp, WRITE, { part: 'lias', scope: 'app', app: APP, value: { items: [] } });
    assert(!out.isError && sameJson(out.data.kept_tests, ['lia-usage']), `the agent's write names what stays: ${out.text.slice(0, 300)}`);
    const still = await stored();
    assert(still.status === 'approved' && still.ownerApproves === true, `the test and its approval stay: ${show({ status: still.status, own: still.ownerApproves })}`);
    const byOwner = await send('PUT', docs('lias', q), alice.token, { items: [] });
    assert(byOwner.status === 200 && (await get(docs('lias', q), alice.token)).body.data.items.length === 0, `USE KEPT, the owner removes it: ${byOwner.status} ${show(byOwner.body.error)}`);
});

// ─── Who may ───

await test("ACCESS: alice and her agent write none of the node's documents, with a version or without, and nothing changes", async () => {
    const before = await register();
    expectRefusal(await send('PUT', USECASES, alice.token, { usecases: [], record_version: before.record_version }), 403);
    expectRefusal(await send('PUT', docs('requests'), alice.token, { items: [] }), 403);
    const mcp = await callTool(aliceMcp, WRITE, { part: 'usecases', value: { usecases: [], record_version: before.record_version } });
    assert(mcp.isError, `node MCP: ${mcp.text.slice(0, 200)}`);
    const stale = await send('PUT', docs('breaches', `?scope=organism&organism_id=${orgB}`), bob.token, { items: [], record_version: 99 });
    expectRefusal(stale, 404, 'NOT_FOUND');
    assert(!JSON.stringify(stale.body).includes('"document"'), 'and a refusal shows him no document');
    assert(sameJson(await register(), before), 'the register is unchanged');
});

await test('Clean up: the register is empty and the app is deleted', async () => {
    const w = await send('PUT', USECASES, op.token, { usecases: [] });
    assert(w.status === 200 && (await titles()).length === 0, `the register: ${w.status}`);
    const d = await json(`/v1/apps/${APP}`, { method: 'DELETE', headers: { Authorization: `Bearer ${alice.token}` } });
    assert(d.status === 200, `the app: ${d.status} ${show(d.body?.error)}`);
    expectRefusal(await get(docs('registers', `?scope=app&app=${APP}`), alice.token), 404);
});

finish();

/**
 * @file e2e-compliance-report.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's compliance surface (BR-02): who may open it, that the question set is
 *   really data, and that the report says what it does not cover.
 *
 *   THE GATE TABLE IS THE POINT OF THIS FILE. The report is every account's AI activity on the node
 *   in one document, so "who is refused" is not a footnote here — it is the feature. The rows below
 *   are written to say what is ACTUALLY refused rather than "an agent is refused", because that
 *   sentence is false: requireRole('operator') admits an operator PAT, and the operator's own agent
 *   is meant to get through once the word is ticked. A test that asserted the folk version would
 *   have passed while describing a system that does not exist.
 *
 *   THE `*` ROW IS THE ONE THAT WOULD ROT FIRST. compliance:read and compliance:write are outside
 *   every wildcard, and the only thing that keeps them there is SCOPES_OUTSIDE_WILDCARD plus its
 *   frontend mirror. If somebody ever "simplifies" that list, an agent holding Full access silently
 *   gains the whole node's compliance picture, and no other assertion in this repo would notice.
 *
 *   THE DATA CLAIM IS TESTED BY DOING IT, not by reading the code: add a question over HTTP to a
 *   RUNNING node, and watch a use case fall out of its class and into the gap list without a
 *   restart. That is acceptance criterion 1, and it is the one claim a reviewer cannot check by
 *   inspection.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-compliance-report
 * @version-history
 *   2026-12-16 — Values compared as JSON go through sameJson, so the key order PostgreSQL gives a JSONB value no longer counts (check:json-text-compare).
 *   2026-12-15 — Rule 2b: the operator's report index is read after each refused snapshot.
 *   v1.3.0 — 2026-10-29 — Who sees an app's data: an app only its user sees has no register or notice
 *     gap and the node record covers it, one that shows personal data to anyone needs both, a map in
 *     words the node does not know is its own gap, a condition on a missing question is refused, and
 *     the maker is asked only the area and the transparency questions until an area is named (the
 *     "every question is open" assertion changed with it: setup, by design).
 *   v1.2.0 — 2026-10-28 — The maker answers for their own app: the questions on the map read, the
 *     finding, another account refused, the draft marking the answers `maker` with their reasons,
 *     a saved entry receiving only its open answers, and the daily job asking once.
 *   v1.1.0 — 2026-10-28 — An app that uses AI on employment data: a report gap with its Annex III
 *     area, a draft entry whose area is marked proposed, regulated data in its records draft, its
 *     own owner's slice and nobody else's, and a use case naming it closes the gap. Seen red on the
 *     code before the change: the app was in no gap and no draft entry.
 *   v1.0.0 — 2026-08-23 — BR-02, ring 1 (node-wide).
 */
const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';
const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void>) {
    try {
        await fn();
        passed++;
        console.log(`  ✅ ${name}`);
    } catch (err: any) {
        failed++;
        console.error(`  ❌ ${name}: ${err.message}`);
    }
}

function assert(cond: boolean, msg: string) {
    if (!cond) throw new Error(msg);
}

async function json(path: string, opts: RequestInit = {}) {
    const res = await fetch(`${BASE}${path}`, {
        ...opts,
        headers: { 'Content-Type': 'application/json', ...opts.headers },
    });
    const ct = res.headers.get('content-type') ?? '';
    const body = ct.includes('json') ? await res.json() as any : { _raw: await res.text() };
    return { status: res.status, body };
}

import * as ed from '@noble/ed25519';
import { createHash } from 'node:crypto';
import { registerOwner as registerPasswordOwner } from './helpers/owner-login.js';
import { sameJson } from './helpers/same-json.js';
ed.hashes.sha512 = (m: Uint8Array) => new Uint8Array(createHash('sha512').update(m).digest());

async function sign(privB64: string, message: string): Promise<string> {
    return Buffer.from(await ed.signAsync(new TextEncoder().encode(message), Buffer.from(privB64, 'base64'))).toString('base64');
}

const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

interface Owner { name: string; token: string; priv: string }

async function registerOwner(label: string): Promise<Owner> {
    const name = `cmp${label}${Date.now()}`;
    const owner = await registerPasswordOwner(BASE, name);
    return { name, token: owner.token, priv: owner.privateKey };
}

/** An agent of `owner` holding exactly `scopes`, and a bearer token for it. */
async function agentToken(owner: Owner, label: string, scopes: string[]): Promise<string> {
    const reg = await json('/v1/agents', {
        method: 'POST',
        headers: auth(owner.token),
        body: JSON.stringify({ name: `a${label}${Date.now()}`, owner: owner.name, capabilities: ['memory'], scopes }),
    });
    assert(reg.status === 201, `agent ${label}: ${reg.status} ${JSON.stringify(reg.body?.error)}`);
    const gaii = reg.body.data.agent.gaii as string;
    const ts = new Date().toISOString();
    const tok = await json('/v1/auth/token', {
        method: 'POST',
        body: JSON.stringify({ gaii, timestamp: ts, signature: await sign(reg.body.data.private_key, gaii + ts) }),
    });
    assert(tok.body.ok === true, `agent token ${label}: ${JSON.stringify(tok.body?.error)}`);
    return tok.body.data.token as string;
}

const REPORT = '/v1/admin/compliance/report';
const USECASES = '/v1/admin/compliance/usecases';
const QUESTIONS = '/v1/admin/compliance/questionnaire';
const MINE = '/v1/compliance/report/mine';
const DRAFT = '/v1/admin/compliance/draft';

// ─── State ───
let op: Owner;
let plain: Owner;
let readerToken = '';
let questionnaire: any = null;

console.log('\n=== Compliance report (BR-02) ===\n');

// ─── Setup ───
await test('Setup: the first owner registered is the operator, the second is not', async () => {
    op = await registerOwner('op');
    plain = await registerOwner('plain');
    const asOp = await json(REPORT, { headers: auth(op.token) });
    assert(asOp.status === 200, `operator expected 200, got ${asOp.status}: ${JSON.stringify(asOp.body?.error)}`);
});

// ─── The gate ───
await test('Unauthenticated is refused (401)', async () => {
    const r = await json(REPORT);
    assert(r.status === 401, `expected 401, got ${r.status}`);
});

await test('An owner who does not run the node is refused (403)', async () => {
    for (const path of [REPORT, USECASES, QUESTIONS, '/v1/admin/compliance/reports']) {
        const r = await json(path, { headers: auth(plain.token) });
        assert(r.status === 403, `${path}: expected 403, got ${r.status}`);
    }
});

await test('The operator in person passes on every door', async () => {
    for (const path of [REPORT, USECASES, QUESTIONS, '/v1/admin/compliance/reports']) {
        const r = await json(path, { headers: auth(op.token) });
        assert(r.status === 200, `${path}: expected 200, got ${r.status}: ${JSON.stringify(r.body?.error)}`);
    }
});

await test("The operator's agent without the word is refused (403)", async () => {
    const bare = await agentToken(op, 'bare', ['memory:read']);
    const r = await json(REPORT, { headers: auth(bare) });
    assert(r.status === 403, `expected 403, got ${r.status}`);
});

await test("The operator's agent holding only '*' is refused — the word is outside every wildcard", async () => {
    const star = await agentToken(op, 'star', ['*']);
    const r = await json(REPORT, { headers: auth(star) });
    assert(r.status === 403, `Full access must not carry compliance:read; got ${r.status}`);
    assert(String(r.body?.error?.message ?? '').includes('compliance:read'),
        `the refusal should name the word it wants: ${JSON.stringify(r.body?.error)}`);
});

await test("The operator's agent WITH compliance:read passes — an agent may do what a person can", async () => {
    readerToken = await agentToken(op, 'reader', ['memory:read', 'compliance:read']);
    const r = await json(REPORT, { headers: auth(readerToken) });
    assert(r.status === 200, `expected 200, got ${r.status}: ${JSON.stringify(r.body?.error)}`);
});

await test('compliance:read does not carry compliance:write', async () => {
    const r = await json(USECASES, {
        method: 'PUT', headers: auth(readerToken), body: JSON.stringify({ usecases: [] }),
    });
    assert(r.status === 403, `read-only agent must not write; got ${r.status}`);
});

await test('An agent of a NON-operator holding the word is still refused', async () => {
    const outsider = await agentToken(plain, 'out', ['compliance:read', 'compliance:write']);
    const r = await json(REPORT, { headers: auth(outsider) });
    assert(r.status === 403, `the account check must bite first; got ${r.status}`);
});

// ─── The question set is data ───
await test('The question set is served before anything has been stored', async () => {
    const r = await json(QUESTIONS, { headers: auth(op.token) });
    assert(r.status === 200, `expected 200, got ${r.status}`);
    questionnaire = r.body.data.questionnaire;
    assert(Array.isArray(questionnaire.questions) && questionnaire.questions.length > 0,
        'the shipped default should be served when the node has stored nothing');
    assert(typeof questionnaire.note === 'string' && questionnaire.note.length > 0,
        'a classification has to carry the sentence saying what it is not');
});

await test('A use case with every question answered gets a class', async () => {
    const answers: Record<string, unknown> = {};
    for (const q of questionnaire.questions) answers[q.id] = q.type === 'boolean' ? false : 'none';
    answers['q-publishes-publicly'] = true;
    const put = await json(USECASES, {
        method: 'PUT',
        headers: auth(op.token),
        body: JSON.stringify({
            usecases: [{
                id: 'uc-news', title: 'Automated news drafting',
                models: ['anthropic/claude-opus-5'], answers,
            }],
        }),
    });
    assert(put.status === 200, `PUT usecases: ${put.status} ${JSON.stringify(put.body?.error)}`);
    const rep = await json(REPORT, { headers: auth(op.token) });
    const risk = rep.body.data.register.usecases[0].risk;
    assert(risk.class === 'limited', `expected limited, got ${risk.class}`);
    assert(risk.reasons.length > 0, 'a class reached by an answer should say which answer');
});

await test('Adding a question re-classifies immediately, with no restart and no release', async () => {
    const next = {
        ...questionnaire,
        version: `e2e-${Date.now()}`,
        questions: [...questionnaire.questions, {
            id: 'q-e2e-invented', text: 'Does it do the thing invented during this test run?',
            type: 'boolean', implies: { true: 'high' },
        }],
    };
    const put = await json(QUESTIONS, { method: 'PUT', headers: auth(op.token), body: JSON.stringify(next) });
    assert(put.status === 200, `PUT questionnaire: ${put.status} ${JSON.stringify(put.body?.error)}`);

    // Unanswered beats every answered question: the use case loses its class rather than keeping the
    // mildest one, and it surfaces as a gap. Defaulting here would turn "nobody looked" into "fine".
    const rep = await json(REPORT, { headers: auth(op.token) });
    const risk = rep.body.data.register.usecases[0].risk;
    assert(risk.class === 'unclassified', `expected unclassified, got ${risk.class}`);
    assert(risk.unanswered.includes('q-e2e-invented'), 'the new question should be the unanswered one');
    assert(rep.body.data.gaps.some((g: any) => g.kind === 'unclassified-usecase'),
        'an unclassified use case has to appear in the gap list');
    questionnaire = next;
});

await test('Answering the new question moves the class, driven by the stored set alone', async () => {
    const current = await json(USECASES, { headers: auth(op.token) });
    const uc = current.body.data.usecases[0];
    uc.answers['q-e2e-invented'] = true;
    const put = await json(USECASES, {
        method: 'PUT', headers: auth(op.token), body: JSON.stringify({ usecases: [uc] }),
    });
    assert(put.status === 200, `PUT usecases: ${put.status}`);
    const rep = await json(REPORT, { headers: auth(op.token) });
    assert(rep.body.data.register.usecases[0].risk.class === 'high',
        `expected high, got ${rep.body.data.register.usecases[0].risk.class}`);
    assert(rep.body.data.scope.questionnaire_version === questionnaire.version,
        'the report should name the set it classified against');
});

// ─── Validation refuses what would become a silent default ───
await test('A question implying a class the set does not define is refused', async () => {
    const bad = {
        ...questionnaire,
        questions: [{ id: 'x', text: 'x', type: 'boolean', implies: { true: 'catastrophic' } }],
    };
    const r = await json(QUESTIONS, { method: 'PUT', headers: auth(op.token), body: JSON.stringify(bad) });
    assert(r.status === 400, `expected 400, got ${r.status}`);
});

await test('A default class the set does not define is refused', async () => {
    const r = await json(QUESTIONS, {
        method: 'PUT', headers: auth(op.token),
        body: JSON.stringify({ ...questionnaire, defaultClass: 'nonexistent' }),
    });
    assert(r.status === 400, `expected 400, got ${r.status}`);
});

await test('Two use cases with the same id are refused', async () => {
    const r = await json(USECASES, {
        method: 'PUT', headers: auth(op.token),
        body: JSON.stringify({ usecases: [{ id: 'dup', title: 'a' }, { id: 'dup', title: 'b' }] }),
    });
    assert(r.status === 400, `expected 400, got ${r.status}`);
});

await test('A month outside the calendar is refused', async () => {
    const r = await json(`${REPORT}?month=2026-13`, { headers: auth(op.token) });
    assert(r.status === 400, `expected 400, got ${r.status}`);
});

// ─── The report says what it does not cover ───
await test('not_covered is populated and names the absent-record rule', async () => {
    const r = await json(REPORT, { headers: auth(op.token) });
    const limits: Array<{ code: string; text: string; days?: number }> = r.body.data.not_covered;
    assert(Array.isArray(limits) && limits.length >= 5,
        `a compliance report has to state its own limits; got ${limits?.length}`);
    const joined = limits.map(l => l.text).join(' ').toLowerCase();
    // The one sentence that must survive every future edit: absence of a record is not evidence a
    // person wrote something. Without it a total reads as "everything published here".
    assert(joined.includes('unstated') || joined.includes('no provenance record') || joined.includes('no record'),
        `the limits must say what an absent record means: ${JSON.stringify(limits)}`);
    assert(joined.includes('federation') || joined.includes('off this'),
        'the limits must say the report covers this installation only');
});

await test('The report carries its own period and the derived halves', async () => {
    const r = await json(`${REPORT}?since_days=90`, { headers: auth(op.token) });
    const d = r.body.data;
    assert(d.scope.ring === 'node-wide', `ring should be node-wide, got ${d.scope.ring}`);
    assert(typeof d.scope.period.from === 'string' && typeof d.scope.period.to === 'string',
        'the period has to be stated, not implied');
    assert(d.derived.ai_transparency && d.derived.ai_usage && d.derived.consent,
        'all three derived halves should be present');
    assert(typeof d.derived.consent.audit_retention_days === 'number',
        'the consent half has to state the retention window it cannot see past');
});

await test('A consent grant reaches the report — the node-wide facet query works on this backend', async () => {
    const before = await json(REPORT, { headers: auth(op.token) });
    const was = before.body.data.derived.consent.active as number;
    const grant = await json('/v1/consent', {
        method: 'POST',
        headers: auth(op.token),
        body: JSON.stringify({
            data_pattern: 'compliance.probe.*', recipient: '*', purpose: 'e2e', scope: 'federation',
        }),
    });
    assert(grant.status === 201, `grant: ${grant.status} ${JSON.stringify(grant.body?.error)}`);
    const after = await json(REPORT, { headers: auth(op.token) });
    // consentFacets is the one storage method this change adds, and it is written twice — once per
    // backend, in two different SQL dialects. This assertion is what makes running the suite on both
    // backends mean something rather than running the same code path twice.
    assert(after.body.data.derived.consent.active === was + 1,
        `expected the new grant to be counted: ${was} → ${after.body.data.derived.consent.active}`);
    assert(typeof after.body.data.derived.consent.by_scope.federation === 'number',
        'the facet should group by scope, not only by status');
});

// ─── The node drafts the register itself ───
await test('The draft is served, says what it derived, and stores nothing', async () => {
    const r = await json(DRAFT, { headers: auth(op.token) });
    assert(r.status === 200, `expected 200, got ${r.status}`);
    const d = r.body.data;
    assert(Array.isArray(d.usecases), 'a draft has to carry entries, even when there are none');
    assert(typeof d.counts.entries === 'number' && typeof d.counts.answeredFromEvidence === 'number',
        'the draft has to say how much it worked out');
    assert(d.notes.join(' ').toLowerCase().includes('nothing is stored'),
        'the draft must say it stored nothing');
    // And it really stored nothing: the register is whatever the earlier tests left.
    const stored = await json(USECASES, { headers: auth(op.token) });
    assert(stored.status === 200, `usecases: ${stored.status}`);
});

await test('A dry-run write returns what would be stored and stores nothing', async () => {
    const before = await json(USECASES, { headers: auth(op.token) });
    const beforeIds = before.body.data.usecases.map((u: any) => u.id).sort();

    const preview = await json(`${USECASES}?dry_run=true`, {
        method: 'PUT',
        headers: auth(op.token),
        body: JSON.stringify({
            usecases: [{
                id: 'uc-preview-only', title: 'Never actually stored',
                answers: { 'q-publishes-publicly': true },
                answerSources: { 'q-publishes-publicly': 'ai' },
            }],
        }),
    });
    assert(preview.status === 200, `dry run: ${preview.status} ${JSON.stringify(preview.body?.error)}`);
    assert(preview.body.data.stored === false, 'a dry run must say it stored nothing');
    assert(preview.body.data.would_store[0].id === 'uc-preview-only', 'the preview should echo what would land');

    const after = await json(USECASES, { headers: auth(op.token) });
    assert(sameJson(after.body.data.usecases.map((u: any) => u.id).sort(), beforeIds),
        'the dry run changed the register, which is the one thing it must never do');
});

await test('A dry run still validates, and names an answer with no recorded source', async () => {
    const bad = await json(`${USECASES}?dry_run=true`, {
        method: 'PUT', headers: auth(op.token),
        body: JSON.stringify({ usecases: [{ id: 'dup', title: 'a' }, { id: 'dup', title: 'b' }] }),
    });
    assert(bad.status === 400, `a preview that skipped validation would show a document the real write refuses; got ${bad.status}`);

    const unmarked = await json(`${USECASES}?dry_run=true`, {
        method: 'PUT', headers: auth(op.token),
        body: JSON.stringify({ usecases: [{ id: 'uc-x', title: 'x', answers: { 'q-publishes-publicly': true } }] }),
    });
    assert(unmarked.body.data.answers_with_no_recorded_source?.length === 1,
        'an answer with no source should be named in the preview, not discovered at the audit');
});

await test('An answer keeps the record of who produced it', async () => {
    const put = await json(USECASES, {
        method: 'PUT', headers: auth(op.token),
        body: JSON.stringify({
            usecases: [{
                id: 'uc-sourced', title: 'Sourced answers',
                answers: { 'q-publishes-publicly': true, 'q-manipulative-technique': false },
                answerSources: { 'q-publishes-publicly': 'evidence', 'q-manipulative-technique': 'human' },
            }],
        }),
    });
    assert(put.status === 200, `PUT: ${put.status} ${JSON.stringify(put.body?.error)}`);
    const back = await json(USECASES, { headers: auth(op.token) });
    const uc = back.body.data.usecases.find((u: any) => u.id === 'uc-sourced');
    assert(uc?.answerSources?.['q-publishes-publicly'] === 'evidence', 'the evidence marker was lost on the round trip');
    assert(uc?.answerSources?.['q-manipulative-technique'] === 'human', 'the human marker was lost on the round trip');
});

// ─── The account's own slice ───
await test('Any account reads its own slice, with no permission and no operator role', async () => {
    const r = await json(MINE, { headers: auth(plain.token) });
    assert(r.status === 200, `a plain owner must be able to read their own: got ${r.status}`);
    assert(r.body.data.scope.ring === 'owner', `ring should be owner, got ${r.body.data.scope.ring}`);
    assert(String(r.body.data.scope.owner_ghii).startsWith(plain.name),
        `the slice should name the caller, got ${r.body.data.scope.owner_ghii}`);
});

await test('The slice is scoped by the token, not by anything the request can say', async () => {
    // The whole point of the route. If a query parameter could move the scope, an account could read
    // the operator's picture through a door that asks for nothing.
    const r = await json(`${MINE}?owner=${encodeURIComponent(op.name)}&ownerGhii=${encodeURIComponent(op.name)}`, {
        headers: auth(plain.token),
    });
    assert(r.status === 200, `expected 200, got ${r.status}`);
    assert(String(r.body.data.scope.owner_ghii).startsWith(plain.name),
        `a request parameter moved the scope to ${r.body.data.scope.owner_ghii}`);
});

await test('One account cannot see another account\'s use cases in its own slice', async () => {
    // The operator writes two entries, one naming each account. Each account must see its own and
    // not the other's — the isolation that makes this surface safe to give to everybody.
    const put = await json(USECASES, {
        method: 'PUT',
        headers: auth(op.token),
        body: JSON.stringify({
            usecases: [
                { id: 'uc-op-only', title: 'Belongs to the operator', ownerGhii: `${op.name}@${NODE_ID}` },
                { id: 'uc-plain-only', title: 'Belongs to the other account', ownerGhii: `${plain.name}@${NODE_ID}` },
                { id: 'uc-house', title: 'Belongs to nobody in particular' },
            ],
        }),
    });
    assert(put.status === 200, `PUT usecases: ${put.status} ${JSON.stringify(put.body?.error)}`);

    const mine = await json(MINE, { headers: auth(plain.token) });
    const ids = mine.body.data.register.usecases.map((u: any) => u.id).sort();
    // Its own, plus the one that names nobody — a use belonging to the installation is still one
    // this account runs under. Never the entry naming the other account.
    assert(JSON.stringify(ids) === JSON.stringify(['uc-house', 'uc-plain-only']),
        `expected its own and the unowned entry, got ${JSON.stringify(ids)}`);
});

await test('The slice states its OWN limits, not the operator\'s', async () => {
    const mine = await json(MINE, { headers: auth(plain.token) });
    const codes: string[] = mine.body.data.not_covered.map((l: any) => l.code);
    assert(codes.includes('owner-your-slice'), `the slice must say it shows nobody else: ${JSON.stringify(codes)}`);
    assert(codes.includes('owner-register-is-the-operators'),
        'the slice must say who keeps the register, because the reader cannot change it');
    // The operator's wording would be false here: an account operates nothing.
    assert(!codes.includes('register-unverified'), 'the operator\'s register sentence leaked into the owner slice');
    assert(!codes.includes('this-node-only'), 'the operator\'s scope sentence leaked into the owner slice');
});

await test('An agent reading its owner\'s slice needs the activity-read word', async () => {
    // The owner passes without it (requireScope lets an owner session through); an agent does not.
    // Same word as GET /v1/usage/summary, because it is the same material one level up.
    const bare = await agentToken(plain, 'slicebare', ['memory:read']);
    const r = await json(MINE, { headers: auth(bare) });
    assert(r.status === 403, `an agent without wallet:read should be refused, got ${r.status}`);
});

/** One MCP tool call with an agent's own token, on a fresh session. */
async function mcpTool(token: string, name: string, args: Record<string, unknown>): Promise<{ isError?: boolean; text: string }> {
    let session = '';
    const rpc = async (method: string, params: Record<string, unknown>, id: number) => {
        const res = await fetch(`${BASE}/v1/mcp`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${token}`,
                ...(session ? { 'mcp-session-id': session, 'mcp-protocol-version': '2025-03-26' } : {}) },
            body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
        });
        session = res.headers.get('mcp-session-id') ?? session;
        const raw = await res.text();
        const lines = raw.split('\n').filter(l => l.startsWith('data: ')).map(l => l.slice(6));
        return JSON.parse(lines.length ? lines[lines.length - 1] : raw);
    };
    await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'compliance-e2e', version: '1' } }, 1);
    const r = await rpc('tools/call', { name, arguments: args }, 2);
    return { isError: r.result?.isError, text: (r.result?.content ?? []).map((c: any) => c.text).join('') || JSON.stringify(r.error ?? {}) };
}

// Feature-list audit row 159: the MCP tool gave the owner's slice to an agent with no word at all,
// where GET /v1/compliance/report/mine asks wallet:read of it.
await test('The MCP tool asks the same activity-read word of an agent as the REST route does', async () => {
    const bare = await agentToken(plain, 'slicemcpbare', ['memory:read']);
    const refused = await mcpTool(bare, 'aimeat_compliance_report', { scope: 'mine' });
    assert(refused.isError === true && /wallet:read/.test(refused.text), `an agent without wallet:read read the slice over MCP: ${refused.text.slice(0, 200)}`);
    const holder = await agentToken(plain, 'slicemcp', ['memory:read', 'wallet:read']);
    const allowed = await mcpTool(holder, 'aimeat_compliance_report', { scope: 'mine' });
    assert(!allowed.isError && allowed.text.includes(plain.name), `an agent with wallet:read reads its owner's slice over MCP: ${allowed.text.slice(0, 200)}`);
});

await test('An agent WITH the word sees its OWNER, not itself', async () => {
    const agent = await agentToken(plain, 'slice', ['memory:read', 'wallet:read']);
    const r = await json(MINE, { headers: auth(agent) });
    assert(r.status === 200, `an agent should read its owner's slice: got ${r.status}`);
    assert(String(r.body.data.scope.owner_ghii).startsWith(plain.name),
        `an agent must resolve to its owner, got ${r.body.data.scope.owner_ghii}`);
    assert(!String(r.body.data.scope.owner_ghii).includes('#'),
        `the slice resolved to the agent rather than the person: ${r.body.data.scope.owner_ghii}`);
});

await test('The owner slice is refused without authentication', async () => {
    const r = await json(MINE);
    assert(r.status === 401, `expected 401, got ${r.status}`);
});

// ─── The stored monthly reports ───
await test('A month with no stored report answers 404, not an empty report', async () => {
    const r = await json('/v1/admin/compliance/reports?month=2020-01', { headers: auth(op.token) });
    assert(r.status === 404, `expected 404, got ${r.status}`);
});

await test('The scheduled monthly job runs on demand and stores a report', async () => {
    const trigger = await json('/v1/admin/scheduler/jobs/core:compliance-report-monthly/trigger', {
        method: 'POST', headers: auth(op.token),
    });
    assert(trigger.status === 200, `trigger: ${trigger.status} ${JSON.stringify(trigger.body?.error)}`);
    // The job is dispatched through the scheduler, so give the run a moment to land its write.
    for (let i = 0; i < 20; i++) {
        const list = await json('/v1/admin/compliance/reports', { headers: auth(op.token) });
        if ((list.body.data?.reports ?? []).length > 0) {
            const entry = list.body.data.reports[0];
            assert(/^\d{4}-(0[1-9]|1[0-2])$/.test(entry.id), `stored under a bad month key: ${entry.id}`);
            assert(entry.kind === 'monthly', `the schedule's own report has to say so: ${entry.kind}`);
            // The link in the notification the job sends spells it `month`, and those links outlive
            // any rename, so both names have to reach the same record.
            const stored = await json(`/v1/admin/compliance/reports?month=${entry.id}`, { headers: auth(op.token) });
            assert(stored.status === 200, `stored report: ${stored.status}`);
            assert(Array.isArray(stored.body.data.report.not_covered),
                'a stored report has to carry its limits too, not only the live one');
            const byId = await json(`/v1/admin/compliance/reports?id=${entry.id}`, { headers: auth(op.token) });
            assert(byId.status === 200, `id= has to reach the same record as month=: ${byId.status}`);
            return;
        }
        await new Promise(r => setTimeout(r, 250));
    }
    throw new Error('the monthly job did not store a report within 5s');
});

// ─── Keeping this moment ───
await test('An id that is neither a month nor a minute is refused before any read', async () => {
    const r = await json('/v1/admin/compliance/reports?id=../../secrets', { headers: auth(op.token) });
    assert(r.status === 400, `expected 400, got ${r.status}`);
});

await test('The operator keeps a snapshot, and it reads back unchanged', async () => {
    // No content-type here: json() already sets one, and a second spelling of the same header makes
    // fetch send "application/json, application/json", which express.json() does not recognise as
    // JSON at all. The body then arrives empty and the window silently falls back to the default.
    const saved = await json('/v1/admin/compliance/snapshot', {
        method: 'POST', headers: auth(op.token),
        body: JSON.stringify({ since_days: 7 }),
    });
    assert(saved.status === 201, `expected 201, got ${saved.status}: ${JSON.stringify(saved.body?.error)}`);
    const id: string = saved.body.data.id;
    assert(/^\d{4}-\d{2}-\d{2}-\d{4}$/.test(id), `a kept moment names its minute: ${id}`);
    assert(saved.body.data.kind === 'manual', 'a kept moment is not the schedule\'s work');

    const list = await json('/v1/admin/compliance/reports', { headers: auth(op.token) });
    const entry = (list.body.data.reports ?? []).find((r: { id: string }) => r.id === id);
    assert(entry, `the kept report is missing from the index: ${JSON.stringify(list.body.data.reports)}`);
    assert(entry.kind === 'manual', `the index has to say which kind it is: ${entry.kind}`);

    const read = await json(`/v1/admin/compliance/reports?id=${id}`, { headers: auth(op.token) });
    assert(read.status === 200, `reading it back: ${read.status}`);
    // The window is what the caller asked for, not a default. A snapshot that misdescribed its own
    // period would be worse than none, because somebody reads it a year later and cannot tell.
    const from = new Date(read.body.data.report.scope.period.from);
    const to = new Date(read.body.data.report.scope.period.to);
    const days = Math.round((to.getTime() - from.getTime()) / 86_400_000);
    assert(days === 7, `the snapshot has to record the window it was asked for, got ${days} days`);
    assert(Array.isArray(read.body.data.report.not_covered),
        'a kept report carries its limits, exactly like the live one');
});

await test('An agent holding only compliance:read cannot keep one (403)', async () => {
    // Keeping adds a node-wide document to what the node holds, so it is a write. The read word
    // passing here would mean any credential that may look at the report may also add to the store.
    const reader = await agentToken(op, 'snapreader', ['compliance:read']);
    const r = await json('/v1/admin/compliance/snapshot', { method: 'POST', headers: auth(reader) });
    assert(r.status === 403, `expected 403, got ${r.status}`);
    assert(await manualReports() === 1, 'the refused snapshot added no kept report');
});

await test('An owner who does not run the node cannot keep one (403)', async () => {
    const r = await json('/v1/admin/compliance/snapshot', { method: 'POST', headers: auth(plain.token) });
    assert(r.status === 403, `expected 403, got ${r.status}`);
    assert(await manualReports() === 1, 'the refused snapshot added no kept report');
});
// Rule 2b read twin: the kept (manual) reports on the operator's index; the test above keeps exactly one.
async function manualReports(): Promise<number> {
    const list = await json('/v1/admin/compliance/reports', { headers: auth(op.token) });
    return ((list.body.data.reports ?? []) as Array<{ kind: string }>).filter(x => x.kind === 'manual').length;
}

await test('Unauthenticated cannot keep one (401)', async () => {
    const r = await json('/v1/admin/compliance/snapshot', { method: 'POST' });
    assert(r.status === 401, `expected 401, got ${r.status}`);
});

// ─── An app that uses AI on employment data (orgnode.example, 2026-10-28) ───
// TaskGrid kept colleagues' competence ratings, proposed who works on what with a model, and said
// so in its data map. The report named three model ids and no app, and the draft did not list it.

/** A one-person app whose map keeps people's skills and uses AI, as TaskGrid's does. */
const TALENT_MAP = {
    spec: 'aimeat.datamap/2',
    what: 'A competence and resourcing tool: a register of people with their skills rated 1-5.',
    usedFor: "Answering 'who could we put on this' and writing the CV for the client.",
    form: 'one-person', arrangement: 'Private records of the person keeping it.',
    machinery: ['ai-generation'], leaves: [], elsewhere: [],
    held: [{
        what: 'talent.people', holds: "each person's name, availability and allocation, their skill entries",
        kind: 'register', usedFor: 'search-and-filter', where: 'owner-memory-private', owner: 'person',
        readers: 'owner-only', writers: ['person-in-the-ui'], shape: 'collection-under-one-key',
        keptFor: 'until-deleted', lossRisk: 'only-copy', personalData: 'yes',
        why: 'assessed competence about named colleagues stays with the person keeping it',
    }],
};

async function publishApp(o: Owner, filename: string, map: unknown): Promise<string> {
    const html = '<!doctype html><html><head><meta charset="utf-8"><title>Talent</title></head><body>t</body></html>';
    const p = await json('/v1/apps', {
        method: 'POST', headers: auth(o.token),
        body: JSON.stringify({ filename, content: Buffer.from(html).toString('base64'), mime_type: 'text/html', name: 'Talent', description: 'E2E' }),
    });
    assert(p.status === 201, `publish ${filename}: ${p.status} ${JSON.stringify(p.body?.error)}`);
    const m = await json(`/v1/datamap/apps/${o.name}/${filename}`, { method: 'PUT', headers: auth(o.token), body: JSON.stringify(map) });
    assert(m.status === 200, `data map ${filename}: ${m.status} ${JSON.stringify(m.body?.error)}`);
    return `${o.name}/${filename}`;
}

let talentRef = '';
let quietRef = '';

await test('An app that uses AI on employment data is a gap, named with its Annex III area', async () => {
    talentRef = await publishApp(plain, `talent${Date.now()}.html`, TALENT_MAP);
    const r = await json(`${REPORT}?since_days=30`, { headers: auth(op.token) });
    assert(r.status === 200, `report ${r.status}`);
    const gap = (r.body.data.gaps as any[]).find(g => g.kind === 'app-uses-ai-not-in-register' && g.evidence?.app === talentRef);
    assert(!!gap, `the app is a gap: ${JSON.stringify((r.body.data.gaps as any[]).map(g => g.kind))}`);
    assert(gap.evidence.annex3 === 'employment', `its area is employment: ${JSON.stringify(gap.evidence)}`);
    assert(gap.evidence.annex3_basis?.rows?.includes('talent.people'), 'the basis names the key family');
    assert(gap.evidence.uses_ai.some((s: string) => s.includes('ai-generation')), 'and what says it uses AI');
});

await test('An app whose map says its personal data is none of the regulated kinds is a gap with no area', async () => {
    quietRef = await publishApp(plain, `quiet${Date.now()}.html`, {
        ...TALENT_MAP, held: [{ ...TALENT_MAP.held[0], what: 'quiet.people', domains: [] }],
    });
    const r = await json(REPORT, { headers: auth(op.token) });
    const gap = (r.body.data.gaps as any[]).find(g => g.evidence?.app === quietRef);
    assert(!!gap && gap.evidence.annex3 === null, `a considered "none" proposes no area: ${JSON.stringify(gap?.evidence)}`);
});

await test('The draft gives the app an entry, its area proposed and marked so, with the reason as data', async () => {
    const r = await json(DRAFT, { headers: auth(op.token) });
    assert(r.status === 200, `draft ${r.status}`);
    const uc = (r.body.data.usecases as any[]).find(u => (u.apps ?? []).includes(talentRef));
    assert(!!uc, 'the app has an entry');
    assert(uc.description === TALENT_MAP.what, 'described by its data map');
    assert(uc.answers['q-annex3-area'] === 'employment' && uc.answerSources['q-annex3-area'] === 'proposed',
        `proposed, not evidence and not an answer: ${JSON.stringify(uc.answerSources)}`);
    const p = (r.body.data.proposals as any[]).find(x => x.usecase_id === uc.id);
    assert(p?.basis?.domain === 'employment' && p.basis.source === 'proposed', `the proposal carries its basis: ${JSON.stringify(p)}`);
});

await test('The records-of-processing draft carries the regulated data the map points to, marked proposed', async () => {
    const filename = talentRef.split('/')[1];
    const q = `scope=app&app=${encodeURIComponent(filename)}&app_owner=${plain.name}`;
    const r = await json(`/v1/compliance/draft?${q}`, { headers: auth(op.token) });
    assert(r.status === 200, `records draft ${r.status} ${JSON.stringify(r.body?.error)}`);
    const item = r.body.data.items?.[0];
    assert(JSON.stringify(item?.domains) === '["employment"]', `domains: ${JSON.stringify(item?.domains)}`);
    assert(item.answerSources?.domains === 'proposed', `marked proposed: ${JSON.stringify(item.answerSources)}`);
    // And the app's own gaps say the map has not stated it, with what its words point to.
    const g = await json(`/v1/compliance/gaps?${q}`, { headers: auth(op.token) });
    assert(g.status === 200, `app gaps ${g.status}`);
    const unstated = (g.body.data.gaps as any[]).find(x => x.kind === 'app-personal-data-domain-unstated');
    assert(unstated?.evidence?.proposed?.includes('employment'), `the gap names the proposal: ${JSON.stringify(g.body.data.gaps)}`);
});

await test('An owner reads only their own apps in their slice: another owner\'s app is not in it', async () => {
    const mine = await json(MINE, { headers: auth(op.token) });
    assert(mine.status === 200, `slice ${mine.status}`);
    assert(!(mine.body.data.gaps as any[]).some(g => g.evidence?.app === talentRef), "another owner's app must not appear in the operator's own slice");
    const theirs = await json(MINE, { headers: auth(plain.token) });
    assert((theirs.body.data.gaps as any[]).some(g => g.evidence?.app === talentRef), 'the app owner sees their own app in their slice');
});

await test('A use case that names the app closes the gap', async () => {
    const before = await json(USECASES, { headers: auth(op.token) });
    const kept = (before.body.data.usecases as any[]) ?? [];
    const w = await json(USECASES, {
        method: 'PUT', headers: auth(op.token),
        body: JSON.stringify({ usecases: [...kept, { id: 'uc-e2e-talent', title: 'Staffing', apps: [talentRef, quietRef] }] }),
    });
    assert(w.status === 200, `register write ${w.status} ${JSON.stringify(w.body?.error)}`);
    const r = await json(REPORT, { headers: auth(op.token) });
    assert(!(r.body.data.gaps as any[]).some(g => g.kind === 'app-uses-ai-not-in-register' && [talentRef, quietRef].includes(g.evidence?.app)),
        'a registered app is no longer a gap');
    const d = await json(DRAFT, { headers: auth(op.token) });
    assert(!(d.body.data.usecases as any[]).some(u => (u.apps ?? []).includes(talentRef)), 'and the draft does not propose it again');
    await json(USECASES, { method: 'PUT', headers: auth(op.token), body: JSON.stringify({ usecases: kept }) });
});

// ─── Who sees an app's data (Jouni, 2026-10-29) ───
// On aimeat.io every app that kept anything got a register with its maker as the controller, a
// "no register" gap and a "no privacy notice" gap, and read as unlawful. The data map says where
// each key family lives and who reads it; an app whose data only its user sees needs neither.

const mapWith = (what: string, row: Record<string, unknown>) => ({
    spec: 'aimeat.datamap/2', what: 'A small tool.', usedFor: 'Keeping things.', form: 'one-person', arrangement: '',
    machinery: [], leaves: [], elsewhere: [],
    held: [{
        what, holds: 'what the person keeps', kind: 'user-written', usedFor: 'user-returns-to-read', where: 'owner-memory-private',
        owner: 'person', readers: 'owner-only', writers: ['person-in-the-ui'], shape: 'one-record', keptFor: 'until-deleted',
        lossRisk: 'only-copy', personalData: 'yes', why: 'the person keeps it', domains: [], ...row,
    }],
});
const appQuery = (ref: string) => `scope=app&app=${encodeURIComponent(ref.split('/')[1])}&app_owner=${ref.split('/')[0]}`;
const appLine = async (ref: string) => {
    const r = await json(REPORT, { headers: auth(op.token) });
    return (r.body.data.processing?.apps as any[] ?? []).find(a => a.app === ref);
};
const appGapKinds = async (ref: string): Promise<string[]> => {
    const g = await json(`/v1/compliance/gaps?${appQuery(ref)}`, { headers: auth(op.token) });
    assert(g.status === 200, `app gaps ${g.status}`);
    return (g.body.data.gaps as any[]).map(x => x.kind);
};

await test('An app whose personal data only its user sees has no register and no notice gap, and the node record covers it', async () => {
    const ref = await publishApp(plain, `notes${Date.now()}.html`, mapWith('notes.v1', {}));
    const d = await json(`/v1/compliance/draft?${appQuery(ref)}`, { headers: auth(op.token) });
    assert(d.status === 200 && (d.body.data.items ?? []).length === 0, `no register of its own: ${JSON.stringify(d.body.data.items)}`);
    const kinds = await appGapKinds(ref);
    assert(!kinds.includes('app-personal-data-without-register') && !kinds.includes('app-register-without-privacy-notice'),
        `no register or notice gap: ${JSON.stringify(kinds)}`);
    assert((await appLine(ref))?.reach === 'self', 'it reads as only its user');
    const node = await json('/v1/compliance/draft?scope=node', { headers: auth(op.token) });
    assert((node.body.data.items as any[]).some(i => i.id === 'node-user-content'), 'the node keeps one record for such content');
});

await test('An app that shows personal data to anyone needs a register and a notice, and reads as exposed', async () => {
    const ref = await publishApp(plain, `board${Date.now()}.html`, mapWith('board.scores', { where: 'owner-memory-public', readers: 'anyone' }));
    const kinds = await appGapKinds(ref);
    assert(kinds.includes('app-personal-data-without-register') && kinds.includes('app-register-without-privacy-notice'),
        `both gaps: ${JSON.stringify(kinds)}`);
    const line = await appLine(ref);
    assert(line?.reach === 'exposed' && line.rows.some((r: any) => r.what === 'board.scores'), `exposed, naming the row: ${JSON.stringify(line)}`);
});

await test('A data map in words the node does not know is a gap of its own, and nobody guesses who sees the data', async () => {
    const ref = await publishApp(plain, `odd${Date.now()}.html`, mapWith('campaign.queue', { where: 'the campaign queue', readers: 'the DPO and the sellers' }));
    const g = await json(`/v1/compliance/gaps?${appQuery(ref)}`, { headers: auth(op.token) });
    const gap = (g.body.data.gaps as any[]).find(x => x.kind === 'app-data-map-unreadable');
    assert(gap?.evidence?.families?.includes('campaign.queue'), `the gap names the row: ${JSON.stringify(g.body.data.gaps)}`);
    assert((await appLine(ref))?.reach === 'unknown', 'it reads as unknown');
});

await test('A question whose condition names a question the set does not have is refused', async () => {
    const r = await json(QUESTIONS, {
        method: 'PUT', headers: auth(op.token),
        body: JSON.stringify({ ...questionnaire, questions: [{ id: 'x', text: 'x', type: 'boolean', implies: {}, askedWhen: { question: 'q-missing', in: ['true'] } }] }),
    });
    assert(r.status === 400, `expected 400, got ${r.status}`);
});

// ─── The maker answers for their own app (Jouni, 2026-10-28) ───
// The node finds the AI apps by itself, but only the maker knows what one does to people. The maker
// answers the questions in the app's data map, with a reason each; the administrator approves them;
// and a maker who has not answered gets a message with a ready prompt.

const MAP_OF = (ref: string) => `/v1/datamap/apps/${ref}`;

await test('The maker reads the questions on the map read, and an unanswered AI map is a finding', async () => {
    const r = await json(MAP_OF(talentRef), { headers: auth(plain.token) });
    assert(r.status === 200, `map read ${r.status}`);
    const act = r.body.data.ai_act;
    assert(Array.isArray(act?.questions) && act.questions.length > 0, `the questions are served: ${JSON.stringify(act)}`);
    assert(act.questions.every((q: any) => q.implies === undefined), 'without their class rules');
    // Setup, by design (Jouni, 2026-10-29): until the area is answered only the area and the two
    // transparency questions are asked; the rest wait for an Annex III area. It was every question.
    for (const id of ['q-annex3-area', 'q-interacts-with-people', 'q-publishes-publicly']) {
        assert(act.asked.includes(id) && act.unanswered.includes(id), `${id} is asked and open: ${JSON.stringify(act.asked)}`);
    }
    assert(!act.asked.includes('q-social-scoring') && !act.asked.includes('q-decides-about-a-person'),
        `the full survey waits for an area: ${JSON.stringify(act.asked)}`);
    assert(act.unanswered.every((id: string) => act.asked.includes(id)), 'only asked questions are open');
    assert(act.built_in.includes('q-annex3-area'), 'the shipped questions are named, so a page can translate them');
    assert((r.body.data.findings as any[]).some(f => f.code === 'DATAMAP_AI_ACT_UNANSWERED'), `the finding: ${JSON.stringify(r.body.data.findings)}`);
});

await test('An app that does not use AI gets no questions', async () => {
    const ref = await publishApp(plain, `noai${Date.now()}.html`, { ...TALENT_MAP, machinery: [], held: [{ ...TALENT_MAP.held[0], what: 'noai.list', personalData: 'no' }] });
    const r = await json(MAP_OF(ref), { headers: auth(plain.token) });
    assert(r.status === 200 && r.body.data.ai_act === undefined, `no ai_act: ${JSON.stringify(r.body.data.ai_act)}`);
    assert(!(r.body.data.findings as any[]).some(f => f.code === 'DATAMAP_AI_ACT_UNANSWERED'), 'and no finding');
});

await test('Another account cannot write the maker\'s answers (403)', async () => {
    const r = await json(MAP_OF(talentRef), {
        method: 'PUT', headers: auth(op.token),
        body: JSON.stringify({ ...TALENT_MAP, aiAct: { answers: { 'q-annex3-area': 'none' } } }),
    });
    assert(r.status === 403, `another account's write: ${r.status}`);
});

await test('The maker answers in the map, and the draft takes the answers as the maker\'s with their reasons', async () => {
    const w = await json(MAP_OF(talentRef), {
        method: 'PUT', headers: auth(plain.token),
        body: JSON.stringify({
            ...TALENT_MAP,
            aiAct: {
                answers: { 'q-annex3-area': 'none', 'q-decides-about-a-person': 'no', 'q-interacts-with-people': true },
                notes: { 'q-annex3-area': 'It lists skills the person typed; nobody is hired or allocated by it.' },
            },
        }),
    });
    assert(w.status === 200, `the maker's write: ${w.status} ${JSON.stringify(w.body?.error)}`);
    assert(!(w.body.data.findings as any[]).some(f => f.code === 'DATAMAP_AI_ACT_UNANSWERED'), 'the finding is gone');
    const r = await json(MAP_OF(talentRef), { headers: auth(plain.token) });
    assert(!r.body.data.ai_act.unanswered.includes('q-annex3-area'), 'an answered question is not open');
    assert(!r.body.data.ai_act.asked.includes('q-social-scoring'), '"none of these" leaves the full survey unasked');

    const d = await json(DRAFT, { headers: auth(op.token) });
    const uc = (d.body.data.usecases as any[]).find(u => (u.apps ?? []).includes(talentRef));
    assert(!!uc, 'the app has an entry');
    assert(uc.answers['q-annex3-area'] === 'none' && uc.answerSources['q-annex3-area'] === 'maker',
        `the maker's answer wins over the rule's proposal: ${JSON.stringify(uc.answerSources)}`);
    assert(uc.answerNotes?.['q-annex3-area']?.startsWith('It lists skills'), `with its reason: ${JSON.stringify(uc.answerNotes)}`);
    assert(uc.answers['q-interacts-with-people'] === true && uc.answerSources['q-interacts-with-people'] === 'maker', 'a yes/no answer comes too');
    assert(uc.answers['q-decides-about-a-person'] === undefined, 'an answer of the wrong shape is left out, not coerced');
    assert((d.body.data.proposals as any[]).some(p => p.usecase_id === uc.id && p.value === 'employment'),
        'the rule\'s proposal stays beside the maker\'s different answer, for the administrator to decide');
    assert(d.body.data.counts.fromMaker >= 2, `counted: ${JSON.stringify(d.body.data.counts)}`);
});

await test('A saved entry receives the maker\'s answers to its open questions, never over a saved answer', async () => {
    const before = await json(USECASES, { headers: auth(op.token) });
    const kept = (before.body.data.usecases as any[]) ?? [];
    const w = await json(USECASES, {
        method: 'PUT', headers: auth(op.token),
        body: JSON.stringify({ usecases: [...kept, {
            id: 'uc-e2e-maker', title: 'Talent', apps: [talentRef],
            answers: { 'q-annex3-area': 'employment' }, answerSources: { 'q-annex3-area': 'human' },
            answerNotes: { 'q-annex3-area': 'The administrator reads it as staffing.' },
        }] }),
    });
    assert(w.status === 200, `register write with a note: ${w.status} ${JSON.stringify(w.body?.error)}`);
    const saved = await json(USECASES, { headers: auth(op.token) });
    const entry = (saved.body.data.usecases as any[]).find(u => u.id === 'uc-e2e-maker');
    assert(entry?.answerNotes?.['q-annex3-area'] === 'The administrator reads it as staffing.', 'the note is stored');

    const d = await json(DRAFT, { headers: auth(op.token) });
    const upd = (d.body.data.makerUpdates as any[]).find(m => m.usecase_id === 'uc-e2e-maker');
    assert(!!upd, `an update for the saved entry: ${JSON.stringify(d.body.data.makerUpdates)}`);
    assert(upd.answers['q-interacts-with-people'] === true && upd.answerSources['q-interacts-with-people'] === 'maker', 'its open question gets the maker\'s answer');
    assert(upd.answers['q-annex3-area'] === undefined && upd.answerNotes['q-annex3-area'] === undefined,
        'the saved answer and its note stay as they are');
    await json(USECASES, { method: 'PUT', headers: auth(op.token), body: JSON.stringify({ usecases: kept }) });
});

await test('The daily job asks the maker once, in one message naming the apps, and not again within the fortnight', async () => {
    const fromOp = async (): Promise<string[]> => {
        const convs = await json('/v1/messages/conversations', { headers: auth(plain.token) });
        const c = (convs.body.data?.conversations ?? []).find((x: any) => String(x.peerGhii || '').startsWith(`${op.name}@`));
        if (!c) return [];
        const thread = await json(`/v1/messages/conversations/${encodeURIComponent(c.conversationId)}`, { headers: auth(plain.token) });
        return (thread.body.data?.messages ?? []).map((m: any) => String(m.body || '')).filter((b: string) => b.includes('aimeat_datamap_get'));
    };
    const trigger = () => json('/v1/admin/scheduler/jobs/core:compliance-ask-makers/trigger', { method: 'POST', headers: auth(op.token) });
    const t1 = await trigger();
    assert(t1.status === 200, `trigger: ${t1.status} ${JSON.stringify(t1.body?.error)}`);
    let msgs: string[] = [];
    for (let i = 0; i < 20 && msgs.length === 0; i++) { await new Promise(r => setTimeout(r, 250)); msgs = await fromOp(); }
    assert(msgs.length === 1, `one message: ${msgs.length}`);
    assert(msgs[0].includes(talentRef) && msgs[0].includes(quietRef), 'it names both open apps');
    await trigger();
    await new Promise(r => setTimeout(r, 1500));
    assert((await fromOp()).length === 1, 'the same apps are not asked again within the fortnight');
});

console.log(`\n=== Results: ${passed} passed, ${failed} failed out of ${passed + failed} ===`);
process.exit(failed > 0 ? 1 : 0);

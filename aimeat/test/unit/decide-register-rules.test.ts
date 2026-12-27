/**
 * @file test/unit/decide-register-rules.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The register of decisions over the real routes and MCP tools, on real SQLite: who may review a
 *   decision, what stays of an earlier review, whose decisions a caller sees in the list and the quality
 *   numbers, whose option names a cached answer carries, and how large the labels of a record may be
 *   (security review portion 42).
 * @structure the harness · review (F-bd8c40781d, F-fab52585d1) · who sees what (F-0124176a08) · a cached choice
 *   (F-fa71ee9fb4) · sizes (F-97a0217c93)
 * @usage cd aimeat && pnpm exec vitest run test/unit/decide-register-rules.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial, with the fixes.
 */
import { Router } from 'express';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../../src/utils/url-validator.js', async (importOriginal) => {
    const { providerNet } = await import('../helpers/ai-unit-node.js');
    return { ...await importOriginal<object>(), safeFetch: (url: string, init?: RequestInit) => providerNet.fetch(url, init) };
});

import { aiUnitNode, jsonAnswer, onNodeKey, providerNet, type AiUnitNode, type SentCall } from '../helpers/ai-unit-node.js';
import { decideRouter } from '../../src/routes/ai-decide.js';
import { decideRulesRouter } from '../../src/routes/ai-decide-rules.js';
import { appDataMapKey, DATA_MAP_SPEC } from '../../src/services/data-map-record/data-map-types.js';
import type { AiDecisionRow } from '../../src/storage/interface.js';

type Auth = Record<string, unknown>;
type Reply = { status: number; data: Record<string, unknown>; error?: { code: string; message: string } };
type Decided = { decision_id: string; cached: boolean; answers: Record<string, { value: unknown; probabilities?: Record<string, number> }> };

const NODE = 'aimeat-decide-reg';
const ALICE = `alice@${NODE}`;
const IN_PERSON: Auth = { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] };
const agent = (name: string, scopes = ['ai:use']): Auth => ({ sub: `${name}#${ALICE}`, owner: 'alice', roles: ['agent'], scopes });
/** A hosted app under alice's grant: its token's `sub` is alice's own GHII. */
const app = (file: string, scopes = ['ai:use']): Auth => ({
    sub: ALICE, owner: 'alice', roles: ['app'], scopes, app: `alice/${file}`, app_grant: `grant-${file}`,
});

let node: AiUnitNode;
let auth: Auth;
beforeEach(async () => {
    providerNet.reset();
    providerNet.answer = answerOf;
    node = await aiUnitNode({
        nodeId: NODE, settings: null,
        config: onNodeKey(50, {
            decideEnabled: true, decideInstanceKey: 'ts-node', decideProviderId: 'typesafe', decideProviderKind: 'hosted',
            decidePricePerMtok: 1, decideCacheHours: 24, decideRequestsPerMinute: 1000,
        } as never),
        routers: (config, storage) => {
            const signIn = Router();
            signIn.use((req, _res, next) => { req.auth = auth as never; next(); });
            return [signIn, decideRulesRouter(config, storage), decideRouter(config, storage)];
        },
    });
    await node.record('openrouter.settings', { daily_budget_usd: 50 });
});
afterEach(() => node.close());

/** Yes to a yes/no; the first option as sent, with a share for each, to a choice. */
function answerOf(call: SentCall): Response {
    const answers = Object.fromEntries(Object.entries(call.body.questions as Record<string, { type: string; criteria?: object }>).map(([id, q]) => {
        const options = Object.keys(q.criteria ?? {});
        return [id, q.type === 'choice'
            ? { type: 'choice', choice: options[0], probabilities: Object.fromEntries(options.map((o, i) => [o, i ? 0.1 : 0.9])), confidence: 0.9 }
            : { type: 'noul', noul: 0.9 }];
    }));
    return jsonAnswer({ model: 'jev', answers, usage: { input_tokens: 10, output_tokens: 1 }, request_id: 'r1' });
}

async function call(as: Auth, method: string, path: string, body?: unknown): Promise<Reply> {
    auth = as;
    const res = await fetch(`${node.base}/v1/ai${path}`, {
        method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const json = await res.json() as { data?: Record<string, unknown>; error?: { code: string; message: string } };
    return { status: res.status, data: json.data ?? {}, ...(json.error ? { error: json.error } : {}) };
}
let texts = 0;
async function decide(as: Auth, over: Record<string, unknown> = {}): Promise<Decided> {
    const r = await call(as, 'POST', '/decide', {
        state: { text: `the sky was clear ${texts++}` }, questions: { sky: { type: 'noul', instructions: 'The sky was clear.' } }, ...over,
    });
    expect(r.status, JSON.stringify(r.error)).toBe(200);
    return r.data as unknown as Decided;
}
const read = async (id: string): Promise<AiDecisionRow> => (await call(IN_PERSON, 'GET', `/decisions/${id}`)).data as unknown as AiDecisionRow;
const review = (as: Auth, id: string, body: Record<string, unknown> = { outcome: 'confirmed' }) => call(as, 'POST', `/decisions/${id}/review`, body);
const agentRecord = (name: string) => node.storage.createAgent({
    name, owner: 'alice', gaii: `${name}#${ALICE}`, publicKey: `pk-${name}`, trustScore: 50, capabilities: [], morselBalance: 0,
    defaultScopes: ['ai:use'], createdAt: new Date().toISOString(), lastSeen: new Date().toISOString(), registeredBy: 'alice',
} as never);

/** The app with a data map that names the provider, as an app that asks the decision model must have. */
async function published(file: string): Promise<void> {
    await node.storage.createApp({
        ownerGaii: ALICE, ownerName: 'alice', filename: file, versionNumber: 1, manifest: { name: file, description: 'An app.' } as never,
        access: 'public', mimeType: 'text/html', size: 4, data: Buffer.from('page'), createdAt: new Date().toISOString(),
    });
    await node.record(appDataMapKey(file.replace(/\.html$/, '')), {
        spec: DATA_MAP_SPEC, what: 'Triage', usedFor: 'Sorting mail', form: 'one-person', arrangement: 'In the account.', machinery: [], held: [],
        elsewhere: [], source: 'declared', at: '2026-12-23',
        leaves: [{ what: 'the scrubbed text', to: 'TypeSafe (decision model)', recallable: false }],
    });
}

describe('who reviews a decision', () => {
    it('DENIAL: an app does not review the decision it asked for, and nothing is written', async () => {
        const id = await askedByApp('triage.html');
        const own = await review(app('triage.html'), id);
        expect({ status: own.status, code: own.error?.code }).toEqual({ status: 403, code: 'OWN_DECISION' });
        expect((await read(id)).record.review).toBeUndefined();
    });

    it('KEPT: the owner, another agent and another app review it, and an agent still does not review its own', async () => {
        const id = await askedByApp('triage.html');
        expect((await review(app('other.html'), id)).status).toBe(200);
        expect((await review(agent('checker'), id)).status).toBe(200);
        expect((await review(IN_PERSON, id)).status).toBe(200);
        const mine = (await decide(agent('scout'))).decision_id;
        expect((await review(agent('scout'), mine)).error?.code).toBe('OWN_DECISION');
        const inPerson = (await decide(IN_PERSON)).decision_id;
        expect((await review(IN_PERSON, inPerson)).status).toBe(200);
    });

    /** The decision an app asks for through its own token. */
    async function askedByApp(file: string): Promise<string> {
        await published(file);
        return (await decide(app(file))).decision_id;
    }
});

describe('an earlier review', () => {
    it('DENIAL: the owner\'s verdict stays in force when an agent reviews after it, and both are kept', async () => {
        const id = (await decide(agent('scout'))).decision_id;
        await review(IN_PERSON, id, { outcome: 'overridden', note: 'It was raining.', override: 0 });
        expect((await review(agent('checker'), id, { outcome: 'confirmed', note: 'Looks right.' })).status).toBe(200);
        const kept = (await read(id)).record.review;
        expect(kept).toMatchObject({ outcome: 'overridden', by: ALICE, note: 'It was raining.', override: 0 });
        expect(kept?.history).toMatchObject([{ outcome: 'confirmed', by: `checker#${ALICE}`, note: 'Looks right.' }]);
    });

    it('KEPT: the owner changes their own verdict, and an agent\'s is replaced by the next one', async () => {
        const id = (await decide(agent('scout'))).decision_id;
        await review(agent('checker'), id, { outcome: 'confirmed' });
        expect((await read(id)).record.review).toMatchObject({ outcome: 'confirmed', by: `checker#${ALICE}` });
        await review(IN_PERSON, id, { outcome: 'overridden' });
        await review(IN_PERSON, id, { outcome: 'confirmed', note: 'I looked again.' });
        expect((await read(id)).record.review).toMatchObject({ outcome: 'confirmed', by: ALICE, note: 'I looked again.' });
    });

    it('DENIAL: a verdict that another one replaces is kept with it', async () => {
        const id = (await decide(agent('scout'))).decision_id;
        await review(agent('checker'), id, { outcome: 'confirmed' });
        await review(IN_PERSON, id, { outcome: 'overridden' });
        await review(IN_PERSON, id, { outcome: 'confirmed' });
        const now = (await read(id)).record.review;
        expect(now?.history?.map(h => [h.by, h.outcome])).toEqual([[`checker#${ALICE}`, 'confirmed'], [ALICE, 'overridden']]);
        const { collectApprovalRows } = await import('../../src/services/approvals-export/internal/sources.js');
        const { rows } = await collectApprovalRows({ storage: node.storage, config: node.config }, { reach: 'own', ownerGhii: ALICE, span: {}, maxRows: 100 });
        expect(rows.filter(r => r.source === 'ai-decision-reviews').map(r => r.verdict).sort()).toEqual(['confirmed', 'confirmed', 'overridden']);
    });

    it('two reviews at the same moment are both kept', async () => {
        const id = (await decide(agent('scout'))).decision_id;
        const { reviewDecision } = await import('../../src/services/decide/service.js');
        await Promise.all(['bee', 'cat', 'dog'].map(n => reviewDecision(node.storage, ALICE, { principal: `${n}#${ALICE}`, inPerson: false }, id, { outcome: 'confirmed' })));
        const r = (await read(id)).record.review;
        expect([r?.by, ...(r?.history ?? []).map(h => h.by)].sort()).toEqual(['bee', 'cat', 'dog'].map(n => `${n}#${ALICE}`));
    });
});

describe('whose decisions a caller sees', () => {
    it('DENIAL: an agent without memory:read-as-owner sees its own and how many were left out, in the list and the numbers', async () => {
        await agentRecord('scout');
        await decide(IN_PERSON, { subject: 'mail from bob' });
        await decide(agent('other'), { subject: 'mail from carol' });
        const mine = await decide(agent('scout'), { subject: 'mail from dave' });
        const list = (await call(agent('scout'), 'GET', '/decisions')).data as { decisions: AiDecisionRow[]; total: number; omitted?: number; note?: string };
        expect(list.decisions.map(d => d.id)).toEqual([mine.decision_id]);
        expect(list).toMatchObject({ total: 1, omitted: 2 });
        expect(list.note).toMatch(/memory:read-as-owner/);
        const stats = (await call(agent('scout'), 'GET', '/decisions/stats?group_by=principal')).data as { groups: Array<{ decisions: number }>; omitted?: number };
        expect(stats.groups.reduce((n, g) => n + g.decisions, 0)).toBe(1);
        expect(stats.omitted).toBe(2);
    });

    it('DENIAL: naming another principal in the query answers none of its rows', async () => {
        await agentRecord('scout');
        await decide(agent('other'));
        const list = (await call(agent('scout'), 'GET', `/decisions?principal=${encodeURIComponent(`other#${ALICE}`)}`)).data as { decisions: unknown[]; omitted?: number };
        expect(list).toMatchObject({ decisions: [], omitted: 1 });
    });

    it('DENIAL: a new agent of a removed agent\'s name does not see what the removed one asked', async () => {
        await decide(agent('scout'));
        await new Promise(r => setTimeout(r, 5));
        await agentRecord('scout');
        const mine = await decide(agent('scout'));
        const list = (await call(agent('scout'), 'GET', '/decisions')).data as { decisions: AiDecisionRow[]; omitted?: number };
        expect(list.decisions.map(d => d.id)).toEqual([mine.decision_id]);
        expect(list.omitted).toBe(1);
    });

    it('KEPT: the owner and an agent with memory:read-as-owner see all, and any agent reads one by its id', async () => {
        await agentRecord('scout');
        const other = await decide(agent('other'));
        await decide(IN_PERSON);
        for (const as of [IN_PERSON, agent('scout', ['ai:use', 'memory:read-as-owner', 'memory:read'])]) {
            const list = (await call(as, 'GET', '/decisions')).data as { decisions: unknown[]; omitted?: number };
            expect(list.decisions).toHaveLength(2);
            expect(list.omitted).toBeUndefined();
        }
        expect((await call(agent('scout'), 'GET', `/decisions/${other.decision_id}`)).status).toBe(200);
    });
});

describe('a cached choice between people', () => {
    const who = (a: string, b: string) => ({
        state: { text: 'who should take this' }, names: [a, b],
        questions: { who: { type: 'choice', instructions: 'Who takes it?', criteria: { [a]: null, [b]: null } } },
    });

    it('DENIAL: the second question gets its own people, never the first question\'s', async () => {
        const first = await decide(IN_PERSON, who('Bob Marsh', 'Carol Lind'));
        const second = await decide(IN_PERSON, who('Dave Holm', 'Erin Falk'));
        expect(['Bob Marsh', 'Carol Lind']).toContain(first.answers.who.value);
        expect(['Dave Holm', 'Erin Falk']).toContain(second.answers.who.value);
        expect(Object.keys(second.answers.who.probabilities ?? {}).sort()).toEqual(['Dave Holm', 'Erin Falk']);
        expect(JSON.stringify((await read(second.decision_id)).record.answers)).not.toMatch(/Bob|Carol/);
    });

    it('DENIAL: a stored answer from before the names were kept is asked for again, not handed over', async () => {
        const first = await decide(IN_PERSON, who('Bob Marsh', 'Carol Lind'));
        const row = await read(first.decision_id);
        const { optionNames: _dropped, ...older } = row.record;
        void _dropped;
        await node.storage.createAiDecision({ ...row, id: 'older', createdAt: new Date(Date.now() + 1000).toISOString(), record: older });
        const second = await decide(IN_PERSON, who('Dave Holm', 'Erin Falk'));
        expect(['Dave Holm', 'Erin Falk']).toContain(second.answers.who.value);
    });

    it('KEPT: the same question is answered from the cache, with and without names', async () => {
        const first = await decide(IN_PERSON, who('Bob Marsh', 'Carol Lind'));
        const again = await decide(IN_PERSON, who('Bob Marsh', 'Carol Lind'));
        expect(again).toMatchObject({ cached: true, answers: first.answers });
        const plain = { state: { text: 'plain' }, questions: { team: { type: 'choice', instructions: 'Which team?', criteria: { billing: null, support: null } } } };
        await decide(IN_PERSON, plain);
        expect(await decide(IN_PERSON, plain)).toMatchObject({ cached: true, answers: { team: { value: 'billing' } } });
        expect(providerNet.sent).toHaveLength(2);
    });
});

describe('how large the labels of a record may be', () => {
    it('DENIAL: thresholds and an override past their size are refused and nothing is written', async () => {
        const big = 'x'.repeat(20 * 1024);
        const refused = await call(IN_PERSON, 'POST', '/decide', {
            state: { text: 'a' }, questions: { sky: { type: 'noul', instructions: 'The sky was clear.' } }, thresholds: { sky: big },
        });
        expect({ status: refused.status, code: refused.error?.code }).toEqual({ status: 400, code: 'INVALID_REQUEST' });
        expect(refused.error?.message).toMatch(/thresholds.*16 kB/);
        expect(providerNet.sent).toHaveLength(0);
        expect((await call(IN_PERSON, 'GET', '/decisions')).data).toMatchObject({ total: 0 });

        const id = (await decide(IN_PERSON)).decision_id;
        const over = await review(IN_PERSON, id, { outcome: 'overridden', override: big });
        expect({ status: over.status, code: over.error?.code }).toEqual({ status: 400, code: 'INVALID_BODY' });
        expect(over.error?.message).toMatch(/override.*4 kB/);
        expect((await read(id)).record.review).toBeUndefined();
    });

    it('KEPT: thresholds and an override of any shape a caller uses today are stored as given', async () => {
        const thresholds = { sky: 0.72, bands: { act: 0.9, ask: 0.6 }, note: 'as my code applies them' };
        const id = (await decide(IN_PERSON, { thresholds })).decision_id;
        expect((await read(id)).record.thresholds).toEqual(thresholds);
        const override = { sky: 0.1, because: 'it was raining' };
        expect((await review(IN_PERSON, id, { outcome: 'overridden', override })).status).toBe(200);
        expect((await read(id)).record.review).toMatchObject({ override });
    });
});

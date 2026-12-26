/**
 * @file test/unit/decide-account-gone.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A decision answered after its account was erased leaves nothing under the freed name:
 *   no usage row, no debit, no decision record, no open item, and nothing of the work that asked for
 *   it, which is a decision run, a content inspection or a mail batch (security review portion 31,
 *   services/ai/account-watch.ts). The same work of an account that is there is stored as before.
 *
 *   The provider is a function of the test and the store is real SQLite. Only the mailbox of the mail
 *   batch is replaced, because reading one needs a connected account at another service.
 * @structure the harness (start, erasedMeanwhile, leftOfAlice) · a decision · a key test · a run ·
 *   a content inspection · a mail batch
 * @usage cd aimeat && pnpm exec vitest run test/unit/decide-account-gone.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial, with the fix.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../../src/utils/url-validator.js', async (importOriginal) => {
    const { providerNet } = await import('../helpers/ai-unit-node.js');
    return { ...await importOriginal<object>(), safeFetch: (url: string, init?: RequestInit) => providerNet.fetch(url, init) };
});
vi.mock('../../src/services/connections/access.js', async (importOriginal) => ({ ...await importOriginal<object>(), requireOwnConnection: async () => ({ id: 'box' }) }));
vi.mock('../../src/services/connections/read.js', async (importOriginal) => ({
    ...await importOriginal<object>(),
    readResource: async (_deps: unknown, _id: string, resource: string, params: { id?: string }) => ({ ok: true, data: resource === 'messages'
        ? { messages: [{ id: 'm1' }, { id: 'm2' }] }
        : { id: params.id, snippet: 'Your invoice is attached.', payload: { headers: [{ name: 'Subject', value: 'Invoice' }, { name: 'From', value: 'shop@example.test' }] } } }),
}));

import { aiUnitNode, chatAnswer, gate, jsonAnswer, onNodeKey, providerNet, type AiUnitNode, type SentCall } from '../helpers/ai-unit-node.js';
import { decideForOwner } from '../../src/services/decide/service.js';
import { testDecideKey } from '../../src/services/decide/key-test.js';
import { startDecideRun, getDecideRun } from '../../src/services/decide/runs.js';
import { putRule } from '../../src/services/decide/rules.js';
import { inspectSource } from '../../src/services/content/internal/pipeline.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { runBatch, type RunState } from '../../src/services/refinery/pipeline.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { moveAllowancesOnce, readAllowance, remainingOf } from '../../src/services/ai/allowance.js';

let node: AiUnitNode;
let n = 0;
beforeEach(async () => {
    providerNet.reset();
    node = await aiUnitNode({ nodeId: `aimeat-decide-gone-${n++}`, settings: null, config: onNodeKey(50, {
        decideEnabled: true, decideInstanceKey: 'ts-node', decideProviderId: 'typesafe', decideProviderKind: 'hosted', decidePricePerMtok: 1, decideConcurrency: 1,
        encryptionKey: '0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20', contentClassMode: 'on', contentClassProfileLabels: 'auto',
    } as never) });
    await moveAllowancesOnce(node.storage, node.config);
    // Room for every call of a test: with the daily limit in the way, a call that was never sent would prove nothing.
    await node.record('openrouter.settings', { daily_budget_usd: 50 });
});
afterEach(() => node.close());

/** The decision model: 0.1 to every yes-or-no question, the first option of every choice, for 0.9 USD. A chat answers `{}`. */
function answerOf(call: SentCall): Response {
    const questions = call.body.questions as Record<string, { type: string; criteria?: unknown }> | undefined;
    if (!questions) return chatAnswer('{}', { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2, cost: 0.9 }, 'openai/gpt-4o');
    const answers = Object.fromEntries(Object.entries(questions).map(([id, q]) => {
        if (q.type === 'noul') return [id, { type: 'noul', noul: 0.1 }];
        const options = Array.isArray(q.criteria) ? q.criteria.map(String) : Object.keys(q.criteria as object);
        if (q.type === 'score') return [id, { type: 'score', score: 1, legend: options[0], probabilities: { 1: 0.9 }, confidence: 0.9 }];
        return [id, { type: 'choice', choice: options[0], confidence: 0.9, probabilities: { [options[0]]: 0.9 } }];
    }));
    return jsonAnswer({ model: 'jev', answers, usage: { input_tokens: 900_000, output_tokens: 1 }, request_id: 'r1' });
}
async function until(done: () => boolean, what: string): Promise<void> {
    for (let i = 0; i < 400 && !done(); i++) await new Promise(r => setTimeout(r, 10));
    if (!done()) throw new Error(`never happened: ${what}`);
}
const settled = () => new Promise(r => setTimeout(r, 60));

/** Start `work`, erase alice while the first request is with the provider, then let it answer. */
async function meanwhile(work: () => Promise<unknown>, erased: boolean): Promise<unknown> {
    const g = gate();
    providerNet.answer = async (call) => { await g.wait; return answerOf(call); };
    const running = work().catch((e: unknown) => e);
    await until(() => providerNet.sent.length > 0, 'the request was sent');
    if (erased) await eraseOwner(node.storage, node.config.nodeId, 'alice', node.config);
    g.open();
    const out = await running;
    await settled();
    return out;
}
/** Everything stored under alice's name. */
async function leftOfAlice(): Promise<string[]> {
    const s = node.storage;
    const rows = (await s.listAllMemory({ archived: 'include' })).items.filter(r => r.ownerGaii.includes('alice')).map(r => `${r.ownerGaii} ${r.key}`);
    return [...rows, ...node.ledger.map(r => `ledger ${r.source}`),
        ...(await s.listAiDecisions({ ownerGhii: node.owner, limit: 50 })).items.map(d => `decision ${d.subject}`),
        ...(await s.listAiProvenance()).items.map(p => `provenance ${p.ownerGhii}`),
        ...(await s.listStorageFiles(node.owner)).map(f => `file ${f.key}`)];
}
const nodeDay = async () => (await node.storage.getMemory(`system@${node.config.nodeId}`, 'ai-usage.node-day'))?.value;
const left = async () => remainingOf(await readAllowance(node.storage, node.config, node.owner));

const inPerson = () => ({ gaii: node.owner, principal: node.owner, isOwner: true });
const byAgent = () => ({ gaii: node.owner, principal: `scout#${node.owner}`, isOwner: false });
const QUESTIONS = { urgent: { type: 'noul', instructions: 'Is this urgent?' } };
const decide = (caller: object, input: object = { questions: QUESTIONS }) =>
    decideForOwner(node.storage, node.config, caller as never, { state: { text: 'The invoice is due today.' }, subject: 's1', ...input } as never);
const gated = () => putRule(node.storage, node.config, node.owner, 'send-reply', {
    title: 'Send a reply', decides: 'whether the reply is sent', sends: [], questions: QUESTIONS, thresholds: { urgent: 0.5 }, bands: { act: 0.8, ask: 0.5 }, use: 'agent', gate: true, sample: null,
});

describe('a decision answered after its account was erased', () => {
    it('DENIAL: the owner\'s own call leaves no usage, no debit and no decision, and ends with ACCOUNT_GONE', async () => {
        const out = await meanwhile(() => decide(inPerson()), true);
        expect(await leftOfAlice()).toEqual([]);
        expect(out).toMatchObject({ code: 'ACCOUNT_GONE', status: 410 });
        expect(await nodeDay()).toMatchObject({ spent_usd: 0.9 });
    });

    it('DENIAL: an agent\'s call on a rule that stops it leaves no open item either', async () => {
        await gated();
        await meanwhile(() => decide(byAgent(), { rule: 'send-reply' }), true);
        expect(await leftOfAlice()).toEqual([]);
    });

    it('KEPT: of an account that is there, the usage, the debit, the decision and the open item are stored', async () => {
        await gated();
        const out = await meanwhile(() => decide(byAgent(), { rule: 'send-reply' }), false);
        expect(out).toMatchObject({ proceed: false, key_source: 'node' });
        expect(await left()).toBeCloseTo(49.1, 6);
        expect(node.ledger.map(r => r.source)).toEqual(['ai-decide']);
        expect((await leftOfAlice()).filter(r => r.startsWith('decision'))).toEqual(['decision s1']);
        expect(await nodeDay()).toMatchObject({ spent_usd: 0.9 });
    });

    it('KEPT: a visitor\'s decision is recorded and debited', async () => {
        const carol = 'carol@other-node-001';
        await meanwhile(() => decide({ gaii: carol, principal: carol, isOwner: true }), false);
        expect((await node.storage.listAiDecisions({ ownerGhii: carol, limit: 5 })).total).toBe(1);
        expect(remainingOf(await readAllowance(node.storage, node.config, carol))).toBeCloseTo(49.1, 6);
    });
});

describe('a key test answered after its account was erased', () => {
    it.each([true, false])('leaves a usage row only when the account is there (erased: %s)', async (erased) => {
        await meanwhile(() => testDecideKey(node.storage, node.config, { gaii: node.owner, which: 'mine' }), erased);
        if (erased) expect(await leftOfAlice()).toEqual([]);
        else expect(node.ledger.map(r => r.source)).toEqual(['ai-decide-test']);
    });
});

describe('a decision run whose account is erased', () => {
    const run = () => startDecideRun(node.storage, node.config, inPerson() as never,
        { questions: QUESTIONS, items: ['a', 'b', 'c'].map(subject => ({ subject, state: { text: subject } })) } as never);

    it('DENIAL: stops, sends no further item and does not write its record again', async () => {
        await meanwhile(run, true);
        expect(await leftOfAlice()).toEqual([]);
        expect(providerNet.sent).toHaveLength(1);
    });

    it('KEPT: runs to its end for an account that is there', async () => {
        const started = await meanwhile(run, false) as { id: string };
        await until(() => providerNet.sent.length === 3, 'three items were sent');
        await settled();
        expect(await getDecideRun(node.storage, node.owner, started.id)).toMatchObject({ state: 'done', counts: { done: 3, failed: 0 } });
    });
});

describe('a content inspection whose account is erased', () => {
    const words = Array.from({ length: 120 }, (_, i) => `word${i}`).join(' ');
    const inspect = async (stages: string[]) => {
        await node.record('notes.long', `# Report\n\n${words}`);
        return inspectSource(node, callerFromAuth({ sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] } as never, node.config.nodeId, node.storage),
            { kind: 'memory', owner: node.owner, key: 'notes.long' }, { stages: stages as never });
    };

    it.each([[['classify', 'extract']], [['profile', 'classify']]])('DENIAL: %j ends at the first answer: no facts, and no other model is asked', async (stages) => {
        const out = await meanwhile(() => inspect(stages), true);
        expect(await leftOfAlice()).toEqual([]);
        expect(providerNet.sent).toHaveLength(1);
        expect(out).toMatchObject({ code: 'ACCOUNT_GONE' });
    });

    it('KEPT: an account that is there gets its facts', async () => {
        const out = await meanwhile(() => inspect(['classify']), false);
        expect(out).toMatchObject({ ran: ['technical', 'classify'] });
        expect((await leftOfAlice()).some(r => r.includes('contentclass'))).toBe(true);
    });
});

describe('a mail batch whose account is erased', () => {
    const batch = async () => {
        await node.record('mail.config', { connectionId: 'box', provider: 'gmail', since: '2026-12-01', organismId: 'org-1', workspaceId: 'ws-1', classes: ['invoice'] });
        const run = { id: 'run-1', prefix: 'mail', status: 'running', startedAt: new Date().toISOString(), n: 0, i: 0, step: '', subject: '',
            counts: { seen: 0, clear: 0, unclear: 0, bad: 0, skip: 0, skipped_seen: 0 }, rows: [], by: node.owner } as RunState;
        return runBatch(node, { ownerGhii: node.owner, owner: 'alice', principal: node.owner, roles: ['owner'], scopes: [], isOwner: true }, 'mail', { run, messageIds: ['m1', 'm2'] });
    };

    it('DENIAL: stops at the first answer and writes no run history', async () => {
        const out = await meanwhile(batch, true);
        expect(await leftOfAlice()).toEqual([]);
        expect(providerNet.sent).toHaveLength(1);
        expect(out).toMatchObject({ code: 'ACCOUNT_GONE' });
    });

    it('KEPT: a batch of an account that is there writes its run history', async () => {
        await meanwhile(batch, false);
        expect((await leftOfAlice())).toContain(`${node.owner} mail.runs`);
    });
});

/**
 * @file test/unit/decide-answers-settings.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a provider's answer must be before anything is decided or paid on it, and the owner's decision
 *   settings when two of them change at the same moment, on real SQLite. The key of the node's decision model stays
 *   with the address it was given for (security review portion 42).
 * @structure the harness · the provider's answer (F-986f4a3f5c) · figures of a call (the usage record) ·
 *   changes at the same moment (F-ea29f067bc, F-fc88ca3eb5, F-288a10a6b8) · the key
 * @usage cd aimeat && pnpm exec vitest run test/unit/decide-answers-settings.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial, with the fixes.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const keys = vi.hoisted(() => ({ sent: [] as Array<{ host: string; key: string }> }));
vi.mock('../../src/utils/url-validator.js', async (importOriginal) => {
    const { providerNet } = await import('../helpers/ai-unit-node.js');
    return {
        ...await importOriginal<object>(),
        safeFetch: (url: string, init?: RequestInit) => {
            keys.sent.push({ host: new URL(url).host, key: (new Headers(init?.headers).get('authorization') ?? '').replace('Bearer ', '') });
            return providerNet.fetch(url, init);
        },
    };
});

import { aiUnitNode, jsonAnswer, providerNet, type AiUnitNode } from '../helpers/ai-unit-node.js';
import { callSystemOne, type SystemOneRequest } from '../../src/services/decide/internal/systemone-client.js';
import { approveRuleProposal, getRule, proposeRule, putRule } from '../../src/services/decide/rules.js';
import { readProviderChoice, writeProviderChoice } from '../../src/services/decide/providers.js';
import {
    clearOwnDecideKey, decideAvailableFor, decideSettingsView, readDecidePolicy, writeDecidePolicy, writeOwnDecideKey,
} from '../../src/services/decide/settings.js';
import { decideForOwner } from '../../src/services/decide/service.js';
import { recordAiUsage } from '../../src/services/ai/usage-record.js';
import { getTodayUsage } from '../../src/services/ai/completion.js';
import { writeAgentKey } from '../../src/services/ai/agent-keys.js';
import { bindDecisionModelKeysOnce } from '../../src/services/decide/bind-stored-keys-once.js';
import type { Storage } from '../../src/storage/interface.js';

let node: AiUnitNode;
let n = 0;
beforeEach(async () => {
    providerNet.reset();
    keys.sent = [];
    node = await aiUnitNode({ nodeId: `aimeat-decide-set-${n++}`, settings: null, config: {
        encryptionKey: '0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20',
        decideEnabled: true, decideInstanceKey: '', decideProviderId: 'typesafe', decideProviderKind: 'hosted', decideCacheHours: 0,
        decidePricePerMtok: 1, decideBaseUrl: 'https://first.test/v1/systemone',
    } as never });
});
afterEach(() => node.close());

const request: SystemOneRequest = { model: 'jev-1', state: 'a', questions: {
    urgent: { type: 'noul', instructions: 'Today?' },
    topic: { type: 'choice', instructions: 'Which team?', criteria: { billing: null, support: null } },
    tone: { type: 'score', instructions: 'How upset?', criteria: ['calm', 'annoyed', 'angry'] },
} };
type Body = { answers: Record<string, Record<string, unknown>>; usage: Record<string, unknown> } & Record<string, unknown>;
const body = (): Body => ({
    model: 'jev-1', request_id: 'r1', usage: { input_tokens: 120, output_tokens: 3 },
    answers: {
        urgent: { type: 'noul', noul: 0.82 },
        topic: { type: 'choice', choice: 'billing', probabilities: { billing: 0.9, support: 0.1 }, confidence: 0.8 },
        tone: { type: 'score', score: 2, legend: { 1: 'calm', 2: 'annoyed', 3: 'angry' }, confidence: 0.6 },
    },
});
const answeredWith = (change: (b: Body) => void) => {
    const b = body();
    change(b);
    return callSystemOne({ url: 'https://first.test/v1/systemone', key: 'k', request, policy: { maxRetries: 0 }, fetchImpl: async () => jsonAnswer(b) });
};

describe('the answer of a provider', () => {
    const broken: Array<[string, (b: Body) => void]> = [
        ['a yes/no of 5', b => { b.answers.urgent.noul = 5; }],
        ['a yes/no below 0', b => { b.answers.urgent.noul = -0.2; }],
        ['an option that was not offered', b => { b.answers.topic.choice = 'legal'; }],
        ['an option by an inherited name', b => { b.answers.topic.choice = 'constructor'; }],
        ['a score past the levels', b => { b.answers.tone.score = 40; }],
        ['a negative score', b => { b.answers.tone.score = -1; }],
        ['a negative token count', b => { b.usage.input_tokens = -5_000_000; }],
        ['a token count with a fraction', b => { b.usage.input_tokens = 12.5; }],
        ['a token count past any request', b => { b.usage.input_tokens = 1e15; }],
    ];
    it.each(broken)('DENIAL: %s is refused as a bad response', async (_what, change) => {
        await expect(answeredWith(change)).rejects.toMatchObject({ code: 'JEV_BAD_RESPONSE', retryable: false });
    });

    it('DENIAL: an answer nobody asked for and a value outside its scale are left out', async () => {
        const r = await answeredWith((b) => {
            b.answers.extra = { type: 'noul', noul: 1 };
            b.answers.topic.confidence = 7;
            b.answers.topic.probabilities = { billing: 0.9, legal: 0.1, support: -3 };
            b.answers.tone.legend = { 1: 'calm', 2: 'z'.repeat(100_000), 90: 'more' };
            b.usage.output_tokens = -9;
        });
        expect(Object.keys(r.answers).sort()).toEqual(['tone', 'topic', 'urgent']);
        expect(r.answers.topic).toEqual({ type: 'choice', choice: 'billing', probabilities: { billing: 0.9 } });
        expect(r.answers.tone.legend).toEqual({ 1: 'calm' });
        expect(r.usage).toEqual({ input_tokens: 120, output_tokens: 0 });
    });

    it('KEPT: a whole answer comes through as it is, both ends of every scale included', async () => {
        expect((await answeredWith(() => {})).answers).toEqual(body().answers);
        const ends = await answeredWith((b) => { b.answers.urgent.noul = 1.0000000002; b.answers.tone.score = 0; b.usage.input_tokens = 0; });
        expect(ends.answers.urgent.noul).toBeCloseTo(1, 5);
        expect(ends.answers.tone.score).toBe(0);
        expect((await answeredWith((b) => { b.answers.tone.score = 3; })).answers.tone.score).toBe(3);
    });
});

describe('the figures of a paid call', () => {
    it('DENIAL: a negative or non-finite figure counts as 0 and the day keeps its spend', async () => {
        const usage = await getTodayUsage(node.storage, node.owner);
        await recordAiUsage(node.storage, node.owner, usage, { costUsd: 2, tokens: 100, source: 'ai-complete' });
        await recordAiUsage(node.storage, node.owner, usage, { costUsd: -2, tokens: -100, source: 'ai-complete' });
        await recordAiUsage(node.storage, node.owner, usage, { costUsd: Number.NaN, tokens: Number.POSITIVE_INFINITY, source: 'ai-complete' });
        expect(await getTodayUsage(node.storage, node.owner)).toMatchObject({ total_cost_usd: 2, total_tokens: 100, total_calls: 3 });
    });
});

/** The store, with every read of `key` held until `count` of them have come, so the writers start from the same record. */
function readTogether(key: string, count: number): Storage {
    let open = (): void => {};
    const all = new Promise<void>(r => { open = r; });
    let reads = 0;
    return new Proxy(node.storage, {
        get(target, prop, self) {
            const v = Reflect.get(target, prop, self) as unknown;
            if (prop === 'getMemory') {
                return async (owner: string, k: string) => {
                    const rec = await target.getMemory(owner, k);
                    if (k === key && reads < count) { if (++reads === count) open(); await all; }
                    return rec;
                };
            }
            return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
        },
    });
}

describe('two changes at the same moment', () => {
    const rule = (instructions: string, over: Record<string, unknown> = {}) => ({
        title: 'Send the reply', decides: 'whether the reply is sent', sends: [], use: 'agent', gate: false, sample: 'a',
        questions: { ok: { type: 'noul', instructions } }, thresholds: { ok: 0.5 }, bands: { act: 0.9, ask: 0.6 }, ...over,
    });

    it('DENIAL: two edits of a rule\'s questions are two versions', async () => {
        await putRule(node.storage, node.config, node.owner, 'send-reply', rule('Is it polite?'));
        const both = readTogether('decide.rules.send-reply', 2);
        await Promise.all(['Is it kind?', 'Is it short?'].map(q => putRule(both, node.config, node.owner, 'send-reply', rule(q))));
        expect((await getRule(node.storage, node.owner, 'send-reply'))?.version).toBe(3);
    });

    it('DENIAL: an approved proposal does not replace the rule the owner made meanwhile', async () => {
        const { proposal } = await proposeRule(node.storage, node.config, node.owner, `scout#${node.owner}`, {
            rule: { id: 'send-reply', ...rule('The proposed question?') }, reason: 'So that replies wait for a person.',
        });
        const both = readTogether('decide.rules.send-reply', 2);
        const out = await Promise.allSettled([
            putRule(both, node.config, node.owner, 'send-reply', rule('The owner\'s question?')),
            approveRuleProposal(both, node.config, node.owner, proposal.id),
        ]);
        const stored = await getRule(node.storage, node.owner, 'send-reply');
        const approved = out[1].status === 'fulfilled';
        // Whichever was first, the owner's own text is what stands, and an approval that lost says so.
        expect(JSON.stringify(stored?.questions)).toContain('The owner\'s question?');
        if (!approved) expect((out[1] as PromiseRejectedResult).reason).toMatchObject({ code: 'RULE_EXISTS', status: 409 });
        else expect(stored?.version).toBe(2);
    });

    it('DENIAL: two agents\' providers chosen at once are both kept, and so are two parts of the policy', async () => {
        const both = readTogether('decide.provider-choice', 2);
        await Promise.all(['scout', 'steward'].map(a => writeProviderChoice(both, node.config, node.owner, { agents: { [a]: 'typesafe' } })));
        expect((await readProviderChoice(node.storage, node.owner)).agents).toEqual({ scout: 'typesafe', steward: 'typesafe' });

        await writeDecidePolicy(node.storage, node.owner, { allow: ['email'], allowPublicOptOut: true });
        const policy = readTogether('decide.policy', 2);
        await Promise.all([writeDecidePolicy(policy, node.owner, { allow: [] }), writeDecidePolicy(policy, node.owner, { allowPublicOptOut: false })]);
        expect(await readDecidePolicy(node.storage, node.owner)).toMatchObject({ allow: [], allowPublicOptOut: false });
    });

    it('KEPT: a rule is edited, a threshold is no new version, and a proposal is approved as before', async () => {
        const first = await putRule(node.storage, node.config, node.owner, 'send-reply', rule('Is it polite?'));
        expect(first).toMatchObject({ created: true, rule: { version: 1 } });
        const tuned = await putRule(node.storage, node.config, node.owner, 'send-reply', rule('Is it polite?', { thresholds: { ok: 0.7 } }));
        expect(tuned).toMatchObject({ created: false, rule: { version: 1, createdAt: first.rule.createdAt } });
        const { proposal } = await proposeRule(node.storage, node.config, node.owner, `scout#${node.owner}`, {
            rule: { id: 'archive', ...rule('Is it old?') }, reason: 'So that old threads are archived.',
        });
        expect(await approveRuleProposal(node.storage, node.config, node.owner, proposal.id)).toMatchObject({ id: 'archive', version: 1, proposedBy: `scout#${node.owner}` });
    });
});

describe('the key of the node\'s decision model', () => {
    const KEY = 'ts-first-not-real';
    const ask = (principal = node.owner) => decideForOwner(node.storage, node.config, { gaii: node.owner, principal, isOwner: principal === node.owner },
        { state: 'a', questions: { sky: { type: 'noul', instructions: 'Clear?' } } }).then(() => 'ran', (e: { code?: string; message: string; details?: unknown }) => e);
    const moveTo = (host: string) => { (node.config as { decideBaseUrl: string }).decideBaseUrl = `https://${host}/v1/systemone`; };
    beforeEach(() => {
        providerNet.answer = () => jsonAnswer({ model: 'jev', answers: { sky: { type: 'noul', noul: 0.9 } }, usage: { input_tokens: 10, output_tokens: 1 } });
    });

    it('DENIAL: it is not sent to another vendor the operator points the node at, and the refusal says what to do', async () => {
        await writeOwnDecideKey(node.storage, node.config, node.owner, KEY);
        expect(await ask()).toBe('ran');
        moveTo('second.test');
        const held = await ask();
        expect(held).toMatchObject({ code: 'NO_API_KEY', details: { reason: 'KEY_HELD', given_for: ['first.test'], sends_to: ['second.test'] } });
        expect((held as { message: string }).message).toMatch(/Save the key again/);
        expect(keys.sent).toEqual([{ host: 'first.test', key: KEY }]);
        expect(await decideAvailableFor(node.storage, node.config, node.owner)).toMatchObject({ available: false, reason: expect.stringContaining('second.test') as string });
        expect(await decideSettingsView(node.storage, node.config, node.owner)).toMatchObject({ available: false, has_own_key: true });
        await writeOwnDecideKey(node.storage, node.config, node.owner, 'ts-second-not-real');
        expect(await ask()).toBe('ran');
        expect(keys.sent.at(-1)).toEqual({ host: 'second.test', key: 'ts-second-not-real' });
    });

    it('DENIAL: an agent\'s own key and a key stored before keys carried a host stay too', async () => {
        await writeAgentKey(node.storage, node.config, node.owner, 'scout', 'decide', { apiKey: KEY });
        await writeOwnDecideKey(node.storage, node.config, node.owner, KEY);
        const { hosts: _none, ...older } = (await node.storage.getMemory(node.owner, 'decide.apikey'))!.value as Record<string, unknown>;
        void _none;
        await node.record('decide.apikey', older);
        expect(await bindDecisionModelKeysOnce(node.storage, node.config)).toEqual({ ran: true, bound: 1 });
        expect(await bindDecisionModelKeysOnce(node.storage, node.config)).toMatchObject({ ran: false });
        moveTo('second.test');
        expect(await ask()).toMatchObject({ code: 'NO_API_KEY', details: { reason: 'KEY_HELD' } });
        expect(await ask(`scout#${node.owner}`)).toMatchObject({ code: 'NO_API_KEY', details: { reason: 'KEY_HELD' }, message: expect.stringContaining('agent "scout"') as string });
        expect(keys.sent).toEqual([]);
        await clearOwnDecideKey(node.storage, node.owner);
        expect(await ask()).toMatchObject({ code: 'NO_API_KEY' });
    });

    it('KEPT: an older key works without a step from the owner, and a changed path keeps the key', async () => {
        await writeOwnDecideKey(node.storage, node.config, node.owner, KEY);
        const { hosts: _none, ...older } = (await node.storage.getMemory(node.owner, 'decide.apikey'))!.value as Record<string, unknown>;
        void _none;
        await node.record('decide.apikey', older);
        expect(await ask()).toBe('ran');
        (node.config as { decideBaseUrl: string }).decideBaseUrl = 'https://first.test/v2/systemone';
        expect(await ask()).toBe('ran');
        expect(keys.sent.map(k => k.key)).toEqual([KEY, KEY]);
    });
});

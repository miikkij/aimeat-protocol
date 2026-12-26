/**
 * @file test/unit/ai-node-provider-health.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whether a provider of the node is answering is one state for every account, so one
 *   account's calls on a model it chose itself do not turn the provider off for the others (security
 *   review portion 31, F-32b2bf8374). Real calls through completeForOwner on a real SQLite store: two
 *   providers the operator set up, `one` before `two`, with the providers behind the node's own transport.
 *   - DENIAL: 403, 429 and 503 answers to a model alice named leave `one` in use for bob;
 *   - KEPT: a real outage moves everybody to `two` after the same three failures as before, a refused
 *     node key at once, and alice's own calls go round what fails for her.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ai-node-provider-health.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('../../src/utils/url-validator.js', async (importOriginal) => {
    const { providerNet } = await import('../helpers/ai-unit-node.js');
    return { ...await importOriginal<object>(), safeFetch: (url: string, init?: RequestInit) => providerNet.fetch(url, init) };
});

import { aiUnitNode, chatAnswer, jsonAnswer, providerNet, type AiUnitNode, type SentCall } from '../helpers/ai-unit-node.js';
import { completeForOwner } from '../../src/services/ai/completion.js';
import { testProvider } from '../../src/services/ai/provider-test.js';
import { clearHealth, setClock } from '../../src/services/ai/internal/health.js';

const OWN = 'openai-compatible:alice/choice';
const providers = JSON.stringify(['one', 'two'].map(id => ({
    id, type: 'openai-compatible', title: id, baseUrl: `https://${id}.test/v1`, auth: { type: 'env', env: 'AIMEAT_AI_KEY_BOTH' },
    capabilities: { text: { enabled: true, model: `${id}/default` } },
})));

let node: AiUnitNode;
let n = 0;
let clock = 0;
/** What `one` answers; `two` always works. */
let one: (call: SentCall) => Response;
const works = (call: SentCall): Response => chatAnswer('Hei', { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7, cost: 0.0001 }, String(call.body.model));
const fails = (status: number) => (): Response => jsonAnswer({ error: { message: 'No.' } }, status);
const who = (name: string): string => node.owner.replace('alice', name);

/** One call of an account; the providers it reached, in order. */
async function call(name: string, over: Record<string, unknown> = {}): Promise<string[]> {
    providerNet.sent = [];
    await completeForOwner(node.storage, node.config, who(name), { prompt: 'Hei', caller: 'owner', retries: 0, ...over } as never).catch(() => undefined);
    return providerNet.sent.map(c => new URL(c.url).hostname.split('.')[0]!);
}
const times = async (count: number, name: string, over?: Record<string, unknown>): Promise<void> => { for (let i = 0; i < count; i++) await call(name, over); };
const named = { provider: 'one', model: OWN };

beforeEach(async () => {
    process.env.AIMEAT_AI_KEY_BOTH = 'sk-both';
    clock = Date.now();
    setClock(() => clock);
    providerNet.reset();
    one = works;
    providerNet.answer = (c) => (c.url.startsWith('https://one.test') ? one(c) : works(c));
    node = await aiUnitNode({ nodeId: `aimeat-node-health-${n++}`, settings: null, config: { aiProviders: providers } });
});
afterEach(async () => {
    delete process.env.AIMEAT_AI_KEY_BOTH;
    setClock(null);
    for (const scope of ['node', ...['alice', 'bob', 'carol'].map(p => `node:${who(p)}`)]) for (const id of ['one', 'two']) clearHealth(scope, id);
    await node.close();
});

describe('F-32b2bf8374: one account\'s failing calls stay that account\'s', () => {
    it.each([403, 401, 429, 503, 500])('DENIAL: a model alice named, answered with %i five times, leaves the provider in use for bob', async (status) => {
        one = (c) => (c.body.model === 'alice/choice' ? fails(status)() : works(c));
        expect(await call('bob')).toEqual(['one']);
        await times(5, 'alice', named);
        expect(await call('bob')).toEqual(['one']);
    });

    it('DENIAL: and she cannot hold it off by failing again each time the wait ends', async () => {
        one = fails(500);
        await times(3, 'bob');
        expect(await call('bob')).toEqual(['two']);
        one = (c) => (c.body.model === 'alice/choice' ? fails(500)() : works(c));
        await times(5, 'alice', named);
        clock += 5 * 60_000 + 1;
        await times(5, 'alice', named);
        expect(await call('bob')).toEqual(['one']);
    });

    it('KEPT: her own calls go round the provider that fails for her, until her test of it passes', async () => {
        one = (c) => (c.body.model === 'alice/choice' ? fails(500)() : works(c));
        await times(3, 'alice', named);
        expect(await call('alice')).toEqual(['two']);
        one = works;
        await testProvider(node.storage, node.config, node.owner, { provider: 'one', caller: 'owner' });
        expect(await call('alice')).toEqual(['one']);
    });
});

describe('F-32b2bf8374: a real outage is noticed by everybody as soon as before', () => {
    it.each([429, 500, 503])('KEPT: three calls of one account on the node\'s own model that fail with %i move everybody', async (status) => {
        one = fails(status);
        await times(2, 'alice');
        expect(await call('bob')).toEqual(['one', 'two']);
        expect(await call('carol')).toEqual(['two']);
        clock += 5 * 60_000 + 1;
        one = works;
        expect(await call('carol')).toEqual(['one']);
    });

    it('KEPT: a provider that does not answer at all is the provider\'s fault, whatever model was named', async () => {
        one = () => { throw Object.assign(new Error('fetch failed'), { cause: { code: 'ECONNREFUSED' } }); };
        await times(3, 'alice', named);
        expect(await call('bob')).toEqual(['two']);
    });

    it('KEPT: failures on named models count together when they come from more than one account', async () => {
        one = fails(500);
        await times(5, 'alice', named);
        await call('bob', { provider: 'one', model: 'openai-compatible:bob/choice' });
        expect(await call('carol')).toEqual(['two']);
    });

    it('KEPT: a key of the node that is refused is noticed at once, and tried again after a wait', async () => {
        one = fails(401);
        expect(await call('alice')).toEqual(['one', 'two']);
        expect(await call('bob')).toEqual(['two']);
        // The operator set a new key: nobody can test a provider of the node, so a call tries it.
        one = works;
        clock += 5 * 60_000 + 1;
        expect(await call('bob')).toEqual(['one']);
        expect(await call('carol')).toEqual(['one']);
    });
});

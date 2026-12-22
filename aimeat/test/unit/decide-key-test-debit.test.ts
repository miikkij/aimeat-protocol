/**
 * @file test/unit/decide-key-test-debit.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A test of a decision key is a paid call, so the key that pays decides what it costs the
 *   account (security review portion 31). Paid by the node's key it is debited from the account's
 *   allowance with the cost its usage row holds, for the owner's own test and for the test of one of
 *   their agents, and a spent allowance refuses it as it refuses a decision. On the person's own key
 *   or the agent's own it debits nothing and needs no allowance.
 *
 *   The tests go through the two real routes, and the refusal is read through the browser's own
 *   js/api.js, whose message is what the AI models page and the agent's page show.
 * @structure the harness · the node's key pays · another key pays · the allowance is spent
 * @usage cd aimeat && pnpm exec vitest run test/unit/decide-key-test-debit.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-22 — A node that gives no allowance, and a process that stops before the usage row.
 *   v1.0.0 — 2026-12-22 — Initial, with the fix.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

vi.mock('../../src/utils/url-validator.js', async (importOriginal) => {
    const { providerNet } = await import('../helpers/ai-unit-node.js');
    return { ...await importOriginal<object>(), safeFetch: (url: string, init?: RequestInit) => providerNet.fetch(url, init) };
});
const WORDS = JSON.parse(readFileSync(fileURLToPath(new URL('../../locales/en.json', import.meta.url)), 'utf8')) as Record<string, string>;
vi.mock('/js/i18n.js', () => ({ t: (k: string) => WORDS[k] ?? k, tOr: (_k: string, f: string) => f, tn: (k: string) => k, tEn: (k: string) => k, getLocale: () => 'en', onLocaleChange: () => () => {} }));
vi.mock('/js/services/auth.js', () => ({ getSession: () => null, getNodeUrl: () => '' }));

import { aiUnitNode, jsonAnswer, onNodeKey, providerNet, type AiUnitNode } from '../helpers/ai-unit-node.js';
import { decideRouter } from '../../src/routes/ai-decide.js';
import { agentAiKeysRouter } from '../../src/routes/agent-ai-keys.js';
import { writeOwnDecideKey } from '../../src/services/decide/settings.js';
import { writeAgentKey } from '../../src/services/agent/ai-keys.js';
import { decideForOwner } from '../../src/services/decide/service.js';
import { debitAllowance, grantAllowance, moveAllowancesOnce, readAllowance } from '../../src/services/ai/allowance.js';

const MINE = '/v1/ai/decide/settings/test';
const AGENTS = '/v1/agents/scout/ai-keys/decide/test';
/** The usage the provider reports for one test: 0.25 USD at the node's price of 1 USD for a million tokens. */
const COST = 0.25;

let node: AiUnitNode;
let n = 0;
beforeEach(async () => {
    providerNet.reset();
    providerNet.answer = () => jsonAnswer({ model: 'jev', answers: { sky: { type: 'noul', noul: 0.9 }, q: { type: 'noul', noul: 0.9 } }, usage: { input_tokens: COST * 1_000_000, output_tokens: 1 }, request_id: 'r1' });
    node = await aiUnitNode({
        nodeId: `aimeat-key-test-${n++}`, settings: null, routers: (c, s) => [decideRouter(c, s), agentAiKeysRouter(c, s)],
        config: onNodeKey(1, {
            decideEnabled: true, decideInstanceKey: 'ts-node', decideProviderId: 'typesafe', decideProviderKind: 'hosted', decidePricePerMtok: 1,
            encryptionKey: '0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20',
        } as never),
    });
    const now = new Date().toISOString();
    await node.storage.createAgent({ name: 'scout', owner: 'alice', gaii: `scout#${node.owner}`, publicKey: 'pk', trustScore: 50, morselBalance: 0,
        capabilities: [], createdAt: now, lastSeen: now, defaultScopes: ['ai:use'], model: 'm-1', platform: 'generic', runMode: 'resident' } as never);
    await moveAllowancesOnce(node.storage, node.config);
});
afterEach(async () => { vi.unstubAllGlobals(); await node.close(); });

const post = async (path: string) => {
    const r = await fetch(`${node.base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    return { status: r.status, body: await r.json() as { data?: Record<string, unknown>; error?: { code: string; message: string } } };
};
const spent = async () => (await readAllowance(node.storage, node.config, node.owner)).spent_usd;
const nodeDay = async () => ((await node.storage.getMemory(`system@${node.config.nodeId}`, 'ai-usage.node-day'))?.value as { spent_usd?: number } | undefined)?.spent_usd ?? 0;
const useUp = async () => { await readAllowance(node.storage, node.config, node.owner); await debitAllowance(node.storage, node.config, node.owner, 1); };

describe('a key test the node\'s key pays', () => {
    it.each([['the owner\'s own', MINE], ['of an agent of theirs', AGENTS]])('%s test debits the cost its usage row holds', async (_who, path) => {
        const r = await post(path);
        expect(r.body.data).toMatchObject({ ok: true, key_source: 'node' });
        expect(node.ledger.map(l => [l.source, l.apiKeyScope, l.costUsd])).toEqual([['ai-decide-test', 'node', COST]]);
        expect(await spent()).toBeCloseTo(COST, 9);
        expect(await nodeDay()).toBeCloseTo(COST, 9);
    });
});

describe('a key test another key pays', () => {
    it('KEPT: on the person\'s own key it is recorded, debits nothing and needs no allowance', async () => {
        await writeOwnDecideKey(node.storage, node.config, node.owner, 'ts-own-key-1234');
        await useUp();
        const r = await post(MINE);
        expect(r.body.data).toMatchObject({ ok: true, key_source: 'own' });
        expect(node.ledger.map(l => [l.source, l.apiKeyScope])).toEqual([['ai-decide-test', 'own']]);
        expect(await spent()).toBe(1);
        expect(await nodeDay()).toBe(1);
    });

    it('KEPT: on the agent\'s own key the same', async () => {
        await writeAgentKey(node.storage, node.config, node.owner, 'scout', 'decide', { apiKey: 'ts-agent-key-1234' });
        await useUp();
        expect((await post(AGENTS)).body.data).toMatchObject({ ok: true, key_source: 'agent' });
        expect(await spent()).toBe(1);
    });

    it('KEPT: the operator\'s test of the node\'s key is nobody\'s call: no usage row, no debit', async () => {
        const { testDecideKey } = await import('../../src/services/decide/key-test.js');
        await useUp();
        expect(await testDecideKey(node.storage, node.config, { gaii: node.owner, which: 'node' })).toMatchObject({ ok: true, key_source: 'node' });
        expect(node.ledger).toEqual([]);
        expect(await spent()).toBe(1);
    });
});

describe('a key test on a node that gives no allowance', () => {
    beforeEach(() => { node.config.chatFreeAllowanceUsd = 0; });

    it.each([MINE, AGENTS])('KEPT: %s runs on the node\'s key and is recorded, and nothing is debited', async (path) => {
        const r = await post(path);
        expect(r.body.data).toMatchObject({ ok: true, key_source: 'node' });
        expect(node.ledger.map(l => [l.source, l.apiKeyScope, l.costUsd])).toEqual([['ai-decide-test', 'node', COST]]);
        expect(await spent()).toBe(0);
        // The node's key did pay, so the node's own total of the day has it.
        expect(await nodeDay()).toBeCloseTo(COST, 9);
        expect((await post(path)).status).toBe(200);
    });

    it.each([MINE, AGENTS])('DENIAL: %s is refused when the account was granted an allowance and has spent it', async (path) => {
        await grantAllowance(node.storage, node.config, node.owner, 1, 'test');
        await debitAllowance(node.storage, node.config, node.owner, 1);
        expect(await post(path)).toMatchObject({ status: 402, body: { error: { code: 'QUOTA_EXHAUSTED' } } });
        expect(providerNet.sent).toHaveLength(0);
    });

    it('DENIAL: under the operator\'s daily limits it is debited, and refused at the limit', async () => {
        Object.assign(node.config, { aiNodeKeyWhenSpent: 'limits', aiNodeKeyAccountDailyUsd: COST, aiNodeKeyNodeDailyUsd: 10 });
        expect((await post(MINE)).status).toBe(200);
        expect(await spent()).toBeCloseTo(COST, 9);
        expect((await post(MINE)).status).toBe(402);
    });
});

describe('a process that stops while the usage row is written', () => {
    /** The write of alice's usage row never ends, as when the process is gone. */
    const usageHangs = () => {
        const s = node.storage as unknown as Record<string, (...a: unknown[]) => unknown>;
        for (const method of ['setMemoryIfVersion', 'createMemoryIfAbsent']) {
            const real = s[method].bind(node.storage);
            s[method] = (...a) => ((a[0] as { key: string }).key.startsWith(`ai-usage.${node.owner}`) ? new Promise(() => {}) : real(...a));
        }
    };
    const question = { state: 'x', questions: { q: { type: 'noul', instructions: 'Is it so?' } } };

    it.each([
        ['a key test', () => post(MINE)],
        ['a decision', () => decideForOwner(node.storage, node.config, { gaii: node.owner, principal: node.owner, isOwner: true }, question as never)],
    ])('%s is debited all the same', async (_what, call) => {
        await readAllowance(node.storage, node.config, node.owner);
        usageHangs();
        void Promise.resolve(call()).catch(() => null);
        await vi.waitFor(async () => expect(await spent()).toBeCloseTo(COST, 9), { timeout: 3000 });
    });
});

describe('a key test on the node\'s key when the allowance is spent', () => {
    it.each([MINE, AGENTS])('DENIAL: %s is refused as a decision is, and nothing is sent or recorded', async (path) => {
        await useUp();
        const decision = await decideForOwner(node.storage, node.config, { gaii: node.owner, principal: node.owner, isOwner: true },
            { state: 'x', questions: { q: { type: 'noul', instructions: 'Is it so?' } } } as never).catch((e: unknown) => e as { code: string; status: number; message: string });
        const r = await post(path);
        expect(r.status).toBe(402);
        expect(r.body.error).toMatchObject({ code: 'QUOTA_EXHAUSTED' });
        expect(decision).toMatchObject({ code: 'QUOTA_EXHAUSTED', status: 402, message: r.body.error!.message });
        expect(providerNet.sent).toHaveLength(0);
        expect(node.ledger).toEqual([]);
        expect(await spent()).toBe(1);
    });

    it.each([MINE, AGENTS])('the page that posts %s has the reason to show', async (path) => {
        await useUp();
        const real = globalThis.fetch;
        vi.stubGlobal('fetch', (url: string, init?: RequestInit) => real(url.startsWith('/') ? `${node.base}${url}` : url, init));
        // @ts-expect-error a browser module under public/ with no declaration file
        const { apiPost } = await import('../../public/js/api.js');
        const err = await apiPost(path, {}).then(() => null, (e: unknown) => e as Error);
        expect(err?.message).toBe(WORDS['refusal.QUOTA_EXHAUSTED']);
        expect(err?.message).toContain('allowance is used up');
    });
});

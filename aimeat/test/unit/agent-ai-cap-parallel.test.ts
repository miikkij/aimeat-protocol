/**
 * @file test/unit/agent-ai-cap-parallel.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An agent's daily AI cap holds for calls sent side by side (security review portion
 *   19, F-a30c7e0db6). With the real SQLite store and completeForOwner, the text call an agent makes
 *   through /v1/ai/complete and the chat proxy; only the provider is replaced (services/ai/gateway.ts
 *   `text`, which answers after a pause, so the calls overlap). The agent has spent $0.90 of its $1
 *   cap in nine calls today: five calls at once used to all pass the cap check and all run; now the
 *   first one runs and the others are refused 402 AGENT_QUOTA_EXHAUSTED before the provider is asked.
 *   The usage case: one call alone still runs, and may pass the cap by its own cost, as before.
 * @usage cd aimeat && pnpm exec vitest run test/unit/agent-ai-cap-parallel.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-16 — Initial (security review portion 19, FY2).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const sent = vi.hoisted(() => ({ calls: 0 }));
vi.mock('../../src/services/ai/gateway.js', async (importOriginal) => {
    const real = await importOriginal<Record<string, unknown>>();
    return {
        ...real,
        text: async () => {
            sent.calls += 1;
            await new Promise(r => setTimeout(r, 50));
            return { content: 'ok', model: 'stub/model', usage: { promptTokens: 10, completionTokens: 10, totalTokens: 20, costUsd: 0.1 } };
        },
    };
});
vi.mock('../../src/utils/logger.js', async (importOriginal) => {
    const real = await importOriginal<Record<string, unknown>>();
    const quiet: unknown = new Proxy({}, { get: () => () => quiet });
    return { ...real, logger: quiet };
});

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { completeForOwner } from '../../src/services/ai/completion.js';

const NODE = 'aimeat-ai-cap';
const OWNER = `alice@${NODE}`;
let storage: Storage;
let config: AimeatConfig;

async function record(key: string, value: unknown): Promise<void> {
    const now = new Date().toISOString();
    await storage.setMemory({ key, ownerGaii: OWNER, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now } as never);
}

beforeEach(async () => {
    setThisNodeId(NODE);
    sent.calls = 0;
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test', aiProviderAllowlist: [] };
    await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: new Date().toISOString() } as never);
    await record('openrouter.settings', {
        provider: 'custom', baseUrl: 'http://127.0.0.1:9/v1', model: 'stub/model', daily_budget_usd: 50,
        agent_quotas: { scout: { daily_usd: 1 } },
    });
    const day = new Date().toISOString().slice(0, 10);
    await record(`ai-usage.${OWNER}.${day}`, {
        date: day, total_cost_usd: 0.9, total_calls: 9, total_tokens: 180, per_app: {},
        per_agent: { scout: { cost_usd: 0.9, calls: 9, tokens: 180 } }, updated_at: new Date().toISOString(),
    });
});

const ask = () => completeForOwner(storage, config, OWNER, { prompt: 'Summarise the week.', agent: 'scout', caller: 'agent', appId: 'e2e-cap' } as never)
    .then(() => 'ran', (e: { code?: string; message?: string }) => { if (process.env.CAPDEBUG) console.log(e); return e.code ?? String(e); });

describe('an agent\'s daily AI cap holds for calls side by side', () => {
    it('of five calls at once near the cap, one runs and four are refused before the provider is asked', async () => {
        const out = await Promise.all([ask(), ask(), ask(), ask(), ask()]);
        expect(out.filter(o => o === 'ran')).toHaveLength(1);
        expect(out.filter(o => o === 'AGENT_QUOTA_EXHAUSTED')).toHaveLength(4);
        expect(sent.calls).toBe(1);
    });

    it('usage: one call alone runs, and the next is refused once the spend reached the cap', async () => {
        expect(await ask()).toBe('ran');
        expect(sent.calls).toBe(1);
        expect(await ask()).toBe('AGENT_QUOTA_EXHAUSTED');
        expect(sent.calls).toBe(1);
    });
});

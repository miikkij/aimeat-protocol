/**
 * @file test/unit/outside-names-as-keys.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A name that comes from outside (a model name an agent reports, an app id a caller
 *   sends, an agent's own name) is a plain key in every sum that is kept per name. `__proto__` and
 *   `constructor` are names like any other: they get their own row, and they never reach the shared
 *   prototype of every object in the process.
 * @usage pnpm exec vitest run test/unit/outside-names-as-keys.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 43).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, AgentUsageEvent } from '../../src/storage/interface.js';
import { getAdminLedger } from '../../src/services/usage/ledger-admin.js';
import { getAdminAiUsage } from '../../src/services/usage/ai-usage-admin.js';
import { getUsageHistory } from '../../src/services/ai/usage-history.js';
import { mergePerApp } from '../../src/services/ai/app-id.js';
import { readScopeUse, wildcardStatus, writeScopeUse } from '../../src/services/scope/use.js';

const OWNER = 'alice@node';
const DAY = new Date().toISOString().slice(0, 10);

let storage: Storage;
let prototypeKeys: string[];

beforeEach(() => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  prototypeKeys = Object.getOwnPropertyNames(Object.prototype);
});

/** Whatever a test did, the next one starts from a clean prototype; the leak itself is the failure. */
afterEach(() => {
  const added = Object.getOwnPropertyNames(Object.prototype).filter(k => !prototypeKeys.includes(k));
  for (const k of added) delete (Object.prototype as unknown as Record<string, unknown>)[k];
  expect(added).toEqual([]);
});

async function spend(id: string, over: Partial<AgentUsageEvent>): Promise<void> {
  await storage.appendUsageEvent({
    id, ts: `${DAY}T00:00:01.000Z`, agentGaii: 'claude#alice@node', ownerGhii: OWNER,
    model: 'anthropic/claude-opus-5', provider: 'openrouter',
    promptTokens: 100, completionTokens: 50, costUsd: 0.25, priceRef: 'provider:openrouter',
    source: 'telemetry', apiKeyScope: 'own', appId: '', surface: '', ...over,
  } as AgentUsageEvent);
}

/** The answer as a client reads it. */
const asSent = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const own = (o: object, k: string): unknown => Object.getOwnPropertyDescriptor(o, k)?.value;

describe('the operator ledger, per model', () => {
  it('counts a model called __proto__ as a model, and changes no other object', async () => {
    await spend('e1', { model: '__proto__' });
    const ledger = await getAdminLedger(storage);
    expect(({} as Record<string, unknown>).cost_usd).toBeUndefined();
    expect(own(asSent(ledger).days[0].per_model, '__proto__')).toEqual({ cost_usd: 0.25, total_tokens: 150, calls: 1 });
  });

  it('counts a model called constructor', async () => {
    await spend('e1', { model: 'constructor' });
    const ledger = await getAdminLedger(storage);
    expect(own(ledger.days[0].per_model, 'constructor')).toEqual({ cost_usd: 0.25, total_tokens: 150, calls: 1 });
  });

  it('keeps the ordinary answer as it was', async () => {
    await spend('e1', {});
    await spend('e2', { costUsd: 0.5 });
    const ledger = asSent(await getAdminLedger(storage));
    expect(ledger.totals.calls).toBe(2);
    expect(ledger.days).toEqual([{
      date: DAY, cost_usd: 0.75, total_tokens: 300, calls: 2,
      per_model: { 'anthropic/claude-opus-5': { cost_usd: 0.75, total_tokens: 300, calls: 2 } },
    }]);
  });
});

describe('AI spend, per app', () => {
  it('the operator view counts an app called __proto__ as an app', async () => {
    await spend('e1', { appId: '__proto__', surface: 'app' });
    const usage = await getAdminAiUsage(storage);
    expect(({} as Record<string, unknown>).cost_usd).toBeUndefined();
    expect(own(usage.per_app, '__proto__')).toEqual({ cost_usd: 0.25, tokens: 150, calls: 1 });
    expect(usage.apps).toEqual(['__proto__']);
  });

  it('the operator view keeps the ordinary answer as it was', async () => {
    await spend('e1', { appId: 'notes', surface: 'app' });
    const usage = asSent(await getAdminAiUsage(storage));
    expect(usage.per_app).toEqual({ notes: { cost_usd: 0.25, tokens: 150, calls: 1 } });
    expect(usage.days[0].per_app).toEqual({ notes: { cost_usd: 0.25, tokens: 150, calls: 1 } });
  });

  it("an owner's history counts an app called __proto__ and an ordinary one", async () => {
    const perApp = JSON.parse('{"__proto__":{"cost_usd":1,"tokens":10,"calls":1},"notes":{"cost_usd":2,"tokens":20,"calls":2}}') as Record<string, { cost_usd: number }>;
    const now = new Date().toISOString();
    await storage.setMemory({
      key: `ai-usage.${OWNER}.${DAY}`, ownerGaii: OWNER, visibility: 'private', tags: [], ttlHours: null,
      version: 1, createdAt: now, updatedAt: now,
      value: { date: DAY, total_cost_usd: 3, total_calls: 3, total_tokens: 30, per_app: perApp, updated_at: now },
    });
    const history = await getUsageHistory(storage, OWNER);
    expect(({} as Record<string, unknown>).cost_usd).toBeUndefined();
    expect(own(history.windows.d1.per_app, '__proto__')).toMatchObject({ cost_usd: 1, tokens: 10, calls: 1 });
    expect(own(history.windows.d1.per_app, 'notes')).toMatchObject({ cost_usd: 2, tokens: 20, calls: 2 });
    expect(history.apps).toEqual(['notes', '__proto__']);
  });

  it('folding a day keeps the row of an app called constructor whole', () => {
    expect(own(mergePerApp({ constructor: { cost_usd: 1 } } as never, OWNER), 'constructor')).toEqual({ cost_usd: 1 });
  });
});

describe('the use an agent makes of its permissions, per agent name', () => {
  it('an agent called constructor has no record until one is written', async () => {
    const agent = { name: 'constructor', defaultScopes: ['*'] } as never;
    const none = (await readScopeUse(storage, OWNER)).agents.constructor;
    expect(none).toBeUndefined();
    expect(() => wildcardStatus(agent, none as never)).not.toThrow();
  });

  it('reads back what was written', async () => {
    const use = { since: `${DAY}T00:00:00.000Z`, words: { 'memory:read': `${DAY}T00:00:00.000Z` } };
    await writeScopeUse(storage, OWNER, { agents: { claude: use } });
    expect(asSent(await readScopeUse(storage, OWNER))).toEqual({ agents: { claude: use } });
    expect((await readScopeUse(storage, OWNER)).agents.constructor).toBeUndefined();
  });
});

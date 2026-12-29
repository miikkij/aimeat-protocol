/**
 * @file ai-allowance-spent-told.test.ts
 * @description What a person and the operators are told when the AI money on the node's key ends:
 *   the refusal names the pocket that is empty and what to do about it, the person gets one
 *   notification when little is left and one when nothing is, and the operators get an alert when the
 *   node's own key has no money.
 * @usage cd aimeat && pnpm vitest run test/unit/ai-allowance-spent-told.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { loadCatalog } from '../../src/services/ai-catalog/store.js';
import { prepareAiCall } from '../../src/services/ai/completion.js';
import { aiCapabilitiesView } from '../../src/services/ai/capabilities.js';
import { debitAllowance, grantAllowance } from '../../src/services/ai/allowance.js';
import { setRouting } from '../../src/services/ai/routing.js';
import { markNodeKeySpent, resetNodeKeyBalanceForTests } from '../../src/services/ai/node-key-balance.js';
import { startOperatorAlertSources, stopOperatorAlertSources } from '../../src/services/notifications/operator-alert-sources.js';

const NODE = 'node-told';
const ALICE = `alice@${NODE}`;
let storage: Storage;
let config: AimeatConfig;

async function person(name: string, roles: string[]): Promise<void> {
  const at = new Date().toISOString();
  await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles, createdAt: at } as never);
  await storage.createGHII({ username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, verificationLevel: 1, ownerName: name,
    totpEnabled: false, morselBalance: 0, loginCount: 0, createdAt: at, updatedAt: at, locale: 'en' } as never);
}

beforeEach(async () => {
  resetNodeKeyBalanceForTests();
  storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as Storage;
  await person('alice', ['owner']);
  config = {
    ...loadConfig().config, nodeId: NODE, aiFixedBaseUrlOverrides: JSON.stringify({ openrouter: 'http://127.0.0.1:9/api/v1' }), securityProfile: 'local', openrouterInstanceKey: 'sk-node-never-sent',
    chatFreeAllowanceUsd: 0, aiNodeKeyAccountMonthlyUsd: 0, aiNodeKeyWhenSpent: 'refuse',
    modelFreeFallback: 'openrouter/free', aiFreeModelLastResort: false,
    modelDefaultChat: 'anthropic/claude-opus-4.1', modelDefaultExecution: 'anthropic/claude-opus-4.1',
    siteLinks: { ...loadConfig().config.siteLinks, storeTopup: 'https://shop.example/?topup=1' },
  } as AimeatConfig;
  await loadCatalog(storage, config);
});

const call = (lang = 'en') => prepareAiCall(storage, config, ALICE, { caller: 'chat', appId: 'llm-proxy', lang: { chosen: lang } })
  .then(() => { throw new Error('the call was allowed'); }, (e: { code: string; details: Record<string, unknown> }) => e);
const notices = async (who = ALICE): Promise<Array<{ type: string; title: string; body: string; link?: string }>> =>
  (await storage.listMemory(who, { prefix: 'notif.' })).map(r => r.value as { type: string; title: string; body: string; link?: string });

describe('the refusal names the pocket that is empty', () => {
  it('a bought allowance: buy more or use your own key, and nothing about a day\'s budget', async () => {
    await grantAllowance(storage, config, ALICE, 1, 'purchase');
    await debitAllowance(storage, config, ALICE, 1);
    const e = await call();
    expect(e.code).toBe('QUOTA_EXHAUSTED');
    expect(e.details.reason).toBe('BUDGET_EXHAUSTED');
    expect(e.details.spent).toBe('allowance-spent');
    expect(String(e.details.fix)).toMatch(/no AI allowance left/);
    expect(`${String(e.details.fix)} ${String(e.details.agentFix)}`).not.toMatch(/midnight|today/i);
    expect((e.details.choices as Array<{ kind: string }>).map(c => c.kind)).toEqual(['buy', 'own_key', 'free_model']);
  });

  it('a monthly amount: the day it is full again', async () => {
    config.aiNodeKeyAccountMonthlyUsd = 2;
    await debitAllowance(storage, config, ALICE, 2);
    const e = await call('fi');
    const now = new Date();
    const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
    expect(e.details.spent).toBe('month-spent');
    expect(String(e.details.fix)).toMatch(/kuukauden/i);
    expect(String(e.details.agentFix)).toContain(next);
  });

  it('the capabilities say the same as the refusal', async () => {
    await grantAllowance(storage, config, ALICE, 1, 'purchase');
    await debitAllowance(storage, config, ALICE, 1);
    const view = await aiCapabilitiesView(storage, config, ALICE, { caller: 'chat', lang: { chosen: 'en' } });
    const text = (view.capabilities as Record<string, { reason?: string; agentFix?: string }>).text;
    expect(text.reason).toBe('BUDGET_EXHAUSTED');
    expect(String(text.agentFix)).not.toMatch(/midnight|today/i);
  });

  it('the AI page and the sign-in pill say it too, also while the free model answers', async () => {
    type Power = { state: string; spent?: string; fix?: string; monthlyUsd?: number; remainingUsd?: number };
    const power = async () => (await aiCapabilitiesView(storage, config, ALICE, { caller: 'chat', lang: { chosen: 'en' } })).power as Power;
    config.aiNodeKeyAccountMonthlyUsd = 2;
    config.aiFreeModelLastResort = true;
    const before = await power();
    expect(before).toMatchObject({ state: 'ok', monthlyUsd: 2, remainingUsd: 2 });
    expect(before.spent).toBeUndefined();
    await debitAllowance(storage, config, ALICE, 2);
    const free = await power();
    expect(free).toMatchObject({ state: 'ok', spent: 'month-spent', remainingUsd: 0 });
    expect(free.fix).toMatch(/This month's AI amount is used up\..*free model answers/);
    config.aiFreeModelLastResort = false;
    const refused = await power();
    expect(refused).toMatchObject({ state: 'over', spent: 'month-spent' });
    expect(refused.fix).toMatch(/This month's AI amount is used up\./);
    expect(refused.fix).not.toMatch(/free model/);
  });

  it('the node\'s own key empty for an account with a monthly amount: nothing to buy, the operators know', async () => {
    config.aiNodeKeyAccountMonthlyUsd = 2;
    markNodeKeySpent();
    const e = await call();
    expect(e.details.spent).toBe('service-key-spent');
    expect(String(e.details.fix)).not.toMatch(/buy/i);
    expect((e.details.choices as Array<{ kind: string }>).map(c => c.kind)).not.toContain('buy');
  });

  it('a day\'s own budget keeps its words', async () => {
    const { personFixFor, agentFixFor } = await import('../../src/services/ai/ai-fix-words.js');
    expect(personFixFor('en', 'BUDGET_EXHAUSTED', 'text')).toMatch(/midnight UTC/);
    expect(agentFixFor('BUDGET_EXHAUSTED', 'text', [])).toMatch(/midnight UTC/);
  });
});

describe('the person is told once when little is left and once when nothing is', () => {
  it('one notification per threshold, and again after more was bought', async () => {
    await grantAllowance(storage, config, ALICE, 1, 'purchase');
    await debitAllowance(storage, config, ALICE, 0.5);
    expect(await notices()).toHaveLength(0);
    await debitAllowance(storage, config, ALICE, 0.45);
    await debitAllowance(storage, config, ALICE, 0.01);
    expect((await notices()).map(n => n.type)).toEqual(['ai_allowance_low']);
    await debitAllowance(storage, config, ALICE, 0.1);
    await debitAllowance(storage, config, ALICE, 0.1);
    expect((await notices()).map(n => n.type).sort()).toEqual(['ai_allowance_low', 'ai_allowance_spent']);
    const spent = (await notices()).find(n => n.type === 'ai_allowance_spent')!;
    expect(spent.link).toBe('/v1/profile?tab=ai');
    expect(spent.body).toMatch(/stop|wait/i);
    await grantAllowance(storage, config, ALICE, 5, 'purchase');
    await debitAllowance(storage, config, ALICE, 6);
    expect((await notices()).filter(n => n.type === 'ai_allowance_spent')).toHaveLength(2);
  });

  it('one call that passes both thresholds gives one notification', async () => {
    await grantAllowance(storage, config, ALICE, 1, 'purchase');
    await debitAllowance(storage, config, ALICE, 3);
    expect((await notices()).map(n => n.type)).toEqual(['ai_allowance_spent']);
  });

  it('ten calls that settle together give one notification of each kind', async () => {
    await grantAllowance(storage, config, ALICE, 1, 'purchase');
    await Promise.all(Array.from({ length: 10 }, () => debitAllowance(storage, config, ALICE, 0.2)));
    expect((await notices()).filter(n => n.type === 'ai_allowance_spent')).toHaveLength(1);
  });

  it('says that the free model answers when it does', async () => {
    await setRouting(storage, ALICE, { rules: { freeModelLastResort: true } }, new Set<string>(), { kind: 'owner' });
    await grantAllowance(storage, config, ALICE, 1, 'purchase');
    await debitAllowance(storage, config, ALICE, 1);
    expect((await notices()).find(n => n.type === 'ai_allowance_spent')?.body).toMatch(/free model/i);
  });

  it('tells nobody on a node where the operator keeps paying within daily limits', async () => {
    config.aiNodeKeyWhenSpent = 'limits';
    await grantAllowance(storage, config, ALICE, 1, 'purchase');
    await debitAllowance(storage, config, ALICE, 1);
    expect(await notices()).toHaveLength(0);
  });
});

describe('the operators are told when the node\'s own key is empty', () => {
  it('one alert until the key has money again', async () => {
    await person('olga', ['owner', 'operator']);
    startOperatorAlertSources(storage, config);
    try {
      markNodeKeySpent();
      markNodeKeySpent();
      await expect.poll(async () => (await notices(`olga@${NODE}`)).map(n => n.type), { timeout: 3000 }).toEqual(['ai_key_spent']);
    } finally { stopOperatorAlertSources(); }
  });
});

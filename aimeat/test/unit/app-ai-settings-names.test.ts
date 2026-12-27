/**
 * @file test/unit/app-ai-settings-names.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The people's AI settings that name an app, over a real SQLite storage, through the step
 *   `AI settings` of the whole-app delete (services/app/delete-sweep.ts) and of the move to another
 *   owner (services/app/transfer/internal/steps.ts). The next app published under a deleted app's address gets
 *   nothing the owner set for the deleted one, and after a move each person's setting names the app at
 *   its new address (security review portion 38, coherence C2).
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-ai-settings-names.test.ts
 * @version-history
 *   2026-12-24 — The former owner's model list and generation-rule exceptions follow the app at a move.
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { APP_SWEEP_STEPS } from '../../src/services/app/delete-sweep.js';
import { TRANSFER_STEPS, type MoveCtx } from '../../src/services/app/transfer/internal/steps.js';
import { ROLES_KEY } from '../../src/services/ai/roles.js';
import { POLICY_KEY } from '../../src/services/ai/policy-store.js';
import { GEN_RULES_KEY, readOwnerGenRulesRecord } from '../../src/services/ai-provenance/arrival-rules.js';

const NODE = 'names-node';
const config = { nodeId: NODE } as AimeatConfig;
const ghii = (name: string) => `${name}@${NODE}`;
const APP = 'alice/shop.html';
const OTHER = 'alice/other.html';
const OLD = '2026-01-01T00:00:00.000Z';
let storage: Storage;

const put = (owner: string, key: string, value: unknown) => storage.setMemory({
  key, ownerGaii: ghii(owner), value, visibility: 'private', tags: ['ai'], ttlHours: null, version: 1, createdAt: OLD, updatedAt: OLD,
});
const read = async <T>(owner: string, key: string) => (await storage.getMemory(ghii(owner), key))?.value as T;

/** Everything one person can set for the two apps, plus an entry for an agent that names no app. */
async function setAll(owner: string): Promise<void> {
  await put(owner, ROLES_KEY, { bindings: { [`${APP}#writer`]: { model: 'm1' }, [`${OTHER}#writer`]: { model: 'm2' } } });
  await put(owner, 'openrouter.settings', { daily_budget_usd: 1, app_quotas: { [APP]: { daily_usd: 1 }, [OTHER]: { daily_usd: 2 } }, app_allowlist: [APP, OTHER] });
  await put(owner, POLICY_KEY, { version: 1, mode: 'on', allow: ['openai:*'], apps: { [APP]: { allow: ['openai:a'] }, [OTHER]: { allow: ['openai:b'] } }, agents: { helper: { allow: ['openai:c'] } }, updatedAt: OLD });
  await put(owner, GEN_RULES_KEY, {
    rules: { 'people-artistic': true },
    exceptions: [
      { rule: 'people-artistic', app: APP, reason: 'the pictures are print proofs' },
      { rule: 'people-artistic', app: OTHER, reason: 'the pictures are print proofs' },
      { rule: 'people-artistic', agent: 'helper', reason: 'it makes test pictures' },
    ],
    updatedAt: OLD,
  });
}

interface Policy { apps: Record<string, unknown>; agents: Record<string, unknown>; updatedAt: string; allow: string[] }
interface Rules { rules: Record<string, boolean>; exceptions: { app?: string; agent?: string; reason: string }[] }
interface Settings { app_quotas: Record<string, unknown>; app_allowlist: string[]; daily_budget_usd: number }
const appsOf = (r: Rules) => r.exceptions.map(e => e.app ?? `agent:${e.agent}`);

async function deleteStep(): Promise<void> {
  await APP_SWEEP_STEPS.find(s => s.name === 'AI settings')!.run({
    storage, config, t: { ownerName: 'alice', ownerGhii: ghii('alice'), filename: 'shop.html', buckets: [ghii('alice')] },
    appId: APP, nodeId: NODE, remaining: [], stableId: null,
  });
}
async function moveStep(): Promise<void> {
  await TRANSFER_STEPS.find(s => s.name === 'AI settings')!.run({
    storage, config, from: { ownerGhii: ghii('alice'), ownerName: 'alice' }, to: { ownerGhii: ghii('bob'), ownerName: 'bob' },
    filename: 'shop.html', stableId: 'app_x', choices: { domains: 'remove', opening: 'end', formerOwner: 'none' }, by: 'x', nodeId: NODE,
    fromRef: APP, toRef: 'bob/shop.html', remaining: [],
  } as MoveCtx);
}

beforeAll(async () => { storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }); }, 60_000);
afterAll(async () => { await (storage as unknown as { close?: () => void | Promise<void> }).close?.(); });
beforeEach(async () => { for (const p of ['alice', 'bob', 'carol']) await setAll(p); });

describe('the app is deleted', () => {
  it('ATTACK: the next app of the address gets no exception from a generation rule', async () => {
    await deleteStep();
    for (const p of ['alice', 'carol']) expect(appsOf(await read<Rules>(p, GEN_RULES_KEY))).toEqual([OTHER, 'agent:helper']);
    expect((await readOwnerGenRulesRecord(storage, ghii('alice'))).exceptions.map(e => e.app)).toEqual([OTHER, undefined]);
  });

  it('ATTACK: the next app of the address gets no model list, and a page that read the old policy cannot put it back', async () => {
    await deleteStep();
    for (const p of ['alice', 'carol']) {
      const policy = await read<Policy>(p, POLICY_KEY);
      expect(Object.keys(policy.apps)).toEqual([OTHER]);
      expect(policy.updatedAt).not.toBe(OLD);
    }
  });

  it('KEPT: the budget and the allow list lose the app, and the owner\'s own role binding stays', async () => {
    await put('alice', 'openrouter.settings', { daily_budget_usd: 1, app_quotas: { 'shop.html': { daily_usd: 1 }, [OTHER]: { daily_usd: 2 } }, app_allowlist: ['shop.html', APP, OTHER] });
    await deleteStep();
    for (const p of ['alice', 'carol']) {
      const s = await read<Settings>(p, 'openrouter.settings');
      expect(s).toEqual({ daily_budget_usd: 1, app_quotas: { [OTHER]: { daily_usd: 2 } }, app_allowlist: [OTHER] });
    }
    expect(Object.keys((await read<{ bindings: object }>('alice', ROLES_KEY)).bindings)).toEqual([`${APP}#writer`, `${OTHER}#writer`]);
    expect(Object.keys((await read<{ bindings: object }>('carol', ROLES_KEY)).bindings)).toEqual([`${OTHER}#writer`]);
  });

  it('KEPT: what names another app or an agent stays, and a record that names neither app is not written', async () => {
    await put('carol', POLICY_KEY, { version: 1, mode: 'on', allow: ['openai:*'], apps: { [OTHER]: { allow: ['openai:b'] } }, agents: {}, updatedAt: OLD });
    const before = (await storage.getMemory(ghii('carol'), POLICY_KEY))!.version;
    await deleteStep();
    const policy = await read<Policy>('alice', POLICY_KEY);
    expect(policy.agents).toEqual({ helper: { allow: ['openai:c'] } });
    expect(policy.allow).toEqual(['openai:*']);
    expect((await read<Rules>('alice', GEN_RULES_KEY)).rules).toEqual({ 'people-artistic': true });
    expect((await storage.getMemory(ghii('carol'), POLICY_KEY))?.version).toBe(before);
  });
});

describe('the app moves to another owner', () => {
  it('ATTACK: each other person\'s model list and exception name the app at its new address', async () => {
    await moveStep();
    for (const p of ['bob', 'carol']) {
      expect(await read<Policy>(p, POLICY_KEY)).toMatchObject({ apps: { 'bob/shop.html': { allow: ['openai:a'] }, [OTHER]: { allow: ['openai:b'] } } });
      expect(Object.keys((await read<Policy>(p, POLICY_KEY)).apps)).toHaveLength(2);
      expect(appsOf(await read<Rules>(p, GEN_RULES_KEY))).toEqual(['bob/shop.html', OTHER, 'agent:helper']);
    }
  });

  it('ATTACK: the former owner\'s model list and exceptions still hold for the app they gave away, a bare filename included', async () => {
    const rules = { rules: { 'people-artistic': true }, exceptions: [{ rule: 'people-artistic', app: 'shop.html', reason: 'the pictures are print proofs' }], updatedAt: OLD };
    await put('alice', GEN_RULES_KEY, rules);
    await put('carol', GEN_RULES_KEY, rules);
    await moveStep();
    expect(await read<Policy>('alice', POLICY_KEY)).toMatchObject({ apps: { 'bob/shop.html': { allow: ['openai:a'] }, [OTHER]: { allow: ['openai:b'] } } });
    expect(appsOf(await read<Rules>('alice', GEN_RULES_KEY))).toEqual(['bob/shop.html']);
    // A bare filename in another person's record is that person's own app.
    expect(appsOf(await read<Rules>('carol', GEN_RULES_KEY))).toEqual(['shop.html']);
  });

  it('KEPT: bindings, budgets and allow lists follow the app, and the former owner\'s own of these stay', async () => {
    await moveStep();
    const s = await read<Settings>('carol', 'openrouter.settings');
    expect(s.app_quotas).toEqual({ 'bob/shop.html': { daily_usd: 1 }, [OTHER]: { daily_usd: 2 } });
    expect(s.app_allowlist).toEqual(['bob/shop.html', OTHER]);
    expect((await read<{ bindings: object }>('carol', ROLES_KEY)).bindings).toEqual({ 'bob/shop.html#writer': { model: 'm1' }, [`${OTHER}#writer`]: { model: 'm2' } });
    expect((await read<Settings>('alice', 'openrouter.settings')).app_allowlist).toEqual([APP, OTHER]);
    expect(Object.keys((await read<Settings>('alice', 'openrouter.settings')).app_quotas)).toEqual([APP, OTHER]);
    expect(Object.keys((await read<{ bindings: object }>('alice', ROLES_KEY)).bindings)).toEqual([`${APP}#writer`, `${OTHER}#writer`]);
  });
});

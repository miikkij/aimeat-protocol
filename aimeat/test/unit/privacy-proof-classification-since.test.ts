/**
 * @file test/unit/privacy-proof-classification-since.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A privacy proof counts the calls that carried confidential content, and the node gives a
 *   call that count's rank only while the classification of content is on. So the facts say since when it
 *   has been on without a break, as far as the node's records show, and the document says so when that is
 *   later than the first day its figures cover. The switch of the account and the switch of the node both
 *   count. A stored level from before the time was kept reads as on since the last change of it, never as
 *   always on, and a proof signed before the field existed reads as it did (security review portion 72,
 *   F-03084b4f5b).
 * @usage cd aimeat && pnpm exec vitest run test/unit/privacy-proof-classification-since.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { LabelActor } from '../../src/services/classification/labels.js';
import { reviewPolicy, writePolicy } from '../../src/services/classification/policy-admin.js';
import { OWNER_POLICY_KEY } from '../../src/services/classification/policy.js';
import { ownerFacts, type PrivacyFacts } from '../../src/services/privacy-proof/facts.js';
import { proofDocument } from '../../src/services/privacy-proof/words.js';

const N = 'test-node';
const ALICE = `alice@${N}`;
const person: LabelActor = { principal: ALICE, ownerGhii: ALICE, ownerName: 'alice', kind: 'human', roles: ['owner'] };
const agent: LabelActor = { principal: `claude#${ALICE}`, ownerGhii: ALICE, ownerName: 'alice', kind: 'ai', roles: ['agent'] };
/** Noon UTC, `d` days ago. */
const ago = (d: number): string => `${new Date(Date.now() - d * 86_400_000).toISOString().slice(0, 10)}T12:00:00.000Z`;
const dayAgo = (d: number): string => ago(d).slice(0, 10);

let storage: SqliteStorage;
beforeEach(async () => {
  storage = new SqliteStorage(':memory:');
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: ago(300) } as never);
  await storage.createGHII({ ghii: ALICE, username: 'alice', nodeId: N, ownerName: 'alice', displayName: 'alice', verificationLevel: 0, totpEnabled: false, createdAt: ago(300), updatedAt: ago(300) } as never);
});
afterEach(() => storage.close());

const configOf = (classificationMode: AimeatConfig['classificationMode']): AimeatConfig => ({ ...loadConfig().config, nodeId: N, baseUrl: 'https://node.example', classificationMode });
const setPolicy = (enabled: boolean, d: number, extra: Record<string, unknown> = {}) =>
  writePolicy({ storage, config: { classificationMode: 'owner', nodeId: N }, now: () => ago(d) }, person, 'owner', null, { enabled, ...extra });
const nodeSwitch = (from: string, to: string, d: number) => storage.addClassificationAudit([{
  id: randomUUID(), minute: ago(d), scope: `system@${N}`, ownerGaii: null, kind: 'memory', key: 'classification.mode', label: to,
  reader: `dave@${N}`, readerKind: 'human', action: 'changed', purpose: `${from} → ${to}`, count: 1, firstAt: ago(d), lastAt: ago(d),
}]);
const facts = (mode: AimeatConfig['classificationMode'], from = 20, to = 1) => ownerFacts({ storage, config: configOf(mode) }, ALICE, { from: dayAgo(from), to: dayAgo(to) });
const since = async (mode: AimeatConfig['classificationMode']) => (await facts(mode)).calls.classification_since;
const conf = (f: PrivacyFacts, locale: 'en' | 'fi' | 'es' = 'en') => proofDocument(f, { locale }).sections.find(s => s.id === 'confidential')!.lines;

describe('since when the classification of an account has been on without a break', () => {
  it('a proof of a period in which it was off for some days says from which day the count can be trusted', async () => {
    await setPolicy(true, 40);
    await setPolicy(false, 12);
    await setPolicy(true, 5);
    const f = await facts('owner');
    expect(f.calls.classification_on).toBe(true);
    expect(f.calls.classification_since).toBe(ago(5));
    expect(conf(f)[1]).toMatch(/^The server can show that the classification of content has been on .* only since /);
    expect(conf(f, 'fi')[1]).toMatch(/yhtäjaksoisesti päällä vasta \S+ alkaen/);
    expect(conf(f, 'es')[1]).toMatch(/ha estado activada sin interrupción/);
    for (const l of ['en', 'fi', 'es'] as const) expect(conf(f, l).join(' ')).not.toContain('{');
  });

  it('a change that leaves it on keeps the day, and a proof of days after it says nothing more', async () => {
    await setPolicy(true, 40);
    await setPolicy(true, 5, { defaultLabel: 'luottamuksellinen' });
    const f = await facts('owner');
    expect(f.calls.classification_since).toBe(ago(40));
    expect(conf(f)).toHaveLength(2);
  });

  it("an agent's waiting proposal, its rejection and its acceptance follow the switch they leave", async () => {
    await setPolicy(true, 40);
    const deps = (d: number) => ({ storage, config: { classificationMode: 'owner' as const, nodeId: N }, now: () => ago(d) });
    const ask = async (d: number) => expect(await writePolicy(deps(d), agent, 'owner', null, { enabled: false })).toMatchObject({ applied: false });
    await ask(10);
    await reviewPolicy(deps(9), person, 'owner', null, 'reject');
    expect(await since('owner')).toBe(ago(40));
    await ask(8);
    await reviewPolicy(deps(7), person, 'owner', null, 'accept');
    expect((await facts('owner')).calls).toMatchObject({ classification_on: false, classification_since: null });
  });

  it('a level stored before the time was kept is on since its last change, not since always', async () => {
    const stored = (value: unknown) => storage.setMemory({ key: OWNER_POLICY_KEY, ownerGaii: ALICE, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: ago(60), updatedAt: ago(3) });
    await stored({ policy: { enabled: true }, proposal: null, history: [
      { at: ago(60), by: ALICE, source: 'human', action: 'set' },
      { at: ago(6), by: ALICE, source: 'human', action: 'set' },
      { at: ago(3), by: agent.principal, source: 'ai', action: 'propose' },
    ] });
    expect(await since('owner')).toBe(ago(6));
    await stored({ enabled: true });
    expect(await since('owner')).toBe(ago(3));
  });

  it("the node's switch counts: a day it was off ends what the account's own switch says", async () => {
    await setPolicy(true, 40);
    await nodeSwitch('owner', 'off', 9);
    await nodeSwitch('off', 'owner', 8);
    expect(await since('owner')).toBe(ago(8));
  });

  it('a node set from owner to all keeps the days the account had it on before', async () => {
    await nodeSwitch('owner', 'all', 8);
    // The account never turned its own on, so before that day it was off.
    expect(await since('all')).toBe(ago(8));
    await setPolicy(true, 30);
    expect(await since('all')).toBe(ago(30));
  });

  it('a node that has classified everything with no recorded change says nothing more', async () => {
    const f = await facts('all');
    expect(f.calls).toMatchObject({ classification_on: true, classification_since: null });
    expect(conf(f)).toHaveLength(2);
  });

  it('switched off, the document says that and not a day it began', async () => {
    const f = await facts('off');
    expect(f.calls).toMatchObject({ classification_on: false, classification_since: null });
    expect(conf(f)[1]).toMatch(/was switched off for this account/);
  });

  it('a proof signed before the field existed reads as it did', async () => {
    const f = await facts('all');
    const calls = { ...f.calls };
    delete calls.classification_since;
    expect(conf({ ...f, calls })).toHaveLength(2);
  });
});

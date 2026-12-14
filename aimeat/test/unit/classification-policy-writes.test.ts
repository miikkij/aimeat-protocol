/**
 * @file test/unit/classification-policy-writes.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two rules of a policy change (services/classification/levels.ts, policy-admin.ts)
 *   against SqliteStorage(':memory:'):
 *   - F-3f94b0fa0c: giving a rule that applied everywhere a scope narrows it, so an AI's change that
 *     does it waits for the person; dropping a scope widens and applies at once; a person's change
 *     applies at once as before.
 *   - F-1bcbdaf136: a level is written on the version it was read at, so an AI's proposal written
 *     from an older read keeps the person's change that landed in between.
 * @usage cd aimeat && pnpm exec vitest run test/unit/classification-policy-writes.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial (secaudit 2026-12, F-3f94b0fa0c, F-1bcbdaf136).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { LabelActor } from '../../src/services/classification/labels.js';
import { readPolicy, writePolicy } from '../../src/services/classification/policy-admin.js';
import { loosenings, mergePolicy, validateLayer, PolicyError } from '../../src/services/classification/levels.js';
import { defaultPolicy } from '../../src/services/classification/defaults.js';
import { OWNER_POLICY_KEY } from '../../src/services/classification/policy.js';

const N = 'test-node';
const ALICE = `alice@${N}`;
const all = { classificationMode: 'all' as const, nodeId: N };
const person: LabelActor = { principal: ALICE, ownerGhii: ALICE, ownerName: 'alice', kind: 'human', roles: ['owner'] };
const agent: LabelActor = { principal: `claude#${ALICE}`, ownerGhii: ALICE, ownerName: 'alice', kind: 'ai', roles: ['agent'] };
const RULE = { id: 'iban-own', name: 'IBAN', kind: 'keyword' as const, pattern: 'IBAN', flags: '', minLabel: 'luottamuksellinen', enabled: true };

describe('a rule narrowed from everywhere to a scope is a loosening (F-3f94b0fa0c)', () => {
  let storage: SqliteStorage;
  const deps = () => ({ storage, config: all });
  beforeEach(() => { storage = new SqliteStorage(':memory:'); });
  afterEach(() => storage.close());

  it('loosenings() names it, and not the widening back', () => {
    const node = defaultPolicy();
    const everywhere = mergePolicy(node, validateLayer(node, { rules: [RULE] }));
    const scoped = mergePolicy(node, validateLayer(node, { rules: [{ ...RULE, appliesTo: { keyPrefix: 'zzz.' } }] }));
    expect(loosenings(everywhere, scoped).join(' ')).toMatch(/rule iban-own cannot be narrowed/);
    expect(loosenings(scoped, everywhere)).toEqual([]);
  });

  it("an AI's narrowing waits for the person; the stored rule still applies everywhere", async () => {
    await writePolicy(deps(), person, 'owner', null, { rules: [RULE] });
    const out = await writePolicy(deps(), agent, 'owner', null, { rules: [{ ...RULE, appliesTo: { keyPrefix: 'zzz.' } }] });
    expect(out).toMatchObject({ applied: false, pending: 'PERSON_APPROVES' });
    const view = await readPolicy(deps(), person, 'owner');
    expect(view.effective.rules.find(r => r.id === RULE.id)?.appliesTo ?? null).toBeNull();
    expect(view.proposal?.loosens.join(' ')).toMatch(/narrowed/);
  });

  it("a person's narrowing applies at once, and an AI widening a scoped rule applies at once", async () => {
    const scoped = { ...RULE, appliesTo: { keyPrefix: 'notes.' } };
    expect(await writePolicy(deps(), person, 'owner', null, { rules: [scoped] })).toMatchObject({ applied: true });
    expect(await writePolicy(deps(), agent, 'owner', null, { rules: [RULE] })).toMatchObject({ applied: true });
    const view = await readPolicy(deps(), person, 'owner');
    expect(view.effective.rules.find(r => r.id === RULE.id)?.appliesTo ?? null).toBeNull();
  });

  it("a layer cannot narrow a node rule that applies everywhere", () => {
    const node = { ...defaultPolicy(), rules: [RULE] };
    expect(() => validateLayer(node, { rules: [{ ...RULE, appliesTo: { kinds: ['board'] } }] })).toThrow(PolicyError);
  });
});

describe('a policy level is written on the version it was read at (F-1bcbdaf136)', () => {
  let storage: SqliteStorage;
  const deps = () => ({ storage, config: all });
  beforeEach(() => { storage = new SqliteStorage(':memory:'); });
  afterEach(() => storage.close());

  it("an AI's proposal written from an older read keeps the person's change made in between", async () => {
    await writePolicy(deps(), person, 'owner', null, { enabled: true });
    // The person's tightening lands right after the AI's write has read the level.
    const read = storage.getMemory.bind(storage);
    let raced = false;
    storage.getMemory = (async (owner: string, key: string) => {
      const rec = await read(owner, key);
      if (!raced && key === OWNER_POLICY_KEY) {
        raced = true;
        await writePolicy(deps(), person, 'owner', null, { enabled: true, labels: [{ id: 'johto', rank: 40, name: { en: 'Management' } }] });
      }
      return rec;
    }) as typeof storage.getMemory;
    // The AI turns classification off for alice: a loosening, so it waits as a proposal.
    const out = await writePolicy(deps(), agent, 'owner', null, { enabled: false });
    storage.getMemory = read as typeof storage.getMemory;
    expect(out).toMatchObject({ applied: false, pending: 'PERSON_APPROVES' });
    const view = await readPolicy(deps(), person, 'owner');
    expect((view.stored as { labels?: Array<{ id: string }> } | null)?.labels?.map(l => l.id)).toEqual(['johto']);
    expect(view.proposal).not.toBeNull();
  });

  it('one write after another keeps both, as before', async () => {
    await writePolicy(deps(), person, 'owner', null, { enabled: true });
    await writePolicy(deps(), person, 'owner', null, { enabled: true, labels: [{ id: 'johto', rank: 40, name: { en: 'Management' } }] });
    const view = await readPolicy(deps(), person, 'owner');
    expect(view.history.filter(h => h.action === 'set')).toHaveLength(2);
    expect((view.stored as { labels?: Array<{ id: string }> } | null)?.labels?.map(l => l.id)).toEqual(['johto']);
  });
});

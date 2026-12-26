/**
 * @file test/unit/classification-decide-reach.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an agent holding classification:decide decides on (services/classification/internal/decides-on.ts):
 *   content it may read. A record private to its owner, content above the clearance the owner set on it,
 *   and the policy that clearance is read from stay with the owner, and no app makes an audience exception.
 * @structure one suite on an in-memory SQLite storage
 * @usage pnpm exec vitest run test/unit/classification-decide-reach.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (security review, item 50.5d; every refusal seen red without the check).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
vi.mock('../../src/services/decide/service.js', () => ({ decideForOwner: () => Promise.reject(new Error('no AI')) }));
vi.mock('../../src/services/ai/completion.js', () => ({ completeForOwner: () => Promise.reject(new Error('no AI')) }));
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { AgentRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { labelActorOf, memoryTarget, setLabel, reviewLabel } from '../../src/services/classification/labels.js';
import { makeException, removeException } from '../../src/services/classification/exception-admin.js';
import { readerFor } from '../../src/services/classification/reader.js';
import { readPolicy, reviewPolicy, writePolicy } from '../../src/services/classification/policy-admin.js';

const N = 'test-node';
const ALICE = `alice@${N}`;
const AGENT = `claude#${ALICE}`;
const stamp = '2026-10-22T10:00:00.000Z';
const alice = labelActorOf({ sub: 'alice', owner: 'alice', roles: ['owner'] }, N);
const authOf = (scopes: string[]) => ({ sub: AGENT, owner: 'alice', roles: ['agent'], scopes });
const decider = labelActorOf(authOf(['memory:read', 'memory:write', 'classification:decide']), N);
const code = async (p: Promise<unknown>) => { try { await p; return 'APPLIED'; } catch (e) { return (e as { code: string }).code; } };

describe('an agent holding classification:decide decides on what it may read', () => {
  let storage: SqliteStorage;
  const config: AimeatConfig = { ...loadConfig().config, nodeId: N, classificationMode: 'all', consentEnabled: true };
  const deps = () => ({ storage, config });
  const T = memoryTarget(ALICE, 'p.secret');
  const put = (visibility: string) => storage.setMemory({ key: 'p.secret', ownerGaii: ALICE, value: 'x', visibility, tags: [], ttlHours: null, version: 1, createdAt: stamp, updatedAt: stamp } as never);
  beforeEach(async () => {
    storage = new SqliteStorage(':memory:');
    await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: stamp });
    await storage.createAgent({ name: 'claude', owner: 'alice', gaii: AGENT, capabilities: [], publicKey: 'k', trustScore: 0, morselBalance: 0, createdAt: stamp, lastSeen: stamp } as AgentRecord);
  });
  afterEach(() => storage.close());

  it('does not accept its own suggestion on a record private to its owner', async () => {
    await put('private');
    await setLabel(deps(), alice, T, { label: 'erittain-luottamuksellinen' });
    const s = await setLabel(deps(), decider, T, { label: 'julkinen', justification: 'because' });
    expect(s).toMatchObject({ applied: false, pending: 'PERSON_REVIEWS' });
    expect(await code(reviewLabel(deps(), decider, T, { decision: 'accept' }))).toBe('READ_AS_OWNER_REQUIRED');
    expect((await storage.getContentLabel(T))?.label).toBe('erittain-luottamuksellinen');
  });
  it('makes no exception for such a record, and an absent one gets the same answer', async () => {
    await put('private');
    await setLabel(deps(), alice, T, { label: 'erittain-luottamuksellinen' });
    for (const key of ['p.secret', 'p.absent']) {
      expect(await code(makeException(deps(), decider, { key, action: 'audience', reason: 'r' }))).toBe('READ_AS_OWNER_REQUIRED');
    }
  });
  it('withdraws no exception of the owner on such a record', async () => {
    await put('private');
    await setLabel(deps(), alice, T, { label: 'erittain-luottamuksellinen' });
    const e = await makeException(deps(), alice, { key: 'p.secret', action: 'leave', reason: 'r' });
    expect(await code(removeException(deps(), decider, e.id))).toBe('NOT_FOUND');
  });
  it('does not lower the label of content above its own clearance, nor make an exception for it', async () => {
    await put('owner');
    await storage.updateAgent(AGENT, { clearance: 'sisainen' });
    await setLabel(deps(), alice, T, { label: 'erittain-luottamuksellinen' });
    const sees = async () => (await readerFor(deps(), authOf(decider.scopes!) as never).show([1], () => T)).length;
    expect(await sees()).toBe(0);
    expect(await setLabel(deps(), decider, T, { label: 'sisainen', justification: 'I want to read it' })).toMatchObject({ applied: false });
    expect(await code(reviewLabel(deps(), decider, T, { decision: 'accept' }))).toBe('CLEARANCE_LIMIT');
    expect(await code(makeException(deps(), decider, { key: 'p.secret', action: 'leave', reason: 'r' }))).toBe('CLEARANCE_LIMIT');
    expect(await sees()).toBe(0);
  });
  it('loosens no policy while its owner limits what it reads, and does once the limit is gone', async () => {
    await writePolicy(deps(), alice, 'owner', null, { enabled: true });
    await storage.updateAgent(AGENT, { clearance: 'sisainen' });
    expect(await writePolicy(deps(), decider, 'owner', null, { enabled: false })).toMatchObject({ applied: false, pending: 'PERSON_APPROVES' });
    expect(await code(reviewPolicy(deps(), decider, 'owner', null, 'accept'))).toBe('CLEARANCE_LIMIT');
    expect((await readPolicy(deps(), alice, 'owner')).stored).toMatchObject({ enabled: true });
    await storage.updateAgent(AGENT, { clearance: null });
    expect(await reviewPolicy(deps(), decider, 'owner', null, 'accept')).toMatchObject({ applied: true });
  });
  it('decides alone on a record it reads: with memory:read-as-owner a private one too, and under its clearance', async () => {
    await put('private');
    await storage.updateAgent(AGENT, { clearance: 'erittain-luottamuksellinen' });
    await setLabel(deps(), alice, T, { label: 'erittain-luottamuksellinen' });
    const reads = labelActorOf(authOf(['memory:read', 'memory:write', 'memory:read-as-owner', 'classification:decide']), N);
    expect(await setLabel(deps(), reads, T, { label: 'sisainen', justification: 'Published.' })).toMatchObject({ applied: true, label: 'sisainen' });
    expect(await code(makeException(deps(), reads, { key: 'p.secret', action: 'audience', reason: 'r' }))).toBe('APPLIED');
  });
  it('an ecosystem app holding the word makes no audience exception', async () => {
    await put('private');
    await setLabel(deps(), alice, T, { label: 'erittain-luottamuksellinen' });
    const eco = labelActorOf({ sub: `eco:drum#${ALICE}`, owner: 'alice', roles: ['ecosystem'], scopes: ['memory:read', 'memory:write', 'classification:decide'] }, N);
    expect(await code(makeException(deps(), eco, { key: 'p.secret', action: 'audience', reason: 'r' }))).toBe('PERSON_REQUIRED');
  });
});

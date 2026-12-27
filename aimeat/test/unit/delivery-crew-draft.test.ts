/**
 * @file test/unit/delivery-crew-draft.test.ts
 * @description The node takes the notify tool out of an agent's live crew definition for a schedule it
 *   delivers itself (services/crews/delivery-crew.ts), on real storage: the owner's unpublished draft stays,
 *   and a definition published at the same moment is not replaced by the one that was read before it.
 * @usage cd aimeat && AIMEAT_VITEST_NO_LOCK=1 node node_modules/vitest/vitest.mjs run test/unit/delivery-crew-draft.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — security review portion 62 (F-b530e6f83d).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, AgentRecord } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { loadConfig } from '../../src/config.js';
import { crewKeysFor, publishCrewDef, readCrewRevision, readCrewState, saveCrewDraft } from '../../src/services/crews/def-store.js';
import { dropNotifyForDelivery } from '../../src/services/crews/delivery-crew.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { standingAccount } from '../helpers/standing-account.js';

const NODE = 'node-test';
const GHII = `alice@${NODE}`;
const config: AimeatConfig = { ...loadConfig().config, nodeId: NODE };
const me = { principal: GHII, scopes: ['*'], roles: ['owner'], pipeline: 'test' };
const doc = (goal: string, tools = ['notify', 'search']) => ({ schema: 'aimeat.crew/v1', agents: [{ name: 'worker', role: 'Worker', goal, tools }], tasks: [] });
let storage: Storage;
let agent: AgentRecord;
const live = async () => (await readCrewState(storage, agent)).published!;
const member = (d: Record<string, unknown>) => (d.agents as Array<{ goal: string; tools: string[] }>)[0]!;

/** The storage, with `meanwhile` run once just before the first write that `at` names. */
function racing(at: (key: string) => boolean, meanwhile: () => Promise<unknown>): Storage {
  let done = false;
  return new Proxy(storage, { get: (t, p) => {
    const f = (t as never as Record<string | symbol, unknown>)[p];
    if (typeof f !== 'function') return f;
    if (!['setMemory', 'setMemoryIfVersion', 'createMemoryIfAbsent'].includes(String(p))) return f.bind(t);
    return async (r: { key: string }, ...rest: unknown[]) => {
      if (!done && at(r.key)) { done = true; await meanwhile(); }
      return (f as (...a: unknown[]) => unknown).call(t, r, ...rest);
    };
  } }) as Storage;
}

beforeEach(async () => {
  setThisNodeId(NODE);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  await standingAccount(storage, 'alice');
  await storage.createAgent({ name: 'bot', owner: 'alice', gaii: `bot#${GHII}`, publicKey: 'pk', trustScore: 0, morselBalance: 0, capabilities: [], defaultScopes: [], createdAt: '2026-10-01T00:00:00.000Z', lastSeen: '2026-10-01T00:00:00.000Z' } as never);
  agent = (await storage.getAgent(`bot#${GHII}`))!;
  expect(await publishCrewDef({ storage, config }, me, agent, doc('first'))).toMatchObject({ ok: true, revision: 1 });
});

describe('notify taken out of the live definition', () => {
  it('publishes a revision without it and keeps the owner\'s draft', async () => {
    await saveCrewDraft({ storage, config }, me, agent, doc('half written'));
    expect(await dropNotifyForDelivery({ storage, config }, agent, GHII)).toBe(true);
    const state = await readCrewState(storage, agent);
    expect(state.published).toMatchObject({ revision: 2 });
    expect(member(state.published!.doc).tools).toEqual(['search']);
    expect(member(state.draft!.doc)).toMatchObject({ goal: 'half written', tools: ['notify', 'search'] });
  });

  it('is done to the definition the owner published meanwhile, not to the one read before it', async () => {
    const { base } = crewKeysFor('bot');
    for (const [at, goal] of [[(k: string) => k === `${base}.version.2`, 'before the history copy'], [(k: string) => k === base, 'before the live record']] as const) {
      storage = new SqliteStorage(':memory:') as unknown as Storage;
      await standingAccount(storage, 'alice');
      await storage.createAgent(agent);
      await publishCrewDef({ storage, config }, me, agent, doc('first'));
      const raced = racing(at, () => publishCrewDef({ storage, config }, me, agent, doc(goal)));
      expect(await dropNotifyForDelivery({ storage: raced, config }, agent, GHII)).toBe(true);
      expect(member((await live()).doc), goal).toMatchObject({ goal, tools: ['search'] });
      // Every revision in the history was live once: none carries the older text without notify.
      for (const { revision } of (await readCrewState(storage, agent)).versions) {
        expect(member((await readCrewRevision(storage, agent, revision))!.doc)).not.toMatchObject({ goal: 'first', tools: ['search'] });
      }
    }
  });

  it('a publish that already dropped notify is left as it is', async () => {
    const raced = racing(k => k === crewKeysFor('bot').base, () => publishCrewDef({ storage, config }, me, agent, doc('new', ['search'])));
    expect(await dropNotifyForDelivery({ storage: raced, config }, agent, GHII)).toBe(false);
    expect(await live()).toMatchObject({ publishedBy: GHII });
    expect(member((await live()).doc)).toMatchObject({ goal: 'new', tools: ['search'] });
  });

  it('USE KEPT: the owner\'s own publish still ends the draft', async () => {
    await saveCrewDraft({ storage, config }, me, agent, doc('ready'));
    expect(await publishCrewDef({ storage, config }, me, agent, doc('ready'))).toMatchObject({ ok: true, revision: 2 });
    expect((await readCrewState(storage, agent)).draft).toBeNull();
  });
});

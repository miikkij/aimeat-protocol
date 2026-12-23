/**
 * @file test/unit/ai-standing-sync.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description "Allow always" (services/ai-standing/settings.ts) on the real SQLite store: a word that
 *   is off is off every agent that got it from the setting (security review portion 38).
 *   DENIAL: the operator's switch takes a class of words off the agents at the change and at the next
 *   start; two saves at once, and a save during an approval, leave no agent with a word the setting no
 *   longer names; an agent whose list could not be written is named in the answer.
 *   KEPT: switching the class on again gives the words back; a word the owner ticked on an agent's own
 *   page stays, and one the owner took off there stays off; the owner takes a word out while the class
 *   is off.
 * @usage pnpm exec vitest run test/unit/ai-standing-sync.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 38, F-d6e7f90c41, F-0af5f535dd).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { readStanding, setStandingWords, withStandingWords } from '../../src/services/ai-standing/settings.js';
import { applyConfigChanges } from '../../src/services/config/apply.js';
import { runOnceOnlyKeepSteps } from '../../src/server-bootstrap/once-only-keep-steps.js';

const NODE = 'node-test';
const ALICE = `alice@${NODE}`;
const SCOUT = `scout#${ALICE}`;
const PAINTER = `painter#${ALICE}`;
const MONEY = 'commerce:psp';
const PUBLISH = 'publish:public';

let storage: Storage;
let config: AimeatConfig;

async function agent(name: string, defaultScopes: string[]): Promise<void> {
  const at = new Date().toISOString();
  await storage.createAgent({
    name, owner: 'alice', gaii: `${name}#${ALICE}`, publicKey: `pk-${name}`, trustScore: 50, morselBalance: 0,
    capabilities: [], defaultScopes, createdAt: at, lastSeen: at, registeredBy: 'alice',
  } as never);
}
const scopesOf = async (gaii: string): Promise<string[]> => (await storage.getAgent(gaii))?.defaultScopes ?? [];
const save = (words: string[]) => setStandingWords({ storage, config }, ALICE, words, ALICE);
/** The operator saves a setting on the Config page. */
const operatorSets = async (path: string, value: unknown): Promise<void> => {
  const r = await applyConfigChanges({ config, storage }, [{ path, value }]);
  expect(r.errors).toEqual([]);
};
/** What a start runs (server-bootstrap/once-only-keep-steps.ts). */
const nodeStarts = (): Promise<unknown> => runOnceOnlyKeepSteps(storage, config);
const rewrite = async (gaii: string, next: string[]): Promise<void> => { expect(await storage.setAgentScopesIf(gaii, await scopesOf(gaii), next)).toBe(true); };

beforeEach(async () => {
  setThisNodeId(NODE);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test', standingEnabled: true, standingMoney: true, standingDelete: false, maxAgentScopes: ['*'] } as AimeatConfig;
  const at = new Date().toISOString();
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk-alice', roles: ['owner'], createdAt: at } as never);
  await storage.createGHII({ username: 'alice', nodeId: NODE, ghii: ALICE, displayName: 'alice', ownerName: 'alice', verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at } as never);
  await agent('scout', ['memory:read']);
  await agent('painter', ['memory:read', MONEY]);
});
afterEach(() => { vi.restoreAllMocks(); });

describe('F-d6e7f90c41: the operator\'s switch reaches the agents', () => {
  it('DENIAL: a class switched off leaves the agents that got its words from the setting, and only those', async () => {
    await save([MONEY, PUBLISH]);
    expect(await scopesOf(SCOUT)).toEqual(['memory:read', MONEY, PUBLISH]);
    await operatorSets('scopes.standing_money', false);
    expect(await scopesOf(SCOUT)).toEqual(['memory:read', PUBLISH]);
    // painter was given the word by hand before the setting reached it.
    expect(await scopesOf(PAINTER)).toEqual(['memory:read', MONEY, PUBLISH]);
  });

  it('DENIAL: a class switched off while the node was stopped leaves them at the next start', async () => {
    await save([MONEY]);
    config.standingMoney = false;
    // A start runs other keep steps too, which give words of their own: only this word is asked about.
    await nodeStarts();
    expect(await scopesOf(SCOUT)).not.toContain(MONEY);
    expect(await scopesOf(PAINTER)).toContain(MONEY);
  });

  it('DENIAL: the whole setting switched off takes every word it gave', async () => {
    await save([MONEY, PUBLISH]);
    await operatorSets('scopes.standing_enabled', false);
    expect(await scopesOf(SCOUT)).toEqual(['memory:read']);
    expect(await scopesOf(PAINTER)).toEqual(['memory:read', MONEY]);
  });

  it('KEPT: switched on again, the agents have the words back, but for one the owner took off by hand', async () => {
    await agent('writer', ['memory:read']);
    const WRITER = `writer#${ALICE}`;
    await save([MONEY]);
    await rewrite(WRITER, ['memory:read']);
    await operatorSets('scopes.standing_money', false);
    await operatorSets('scopes.standing_money', true);
    expect(await scopesOf(SCOUT)).toEqual(['memory:read', MONEY]);
    expect(await scopesOf(WRITER)).toEqual(['memory:read']);
    expect(await scopesOf(PAINTER)).toEqual(['memory:read', MONEY]);
    await save([]);
    expect(await scopesOf(SCOUT)).toEqual(['memory:read']);
    expect(await scopesOf(PAINTER)).toEqual(['memory:read', MONEY]);
  });

  it('KEPT: an agent approved while the class was off gets the word when it is on again', async () => {
    await save([MONEY]);
    await operatorSets('scopes.standing_money', false);
    const WRITER = `writer#${ALICE}`;
    await agent('writer', await withStandingWords(storage, config, WRITER, ['memory:read']));
    expect(await scopesOf(WRITER)).toEqual(['memory:read']);
    await operatorSets('scopes.standing_money', true);
    expect(await scopesOf(WRITER)).toEqual(['memory:read', MONEY]);
  });

  it('DENIAL: the switch gives no word to an agent a limited agent approved without it', async () => {
    const WRITER = `writer#${ALICE}`;
    await save([PUBLISH]);
    await agent('writer', await withStandingWords(storage, config, WRITER, ['memory:read'], ['memory:read']));
    await operatorSets('scopes.standing_enabled', false);
    await operatorSets('scopes.standing_enabled', true);
    await nodeStarts();
    expect(await scopesOf(WRITER)).not.toContain(PUBLISH);
    expect(await scopesOf(SCOUT)).toContain(PUBLISH);
  });

  it('KEPT: the owner takes a word out while the class is off, and it does not come back with the class', async () => {
    await save([MONEY, PUBLISH]);
    await operatorSets('scopes.standing_enabled', false);
    expect((await save([PUBLISH])).removed).toEqual([MONEY]);
    await operatorSets('scopes.standing_enabled', true);
    expect(await scopesOf(SCOUT)).toEqual(['memory:read', PUBLISH]);
  });
});

describe('F-0af5f535dd: a word that was taken out is out', () => {
  it('DENIAL: a save that overlaps another leaves no agent with the word it removed', async () => {
    const real = storage.setAgentScopesIf.bind(storage);
    let overlapped = false;
    vi.spyOn(storage, 'setAgentScopesIf').mockImplementation(async (gaii, held, next) => {
      const ok = await real(gaii, held, next);
      // The first save has put the word on one agent and not yet recorded it: the owner removes the word.
      if (!overlapped) { overlapped = true; await save([]); }
      return ok;
    });
    await save([PUBLISH]);
    expect((await readStanding(storage, ALICE)).words).toEqual({});
    expect(await scopesOf(SCOUT)).toEqual(['memory:read']);
    expect(await scopesOf(PAINTER)).toEqual(['memory:read', MONEY]);
    expect((await readStanding(storage, ALICE)).given).toEqual({});
  });

  it('DENIAL: an approval that overlaps a save gives no word the setting no longer names', async () => {
    await save([PUBLISH]);
    const real = storage.getMemory.bind(storage);
    let reads = 0;
    vi.spyOn(storage, 'getMemory').mockImplementation(async (owner, key) => {
      const rec = await real(owner, key);
      if (key === 'ai-standing.settings' && ++reads === 1) await save([]);
      return rec;
    });
    expect(await withStandingWords(storage, config, `writer#${ALICE}`, ['memory:read'])).toEqual(['memory:read']);
  });

  it('DENIAL: an agent whose list could not be written is named in the answer, and the next start takes the word off', async () => {
    await save([PUBLISH]);
    const real = storage.setAgentScopesIf.bind(storage);
    const spy = vi.spyOn(storage, 'setAgentScopesIf').mockImplementation(async (gaii, held, next) => {
      if (gaii === SCOUT) throw new Error('disk full');
      return real(gaii, held, next);
    });
    const r = await save([]);
    expect(r).toMatchObject({ removed: [PUBLISH], agents: [PAINTER], failed: [SCOUT] });
    expect(await scopesOf(SCOUT)).toContain(PUBLISH);
    spy.mockRestore();
    await nodeStarts();
    expect(await scopesOf(SCOUT)).not.toContain(PUBLISH);
  });

  it('KEPT: a save that changes nothing answers no agents and none failed', async () => {
    await save([PUBLISH]);
    expect(await save([PUBLISH])).toMatchObject({ added: [], removed: [], agents: [], failed: [] });
  });
});

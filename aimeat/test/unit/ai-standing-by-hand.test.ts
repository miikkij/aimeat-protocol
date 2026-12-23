/**
 * @file test/unit/ai-standing-by-hand.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's switch and the "Allow always" setting leave alone a scope the owner gave
 *   or took off by hand on one agent's own page (security review portion 38, round 1).
 * @usage cd aimeat && pnpm exec vitest run test/unit/ai-standing-by-hand.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { changeAgentScopesByHand, readStanding, setStandingWords } from '../../src/services/ai-standing/settings.js';
import { applyConfigChanges } from '../../src/services/config/apply.js';

const NODE = 'node-test';
const ALICE = `alice@${NODE}`;
const SCOUT = `scout#${ALICE}`;
const MONEY = 'commerce:psp';

let storage: Storage;
let config: AimeatConfig;
const scopes = async (): Promise<string[]> => (await storage.getAgent(SCOUT))?.defaultScopes ?? [];
const save = (words: string[]) => setStandingWords({ storage, config }, ALICE, words, ALICE);
const money = async (on: boolean): Promise<void> => { expect((await applyConfigChanges({ config, storage }, [{ path: 'scopes.standing_money', value: on }])).errors).toEqual([]); };
const byHand = async (next: string[]): Promise<void> => { expect((await changeAgentScopesByHand(storage, SCOUT, await scopes(), () => next))?.after).toEqual(next); };

beforeEach(async () => {
  setThisNodeId(NODE);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test', standingEnabled: true, standingMoney: true, standingDelete: false, maxAgentScopes: ['*'] } as AimeatConfig;
  const at = new Date().toISOString();
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk-alice', roles: ['owner'], createdAt: at } as never);
  await storage.createGHII({ username: 'alice', nodeId: NODE, ghii: ALICE, displayName: 'alice', ownerName: 'alice', verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at } as never);
  await storage.createAgent({
    name: 'scout', owner: 'alice', gaii: SCOUT, publicKey: 'pk-scout', trustScore: 50, morselBalance: 0,
    capabilities: [], defaultScopes: ['memory:read'], createdAt: at, lastSeen: at, registeredBy: 'alice',
  } as never);
});

describe('the operator\'s switch and the agent\'s own page', () => {
  it('a word the owner gave by hand, after taking the setting\'s one off, stays when the class goes off', async () => {
    await save([MONEY]);
    expect(await scopes()).toContain(MONEY);
    await byHand(['memory:read']);
    await byHand(['memory:read', MONEY]);
    await money(false);
    expect(await scopes()).toEqual(['memory:read', MONEY]);
  });

  it('a word the owner took off by hand while the class was off does not come back with the class', async () => {
    await save([MONEY]);
    await money(false);
    expect(await scopes()).toEqual(['memory:read']);
    await byHand(['memory:read', MONEY]);
    await byHand(['memory:read']);
    await money(true);
    expect(await scopes()).toEqual(['memory:read']);
  });

  it('a word the owner gave by hand while the class was off stays when the setting is emptied after the class came on', async () => {
    await save([MONEY]);
    await money(false);
    await byHand(['memory:read', MONEY]);
    await money(true);
    await save([]);
    expect(await scopes()).toEqual(['memory:read', MONEY]);
  });

  it('a word the setting gave still goes off with the class and comes back with it, after a change of another word', async () => {
    await save([MONEY]);
    await byHand(['memory:read', MONEY, 'memory:write']);
    await money(false);
    expect(await scopes()).toEqual(['memory:read', 'memory:write']);
    await money(true);
    expect(await scopes()).toEqual(['memory:read', 'memory:write', MONEY]);
  });

  it('a word named again in the setting reaches the agent again, also one taken off by hand before', async () => {
    await save([MONEY]);
    await byHand(['memory:read']);
    await save([]);
    await save([MONEY]);
    expect(await scopes()).toEqual(['memory:read', MONEY]);
  });

  it('writes no record for an account without the setting', async () => {
    await byHand(['memory:read', MONEY]);
    expect(await readStanding(storage, ALICE)).toEqual({ words: {}, given: {}, had: {}, paused: {}, noted: {} });
  });
});

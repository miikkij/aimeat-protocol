/**
 * @file test/unit/ai-standing-reapproval.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who writes one agent's scope list and what the "Allow always" record keeps of it: a device
 *   approved again, a confirmed proposal, a start, and a change by hand beside the operator's switch
 *   (security review portion 38, round 2).
 * @usage cd aimeat && pnpm exec vitest run test/unit/ai-standing-reapproval.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { DeviceAuthorizationRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { initNodeKeys } from '../../src/auth/jwt.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { changeAgentScopesByHand, readStanding, setStandingWords } from '../../src/services/ai-standing/settings.js';
import { applyConfigChanges } from '../../src/services/config/apply.js';
import { setAgentProfile } from '../../src/services/agent/profile-write.js';
import { approveDeviceAuth } from '../../src/routes/agents/device-auth-approve.js';
import { runOnceOnlyKeepSteps } from '../../src/server-bootstrap/once-only-keep-steps.js';

const NODE = 'node-test';
const ALICE = `alice@${NODE}`;
const SCOUT = `scout#${ALICE}`;
const MONEY = 'commerce:psp';
const BASE = ['memory:read'];

let storage: Storage;
let config: AimeatConfig;
const scopes = async (): Promise<string[]> => (await storage.getAgent(SCOUT))?.defaultScopes ?? [];
const save = (words: string[]) => setStandingWords({ storage, config }, ALICE, words, ALICE);
const money = async (on: boolean): Promise<void> => { expect((await applyConfigChanges({ config, storage }, [{ path: 'scopes.standing_money', value: on }])).errors).toEqual([]); };
const byHand = async (next: string[]): Promise<void> => { await changeAgentScopesByHand(storage, SCOUT, await scopes(), () => next); };
/** The owner approves the agent's device again; `asked` null: the request named no scopes. */
async function reapprove(asked: string[] | null): Promise<void> {
  const now = new Date();
  const request = {
    deviceCode: randomUUID(), userCode: randomUUID().slice(0, 9), ownerName: 'alice', agentName: 'scout', status: 'pending',
    createdAt: now.toISOString(), expiresAt: new Date(now.getTime() + 600_000).toISOString(), pollInterval: 5, mode: 'interactive',
  } as DeviceAuthorizationRecord;
  await storage.createDeviceAuth(request);
  const out = await approveDeviceAuth(config, storage, request, 'alice', asked ?? [...config.defaultAgentScopes], undefined, asked !== null);
  expect(out).toMatchObject({ ok: true, existing: true });
}

beforeAll(async () => { const k = await generateKeyPair(); await initNodeKeys(k.publicKey, k.privateKey); });
beforeEach(async () => {
  setThisNodeId(NODE);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test', standingEnabled: true, standingMoney: true, standingDelete: false, maxAgentScopes: ['*'] } as AimeatConfig;
  const at = new Date().toISOString();
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk-alice', roles: ['owner'], createdAt: at } as never);
  await storage.createGHII({ username: 'alice', nodeId: NODE, ghii: ALICE, displayName: 'alice', ownerName: 'alice', verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at } as never);
  await storage.createAgent({
    name: 'scout', owner: 'alice', gaii: SCOUT, publicKey: 'pk-scout', trustScore: 50, morselBalance: 0,
    capabilities: [], defaultScopes: BASE, createdAt: at, lastSeen: at, registeredBy: 'alice',
  } as never);
});
afterEach(() => { vi.restoreAllMocks(); });

describe('re-approval of a device', () => {
  it('A1 CONTROL: without a re-approval the class off and on gives the word back', async () => {
    await save([MONEY]);
    await money(false);
    expect(await scopes()).toEqual(BASE);
    await money(true);
    expect(await scopes()).toContain(MONEY);
  });

  it('A2 a word the setting gave comes back with the class also when the agent reconnected before', async () => {
    await save([MONEY]);
    await reapprove(null);
    expect(await scopes()).toContain(MONEY);
    await money(false);
    expect(await scopes()).not.toContain(MONEY);
    await money(true);
    expect(await scopes(), JSON.stringify(await readStanding(storage, ALICE))).toContain(MONEY);
  });

  it('A3 a word the owner took off by hand stays off when the agent reconnects without asking for anything', async () => {
    await save([MONEY]);
    await byHand(BASE);
    expect(await scopes()).toEqual(BASE);
    await reapprove(null);
    expect(await scopes(), JSON.stringify(await readStanding(storage, ALICE))).not.toContain(MONEY);
  });

  it('A4 the same while the class is off, and it does not come back with the class', async () => {
    await save([MONEY]);
    await byHand(BASE);
    await money(false);
    await reapprove(null);
    await money(true);
    expect(await scopes()).not.toContain(MONEY);
  });

  it('A6 a word the setting gave stays when the reconnect names a list without it', async () => {
    await save([MONEY]);
    await reapprove(['memory:read', 'memory:write']);
    expect(await scopes()).toContain(MONEY);
    await money(false);
    expect(await scopes()).not.toContain(MONEY);
  });

  it('A7 a word that was off and is approved with the reconnect is the agent\'s own', async () => {
    await save([MONEY]);
    await byHand(BASE);
    await reapprove([...BASE, MONEY]);
    await money(false);
    expect(await scopes()).toContain(MONEY);
  });

  it('A5 a word given by hand stays through a reconnect and the class going off', async () => {
    await save([MONEY]);
    await byHand(BASE);
    await byHand([...BASE, MONEY]);
    await reapprove(null);
    await money(false);
    expect(await scopes()).toContain(MONEY);
  });
});

describe('the other writers', () => {
  it('B1 a confirmed proposal is noted as the agent\'s own', async () => {
    await save([MONEY]);
    await byHand(BASE);
    const out = await setAgentProfile({ storage, config }, 'alice', 'scout', { defaultScopes: [...BASE, MONEY] }, SCOUT, undefined, { shown: { defaultScopes: BASE } as never });
    expect(out.ok).toBe(true);
    await money(false);
    expect(await scopes()).toEqual([...BASE, MONEY]);
  });

  it('B2 the switch, the setting and a start are not noted as the person\'s', async () => {
    await save([MONEY]);
    expect((await readStanding(storage, ALICE)).had).toEqual({});
    await money(false);
    await runOnceOnlyKeepSteps(storage, config);
    expect((await readStanding(storage, ALICE)).had).toEqual({});
    await money(true);
    expect((await readStanding(storage, ALICE)).had).toEqual({});
    expect(await scopes()).toContain(MONEY);
  });
});

describe('a change by hand at the same time as the switch', () => {
  /** Runs `act` once right after (or before) the first list write of this agent. */
  function around(when: 'before' | 'after', act: () => Promise<void>): void {
    const real = storage.setAgentScopesIf.bind(storage);
    let done = false;
    vi.spyOn(storage, 'setAgentScopesIf').mockImplementation(async (g, held, next) => {
      if (done) return real(g, held, next);
      done = true;
      if (when === 'before') await act();
      const ok = await real(g, held, next);
      if (when === 'after') await act();
      return ok;
    });
  }

  for (const when of ['before', 'after'] as const) {
    it(`C1 ${when}: taken off while the class goes off stays off when it is on`, async () => {
      await save([MONEY]);
      around(when, () => byHand(BASE));
      await money(false);
      await money(true);
      expect(await scopes()).toEqual(when === 'before' ? BASE : [...BASE, MONEY]);
    });

    it(`C2 ${when}: taken off while the class comes on stays off, also after another round`, async () => {
      await save([MONEY]);
      await money(false);
      around(when, () => byHand(BASE));
      await money(true);
      if (when === 'after') expect(await scopes()).toEqual(BASE);
      await money(false);
      await money(true);
      if (when === 'after') expect(await scopes()).toEqual(BASE);
    });

    it(`C3 ${when}: given by hand while the class goes off stays, after it was taken off by hand`, async () => {
      await save([MONEY]);
      await byHand(BASE);
      const real = storage.getAgentsByOwner.bind(storage);
      let done = false;
      vi.spyOn(storage, 'getAgentsByOwner').mockImplementation(async (o) => {
        if (done) return real(o);
        done = true;
        if (when === 'before') await byHand([...BASE, MONEY]);
        const rows = await real(o);
        if (when === 'after') await byHand([...BASE, MONEY]);
        return rows;
      });
      await money(false);
      expect(await scopes()).toEqual([...BASE, MONEY]);
    });

    it(`C4 ${when}: a hand change of another word meanwhile loses neither`, async () => {
      await save([MONEY]);
      around(when, async () => { const held = await scopes(); await byHand([...held, 'memory:write']); });
      await money(false);
      expect((await scopes()).sort()).toEqual([...BASE, 'memory:write']);
      await money(true);
      expect((await scopes()).sort()).toEqual([MONEY, ...BASE, 'memory:write'].sort());
    });
  }
});

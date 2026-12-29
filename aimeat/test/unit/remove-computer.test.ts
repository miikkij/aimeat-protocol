/**
 * @file test/unit/remove-computer.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Removing a computer when something else happens at the same time, or when what is on its
 *   row is not what it looks like (services/agents/remove-computer.ts). The ordinary path, with real
 *   connector sockets, is test/e2e-connector-remove.ts.
 * @usage cd aimeat && pnpm exec vitest run test/unit/remove-computer.test.ts
 * @version-history
 *   2026-12-29 — Initial (security reading of the removal).
 */
import { describe, it, expect } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { AgentRecord, GHIIRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { CallerContext } from '../../src/services/caller-context.js';
import { listConnectors, recordPlacement } from '../../src/services/connector/registry.js';
import { removeComputer } from '../../src/services/agents/remove-computer.js';
import { agentCutMark, endSessionMintedAcrossCut } from '../../src/services/mcp/oauth-grant-cut.js';
import { endAgentCredentials } from '../../src/services/agent/credential-cut.js';
import { complete, reserve } from '../../src/services/operator-services-record/ledger.js';
import { proofOf } from '../../src/services/operator-services-record/proof.js';

const NODE = 'node-remove';
const config = { ...loadConfig().config, nodeId: NODE } as AimeatConfig;
const gaiiOf = (name: string) => `${name}#alice@${NODE}`;
const caller = { principal: `alice@${NODE}`, owner: 'alice', ownerGhii: `alice@${NODE}`, inPerson: true, kind: 'owner' } as unknown as CallerContext;

async function world(agents: Array<Partial<AgentRecord> & { name: string }>): Promise<Storage> {
  const storage = new SqliteStorage(':memory:') as unknown as Storage;
  const now = new Date().toISOString();
  await storage.createGHII({ username: 'alice', nodeId: NODE, ghii: `alice@${NODE}`, displayName: 'alice', verificationLevel: 0, ownerName: 'alice', createdAt: now, updatedAt: now, totpEnabled: false } as GHIIRecord);
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: now } as never);
  for (const a of agents) await addAgent(storage, a);
  return storage;
}
async function addAgent(storage: Storage, a: Partial<AgentRecord> & { name: string }): Promise<void> {
  const now = new Date().toISOString();
  await storage.createAgent({
    gaii: gaiiOf(a.name), owner: 'alice', publicKey: `key-${a.name}`, status: 'active', defaultScopes: ['memory:read'],
    identityVersion: 2, enrolledAt: now, createdAt: now, updatedAt: now, lastSeen: now, morselBalance: 0, trustScore: 0, capabilities: [], ...a,
  } as unknown as AgentRecord);
}
const place = (storage: Storage, names: string[], id: string) => recordPlacement({ config, storage }, 'alice', names, id);
const remove = (storage: Storage, id: string) => removeComputer({ config, storage }, caller, id, { inPerson: true });
const keyOf = async (storage: Storage, name: string) => (await storage.getAgent(gaiiOf(name)))?.publicKey;

/** The storage, with `after` run once when an agent's key has first been replaced: something that happens in the middle. */
function whenFirstCut(storage: Storage, after: () => Promise<void>): Storage {
  let done = false;
  return new Proxy(storage, {
    get(target, prop, recv) {
      const v = Reflect.get(target, prop, recv) as unknown;
      if (typeof v !== 'function') return v;
      const fn = v as (...a: unknown[]) => Promise<unknown>;
      return prop !== 'updateAgent' ? fn.bind(target) : async (...a: unknown[]) => {
        const out = await fn.apply(target, a);
        if (!done) { done = true; await after(); }
        return out;
      };
    },
  });
}

describe('what happens on the computer while it is removed', () => {
  it('an agent that arrives on it during the removal loses its key too', async () => {
    const real = await world([{ name: 'first' }]);
    await place(real, ['first'], 'pc');
    const storage = whenFirstCut(real, async () => { await addAgent(real, { name: 'late' }); await place(real, ['late'], 'pc'); });
    const out = await remove(storage, 'pc');
    expect(out.ok && [...out.data.keys_ended].sort()).toEqual(['first', 'late']);
    expect(await keyOf(real, 'late')).not.toBe('key-late');
    expect((await listConnectors({ config, storage: real }, 'alice')).map(c => c.id)).toEqual([]);
  });

  it('an agent the owner moved away during the removal keeps its new key', async () => {
    const real = await world([{ name: 'first' }, { name: 'moved' }]);
    await place(real, ['first', 'moved'], 'pc');
    const storage = whenFirstCut(real, async () => {
      const other = (await keyOf(real, 'first')) === 'key-first' ? 'first' : 'moved';
      await real.updateAgent(gaiiOf(other), { publicKey: 'key-on-the-other-computer' });
    });
    await remove(storage, 'pc');
    expect([await keyOf(real, 'first'), await keyOf(real, 'moved')]).toContain('key-on-the-other-computer');
  });
});

describe('what the row of the computer says', () => {
  it('an older agent that signed in on another computer later loses this computer\'s sign-in, and signs in again', async () => {
    const storage = await world([{ name: 'older', identityVersion: 1 }, { name: 'newer' }]);
    await place(storage, ['older', 'newer'], 'pc-1');
    await place(storage, ['older', 'newer'], 'pc-2');
    const before = (await listConnectors({ config, storage }, 'alice')).find(c => c.id === 'pc-1');
    expect(before?.agents).toEqual([]);
    expect(before?.signed_in_before).toEqual(['older']);
    const out = await remove(storage, 'pc-1');
    expect(out.ok && out.data.sign_in_again).toEqual(['older']);
    expect(await keyOf(storage, 'older')).not.toBe('key-older');
    // An agent with a card got another key at its move, so nothing of it is left on the first computer.
    expect(await keyOf(storage, 'newer')).toBe('key-newer');
  });

  it('an agent whose approval stood on an access token that has ended is not sent to the next computer', async () => {
    const storage = await world([{ name: 'plain' }, { name: 'by-token', approvedByPat: 'pat-that-ended' }]);
    await place(storage, ['plain', 'by-token'], 'pc');
    const out = await remove(storage, 'pc');
    expect(out.ok && out.data.waiting_for_computer).toEqual(['plain']);
    expect(out.ok && out.data.owner_moves).toEqual(['by-token']);
  });

  it('an agent whose key an operator service holds keeps it, and the answer names it', async () => {
    const storage = await world([{ name: 'plain' }, { name: 'service' }]);
    await place(storage, ['plain', 'service'], 'pc');
    const line = await reserve(storage, NODE, 'service', 'alice', gaiiOf('service'), 'n1', 'maker');
    expect(line.outcome).toBe('reserved');
    expect((await complete(storage, NODE, 'service', 'alice', 'n1', proofOf((await storage.getAgent(gaiiOf('service')))!), [])).ok).toBe(true);
    const out = await remove(storage, 'pc');
    expect(out.ok && out.data.not_ended).toEqual(['service']);
    expect(out.ok && out.data.keys_ended).toEqual(['plain']);
    expect(await keyOf(storage, 'service')).toBe('key-service');
  });
});

describe('a token made while the credentials are cut', () => {
  it('ends when the cut came between reading the agent and writing the session, and only then', async () => {
    const storage = await world([{ name: 'worker' }]);
    const agent = (await storage.getAgent(gaiiOf('worker')))!;
    const session = (id: string) => storage.createSession({ sessionId: id, gaii: agent.gaii, owner: 'alice', issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString() });
    await session('s-plain');
    expect(await endSessionMintedAcrossCut(storage, agent.gaii, agentCutMark(agent), 's-plain')).toBe(false);
    expect(await storage.isSessionRevoked('s-plain')).toBe(false);
    await endAgentCredentials(storage, agent.gaii, { key: 'key-nobody-holds', holderChanged: true, tunnel: 'moved' });
    await session('s-late');
    expect(await endSessionMintedAcrossCut(storage, agent.gaii, agentCutMark(agent), 's-late')).toBe(true);
    expect(await storage.isSessionRevoked('s-late')).toBe(true);
  });
});

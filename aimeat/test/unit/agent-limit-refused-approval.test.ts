/**
 * @file test/unit/agent-limit-refused-approval.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two approvals take an account's last agent place at the same moment. The refused one makes no
 *   agent and leaves no note that its agent had the node's default permissions, so when there is room again
 *   its approval gives them (services/agent/agent-limit.ts storeNewAgent). The press for the basic agents
 *   names the one that did not fit and finishes the ones it made. The routes and the storage are real; the
 *   other approval lands between the first question and the write.
 *   Use kept: an agent that exists keeps its note, so an approval gives nothing back that its owner took away.
 * @usage cd aimeat && pnpm exec vitest run test/unit/agent-limit-refused-approval.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 87).
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import express, { type NextFunction, type Request, type Response } from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { AgentRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys } from '../../src/auth/jwt.js';
import { agentsRouter } from '../../src/routes/agents.js';
import { agentsV2Router } from '../../src/routes/agents-v2.js';
import { accountsNow } from '../../src/services/account/late-write.js';
import { agentLimitRefusal, storeNewAgent } from '../../src/services/agent/agent-limit.js';
import { applyPlaceDefault, placeAgentScopes, PLACE_DEFAULT_KEY } from '../../src/services/agent/place-agent-scopes.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { nodeContext, provideNodeService } from '../../src/services/node/context.js';
import { setThisNodeId } from '../../src/utils/gaii.js';

const NODE = 'aimeat-refused-approval-001';
const ALICE = `alice@${NODE}`;
const gaii = (name: string) => `${name}#${ALICE}`;
const cfg = (max: number): AimeatConfig => {
  const base = loadConfig({}).config;
  return { ...base, nodeId: NODE, baseUrl: 'https://node.test', agentsMaxPerAccount: max, maxAgentScopes: ['*'], siteLinks: { ...base.siteLinks, purchasePlan: 'Solo' } } as AimeatConfig;
};
const record = (name: string, scopes: string[] = []): AgentRecord => ({
  name, owner: 'alice', gaii: gaii(name), publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: scopes,
  createdAt: new Date().toISOString(), lastSeen: new Date().toISOString(),
} as AgentRecord);

let storage: Storage;
/** Another approval of the account, committed right before a write that finds this condition true. Once. */
let rival: (() => Promise<boolean>) | null = null;
const servers: http.Server[] = [];
const tunnelBefore = nodeContext().tunnel;

beforeAll(async () => {
  const k = await generateKeyPair();
  await initNodeKeys(k.publicKey, k.privateKey);
  provideNodeService('tunnel', {
    isOnline: () => true, isConnected: () => true, closeForGaii: () => undefined, notifyScopesChanged: () => undefined,
    daemonsForOwner: (owner: string) => [{ installId: 'laptop', principals: [`scout#${owner}@${NODE}`], runModes: ['resident', 'spawn'], name: 'laptop', features: [] }],
    // The connector takes each offered agent on, which the node reads from the agent's own record.
    invokeOnPrincipal: async (_t: string, call: { input: { agents: Array<{ name: string }> } }) => {
      for (const a of call.input.agents) await storage.updateAgent(gaii(a.name), { publicKey: 'pinned', enrolledAt: new Date().toISOString() });
      return { ok: true, result: { enrolled: call.input.agents.map(a => a.name) } };
    },
  } as never);
}, 60_000);
afterAll(() => { provideNodeService('tunnel', tunnelBefore); setThisNodeId(null); });

beforeEach(async () => {
  setThisNodeId(NODE);
  rival = null;
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  const at = new Date().toISOString();
  await storage.createOwner({ name: 'alice', displayName: 'Alice', publicKey: 'pk', roles: ['owner'], createdAt: at });
  await storage.createGHII({ ghii: ALICE, username: 'alice', nodeId: NODE, ownerName: 'alice', displayName: 'Alice', verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
  const real = storage.withAccounts.bind(storage);
  storage.withAccounts = (async (accounts: readonly string[], work: () => Promise<unknown>) => {
    const other = rival;
    if (other && await other()) rival = null;
    return real(accounts, work);
  }) as typeof storage.withAccounts;
});
afterEach(async () => { for (const s of servers.splice(0)) { s.closeAllConnections(); await new Promise(r => s.close(r)); } });

async function press(config: AimeatConfig, path: string, body: unknown = {}): Promise<{ status: number; code?: string; data: Record<string, any> }> {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { (req as unknown as { auth: unknown }).auth = { sub: 'alice', owner: 'alice', node: NODE, roles: ['owner'], scopes: [] }; next(); });
  app.use(agentsV2Router(config, storage));
  app.use(agentsRouter(config, storage));
  app.use((err: Error & { status?: number; answerCode?: string }, _req: Request, res: Response, _next: NextFunction) => {
    res.status(err.status ?? 500).json({ error: { code: err.answerCode ?? 'INTERNAL', message: err.message } });
  });
  const server = await new Promise<http.Server>(r => { const l = app.listen(0, '127.0.0.1', () => r(l)); });
  servers.push(server);
  const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer stub' }, body: JSON.stringify(body),
  });
  const answer = await res.json() as { data?: Record<string, any>; error?: { code: string } };
  return { status: res.status, ...(answer.error ? { code: answer.error.code } : {}), data: answer.data ?? {} };
}
const scopesOf = async (name: string) => (await storage.getAgent(gaii(name)))?.defaultScopes ?? null;
const noted = async () => Object.keys(((await storage.getMemory(`system@${NODE}`, PLACE_DEFAULT_KEY))?.value ?? {}) as Record<string, string>);

describe('the approval that is refused at the last agent place', () => {
  it('leaves no note, and the next approval of the name gives the node\'s default permissions', async () => {
    const config = cfg(1);
    const deps = { storage, config };
    const word = placeAgentScopes(config)!.find(w => w !== 'memory:read')!;
    const account = await accountsNow(storage, ALICE);
    expect(await agentLimitRefusal(deps, { owner: 'alice', name: 'helper' })).toBeNull();
    const first = await applyPlaceDefault(storage, config, gaii('helper'), ['memory:read']);
    expect(first).toContain(word);
    await storeNewAgent(deps, account, record('other'));

    await expect(storeNewAgent(deps, account, record('helper', first))).rejects.toMatchObject({ code: 'AGENT_LIMIT', status: 409 });
    expect(await storage.getAgent(gaii('helper'))).toBeNull();
    expect(await noted()).toEqual([]);
    await storage.deleteAgent(gaii('other'));
    expect(await applyPlaceDefault(storage, config, gaii('helper'), ['memory:read'])).toEqual(first);
  });

  it('POST /v1/agents: refused, then made with the default when there is room', async () => {
    const config = cfg(1);
    const word = placeAgentScopes(config)!.find(w => w !== 'memory:read')!;
    rival = async () => { await storage.createAgent(record('other')); return true; };
    const ask = { name: 'helper', owner: 'alice', display_name: 'Helper', scopes: ['memory:read'] };
    expect(await press(config, '/v1/agents', ask)).toMatchObject({ status: 409, code: 'AGENT_LIMIT' });
    expect(await scopesOf('helper')).toBeNull();

    await storage.deleteAgent(gaii('other'));
    expect((await press(config, '/v1/agents', ask)).status).toBe(201);
    expect(await scopesOf('helper')).toContain(word);
  });

  it('the basic agents: the one that did not fit is named, and the one made before it has its definition', async () => {
    const config = cfg(2);
    // The other approval lands after the first basic agent is made and before the second is written.
    rival = async () => {
      if (!await storage.getAgent(gaii('concierge'))) return false;
      await storage.createAgent(record('other'));
      return true;
    };
    const out = await press(config, '/v1/agents/v2/basic-agents');
    expect(out).toMatchObject({ status: 200, data: { created: ['concierge'], seeded: ['concierge'], skipped: [{ name: 'workflow-manager', reason: 'agent_limit' }] } });
    expect(rival, 'the other approval was made').toBeNull();
    expect(await storage.getAgent(gaii('workflow-manager'))).toBeNull();
    const given = await scopesOf('concierge');

    await storage.deleteAgent(gaii('other'));
    expect((await press(config, '/v1/agents/v2/basic-agents')).data.created).toEqual(['workflow-manager']);
    const place = placeAgentScopes(config)!;
    for (const list of [given, await scopesOf('workflow-manager')]) expect(list).toEqual(expect.arrayContaining(place.filter(w => w.startsWith('organism:'))));
  });

  it('an account erased between the approval and the write leaves no note of its agent', async () => {
    const config = cfg(0);
    const account = await accountsNow(storage, ALICE);
    await eraseOwner(storage, NODE, 'alice', config);
    const scopes = await applyPlaceDefault(storage, config, gaii('helper'), ['memory:read']);
    await expect(storeNewAgent({ storage, config }, account, record('helper', scopes))).rejects.toMatchObject({ code: 'ACCOUNT_GONE' });
    expect(await noted()).toEqual([]);
  });

  it('use kept: a refusal for the name of an agent that exists keeps its note, so nothing its owner took away comes back', async () => {
    const config = cfg(1);
    const deps = { storage, config };
    const account = await accountsNow(storage, ALICE);
    await storeNewAgent(deps, account, record('helper', await applyPlaceDefault(storage, config, gaii('helper'), ['memory:read'])));
    await storage.updateAgent(gaii('helper'), { defaultScopes: ['memory:read'] });
    await expect(storeNewAgent(deps, account, record('helper'))).rejects.toMatchObject({ code: 'AGENT_LIMIT' });
    expect(await applyPlaceDefault(storage, config, gaii('helper'), ['memory:read'])).toEqual(['memory:read']);
  });
});

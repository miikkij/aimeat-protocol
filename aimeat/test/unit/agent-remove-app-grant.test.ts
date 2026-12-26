/**
 * @file test/unit/agent-remove-app-grant.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A hosted app's grant that holds agent:delete removes no agent the owner approved
 *   (security review portion 70, lead of unit u001). The app's token names the owner's GHII
 *   (`alice@node`, routes/app-grants.ts issueAccessToken) as `sub`, which DELETE /v1/agents/:name
 *   hands removeAgent as the principal; an agent the owner approved in person records the bare
 *   account name (`alice`) as `registeredBy` (routes/agents/device-auth.ts), so the two never match.
 *   The guard keeps that true. The use kept: an agent removes the agent it registered itself.
 *   Real storage: SQLite in memory; the service function the route and the MCP tool call.
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 70, lead u001).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { removeAgent } from '../../src/services/agents/remove-agent.js';

const N = 'aimeat-remove-app-grant';
const config: AimeatConfig = { ...loadConfig().config, nodeId: N };
let storage: Storage;
const deps = () => ({ storage, config, closeMcpSessions: () => 0 });

beforeAll(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  const now = new Date().toISOString();
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: now } as never);
  const agent = (name: string, registeredBy: string) => storage.createAgent({
    name, owner: 'alice', gaii: `${name}#alice@${N}`, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [],
    defaultScopes: [], mode: 'interactive', createdAt: now, lastSeen: now, registeredBy,
  } as never);
  await agent('claude', 'alice');
  await agent('helper', `concierge#alice@${N}`);
  await agent('concierge', 'alice');
});

describe('removing an agent with a hosted app\'s grant', () => {
  it('an app grant with agent:delete is refused for an agent the owner approved, and the agent stays', async () => {
    const out = await removeAgent(deps(), { owner: 'alice', principal: `alice@${N}`, ownerInPerson: false }, 'claude');
    expect(out).toMatchObject({ ok: false, status: 403, code: 'ACCESS_DENIED' });
    expect(await storage.getAgent(`claude#alice@${N}`)).not.toBeNull();
  });

  it('use kept: an agent removes the agent it registered', async () => {
    const out = await removeAgent(deps(), { owner: 'alice', principal: `concierge#alice@${N}`, ownerInPerson: false }, 'helper');
    expect(out.ok).toBe(true);
    expect(await storage.getAgent(`helper#alice@${N}`)).toBeNull();
  });
});

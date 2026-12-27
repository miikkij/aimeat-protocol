/**
 * @file test/unit/agent-removal-two-ways.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two meetings of a removed agent with something else. A second process that starts beside the
 *   removal does not drop what is still to clear, so a new agent of the name gets nothing of the old one. And
 *   the owner who takes the agent's place in a group is not also invited to it.
 * @usage cd aimeat && npx vitest run test/unit/agent-removal-two-ways.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial, with the fixes (security review portion 31).
 */
import { it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { DeviceAuthorizationRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { initNodeKeys } from '../../src/auth/jwt.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { approveDeviceAuth } from '../../src/routes/agents/device-auth-approve.js';
import { clearRemovedAgentGrantsOnce } from '../../src/services/agent/clear-removed-agent-grants-once.js';
import { NO_STOPS, bindStopState } from '../../src/services/agent-record/stop-rules.js';
import { removeAgent } from '../../src/services/agents/remove-agent.js';
import { readMscRoles, updateMscRoles } from '../../src/services/app-record/msc-roles-records.js';
import { answerGroupInvitation, listGroupInvitations } from '../../src/services/conversation/group-manage.js';
import { listMcpGrants, putMcpGrant } from '../../src/services/mcp-client/grants.js';
import { setThisNodeId } from '../../src/utils/gaii.js';

const NODE = 'node-test', SYSTEM = `system@${NODE}`, LEFT = 'agents.removed.left-behind';
const ALICE = `alice@${NODE}`, BOB = `bob@${NODE}`, SCOUT = `scout#${ALICE}`, AT = '2026-12-01T00:00:00.000Z';
let storage: Storage; let config: AimeatConfig;
const tick = (ms = 5) => new Promise(done => { setTimeout(done, ms); });
async function agent(name = 'scout', owner = 'alice'): Promise<void> {
  await tick(); const now = new Date().toISOString();
  await storage.createAgent({ name, owner, gaii: `${name}#${owner}@${NODE}`, publicKey: `pk-${randomUUID()}`, trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: ['memory:read'], createdAt: now, lastSeen: now, registeredBy: owner } as never);
}
const remove = (name = 'scout', s: Storage = storage) => removeAgent({ storage: s, config, closeMcpSessions: () => 0 }, { owner: 'alice', principal: 'alice', ownerInPerson: true }, name);
const entries = async () => (((await storage.getMemory(SYSTEM, LEFT))?.value as { agents?: { gaii: string; steps: string[] }[] } | undefined)?.agents ?? []);
async function give(): Promise<void> {
  await putMcpGrant(storage, { type: 'aimeat:McpGrant', ownerGhii: ALICE, server: 'tickets', serverId: 'srv-1', grantee: SCOUT, tools: ['x'], expires: null, grantedBy: ALICE, grantedAt: new Date().toISOString() });
  await updateMscRoles(storage, 'app-1', cur => ({ ...cur, grants: [{ service: 'mail', role: 'reader', subject: { kind: 'agent' as const, id: SCOUT }, by: BOB, at: AT }] }));
}
const given = async () => ({ limits: (await listMcpGrants(storage, ALICE)).length, roles: (await readMscRoles(storage, 'app-1'))?.grants.map(g => g.subject.id) ?? [] });
async function approve(name = 'scout') {
  const now = new Date();
  const request = { deviceCode: randomUUID(), userCode: randomUUID().slice(0, 9), ownerName: 'alice', agentName: name, status: 'pending', createdAt: now.toISOString(), expiresAt: new Date(now.getTime() + 600_000).toISOString(), pollInterval: 5, mode: 'interactive' } as DeviceAuthorizationRecord;
  await storage.createDeviceAuth(request);
  return approveDeviceAuth(config, storage, request, 'alice', ['memory:read'], undefined);
}
beforeAll(async () => { const k = await generateKeyPair(); await initNodeKeys(k.publicKey, k.privateKey); });
beforeEach(async () => {
  setThisNodeId(NODE); bindStopState(NO_STOPS);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test', maxAgentScopes: ['*'] } as AimeatConfig;
  for (const name of ['alice', 'bob']) {
    await storage.createOwner({ name, displayName: name, publicKey: `pk-${name}`, roles: ['owner'], createdAt: AT } as never);
    await storage.createGHII({ username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, ownerName: name, verificationLevel: 0, totpEnabled: false, createdAt: AT, updatedAt: AT } as never);
  }
  await agent(); await give();
});
afterEach(() => { vi.restoreAllMocks(); });

/** The storage of the second process: it reads the agent, and goes on only when `gate` opens. */
function slowReader(gate: Promise<void>, seen: () => void): Storage {
  return new Proxy(storage as object, { get(t, p, r) {
    const v = Reflect.get(t, p, r) as unknown;
    if (typeof v !== 'function') return v;
    if (p === 'getAgent') return async (g: string) => { const a = await (storage.getAgent.bind(storage))(g); if (g === SCOUT) { seen(); await gate; } return a; };
    return (v as (...a: unknown[]) => unknown).bind(t);
  } }) as Storage;
}

it('a start of another process beside a removal does not lose what is still to clear', async () => {
  await clearRemovedAgentGrantsOnce(storage, config);
  let open!: () => void; const gate = new Promise<void>(r => { open = r; });
  let seen!: () => void; const read = new Promise<void>(r => { seen = r; });
  let start: Promise<unknown> | undefined;
  const del = storage.deleteAgent.bind(storage);
  vi.spyOn(storage, 'deleteAgent').mockImplementationOnce(async (g, m) => {
    start = clearRemovedAgentGrantsOnce(slowReader(gate, seen), config); await read; // the other process saw the agent alive
    return del(g, m);
  });
  const caps = storage.listCapabilities.bind(storage);
  vi.spyOn(storage, 'listCapabilities').mockImplementationOnce(async o => { open(); await start; return caps(o); });
  expect(await remove()).toMatchObject({ ok: true });
  await start;
  const after = { entries: (await entries()).length, given: await given() };
  await clearRemovedAgentGrantsOnce(storage, config);
  const made = await approve();
  expect({ after, made: made.ok, newAgentHas: await given() }).toEqual({ after: { entries: 0, given: { limits: 0, roles: [] } }, made: true, newAgentHas: { limits: 0, roles: [] } });
});

it('the owner who has an open invitation is not both a member and invited once the agent goes', async () => {
  await storage.createConversation({ id: 'trip', kind: 'group', subject: 'Trip', participants: [BOB, SCOUT], createdBy: BOB, invited: [ALICE], createdAt: AT, updatedAt: AT } as never);
  await remove();
  const open = (await listGroupInvitations({ storage }, ALICE)).length;
  const c = (await storage.getConversation('trip'))!;
  await answerGroupInvitation({ storage, config } as never, { actor: ALICE, conversationId: 'trip', accept: true });
  expect({ members: c.participants, open, afterAccept: (await storage.getConversation('trip'))!.participants }).toEqual({ members: [BOB, ALICE], open: 0, afterAccept: [BOB, ALICE] });
});

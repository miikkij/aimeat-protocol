/**
 * @file test/unit/agent-removal-entry.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The order a removal of an agent runs in (services/agents/remove-agent.ts,
 *   services/agent/removal-entries.ts), and what holds the name until nothing of the removed agent is left
 *   (services/agent/free-name.ts):
 *
 *   - an entry for this exact agent is written, then the record goes, then what names it is cleared
 *   - a delete that failed leaves the agent as it was and no entry
 *   - a process that ended before the delete leaves an agent that lives; one that ended after it is
 *     finished by the next start or by the next agent of the name
 *   - a step that is still open and gives something refuses a new agent of the name; one that gives
 *     nothing does not
 *   - every file that makes an agent asks for the name first
 *
 *   Real SQLite store, real services. A removal that meets another change of the same name is
 *   agent-removal-unfinished.test.ts and agent-grants-races.test.ts.
 * @usage cd aimeat && pnpm exec vitest run test/unit/agent-removal-entry.test.ts
 * @version-history
 *   v1.0.2 — 2026-12-26 — A restored JSON backup brings a removed agent back without its key (security
 *     review, decision U3-5).
 *   v1.0.1 — 2026-12-26 — The delete that fails is mocked for a delete on a version too; no assertion changed.
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 31, round 11).
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { DeviceAuthorizationRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { agentGone } from '../../src/auth/agent-alive.js';
import { initNodeKeys } from '../../src/auth/jwt.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { approveDeviceAuth } from '../../src/routes/agents/device-auth-approve.js';
import { runOnceOnlyKeepSteps } from '../../src/server-bootstrap/once-only-keep-steps.js';
import { agentKeyRecord } from '../../src/services/ai/agent-keys.js';
import { agentRefusalsKey } from '../../src/services/agent-record/refusals.js';
import { clearRemovedAgentGrantsOnce } from '../../src/services/agent/clear-removed-agent-grants-once.js';
import { NO_STOPS, bindStopState } from '../../src/services/agent-record/stop-rules.js';
import { removeAgent } from '../../src/services/agents/remove-agent.js';
import { readMscRoles, updateMscRoles } from '../../src/services/app-record/msc-roles-records.js';
import { ensureChatAgent } from '../../src/services/chat/agent.js';
import { ensureRelayAgent } from '../../src/services/federation/member-act/relay-agent.js';
import { makeAgents, movedNamesHeld } from '../../src/services/identity/move-new.js';
import { restoreBackup } from '../../src/services/node-admin/restore.js';
import { listMcpGrants, putMcpGrant } from '../../src/services/mcp-client/grants.js';
import { grantCutRefusal } from '../../src/services/mcp/oauth-grant-cut.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { logger } from '../../src/utils/logger.js';

const NODE = 'node-test';
const SYSTEM = `system@${NODE}`;
const LEFT = 'agents.removed.left-behind';
const ALICE = `alice@${NODE}`;
const BOB = `bob@${NODE}`;
const SCOUT = `scout#${ALICE}`;
const AT = '2026-12-01T00:00:00.000Z';

let storage: Storage;
let config: AimeatConfig;

const tick = () => new Promise(done => { setTimeout(done, 5); });
async function agent(name = 'scout'): Promise<void> {
  await tick();
  const now = new Date().toISOString();
  await storage.createAgent({
    name, owner: 'alice', gaii: `${name}#${ALICE}`, publicKey: `pk-${name}-${randomUUID()}`, trustScore: 50, morselBalance: 0,
    capabilities: [], defaultScopes: ['memory:read'], createdAt: now, lastSeen: now, registeredBy: 'alice',
  } as never);
}
const remove = (name = 'scout', closeMcpSessions: () => number = () => 0) =>
  removeAgent({ storage, config, closeMcpSessions }, { owner: 'alice', principal: 'alice', ownerInPerson: true }, name);
const entries = async () => (((await storage.getMemory(SYSTEM, LEFT))?.value as { agents?: { gaii: string; createdAt?: string; steps: string[] }[] } | undefined)?.agents ?? []);
const put = (key: string, value: unknown) => storage.setMemory({ key, ownerGaii: ALICE, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: AT, updatedAt: AT } as never);
const KEY = agentKeyRecord('openrouter', 'scout');
/** What the owner and bob gave scout: a limit on a server, a role in an app's service, an AI key. */
async function give(tools = ['list_issues']): Promise<void> {
  await putMcpGrant(storage, {
    type: 'aimeat:McpGrant', ownerGhii: ALICE, server: 'tickets', serverId: 'srv-1', grantee: SCOUT, tools, expires: null, grantedBy: ALICE, grantedAt: new Date().toISOString(),
  });
  await updateMscRoles(storage, 'app-1', cur => ({ ...cur, grants: [{ service: 'mail', role: 'reader', subject: { kind: 'agent' as const, id: SCOUT }, by: BOB, at: AT }] }));
  await put(KEY, { sealed: 'x' });
}
const given = async () => ({
  limits: (await listMcpGrants(storage, ALICE)).map(g => g.tools),
  roles: (await readMscRoles(storage, 'app-1'))?.grants.map(g => g.subject.id) ?? [],
  key: !!await storage.getMemory(ALICE, KEY),
});
const ALL = { limits: [['list_issues']], roles: [SCOUT], key: true };
const NOTHING = { limits: [], roles: [], key: false };
const token = (iatMs = Date.now()) => ({ sub: SCOUT, owner: 'alice', roles: ['agent'], iatMs, iat: Math.floor(iatMs / 1000) }) as never;
/** The owner approves a device that asks for the name. */
async function approve(name = 'scout') {
  const now = new Date();
  const request = {
    deviceCode: randomUUID(), userCode: randomUUID().slice(0, 9), ownerName: 'alice', agentName: name, status: 'pending',
    createdAt: now.toISOString(), expiresAt: new Date(now.getTime() + 600_000).toISOString(), pollInterval: 5, mode: 'interactive',
  } as DeviceAuthorizationRecord;
  await storage.createDeviceAuth(request);
  return approveDeviceAuth(config, storage, request, 'alice', ['memory:read'], undefined);
}
/** The write of the app's role record fails until the answer is called. */
function rolesFail(): () => void {
  const real = storage.setMemoryIfVersion.bind(storage);
  const warn = vi.spyOn(logger, 'warn').mockImplementation(() => logger);
  const spy = vi.spyOn(storage, 'setMemoryIfVersion').mockImplementation(async (rec, v) => {
    if (rec.key.includes('app-1')) throw new Error('SQLITE_BUSY: database is locked');
    return real(rec, v);
  });
  return () => { spy.mockRestore(); warn.mockRestore(); };
}

beforeAll(async () => {
  const keys = await generateKeyPair();
  await initNodeKeys(keys.publicKey, keys.privateKey);
});
beforeEach(async () => {
  setThisNodeId(NODE);
  bindStopState(NO_STOPS);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test', maxAgentScopes: ['*'] } as AimeatConfig;
  for (const name of ['alice', 'bob']) {
    await storage.createOwner({ name, displayName: name, publicKey: `pk-${name}`, roles: ['owner'], createdAt: AT } as never);
    await storage.createGHII({ username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, ownerName: name, verificationLevel: 0, totpEnabled: false, createdAt: AT, updatedAt: AT } as never);
  }
  await agent();
  await give();
});
afterEach(() => { vi.restoreAllMocks(); });

describe('the order', () => {
  it('the entry stands with every step open when the record goes, and what names the agent is cleared after it', async () => {
    const made = (await storage.getAgent(SCOUT))!.createdAt;
    const seen: Record<string, unknown> = {};
    const realDelete = storage.deleteAgent.bind(storage);
    vi.spyOn(storage, 'deleteAgent').mockImplementation(async (gaii, madeAt) => {
      seen.before = { given: await given(), entry: (await entries()).map(e => [e.gaii, e.createdAt, e.steps.length > 25]), madeAt };
      return realDelete(gaii, madeAt);
    });
    const realList = storage.listCapabilities.bind(storage);
    vi.spyOn(storage, 'listCapabilities').mockImplementation(async o => {
      seen.during = { agent: await storage.getAgent(SCOUT), open: (await entries())[0]?.steps.includes('mcp grants'), finished: (await entries())[0]?.steps.includes('company pages') };
      return realList(o);
    });
    expect(await remove()).toMatchObject({ ok: true, data: { name: 'scout' } });
    expect(seen.before).toEqual({ given: ALL, entry: [[SCOUT, made, true]], madeAt: made });
    expect(seen.during).toEqual({ agent: null, open: true, finished: false });
    expect(await given()).toEqual(NOTHING);
    expect(await entries()).toEqual([]);
  });

  it('right after the delete no credential of it works and its open connections are closed', async () => {
    const issued = Date.now();
    const inAnHour = new Date(Date.now() + 3_600_000).toISOString();
    await storage.createSession({ sessionId: 's-1', gaii: SCOUT, owner: 'alice', issuedAt: AT, expiresAt: inAnHour } as never);
    await tick();
    let closedWhen: unknown;
    const out = await remove('scout', () => { closedWhen = 'called'; return 2; });
    expect(out).toMatchObject({ ok: true, data: { sessions_revoked: 1, mcp_sessions_closed: 2 } });
    expect(closedWhen).toBe('called');
    // An MCP OAuth access token carries no session row; a refresh asks grantCutRefusal.
    expect(await agentGone(storage, token(issued))).toBe(true);
    const refresh = () => grantCutRefusal(storage, SCOUT, { ms: issued, exact: true });
    expect(await refresh()).toMatchObject({ ok: false });
    expect(await storage.isSessionRevoked('s-1')).toBe(true);
    // Nor for a later agent of the name.
    await agent();
    expect(await agentGone(storage, token(issued))).toBe(true);
    expect(await refresh()).toMatchObject({ ok: false });
  });

  it('forty removals at the same moment all finish and leave no entry', async () => {
    const names = Array.from({ length: 40 }, (_, i) => `helper-${i}`);
    for (const n of names) await agent(n);
    const out = await Promise.all(names.map(n => remove(n)));
    expect(out.filter(r => !r.ok)).toEqual([]);
    expect((await storage.getAgentsByOwner('alice')).map(a => a.name)).toEqual(['scout']);
    expect(await entries()).toEqual([]);
  }, 60_000);
});

describe('a removal that stopped', () => {
  it('when the delete fails, the agent has everything it had and no entry stands', async () => {
    const before = await storage.getAgent(SCOUT);
    vi.spyOn(storage, 'deleteAgent').mockImplementationOnce(async () => { throw new Error('SQLITE_BUSY: database is locked'); });
    await expect(remove()).rejects.toThrow(/SQLITE_BUSY/);
    expect(await storage.getAgent(SCOUT)).toEqual(before);
    expect(await given()).toEqual(ALL);
    expect(await entries()).toEqual([]);
    await tick();
    expect(await agentGone(storage, token())).toBe(false);
    // A start of the node leaves it, and Remove again starts from the beginning.
    await runOnceOnlyKeepSteps(storage, config);
    expect(await given()).toEqual(ALL);
    expect(await remove()).toMatchObject({ ok: true });
    expect(await given()).toEqual(NOTHING);
  });

  it('when the store says the delete failed but the record is gone, the removal goes on', async () => {
    const real = storage.deleteAgent.bind(storage);
    vi.spyOn(storage, 'deleteAgent').mockImplementationOnce(async (gaii, madeAt) => { await real(gaii, madeAt); throw new Error('connection terminated'); });
    expect(await remove()).toMatchObject({ ok: true });
    expect(await given()).toEqual(NOTHING);
    expect(await entries()).toEqual([]);
  });

  it('when the entry cannot be written, nothing changes', async () => {
    const real = storage.createMemoryIfAbsent.bind(storage);
    vi.spyOn(storage, 'createMemoryIfAbsent').mockImplementation(async rec => {
      if (rec.key === LEFT) throw new Error('SQLITE_BUSY: database is locked');
      return real(rec);
    });
    await expect(remove()).rejects.toThrow(/SQLITE_BUSY/);
    expect(await storage.getAgent(SCOUT)).not.toBeNull();
    expect(await given()).toEqual(ALL);
  });

  it('when the process ended before the delete, the next start drops the entry and the agent lives', async () => {
    let reached!: () => void;
    const atDelete = new Promise<void>(r => { reached = r; });
    vi.spyOn(storage, 'deleteAgent').mockImplementationOnce(() => { reached(); return new Promise(() => { /* the process ended here */ }); });
    void remove();
    await atDelete;
    expect((await entries()).map(e => e.gaii)).toEqual([SCOUT]);
    await clearRemovedAgentGrantsOnce(storage, config);
    expect(await entries()).toEqual([]);
    expect(await given()).toEqual(ALL);
    expect(await storage.getAgent(SCOUT)).not.toBeNull();
  });

  /** A removal whose process ended inside its clearing, once the record was gone. */
  async function endedAfterDelete(): Promise<void> {
    let reached!: () => void;
    const inside = new Promise<void>(r => { reached = r; });
    vi.spyOn(storage, 'listCapabilities').mockImplementationOnce(() => { reached(); return new Promise(() => { /* the process ended here */ }); });
    void remove();
    await inside;
    expect(await storage.getAgent(SCOUT)).toBeNull();
    expect((await entries()).map(e => e.gaii)).toEqual([SCOUT]);
    expect((await given()).limits).toEqual([['list_issues']]);
  }

  it('when it ended after the delete, the next start finishes it, the schedules made for it included', async () => {
    await clearRemovedAgentGrantsOnce(storage, config);
    await endedAfterDelete();
    expect(await clearRemovedAgentGrantsOnce(storage, config)).toEqual({ cleared: [SCOUT] });
    expect(await given()).toEqual(NOTHING);
    expect(await entries()).toEqual([]);
  });

  it('when it ended after the delete, the owner approving the name finishes it first: the new agent holds nothing of the old one', async () => {
    await endedAfterDelete();
    expect(await approve()).toMatchObject({ ok: true, existing: false });
    expect(await given()).toEqual(NOTHING);
    expect(await entries()).toEqual([]);
  });
});

describe('a name whose removed agent has a step still open', () => {
  it('a step that gives something: the approval is refused with a retry, nothing is made, and the next press works', async () => {
    const restore = rolesFail();
    expect(await remove()).toMatchObject({ ok: true });
    expect((await entries()).map(e => e.steps)).toEqual([['service roles']]);
    expect(await approve()).toMatchObject({ ok: false, status: 503, code: 'RETRY', message: expect.stringContaining('scout') });
    expect(await storage.getAgent(SCOUT)).toBeNull();
    // Another name is free all the time.
    expect(await approve('painter')).toMatchObject({ ok: true });
    restore();
    expect(await approve()).toMatchObject({ ok: true, existing: false });
    expect(await given()).toEqual(NOTHING);
  });

  it('a step that gives nothing: the agent is made, and what is left of the entry goes at the next start', async () => {
    await clearRemovedAgentGrantsOnce(storage, config);
    await put(agentRefusalsKey('scout'), { entries: [] });
    vi.spyOn(logger, 'warn').mockImplementation(() => logger);
    const real = storage.deleteMemory.bind(storage);
    const spy = vi.spyOn(storage, 'deleteMemory').mockImplementation(async (o, k, by) => {
      if (k === agentRefusalsKey('scout')) throw new Error('SQLITE_BUSY: database is locked');
      return real(o, k, by);
    });
    const realOnVersion = storage.deleteMemoryIfVersion.bind(storage);
    const spyOnVersion = vi.spyOn(storage, 'deleteMemoryIfVersion').mockImplementation(async (o, k, version, by) => {
      if (k === agentRefusalsKey('scout')) throw new Error('SQLITE_BUSY: database is locked');
      return realOnVersion(o, k, version, by);
    });
    expect(await remove()).toMatchObject({ ok: true });
    expect((await entries()).map(e => e.steps)).toEqual([['refusals']]);
    expect(await approve()).toMatchObject({ ok: true, existing: false });
    spy.mockRestore();
    spyOnVersion.mockRestore();
    await clearRemovedAgentGrantsOnce(storage, config);
    expect(await entries()).toEqual([]);
    expect(await storage.getAgent(SCOUT)).not.toBeNull();
  });

  it('the person\'s chat and an agent of another home are held the same way, and come when the step is done', async () => {
    const chat = (await ensureChatAgent(storage, config, 'alice')).gaii;
    const home = { account: 'alice', homeAgent: 'claude#alice@home-node', homeNode: 'home-node', scopes: ['memory:read'] };
    const relay = (await ensureRelayAgent(storage, config, home)).gaii;
    await updateMscRoles(storage, 'app-1', cur => ({ ...cur, grants: [chat, relay].map(id => ({ service: 'mail', role: 'reader', subject: { kind: 'agent' as const, id }, by: BOB, at: AT })) }));
    const restore = rolesFail();
    expect(await remove('chat')).toMatchObject({ ok: true });
    expect(await remove(relay.split('#')[0])).toMatchObject({ ok: true });
    await expect(ensureChatAgent(storage, config, 'alice')).rejects.toThrow(/try again/i);
    await expect(ensureRelayAgent(storage, config, home)).rejects.toThrow(/try again/i);
    restore();
    expect(await ensureChatAgent(storage, config, 'alice')).toMatchObject({ gaii: chat, created: true });
    expect((await ensureRelayAgent(storage, config, home)).gaii).toBe(relay);
    expect((await given()).roles).toEqual([]);
  });

  it('a home move that brings the name and a restored backup are held the same way', async () => {
    const deps = { storage, config, peers: new Map() };
    const moved = [{ name: 'scout', public_key: 'pk-moved', scopes: ['memory:read'] }, { name: 'painter', public_key: 'pk-painter', scopes: [] }];
    const old = await storage.getAgent(SCOUT);
    const actor = { operatorGhii: BOB, actorGaii: BOB, inPerson: true, config };
    const bring = () => restoreBackup(storage, { agents: [old] }, actor);
    const restore = rolesFail();
    expect(await remove()).toMatchObject({ ok: true });
    expect(await movedNamesHeld(deps, 'alice', moved)).toMatchObject({ ok: false, status: 503, code: 'RETRY' });
    expect(await makeAgents(deps, 'alice', moved)).toBe(1);
    expect(JSON.stringify(await bring())).toMatch(/try again/i);
    expect(await storage.getAgent(SCOUT)).toBeNull();
    restore();
    expect(await movedNamesHeld(deps, 'alice', moved)).toBeNull();
    expect(await given()).toEqual(NOTHING);
    await bring();
    // The agent is back, and its old key is not: its owner connects it again.
    expect((await storage.getAgent(SCOUT))?.publicKey).toBeTruthy();
    expect((await storage.getAgent(SCOUT))?.publicKey).not.toBe(old!.publicKey);
    expect(await given()).toEqual(NOTHING);
  });

  it('every file that makes an agent asks for the name first', () => {
    const root = new URL('../../src', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
    const files = (readdirSync(root, { recursive: true }) as string[]).filter(f => f.endsWith('.ts') && !f.replaceAll('\\', '/').startsWith('storage/'));
    const without = files.filter(f => {
      const code = readFileSync(join(root, f), 'utf8').split('\n').filter(l => !/^\s*(\*|\/\/)/.test(l)).join('\n');
      return /\b(storage\.createAgent|storeNewAgent)\(/.test(code) && !/\b(removedNameRefusal|holdNameFree|movedNamesHeld)\(/.test(code);
    }).map(f => f.replaceAll('\\', '/')).sort();
    // `__genesis__` belongs to no account, so no removal ever leaves an entry for it. storeNewAgent itself
    // (agent-limit.ts) is what the other files call, and each of them asks for the name, the key move
    // through movedNamesHeld.
    expect(without).toEqual(['services/agent/agent-limit.ts', 'services/genesis/catalogue-entries.ts']);
  });
});

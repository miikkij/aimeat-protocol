/**
 * @file test/unit/compliance-integrity-fixture.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the compliance-integrity-*.test.ts suites share: a node in memory with an operator
 *   (op) and three account holders, callers in person and through an agent, and the helpers that add an
 *   app, its data map and an organism. Security review portion 52.
 * @structure NODE · DAY_AGO · node() · person() · agentOf() · addApp() · dataMap() · row() · putMap() · addOrganism() · addMember()
 * @usage const n = await node(); await writeDocOp(n.deps, person('op', true), 'requests', { scope: 'node' }, { items: [] });
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (security review portion 52).
 */
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { OperatorCaller } from '../../src/services/operator/principal.js';
import { appDataMapKey } from '../../src/services/data-map-record/data-map-types.js';

export const NODE = 'test-node';
export const DAY_AGO = new Date(Date.now() - 86_400_000).toISOString();

export interface TestNode { storage: Storage; config: AimeatConfig; deps: { storage: Storage; config: AimeatConfig } }

/** A node in memory with the operator `op` and the account holders alice, bob and carol. */
export async function node(over: Partial<AimeatConfig> = {}): Promise<TestNode> {
  const storage = new SqliteStorage(':memory:') as unknown as Storage;
  const config: AimeatConfig = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test', ...over };
  for (const name of ['op', 'alice', 'bob', 'carol']) {
    await storage.createOwner({
      name, displayName: name, publicKey: `pk-${name}`, roles: name === 'op' ? ['owner', 'operator'] : ['owner'], createdAt: DAY_AGO,
    } as never);
  }
  return { storage, config, deps: { storage, config } };
}

/** An account holder signed in themselves; `operator` for the one who runs the node. */
export const person = (name: string, operator = false): OperatorCaller => ({
  sub: `${name}@${NODE}`, owner: name, roles: operator ? ['owner', 'operator'] : ['owner'], scopes: [],
});

/** An agent of `name` that holds both compliance permissions. */
export const agentOf = (name: string): OperatorCaller => ({
  sub: `claude#${name}@${NODE}`, owner: name, roles: ['agent'], scopes: ['compliance:read', 'compliance:write'],
});

export async function addApp(storage: Storage, owner: string, filename: string, over: Record<string, unknown> = {}, manifest: Record<string, unknown> = {}): Promise<void> {
  const data = Buffer.from('<html></html>');
  await storage.createApp({
    ownerGaii: `${owner}@${NODE}`, ownerName: owner, filename, versionNumber: 1,
    manifest: { name: filename, description: 'd', version: '1.0.0', author: owner, category: 'tool', tags: [], ...manifest },
    mimeType: 'text/html', size: data.length, data, createdAt: DAY_AGO, ...over,
  } as never);
}

/** One family of records of a data map: names others in the shared place can read. */
export const row = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  what: 'contacts.*', holds: 'names', kind: 'register', usedFor: 'shown-as-a-list', where: 'workspace', owner: 'the-organism',
  readers: 'workspace-readers', writers: ['person-in-the-ui'], shape: 'one-per-thing', keptFor: 'until-deleted', lossRisk: 'only-copy',
  personalData: 'yes', why: 'w', domains: [], ...over,
});

export const dataMap = (held: unknown[], over: Record<string, unknown> = {}): Record<string, unknown> => ({
  spec: 'aimeat.datamap/2', what: 'A tool.', usedFor: 'Reaching colleagues.', form: 'group', arrangement: 'One.', machinery: [],
  leaves: [], elsewhere: [], source: 'declared', at: DAY_AGO, held, ...over,
});

/** The app's data map; `name` is its filename without the extension. */
export async function putMap(storage: Storage, owner: string, name: string, value: unknown): Promise<void> {
  const cur = await storage.getMemory(`${owner}@${NODE}`, appDataMapKey(name));
  await storage.setMemory({
    ownerGaii: `${owner}@${NODE}`, key: appDataMapKey(name), visibility: 'public', tags: ['datamap'], ttlHours: null,
    version: (cur?.version ?? 0) + 1, createdAt: DAY_AGO, updatedAt: DAY_AGO, value,
  } as never);
}

export async function addOrganism(storage: Storage, id: string, creator: string): Promise<void> {
  await storage.createOrganism({
    id, name: id, description: 'x', type: 'project', interests: [], creatorGhii: creator, createdBy: creator, owners: [creator], admins: [],
    members: [creator], agentGaiis: [], boardId: `b-${id}`, joinPolicy: 'invite_only', maxMembers: 50, visibility: 'private',
    moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: `organism.${id}`,
    createdAt: DAY_AGO, updatedAt: DAY_AGO,
  } as never);
  await addMember(storage, id, creator, 'creator');
}

export async function addMember(storage: Storage, organismId: string, name: string, role: 'creator' | 'admin' | 'member' = 'member'): Promise<void> {
  await storage.createMembership({ id: `m-${organismId}-${name}`, organismId, ghii: name, role, status: 'active', joinedAt: DAY_AGO } as never);
}

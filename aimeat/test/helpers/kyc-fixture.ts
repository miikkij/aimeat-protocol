/**
 * @file test/helpers/kyc-fixture.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An obliged organism on an in-memory node, with its compliance officer, a staff member and
 *   an admin, and sanctions lists put straight into the store, for the unit tests of services/kyc/.
 * @structure kycFixture() · addAccount() · storeList() · KycFixture
 * @usage const f = await kycFixture(); await storeList(f, 'un', [{ id: '1', names: ['Zeno Quastel'] }]);
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 44).
 */
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { OrganismMembershipRecord, OrganismRecord } from '../../src/storage/types/organisms-federation.js';
import type { AimeatConfig } from '../../src/config.js';
import { callerFromAuth, type CallerContext } from '../../src/services/caller-context.js';
import { writeDoc } from '../../src/services/compliance-record/docs.js';
import { writeSettings } from '../../src/services/kyc/store.js';
import { saveList } from '../../src/services/kyc/screening/store.js';
import type { SanctionsEntry, SanctionsSource } from '../../src/services/kyc/screening/internal/index.js';

export const NODE = 'node-kyc';

export interface KycFixture {
  storage: Storage;
  config: AimeatConfig;
  deps: { storage: Storage; config: AimeatConfig };
  org: string;
  /** The creator and the compliance officer. */
  alice: CallerContext;
  /** Staff. */
  bob: CallerContext;
  person(name: string): CallerContext;
}

/** An account of this node, with the operator's role when asked. */
export async function addAccount(storage: Storage, name: string, createdAt: string, roles: string[] = ['owner']): Promise<void> {
  await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles, createdAt } as never);
}

/** The operator's official sources are configured (both lists are expected); nothing is fetched. */
export async function kycFixture(over: Partial<AimeatConfig> = {}): Promise<KycFixture> {
  const storage = new SqliteStorage(':memory:') as unknown as Storage;
  const config = { nodeId: NODE, amlMode: 'owners', kycAi: 'local', kycSanctionsSources: '', ...over } as unknown as AimeatConfig;
  const org = 'org-kyc';
  const stamp = new Date().toISOString();
  await storage.createOrganism({
    id: org, name: 'Kyc Office', description: 'x', type: 'project', interests: [], creatorGhii: 'alice', createdBy: 'alice', owners: ['alice'],
    admins: ['alice'], members: ['alice', 'bob'], agentGaiis: [], boardId: 'b1', joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
    moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: `organism.${org}`, createdAt: stamp, updatedAt: stamp,
  } as unknown as OrganismRecord);
  for (const name of ['alice', 'bob']) await addAccount(storage, name, stamp);
  for (const [ghii, role] of [['alice', 'creator'], ['bob', 'member']] as const) {
    await storage.createMembership({ id: `m-${ghii}`, organismId: org, ghii, role, status: 'active', joinedAt: stamp } as OrganismMembershipRecord);
  }
  await writeDoc(storage, NODE, 'aml', { kind: 'organism', organismId: org }, { items: [{ id: 'decl', type: 'declaration', legalName: 'Kyc Oy', businessId: '1-1', sector: 'accounting', complianceOfficer: 'alice', scope: 'x', answerSources: [], stamp: { at: stamp, by: 'alice' } }] } as never, `alice@${NODE}`);
  await writeSettings(storage, NODE, org, (c) => ({ ...c, officers: [`alice@${NODE}`], staff: [`bob@${NODE}`] }));
  const person = (name: string) => callerFromAuth({ sub: name, owner: name, roles: ['owner'], scopes: [] }, NODE, storage);
  return { storage, config, deps: { storage, config }, org, alice: person('alice'), bob: person('bob'), person };
}

/** Store a list as the daily fetch does. */
export async function storeList(
  f: KycFixture, source: SanctionsSource, entries: Array<Partial<SanctionsEntry> & { id: string; names: string[] }>,
  opts: { version?: string; fetchedAt?: string } = {},
): Promise<void> {
  const full = entries.map((e): SanctionsEntry => ({ source, kind: 'person', birthDates: [], countries: [], programme: 'TEST', ...e }));
  await saveList(f.storage, f.config.nodeId, {
    source, version: opts.version ?? `v-${Math.random().toString(36).slice(2, 12)}`, fetchedAt: opts.fetchedAt ?? new Date().toISOString(), entries: full,
  }, 'https://lists.example/test');
}

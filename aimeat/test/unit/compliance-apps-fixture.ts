/**
 * @file test/unit/compliance-apps-fixture.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A store with accounts, apps and data maps for the tests of the compliance reads.
 * @structure ComplianceStore · complianceStore() · personalRow()
 * @usage const s = await complianceStore(); await s.app('alice', 'shop.html', { map: { held: [] } });
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (security review portion 52).
 */
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { MemoryRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { systemGhiiFor } from '../../src/services/compliance-record/register.js';
import { appDataMapKey } from '../../src/services/data-map-record/data-map-types.js';

export const NODE = 'compliance-reads';
export const ghii = (name: string): string => `${name}@${NODE}`;

/** A row of personal data the whole node can read. */
export const personalRow = (what: string, over: Record<string, unknown> = {}): Record<string, unknown> => ({
  what, holds: what, kind: 'user-written', usedFor: 'user-returns-to-read', where: 'owner-memory-public', owner: 'person',
  readers: 'anyone', writers: ['the-app-for-the-person'], shape: 'one-record', keptFor: 'until-deleted',
  lossRisk: 'only-copy', personalData: 'yes', why: '', ...over,
});

export interface ComplianceStore {
  storage: Storage;
  config: AimeatConfig;
  person(name: string, over?: Record<string, unknown>): Promise<void>;
  /** An app of `owner`. `map` is stored as given, over a valid data map; without it the app has none. */
  app(owner: string, filename: string, over?: { map?: Record<string, unknown>; posture?: Record<string, unknown> }): Promise<void>;
  /** A shared place with its members and their roles, the creator first. */
  place(id: string, members: Array<[name: string, role: string]>): Promise<void>;
  /** Put a value under a key of the node's own account. */
  system(key: string, value: unknown): Promise<void>;
  systemValue(key: string): Promise<any>;
}

export async function complianceStore(): Promise<ComplianceStore> {
  setThisNodeId(null);
  const at = new Date().toISOString();
  const config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test' } as AimeatConfig;
  const storage = new SqliteStorage(':memory:') as unknown as Storage;
  const put = (ownerGaii: string, key: string, value: unknown): Promise<unknown> => storage.setMemory({
    key, ownerGaii, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at,
  } as MemoryRecord);
  return {
    storage, config,
    async person(name, over = {}) {
      await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at, ...over } as never);
      await storage.createGHII({ ghii: ghii(name), username: name, nodeId: NODE, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at } as never);
    },
    async app(owner, filename, { map, posture } = {}) {
      const data = Buffer.from(`<!doctype html><title>${filename}</title>`);
      await storage.createApp({
        ownerGaii: ghii(owner), ownerName: owner, filename, versionNumber: 1,
        manifest: { name: filename, description: 'd', version: '1.0.0', author: owner, category: 'tool', tags: [], ...(posture ? { aiPosture: posture } : {}) } as never,
        mimeType: 'text/html', size: data.length, data, createdAt: at,
      });
      if (map) {
        await put(ghii(owner), appDataMapKey(filename.replace(/\.html$/, '')), {
          spec: 'aimeat.datamap/2', what: 'an app', usedFor: 'things', form: 'one-person', arrangement: '', machinery: [], leaves: [],
          held: [], elsewhere: [], source: 'declared', at, ...map,
        });
      }
    },
    async place(id, members) {
      const names = members.map(([n]) => n);
      await storage.createOrganism({
        id, name: `Place ${id}`, description: 'x', type: 'project', interests: [], creatorGhii: names[0], createdBy: names[0], owners: [names[0]],
        admins: [], members: names, agentGaiis: [], boardId: `b-${id}`, joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
        moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false },
        memoryNamespace: `organism.${id}`, createdAt: at, updatedAt: at,
      } as never);
      for (const [name, role] of members) {
        await storage.createMembership({ id: `m-${id}-${name}`, organismId: id, ghii: name, role, status: 'active', joinedAt: at } as never);
      }
    },
    async system(key, value) { await put(systemGhiiFor(NODE), key, value); },
    async systemValue(key) { return (await storage.getMemory(systemGhiiFor(NODE), key))?.value; },
  };
}

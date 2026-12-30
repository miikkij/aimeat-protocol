/**
 * @file test/unit/organism-content-test-kit.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the unit files share that store an organism's records as they are, past every
 *   check of a route, and read them back through a service: one organism, one memory record.
 * @structure NODE · AT · ghii · memoryRow · organismOf
 * @usage
 *   await s.createOrganism(organismOf('org-1', 'bob', ['alice']));
 *   await s.setMemory(memoryRow('bob', 'organism.org-1.meta.team', value));
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98).
 */
import type { MemoryRecord, OrganismRecord } from '../../src/storage/interface.js';

export const NODE = 'stored-records';
export const AT = '2026-12-01T10:00:00.000Z';
export const ghii = (name: string): string => (name.includes('@') || name.startsWith('ext:') ? name : `${name}@${NODE}`);

/** One stored record of `owner` (an account's name, an identity or an extension's namespace). */
export function memoryRow(owner: string, key: string, value: unknown, more: Partial<MemoryRecord> = {}): MemoryRecord {
  return { key, ownerGaii: ghii(owner), value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: AT, updatedAt: AT, ...more } as MemoryRecord;
}

/** An organism `owner` leads, with these accounts as its other members. */
export function organismOf(id: string, owner: string, members: string[] = [], more: Partial<OrganismRecord> = {}): OrganismRecord {
  return {
    id, name: id, description: '', type: 'project', interests: [], creatorGhii: owner, createdBy: owner, owners: [owner], admins: [owner],
    members: [owner, ...members], agentGaiis: [], boardId: `board-${id}`, joinPolicy: 'invite_only', maxMembers: 50, visibility: 'private',
    moderationConfig: {}, memoryNamespace: `organism.${id}`, createdAt: AT, updatedAt: AT, ...more,
  } as unknown as OrganismRecord;
}

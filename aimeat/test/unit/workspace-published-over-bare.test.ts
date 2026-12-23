/**
 * @file test/unit/workspace-published-over-bare.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A record written before versions has a key without a suffix, and its version number
 *   counts every write it ever had. Publishing the record makes a `.latest` copy that starts at 1. The
 *   published copy is the one a read answers with, whatever the two version numbers are:
 *   - readWorkspaceOp, the index and a batch-open, also when another member holds the old copy;
 *   - a draft written and published through the tools' own operations is what the next read gives;
 *   - a record that has only the old copy still reads as published.
 * @structure fixture · cases
 * @usage cd aimeat && pnpm exec vitest run test/unit/workspace-published-over-bare.test.ts
 * @version-history
 *   2026-12-24 — Initial.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { MemoryRecord, OrganismRecord, OrganismMembershipRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { readerForAgent } from '../../src/services/classification/reader.js';
import { publishWorkspaceOp, readWorkspaceOp, writeWorkspaceDraftsOp } from '../../src/services/workspace/tool-ops.js';

const N = 'n';
const ALICE = `alice@${N}`;
const BOB = `bob@${N}`;
const AGENT = `claude#${ALICE}`;
const ORG = 'o1';
const ROOT = `organism.${ORG}.w.ws1`;
const OLD = '2026-09-01T12:00:00.000Z';
const NEW = '2026-12-01T12:00:00.000Z';

function mem(ownerGaii: string, key: string, value: unknown, version = 1, at = OLD): MemoryRecord {
  return { key, ownerGaii, value, visibility: 'private', tags: [], ttlHours: null, version, createdAt: OLD, updatedAt: at };
}

interface Entry { id: string; title: string; version: number; published: boolean; has_draft: boolean }
interface Item { id: string; value: { title: string; markdown?: string }; published: boolean; _version: number; draft?: unknown }

describe('the published copy of a workspace record wins over its copy from before versions', () => {
  let storage: SqliteStorage;
  let config: AimeatConfig;
  const deps = () => ({ storage, config });
  const caller = { principal: AGENT, ownerName: 'alice', ownerGhii: ALICE, writerGaii: AGENT, roles: ['owner'] };

  const indexOf = async (space: string): Promise<Entry[]> => {
    const r = await readWorkspaceOp(deps(), caller, { organismId: ORG, ws: 'ws1', reader: readerForAgent(deps(), AGENT) });
    if (!r.ok) throw new Error(r.message);
    return (r.data as { index: Record<string, Entry[]> }).index[space];
  };
  const open = async (id: string): Promise<Item> => {
    const r = await readWorkspaceOp(deps(), caller, { organismId: ORG, ws: 'ws1', ids: [id], reader: readerForAgent(deps(), AGENT) });
    if (!r.ok) throw new Error(r.message);
    return (r.data as { items: Item[] }).items[0];
  };

  beforeEach(async () => {
    storage = new SqliteStorage(':memory:');
    config = { ...loadConfig().config, nodeId: N };
    for (const name of ['alice', 'bob']) {
      await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: OLD });
      await storage.createGHII({ username: name, nodeId: N, ghii: `${name}@${N}`, displayName: name, ownerName: name, verificationLevel: 0, totpEnabled: false, createdAt: OLD, updatedAt: OLD } as never);
    }
    await storage.createAgent({ name: 'claude', owner: 'alice', gaii: AGENT, capabilities: [], publicKey: 'pk', trustScore: 50, morselBalance: 0, createdAt: OLD, lastSeen: OLD } as never);
    await storage.createOrganism({
      id: ORG, name: 'Org', description: 'x', type: 'project', interests: [], creatorGhii: ALICE, createdBy: ALICE, owners: [ALICE],
      admins: [ALICE], members: [ALICE, BOB], agentGaiis: [], boardId: 'b1', joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
      moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false },
      memoryNamespace: `organism.${ORG}`, createdAt: OLD, updatedAt: OLD,
    } as OrganismRecord);
    await storage.createMembership({ id: 'm-alice', organismId: ORG, ghii: 'alice', role: 'creator', status: 'active', joinedAt: OLD } as OrganismMembershipRecord);
    await storage.createMembership({ id: 'm-bob', organismId: ORG, ghii: 'bob', role: 'member', status: 'active', joinedAt: OLD } as OrganismMembershipRecord);
    await storage.setMemory(mem(ALICE, `organism.${ORG}.meta.workspaces`, { workspaces: [{ id: 'ws1', name: 'Board', createdAt: OLD, createdBy: 'alice' }] }));
    await storage.setMemory(mem(ALICE, `${ROOT}.meta.manifest`, {
      manifestVersion: '1', name: 'Board', kind: 'project',
      objectTypes: [{ name: 'note', namespace: 'notes', mode: 'records' }, { name: 'page', namespace: 'pages', mode: 'document' }],
    }));
  });
  afterEach(() => { storage.close(); });

  it('a batch-open and the index answer with .latest at version 2, not the old copy at version 45', async () => {
    await storage.setMemory(mem(ALICE, `${ROOT}.pages.guide`, { title: 'Old text', markdown: 'old' }, 45, OLD));
    await storage.setMemory(mem(ALICE, `${ROOT}.pages.guide.latest`, { title: 'New text', markdown: 'new' }, 2, NEW));
    const item = await open('guide');
    expect(item.value).toEqual({ title: 'New text', markdown: 'new' });
    expect(item._version).toBe(2);
    expect(item.published).toBe(true);
    const entries = await indexOf('page');
    expect(entries.map(e => [e.id, e.title, e.version, e.published])).toEqual([['guide', 'New text', 2, true]]);
  });

  it('the order holds when another member holds the old copy, and when the old copy was written last', async () => {
    await storage.setMemory(mem(BOB, `${ROOT}.notes.a`, { title: 'Old, bob' }, 9, NEW));
    await storage.setMemory(mem(ALICE, `${ROOT}.notes.a.latest`, { title: 'Published, alice' }, 1, OLD));
    expect((await open('a')).value.title).toBe('Published, alice');
    expect((await indexOf('note'))[0].title).toBe('Published, alice');
  });

  it('a draft written and published through the operations is what the next read gives', async () => {
    await storage.setMemory(mem(ALICE, `${ROOT}.pages.guide`, { title: 'Old text', markdown: 'old' }, 45, OLD));
    const wrote = await writeWorkspaceDraftsOp(deps(), caller, { organismId: ORG, ws: 'ws1', space: 'page', id: 'guide', value: { title: 'New text', markdown: 'new' }, pipeline: 'test' });
    expect(wrote.ok).toBe(true);
    const published = await publishWorkspaceOp(deps(), caller, { organismId: ORG, ws: 'ws1', namespace: 'pages', id: 'guide' });
    expect(published.ok).toBe(true);
    if (!published.ok) return;
    const item = await open('guide');
    expect(item.value.markdown).toBe('new');
    // The version a caller sends back as expected_version is the published copy's own.
    expect(item._version).toBe(published.data.version);
    expect(item.draft).toBeUndefined();
  });

  it('a record that has only the old copy reads as published, with its draft beside it', async () => {
    await storage.setMemory(mem(ALICE, `${ROOT}.notes.b`, { title: 'Old, still the one' }, 12));
    await storage.setMemory(mem(ALICE, `${ROOT}.notes.b.draft`, { title: 'Being edited' }, 1, NEW));
    const item = await open('b');
    expect(item.value.title).toBe('Old, still the one');
    expect(item.published).toBe(true);
    expect(item.draft).toEqual({ title: 'Being edited' });
    expect((await indexOf('note')).map(e => [e.title, e.version, e.published, e.has_draft])).toEqual([['Old, still the one', 12, true, true]]);
  });

  it('two holders of the same copy: the fresher one, as before', async () => {
    await storage.setMemory(mem(ALICE, `${ROOT}.notes.c`, { title: 'Older of two' }, 3));
    await storage.setMemory(mem(BOB, `${ROOT}.notes.c`, { title: 'Fresher of two' }, 4));
    expect((await open('c')).value.title).toBe('Fresher of two');
  });
});

/**
 * @file test/unit/package-skill-tags.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description retagPackageSkillsOnce (services/packages/install/package-skill-tags.ts): a package skill
 *   whose tag names an install id no record has takes the id of the one install of its package that
 *   lists it; a skill two installs list keeps its tag; a skill whose tag names a stored install, and a
 *   skill of the owner's own, are not touched; the step runs once.
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { rmSync, existsSync } from 'node:fs';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage, PackageInstanceRecord, MemoryRecord } from '../../src/storage/interface.js';
import { manifestKey } from '../../src/services/skill/refs.js';
import { retagPackageSkillsOnce } from '../../src/services/packages/install/package-skill-tags.js';

const SQLITE_PATH = `./test/.package-skill-tags-${process.pid}.db`;
const AT = '2026-12-01T10:00:00.000Z';
const OWNER = 'alice@unit-node';
let storage: Storage;

const install = (groupId: string, skills: string[]): PackageInstanceRecord => ({
  id: randomUUID(), packageGroupId: groupId, packageVersion: 'v1', packageRecordId: randomUUID(),
  owner: 'alice', ownerGhii: OWNER, label: groupId, status: 'installed', mode: 'editable', autoUpdate: false,
  installedComponents: skills.map(s => ({ componentId: `skill-${s}`, type: 'skill' as const, registeredAs: s, originalHash: 'h', customized: false })),
  installedAt: AT, updatedAt: AT,
});

async function skill(name: string, tag?: { groupId: string; instanceId: string }): Promise<void> {
  const rec: MemoryRecord = {
    key: manifestKey(name), ownerGaii: OWNER, visibility: 'owner' as MemoryRecord['visibility'], tags: ['skill'], ttlHours: null,
    value: { name, description: name, files: [], ...(tag ? { fromPackage: { ...tag, author: 'bob@unit-node' } } : {}) },
    version: 1, createdAt: AT, updatedAt: AT,
  };
  await storage.createMemoryIfAbsent(rec);
}

const tagOf = async (name: string) => ((await storage.getMemory(OWNER, manifestKey(name)))?.value as { fromPackage?: { instanceId: string; author?: string } }).fromPackage;

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH });
});

afterAll(async () => {
  await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const suffix of ['', '-wal', '-shm']) {
    const p = SQLITE_PATH + suffix;
    if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch file */ } }
  }
});

describe('retagPackageSkillsOnce', () => {
  it('gives an orphaned tag the one listing install\'s id and leaves every other skill as it was', async () => {
    const one = await storage.createInstance(install('guide::bob', ['guide']));
    const twinA = await storage.createInstance(install('twin::bob', ['twin']));
    const twinB = await storage.createInstance(install('twin::bob', ['twin']));
    const right = await storage.createInstance(install('right::bob', ['right']));
    await skill('guide', { groupId: 'guide::bob', instanceId: 'never-stored-1' });
    await skill('twin', { groupId: 'twin::bob', instanceId: 'never-stored-2' });
    await skill('right', { groupId: 'right::bob', instanceId: right.id });
    // A skill of the owner's own whose name an install lists, and an orphan of another package.
    const mine = await storage.createInstance(install('mine::bob', ['mine', 'other']));
    await skill('mine');
    await skill('other', { groupId: 'elsewhere::carol', instanceId: 'never-stored-3' });

    const out = await retagPackageSkillsOnce(storage, { nodeId: 'unit-node' });
    expect(out).toEqual({ retagged: 1, ambiguous: 1 });
    expect(await tagOf('guide')).toEqual({ groupId: 'guide::bob', instanceId: one.id, author: 'bob@unit-node' });
    expect((await tagOf('twin'))?.instanceId).toBe('never-stored-2');
    expect((await tagOf('right'))?.instanceId).toBe(right.id);
    expect(await tagOf('mine')).toBeUndefined();
    expect((await tagOf('other'))?.instanceId).toBe('never-stored-3');
    const rec = await storage.getMemory(OWNER, manifestKey('guide'));
    expect([rec?.visibility, rec?.tags]).toEqual(['owner', ['skill']]);
    expect([twinA.id, twinB.id, mine.id].every(Boolean)).toBe(true);
  });

  it('runs once', async () => {
    expect(await retagPackageSkillsOnce(storage, { nodeId: 'unit-node' })).toBeNull();
  });
});

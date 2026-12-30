/**
 * @file test/unit/skill-stored-manifest.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A skill manifest is an ordinary memory record, so its value can be anything its writer
 *   stored. One such record in a workspace ended the skill list of every member of the organism, and one
 *   in any account stopped the start step that closes the older versions of skills that were made private,
 *   for every account after it (security review portion 98, V4-5 and V4-6).
 * @usage AIMEAT_VITEST_NO_LOCK=1 node node_modules/vitest/vitest.mjs run test/unit/skill-stored-manifest.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98).
 */
import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { MemoryRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { listSkills, listSkillLibrary, publishSkill, resolveSkillRef, setSkillVisibility } from '../../src/services/skills.js';
import { entryPointSkills, skillsBySituation } from '../../src/services/skill/skills-by-situation.js';
import { listedSkills } from '../../src/services/skill/mcp-entries.js';
import { closeVersionsOfNarrowedSkillsOnce, CLOSED_SKILL_VERSIONS_KEY } from '../../src/services/skill/versions-close-once.js';
import { boundSkillComponents, fetchSkillComponentContent, skillFileTargets } from '../../src/services/component/package-skill-component.js';
import { getAgentSkillLinks, linkSkillToAgent, resolveAgentSkills, unlinkSkillFromAgent } from '../../src/services/skill/agent-links.js';
import type { SkillAccessor } from '../../src/services/skill/types.js';

const NODE = 'aimeat-local-001-dev';
const at = (name: string) => `${name}@${NODE}`;
const HAN = '我能吞下玻璃而不傷身體';
const WS = 'organism.org1.w.ws1.skills.';

let config: AimeatConfig;
let storage: Storage;

const stamp = (n = 0) => new Date(Date.UTC(2026, 11, 1, 0, 0, n)).toISOString();
async function remember(owner: string, key: string, value: unknown, visibility: string, tags: unknown[] = [], n = 0): Promise<void> {
  await storage.setMemory({ key, ownerGaii: at(owner), value, visibility, tags, ttlHours: null, version: 1, createdAt: stamp(n), updatedAt: stamp(n) } as MemoryRecord);
}
const manifest = (name: string, description: string) => ({ type: 'skill', name, description, version: '1.0.3', files: [], publishedBy: at('bob'), createdAt: stamp(), updatedAt: stamp() });
const accessor = (name: string): SkillAccessor => ({ ownerName: name, sub: name, gaii: at(name) });
const md = (name: string, description: string, body = 'Do it.') => new Map([['SKILL.md', `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`]]);

beforeEach(async () => {
  setThisNodeId(NODE);
  config = { ...loadConfig().config, nodeId: NODE } as AimeatConfig;
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  for (const name of ['alice', 'bob']) {
    await storage.createGHII({ ghii: at(name), username: name, nodeId: NODE, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: stamp(), updatedAt: stamp() });
    await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: stamp() });
  }
  await storage.createOrganism({
    id: 'org1', name: 'Org', description: 'x', type: 'project', interests: [], creatorGhii: at('alice'), createdBy: at('alice'), owners: [at('alice')], admins: [at('alice'), at('bob')],
    members: [at('alice'), at('bob')], agentGaiis: [], boardId: 'b1', joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
    moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: 'organism.org1', createdAt: stamp(), updatedAt: stamp(),
  } as never);
  for (const ghii of ['alice', 'bob']) await storage.createMembership({ id: `m-${ghii}`, organismId: 'org1', ghii, role: ghii === 'alice' ? 'creator' : 'admin', status: 'active', joinedAt: stamp() } as never);
  await remember('alice', 'organism.org1.w.ws1.meta.manifest', { name: 'WS', objectTypes: [], defaultSpaceAccess: 'members', access: 'members' }, 'workspace');
});
afterEach(() => { vi.restoreAllMocks(); });

const odd: Array<[string, unknown]> = [
  ['null', null], ['a number', 5], ['a list', ['x']],
  ['every field of another type', { name: { a: 1 }, description: 5, version: 1, files: 5, metadata: 'x', binding: 7, supersededBy: {}, license: [], compatibility: 3, fromPackage: 'p', audience: 9, updatedAt: 5, createdAt: {} }],
  ['files of another type', { name: 'odd', description: 'd', version: '1.0.0', files: [null, 5, { path: 5 }, { path: 'a.md', size: 'x' }], updatedAt: stamp() }],
];

describe('a workspace skill record of another shape (V4-6)', () => {
  for (const [what, value] of odd) {
    it(`${what}: every member still lists the good skills, their own and the node's`, async () => {
      await remember('bob', `${WS}odd.manifest`, value, 'workspace', ['skill']);
      await remember('bob', `${WS}good.manifest`, manifest('good', `Prepares the offer. ${HAN}`), 'workspace', ['skill']);
      await publishSkill(storage, config, { scope: 'user', owner: 'alice', publisher: at('alice'), files: md('mine', 'My own guide') });
      const library = await listSkillLibrary(storage, config, accessor('alice'));
      const good = library.workspace.find(s => s.name === 'good');
      expect(good).toMatchObject({ ref: 'ws:org1/ws1/good', description: `Prepares the offer. ${HAN}`, version: '1.0.3' });
      expect(library.user.map(s => s.name)).toEqual(['mine']);
      const mcp = await listedSkills(storage, config, accessor('alice'), { canList: true });
      expect(mcp.map(s => s.name)).toEqual(expect.arrayContaining(['mine', 'good']));
      expect(entryPointSkills(await listSkills(storage, config, 'workspace', accessor('alice'), undefined, { org: 'org1', ws: 'ws1' }), config).map(s => s.name)).toContain('good');
      for (const s of library.workspace) expect([typeof s.name, typeof s.description, typeof s.version, Array.isArray(s.files), typeof s.updatedAt]).toEqual(['string', 'string', 'string', true, 'string']);
    });

    it(`${what}, newer than another member's good copy of the same skill`, async () => {
      await remember('alice', `${WS}plan.manifest`, manifest('plan', 'Plans the week'), 'workspace', ['skill'], 1);
      await remember('bob', `${WS}plan.manifest`, value, 'workspace', ['skill'], 2);
      const library = await listSkillLibrary(storage, config, accessor('alice'));
      expect(library.workspace).toHaveLength(1);
      expect(library.workspace[0]!.ref).toBe('ws:org1/ws1/plan');
      // A value that is no object is no copy of the skill, so the good copy is the one that is read.
      if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        expect(library.workspace[0]!.description).toBe('Plans the week');
        expect((await resolveSkillRef(storage, config, 'ws:org1/ws1/plan', accessor('alice'), { manifestOnly: true })).description).toBe('Plans the week');
      }
    });
  }

  it('the freshest good copy of a workspace skill is read first', async () => {
    await remember('alice', `${WS}plan.manifest`, manifest('plan', 'Older'), 'workspace', ['skill'], 1);
    await remember('bob', `${WS}plan.manifest`, manifest('plan', 'Newer'), 'workspace', ['skill'], 2);
    expect((await listSkillLibrary(storage, config, accessor('alice'))).workspace.map(s => s.description)).toEqual(['Newer']);
  });
});

describe('the owner\'s own record of another shape', () => {
  for (const [what, value] of odd) {
    it(`${what}: the list, the handbook, the package composer and a republish answer`, async () => {
      await remember('alice', 'skills.odd.manifest', value, 'owner', ['skill']);
      await publishSkill(storage, config, { scope: 'user', owner: 'alice', publisher: at('alice'), files: md('mine', HAN) });
      expect((await listSkills(storage, config, 'user', accessor('alice'))).map(s => s.name)).toContain('mine');
      expect(await skillsBySituation(storage, config, 'alice')).toContain(HAN);
      expect((await boundSkillComponents(storage, at('alice'), 'app:alice/shop.html', 'shop.html')).components).toEqual([]);
      expect(await fetchSkillComponentContent(storage, 'odd', at('alice'))).not.toBeUndefined();
      expect(Array.isArray(await skillFileTargets(storage, 'odd', at('alice')))).toBe(true);
      expect(await publishSkill(storage, config, { scope: 'user', owner: 'alice', publisher: at('alice'), files: md('odd', 'Whole again') })).toMatchObject({ name: 'odd', description: 'Whole again' });
    });
  }

  it('a record that is no object is no skill: a read says it is not found and a level change writes nothing', async () => {
    await remember('alice', 'skills.odd.manifest', null, 'owner', ['skill']);
    await expect(resolveSkillRef(storage, config, 'user:alice/odd', accessor('alice'))).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(await setSkillVisibility(storage, config, 'user', 'odd', 'public', 'alice')).toBeNull();
    expect((await storage.getMemory(at('alice'), 'skills.odd.manifest'))).toMatchObject({ value: null, visibility: 'owner' });
  });

  it('a published skill keeps every field, a field of a newer version too, and a level change writes only the level', async () => {
    const files = md('full', `${HAN} 👩‍👩‍👧‍👦 مرحبا`);
    files.set('SKILL.md', files.get('SKILL.md')!.replace('---\n\n', 'license: MIT\ncompatibility: any\nmetadata:\n  entry_point: "true"\n  nested:\n    a: 1\n---\n\n'));
    files.set('references/päivä.md', HAN);
    await publishSkill(storage, config, { scope: 'user', owner: 'alice', publisher: at('alice'), files });
    const stored = (await storage.getMemory(at('alice'), 'skills.full.manifest'))!;
    await storage.setMemory({ ...stored, value: { ...stored.value as object, newerField: { kept: true } } });
    await setSkillVisibility(storage, config, 'user', 'full', 'members', 'alice');
    expect((await storage.getMemory(at('alice'), 'skills.full.manifest'))!.value).toEqual({ ...stored.value as object, newerField: { kept: true } });
    const read = await resolveSkillRef(storage, config, 'user:alice/full', accessor('bob'));
    expect(read).toMatchObject({ name: 'full', description: `${HAN} 👩‍👩‍👧‍👦 مرحبا`, license: 'MIT', compatibility: 'any', metadata: { entry_point: 'true', nested: { a: 1 } }, version: '1.0.0', visibility: 'members' });
    expect(read.fileContents['references/päivä.md']).toBe(HAN);
  });
});

describe('a version copy and a link of another shape', () => {
  for (const [what, value] of odd) {
    it(`${what}: a pin on it is no server error`, async () => {
      await publishSkill(storage, config, { scope: 'user', owner: 'alice', publisher: at('alice'), files: md('mine', 'First') });
      await publishSkill(storage, config, { scope: 'user', owner: 'alice', publisher: at('alice'), files: md('mine', 'Second') });
      await remember('alice', 'skills.mine.versions.1.0.0', value, 'owner', ['skill-version']);
      await expect(resolveSkillRef(storage, config, 'user:alice/mine@1.0.0', accessor('alice'))).rejects.toMatchObject({ code: 'NOT_FOUND' });
      expect((await resolveSkillRef(storage, config, 'user:alice/mine', accessor('alice'))).description).toBe('Second');
    });
  }

  it('a pinned version still opens with its files', async () => {
    await publishSkill(storage, config, { scope: 'user', owner: 'alice', publisher: at('alice'), files: md('mine', 'First', HAN) });
    await publishSkill(storage, config, { scope: 'user', owner: 'alice', publisher: at('alice'), files: md('mine', 'Second') });
    const pinned = await resolveSkillRef(storage, config, 'user:alice/mine@1.0.0', accessor('alice'));
    expect(pinned).toMatchObject({ ref: 'user:alice/mine@1.0.0', description: 'First', version: '1.0.0' });
    expect(pinned.fileContents['SKILL.md']).toContain(HAN);
  });

  it('entries that are no links stop neither the list, the resolve, a link nor an unlink, and stay stored', async () => {
    await publishSkill(storage, config, { scope: 'user', owner: 'alice', publisher: at('alice'), files: md('mine', 'Mine') });
    await remember('alice', 'agents.helper.skills', [null, 5, { ref: 7 }, { ref: 'node:gone', name: {}, extra: 1 }], 'owner', ['skill-links']);
    expect(await getAgentSkillLinks(storage, config, 'alice', 'helper')).toEqual([{ ref: 'node:gone', name: '', description: '', linkedAt: '', linkedBy: '', extra: 1 }]);
    expect((await linkSkillToAgent(storage, config, 'alice', 'helper', 'user:alice/mine', at('alice'))).map(l => l.ref)).toEqual(['node:gone', 'user:alice/mine']);
    const all = await resolveAgentSkills(storage, config, 'alice', 'helper', { manifestOnly: true, accessor: accessor('alice') });
    expect([all.skills.map(s => s.name), all.unresolved.map(u => u.ref)]).toEqual([['mine'], ['node:gone']]);
    expect((await unlinkSkillFromAgent(storage, config, 'alice', 'helper', 'node:gone')).map(l => l.ref)).toEqual(['user:alice/mine']);
    expect((await storage.getMemory(at('alice'), 'agents.helper.skills'))!.value).toEqual([null, 5, { ref: 7 }, expect.objectContaining({ ref: 'user:alice/mine', name: 'mine' })]);
  });
});

describe('the start step that closes older versions (V4-5)', () => {
  const narrowed = async (owner: string) => {
    await remember(owner, 'skills.mine.manifest', manifest('mine', 'Private now'), 'owner', ['skill']);
    await remember(owner, 'skills.mine.versions.1.0.0', { manifest: manifest('mine', 'Was public'), files: {} }, 'public', ['skill-version']);
  };
  const level = async (owner: string, key: string) => (await storage.getMemory(at(owner), key))!.visibility;

  for (const [what, value] of odd) {
    it(`${what}: the other accounts' versions are closed, this one's too, and the step finishes`, async () => {
      await remember('alice', 'skills.broken.manifest', value, 'owner', ['skill']);
      await remember('alice', 'skills.broken.versions.1.0.0', value, 'public', [null, 5]);
      await narrowed('bob');
      expect(await closeVersionsOfNarrowedSkillsOnce(storage, config)).toEqual({ skills: 2 });
      expect(await level('bob', 'skills.mine.versions.1.0.0')).toBe('owner');
      expect(await level('alice', 'skills.broken.versions.1.0.0')).toBe('owner');
      expect((await storage.getMemory(`system@${NODE}`, CLOSED_SKILL_VERSIONS_KEY))!.value).toMatchObject({ skills: 2 });
      expect((await storage.getMemory(at('alice'), 'skills.broken.manifest'))!.value).toEqual(value);
    });
  }

  it('one skill that cannot be written: the others are closed and the step is tried again', async () => {
    await narrowed('alice');
    await narrowed('bob');
    const list = storage.listMemoryMeta.bind(storage);
    let broken = true;
    vi.spyOn(storage, 'listMemoryMeta').mockImplementation(async (ghii, opts) => {
      if (broken && ghii === at('alice')) throw new Error('storage is busy');
      return list(ghii, opts);
    });
    await expect(closeVersionsOfNarrowedSkillsOnce(storage, config)).rejects.toThrow('storage is busy');
    expect(await level('bob', 'skills.mine.versions.1.0.0')).toBe('owner');
    expect(await storage.getMemory(`system@${NODE}`, CLOSED_SKILL_VERSIONS_KEY)).toBeNull();
    broken = false;
    expect(await closeVersionsOfNarrowedSkillsOnce(storage, config)).toEqual({ skills: 1 });
    expect(await level('alice', 'skills.mine.versions.1.0.0')).toBe('owner');
  });
});

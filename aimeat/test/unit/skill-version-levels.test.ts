/**
 * @file test/unit/skill-version-levels.test.ts
 * @description Who reads an older version of a skill, on real storage: a skill taken back takes its
 *   versions back with it, a version published while the skill was private stays with its owner, a
 *   version that was public comes back, and the once-only step closes what an earlier change left open.
 *   And two writers at the same moment: a publish that keeps files never puts an older file back.
 * @usage cd aimeat && AIMEAT_VITEST_NO_LOCK=1 node node_modules/vitest/vitest.mjs run test/unit/skill-version-levels.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — security review portion 62.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { publishSkill, resolveSkillRef, setSkillVisibility, SKILL_STORE_BYTES } from '../../src/services/skills.js';
import { closeVersionsOfNarrowedSkillsOnce } from '../../src/services/skill/versions-close-once.js';
import { fileSkillAsk } from '../../src/services/skill/publish-gate.js';
import { applySkillPublish } from '../../src/services/publish-decisions/internal/apply-skill.js';
import type { PublishRequest } from '../../src/services/publish-requests/store.js';

const NODE = 'node-test';
const config = { nodeId: NODE, memoryQuotaMb: 10 } as unknown as AimeatConfig;
const GHII = `alice@${NODE}`;
const alice = { ownerName: 'alice' };
const bob = { ownerName: 'bob' };
const nobody = { ownerName: null };
let storage: Storage;

const md = (line: string) => `---\nname: guide\ndescription: How to write a brief. Use when asked for one.\n---\n\n${line}\n`;
const publish = (line: string, over: Record<string, unknown> = {}, files: Array<[string, string]> = []) =>
  publishSkill(storage, config, { scope: 'user', owner: 'alice', publisher: `bot#${GHII}`, files: new Map([['SKILL.md', md(line)], ...files]), ...over } as never);
const level = (v: string) => setSkillVisibility(storage, config, 'user', 'guide', v as never, 'alice', alice);
/** What the plain memory read obeys, for every record of the skill. */
const records = async () => Object.fromEntries((await storage.listMemoryMeta(GHII, { prefix: 'skills.guide.' })).map(r => [r.key.slice('skills.guide.'.length), r.visibility]));
const pin = async (version: string, who: { ownerName: string | null }) => {
  try { return (await resolveSkillRef(storage, config, `user:alice/guide@${version}`, who)).fileContents['SKILL.md']; } catch (e) { return (e as { code: string }).code; }
};

beforeEach(() => { storage = new SqliteStorage(':memory:') as unknown as Storage; });

describe('a skill that is taken back', () => {
  it('takes every version with it, and the owner still reads them all', async () => {
    await publish('one', { visibility: 'public' });
    await publish('two');
    await publish('three');
    await level('owner');
    expect(new Set(Object.values(await records()))).toEqual(new Set(['owner']));
    expect(await pin('1.0.0', nobody)).toBe('NOT_FOUND');   // a private skill answers a stranger as a missing one
    expect(await pin('1.0.0', alice)).toContain('one');
    expect((await resolveSkillRef(storage, config, 'user:alice/guide', alice)).versions.map(v => `${v.version}:${v.visibility}`)).toEqual(['1.0.0:owner', '1.0.1:owner', '1.0.2:owner']);
  });

  it('by a publish with a narrower level: the older versions close too', async () => {
    await publish('one', { visibility: 'public' });
    await publish('two', { visibility: 'members' });
    expect(await records()).toMatchObject({ 'versions.1.0.0': 'members', 'versions.1.0.1': 'members', manifest: 'members' });
    await publish('three', { visibility: `owner` });
    expect(new Set(Object.values(await records()))).toEqual(new Set(['owner']));
  });

  it('made public again: the versions that were public come back, and the answer names every version', async () => {
    await publish('one', { visibility: 'public' });
    await publish('two');
    await level('owner');
    await publish('written in private');
    await publish('four');
    const answer = await level('public');
    expect(answer!.versions!.map(v => `${v.version}:${v.visibility}`)).toEqual(['1.0.0:public', '1.0.1:public', '1.0.2:owner', '1.0.3:public']);
    expect(await records()).toMatchObject({ 'versions.1.0.0': 'public', 'versions.1.0.1': 'public', 'versions.1.0.2': 'owner', 'versions.1.0.3': 'public', 'files.SKILL.md': 'public' });
    expect(await pin('1.0.1', nobody)).toContain('two');
    expect(await pin('1.0.2', nobody)).toBe('FORBIDDEN');
  });
});

describe('a version published while the skill was private', () => {
  it('stays with the owner when the skill becomes public, and others are not told of it', async () => {
    await publish('private notes of alice');
    await publish('harmless');
    await level('public');
    expect(await pin('1.0.0', nobody)).toBe('FORBIDDEN');
    expect(await pin('1.0.0', bob)).toBe('FORBIDDEN');
    expect(await pin('1.0.0', alice)).toContain('private notes');
    const seen = await resolveSkillRef(storage, config, 'user:alice/guide', nobody);
    expect(seen.versions.map(v => v.version)).toEqual(['1.0.1']);
    expect(seen.fileContents['SKILL.md']).toContain('harmless');
  });

  it('a version the owner published by a level change stays open after the next publish', async () => {
    await publish('one');
    await level('public');
    await publish('two');
    expect(await pin('1.0.0', nobody)).toContain('one');
  });

  it('members and an organism level follow the same rule', async () => {
    const at = new Date().toISOString();
    await storage.createOrganism({
      id: 'org1', name: 'Org', description: 'x', type: 'project', interests: [], creatorGhii: 'alice', createdBy: 'alice', owners: ['alice'], admins: [],
      members: ['alice', 'bob'], agentGaiis: [], boardId: 'b-org1', joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
      moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: 'organism.org1', createdAt: at, updatedAt: at,
    } as never);
    for (const ghii of ['alice', 'bob']) await storage.createMembership({ id: `m-${ghii}`, organismId: 'org1', ghii, role: ghii === 'alice' ? 'creator' : 'member', status: 'active', joinedAt: at } as never);
    await publish('private');
    await publish('for the members of the node', { visibility: 'members' });
    expect(await pin('1.0.0', bob)).toBe('FORBIDDEN');
    expect(await level('organism:org1')).not.toBeNull();
    expect(new Set(Object.values(await records()))).toEqual(new Set(['owner']));
    expect(await pin('1.0.1', bob)).toContain('for the members');
    await publish('for the organism');
    expect(await pin('1.0.1', bob)).toContain('for the members');
    expect(await pin('1.0.2', { ownerName: 'carol' })).toBe('NOT_FOUND');
    expect(await pin('1.0.0', bob)).toBe('FORBIDDEN');
  });

  it('a version that two organisms had, one after the other, opens for each when the skill is theirs again', async () => {
    const at = new Date().toISOString();
    for (const [id, member] of [['orga', 'bob'], ['orgb', 'carol']] as const) {
      await storage.createOrganism({
        id, name: id, description: 'x', type: 'project', interests: [], creatorGhii: 'alice', createdBy: 'alice', owners: ['alice'], admins: [],
        members: ['alice', member], agentGaiis: [], boardId: `b-${id}`, joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
        moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: `organism.${id}`, createdAt: at, updatedAt: at,
      } as never);
      for (const ghii of ['alice', member]) await storage.createMembership({ id: `m-${id}-${ghii}`, organismId: id, ghii, role: ghii === 'alice' ? 'creator' : 'member', status: 'active', joinedAt: at } as never);
    }
    const carol = { ownerName: 'carol' };
    await publish('one', { visibility: 'organism:orga' });
    await level('organism:orgb');
    await publish('two');
    expect([await pin('1.0.0', carol), await pin('1.0.0', bob)]).toEqual([expect.stringContaining('one'), 'NOT_FOUND']);
    await level('owner');
    expect([await pin('1.0.0', carol), await pin('1.0.0', bob)]).toEqual(['NOT_FOUND', 'NOT_FOUND']);
    await level('organism:orga');
    expect([await pin('1.0.0', bob), await pin('1.0.0', carol), await pin('1.0.0', { ownerName: 'dave' })]).toEqual([expect.stringContaining('one'), 'NOT_FOUND', 'NOT_FOUND']);
    // Version 2 was orgb's alone; it is current now, so orga reads it as well.
    await publish('three');
    expect(await pin('1.0.1', bob)).toContain('two');
  });

  it('the request to make it public names the older versions that come back', async () => {
    await publish('one', { visibility: 'public' });
    await level('owner');
    await publish('two');
    let title = '';
    const gate = { carried: null, owner: 'alice' } as never;
    const spy = new Proxy(storage, { get: (t, p) => {
      const f = (t as never as Record<string | symbol, unknown>)[p];
      if (p === 'createMemoryIfAbsent' || p === 'setMemory' || p === 'setMemoryIfVersion') return (r: { value?: { title?: string } }, ...rest: unknown[]) => { title ||= r.value?.title ?? ''; return (f as (...a: unknown[]) => unknown).call(t, r, ...rest); };
      return typeof f === 'function' ? f.bind(t) : f;
    } }) as Storage;
    await fileSkillAsk({ storage: spy, config: { ...config, baseUrl: 'http://localhost' } as AimeatConfig }, gate,
      { kind: 'ask', requester: { principal: `bot#${GHII}`, kind: 'agent', sub: `bot#${GHII}` } } as never,
      { owner: 'alice', name: 'guide', version: '1.0.1', visibility: 'owner' }).catch((e: Error) => { if (!title) throw e; });
    expect(title).toContain('earlier version 1.0.0');
  });
});

describe('versions left open before the fix', () => {
  const asBefore = async (version: string, visibility: string) => {
    const r = (await storage.getMemory(GHII, `skills.guide.versions.${version}`))!;
    await storage.setMemory({ ...r, visibility: visibility as never, tags: ['skill-version'] });
  };
  it('are closed once at start, where the manifest says private and the copy says public; the rest is left', async () => {
    await publish('one', { visibility: 'public' });
    await publish('two');
    await level('owner');
    await asBefore('1.0.0', 'public');
    await asBefore('1.0.1', 'public');
    await publishSkill(storage, config, { scope: 'user', owner: 'bob', publisher: `bob@${NODE}`, visibility: 'public', files: new Map([['SKILL.md', md('open')]]) });
    expect(await closeVersionsOfNarrowedSkillsOnce(storage, config)).toEqual({ skills: 1 });
    expect(new Set(Object.values(await records()))).toEqual(new Set(['owner']));
    expect((await storage.getMemory(`bob@${NODE}`, 'skills.guide.versions.1.0.0'))?.visibility).toBe('public');
    expect(await closeVersionsOfNarrowedSkillsOnce(storage, config)).toBeNull();
    await level('public');
    expect(await pin('1.0.0', nobody)).toContain('one');
  });
  it('a copy written before the level was noted keeps the level of its record', async () => {
    await publish('one');
    await publish('two');
    await asBefore('1.0.0', 'owner');
    await level('public');
    expect(await pin('1.0.0', nobody)).toBe('FORBIDDEN');
  });
});

describe('two writers at the same moment', () => {
  /** The storage, with `meanwhile` run once just before the first manifest write of the call under test. */
  const racing = (meanwhile: () => Promise<unknown>): Storage => {
    let done = false;
    return new Proxy(storage, { get: (t, p) => {
      const f = (t as never as Record<string | symbol, unknown>)[p];
      if (p === 'setMemoryIfVersion') {
        return async (r: { key: string }, ...rest: unknown[]) => {
          if (!done && r.key === 'skills.guide.manifest') { done = true; await meanwhile(); }
          return (f as (...a: unknown[]) => unknown).call(t, r, ...rest);
        };
      }
      return typeof f === 'function' ? f.bind(t) : f;
    } }) as Storage;
  };

  it('a publish that keeps files leaves the file another publish changed and the one it added', async () => {
    await publish('one', {}, [['references/a.md', 'old a']]);
    await publishSkill(racing(() => publish('agent', {}, [['references/a.md', 'new a'], ['references/b.md', 'new b']])), config, {
      scope: 'user', owner: 'alice', publisher: GHII, keepFiles: true, files: new Map([['SKILL.md', md('owner edit')]]),
    });
    const now = await resolveSkillRef(storage, config, 'user:alice/guide', alice);
    expect(now.fileContents['SKILL.md']).toContain('owner edit');
    expect(now.fileContents['references/a.md']).toBe('new a');
    expect(now.fileContents['references/b.md']).toBe('new b');
    expect(now.version).toBe('1.0.2');
  });

  it('an approval is held to the publish it was checked against, and nothing of the skill opens', async () => {
    await publish('approved');
    const request = { target: { owner: 'alice', name: 'guide', version: '1.0.0' }, change: { from: 'owner' } } as unknown as PublishRequest;
    const answer = await applySkillPublish({ storage: racing(() => publish('nobody approved this')), config } as never, GHII, request);
    expect(answer).toEqual({ ok: false, reason: 'the skill changed after the request was made' });
    expect(new Set(Object.values(await records()))).toEqual(new Set(['owner']));
  });

  it('a skill made private while a publish is under way ends private with every version', async () => {
    await publish('one', { visibility: 'public' });
    const before = await publishSkill(racing(() => level('owner')), config, { scope: 'user', owner: 'alice', publisher: GHII, files: new Map([['SKILL.md', md('two')]]) });
    expect(before.visibility).toBe('owner');
    expect(new Set(Object.values(await records()))).toEqual(new Set(['owner']));
  });
});

describe('the room of one account\'s skills', () => {
  it('a publish past the bound is refused with the limit and stores nothing; under it a large skill is published', async () => {
    let held = SKILL_STORE_BYTES + 10 * 1024 * 1024;
    const full = new Proxy(storage, { get: (t, p) => {
      if (p === 'getMemoryTotals') return async () => ({ keys: 1, bytes: held });
      const f = (t as never as Record<string | symbol, unknown>)[p];
      return typeof f === 'function' ? f.bind(t) : f;
    } }) as Storage;
    const big = { scope: 'user' as const, owner: 'alice', publisher: GHII, files: new Map([['SKILL.md', md('big')], ['assets/a.txt', 'x'.repeat(4_000_000)]]) };
    await expect(publishSkill(full, config, big)).rejects.toMatchObject({ code: 'STORE_FULL', message: expect.stringMatching(/at most 1034 MB/) });
    expect(await records()).toEqual({});
    held = 5 * 1024 * 1024;   // the 4 MB file fits in the 10 MB memory quota, which a publish asks since 2026-12-27
    expect((await publishSkill(full, config, big)).version).toBe('1.0.0');
  });
});

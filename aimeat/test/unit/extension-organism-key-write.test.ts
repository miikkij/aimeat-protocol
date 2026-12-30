/**
 * @file test/unit/extension-organism-key-write.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description ctx.memory.set with a key of an organism (services/extension/internal/organism-key.ts), and
 *   the readers that take an organism's records from every holder. A run writes such a key only as far as
 *   its caller may write it with a memory write; the organism's and a workspace's own meta records are not
 *   an extension's to store. A meta copy an extension stored before the rule counts for nothing.
 *
 *   FAIL FIRST, 2026-12-30: the refusals and the manifest readers were red on the old source; the member's
 *   write and the extension's own key were green before and after.
 * @structure the write · the manifest copies of an extension · a manifest of the wrong form
 * @usage cd aimeat && AIMEAT_VITEST_NO_LOCK=1 node node_modules/vitest/vitest.mjs run test/unit/extension-organism-key-write.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98, V1-4).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { buildExtensionCtx } from '../../src/services/extension/internal/ctx.js';
import { getNamespacePolicy, parseWorkspaceRecordKey } from '../../src/services/place/write-guards.js';
import { undeclaredSpaceForKey } from '../../src/services/place/undeclared-space.js';
import { compactWorkspaceVersions } from '../../src/services/workspace/versions.js';
import { AT, NODE, ghii, memoryRow, organismOf } from './organism-content-test-kit.js';

const ORG = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const root = `organism.${ORG}.w.ws1`;
const config = { ...loadConfig().config, nodeId: NODE } as AimeatConfig;
const NOTES = { objectTypes: [{ name: 'notes', namespace: 'shared.notes', mode: 'record' }] };

let s: SqliteStorage;
beforeEach(async () => {
  s = new SqliteStorage(':memory:');
  for (const name of ['bob', 'alice', 'mallory']) {
    await s.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: AT });
    await s.createGHII({ ghii: ghii(name), username: name, nodeId: NODE, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: AT, updatedAt: AT });
  }
  await s.createOrganism(organismOf(ORG, 'bob', ['alice']));
  for (const [name, role] of [['bob', 'creator'], ['alice', 'member']] as const) {
    await s.createMembership({ id: `m-${name}`, organismId: ORG, ghii: name, role, status: 'active', joinedAt: AT } as never);
  }
  await s.setMemory(memoryRow('bob', `organism.${ORG}.meta.workspaces`, { workspaces: [{ id: 'ws1', name: 'W', createdBy: 'bob' }] }));
  await s.setMemory(memoryRow('bob', `${root}.meta.manifest`, NOTES));
});
afterEach(() => { s.close(); });

const run = (name: string, caller: Record<string, unknown> = {}, more: Record<string, unknown> = {}) => buildExtensionCtx({
  capabilities: { network: false, ai: false, email: false, payments: false, declared: true },
  config, storage: s, extMemoryOwner: 'ext:helper', extension: { name: 'helper', owner: 'mallory' },
  caller: { gaii: ghii(name), owner: name, roles: ['owner'], scopes: [], ...caller }, extConfig: {}, logPrefix: '[ext:helper]', ...more,
} as never).memory;
const held = (key: string) => s.getMemory('ext:helper', key);

describe('ctx.memory.set with a key of an organism', () => {
  it.each([
    [`organism.${ORG}.meta.workspaces`, { workspaces: 'x' }], [`organism.${ORG}.meta.team`, {}],
    [`${root}.meta.manifest`, { objectTypes: { a: 1 } }], [`organism.${ORG}.shared.note`, 'n'], [`${root}.shared.notes.a.draft`, { title: 'n' }],
    [`organism.${ORG}.member.alice.note`, 'n'],
  ])('a caller outside the organism does not write %s', async (key, value) => {
    await expect(run('mallory').set(key, value)).rejects.toThrow(/^(NOT_FOUND|ACCESS_DENIED|RESERVED_KEY): .*ctx\.workspace/s);
    expect(await held(key)).toBeNull();
  });

  it('nobody stores a meta record of the organism or a workspace through an extension', async () => {
    for (const key of [`organism.${ORG}.meta.workspaces`, `${root}.meta.manifest`]) {
      await expect(run('bob').set(key, NOTES)).rejects.toThrow('RESERVED_KEY');
      expect(await held(key)).toBeNull();
    }
  });

  it('an organism that is not known answers as one the caller is not in', async () => {
    await expect(run('mallory').set(`organism.${OTHER}.shared.note`, 'n')).rejects.toThrow('NOT_FOUND');
  });

  it('the role in the workspace, the token\'s scopes and an archived place hold as on a memory write', async () => {
    const key = `${root}.shared.notes.a.draft`;
    await expect(run('alice').set(key, { title: 'n' })).rejects.toThrow('CONSENT_REQUIRED');
    await expect(run('bob', { gaii: `helper#${ghii('bob')}`, roles: ['agent'], scopes: ['memory:read'] }).set(key, {})).rejects.toThrow('SCOPE_DENIED');
    await expect(run('bob').set(`${root}.shared.nothere.a.draft`, {})).rejects.toThrow('UNDECLARED_SPACE');
    await s.setMemory(memoryRow('bob', `organism.${ORG}.meta.workspaces`, { workspaces: [{ id: 'ws1', name: 'W', createdBy: 'bob', archived: true }] }));
    await expect(run('bob').set(key, {})).rejects.toThrow('ARCHIVED');
  });

  it('usage: a write its caller may make is stored as before', async () => {
    const text = '我能吞下玻璃而不傷身體 مرحبا 👩‍👩‍👧 𝒳';
    expect(await run('bob').set(`${root}.shared.notes.a.draft`, { title: text })).toEqual({ ok: true, version: 1 });
    expect(await run('alice').set(`organism.${ORG}.shared.note`, text)).toMatchObject({ ok: true });
    expect((await held(`${root}.shared.notes.a.draft`))!.value).toEqual({ title: text });
    // A run nobody started in person stands on the installer's own place in the organism.
    expect(await run('bob', { roles: ['operator'] }, { unattended: true }).set(`organism.${ORG}.shared.state`, 1)).toMatchObject({ ok: true });
    await expect(run('mallory', { roles: ['operator'] }, { unattended: true }).set(`organism.${ORG}.shared.state`, 2)).rejects.toThrow('NOT_FOUND');
  });

  it('usage: the extension\'s own keys, also one that starts with the word organism', async () => {
    for (const key of ['state', 'organism.club.members', 'organisms.list', 'org.club', `cache.organism.${ORG}`]) {
      expect(await run('mallory').set(key, { a: 1 })).toEqual({ ok: true, version: 1 });
    }
  });

  it('a value nested past the node\'s limit is refused, one at the limit is stored', async () => {
    const nested = (levels: number): unknown => { let v: unknown = 1; for (let i = 0; i < levels; i++) v = [v]; return v; };
    await expect(run('mallory').set('deep', nested(201))).rejects.toThrow('VALIDATION_ERROR');
    expect(await run('mallory').set('deep', nested(200))).toMatchObject({ ok: true });
  });
});

describe('a manifest copy in an extension\'s namespace', () => {
  const guard = { objectTypes: [{ name: 'notes', namespace: 'shared.notes', create_only: true }, { name: 'more', namespace: 'shared.more' }] };
  it('sets no write guard and declares no space', async () => {
    await s.setMemory(memoryRow('ext:helper', `${root}.meta.manifest`, guard, { visibility: 'public' }));
    expect((await getNamespacePolicy(s, ORG, 'ws1', 'shared.notes'))?.createOnly ?? false).toBe(false);
    expect((await undeclaredSpaceForKey(s, `${root}.shared.more.a.draft`))?.code).toBe('UNDECLARED_SPACE');
    expect(await undeclaredSpaceForKey(s, `${root}.shared.notes.a.draft`)).toBeNull();
  });

  it('many copies of others do not hide the workspace\'s own', async () => {
    for (let i = 0; i < 12; i++) await s.setMemory(memoryRow(`ext:a${i}`, `${root}.meta.manifest`, { objectTypes: [] }));
    expect(await undeclaredSpaceForKey(s, `${root}.shared.notes.a.draft`)).toBeNull();
  });
});

describe('a manifest of the wrong form', () => {
  it.each([[{ objectTypes: { a: 1 } }], [{ objectTypes: 'x' }], [{ objectTypes: [null, 5] }], ['text'], [null]])('%j leaves every other workspace and write as it is', async (bad) => {
    const other = `organism.${OTHER}.w.zz`;
    await s.setMemory(memoryRow('mallory', `${other}.meta.manifest`, bad));
    await s.setMemory(memoryRow('mallory', `${other}.shared.notes.a.version.1`, 1));
    for (let i = 1; i <= 6; i++) await s.setMemory(memoryRow('bob', `${root}.shared.notes.a.version.${i}`, { x: i }));
    await compactWorkspaceVersions(s, { workspaceMaxVersions: 2, nodeId: NODE } as never);
    const left = (await s.listAllMemory({ prefix: `${root}.shared.notes.a.version.` })).items;
    expect(left.length).toBe(2);
    // A second copy of the same workspace, stored by a manager, in the wrong form.
    await s.setMemory(memoryRow('alice', `${root}.meta.manifest`, bad));
    expect(await undeclaredSpaceForKey(s, `${root}.shared.notes.b.draft`)).toBeNull();
    await expect(getNamespacePolicy(s, ORG, 'ws1', 'shared.notes')).resolves.toBeDefined();
    expect(parseWorkspaceRecordKey(`${root}.shared.notes.b.draft`)?.namespace).toBe('shared.notes');
  });
});

/**
 * @file test/unit/memory-patch-same-rules.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A partial update follows the rules of a whole-value write (security review portion 72):
 *   its tags, visibility word and lifetime have the same limits (F-504bcd2840); an item held from the
 *   writer is not stored without its words, and the read's risk field is never stored (F-92a5d6a502);
 *   a crew definition is not written under another agent's name. Through the service on a real SQLite
 *   storage.
 * @usage cd aimeat && pnpm exec vitest run test/unit/memory-patch-same-rules.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 72).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import '../../src/services/content/risk-read.js';
import { patchMemoryRecord, type MemoryPatchInput } from '../../src/services/memory-patch/patch.js';
import { readerFor } from '../../src/services/classification/reader.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { flushContentRisk } from '../../src/services/content/risk-intake.js';
import { ghii, INJECTION, makeRiskWorld, NODE, ORG, ROOT, type RiskWorld } from '../helpers/content-risk-world.js';

let w: RiskWorld;
const BOB = ghii('bob');
const KEY = 'garden.plan';
const NOTE = `${ROOT}.shared.notes`;
const DOC = { title: 'Plan', markdown: INJECTION };
const SCOPES = ['memory:read', 'memory:write', 'organism:read', 'organism:write', 'publish:public'];

beforeEach(async () => { w = await makeRiskWorld(); });
afterEach(async () => { await flushContentRisk(); w.close(); });

const asOwner = (name: string) => ({ sub: name, owner: name, roles: ['owner'], scopes: [] as string[] });
const asAgent = (name: string, agent = 'claude') => ({ sub: `${agent}#${ghii(name)}`, owner: name, roles: ['agent'], scopes: SCOPES });
const patchAs = (auth: ReturnType<typeof asOwner>, key: string, patch: unknown, more: Partial<MemoryPatchInput> = {}) =>
  patchMemoryRecord(w.deps, {
    auth, caller: callerFromAuth(auth, NODE, w.storage), reader: readerFor(w.deps, auth), organismChecked: false,
  }, { key, patch, ownerScope: false, ...more });
const stored = (owner: string, key: string) => w.storage.getMemory(owner, key);

describe('the tags, the visibility word and the lifetime of a patch', () => {
  const refused: Array<[string, Partial<MemoryPatchInput>]> = [
    ['more than 20 tags', { tags: Array.from({ length: 21 }, (_, i) => `t${i}`) }],
    ['a tag of more than 64 characters', { tags: ['x'.repeat(65)] }],
    ['a tag that is not text', { tags: [{ a: 1 }] }],
    ['tags that are not a list', { tags: 'garden' }],
    ['a visibility word nobody knows', { visibility: 'everyone' }],
    ['a visibility that is not text', { visibility: { level: 'public' } }],
    ['a lifetime of more than a year', { ttlHours: 8761 }],
    ['a negative lifetime', { ttlHours: -1 }],
    ['a lifetime that is not a number', { ttlHours: 'soon' }],
  ];
  for (const [name, more] of refused) {
    it(`${name} is refused, and the record stays as it was`, async () => {
      expect(await patchAs(asOwner('bob'), KEY, { a: 1 }, { tags: ['kept'], visibility: 'owner' })).toMatchObject({ ok: true });
      expect(await patchAs(asOwner('bob'), KEY, { a: 2 }, more)).toMatchObject({ ok: false, status: 400, code: 'INVALID_INPUT' });
      expect(await stored(BOB, KEY)).toMatchObject({ value: { a: 1 }, version: 1, tags: ['kept'], visibility: 'owner' });
      expect(await patchAs(asOwner('bob'), 'garden.new', { a: 1 }, more)).toMatchObject({ ok: false, status: 400 });
      expect(await stored(BOB, 'garden.new')).toBeNull();
    });
  }

  it('use kept: the limits themselves are allowed, null tags and visibility are as good as absent, and an empty list clears the tags', async () => {
    const tags = Array.from({ length: 20 }, (_, i) => `${i}`.padEnd(64, 'x'));
    expect(await patchAs(asOwner('bob'), KEY, { a: 1 }, { tags, visibility: 'members', ttlHours: 8760 })).toMatchObject({ ok: true });
    expect(await stored(BOB, KEY)).toMatchObject({ tags, visibility: 'members', ttlHours: 8760 });
    expect(await patchAs(asOwner('bob'), KEY, { b: 2 }, { tags: null, visibility: null, ttlHours: null })).toMatchObject({ ok: true });
    // A null lifetime is the caller's "no end"; left out, the record keeps the one it has.
    expect(await stored(BOB, KEY)).toMatchObject({ value: { a: 1, b: 2 }, tags, visibility: 'members', ttlHours: null });
    expect(await patchAs(asOwner('bob'), KEY, {}, { ttlHours: 24 })).toMatchObject({ ok: true });
    expect(await patchAs(asOwner('bob'), KEY, { c: 3 })).toMatchObject({ ok: true });
    expect(await stored(BOB, KEY)).toMatchObject({ value: { a: 1, b: 2, c: 3 }, ttlHours: 24 });
    expect(await patchAs(asOwner('bob'), KEY, {}, { tags: [], visibility: `organism:${ORG}` })).toMatchObject({ ok: true });
    expect(await stored(BOB, KEY)).toMatchObject({ value: { a: 1, b: 2, c: 3 }, tags: [], visibility: `organism:${ORG}` });
  });
});

describe('an item of a workspace that is held from the writer', () => {
  const HELD = { ok: false, status: 409, code: 'CONTENT_HELD' };
  const MARK = { held: { since: '2026-12-01T00:00:00.000Z' }, note: 'read by nobody' };
  beforeEach(async () => {
    await w.workspaceRisk({ on_shared_write: 'hold' });
    await w.publish('bob', 'n1', DOC);
  });

  it('is not stored as a new draft from what the held read gave', async () => {
    const draft = `${NOTE}.n1.draft`;
    for (const patch of [{ id: 'n1' }, { id: 'n1', _createdAt: 'x' }, { id: 'n1', title: 'New title', _contentRisk: MARK }]) {
      expect(await patchAs(asAgent('carol'), draft, patch), JSON.stringify(patch)).toMatchObject(HELD);
    }
    expect(await stored(`claude#${ghii('carol')}`, draft)).toBeNull();
  });

  it('the read\'s risk field is not stored, and the words under the patch stay', async () => {
    const draft = `${NOTE}.n2.draft`;
    expect(await patchAs(asAgent('carol'), draft, { title: 'Own', markdown: 'Words of her own.', _contentRisk: { marks: ['none'] } })).toMatchObject({ ok: true });
    const me = `claude#${ghii('carol')}`;
    expect((await stored(me, draft))?.value).toEqual({ title: 'Own', markdown: 'Words of her own.' });
    expect(await patchAs(asAgent('carol'), draft, { title: 'Newer', _contentRisk: MARK })).toMatchObject({ ok: true });
    expect((await stored(me, draft))?.value).toEqual({ title: 'Newer', markdown: 'Words of her own.' });
  });

  it('use kept: one field of an own draft, new content under the held item\'s id, and the field in an own record', async () => {
    const draft = `${NOTE}.n1.draft`;
    expect(await patchAs(asAgent('carol'), draft, { title: 'Another text', markdown: 'All of it new.' })).toMatchObject({ ok: true });
    expect(await patchAs(asAgent('carol'), draft, { title: 'Another title' })).toMatchObject({ ok: true });
    expect((await stored(`claude#${ghii('carol')}`, draft))?.value).toEqual({ title: 'Another title', markdown: 'All of it new.' });
    expect(await patchAs(asOwner('bob'), KEY, { _contentRisk: 'my own field' })).toMatchObject({ ok: true });
    expect((await stored(BOB, KEY))?.value).toEqual({ _contentRisk: 'my own field' });
  });
});

describe('a crew definition', () => {
  const DEF = 'crews.registry.writer';
  it('is not written under another agent\'s name', async () => {
    expect(await patchAs(asAgent('bob', 'chat'), DEF, { def: { name: 'writer' } })).toMatchObject({ ok: false, status: 403, code: 'ACCESS_DENIED' });
    expect(await stored(`chat#${BOB}`, DEF)).toBeNull();
  });

  it('use kept: the agent it names patches its own, and a public copy is shared under the publisher\'s name', async () => {
    expect(await patchAs(asAgent('bob', 'writer'), DEF, { def: { name: 'writer' } })).toMatchObject({ ok: true });
    expect(await patchAs(asAgent('bob', 'writer'), DEF, { note: 'x' })).toMatchObject({ ok: true });
    expect((await stored(`writer#${BOB}`, DEF))?.value).toEqual({ def: { name: 'writer' }, note: 'x' });
    expect(await patchAs(asAgent('bob', 'chat'), DEF, { def: { name: 'writer' } }, { visibility: 'public' })).toMatchObject({ ok: true });
  });
});

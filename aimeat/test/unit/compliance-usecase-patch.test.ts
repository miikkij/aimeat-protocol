/**
 * @file compliance-usecase-patch.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One use case of the EU AI Act register changed in place (services/compliance/usecase-patch.ts)
 *   and a deleted app taken out of the register (services/compliance/usecase-app-removal.ts), against a
 *   real SQLite store. The E2E suite e2e-compliance-usecase-patch.ts runs the same over REST, the node
 *   MCP and the CLI handler; this holds the merge rules and the removal rule one by one.
 * @usage cd aimeat && pnpm exec vitest run test/unit/compliance-usecase-patch.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-24 — A new entry under an id of the caller's choice, with set { add: true }.
 *   v1.0.0 — 2026-12-16 — Initial (wish-compliance-register-edit-one-ai-use-case-at-a-time-drop-dele).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { readUseCases, writeUseCases } from '../../src/services/compliance-record/register.js';
import { patchUseCase, UseCasePatchError } from '../../src/services/compliance/usecase-patch.js';
import { removeAppFromUseCases } from '../../src/services/compliance/usecase-app-removal.js';

const NODE = 'test-node';
const CONFIG = { nodeId: NODE, consentAuditRetentionDays: 90, aiProvenance: true } as unknown as AimeatConfig;
let storage: Storage;

beforeEach(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  await writeUseCases(storage, NODE, [
    { id: 'uc-a', title: 'A', answers: { 'q-annex3-area': 'none', 'q-interacts-with-people': true },
      answerSources: { 'q-annex3-area': 'human', 'q-interacts-with-people': 'ai' }, answerNotes: { 'q-annex3-area': 'why' } },
    { id: 'uc-shop', title: 'Shop', apps: ['alice/shop.html'] },
    { id: 'uc-two', title: 'Two', apps: ['alice/shop.html', 'alice/cal.html'] },
    { id: 'uc-other', title: 'Other', apps: ['bob/notes.html'] },
  ], 'operator@test-node');
});

const byId = async (id: string) => (await readUseCases(storage, NODE)).find(u => u.id === id);

describe('patchUseCase', () => {
  it('merges one answer and keeps the others, their sources and notes', async () => {
    const out = await patchUseCase(storage, CONFIG, {
      id: 'uc-a', by: 'claude#op@test-node',
      set: { answers: { 'q-publishes-publicly': false }, answerSources: { 'q-publishes-publicly': 'human' } },
    });
    expect(out.stored).toBe(true);
    const e = await byId('uc-a');
    expect(e?.answers).toEqual({ 'q-annex3-area': 'none', 'q-interacts-with-people': true, 'q-publishes-publicly': false });
    expect(e?.answerSources?.['q-interacts-with-people']).toBe('ai');
    expect(e?.answerNotes?.['q-annex3-area']).toBe('why');
    expect(e?.updatedBy).toBe('claude#op@test-node');
    expect((await readUseCases(storage, NODE)).length).toBe(4);
  });

  it('removes one answer with null, and its source and note with it', async () => {
    await patchUseCase(storage, CONFIG, { id: 'uc-a', by: 'op', set: { answers: { 'q-annex3-area': null } } });
    const e = await byId('uc-a');
    expect(e?.answers).toEqual({ 'q-interacts-with-people': true });
    expect(e?.answerSources).toEqual({ 'q-interacts-with-people': 'ai' });
    expect(e?.answerNotes).toEqual({});
  });

  it('refuses an answer with no source, and an id field, and stores nothing', async () => {
    const before = await byId('uc-a');
    await expect(patchUseCase(storage, CONFIG, { id: 'uc-a', by: 'op', set: { answers: { 'q-x': true } } }))
      .rejects.toMatchObject({ code: 'INVALID_INPUT', status: 400 });
    await expect(patchUseCase(storage, CONFIG, { id: 'uc-a', by: 'op', set: { id: 'uc-z' } }))
      .rejects.toBeInstanceOf(UseCasePatchError);
    await expect(patchUseCase(storage, CONFIG, { id: 'uc-a', by: 'op', set: { remove: true, title: 'x' } }))
      .rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(await byId('uc-a')).toEqual(before);
  });

  it('refuses a field the register does not take in its shape, and stores nothing', async () => {
    await expect(patchUseCase(storage, CONFIG, { id: 'uc-a', by: 'op', set: { title: '' } }))
      .rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect((await byId('uc-a'))?.title).toBe('A');
  });

  it('a dry run answers the change and stores nothing', async () => {
    const out = await patchUseCase(storage, CONFIG, { id: 'uc-a', by: 'op', set: { title: 'B' }, dryRun: true });
    expect(out.stored).toBe(false);
    expect(out.usecase?.title).toBe('B');
    expect((await byId('uc-a'))?.title).toBe('A');
  });

  it('removes an entry with { remove: true }, and a second remove is 404', async () => {
    const out = await patchUseCase(storage, CONFIG, { id: 'uc-a', by: 'op', set: { remove: true } });
    expect(out).toMatchObject({ removed: true, stored: true, total: 3 });
    expect(await byId('uc-a')).toBeUndefined();
    await expect(patchUseCase(storage, CONFIG, { id: 'uc-a', by: 'op', set: { remove: true } }))
      .rejects.toMatchObject({ code: 'NOT_FOUND', status: 404 });
  });

  it('answers 404 for an id neither the register nor the draft holds', async () => {
    await expect(patchUseCase(storage, CONFIG, { id: 'uc-nowhere', by: 'op', set: { title: 'x' } }))
      .rejects.toMatchObject({ code: 'NOT_FOUND', status: 404 });
    expect((await readUseCases(storage, NODE)).length).toBe(4);
  });

  it('adds a new entry with { add: true }, keeps the others, and never stores the word itself', async () => {
    const out = await patchUseCase(storage, CONFIG, {
      id: 'uc-new', by: 'claude#op@test-node',
      set: {
        add: true, title: 'New', models: ['m/one'],
        answers: { 'q-annex3-area': 'none' }, answerSources: { 'q-annex3-area': 'ai' },
      },
    });
    expect(out).toMatchObject({ added: true, stored: true, total: 5 });
    expect(out.added_from_draft).toBeUndefined();
    const e = await byId('uc-new');
    expect(e).toMatchObject({
      id: 'uc-new', title: 'New', models: ['m/one'], answers: { 'q-annex3-area': 'none' },
      answerSources: { 'q-annex3-area': 'ai' }, updatedBy: 'claude#op@test-node',
    });
    expect(e).not.toHaveProperty('add');
    expect((await readUseCases(storage, NODE)).map(u => u.id)).toEqual(['uc-a', 'uc-shop', 'uc-two', 'uc-other', 'uc-new']);
  });

  it('a dry run of an added entry answers it and stores nothing', async () => {
    const out = await patchUseCase(storage, CONFIG, { id: 'uc-new', by: 'op', set: { add: true, title: 'New' }, dryRun: true });
    expect(out).toMatchObject({ added: true, stored: false, total: 5, usecase: { id: 'uc-new', title: 'New' } });
    expect((await readUseCases(storage, NODE)).length).toBe(4);
  });

  it('refuses to add an id the register holds, and the stored entry stays', async () => {
    const before = await byId('uc-a');
    for (const dryRun of [true, false]) {
      await expect(patchUseCase(storage, CONFIG, { id: 'uc-a', by: 'op', set: { add: true, title: 'Taken over' }, dryRun }))
        .rejects.toMatchObject({ code: 'ALREADY_EXISTS', status: 409 });
    }
    expect(await byId('uc-a')).toEqual(before);
  });

  it('refuses a new entry with no title, an answer with no source, add beside remove, and add that is not true', async () => {
    const refused = (set: Record<string, unknown>, code: string) =>
      expect(patchUseCase(storage, CONFIG, { id: 'uc-new', by: 'op', set })).rejects.toMatchObject({ code, status: 400 });
    await refused({ add: true }, 'VALIDATION_ERROR');
    await refused({ add: true, title: 'New', answers: { 'q-annex3-area': 'none' } }, 'INVALID_INPUT');
    await refused({ add: true, remove: true }, 'INVALID_INPUT');
    await refused({ add: 'yes', title: 'New' }, 'INVALID_INPUT');
    expect((await readUseCases(storage, NODE)).length).toBe(4);
  });

  it('two adds of the same id at once: one lands, the other is refused', async () => {
    const both = await Promise.allSettled(['First', 'Second'].map(title =>
      patchUseCase(storage, CONFIG, { id: 'uc-new', by: 'op', set: { add: true, title } })));
    const refused = both.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(refused).toHaveLength(1);
    expect(refused[0]!.reason).toMatchObject({ code: 'ALREADY_EXISTS', status: 409 });
    expect((await readUseCases(storage, NODE)).filter(u => u.id === 'uc-new')).toHaveLength(1);
  });

  it('two changes at once to different entries both land', async () => {
    await Promise.all([
      patchUseCase(storage, CONFIG, { id: 'uc-a', by: 'op', set: { title: 'A2' } }),
      patchUseCase(storage, CONFIG, { id: 'uc-other', by: 'op', set: { title: 'Other2' } }),
    ]);
    expect((await byId('uc-a'))?.title).toBe('A2');
    expect((await byId('uc-other'))?.title).toBe('Other2');
  });
});

describe('removeAppFromUseCases', () => {
  it("removes the app's own entry, narrows an entry naming another app too, and leaves the rest", async () => {
    const out = await removeAppFromUseCases(storage, NODE, 'alice/shop.html');
    expect(out).toEqual({ removed: 1, narrowed: 1 });
    const ids = (await readUseCases(storage, NODE)).map(u => u.id);
    expect(ids).toEqual(['uc-a', 'uc-two', 'uc-other']);
    expect((await byId('uc-two'))?.apps).toEqual(['alice/cal.html']);
  });

  it('matches an entry that names the deleted app without .html, when no app of that name exists', async () => {
    await writeUseCases(storage, NODE, [{ id: 'uc-bare', title: 'Bare', apps: ['alice/shop'] }], 'op');
    expect(await removeAppFromUseCases(storage, NODE, 'alice/shop.html')).toEqual({ removed: 1, narrowed: 0 });
    expect(await readUseCases(storage, NODE)).toEqual([]);
  });

  it('does not match an entry of another owner with the same filename', async () => {
    expect(await removeAppFromUseCases(storage, NODE, 'carol/shop.html')).toEqual({ removed: 0, narrowed: 0 });
    expect((await readUseCases(storage, NODE)).length).toBe(4);
  });

  it('changes nothing for an app no entry names', async () => {
    const before = await readUseCases(storage, NODE);
    expect(await removeAppFromUseCases(storage, NODE, 'carol/none.html')).toEqual({ removed: 0, narrowed: 0 });
    expect(await readUseCases(storage, NODE)).toEqual(before);
  });
});

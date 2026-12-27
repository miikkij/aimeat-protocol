/**
 * @file test/unit/app-data-model-owed.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A new app that keeps data declares its data model or says why it has none: the first
 *   publish warns, the next one is refused, a written reason lets it through and is kept, an app from
 *   before the rule gets a note only, and an app that keeps no data hears nothing. The build notes
 *   take every ready part, so a component of the kit is no mistake there.
 * @usage cd aimeat && pnpm vitest run test/unit/app-data-model-owed.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { standingAccount } from '../helpers/standing-account.js';
import type { AimeatConfig } from '../../src/config.js';
import { publishApp } from '../../src/services/app/publish.js';
import { forkApp } from '../../src/services/app/lifecycle.js';
import { mayKeepData, modelAbsence } from '../../src/services/app/internal/data-model-owed.js';
import { buildNotesDeclared, NO_MODEL_MIN } from '../../src/services/design-book-record/build-notes.js';
import { OWNER_NOTES_PREFIX } from '../../src/services/design-book-record/reasons.js';

const stores: SqliteStorage[] = [];
afterEach(() => { for (const s of stores.splice(0)) s.close(); });

const config = {
  nodeId: 'node-test', baseUrl: 'http://localhost:40319', port: 40319,
  aiProvenance: false, maxAppsPerAgent: 0, appAssetProbe: false, appOwedOnPublish: 'refuse',
} as unknown as AimeatConfig;
const ALICE = 'alice@node-test';
const WHY = 'The app keeps one text the person types, and no list, form or record of any kind.';
const MODEL = JSON.stringify({
  app: 'board', what: 'Tasks.', usedFor: 'Doing them.',
  kinds: { task: { label: 'Task', store: 'mine', why: 'w', fields: { title: { type: 'text', label: 'Title' } } } },
});
const page = (o: { scopes?: string | null; model?: boolean; notes?: unknown; code?: string } = {}) =>
  '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">'
  + (o.scopes === null ? '' : `<meta name="aimeat-scopes" content="${o.scopes ?? 'memory:read memory:write'}">`)
  + '<meta name="aimeat-level" content="proto"><title>Board</title>'
  + (o.model ? `<script type="application/json" id="aimeat-model">${MODEL}</script>` : '')
  + (o.notes ? `<script type="application/json" id="aimeat-build-notes">${JSON.stringify(o.notes)}</script>` : '')
  + `</head><body><main>Board</main><script>${o.code ?? ''}</script></body></html>`;

async function setup() {
  const storage = new SqliteStorage(':memory:');
  stores.push(storage);
  await standingAccount(storage, ALICE);
  return storage;
}
const publish = (storage: SqliteStorage, html: string, over: Record<string, unknown> = {}) => publishApp(storage, (over.config as AimeatConfig) ?? config, {
  ownerName: 'alice', ownerGhii: ALICE, callerGaii: ALICE, filename: 'board.html', data: Buffer.from(html, 'utf8'), mimeType: 'text/html',
  requested: { name: 'Board', description: 'An app.' }, roadmap: 'A change.', source: 'inline', accessCode: { mode: 'carry' }, publishGate: null,
  ...over, config: undefined,
} as Parameters<typeof publishApp>[2]);
const missing = (out: object): string[] => (('refusal' in out ? (out.refusal as { details?: { missing?: string[] } }).details?.missing : undefined) ?? []);
const hint = (out: object) => ('artifactWarnings' in out ? (out.artifactWarnings as { pitfall: string; message: string }[]).find((w) => w.pitfall === 'data-model-missing') : undefined);
/** An app stored by a version of the node that did not know the rule: no mark on it. */
async function beforeTheRule(storage: SqliteStorage) {
  const app = (await storage.getApp(ALICE, 'board.html'))!;
  delete app.manifest.dataModelOwed;
  await storage.deleteApp(ALICE, 'board.html');
  await storage.createApp(app);
}

describe('a new app that keeps data and has no data model', () => {
  it('is published the first time with a warning, and refused the next time', async () => {
    const storage = await setup();
    const first = await publish(storage, page());
    expect(first).not.toHaveProperty('refusal');
    expect(hint(first)?.message).toMatch(/next publish is refused/i);
    expect(missing(await publish(storage, page()))).toContain('data_model');
    expect((await storage.getApp(ALICE, 'board.html'))?.versionNumber).toBe(1);
  });

  it('is not refused for the model once it declares one, and hears nothing about it', async () => {
    const storage = await setup();
    await publish(storage, page());
    expect(missing(await publish(storage, page({ model: true })))).not.toContain('data_model');
    expect(hint(await publish(await setup(), page({ model: true })))).toBeUndefined();
  });

  it('is not refused for the model once the page says why, and the reason stays with the version', async () => {
    const storage = await setup();
    const first = await publish(storage, page({ notes: { no_model: WHY } }));
    expect(hint(first)).toBeUndefined();
    const mine = JSON.parse(String((await storage.getMemory(ALICE, `${OWNER_NOTES_PREFIX}board.html`))?.value));
    expect(mine.versions[0].noModel).toBe(WHY);
    expect(missing(await publish(storage, page({ notes: { no_model: WHY } })))).not.toContain('data_model');
  });

  it('a word in place of a reason is no reason', async () => {
    const storage = await setup();
    await publish(storage, page());
    expect(missing(await publish(storage, page({ notes: { no_model: 'custom' } })))).toContain('data_model');
  });

  it('is marked at its first publish', async () => {
    const storage = await setup();
    await publish(storage, page());
    const app = (await storage.getApp(ALICE, 'board.html'))!;
    expect(app.manifest.dataModelOwed).toBe(true);
  });

  it('goes through with the warning where the node only warns', async () => {
    const storage = await setup();
    const warn = { ...config, appOwedOnPublish: 'warn' } as AimeatConfig;
    const first = await publish(storage, page(), { config: warn });
    expect(hint(first)?.message).not.toMatch(/refused/i);
    const second = await publish(storage, page(), { config: warn });
    expect(second).not.toHaveProperty('refusal');
    expect(hint(second)).toBeDefined();
  });
});

describe('an app the rule does not refuse', () => {
  it('an app from before the rule is updated as before, with a note', async () => {
    const storage = await setup();
    await publish(storage, page());
    await beforeTheRule(storage);
    const second = await publish(storage, page());
    expect(missing(second)).not.toContain('data_model');
    const warned = await publish(storage, page(), { config: { ...config, appOwedOnPublish: 'warn' } });
    expect(hint(warned)?.message).not.toMatch(/refused/i);
    expect((await storage.getApp(ALICE, 'board.html'))?.manifest.dataModelOwed).toBeUndefined();
  });

  it('an app installed from a package is not marked, and a fork is what its source was', async () => {
    const storage = await setup();
    await publish(storage, page(), { source: 'package-install' });
    expect((await storage.getApp(ALICE, 'board.html'))?.manifest.dataModelOwed).toBeUndefined();
    const fork = await forkApp(storage, config, { source: (await storage.getApp(ALICE, 'board.html'))!, callerGhii: ALICE, callerGaii: ALICE, callerOwner: 'alice', newFilename: 'copy.html', publishGate: null });
    expect(fork).not.toHaveProperty('refusal');
    expect((await storage.getApp(ALICE, 'copy.html'))?.manifest.dataModelOwed).toBeUndefined();
  });

  it('an app that keeps no data hears nothing', async () => {
    const storage = await setup();
    const quiet = page({ scopes: 'memory:read' });
    expect(hint(await publish(storage, quiet))).toBeUndefined();
    expect(missing(await publish(storage, quiet))).not.toContain('data_model');
  });
});

describe('mayKeepData', () => {
  it.each([
    ['memory:read memory:write', '', true],
    ['organism:read organism:rows', '', true],
    ['ext:invoke', '', true],
    ['memory:read ai:use', '', false],
  ])('declared "%s" reads as %s', (scopes, code, keeps) => { expect(mayKeepData(page({ scopes, code }))).toBe(keeps); });

  it('a page that declares nothing is read by its code', () => {
    expect(mayKeepData(page({ scopes: null }))).toBe(false);
    expect(mayKeepData(page({ scopes: null, code: 'AIMEAT.data.set("note", v);' }))).toBe(true);
    expect(mayKeepData(page({ scopes: null, code: 'fetch("/v1/memory/note", { method: "PUT" })' }))).toBe(true);
  });
});

describe('modelAbsence, for the structure page', () => {
  it('answers the reason, or that nobody gave one, and nothing for a page with a model or no data', () => {
    expect(modelAbsence(page({ notes: { no_model: WHY } }))).toEqual({ reason: WHY });
    expect(modelAbsence(page())).toEqual({ reason: null });
    expect(modelAbsence(page({ model: true }))).toBeNull();
    expect(modelAbsence(page({ scopes: 'memory:read' }))).toBeNull();
    // A reason somebody wrote is shown whatever the permissions say.
    expect(modelAbsence(page({ scopes: 'memory:read', notes: { no_model: WHY } }))).toEqual({ reason: WHY });
  });
});

describe('the build notes take every ready part', () => {
  it('a component of the kit is a part, with its own spelling', () => {
    const out = buildNotesDeclared(page({ notes: { took: [{ part: 'listDetail', why: 'a list with its record beside it' }], passed: [{ part: 'kanban', why: 'nothing here moves between states' }] } }))!;
    expect(out.problems).toEqual([]);
    expect(out.notes.took).toEqual([{ part: 'listDetail', why: 'a list with its record beside it' }]);
  });

  it('a short reason is told, with what a reason says', () => {
    const out = buildNotesDeclared(page({ notes: { no_model: 'custom' } }))!;
    expect(out.notes.noModel).toBeUndefined();
    expect(out.problems.join(' ')).toMatch(/no_model/);
    expect(NO_MODEL_MIN).toBeGreaterThan(10);
  });

  it('a publish counts the Design Book parts alone and complains about no kit component or library', async () => {
    const storage = await setup();
    const out = await publish(storage, page({ model: true, notes: { took: ['listDetail', 'formDialog', 'timeline', 'handbook', 'aimeat-organism'].map((part) => ({ part, why: 'it does what this page needs' })) } }));
    const book = (out as { nextSteps?: { design_book_parts?: { unknown: string[]; notes: string[]; reasons: { took: number } } } }).nextSteps?.design_book_parts;
    expect(book?.unknown).toEqual([]);
    expect(book?.notes).toEqual([]);
    expect(book?.reasons.took).toBe(5);
  });

  it('a name nobody knows is told, and the answer never asks to take a note out', async () => {
    const storage = await setup();
    const out = await publish(storage, page({ model: true, notes: { took: [{ part: 'leiska-nothing-like-it', why: 'it does what this page needs' }] } }));
    const book = (out as { nextSteps?: { design_book_parts?: { unknown: string[]; notes: string[] } } }).nextSteps?.design_book_parts;
    expect(book?.unknown).toEqual(['leiska-nothing-like-it']);
    expect(book?.notes.join(' ')).toMatch(/leiska-nothing-like-it/);
    expect(book?.notes.join(' ')).not.toMatch(/take the name out/);
  });
});

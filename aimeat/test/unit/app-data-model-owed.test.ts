/**
 * @file test/unit/app-data-model-owed.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A new Atelier 2 app that keeps data declares its data model and uses it, and an app of the first
 *   Atelier is never asked: every publish without one
 *   is refused, the first too, and no written reason lets it through. An app from before the rule gets
 *   a note only, and an app that keeps no data, or whose extension stores nothing, hears nothing. The build notes
 *   take every ready part, so a component of the kit is no mistake there.
 * @usage cd aimeat && pnpm vitest run test/unit/app-data-model-owed.test.ts
 * @version-history
 *   v3.0.0 — 2026-12-28 — The rule is Atelier 2's; an app that loads aimeat-atelier.js hears nothing.
 *   v2.1.0 — 2026-12-28 — A model that is only read is refused on a page that saves; modelApp() is a use of the model.
 *   v2.0.0 — 2026-12-27 — The first publish is refused and no reason is accepted.
 *   v1.0.0 — 2026-12-27 — Initial.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { standingAccount } from '../helpers/standing-account.js';
import type { AimeatConfig } from '../../src/config.js';
import { publishApp } from '../../src/services/app/publish.js';
import { forkApp } from '../../src/services/app/lifecycle.js';
import { mayKeepData, modelGap } from '../../src/services/app/internal/data-model-owed.js';
import { buildNotesDeclared, NO_MODEL_MIN } from '../../src/services/design-book-record/build-notes.js';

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
const page = (o: { scopes?: string | null; model?: boolean; notes?: unknown; code?: string; kit?: string } = {}) =>
  '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">'
  + (o.scopes === null ? '' : `<meta name="aimeat-scopes" content="${o.scopes ?? 'memory:read memory:write'}">`)
  + '<meta name="aimeat-level" content="proto"><title>Board</title>'
  + (o.model ? `<script type="application/json" id="aimeat-model">${MODEL}</script>` : '')
  + (o.notes ? `<script type="application/json" id="aimeat-build-notes">${JSON.stringify(o.notes)}</script>` : '')
  + `<script src="/v1/libs/${o.kit ?? 'aimeat-atelier-2'}.js"></script></head><body><main>Board</main><script>${o.code ?? (o.model ? 'const model = AIMEAT.data.model();' : '')}</script></body></html>`;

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
const WARN = { ...config, appOwedOnPublish: 'warn' } as AimeatConfig;
/** An app stored by a version of the node that did not know the rule: no mark on it. */
async function beforeTheRule(storage: SqliteStorage) {
  const app = (await storage.getApp(ALICE, 'board.html'))!;
  delete app.manifest.dataModelOwed;
  await storage.deleteApp(ALICE, 'board.html');
  await storage.createApp(app);
}

describe('a new app that keeps data and has no data model', () => {
  it('is refused at its first publish, and nothing is stored', async () => {
    const storage = await setup();
    const first = await publish(storage, page());
    expect(missing(first)).toEqual(['data_model']);
    expect((first as { refusal: { message: string } }).refusal.message).toMatch(/is not published/);
    expect(await storage.getApp(ALICE, 'board.html')).toBeNull();
  });

  it('is refused whatever reason its build notes give, first and later', async () => {
    const storage = await setup();
    expect(missing(await publish(storage, page({ notes: { no_model: WHY } })))).toEqual(['data_model']);
    await publish(storage, page({ model: true }));
    expect(missing(await publish(storage, page({ notes: { no_model: WHY } })))).toContain('data_model');
    expect((await storage.getApp(ALICE, 'board.html'))?.versionNumber).toBe(1);
  });

  it('is published with a model the page uses, and a block the page never uses is none', async () => {
    const storage = await setup();
    expect(missing(await publish(storage, page({ model: true, code: 'AIMEAT.data.set("a", 1);' })))).toEqual(['data_model']);
    const first = await publish(storage, page({ model: true }));
    expect(first).not.toHaveProperty('refusal');
    expect(hint(first)).toBeUndefined();
    expect(missing(await publish(storage, page({ model: true })))).not.toContain('data_model');
  });

  it('is marked at its first publish', async () => {
    const storage = await setup();
    await publish(storage, page({ model: true }));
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
  it('an app of the first Atelier is published without a model, first and later, and hears nothing', async () => {
    const storage = await setup();
    const v1 = page({ kit: 'aimeat-atelier' });
    const first = await publish(storage, v1);
    expect(first).not.toHaveProperty('refusal');
    expect(hint(first)).toBeUndefined();
    expect((await storage.getApp(ALICE, 'board.html'))?.manifest.dataModelOwed).toBeUndefined();
    expect(missing(await publish(storage, v1))).not.toContain('data_model');
    expect(await modelGap(storage, v1)).toBeNull();
  });

  it('an app from before the rule is updated as before, with a note', async () => {
    const storage = await setup();
    await publish(storage, page(), { config: WARN });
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

describe('an app whose data only its extension could keep', () => {
  const ext = (script: string) => ({
    name: 'board-tools', version: '1.0.0', description: 'd', status: 'active',
    actions: [{ id: 'run', method: 'POST', path: '/run', script: 'run.js', scriptContent: script }],
  });
  const over = (storage: SqliteStorage, script: string) => Object.assign(storage, {
    listExtensions: async () => [ext('')], getExtension: async () => ext(script),
  });
  const calls = page({ scopes: 'ext:invoke', code: 'AIMEAT.data.action("board-tools", "run", {});' });
  it.each([
    ['answers a sum', 'export default async (ctx, i) => { const m = new Map(); m.set("a", i.a); return { sum: i.a + i.b }; }', false],
    ['reads memory only', 'export default async (ctx) => ctx.memory.get("x")', false],
    ['saves to memory', 'export default async (ctx, i) => { await ctx.memory.set("x", i); }', true],
    ['saves to a workspace', 'export default async (ctx, i) => { await ctx.workspace.publishRecords(i); }', true],
    ['saves under another name', 'export default async (ctx, i) => { const store = ctx.memory; await store.set("x", i); }', true],
    ['takes memory out of ctx', 'export default async (ctx, i) => { const { memory: m } = ctx; await m.set("x", i); }', true],
  ])('an extension that %s: refused %s', async (_what, script, refused) => {
    const storage = over(await setup(), script);
    expect(missing(await publish(storage, calls))).toEqual(refused ? ['data_model'] : []);
  });
  // A reading whose time grows with the square of the length needs minutes here, and the test's own limit ends it.
  it('reads a long script that ends in the middle', async () => {
    const storage = over(await setup(), 'export default async () => 1 // {' + ' files'.repeat(300_000));
    expect(await modelGap(storage, calls)).toBeNull();
  });
  it('an extension the page does not name in a readable way counts as one that stores', async () => {
    const storage = over(await setup(), 'export default async () => 1');
    expect(missing(await publish(storage, page({ scopes: 'ext:invoke', code: 'AIMEAT.data.action("board-" + x, "run");' })))).toEqual(['data_model']);
  });
});

describe('a model that is only read', () => {
  const kind = (over: object, field: object) => JSON.stringify({ app: 'board', what: 'Tasks.', usedFor: 'Doing them.', kinds: { task: { label: 'Task', store: 'app', why: 'w', fields: { title: { type: 'text', label: 'Title', readonly: true }, state: { type: 'choice', label: 'State', readonly: true, options: { free: { label: 'Free' }, taken: { label: 'Taken' } }, ...field } }, ...over } } });
  const app = (model: string, scopes?: string) => page({ model: true, scopes, code: 'const model = AIMEAT.data.model({ stores: {} });' }).replace(MODEL, () => model);
  const READ = kind({}, {});

  it('is refused on a page that saves, with what to write, and nothing is stored', async () => {
    const storage = await setup();
    const out = await publish(storage, app(READ));
    expect(missing(out)).toEqual(['data_model']);
    expect((out as { refusal: { message: string } }).refusal.message).toMatch(/moves[\s\S]*modelApp/);
    expect(await storage.getApp(ALICE, 'board.html')).toBeNull();
  });

  it.each([
    ['a field a person fills in', kind({}, { readonly: false })],
    ['a step', kind({}, { moves: [{ id: 'take', label: 'Take', from: 'free', to: 'taken' }] })],
    ['an action of the extension with a button', kind({ tools: ['list', { name: 'take', action: 'board-tools/take', description: 'Take the task', label: 'Take', input: { type: 'object', properties: {} } }] }, {})],
  ])('goes through with %s', async (_what, model) => {
    expect(await modelGap(await setup(), app(model))).toBeNull();
  });

  it('goes through on a page that saves nothing', async () => {
    expect(await modelGap(await setup(), app(READ, 'memory:read'))).toBeNull();
  });

  it('is not refused in an app whose live version is one already', async () => {
    const storage = await setup();
    await publish(storage, app(READ), { config: WARN });
    expect((await storage.getApp(ALICE, 'board.html'))?.manifest.dataModelOwed).toBe(true);
    const second = await publish(storage, app(READ));
    expect(missing(second)).not.toContain('data_model');
    expect(missing(await publish(storage, page()))).toContain('data_model');
  });

  it('is in use through modelApp()', async () => {
    expect(await modelGap(await setup(), page({ model: true, code: 'AIMEAT.atelier.modelApp({ title: "Board" });' }))).toBeNull();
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

describe('modelGap, for the structure page', () => {
  it('answers what the page lacks and what an older version said, and nothing for a model in use or no data', async () => {
    const storage = await setup();
    expect(await modelGap(storage, page({ notes: { no_model: WHY } }))).toEqual({ reason: WHY, unused: false });
    expect(await modelGap(storage, page())).toEqual({ reason: null, unused: false });
    expect(await modelGap(storage, page({ model: true, code: '1;' }))).toEqual({ reason: null, unused: true });
    expect(await modelGap(storage, page({ model: true }))).toBeNull();
    expect(await modelGap(storage, page({ scopes: 'memory:read' }))).toBeNull();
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

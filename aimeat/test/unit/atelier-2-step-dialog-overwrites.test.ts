/**
 * @file test/unit/atelier-2-step-dialog-overwrites.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A step that asks fields and leaves the state as it is ("Tell how it goes" of the template
 *   shell-records) is open in a dialog while the person's AI writes the same record. The Atelier 2
 *   specification says that the write holds only if nothing changed and that nothing is overwritten, for
 *   people, for AIs and between them (services/builder/internal/atelier-2-start.ts).
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installGlobals } from './phaser-stub.mjs';
import { SHELL_RECORDS } from '../../src/data/app-templates/shell-records.js';

declare const document: any;
declare const window: any;

const model = JSON.parse(/<script[^>]*id="aimeat-model"[^>]*>([\s\S]*?)<\/script>/.exec(SHELL_RECORDS)![1]!);
/** The template's own task, kept in one memory record so that the test needs no workspace; the save goes the same way (model-guarded.js). */
const BLOCK = { ...model, kinds: { task: { ...model.kinds.task, store: 'mine' } } };

let restore: () => void;
let node: { value: any; version: number };
const stored = () => node.value.items.t1;
/** What the AI saves meanwhile, straight to the node. */
const aiWrites = (patch: any) => { node = { value: { items: { t1: { ...stored(), ...patch } } }, version: node.version + 1 }; };
const all = (root: any): any[] => [root, ...(root.children || []).flatMap(all)];
const settle = async () => { for (let i = 0; i < 25; i++) await new Promise((r) => setTimeout(r, 0)); };

beforeAll(() => {
  restore = installGlobals({ motion: 'less' });
  const find = document.getElementById?.bind(document);
  document.getElementById = (id: string) => (id === 'aimeat-model' ? { textContent: JSON.stringify(BLOCK) } : find?.(id) ?? null);
});
afterAll(() => restore());

const soon = '2030-01-01T10:00:00.000Z';
beforeEach(() => {
  window.AIMEAT = { auth: { getSession: () => ({ owner: 'bob', ghii: 'bob@n' }), getLang: () => 'en' } };
  node = { version: 3, value: { items: { t1: { title: 'Poster', state: 'doing', maker: 'claude#bob', done: 'Sketch', left: 'Colours', next: soon } } } };
});

/** The dialog of "Tell how it goes" on the task Bob's AI has taken, and the collection behind it. */
const open = async () => {
  vi.resetModules();
  const load = (file: string): Promise<any> => import('../../src/static/sdk-libs/' + file);
  const form = await load('atelier/model-form.js');
  form.tellWhatChanged(true); // what atelier-2/index.js says
  const { boundActions } = await load('atelier/model-bind.js');
  const { appModel } = await load('data/model.js');
  const col = appModel({
    getEntry: async () => ({ key: 'k', version: node.version, visibility: 'owner', value: structuredClone(node.value) }),
    patch: async (_k: string, p: any, o: any) => {
      if (o?.ifVersion != null && o.ifVersion !== node.version) throw Object.assign(new Error('conflict'), { code: 'VERSION_CONFLICT' });
      aiWrites(p.items.t1);
      return { version: node.version };
    },
  }).task;
  await col.load();
  let bound: any;
  const progress = boundActions(col, ['moves'], { open: () => undefined, edit: (rec: any, o: any) => {
    const host = document.createElement('div'); document.body.appendChild(host);
    bound = form.boundForm({ target: host, from: col, rec, fields: o.fields, sets: o.sets, onSubmit: o.onSubmit, submitLabel: o.submitLabel });
  } }).find((a: any) => a.id === 'progress');
  expect(progress.when(col.get('t1'))).toBe(true);
  const first = col.get('t1');
  void progress.run(first);
  const submit = async () => { bound.el.dispatchEvent({ type: 'submit', preventDefault() {} }); await settle(); };
  const said = () => all(document.body).map((n) => n.textContent || '').join(' ');
  return { col, bound, submit, said, undo: () => progress.undo({ ...first }) };
};

describe('"Tell how it goes" open while the AI writes the same task', () => {
  it('works alone', async () => {
    const { bound, submit } = await open();
    bound.setValues({ left: 'Colours and print' });
    await submit();
    expect(stored()).toMatchObject({ done: 'Sketch', left: 'Colours and print' });
  });

  it('keeps what the AI wrote in a field the person did not touch, when the page has heard of it', async () => {
    const { col, bound, submit } = await open();
    aiWrites({ done: 'Sketch, and the final picture is in files/poster.pdf' });
    await col.load(); // the live event
    bound.setValues({ left: 'Colours and print' });
    await submit();
    expect(stored().left).toBe('Colours and print');
    expect(stored().done).toBe('Sketch, and the final picture is in files/poster.pdf');
  });

  it('does not replace unawares what the AI wrote in the field the person writes in', async () => {
    const { bound, submit, said } = await open();
    aiWrites({ done: 'Sketch, and the final picture is in files/poster.pdf' });
    bound.setValues({ done: 'Sketch approved' });
    await submit();
    expect(stored().done).toBe('Sketch, and the final picture is in files/poster.pdf');
    // The form now says what stands there, and the person's next press replaces it.
    expect(said()).toContain('files/poster.pdf');
    await submit();
    expect(stored().done).toBe('Sketch approved');
  });

  it('undoes only what the person wrote', async () => {
    const { col, bound, submit, undo } = await open();
    aiWrites({ done: 'Sketch and frame' });
    await col.load();
    bound.setValues({ left: 'Colours and print' });
    await submit();
    await undo();
    expect(stored()).toMatchObject({ done: 'Sketch and frame', left: 'Colours' });
  });

  it('says that the step is gone when the work was finished meanwhile', async () => {
    const { bound, submit } = await open();
    aiWrites({ state: 'done', done: 'All of it' });
    bound.setValues({ done: 'Sketch approved' });
    await submit();
    expect(stored()).toMatchObject({ state: 'done', done: 'All of it' });
  });
});

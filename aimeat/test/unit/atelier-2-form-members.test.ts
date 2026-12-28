/**
 * @file test/unit/atelier-2-form-members.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A person field in a form of Atelier 2 offers the members of the open project, so a name is picked and
 *   not typed from memory. A form of Atelier 1 offers what it did, the person's own contacts
 *   (sdk-libs/atelier/model-form.js, offerMembers).
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (wish-atelier-2-ryhm-ty-sovelluksen-kokeessa-l-ytyneet-puutteet-ki).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { installGlobals } from './phaser-stub.mjs';

declare const document: any;
declare const window: any;

let restore: () => void;
let modelForm: any;
let asked: string[];

const all = (root: any): any[] => [root, ...(root.children || []).flatMap(all)];
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0)); };
const fields = { title: { type: 'text', label: 'Title' }, asked: { type: 'person', label: 'Who is asked' } };
/** A kind as the form reads it: in one open workspace, or in several. */
const kind = (ref: string, workspaces: any[] = []) => ({
  name: 'question', label: 'Question', title: 'title', model: {}, fields, workspaces,
  store: { files: () => (ref ? { visibility: 'workspace', workspaceRef: ref } : { visibility: 'owner' }) },
  get: () => null, text: () => '',
});
/** Open the form and put the focus in its person field. */
const open = async (col: any, values?: any, ask?: any[], then?: (f: any, input: any) => Promise<void>) => {
  const h = document.createElement('div');
  document.body.appendChild(h);
  const f = modelForm.boundForm({ target: h, from: col, values, fields: ask, onSubmit: async () => {} });
  const input = all(h).find((n) => n.getAttribute && n.getAttribute('role') === 'combobox');
  document.activeElement = input;
  input.dispatchEvent({ type: 'focus' });
  await settle();
  if (then) await then(f, input);
  f.destroy();
};

beforeAll(async () => {
  restore = installGlobals({ motion: 'less' });
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  modelForm = await import('../../src/static/sdk-libs/atelier/model-form.js');
});
afterAll(() => restore());
beforeEach(() => {
  asked = [];
  window.AIMEAT = {
    auth: { getSession: () => ({ owner: 'alice', ghii: 'alice@node-1' }), getLang: () => 'en' },
    organism: { people: async (org: string) => { asked.push(org); return [{ account: 'bob', displayName: 'Bob' }]; } },
    iam: { people: async () => [] },
  };
});

describe('a person field in a form', () => {
  it('of Atelier 2 offers the members of the open project', async () => {
    modelForm.offerMembers(true);
    await open(kind('org-1/ws-1'));
    expect(asked).toEqual(['org-1']);
  });

  it('of Atelier 2 offers the members of the workspace the new record goes to', async () => {
    modelForm.offerMembers(true);
    await open(kind('', [{ orgId: 'org-1', wsId: 'ws-1', name: 'A' }, { orgId: 'org-2', wsId: 'ws-2', name: 'B' }]), { workspace: 'ws-2' });
    expect(asked).toEqual(['org-2']);
  });

  it('of Atelier 2 follows the workspace that the person chooses in the form', async () => {
    modelForm.offerMembers(true);
    const col = kind('', [{ orgId: 'org-1', wsId: 'ws-1', name: 'A' }, { orgId: 'org-2', wsId: 'ws-2', name: 'B' }]);
    const h = document.createElement('div');
    document.body.appendChild(h);
    const f = modelForm.boundForm({ target: h, from: col });
    const input = all(h).find((n) => n.getAttribute && n.getAttribute('role') === 'combobox');
    document.activeElement = input;
    for (const ws of ['ws-1', 'ws-2']) { f.setValues({ workspace: ws }); input.dispatchEvent({ type: 'focus' }); await settle(); }
    expect(asked).toEqual(['org-1', 'org-2']);
    f.destroy();
  });

  it('offers no members of the open project for one that is not made yet', async () => {
    modelForm.offerMembers(true);
    await open(kind('org-1/ws-1'), undefined, ['title', { name: 'asked', org: '' }]);
    expect(asked).toEqual([]);
  });

  it('asks for no members where the records are the person\'s own', async () => {
    modelForm.offerMembers(true);
    await open(kind(''));
    expect(asked).toEqual([]);
  });

  it('of Atelier 1 offers what it did', async () => {
    modelForm.offerMembers(false);
    await open(kind('org-1/ws-1'));
    expect(asked).toEqual([]);
  });
});

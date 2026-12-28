/**
 * @file test/unit/app-model-tools.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The app tools of a data model without a node: what an AI reads about each tool, the binding
 *   and the capability made from it, and how the tools of the model and those an owner wrote live in one
 *   manifest, in the app's package and at its install. The calls themselves are test/e2e-app-model-tools.ts.
 * @usage pnpm exec vitest run test/unit/app-model-tools.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-26 — The full stop after a kind's reason, and dots inside the reason.
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { AppToolsDocSchema } from '../../src/models/app-tool-schemas.js';
import { parseAppModel, modelBlock } from '../../src/services/app-model/data-model.js';
import { toolsFromModel } from '../../src/services/app-model-tools/internal/tools.js';
import { bindingOf, parseBinding, isModelTool } from '../../src/services/app-model-tools/binding.js';
import { modelCapability } from '../../src/services/app-model-tools/capability.js';
import { findBackingCapability } from '../../src/services/component-address/address.js';
import { toolsForPackage, installPackageAppTools } from '../../src/services/component/package-app-tools.js';
import type { Storage } from '../../src/storage/interface.js';

const block = {
  app: 'lent', what: 'What is lent to whom.', usedFor: 'To get things back.',
  kinds: {
    friend: { label: 'Friend', store: 'mine', personal: true, why: 'To know who has it', fields: { name: { type: 'text', label: 'Name', required: true } } },
    loan: {
      label: { en: 'Loan', fi: 'Laina' }, store: 'mine', personal: true, why: 'To remember what is out', tools: ['list', 'save', 'move'],
      conditions: { late: { label: 'Late', when: { due: { before: 'today' } } } },
      fields: {
        item: { type: 'text', label: 'Item', required: true }, to: { type: 'ref', to: 'friend', label: 'To' }, due: { type: 'date', label: 'Due' },
        state: { type: 'choice', label: 'State', default: 'out', options: { out: 'Lent', back: 'Returned' }, moves: [{ id: 'return', label: 'Returned', from: 'out', to: 'back', ask: ['note'] }] },
        note: { type: 'text', label: 'Note' }, photo: { type: 'picture', label: 'Photo' }, seen: { type: 'datetime', label: 'Seen', readonly: true },
      },
    },
  },
};
const html = `<!doctype html><script type="application/json" id="aimeat-model">${JSON.stringify(block)}</script>`;
const parsed = parseAppModel(html);
if (!parsed || 'error' in parsed) throw new Error(JSON.stringify(parsed));
const tools = toolsFromModel('lent.html', modelBlock(html)!, parsed.model);
const tool = (name: string) => tools.find((t) => t.name === name)!;
const props = (name: string) => (tool(name).inputSchema as { properties: Record<string, Record<string, unknown>> }).properties;

describe('the tools a model offers', () => {
  it('are those its kinds name, and a manifest takes them', () => {
    expect(tools.map((t) => t.name)).toEqual(['loan_list', 'loan_save', 'loan_move']);
    expect(AppToolsDocSchema.safeParse({ version: 1, tools }).success).toBe(true);
  });

  it('say what the records are, what a new one needs and where a step is taken', () => {
    expect(tool('loan_save').description).toContain('To remember what is out');
    expect(tool('loan_save').description).toContain('A new record needs: item.');
    expect(tool('loan_save').description).toContain('loan_move');
    expect(tool('loan_move').description).toContain('return = Returned (state: out → back, asks note)');
    expect(props('loan_save').state).toMatchObject({ enum: ['out', 'back', null] });
    expect(props('loan_list').condition).toMatchObject({ enum: ['late', '!late'] });
  });

  it('end the reason with one full stop and keep the dots inside it', () => {
    const described = (why: string) => {
      const page = `<script type="application/json" id="aimeat-model">${JSON.stringify({ ...block, kinds: { ...block.kinds, loan: { ...block.kinds.loan, why } } })}</script>`;
      const model = parseAppModel(page);
      if (!model || 'error' in model) throw new Error(JSON.stringify(model));
      return toolsFromModel('lent.html', modelBlock(page)!, model.model)[0].description;
    };
    expect(described('To remember what is out.')).toContain('Loan: To remember what is out. The records are');
    expect(described('Lent, back... or lost.')).toContain('Loan: Lent, back... or lost. The records are');
  });

  it('leave out a step that a person takes and say that it is theirs, and mark an answer that is needed', () => {
    const state = { ...block.kinds.loan.fields.state, options: { out: 'Lent', back: 'Returned', closed: 'Closed' }, moves: [{ id: 'return', label: 'Returned', from: 'out', to: 'back', ask: [{ name: 'note', required: true }] }, { id: 'close', label: 'Close', from: 'back', to: 'closed', by: 'person' }] };
    const page = `<script type="application/json" id="aimeat-model">${JSON.stringify({ ...block, kinds: { ...block.kinds, loan: { ...block.kinds.loan, fields: { ...block.kinds.loan.fields, state } } } })}</script>`;
    const model = parseAppModel(page);
    if (!model || 'error' in model) throw new Error(JSON.stringify(model));
    const step = toolsFromModel('lent.html', modelBlock(page)!, model.model).find((t) => t.name === 'loan_move')!;
    expect((step.inputSchema as { properties: Record<string, { enum?: string[] }> }).properties.step!.enum).toEqual(['return']);
    expect(step.description).toContain('asks note (needed)');
    expect(step.description).toContain('Only a person takes this step, in the app: Close (state: closed).');
  });

  it('do not ask for what the app sets itself or for a picture', () => {
    expect(Object.keys(props('loan_save'))).toEqual(['id', 'item', 'to', 'due', 'state', 'note']);
  });
});

describe('the binding of such a tool', () => {
  it('names the app, the kind and the verb, also for a file with a colon', () => {
    expect(parseBinding(bindingOf('a:b.html', 'loan', 'save'))).toEqual({ filename: 'a:b.html', kind: 'loan', verb: 'save' });
    for (const id of ['ext:x:list', 'model:lent.html:loan:drop', 'model:loan:list', 'model:lent.html:Loan:list']) expect(parseBinding(id)).toBeNull();
  });

  it('is answered from the binding, for the holder of the manifest, never from a stored capability', async () => {
    const id = bindingOf('lent.html', 'loan', 'list');
    const stored = { getCapability: async () => { throw new Error('asked the store'); } } as unknown as Storage;
    const cap = await findBackingCapability(stored, id, 'alice');
    expect(cap).toEqual(modelCapability(id, 'alice'));
    expect(cap).toMatchObject({ ownerGhii: 'alice', callable: true, status: 'active', source: { type: 'app-model', ref: id } });
  });
});

/** The three calls an install makes of the storage, on one record. */
function oneRecord(value: unknown) {
  let rec = value ? { key: 'apps.copy.html.tools', ownerGaii: 'bob@n', value, visibility: 'public', tags: ['app-tools'], version: 3 } as Record<string, unknown> : null;
  return {
    now: () => rec as { value: { tools: { name: string; action_id?: string }[] } } | null,
    storage: {
      getMemory: async () => rec, getCapability: async () => null, getExtension: async () => null,
      createMemoryIfAbsent: async (r: Record<string, unknown>) => (rec ? null : (rec = r)),
      setMemoryIfVersion: async (r: Record<string, unknown>, v: number) => (rec && rec.version === v ? (rec = { ...r, version: v + 1 }) : null),
    } as unknown as Storage,
  };
}
const ofCopy = tools.map((t) => ({ ...t, action_id: t.action_id!.replace('lent.html', 'copy.html') }));
const install = (storage: Storage, carried: unknown) => installPackageAppTools(storage, { ownerGhii: 'bob@n', filename: 'copy.html', tools: carried, now: '2026-12-25T00:00:00.000Z' });

describe('an app\'s package', () => {
  it('carries the tools the owner wrote and leaves the model\'s to the installed app', () => {
    expect(toolsForPackage({ version: 1, tools: [...tools, { name: 'ask' }] })).toEqual([{ name: 'ask' }]);
    expect(toolsForPackage({ version: 1, tools })).toBeNull();
  });

  it('puts them beside those the installed app\'s publish made', async () => {
    const at = oneRecord({ version: 1, tools: ofCopy });
    await install(at.storage, [{ name: 'ask' }, { name: 'loan_list', description: 'By hand' }, tools[1]]);
    const now = at.now()!.value.tools;
    expect(now.map((t) => t.name)).toEqual(['ask', 'loan_list', 'loan_save', 'loan_move']);
    expect(now.filter(isModelTool).every((t) => t.action_id!.startsWith('model:copy.html:'))).toBe(true);
  });

  it('leaves a list its owner wrote as it is', async () => {
    const at = oneRecord({ version: 1, tools: [{ name: 'mine' }, ...ofCopy] });
    await install(at.storage, [{ name: 'ask' }]);
    expect(at.now()!.value.tools[0]!.name).toBe('mine');
    expect(at.now()!.value.tools.some((t) => t.name === 'ask')).toBe(false);
  });
});

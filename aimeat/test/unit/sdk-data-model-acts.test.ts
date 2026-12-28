/**
 * @file test/unit/sdk-data-model-acts.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An action of the app's own server code that a kind declares with a label is a button of the
 *   page: what the page knows is filled in, the rest is asked, the records are read again after it, and a
 *   refusal comes in the app's words (sdk-libs/data/model-acts.js).
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (wish-uusi-sovellus-ei-julkaistu-ilman-tietomallia-ja-tietomalli-n).
 */
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

type Json = Record<string, any>;
let acts: any;
let ran: Json[];
let reloads: number;
let refuse: Error | null;

/** A kind as model.js hands it to the actions, with the parts they read. */
function kind(tools: any[]): any {
  return {
    name: 'task', raw: { tools }, fields: { state: { type: 'choice' }, note: { type: 'text' }, name: { type: 'text' } }, place: null,
    model: {
      action: async (ext: string, id: string, input: Json) => { ran.push({ ext, id, input }); if (refuse) throw refuse; return { fine: true }; },
      reload: async () => { reloads++; }, inOwnWords: (e: any) => e, home: { where: async () => ({ orgId: 'org-1', wsId: 'ws-1' }) },
    },
  };
}
const SEND = {
  name: 'task_send', label: 'Send', action: 'ext:mailer:send', done: 'Sent', given: { task: 'id', subject: 'name', org: 'organism', ws: 'workspace' },
  input: { type: 'object', required: ['to', 'note'], properties: {
    task: { type: 'string' }, subject: { type: 'string' }, org: { type: 'string' }, ws: { type: 'string' }, note: { type: 'string' },
    to: { type: 'string', title: 'To whom' }, tone: { enum: ['kind', 'short'] }, copies: { type: ['integer', 'null'], minimum: 1, maximum: 5 }, urgent: { type: 'boolean' }, body: { type: 'string', maxLength: 4000 },
  } },
};
const REC = { id: 't1', name: 'Hall', state: 'open' };

beforeAll(async () => {
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  acts = await import('../../src/static/sdk-libs/data/model-acts.js');
});
beforeEach(() => { ran = []; reloads = 0; refuse = null; });

describe('the actions a kind declares', () => {
  it('are buttons when they have a label, and a tool for agents alone without one', () => {
    const col = kind([SEND, { name: 'task_sync', action: 'ext:mailer:sync' }, 'list']);
    expect(acts.actsOf(col).map((a: any) => [a.id, a.label, a.alone, a.done])).toEqual([['send', 'Send', false, 'Sent']]);
  });

  it('ask only what the page does not know, a field of the kind as that field', () => {
    const [send] = acts.actsOf(kind([SEND]), REC);
    expect(send.ask.map((f: any) => f.name)).toEqual(['note', 'to', 'tone', 'copies', 'urgent', 'body']);
    expect(send.ask[0]).toEqual({ name: 'note', required: true });
    expect(send.ask[1]).toMatchObject({ label: 'To whom', type: 'text', required: true });
    expect(send.ask.slice(2).map((f: any) => f.type)).toEqual(['choice', 'number', 'yesno', 'longtext']);
    expect(send.ask[3]).toMatchObject({ min: 1, max: 5 });
  });

  it('stand on the record only while their condition holds, and beside Add when they take no record', () => {
    const col = kind([{ ...SEND, when: { state: 'open' } }, { name: 'task_import', label: 'Import', action: 'ext:mailer:import', given: { ws: 'workspace' }, input: {} }]);
    expect(acts.actsOf(col, REC).map((a: any) => a.id)).toEqual(['send']);
    expect(acts.actsOf(col, { ...REC, state: 'done' })).toEqual([]);
    expect(acts.actsOf(col).filter((a: any) => a.alone).map((a: any) => a.id)).toEqual(['import']);
  });
});

describe('a declared action', () => {
  it('gets the record, the place and what the person wrote, and the records are read again', async () => {
    expect(await acts.runAct(kind([SEND]), 'send', REC, { to: 'bob', note: '', id: 'other' })).toEqual({ fine: true });
    expect(ran).toEqual([{ ext: 'mailer', id: 'send', input: { to: 'bob', task: 't1', subject: 'Hall', org: 'org-1', ws: 'ws-1' } }]);
    expect(reloads).toBe(1);
  });

  it('goes to the workspace the record is in when the kind has several', async () => {
    const col = kind([SEND]);
    col.place = { many: true, list: [{ orgId: 'org-1', wsId: 'ws-1' }, { orgId: 'org-2', wsId: 'ws-2' }] };
    await acts.runAct(col, 'send', { ...REC, workspace: 'ws-2' }, {});
    expect(ran[0]!.input).toMatchObject({ org: 'org-2', ws: 'ws-2' });
  });

  it('reads an extension name that has an owner in it', async () => {
    await acts.runAct(kind([{ ...SEND, action: 'ext:alice/mailer:send' }]), 'send', REC, {});
    expect(ran[0]).toMatchObject({ ext: 'alice/mailer', id: 'send' });
  });

  it('that is refused rejects, and reads nothing again', async () => {
    refuse = Object.assign(new Error('No address'), { code: 'NO_ADDRESS' });
    await expect(acts.runAct(kind([SEND]), 'send', REC, {})).rejects.toThrow('No address');
    expect(reloads).toBe(0);
  });

  it('that is not declared names the ones that are', async () => {
    await expect(acts.runAct(kind([SEND]), 'post', REC, {})).rejects.toThrow(/declares no such action with a label. It has: send/);
  });
});

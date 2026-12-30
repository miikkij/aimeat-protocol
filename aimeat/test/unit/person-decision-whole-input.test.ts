/**
 * @file test/unit/person-decision-whole-input.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The person can read the whole input of an extension action before they allow it. The
 *   approval showed the first 300 characters, no page read the rest, and the approval runs all of it
 *   (up to 16 000 characters). Now a long input says that only its start is shown, the bell and the
 *   Notifications page open the whole of it from the request record, the push carries no buttons for
 *   it, and the chat path says where the whole input is.
 *
 *   FAIL FIRST, 2026-12-30: "a long input says so", "the push of a long input carries no buttons" and
 *   the page's helpers were red on the old code. The short input was green before and after.
 * @usage cd aimeat && pnpm exec vitest run test/unit/person-decision-whole-input.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98, unit S, item 1).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { ExtensionRecord, Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { askPersonToDecide } from '../../src/services/extension/internal/person-decision.js';
import { readPublishRequest, summarizePublishRequest } from '../../src/services/publish-requests/store.js';
import { setNotifyPushService } from '../../src/services/notify.js';
import type { PushPayload, PushService } from '../../src/services/notifications/push.js';
// @ts-expect-error a browser module under public/ with no declaration file
import { readableInput, wholeInputOf } from '../../public/js/services/notifications.js';

const NODE = 'node-1';
/** One account per test: the node sends one push per sender and window to a person, in this process. */
const OWNERS = ['alice', 'bob', 'carol', 'dave'];
let owner = '';
const ghii = () => `${owner}@${NODE}`;
const config = { nodeId: NODE, baseUrl: 'https://node.example', defaultLocale: 'en' } as unknown as AimeatConfig;
const TAIL = 'the-field-that-matters';
const LONG = { note: 'a'.repeat(1_000), price: TAIL };
const SHORT = { post: 'p1', verdict: 'approve' };

const ext = {
  id: 'e1', name: 'market', author: 'alice', version: '1.0.0', status: 'active', visibility: 'private',
  actions: [{ id: 'accept', method: 'POST', path: '/accept', scriptContent: 'export default async () => ({})', decision: 'person' }],
} as unknown as ExtensionRecord;

interface Notice { type: string; ref?: string; body: string; actions: Array<{ id: string }>; i18n?: { key: string; vars: Record<string, string> } }

let storage: Storage & { close(): void | Promise<void> };
let pushes: PushPayload[] = [];

beforeEach(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as typeof storage;
  pushes = [];
  owner = OWNERS.shift() ?? 'erin';
  setNotifyPushService({ enabled: true, sendNotification: async (_to: string, p: PushPayload) => { pushes.push(p); return true; } } as unknown as PushService);
});
afterEach(async () => { setNotifyPushService(null); await storage.close(); });

async function ask(input: unknown): Promise<{ body: Record<string, unknown>; notice: Notice }> {
  const out = await askPersonToDecide({ storage, config }, {
    ext, extRef: 'market', action: ext.actions[0], input, caller: { gaii: `helper#${ghii()}`, owner, kind: 'agent' },
  });
  if (!out.ok) throw new Error(`${out.code}: ${out.message}`);
  const notice = (await storage.listMemory(ghii())).map(r => r.value as Notice).find(n => n.type === 'approval_request');
  return { body: out.body as unknown as Record<string, unknown>, notice: notice! };
}

describe('an action that waits for the person', () => {
  it('a long input says so, on the notice and to the one who asked, and the request holds all of it', async () => {
    const { body, notice } = await ask(LONG);
    const whole = JSON.stringify(LONG);
    expect(notice.i18n?.key).toBe('approval_extension_decision_long');
    expect(notice.i18n?.vars.chars).toBe(String(whole.length));
    expect(notice.body).toContain(String(whole.length));
    // The decision stays on the notice: a long input is asked, never refused.
    expect(notice.actions.map(a => a.id)).toEqual(['deny', 'allow']);

    const id = String(body.request_id);
    const read = summarizePublishRequest((await readPublishRequest(storage, ghii(), id))!, Date.now(), { allItems: true });
    expect(read.target.input).toBe(whole);
    // What an AI passes on in a chat says that this is the start, and where the whole of it is.
    expect(read.asks).toContain(`the first 300 of ${whole.length} characters`);
    expect(read.asks).toContain('target.input');
    expect(String(body.asks)).toContain('target.input');
  });

  it('the push of a long input carries no buttons, so the person decides where the whole is shown', async () => {
    await ask(LONG);
    expect(pushes).toHaveLength(1);
    expect(pushes[0].actions ?? []).toEqual([]);
    expect((pushes[0].data as { actions?: unknown[] } | undefined)?.actions ?? []).toEqual([]);
  });

  it('the page opens the whole input of the notice it shows', async () => {
    const { body, notice } = await ask(LONG);
    expect(wholeInputOf(notice)).toEqual({ id: body.request_id, chars: String(JSON.stringify(LONG).length) });
  });

  it('USE KEPT: a short input is shown whole, with its buttons on the push too', async () => {
    const { body, notice } = await ask(SHORT);
    expect(notice.i18n).toEqual({ key: 'approval_extension_decision', vars: { who: 'helper', extension: 'market', action: 'accept', input: JSON.stringify(SHORT) } });
    expect(String(body.asks)).not.toContain('target.input');
    expect(pushes[0].actions?.map(a => a.action)).toEqual(['deny', 'allow']);
    expect(wholeInputOf(notice)).toBeNull();
  });
});

describe('the words of the page', () => {
  it('opens a notice stored before the longer text, whose input ends with an ellipsis', () => {
    const id = '00000000-0000-4000-8000-000000000000';
    expect(wholeInputOf({ ref: `publish-request:${id}`, i18n: { key: 'approval_extension_decision', vars: { input: '{"a":"…' } } })).toEqual({ id, chars: '' });
    expect(wholeInputOf({ ref: `publish-request:${id}`, i18n: { key: 'publish_request', vars: { input: 'x…' } } })).toBeNull();
    expect(wholeInputOf({ i18n: { key: 'approval_extension_decision_long', vars: {} } })).toBeNull();
  });

  it('writes the input one field to a line, and a deeply nested or unreadable one as it was sent', () => {
    expect(readableInput('{"a":1,"b":"x"}')).toBe('{\n  "a": 1,\n  "b": "x"\n}');
    const deep = `${'['.repeat(4_000)}${']'.repeat(4_000)}`;
    expect(readableInput(deep)).toBe(deep);
    expect(readableInput('not json')).toBe('not json');
  });
});

/**
 * @file test/unit/hosted-computers-dispatch.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_admin_computers on the CLI dispatch: each action reaches its own route with the
 *   parameters that belong to it, and an unknown action or a missing parameter sends nothing.
 * @usage pnpm exec vitest run test/unit/hosted-computers-dispatch.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (consumer accounts phase 9).
 */
import { describe, it, expect } from 'vitest';
import { CONNECT_CLI_TOOLS } from '../../src/cli/connect/tool-call.js';
import type { JsonObject } from '../../src/tool-dispatch/tool-call-helpers.js';

interface Sent { method: string; path: string; body?: unknown }

const sent: Sent[] = [];
let answer: unknown;
async function run(input: JsonObject): Promise<Sent[]> {
  sent.length = 0;
  const push = async (method: string, path: string, body?: unknown) => {
    // As it travels: a field with no value is not in the JSON.
    sent.push({ method, path, ...(body === undefined ? {} : { body: JSON.parse(JSON.stringify(body)) as unknown }) });
    return { ok: true, data: {} };
  };
  const tool = CONNECT_CLI_TOOLS.find(t => t.name === 'aimeat_admin_computers');
  if (!tool) throw new Error('aimeat_admin_computers is not in the CLI dispatch table');
  answer = await tool.handler({ client: { get: (p: string) => push('GET', p), put: (p: string, b?: unknown) => push('PUT', p, b), delete: (p: string) => push('DELETE', p) } } as never, input);
  return [...sent];
}

const at = '/v1/admin/owners/alice/computers/order-1';
const order = { name: 'alice', ref: 'order-1' };

describe('aimeat_admin_computers on the CLI dispatch', () => {
  it('lists by account, one page at a time, also without an action', async () => {
    const page = [{ method: 'GET', path: '/v1/admin/computers?name=alice&limit=50&cursor=c-1' }];
    expect(await run({ action: 'list', name: 'alice', limit: 50, cursor: 'c-1' })).toEqual(page);
    expect(await run({ name: 'alice', limit: 50, cursor: 'c-1' })).toEqual(page);
  });

  it('reads and ends one order', async () => {
    expect(await run({ action: 'get', ...order })).toEqual([{ method: 'GET', path: at }]);
    expect(await run({ action: 'remove', ...order })).toEqual([{ method: 'DELETE', path: at }]);
  });

  it('gives a computer with its name and text, and an empty text takes the text away', async () => {
    expect(await run({ action: 'add', ...order, public_key: 'k-1', computer_name: 'Mine', notice: 'Paid.' }))
      .toEqual([{ method: 'PUT', path: at, body: { public_key: 'k-1', name: 'Mine', notice: 'Paid.' } }]);
    expect(await run({ action: 'add', ...order, public_key: 'k-1', notice: '' })).toEqual([{ method: 'PUT', path: at, body: { public_key: 'k-1', notice: '' } }]);
  });

  it('replaces the key on its own route', async () => {
    expect(await run({ action: 'replace_key', ...order, public_key: 'k-2' })).toEqual([{ method: 'PUT', path: `${at}/key`, body: { public_key: 'k-2' } }]);
  });

  it('sends nothing for an unknown action, without the order or without a key', async () => {
    expect(await run({ action: 'undo', ...order, public_key: 'k-1' })).toEqual([]);
    expect(answer).toMatchObject({ ok: false });
    for (const bad of [{ action: 'remove', name: 'alice' }, { action: 'add', ...order }, { action: 'replace_key', ...order }]) {
      await expect(run(bad)).rejects.toThrow();
      expect(sent).toEqual([]);
    }
  });
});

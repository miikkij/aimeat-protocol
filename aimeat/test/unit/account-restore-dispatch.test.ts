/**
 * @file test/unit/account-restore-dispatch.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_admin_account_restore on the CLI dispatch: each action reaches its own route with the
 *   parameters that belong to it, and an unknown action or a missing backup sends nothing.
 * @usage pnpm exec vitest run test/unit/account-restore-dispatch.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (consumer accounts phase 7).
 */
import { describe, it, expect } from 'vitest';
import { CONNECT_CLI_TOOLS } from '../../src/cli/connect/tool-call.js';
import type { JsonObject } from '../../src/tool-dispatch/tool-call-helpers.js';

interface Sent { method: string; path: string; query: Record<string, string>; body?: unknown }

const sent: Sent[] = [];
let answer: unknown;
async function run(input: JsonObject): Promise<Sent[]> {
  sent.length = 0;
  const push = async (method: string, url: string, body?: unknown) => {
    const u = new URL(url, 'http://node.test');
    // As it travels: a field with no value is not in the JSON.
    sent.push({ method, path: u.pathname, query: Object.fromEntries(u.searchParams), ...(body === undefined ? {} : { body: JSON.parse(JSON.stringify(body)) as unknown }) });
    return { ok: true, data: {} };
  };
  const tool = CONNECT_CLI_TOOLS.find(t => t.name === 'aimeat_admin_account_restore');
  if (!tool) throw new Error('aimeat_admin_account_restore is not in the CLI dispatch table');
  answer = await tool.handler({ client: { get: (p: string) => push('GET', p), post: (p: string, b?: unknown) => push('POST', p, b) } } as never, input);
  return [...sent];
}

const at = '/v1/admin/owners/alice/restore';

describe('aimeat_admin_account_restore on the CLI dispatch', () => {
  it('reads the status with every filter, also without an action', async () => {
    const filters = { state: 'changed', kind: 'file', offset: 100, limit: 50 };
    const status = { method: 'GET', path: at, query: { state: 'changed', kind: 'file', offset: '100', limit: '50' } };
    expect(await run({ name: 'alice', action: 'status', ...filters })).toEqual([status]);
    expect(await run({ name: 'alice', ...filters })).toEqual([status]);
  });

  it('compares with the backup and its password', async () => {
    expect(await run({ name: 'alice', action: 'compare', backup: 'b-1', password: 'long enough' }))
      .toEqual([{ method: 'POST', path: `${at}/compare`, query: {}, body: { backup: 'b-1', password: 'long enough' } }]);
  });

  it('restores what is named, and leaves the choice of everything missing to the node', async () => {
    const restore = async (more: JsonObject) => (await run({ name: 'alice', action: 'restore', backup: 'b-1', ...more }))[0];
    expect(await restore({})).toEqual({ method: 'POST', path: at, query: {}, body: { backup: 'b-1' } });
    expect((await restore({ missing: 'none', replace_ids: ['c-1'], password: 'long enough' }))?.body)
      .toEqual({ backup: 'b-1', password: 'long enough', missing: 'none', replace: ['c-1'] });
    expect((await restore({ missing_ids: ['m-1', 'm-2'] }))?.body).toEqual({ backup: 'b-1', missing: ['m-1', 'm-2'] });
  });

  it('sends nothing for an unknown action or without a backup', async () => {
    expect(await run({ name: 'alice', action: 'undo', backup: 'b-1' })).toEqual([]);
    expect(answer).toMatchObject({ ok: false });
    for (const action of ['compare', 'restore']) {
      await expect(run({ name: 'alice', action })).rejects.toThrow('backup');
      expect(sent).toEqual([]);
    }
  });
});

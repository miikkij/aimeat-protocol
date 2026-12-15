/**
 * @file test/unit/account-move-dispatch.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Every action of aimeat_account_move on the CLI dispatch (/local/call) reaches its route
 *   with the fields that action carries (federation phase 4). cli-tool-param-forwarding.test.ts probes
 *   one action; the fields that ride on another are measured here: request_id and move_key on
 *   "confirm", move_key, log and agents on "with_key".
 * @usage cd aimeat && pnpm exec vitest run test/unit/account-move-dispatch.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial (federation phase 4, 4.3).
 */
import { describe, it, expect } from 'vitest';
import { CONNECT_CLI_TOOLS } from '../../src/cli/connect/tool-call.js';
import type { JsonObject } from '../../src/tool-dispatch/tool-call-helpers.js';

interface Sent { method: string; path: string; body?: unknown }

function run(input: JsonObject): Promise<Sent[]> {
  const sent: Sent[] = [];
  const ok = { ok: true, data: {} } as never;
  const push = (method: string, path: string, body?: unknown) => { sent.push({ method, path, body }); return Promise.resolve(ok); };
  const ctx = {
    client: { get: (p: string) => push('GET', p), post: (p: string, b?: unknown) => push('POST', p, b) },
    config: { agent: 'probe', owner: 'prober', node_url: 'http://node.test' },
    agentPath: 'probe',
  };
  const tool = CONNECT_CLI_TOOLS.find(t => t.name === 'aimeat_account_move');
  if (!tool) throw new Error('aimeat_account_move is not in the CLI dispatch table');
  return Promise.resolve(tool.handler(ctx as never, input)).then(() => sent);
}

describe('aimeat_account_move on the CLI dispatch', () => {
  it('every action reaches its route', async () => {
    expect(await run({ action: 'status' })).toEqual([{ method: 'GET', path: '/v1/identity', body: undefined }]);
    expect((await run({ action: 'start' }))[0]?.path).toBe('/v1/identity/move');
    expect((await run({ action: 'cancel' }))[0]?.path).toBe('/v1/identity/move/cancel');
    expect((await run({ action: 'arrived' }))[0]?.path).toBe('/v1/identity/move/arrived');
    expect((await run({ action: 'move_key' }))[0]?.path).toBe('/v1/identity/move-key');
  });

  it('confirm carries request_id and move_key', async () => {
    const [sent] = await run({ action: 'confirm', request_id: 'mv-zqxrequestzqx', move_key: 'zqxkeyzqx' });
    expect(sent).toEqual({ method: 'POST', path: '/v1/identity/move/confirm', body: { request_id: 'mv-zqxrequestzqx', move_key: 'zqxkeyzqx' } });
  });

  it('with_key carries move_key, log and agents', async () => {
    // A log the catalog schema takes (one signed entry): the dispatch refuses an empty one since 2026-12-15.
    const log = { id: 'ap1-zqxlogzqx', entries: [{ text: 'zqxtextzqx', signature: 'zqxsigzqx', signer: 'home' }] };
    const agents = [{ gaii: 'bot#a@b', public_key: 'zqxpubzqx' }];
    const [sent] = await run({ action: 'with_key', move_key: 'zqxkeyzqx', log, agents });
    expect(sent).toEqual({ method: 'POST', path: '/v1/identity/move/with-key', body: { move_key: 'zqxkeyzqx', log, agents } });
  });
});

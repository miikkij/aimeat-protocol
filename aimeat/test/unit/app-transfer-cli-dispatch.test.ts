/**
 * @file test/unit/app-transfer-cli-dispatch.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The connector's aimeat_app_transfer (tool-dispatch/tool-call-defs-app-transfer.ts) sends
 *   the accept's offered_at to POST /v1/apps/{appId}/transfer/accept, and an empty body without it.
 *   test/unit/cli-tool-param-forwarding.test.ts probes the offer action only, so the accept's parameter
 *   is measured here.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-transfer-cli-dispatch.test.ts
 * @version-history
 *   2026-12-17 — Initial (security review portion 25, F-fdcc8dfd91).
 */
import { describe, it, expect } from 'vitest';
import { appTransferCliTools } from '../../src/tool-dispatch/tool-call-defs-app-transfer.js';

type Sent = { method: string; path: string; body?: unknown };

async function send(input: Record<string, unknown>): Promise<Sent[]> {
  const sent: Sent[] = [];
  const at = (method: string) => async (path: string, body?: unknown) => { sent.push({ method, path, ...(body !== undefined ? { body } : {}) }); return { ok: true }; };
  const client = { get: at('GET'), post: at('POST'), put: at('PUT'), delete: at('DELETE'), patch: at('PATCH') };
  const tool = appTransferCliTools.find(t => t.name === 'aimeat_app_transfer')!;
  await tool.handler({ client } as never, input as never);
  return sent;
}

describe('aimeat_app_transfer on the connector', () => {
  it('the accept names the offer it read, and sends an empty body without one', async () => {
    const app = 'app_1';
    expect(await send({ action: 'accept', app_id: app, offered_at: '2026-12-17T10:00:00.000Z' }))
      .toEqual([{ method: 'POST', path: `/v1/apps/${app}/transfer/accept`, body: { offered_at: '2026-12-17T10:00:00.000Z' } }]);
    expect(await send({ action: 'accept', app_id: app })).toEqual([{ method: 'POST', path: `/v1/apps/${app}/transfer/accept`, body: {} }]);
  });
});

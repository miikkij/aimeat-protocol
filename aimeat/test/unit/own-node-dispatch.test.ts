/**
 * @file test/unit/own-node-dispatch.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_own_node on the CLI dispatch (federation phase C.1): each action reaches its route
 *   of routes/federation-peer/own-nodes.ts with every parameter it takes.
 * @usage pnpm exec vitest run test/unit/own-node-dispatch.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-16 — Initial (federation phase C.1).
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
    client: { get: (p: string) => push('GET', p), post: (p: string, b?: unknown) => push('POST', p, b), delete: (p: string) => push('DELETE', p) },
    config: { agent: 'probe', owner: 'prober', node_url: 'http://node.test' },
    agentPath: 'probe',
  };
  const tool = CONNECT_CLI_TOOLS.find(t => t.name === 'aimeat_own_node');
  if (!tool) throw new Error('aimeat_own_node is not in the CLI dispatch table');
  return Promise.resolve(tool.handler(ctx as never, input)).then(() => sent);
}

describe('aimeat_own_node on the CLI dispatch', () => {
  it('list reads the person\'s own nodes', async () => {
    expect(await run({ action: 'list' })).toEqual([{ method: 'GET', path: '/v1/federation/own-nodes', body: undefined }]);
  });

  it('code names the network in the path and sends kind, label and ttl_hours', async () => {
    const [c] = await run({ action: 'code', network: 'zqxnetzqx', kind: 'backup', label: 'zqxlabelzqx', ttl_hours: 12 });
    expect(c).toEqual({ method: 'POST', path: '/v1/federation/networks/zqxnetzqx/own-nodes', body: { kind: 'backup', label: 'zqxlabelzqx', ttl_hours: 12 } });
  });

  it('remove names the network and the node in the path', async () => {
    expect(await run({ action: 'remove', network: 'zqxnetzqx', node_id: 'zqxnodezqx' })).toEqual([{ method: 'DELETE', path: '/v1/federation/networks/zqxnetzqx/own-nodes/zqxnodezqx', body: undefined }]);
  });
});

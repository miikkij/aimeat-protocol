/**
 * @file test/unit/network-agreement-dispatch.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Every action of aimeat_network_agreement on the CLI dispatch (/local/call) reaches its
 *   route with the fields it carries (federation phase 4, 4.4). cli-tool-param-forwarding.test.ts probes
 *   "propose"; `agreement`, which rides on approve, refuse and end, is measured here.
 * @usage cd aimeat && pnpm exec vitest run test/unit/network-agreement-dispatch.test.ts
 * @version-history
 *   2026-12-23 — ask_handover, handover_choice, handover_accept and handover_refuse (security review portion 47).
 *   v1.1.0 — 2026-12-14 — hand_over and retire (4.5).
 *   v1.0.0 — 2026-12-14 — Initial (federation phase 4, 4.4).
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
    client: { get: (p: string) => push('GET', p), post: (p: string, b?: unknown) => push('POST', p, b), put: (p: string, b?: unknown) => push('PUT', p, b) },
    config: { agent: 'probe', owner: 'prober', node_url: 'http://node.test' },
    agentPath: 'probe',
  };
  const tool = CONNECT_CLI_TOOLS.find(t => t.name === 'aimeat_network_agreement');
  if (!tool) throw new Error('aimeat_network_agreement is not in the CLI dispatch table');
  return Promise.resolve(tool.handler(ctx as never, input)).then(() => sent);
}

describe('aimeat_network_agreement on the CLI dispatch', () => {
  it('list and propose name the network', async () => {
    expect(await run({ action: 'list', network: 'neta' })).toEqual([{ method: 'GET', path: '/v1/federation/networks/neta/agreements', body: undefined }]);
    const [p] = await run({ action: 'propose', network: 'neta', partner_url: 'https://hub.test', partner_network: 'netb', map: { a: 'b' }, valid_days: 30 });
    expect(p).toEqual({ method: 'POST', path: '/v1/federation/networks/neta/agreements', body: { partner_url: 'https://hub.test', partner_network: 'netb', map: { a: 'b' }, valid_days: 30 } });
  });

  it('approve, refuse and end name the agreement', async () => {
    const [a] = await run({ action: 'approve', agreement: 'agr-zqxagreementzqx', map: { c: 'd' } });
    expect(a).toEqual({ method: 'POST', path: '/v1/federation/agreements/agr-zqxagreementzqx/approve', body: { map: { c: 'd' } } });
    expect((await run({ action: 'refuse', agreement: 'agr-zqxagreementzqx' }))[0]?.path).toBe('/v1/federation/agreements/agr-zqxagreementzqx/refuse');
    expect((await run({ action: 'end', agreement: 'agr-zqxagreementzqx' }))[0]?.path).toBe('/v1/federation/agreements/agr-zqxagreementzqx/end');
  });

  it('ask_handover rides on propose and approve, and handover_choice sends it alone; the two decisions name the agreement', async () => {
    const [p] = await run({ action: 'propose', network: 'neta', partner_url: 'https://hub.test', partner_network: 'netb', map: { a: 'b' }, ask_handover: true });
    expect(p?.body).toEqual({ partner_url: 'https://hub.test', partner_network: 'netb', map: { a: 'b' }, ask_handover: true });
    expect((await run({ action: 'approve', agreement: 'agr-zqxagreementzqx', map: { c: 'd' }, ask_handover: true }))[0]?.body).toEqual({ map: { c: 'd' }, ask_handover: true });
    expect(await run({ action: 'handover_choice', agreement: 'agr-zqxagreementzqx', ask_handover: false })).toEqual([{ method: 'PUT', path: '/v1/federation/agreements/agr-zqxagreementzqx/handover-choice', body: { ask_handover: false } }]);
    expect(await run({ action: 'handover_accept', agreement: 'agr-zqxagreementzqx' })).toEqual([{ method: 'POST', path: '/v1/federation/agreements/agr-zqxagreementzqx/handover-accept', body: {} }]);
    expect(await run({ action: 'handover_refuse', agreement: 'agr-zqxagreementzqx' })).toEqual([{ method: 'POST', path: '/v1/federation/agreements/agr-zqxagreementzqx/handover-refuse', body: {} }]);
  });

  it('hand_over and retire name the agreement (4.5, merging two networks)', async () => {
    expect(await run({ action: 'hand_over', agreement: 'agr-zqxagreementzqx' })).toEqual([{ method: 'POST', path: '/v1/federation/agreements/agr-zqxagreementzqx/hand-over', body: {} }]);
    expect(await run({ action: 'retire', agreement: 'agr-zqxagreementzqx' })).toEqual([{ method: 'POST', path: '/v1/federation/agreements/agr-zqxagreementzqx/retire', body: {} }]);
  });
});

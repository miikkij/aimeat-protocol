/**
 * @file test/unit/app-organism-cli-dispatch.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The connector's aimeat_app_organism (tool-dispatch/tool-call-defs-app-organism.ts) sends
 *   each action to its route with its own parameters: list with and without an organism, status,
 *   bind with a note, builders with a group and level (and null for none), the answers, keep, cancel
 *   and unbind. test/unit/cli-tool-param-forwarding.test.ts probes one action per tool, so the
 *   parameters of the others are measured here.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-organism-cli-dispatch.test.ts
 * @version-history
 *   2026-12-08 — Initial (app space phase 4: list without an organism made the other actions' parameters measurable only here).
 */
import { describe, it, expect } from 'vitest';
import { appOrganismCliTools } from '../../src/tool-dispatch/tool-call-defs-app-organism.js';

type Sent = { method: string; path: string; body?: unknown };

async function send(input: Record<string, unknown>): Promise<Sent[]> {
  const sent: Sent[] = [];
  const at = (method: string) => async (path: string, body?: unknown) => { sent.push({ method, path, ...(body !== undefined ? { body } : {}) }); return { ok: true }; };
  const client = { get: at('GET'), post: at('POST'), put: at('PUT'), delete: at('DELETE'), patch: at('PATCH') };
  const tool = appOrganismCliTools.find(t => t.name === 'aimeat_app_organism')!;
  await tool.handler({ client } as never, input as never);
  return sent;
}

describe('aimeat_app_organism on the connector', () => {
  it('lists one organism\'s apps, or every organism of the person\'s', async () => {
    expect(await send({ action: 'list', organism_id: 'org1' })).toEqual([{ method: 'GET', path: '/v1/organisms/org1/app-bindings' }]);
    expect(await send({ action: 'list' })).toEqual([{ method: 'GET', path: '/v1/me/organism-apps' }]);
  });

  it('sends each action on one app to its route with its own parameters', async () => {
    const app = 'app_1';
    expect(await send({ action: 'status', app_id: app })).toEqual([{ method: 'GET', path: `/v1/apps/${app}/organism` }]);
    expect(await send({ action: 'bind', app_id: app, organism_id: 'org1', note: 'ours' }))
      .toEqual([{ method: 'POST', path: `/v1/apps/${app}/organism`, body: { organism_id: 'org1', note: 'ours' } }]);
    expect(await send({ action: 'builders', app_id: app, group: 'makers', level: 'publisher' }))
      .toEqual([{ method: 'PUT', path: `/v1/apps/${app}/organism/builders`, body: { group: 'makers', level: 'publisher' } }]);
    expect(await send({ action: 'builders', app_id: app, group: null }))
      .toEqual([{ method: 'PUT', path: `/v1/apps/${app}/organism/builders`, body: { group: null } }]);
    for (const answer of ['accept', 'decline', 'keep']) {
      expect(await send({ action: answer, app_id: app })).toEqual([{ method: 'POST', path: `/v1/apps/${app}/organism/${answer}`, body: {} }]);
    }
    expect(await send({ action: 'cancel', app_id: app })).toEqual([{ method: 'DELETE', path: `/v1/apps/${app}/organism/request` }]);
    expect(await send({ action: 'unbind', app_id: app })).toEqual([{ method: 'DELETE', path: `/v1/apps/${app}/organism` }]);
  });
});

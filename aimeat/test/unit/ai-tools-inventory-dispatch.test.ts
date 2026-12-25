/**
 * @file test/unit/ai-tools-inventory-dispatch.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What `aimeat_admin_agents` puts on the wire from the CLI dispatch, the endpoint a
 *   fleet daemon and the connector MCP call, for the inventory of AI tools.
 *
 *   WHY IT IS ITS OWN FILE. cli-tool-param-forwarding.test.ts probes one parameter at a time with
 *   `view` held at "inventory", and `csv`, `program` and `owners` belong to the actions import and
 *   invite only. One probe run cannot exercise those branches, so they are listed there as
 *   conditional and measured here, with the route each branch must reach.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ai-tools-inventory-dispatch.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-25 — The actions anchor and move_to_key (security review, item E2.5).
 *   v1.0.0 — 2026-12-05 — Initial (wish-varjoagenttien-kartoitus).
 */
import { describe, it, expect } from 'vitest';
import { CONNECT_CLI_TOOLS } from '../../src/cli/connect/tool-call.js';
import type { JsonObject } from '../../src/tool-dispatch/tool-call-helpers.js';

interface Sent { method: string; path: string; body?: unknown }

async function run(input: JsonObject): Promise<{ sent: Sent[]; out: unknown }> {
    const sent: Sent[] = [];
    const ok = { ok: true, data: {} } as never;
    const push = (method: string, path: string, body?: unknown) => { sent.push({ method, path, body }); return Promise.resolve(ok); };
    const ctx = {
        client: {
            get: (p: string) => push('GET', p),
            post: (p: string, b?: unknown) => push('POST', p, b),
            put: (p: string, b?: unknown) => push('PUT', p, b),
            patch: (p: string, b?: unknown) => push('PATCH', p, b),
            delete: (p: string) => push('DELETE', p),
        },
        config: { agent: 'probe', owner: 'prober', node_url: 'http://node.test' },
        agentPath: 'probe',
    };
    const tool = CONNECT_CLI_TOOLS.find(t => t.name === 'aimeat_admin_agents');
    if (!tool) throw new Error('aimeat_admin_agents is not in the CLI dispatch table');
    const out = await tool.handler(ctx as never, input);
    return { sent, out };
}

describe('aimeat_admin_agents from /local/call', () => {
    it('with no view it reads the agent list, as before', async () => {
        expect((await run({ limit: 5 })).sent).toEqual([{ method: 'GET', path: '/v1/admin/agents?limit=5', body: undefined }]);
    });
    it('view inventory reads GET /v1/admin/ai-tools with the filter and the page', async () => {
        const { sent } = await run({ view: 'inventory', state: 'unfinished', q: 'cur', limit: 50, cursor: '100' });
        expect(sent).toEqual([{ method: 'GET', path: '/v1/admin/ai-tools?state=unfinished&q=cur&limit=50&cursor=100', body: undefined }]);
    });
    it('action import posts the csv', async () => {
        const { sent } = await run({ action: 'import', csv: 'program\nCursor\n' });
        expect(sent).toEqual([{ method: 'POST', path: '/v1/admin/ai-tools/import', body: { csv: 'program\nCursor\n' } }]);
    });
    it('action invite posts the program and the owners', async () => {
        const { sent } = await run({ action: 'invite', program: 'cursor', owners: ['alice', 'bob'] });
        expect(sent).toEqual([{ method: 'POST', path: '/v1/admin/ai-tools/invite', body: { program: 'cursor', owners: ['alice', 'bob'] } }]);
    });
    it('action anchor posts the key and the name to the person\'s connector-anchor', async () => {
        const { sent } = await run({ action: 'anchor', owner: 'alice', public_key: 'pk', anchor_name: 'home' });
        expect(sent).toEqual([{ method: 'POST', path: '/v1/admin/owners/alice/connector-anchor', body: { public_key: 'pk', name: 'home' } }]);
    });
    it('action move_to_key posts the agents and the install to the person\'s migrate', async () => {
        const { sent } = await run({ action: 'move_to_key', owner: 'alice', agents: ['helper'], install_id: 'pc-1' });
        expect(sent).toEqual([{ method: 'POST', path: '/v1/admin/owners/alice/agents/migrate', body: { agents: ['helper'], install_id: 'pc-1' } }]);
    });
    it('an action or a view it does not know sends nothing and says which ones exist', async () => {
        const action = await run({ action: 'remove' });
        expect(action.sent).toEqual([]);
        expect(action.out).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
        const view = await run({ view: 'everything' });
        expect(view.sent).toEqual([]);
        expect(view.out).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
    });
});

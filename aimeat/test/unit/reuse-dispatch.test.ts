/**
 * @file test/unit/reuse-dispatch.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_reuse on the CLI dispatch: each action reaches its route of routes/reuse/reuse.ts
 *   with every parameter REUSE_ACTIONS gives it, and an unknown action or a missing required parameter
 *   sends nothing.
 * @usage pnpm exec vitest run test/unit/reuse-dispatch.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (content reuse).
 */
import { describe, it, expect } from 'vitest';
import { CONNECT_CLI_TOOLS } from '../../src/cli/connect/tool-call.js';
import { REUSE_ACTIONS } from '../../src/tool-catalog/definitions/reuse.js';
import type { JsonObject } from '../../src/tool-dispatch/tool-call-helpers.js';

interface Sent { method: string; path: string; query: Record<string, string>; body?: unknown }

async function run(input: JsonObject): Promise<Sent[]> {
    const sent: Sent[] = [];
    const push = (method: string, url: string, body?: unknown) => {
        const u = new URL(url, 'http://node.test');
        sent.push({ method, path: u.pathname, query: Object.fromEntries(u.searchParams), body });
        return Promise.resolve({ ok: true, data: {} } as never);
    };
    const ctx = {
        client: { get: (p: string) => push('GET', p), post: (p: string, b?: unknown) => push('POST', p, b) },
        config: { agent: 'probe', owner: 'prober', node_url: 'http://node.test' }, agentPath: 'probe',
    };
    const tool = CONNECT_CLI_TOOLS.find(t => t.name === 'aimeat_reuse');
    if (!tool) throw new Error('aimeat_reuse is not in the CLI dispatch table');
    await tool.handler(ctx as never, input);
    return sent;
}

const VALUES: JsonObject = {
    q: 'city prices', uses: ['publish', 'commercial'], free: true, where: ['here', 'nodes'], limit: 7, id: 'pkg:alice/prices', purpose: 'The table',
    work: 'Newsletter 52', name_visible: false, accept_price: 1_500_000, accept_currency: 'EUR', material: 'pkg:bob/rain', max_month: 5_000_000,
    name: 'roofs', title: 'Roofs', description: 'Roofs in rain', license: 'CC-BY-4.0', attribution: 'Alice A.', keywords: ['roof'], visibility: 'public',
    works: [{ title: 'Poem', text: 'Rain.' }], remove: ['Old poem'], currency: 'EUR', why: 'The newsletter needs it.',
};
const ROUTES: Record<string, [string, string]> = {
    find: ['GET', '/v1/reuse/find'], take: ['POST', '/v1/reuse/uses'], uses: ['GET', '/v1/reuse/uses'], users: ['GET', '/v1/reuse/users'],
    want: ['POST', '/v1/reuse/wants'], share: ['POST', '/v1/reuse/share'], rule: ['POST', '/v1/reuse/rule/ask'],
};

describe('aimeat_reuse on the CLI dispatch', () => {
    it('has a route here for every action of the catalog', () => {
        expect(Object.keys(ROUTES).sort()).toEqual(Object.keys(REUSE_ACTIONS).sort());
    });

    for (const [action, spec] of Object.entries(REUSE_ACTIONS)) {
        it(`${action} sends every parameter it takes`, async () => {
            const fields = [...spec.required, ...spec.optional];
            const given = Object.fromEntries(fields.map(f => [f, VALUES[f]])) as JsonObject;
            expect(Object.values(given), 'a value for every parameter').not.toContain(undefined);
            const [method, path] = ROUTES[action]!;
            const [sent, ...more] = await run({ action, ...given });
            expect(more).toEqual([]);
            expect([sent!.method, sent!.path]).toEqual([method, path]);
            if (method === 'POST') expect(sent!.body).toEqual(given);
            else expect(sent!.query).toEqual(Object.fromEntries(fields.map(f => [f, Array.isArray(VALUES[f]) ? (VALUES[f] as string[]).join(',') : String(VALUES[f])])));
        });
    }

    it('rule with nothing else reads the permission', async () => {
        expect(await run({ action: 'rule' })).toEqual([{ method: 'GET', path: '/v1/reuse/rule', query: {}, body: undefined }]);
    });

    it('an unknown action and a missing required parameter send nothing', async () => {
        expect(await run({ action: 'steal' })).toEqual([]);
        await expect(run({ action: 'take', id: 'pkg:alice/prices' })).rejects.toThrow('purpose');
    });
});

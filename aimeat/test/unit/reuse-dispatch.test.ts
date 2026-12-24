/**
 * @file test/unit/reuse-dispatch.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_reuse on the CLI dispatch: each action reaches its route of routes/reuse/reuse.ts
 *   with every parameter REUSE_ACTIONS gives it, and an unknown action or a missing required parameter
 *   sends nothing.
 * @usage pnpm exec vitest run test/unit/reuse-dispatch.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-24 — The fields of `import`; the tool takes no `node`.
 *   v1.0.0 — 2026-12-24 — Initial (content reuse).
 */
import { describe, it, expect } from 'vitest';
import { CONNECT_CLI_TOOLS } from '../../src/cli/connect/tool-call.js';
import { CLI_FALLBACK_TOOL_DEFINITIONS } from '../../src/tool-catalog/definitions.js';
import { REUSE_ACTIONS } from '../../src/tool-catalog/definitions/reuse.js';
import type { JsonObject } from '../../src/tool-dispatch/tool-call-helpers.js';

interface Sent { method: string; path: string; query: Record<string, string>; body?: unknown }

async function run(input: JsonObject): Promise<Sent[]> {
    const sent: Sent[] = [];
    const push = (method: string, url: string, body?: unknown) => {
        const u = new URL(url, 'http://node.test');
        sent.push({ method, path: u.pathname, query: Object.fromEntries(u.searchParams), body });
        return Promise.resolve({ ok: true, data: { forwarded: false } } as never);
    };
    const ctx = {
        client: { get: (p: string) => push('GET', p), post: (p: string, b?: unknown) => push('POST', p, b), delete: (p: string) => push('DELETE', p) },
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
    works: [{ title: 'Poem', text: 'Rain.' }], remove: ['Old poem'], currency: 'EUR', organism_id: 'org-1', ws: 'ws-1', file: 'https://example.org/a.csv', sheet: 'Data', importable: true, country: 'fi', filter: "year eq 2026 and city eq 'Turku'", columns: ['city', 'rent'], receipt: 'use-1', space: 'Sources', language: 'fi', why: 'The newsletter needs it.',
};
const ROUTES: Record<string, [string, string]> = {
    find: ['GET', '/v1/reuse/find'], look: ['GET', '/v1/reuse/material'], untake: ['DELETE', '/v1/reuse/uses/use-1'], take: ['POST', '/v1/reuse/uses'], import: ['POST', '/v1/reuse/imports'], uses: ['GET', '/v1/reuse/uses'], users: ['GET', '/v1/reuse/users'],
    want: ['POST', '/v1/reuse/wants'], share: ['POST', '/v1/reuse/share'], rule: ['POST', '/v1/reuse/rule/ask'],
};

describe('aimeat_reuse on the CLI dispatch', () => {
    it('takes no `node`: the id of an item names its server', () => {
        const fields = (name: string) => Object.keys(CLI_FALLBACK_TOOL_DEFINITIONS.find(d => d.name === name)?.input ?? {});
        expect(fields('aimeat_reuse')).toContain('action');
        expect(fields('aimeat_reuse')).not.toContain('node');
        // The same table gives the field to the other tools another server answers.
        expect(fields('aimeat_app_get')).toContain('node');
    });

    it('has a route here for every action of the catalog', () => {
        expect(Object.keys(ROUTES).sort()).toEqual(Object.keys(REUSE_ACTIONS).sort());
    });

    for (const [action, spec] of Object.entries(REUSE_ACTIONS)) {
        it(`${action} sends every parameter it takes`, async () => {
            const fields = [...spec.required, ...spec.optional];
            const given = Object.fromEntries(fields.map(f => [f, VALUES[f]])) as JsonObject;
            expect(Object.values(given), 'a value for every parameter').not.toContain(undefined);
            const [method, path] = ROUTES[action]!;
            // An organism may be on another server of the person, so a call that names one asks where first.
            const [asked, ...rest] = await run({ action, ...given });
            if (given.organism_id) expect(asked!.path).toBe('/v1/federation/forward');
            const [sent, ...more] = given.organism_id ? rest : [asked, ...rest];
            expect(more).toEqual([]);
            expect([sent!.method, sent!.path]).toEqual([method, path]);
            if (method === 'POST') expect(sent!.body).toEqual(given);
            // The receipt is in the address, so nothing else is sent.
            else if (method === 'DELETE') expect(sent!.query).toEqual({});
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

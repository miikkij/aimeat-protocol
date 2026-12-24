/**
 * @file test/unit/reuse-dispatch.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_reuse on the CLI dispatch: each action reaches its route of routes/reuse/reuse.ts
 *   with every parameter REUSE_ACTIONS gives it, and an unknown action or a missing required parameter
 *   sends nothing.
 * @usage pnpm exec vitest run test/unit/reuse-dispatch.test.ts
 * @version-history
 *   v1.3.0 — 2026-12-24 — Fetching a new version, and the choice to have it fetched.
 *   v1.2.0 — 2026-12-24 — Saved searches, and the folders of the person's own computer.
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
        client: { get: (p: string) => push('GET', p), post: (p: string, b?: unknown) => push('POST', p, b), patch: (p: string, b?: unknown) => push('PATCH', p, b), delete: (p: string) => push('DELETE', p) },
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
    auto: true, accept_licence: 'CC-BY-NC-4.0', maker: 'alice', from: 200, watch: 'w-1', folder: 'abcdef123456', share: true, keep: ['a.txt'], release: ['b.txt'],
};
const ROUTES: Record<string, [string, string]> = {
    find: ['GET', '/v1/reuse/find'], look: ['GET', '/v1/reuse/material'], untake: ['DELETE', '/v1/reuse/uses/use-1'], update: ['POST', '/v1/reuse/uses/use-1/update'], take: ['POST', '/v1/reuse/uses'], import: ['POST', '/v1/reuse/imports'], uses: ['GET', '/v1/reuse/uses'], users: ['GET', '/v1/reuse/users'],
    watch: ['POST', '/v1/reuse/watches'], watches: ['GET', '/v1/reuse/watches'], unwatch: ['DELETE', '/v1/reuse/watches/w-1'],
    folders: ['GET', '/v1/home-folders/abcdef123456/files'], folder: ['PATCH', '/v1/home-folders/abcdef123456'],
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
            // Ending a share, and the choice to fetch new versions automatically, are requests of their own, tested below.
            const fields = [...spec.required, ...spec.optional].filter(f => f !== 'stop' && f !== 'auto');
            const given = Object.fromEntries(fields.map(f => [f, VALUES[f]])) as JsonObject;
            expect(Object.values(given), 'a value for every parameter').not.toContain(undefined);
            const [method, path] = ROUTES[action]!;
            // An organism may be on another server of the person, so a call that names one asks where first.
            const [asked, ...rest] = await run({ action, ...given });
            if (given.organism_id) expect(asked!.path).toBe('/v1/federation/forward');
            const [sent, ...more] = given.organism_id ? rest : [asked, ...rest];
            expect(more).toEqual([]);
            expect([sent!.method, sent!.path]).toEqual([method, path]);
            // The folder is in the address.
            if (action === 'folder' || action === 'folders') { delete given.folder; fields.splice(fields.indexOf('folder'), 1); }
            if (action === 'update') delete given.receipt;
            if (method === 'POST' || method === 'PATCH') expect(sent!.body).toEqual(given);
            // The receipt is in the address, so nothing else is sent.
            else if (method === 'DELETE') expect(sent!.query).toEqual({});
            else expect(sent!.query).toEqual(Object.fromEntries(fields.map(f => [f, Array.isArray(VALUES[f]) ? (VALUES[f] as string[]).join(',') : String(VALUES[f])])));
        });
    }

    it('folders with no folder lists them, and stop ends the share', async () => {
        expect(await run({ action: 'folders' })).toMatchObject([{ method: 'GET', path: '/v1/home-folders' }]);
        expect(await run({ action: 'folder', folder: 'abcdef123456', stop: true })).toMatchObject([{ method: 'DELETE', path: '/v1/home-folders/abcdef123456' }]);
        // Only `true` ends it: another value is refused before anything is sent.
        expect(await run({ action: 'folder', folder: 'abcdef123456', stop: false, title: 'A' })).toEqual([]);
    });

    it('update with auto says only that, on the receipt', async () => {
        expect(await run({ action: 'update', receipt: 'use-1', auto: false })).toMatchObject([{ method: 'PATCH', path: '/v1/reuse/uses/use-1', body: { auto: false } }]);
    });

    it('rule with nothing else reads the permission', async () => {
        expect(await run({ action: 'rule' })).toEqual([{ method: 'GET', path: '/v1/reuse/rule', query: {}, body: undefined }]);
    });

    it('an unknown action and a missing required parameter send nothing', async () => {
        expect(await run({ action: 'steal' })).toEqual([]);
        await expect(run({ action: 'take', id: 'pkg:alice/prices' })).rejects.toThrow('purpose');
    });
});

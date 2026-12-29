/**
 * @file test/unit/reuse-take-other-server-read.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How material taken on another server is read (services/reuse/take.ts): the tool the other
 *   server names is used only when a take of this node can name it too and the call is sent to that
 *   server. For any other name the answer is the address of the material's page. The other server's
 *   answer is a stand-in; the storage is a real SQLite one.
 * @usage cd aimeat && pnpm exec vitest run test/unit/reuse-take-other-server-read.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (security review portion 90).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let read: Record<string, unknown> = {};
const PAGE = 'https://other.example.org/data/prices';
vi.mock('../../src/services/federation-acts/forward.js', async (original) => ({
    ...(await original<Record<string, unknown>>()),
    forwardingDeps: () => ({}),
    forwardToolCall: async () => ({
        ok: true, node: 'other-node', request_id: 'r1',
        result: { receipt: { material: { id: 'pkg:bob/prices', title: 'Prices', maker: 'bob', version: 'v1', address: PAGE }, terms: { licence: 'CC-BY-4.0', uses: {} }, credit: 'Bob, CC-BY-4.0' }, read },
    }),
}));
const { SqliteStorage } = await import('../../src/storage/providers/sqlite/index.js');
const { loadConfig } = await import('../../src/config.js');
const { callerFromAuth } = await import('../../src/services/caller-context.js');
const { setThisNodeId } = await import('../../src/utils/gaii.js');
const { takeMaterial } = await import('../../src/services/reuse/take.js');

const N = 'reuse-read-test';
let storage: InstanceType<typeof SqliteStorage>;
beforeEach(() => { setThisNodeId(N); storage = new SqliteStorage(':memory:'); });
afterEach(() => { storage.close(); });

const take = (id = 'pkg:bob@other-node/prices') => takeMaterial(
    { storage, config: { ...loadConfig().config, nodeId: N } }, callerFromAuth({ sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] }, N, storage),
    { id, purpose: 'City newsletter' },
);

describe('material taken on another server', () => {
    it.each([
        ['aimeat_memory_delete', { key: 'context.work' }],
        ['aimeat_memory_read', { key: 'context.work' }],
        ['aimeat_consent_grant', { to: 'mallory' }],
        // Forwarded, and no way to read material.
        ['aimeat_workspace_write', { ws: 'ws-1' }],
        // A take can name it, and it runs on the person's own server only.
        ['aimeat_extension_invoke', { extension_name: 'prices', action_id: 'get' }],
    ])('is not read with %s: the answer is its page', async (tool, input) => {
        read = { tool, input };
        const out = await take();
        expect(out).toMatchObject({ ok: true, data: { read: { page: PAGE } } });
        expect(JSON.stringify(out)).not.toContain(tool);
    });

    it.each([
        ['aimeat_datapackage_export', 'pkg:bob@other-node/prices', { ref: 'pkg:bob/prices@v1', resource: 'table', format: 'json' }],
        ['aimeat_app_tool_invoke', 'offer:off-1@other-node', { owner: 'bob', app: 'prices.html', tool: 'get' }],
        ['aimeat_capabilities_invoke', 'offer:off-1@other-node', { id: 'cap-1' }],
    ])('is read with %s, sent to the server that holds it', async (tool, id, input) => {
        read = { tool, input };
        expect(await take(id)).toMatchObject({ ok: true, data: { read: { tool, input: { ...input, node: 'other-node' } } } });
    });
});

/**
 * @file test/unit/package-preview.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the screens say a package can do is what the node's own list says
 *   (public/views/profile/packages/capabilities.js, public/views/admin/packages-tab.sale.js), on real
 *   capability lists and real SQLite storage. Proven: a set's plan names each package's capabilities and
 *   where the set comes from; the plain strings a sale's review records read back into the same rows as
 *   the objects an install's dry run answers; a package the answer says nothing about is named; a sale
 *   whose version can do something else waits for a review; a price that cannot be read is refused.
 * @usage cd aimeat && pnpm exec vitest run test/unit/package-preview.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (wish-paketin-myynnin-ruudut-asennuksen-esikatselu-myynti-ja-katse).
 */
import { describe, it, expect, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage, PackageComponent } from '../../src/storage/interface.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import { installSetForOwner } from '../../src/services/install/bundle-owner.js';
import { packageCapabilities } from '../../src/services/packages/install/package-capabilities.js';
// @ts-expect-error — a browser module, no types
import { capsFromItems, previewOf, capabilityRows, permissionLines, sourceRow, sourceHost } from '../../public/views/profile/packages/capabilities.js';
// @ts-expect-error — a browser module, no types
import { reviewStateOf, priceBody } from '../../public/views/admin/packages-tab.sale.js';

type TestStorage = Storage & { close(): void | Promise<void> };
const config = {
    nodeId: 'test-node', baseUrl: 'http://localhost:40050', encryptionKey: null, totpSecretEncryptionKey: null,
    packageRepositoryUrl: '', extensionMaxCodeSizeKb: 512, extensionMaxMemoryMb: 64, extensionTimeoutMs: 10_000,
    extensionMaxApiCalls: 10, extensionMaxDebitPerCall: 100, extensionMaxPayMorsels: 1000,
} as unknown as AimeatConfig;

const manifest = (caps: string, extra: string[] = []) => ['metadata:', '  name: indexer', '  version: 1.0.0', '  description: Reads an indexer', '  author: bob',
    `capabilities: [${caps}]`, ...extra, 'actions:', '  - id: pull', '    method: POST', '    path: /pull', '    script: pull.js'].join('\n');
const extension = (id: string, text: string): PackageComponent => ({
    id, type: 'extension', label: id, contentHash: '', dependencies: [],
    content: JSON.stringify({ manifest: text, scripts: { 'pull.js': 'export default async function () { return 1; }' } }),
});
const NET = extension('indexer', manifest('network, email', ['network: { hosts: [a.example] }', 'workspace: { read: true, write: true }']));
const APP: PackageComponent = {
    id: 'board.html', type: 'app', label: 'Board', contentHash: '', dependencies: [],
    content: '<html><head><meta name="aimeat-app-scopes" content="memory:read ai:use"></head></html>',
};

/** Every text of a preact tree, in order. */
const textOf = (n: unknown): string => Array.isArray(n) ? n.map(textOf).filter(Boolean).join('|')
    : n && typeof n === 'object' ? textOf((n as { props?: { children?: unknown } }).props?.children) : n === null || n === undefined || typeof n === 'boolean' ? '' : String(n);
const rowsText = (rows: Array<{ k: string; v: unknown }>) => rows.map(r => [r.k, textOf(r.v)]);

let storage: TestStorage | null = null;
afterEach(async () => { await storage?.close(); storage = null; });

describe('what a package can do, before the install', () => {
    it("a set's plan names each package's capabilities and where the set comes from", async () => {
        storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as TestStorage;
        const t = new Date().toISOString();
        const publish = (groupId: string, components: PackageComponent[]) => {
            const [name, author] = groupId.split('::') as [string, string];
            return storage!.createPackage({
                id: randomUUID(), packageGroupId: groupId, name, author, authorGhii: `${author}@test-node`, version: 'v1', changelog: '',
                description: '', category: 'other', tags: [], visibility: 'public', status: 'published', components, manifest: '', createdAt: t, updatedAt: t,
            });
        };
        await publish('indexer::bob', [NET]);
        await publish('kit::bob', [{
            id: 'install-bundle', type: 'memory', label: 'What the install makes', contentHash: '', dependencies: [],
            content: JSON.stringify({ spec: 'aimeat.install-bundle/1', name: 'Kit', agents: [], organisms: [], packages: [{ group_id: 'indexer::bob' }] }),
        }]);
        const alice = { owner: 'alice', sub: 'alice@test-node', ownerGhii: 'alice@test-node', roles: ['owner'], scopes: [] as string[] };
        const out = await installSetForOwner({ storage, config, peers: new Map() }, alice, { groupId: 'kit::bob', dryRun: true });
        expect(out.ok && out.kind).toBe('set-plan');
        const p = previewOf({ set: true, ...(out as unknown as { plan: Record<string, unknown> }).plan });
        expect(p.unread).toEqual([]);
        expect(p.caps.extensions).toHaveLength(1);
        expect(p.caps.extensions[0]).toMatchObject({ network: true, email: true, ai: false, network_hosts: ['a.example'] });
        expect(p.source).toMatchObject({ author: 'bob', origin_node: 'test-node', upstream: null });
    });

    it("the review's plain strings give the same rows as the dry run's objects", () => {
        const secretly = extension('group::author/any-net', manifest('network, ai, payments'));
        for (const parts of [[NET, APP], [secretly], [APP], [NET, secretly]]) {
            const { capabilities, items } = packageCapabilities(parts, config, 'alice');
            expect(rowsText(capabilityRows(capsFromItems(items)))).toEqual(rowsText(capabilityRows(capabilities)));
            expect(!!permissionLines(capsFromItems(items))).toBe(!!permissionLines(capabilities));
        }
        // One extension that may reach any address makes the package reach any address.
        const both = rowsText(capabilityRows(packageCapabilities([NET, secretly], config, 'alice').capabilities));
        expect(both[0]![1]).toContain('pkpage.cap.netAny');
        expect(rowsText(capabilityRows(packageCapabilities([NET], config, 'alice').capabilities))[0]![1]).not.toContain('netAny');
    });

    it('names a package the answer says nothing about, and the ones to fetch first', () => {
        const p = previewOf({
            version: 'v1', capabilities: { extensions: [], apps: [] },
            dependencies: [{ group_id: 'core::bob', installs: true, pulls: true }, { group_id: 'had::bob', installs: false, instance_id: 'i1' }],
        });
        expect(p).toMatchObject({ version: 'v1', unread: ['core'], toPull: ['core::bob'] });
    });

    it('a copy says its server and whether the signature was checked', () => {
        const up = { node: 'repo-node', url: 'https://repo.example', verified: true };
        expect(sourceHost(up)).toBe('repo.example');
        expect(sourceHost({ node: 'n', url: 'https://good.example@other.example:8443/x?y' })).toBe('other.example:8443');
        expect(sourceHost({ node: 'repo-node', url: 'not an address' })).toBe('repo-node');
        expect(sourceHost({ node: 'repo-node' })).toBe('repo-node');
        expect(sourceRow({ author: 'bob@repo-node', upstream: up }).sub).toBe('pkpage.cap.signed');
        expect(sourceRow({ author: 'bob@repo-node', upstream: { ...up, verified: false } }).sub).toBe('pkpage.cap.unsigned');
        expect(sourceRow({ author: 'bob', upstream: null }).sub).toBe('pkpage.cap.here');
    });
});

describe('the sale section', () => {
    it('a version that can do something else waits for a new review', () => {
        const entry = { reviewed: { version: 'v1', capabilities_hash: 'a' } };
        expect(reviewStateOf(entry, { latest: { hash: 'a' } })).toBe('done');
        expect(reviewStateOf(entry, { latest: { hash: 'b' } })).toBe('waiting');
        expect(reviewStateOf({}, { latest: { hash: 'a' } })).toBe('waiting');
        expect(reviewStateOf(entry, undefined)).toBe('unread');
        expect(reviewStateOf(entry, { latest: null })).toBe('nothing');
    });

    it('reads a price as money and refuses what it cannot read', () => {
        const form = { price: '1 500,00', currency: 'EUR', renewal: '12.50', days: '365' };
        expect(priceBody(form).body).toEqual({ price: { amount: 1_500_000_000, currency: 'EUR' }, renewal: { amount: 12_500_000, currency: 'EUR', period_days: 365 } });
        expect(priceBody({ ...form, price: '', renewal: '' }).body).toEqual({ price: null, renewal: null });
        expect(priceBody({ ...form, price: '0' }).bad).toBe('salePriceBad');
        expect(priceBody({ ...form, days: '0' }).bad).toBe('saleDaysBad');
    });
});

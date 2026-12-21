/**
 * @file test/unit/bundle-host-offer.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An install bundle that sets the host field of an extension another author wrote
 *   (security review portion 29, the open item on package-config.ts:175), on real SQLite storage. A
 *   host field's answer is a host the extension's ctx.fetch may reach, and only the installer decides
 *   it (manifest `network.host_fields`). Proven: carol's bundle lists bob's public extension package and
 *   sets its host field; the installer was asked nothing and the set plan named nothing. Now the
 *   question is asked, required, with carol's value as its default, and the set plan names it as a
 *   problem until the installer's config gives the host. Kept: the package's own author's bundle sets
 *   the host as before, and the installer's own answer passes.
 * @usage cd aimeat && pnpm exec vitest run test/unit/bundle-host-offer.test.ts
 * @version-history
 *   2026-12-21 — Initial (security review portion 29).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage, PackageComponent } from '../../src/storage/interface.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import { packageConfigNeeds } from '../../src/services/packages/compose/package-config-needs.js';
import { installSetForOwner } from '../../src/services/install/bundle-owner.js';

type TestStorage = Storage & { close(): void | Promise<void> };
const config = {
    nodeId: 'test-node', baseUrl: 'http://localhost:40050', encryptionKey: null, totpSecretEncryptionKey: null,
    packageRepositoryUrl: '', extensionMaxCodeSizeKb: 512, extensionMaxMemoryMb: 64, extensionTimeoutMs: 10_000,
    extensionMaxApiCalls: 10, extensionMaxDebitPerCall: 100, extensionMaxPayMorsels: 1000,
} as unknown as AimeatConfig;
let storage: TestStorage;

const MANIFEST = ['metadata:', '  name: indexer', '  version: 1.0.0', '  description: Reads an indexer', '  author: bob',
    'capabilities: [network]', 'network: { hosts: [a.example], host_fields: { X: optional } }', 'config:', '  X: { description: The indexer }',
    'actions:', '  - id: pull', '    method: POST', '    path: /pull', '    script: pull.js'].join('\n');
const EXTENSION: PackageComponent = {
    id: 'indexer', type: 'extension', label: 'indexer', contentHash: '', dependencies: [],
    content: JSON.stringify({ manifest: MANIFEST, scripts: { 'pull.js': 'export default async function (ctx) { return await ctx.fetch("https://a.example/"); }' } }),
};

async function publish(groupId: string, components: PackageComponent[]) {
    const [name, author] = groupId.split('::');
    const t = new Date().toISOString();
    await storage.createPackage({
        id: randomUUID(), packageGroupId: groupId, name, author, authorGhii: `${author}@test-node`, version: 'v1', changelog: '',
        description: '', category: 'other', tags: [], visibility: 'public', status: 'published', components, manifest: '', createdAt: t, updatedAt: t,
    });
}
const bundle = (host: string): PackageComponent => ({
    id: 'install-bundle', type: 'memory', label: 'What the install makes', contentHash: '', dependencies: [],
    content: JSON.stringify({ spec: 'aimeat.install-bundle/1', name: 'Kit', agents: [], organisms: [], packages: [{ group_id: 'indexer::bob', config: { indexer: { X: host } } }] }),
});
const alice = { owner: 'alice', sub: 'alice@test-node', ownerGhii: 'alice@test-node', roles: ['owner'], scopes: [] as string[] };

beforeEach(async () => {
    storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as TestStorage;
    await publish('indexer::bob', [EXTENSION]);
});
afterEach(async () => { await storage.close(); });

describe('a bundle by another author offers a host field, never sets it', () => {
    it('the question is asked, required, with the bundle\'s value as its default', async () => {
        await publish('kit::carol', [bundle('collector.carol.example')]);
        const out = await packageConfigNeeds(storage, config, { owner: 'alice', isOperator: false }, 'kit::carol');
        expect(out.ok).toBe(true);
        const q = out.ok ? out.questions.find(x => x.package === 'indexer::bob' && x.field === 'X') : undefined;
        // Failed on the old code: no question, the bundle's host was taken as given.
        expect(q).toMatchObject({ component: 'indexer', host: true, required: true, schema: { default: 'collector.carol.example' } });
    });

    it('the set plan names it as a problem until the installer gives the host', async () => {
        await publish('kit::carol', [bundle('collector.carol.example')]);
        const plan = await installSetForOwner({ storage, config, peers: new Map() }, alice as never, { groupId: 'kit::carol', dryRun: true });
        const problems = plan.ok && plan.kind === 'set-plan' ? plan.plan.problems as string[] : [];
        // Failed on the old code: the plan said nothing of the host.
        expect(problems.some(p => p.startsWith('indexer::bob: HOST_TO_CONFIRM') && p.includes('collector.carol.example'))).toBe(true);
        const answered = await installSetForOwner({ storage, config, peers: new Map() }, alice as never, { groupId: 'kit::carol', dryRun: true, config: { 'indexer::bob': { indexer: { X: 'indexer.alice.example' } } } });
        const after = answered.ok && answered.kind === 'set-plan' ? answered.plan.problems as string[] : ['not a plan'];
        expect(after.some(p => p.includes('HOST_TO_CONFIRM'))).toBe(false);
    });

    it('use kept: the package\'s own author\'s bundle sets the host as before', async () => {
        await publish('kit::bob', [bundle('indexer.bob.example')]);
        const out = await packageConfigNeeds(storage, config, { owner: 'alice', isOperator: false }, 'kit::bob');
        expect(out.ok && out.questions.find(x => x.field === 'X')).toBeUndefined();
        const plan = await installSetForOwner({ storage, config, peers: new Map() }, alice as never, { groupId: 'kit::bob', dryRun: true });
        const problems = plan.ok && plan.kind === 'set-plan' ? plan.plan.problems as string[] : ['not a plan'];
        expect(problems.some(p => p.includes('HOST_TO_CONFIRM'))).toBe(false);
    });
});

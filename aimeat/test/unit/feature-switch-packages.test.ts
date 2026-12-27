/**
 * @file test/unit/feature-switch-packages.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's switch for packages (AIMEAT_PACKAGES_ENABLED) holds in the services that
 *   REST, the MCP tools, an install set and the daily check share, not only on the REST routes (security
 *   review portion U8, F-869a10c7e8). On real storage with the switch off, each way to bring, publish, install,
 *   update or buy a package is refused, the answer names the setting, and nothing is written. Before the
 *   change only the REST routers asked, so an agent's tool call went on.
 *
 *   USE KEPT, beside the refusals: with the default settings the same calls work; with the switch off an
 *   installed package stays installed, and a package can still be made private or archived.
 * @usage cd aimeat && pnpm exec vitest run test/unit/feature-switch-packages.test.ts
 * @version-history
 *   2026-12-27 — An update that adds an extension or a cortex part while that feature is off changes nothing.
 *   2026-12-26 — Initial (security review portion U8, F-869a10c7e8).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import type { PackageRecord, Storage } from '../../src/storage/interface.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { loadConfig } from '../../src/config.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { standingAccount } from '../helpers/standing-account.js';
import { createPackageGroup, addPackageVersion, setPackageVersionStatus, updatePackageGroup } from '../../src/services/packages/compose/package-create.js';
import { importParsedPackage } from '../../src/services/packages/compose/package-import.js';
import { installPackage } from '../../src/services/packages/install/package-install.js';
import { applyInstanceMigration, updateInstanceToLatest } from '../../src/services/packages/install/internal/package-migrate.js';
import { pullPackage } from '../../src/services/packages/peer/package-pull.js';
import { refreshInstalledPackages } from '../../src/services/packages/peer/package-upstream-refresh.js';
import { buyFromCatalogue } from '../../src/services/packages/catalogue/catalogue-buy.js';
import { packageAccountSellableResolver } from '../../src/services/packages/sale/package-account-checkout.js';
import { packageSellableResolver } from '../../src/services/packages/sale/package-sale-checkout.js';
import { openPlacePurchase } from '../../src/services/packages/sale/package-place-purchase.js';
import { applyInstallSet } from '../../src/services/install/set-apply.js';
import { registerPackageTools } from '../../src/mcp/packages.js';
import { agentSessionCaller } from '../../src/services/caller-context.js';

const NODE = 'aimeat-switch-002';
const SETTING = 'AIMEAT_PACKAGES_ENABLED';
const peers = new Map<string, PeerInfo>();

let storage: Storage;
let config: AimeatConfig;
let kit: PackageRecord;

const person = (n: string) => ({ owner: n, ownerGhii: `${n}@${NODE}`, sub: n, roles: ['owner'], scopes: [] as string[] });
const csm = (v: string) => ({ id: 'core', type: 'csm', label: 'Core', dependencies: [], content: JSON.stringify({ fields: ['a'], v }) });
const extensionPart = {
    id: 'clock', type: 'extension', label: 'clock', dependencies: [],
    content: JSON.stringify({
        manifest: ['metadata:', '  name: clock', '  version: 1.0.0', '  description: a clock', '  author: bob', 'actions:', '  - id: ping', '    method: POST', '    path: /ping', '    script: ping'].join('\n'),
        scripts: { ping: 'export default async function(){ return { ok: true }; }' },
    }),
};
const publish = (name: string, components: object[]) => createPackageGroup({ storage, config }, { owner: 'bob' },
    { name, components, visibility: 'public', status: 'published', category: 'utility', description: 'a kit' } as never);
const install = (groupId: string) => installPackage({ storage, config }, person('alice'), { groupId });

beforeEach(async () => {
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test' };
    for (const name of ['alice', 'bob']) await standingAccount(storage, name);
    const made = await publish('kit', [csm('1')]);
    if (!made.ok) throw new Error(`${made.code} ${made.message}`);
    kit = made.package;
});
afterEach(async () => { await (storage as unknown as { close?: () => void | Promise<void> }).close?.(); });

/** The code and the setting's name, in an answer or in a thrown refusal. */
function expectOff(answer: unknown, setting = SETTING): void {
    const text = answer instanceof Error ? `${(answer as { code?: string }).code ?? ''} ${answer.message}` : JSON.stringify(answer);
    expect(text).toContain('FEATURE_DISABLED');
    expect(text).toContain(setting);
}
const thrown = (p: Promise<unknown>) => p.catch((e: unknown) => e);
const installs = async () => (await storage.listInstances({ owner: 'alice', limit: 10 })).instances;

describe('packages turned off: nothing is published, brought, installed, updated or bought', () => {
    it('a new package, a new version, an import and a pull are refused and write nothing', async () => {
        config.packagesEnabled = false;
        expectOff(await publish('second', [csm('1')]));
        expectOff(await addPackageVersion({ storage, config }, { owner: 'bob' }, { groupId: kit.packageGroupId, components: [csm('2')], status: 'published' } as never));
        expectOff(await importParsedPackage({ storage, config }, { owner: 'bob' }, {
            parsed: { name: 'third', author: 'bob', version: 'v1', description: '', category: 'other', tags: [], components: [{ ...csm('1'), contentHash: '' }] } as never, via: 'zip',
        }));
        expectOff(await pullPackage({ storage, config, peers }, { owner: 'bob', isOperator: false }, { groupId: 'other::carol', nodeId: 'peer-node' }));
        const mine = await storage.listPackages({ author: 'bob', limit: 10, offset: 0 } as never);
        expect(mine.packages.map(p => p.name)).toEqual(['kit']);
        expect((await storage.listVersions(kit.packageGroupId, 10, 0)).total).toBe(1);
    });

    it('a version is not published and a package not opened to more people; it is still archived and made private', async () => {
        const deps = { storage, config };
        config.packagesEnabled = false;
        const status = (s: string) => setPackageVersionStatus(deps, { owner: 'bob' }, { groupId: kit.packageGroupId, version: kit.version, status: s } as never);
        const visible = (v: string) => updatePackageGroup(deps, { owner: 'bob' }, { groupId: kit.packageGroupId, visibility: v } as never);
        const shut = await visible('private');
        expect(shut.ok, JSON.stringify(shut).slice(0, 300)).toBe(true);
        expectOff(await visible('public'));
        const old = await status('archived');
        expect(old.ok, JSON.stringify(old).slice(0, 300)).toBe(true);
        expectOff(await status('published'));
    });

    it('an install is refused; with the default settings it installs, and what is installed stays when the switch goes off', async () => {
        config.packagesEnabled = false;
        expectOff(await install(kit.packageGroupId));
        expect(await installs()).toHaveLength(0);
        config.packagesEnabled = true;
        const out = await install(kit.packageGroupId);
        expect(out.ok, JSON.stringify(out).slice(0, 300)).toBe(true);
        config.packagesEnabled = false;
        expect((await installs())[0]).toMatchObject({ status: 'installed', packageVersion: kit.version });
    });

    it('an update and a migration are refused, and the daily check brings nothing', async () => {
        if (!(await install(kit.packageGroupId)).ok) throw new Error('the install in the setup failed');
        const next = await addPackageVersion({ storage, config }, { owner: 'bob' }, { groupId: kit.packageGroupId, components: [csm('2')], status: 'published', version: 'v2' } as never);
        if (!next.ok) throw new Error(`${next.code} ${next.message}`);
        const id = (await installs())[0]!.id;
        await storage.updateInstance(id, { autoUpdate: true });
        config.packagesEnabled = false;
        expectOff(await updateInstanceToLatest({ storage, config }, person('alice'), { instanceId: id }));
        expectOff(await applyInstanceMigration({ storage, config }, person('alice'), { instanceId: id, targetVersion: next.package.version, actions: {} } as never));
        expect(await refreshInstalledPackages({ storage, config, peers }, { owner: 'alice' }, { notify: true })).toEqual([]);
        expect((await installs())[0]!.packageVersion).toBe(kit.version);
        config.packagesEnabled = true;
        const up = await updateInstanceToLatest({ storage, config }, person('alice'), { instanceId: id });
        expect(up.ok, JSON.stringify(up).slice(0, 300)).toBe(true);
        expect((await installs())[0]!.packageVersion).toBe(next.package.version);
    });

    it('a purchase is refused in the catalogue, in the checkout and for another node', async () => {
        config.packagesEnabled = false;
        const bought = await buyFromCatalogue({ storage, config, peers } as never, 'alice', { groupId: kit.packageGroupId, act: 'buy' });
        expect(bought.ok).toBe(false);
        expectOff(bought);
        for (const r of [packageAccountSellableResolver(), packageSellableResolver(peers)]) {
            expectOff(await thrown(r.resolve(storage, config, { kind: r.kind, app: kit.packageGroupId } as never, 'alice')));
        }
        expectOff(await thrown(openPlacePurchase({ storage, config, peers } as never, {
            node: { node_id: 'place', url: 'https://place.example' } as never, repository: NODE, groupId: kit.packageGroupId, act: 'buy', by: 'alice', returnUrl: 'https://place.example/back',
        })));
    });

    it('an install set and the MCP update check are refused', async () => {
        config.packagesEnabled = false;
        expectOff(await applyInstallSet({ storage, config, peers } as never, { installSet: {}, appliedBy: 'alice' }));
        const agent = `claude#alice@${NODE}`;
        type Handler = (args: Record<string, unknown>) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>;
        const handlers = new Map<string, Handler>();
        const keep = (name: string, ...rest: unknown[]) => { handlers.set(name, rest.at(-1) as Handler); };
        registerPackageTools({ tool: keep, registerTool: keep, registerResource: () => undefined } as never, storage, config, () => agent, peers, ['pkg:install'],
            () => agentSessionCaller(agent, 'alice', ['pkg:install'], NODE, storage));
        const out = await handlers.get('aimeat_package_check_updates')!({});
        expect(out.isError).toBe(true);
        expectOff(out);
    });
});

describe('a package with an extension on a node where extensions are off', () => {
    it('is not installed at all, and one without an extension is', async () => {
        const made = await publish('clockkit', [csm('1'), extensionPart]);
        if (!made.ok) throw new Error(`${made.code} ${made.message}`);
        config.extensionsEnabled = false;
        expectOff(await install(made.package.packageGroupId), 'AIMEAT_EXTENSIONS_ENABLED');
        expect(await installs()).toHaveLength(0);
        expect((await install(kit.packageGroupId)).ok).toBe(true);
    });

    const cortexPart = {
        id: 'shelf', type: 'cortex', label: 'shelf', dependencies: [],
        content: JSON.stringify({
            manifest: ['apiVersion: cortex.aimeat.org/v1', 'kind: Extension', 'metadata:', '  name: shelf', '  namespace: bob', 'spec:', '  version: 1.0.0',
                '  components:', '    - type: lib', '      name: shelf', '      filename: shelf.js', '      exports: [open]', '      api_surface: AIMEAT.shelf.open(id)'].join('\n'),
            libs: { 'shelf.js': 'window.AIMEAT = window.AIMEAT || {}; AIMEAT.shelf = { open: function (id) { return id; } };' },
        }),
    };
    for (const [part, key, setting] of [
        [extensionPart, 'extensionsEnabled', 'AIMEAT_EXTENSIONS_ENABLED'], [cortexPart, 'cortexEnabled', 'AIMEAT_CORTEX_ENABLED'],
    ] as const) {
        it(`an update that adds a part of the type ${part.type} while that feature is off changes nothing, and brings the part once it is on`, async () => {
            if (!(await install(kit.packageGroupId)).ok) throw new Error('the install in the setup failed');
            const next = await addPackageVersion({ storage, config }, { owner: 'bob' }, { groupId: kit.packageGroupId, components: [csm('2'), part], status: 'published', version: 'v2' } as never);
            if (!next.ok) throw new Error(`${next.code} ${next.message}`);
            const before = (await installs())[0]!;
            const update = () => updateInstanceToLatest({ storage, config }, person('alice'), { instanceId: before.id });

            config[key] = false;
            expectOff(await update(), setting);
            const kept = (await installs())[0]!;
            expect({ version: kept.packageVersion, parts: kept.installedComponents }).toEqual({ version: before.packageVersion, parts: before.installedComponents });

            config[key] = true;
            const up = await update();
            expect(up.ok, JSON.stringify(up).slice(0, 400)).toBe(true);
            const now = (await installs())[0]!;
            expect({ version: now.packageVersion, types: now.installedComponents.map(c => c.type).sort() }).toEqual({ version: next.package.version, types: ['csm', part.type].sort() });
        });
    }
});

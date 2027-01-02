/**
 * @file test/unit/msm-part-update-under-install-role.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What msm.install_role "operator" asks of a package with a service integration (MSM) for an
 *   ordinary account (docs/manuals/msm-manual.md). A part the account already holds is updated, as with
 *   "owner". A new one is refused before anything changes: on an install, on its preview, and on an
 *   update whose new version adds the part.
 * @usage cd aimeat && pnpm exec vitest run test/unit/msm-part-update-under-install-role.test.ts
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import type { PackageComponent, Storage } from '../../src/storage/interface.js';
import { loadConfig } from '../../src/config.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { standingAccount } from '../helpers/standing-account.js';
import { createPackageGroup, addPackageVersion, setPackageVersionStatus } from '../../src/services/packages/compose/package-create.js';
import { installPackage } from '../../src/services/packages/install/package-install.js';
import { updateInstanceToLatest } from '../../src/services/packages/install/internal/package-migrate.js';

const NODE = 'aimeat-msm-role-001';
const bob = { owner: 'bob', ownerGhii: `bob@${NODE}`, sub: 'bob', roles: ['owner'], scopes: [] as string[] };
type Part = Pick<PackageComponent, 'id' | 'type' | 'label' | 'dependencies' | 'content'>;
const weather = (description: string): Part => ({
    id: 'weather', type: 'msm', label: 'Weather', dependencies: [],
    content: JSON.stringify({
        version: '1.0', service: { name: 'weather', description, category: 'data' }, auth: { type: 'none' },
        actions: [{ id: 'now', display_name: 'Now', description: 'Reads the weather.', endpoint: { method: 'GET', url: 'https://weather.example.test/now' } }],
    }),
});
const notes = (text: string): Part => ({ id: 'notes', type: 'memory', label: 'Notes', dependencies: [], content: JSON.stringify({ text }) });

let storage: Storage;
let config: AimeatConfig;

beforeEach(async () => {
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test', msmInstallRole: 'owner' };
    await standingAccount(storage, 'bob');
});
afterEach(async () => { await (storage as unknown as { close?: () => void | Promise<void> }).close?.(); });

async function publish(components: Part[]): Promise<string> {
    const made = await createPackageGroup({ storage, config }, { owner: 'bob' },
        { name: 'kit', components, visibility: 'private', status: 'published', category: 'utility', description: 'a kit' } as never);
    if (!made.ok) throw new Error(`${made.code} ${made.message}`);
    return made.package.packageGroupId;
}

async function publishNext(groupId: string, components: Part[]): Promise<string> {
    const next = await addPackageVersion({ storage, config }, { owner: 'bob' }, { groupId, components, changelog: 'two' } as never);
    if (!next.ok) throw new Error(`${next.code} ${next.message}`);
    const out = await setPackageVersionStatus({ storage, config }, { owner: 'bob' }, { groupId, version: next.package.version, status: 'published' } as never);
    if (!out.ok) throw new Error(JSON.stringify(out));
    return next.package.version;
}

async function install(groupId: string) {
    const installed = await installPackage({ storage, config }, bob, { groupId });
    if (!installed.ok || installed.kind !== 'installed') throw new Error(JSON.stringify(installed));
    return installed.instance;
}

describe('a package update of an MSM the account already holds', () => {
    for (const role of ['owner', 'operator'] as const) {
        it(`replaces it with msm.install_role "${role}"`, async () => {
            const groupId = await publish([weather('first text')]);
            const instance = await install(groupId);
            await publishNext(groupId, [weather('second text')]);

            config.msmInstallRole = role;
            const updated = await updateInstanceToLatest({ storage, config }, bob, { instanceId: instance.id });
            if (!updated.ok) throw new Error(JSON.stringify(updated));
            expect(updated.answer.applied?.failedComponents).toEqual([]);
            expect(JSON.stringify((await storage.getMsm(instance.installedComponents[0].registeredAs))?.definition)).toContain('second text');
        });
    }
});

describe('a new MSM part with msm.install_role "operator"', () => {
    const refusal = { ok: false, status: 403, code: 'ACCESS_DENIED', message: expect.stringContaining('AIMEAT_MSM_INSTALL_ROLE') };

    it('refuses the install and its preview alike, and nothing is registered', async () => {
        const groupId = await publish([notes('one'), weather('first text')]);
        config.msmInstallRole = 'operator';
        expect(await installPackage({ storage, config }, bob, { groupId, dryRun: true })).toMatchObject(refusal);
        expect(await installPackage({ storage, config }, bob, { groupId })).toMatchObject(refusal);
        expect(await storage.listMsms()).toEqual([]);
    });

    it('refuses an update that adds one before the install moves, and the update goes through with "owner"', async () => {
        const groupId = await publish([notes('one')]);
        const instance = await install(groupId);
        const version = await publishNext(groupId, [notes('two'), weather('first text')]);

        config.msmInstallRole = 'operator';
        expect(await updateInstanceToLatest({ storage, config }, bob, { instanceId: instance.id })).toMatchObject(refusal);
        expect(await storage.getInstance(instance.id)).toMatchObject({ packageVersion: instance.packageVersion, installedComponents: instance.installedComponents });

        config.msmInstallRole = 'owner';
        const updated = await updateInstanceToLatest({ storage, config }, bob, { instanceId: instance.id });
        expect(updated.ok).toBe(true);
        expect(await storage.getInstance(instance.id)).toMatchObject({ packageVersion: version });
        expect(await storage.listMsms()).toHaveLength(1);
    });
});

/**
 * @file test/unit/package-update-own-limits.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An account whose number of schedules the operator raised updates a package to a version
 *   whose extension declares more schedules than the node's setting, as it installs that version
 *   (services/packages/install/internal/package-migrate.ts; consumer accounts phase 6).
 * @usage cd aimeat && pnpm exec vitest run test/unit/package-update-own-limits.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createStorage } from '../../src/storage/storage-factory.js';
import { standingAccount } from '../helpers/standing-account.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { createPackageGroup, nextPackageVersion } from '../../src/services/packages/compose/package-create.js';
import { installPackage } from '../../src/services/packages/install/package-install.js';
import { applyInstanceMigration } from '../../src/services/packages/install/internal/package-migrate.js';
import { setAccountLimits } from '../../src/services/operator/account-limits.js';

const NODE = 'aimeat-own-schedules-001';
let storage: Storage;
let config: AimeatConfig;
beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
  for (const name of ['alice', 'bob', 'dora']) await standingAccount(storage, name);
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test', scheduleMaxPerOwner: 10 } as AimeatConfig;
});
afterAll(async () => { await (storage as unknown as { close?: () => void | Promise<void> }).close?.(); });

const deps = () => ({ storage, config });
const person = (n: string) => ({ owner: n, ownerGhii: `${n}@${NODE}`, sub: n, roles: ['owner'], scopes: [] as string[] });
const content = (version: string, schedules: number) => JSON.stringify({
  manifest: ['metadata:', '  name: weather', `  version: ${version}`, '  description: a fixture', '  author: bob',
    'actions:', '  - id: read', '    method: POST', '    path: /read', '    script: read',
    'schedules:', ...Array.from({ length: schedules }, (_, i) => `  - { id: s${i}, action: read, cron: "0 ${i} * * *" }`)].join('\n'),
  scripts: { read: 'export default async function(){ return { ok: true }; }' },
});

describe('a package update on an account with a larger number of schedules', () => {
  it('takes the version that the same account can install', async () => {
    const made = await createPackageGroup(deps(), { owner: 'bob' }, {
      name: 'weatherkit', visibility: 'public', status: 'published', category: 'utility', description: 'A fixture',
      components: [{ id: 'weather', type: 'extension', label: 'Weather', dependencies: [], content: content('1.0.0', 1) }],
    });
    if (!made.ok) throw new Error(JSON.stringify(made));
    const first = made.package;
    const out = await installPackage(deps(), person('alice'), { groupId: first.packageGroupId });
    if (!out.ok || out.kind !== 'installed') throw new Error(JSON.stringify(out).slice(0, 400));
    const second = await storage.createPackage({
      ...first, id: randomUUID(), version: await nextPackageVersion(storage, first.packageGroupId),
      createdAt: new Date(Date.parse(first.createdAt) + 60_000).toISOString(),
      components: first.components.map(c => ({ ...c, content: content('1.1.0', 12) })),
    });
    for (const who of ['alice', 'dora']) {
      expect((await setAccountLimits(deps(), { operatorGhii: `bob@${NODE}`, actorGaii: `bob@${NODE}` }, who, { schedules: 100 })).ok).toBe(true);
    }
    // The same limit and the same version, installed new.
    const fresh = await installPackage(deps(), person('dora'), { groupId: first.packageGroupId, version: second.version } as never);
    expect(fresh.ok, `a new install: ${JSON.stringify(fresh).slice(0, 300)}`).toBe(true);
    const installed = await storage.getExtension((fresh as unknown as { instance: { installedComponents: Array<{ registeredAs: string }> } }).instance.installedComponents[0]!.registeredAs);
    expect((installed?.config?.__schedules as unknown[] | undefined)?.length, 'the new install has the twelve').toBe(12);

    const moved = await applyInstanceMigration(deps(), person('alice'), {
      instanceId: out.instance.id, targetVersion: second.version, actions: [{ componentId: 'weather', action: 'replace' }],
    });
    expect(moved.ok, `the update: ${JSON.stringify(moved).slice(0, 400)}`).toBe(true);
  });
});

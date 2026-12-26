/**
 * @file test/unit/package-install-order.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The order and the bounds of a package install, on real storage (SQLite), through the
 *   services the REST routes and the MCP tools call (security review portion 28). Each case names its
 *   finding and the step that failed on the code before the fix, and runs the designed use too.
 *   - F-25b9afcdde: an extension's @activate jobs run after every part is in place.
 *   - F-fe847e1fc7: an app a package installed is known as one past the newest 1000 installs.
 *   - F-50d7741f7a: one install installs a bounded number of dependencies.
 *   - F-aa491e61ce: the install label has the rename's limit.
 *   - F-4ff663a27c: two decisions on one request in two processes carry it out once.
 *   - F-01db3e7c22: two migrations of one install run one after the other.
 * @usage cd aimeat && pnpm exec vitest run test/unit/package-install-order.test.ts
 * @version-history
 *   2026-12-25 — The setup makes the accounts; no assertion changed.
 *   2026-12-17 — Initial (security review portion 28).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createStorage } from '../../src/storage/storage-factory.js';
import { standingAccount } from '../helpers/standing-account.js';
import type { Storage, PackageRecord, PackageInstanceRecord } from '../../src/storage/interface.js';
import type { Scheduler } from '../../src/services/scheduler.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { createPackageGroup, addPackageVersion } from '../../src/services/packages/compose/package-create.js';
import { installPackage } from '../../src/services/packages/install/package-install.js';
import { applyInstanceMigration } from '../../src/services/packages/install/internal/package-migrate.js';
import { isPackageApp } from '../../src/services/packages/install/package-approvals.js';
import { resolveDependencies } from '../../src/services/packages/install/package-dependencies.js';

const NODE = 'aimeat-order-001';
let storage: Storage;
let config: AimeatConfig;

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
  for (const name of ['alice', 'bob', 'carol', 'dave', 'erin']) await standingAccount(storage, name);
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test' } as AimeatConfig;
});
afterAll(async () => { await (storage as unknown as { close?: () => void | Promise<void> }).close?.(); });

const deps = () => ({ storage, config, peers: new Map() });
const person = (n: string) => ({ owner: n, ownerGhii: `${n}@${NODE}`, sub: n, roles: ['owner'], scopes: [] as string[] });
const agentOf = (n: string, tag: string, scopes: string[]) => ({ owner: n, ownerGhii: `${n}@${NODE}`, sub: `${tag}#${n}@${NODE}`, roles: ['agent'], scopes });

type Comp = { id: string; type: string; label: string; content: string; dependencies: string[] };
const csmPart = (v: string): Comp => ({ id: 'csm-core', type: 'csm', label: 'Core', dependencies: [], content: JSON.stringify({ fields: ['a'], v }) });
const appHtml = (body: string) => `<!DOCTYPE html><html><head><title>t</title><meta name="aimeat-scopes" content="memory:read"></head><body>${body}</body></html>`;
const extPart = (name: string): Comp => ({
  id: name, type: 'extension', label: name, dependencies: [],
  content: JSON.stringify({
    manifest: ['metadata:', `  name: ${name}`, '  version: 1.0.0', '  description: a fixture', '  author: bob', 'actions:', '  - id: ping', '    method: POST', '    path: /ping', '    script: ping'].join('\n'),
    scripts: { ping: 'export default async function(){ return { ok: true }; }' },
  }),
});

async function publish(author: string, name: string, components: Comp[]): Promise<PackageRecord> {
  const r = await createPackageGroup(deps(), { owner: author }, { name, components, visibility: 'public', status: 'published', category: 'utility', description: `${name}, a fixture` });
  if (!r.ok) throw new Error(`${name}: ${r.code} ${r.message} ${JSON.stringify(r.problems ?? '')}`);
  return r.package;
}
/** A scheduler that records which extensions had their @activate jobs run. */
function recordingScheduler(): { scheduler: Scheduler; activated: string[] } {
  const activated: string[] = [];
  const scheduler = new Proxy({}, {
    get: (_t, k) => k === 'runActivateJobs' ? async (name: string) => { activated.push(name); } : () => undefined,
  }) as unknown as Scheduler;
  return { scheduler, activated };
}

describe('@activate jobs run once every part is in place (F-25b9afcdde)', () => {
  it('a later part that fails rolls the install back with no activate run; a whole install activates', async () => {
    // A package whose upload passed, and whose app the install's own lint then refuses: written to
    // storage directly, as a package pulled from another node arrives.
    const good = await publish('bob', 'actkit', [extPart('actext'), { id: 'act.html', type: 'app', label: 'act', dependencies: ['actext'], content: appHtml('<h1>ok</h1>') }]);
    const broken: PackageRecord = {
      ...good, id: randomUUID(), packageGroupId: 'actbroken::bob', name: 'actbroken',
      components: [good.components[0]!, { ...good.components[1]!, content: '<!doctype html><html><body><script>function (</script></body></html>' }],
    };
    await storage.createPackage(broken);
    const one = recordingScheduler();
    const failed = await installPackage({ storage, config, scheduler: one.scheduler }, person('alice'), { groupId: broken.packageGroupId });
    expect(failed.ok).toBe(false);
    // Before the fix the extension's @activate jobs had run before the app was refused.
    expect(one.activated).toEqual([]);
    expect((await storage.listInstances({ owner: 'alice', packageGroupId: broken.packageGroupId, limit: 5 })).instances).toHaveLength(0);

    // The use: a whole install runs the extension's @activate jobs once.
    const two = recordingScheduler();
    const ok = await installPackage({ storage, config, scheduler: two.scheduler }, person('alice'), { groupId: good.packageGroupId });
    if (!ok.ok || ok.kind !== 'installed') throw new Error(JSON.stringify(ok).slice(0, 300));
    const ext = ok.instance.installedComponents.find(c => c.type === 'extension')!.registeredAs;
    expect(two.activated).toEqual([ext]);
  });
});

describe('a package\'s app is known past the newest 1000 installs (F-fe847e1fc7)', () => {
  it('answers true for an old install under 1000 newer ones, and false for the owner\'s own app', async () => {
    const at = (i: number) => new Date(Date.parse('2026-01-01T00:00:00Z') + i * 1000).toISOString();
    const rec = (i: number, extra: Partial<PackageInstanceRecord> = {}): PackageInstanceRecord => ({
      id: randomUUID(), packageGroupId: `kit${i}::bob`, packageVersion: '1.0.0', packageRecordId: randomUUID(),
      owner: 'carol', ownerGhii: `carol@${NODE}`, label: `kit ${i}`, installedComponents: [], status: 'installed',
      mode: 'editable', autoUpdate: false, installedAt: at(i), updatedAt: at(i), ...extra,
    });
    await storage.createInstance(rec(0, { installedComponents: [{ componentId: 'ui', type: 'app', registeredAs: 'oldkit.html', originalHash: 'h', customized: false }] }));
    for (let i = 1; i <= 1000; i++) await storage.createInstance(rec(i));
    // Before the fix only the newest 1000 were read, and the old package app read as carol's own.
    expect(await isPackageApp(storage, 'carol', 'carol/oldkit.html')).toBe(true);
    // The use: an app carol made herself is her own, and the bridge signs it in.
    expect(await isPackageApp(storage, 'carol', 'carol/mine.html')).toBe(false);
  }, 60_000);
});

describe('one install installs a bounded number of dependencies (F-50d7741f7a)', () => {
  it('refuses past the budget the whole tree shares, and installs within it', async () => {
    const a = await publish('bob', 'depa', [csmPart('a')]);
    const b = await publish('bob', 'depb', [csmPart('b')]);
    const pkg = { ...a, packageGroupId: 'needs::bob', manifest: JSON.stringify({ expects: { packages: [a.packageGroupId, b.packageGroupId] } }) } as PackageRecord;
    const installed: string[] = [];
    const install = async (g: string) => {
      installed.push(g);
      return { ok: true as const, kind: 'installed' as const, instance: { id: randomUUID(), packageRecordId: 'none', installedComponents: [] } as unknown as PackageInstanceRecord };
    };
    const tight = await resolveDependencies(deps(), { owner: 'dave' }, pkg, { dryRun: false, chain: [], install, budget: { left: 1 } } as Parameters<typeof resolveDependencies>[3]);
    // Before the fix the budget was not read and both were installed.
    expect(tight.ok).toBe(false);
    if (!tight.ok) expect(tight.code).toBe('DEPENDENCY_TOO_MANY');
    expect(installed).toEqual([a.packageGroupId]);

    // The use: within the default budget both install.
    installed.length = 0;
    const roomy = await resolveDependencies(deps(), { owner: 'dave' }, pkg, { dryRun: false, chain: [], install });
    expect(roomy.ok).toBe(true);
    expect(installed).toEqual([a.packageGroupId, b.packageGroupId]);
  });
});

describe('the install label has the rename\'s limit (F-aa491e61ce)', () => {
  it('refuses a label over 200 characters and installs with one of 200', async () => {
    const pkg = await publish('bob', 'labelkit', [csmPart('l')]);
    const long = await installPackage(deps(), person('erin'), { groupId: pkg.packageGroupId, label: 'x'.repeat(201) });
    // Before the fix the 201-character label was stored on the install.
    expect(long.ok).toBe(false);
    if (!long.ok) expect(long.code).toBe('INVALID_INPUT');
    expect((await storage.listInstances({ owner: 'erin', limit: 5 })).instances).toHaveLength(0);
    const ok = await installPackage(deps(), person('erin'), { groupId: pkg.packageGroupId, label: 'y'.repeat(200) });
    expect(ok.ok && ok.kind === 'installed' && ok.instance.label).toBe('y'.repeat(200));
  });
});

describe('two decisions in two processes carry a request out once (F-4ff663a27c)', () => {
  it('one approval installs, the other is told; a single approval still installs', async () => {
    const pkg = await publish('bob', 'claimkit', [{ id: 'claim.html', type: 'app', label: 'claim', dependencies: [], content: appHtml('<h1>claim</h1>') }]);
    // Two copies of the module graph: two processes, each with its own in-process queue, one storage.
    const first = await import('../../src/services/packages/install/package-install-requests.js');
    vi.resetModules();
    const second = await import('../../src/services/packages/install/package-install-requests.js');
    expect(second.decideInstallRequest).not.toBe(first.decideInstallRequest);
    const asked = await first.installOrRequest(deps(), agentOf('alice', 'asker', ['packages:write']), { groupId: pkg.packageGroupId });
    if (!asked.ok || asked.kind !== 'requested') throw new Error(JSON.stringify(asked).slice(0, 300));
    const answers = await Promise.all([
      first.decideInstallRequest(deps(), person('alice'), asked.request.id, 'approve'),
      second.decideInstallRequest(deps(), person('alice'), asked.request.id, 'approve'),
    ]);
    const installs = (await storage.listInstances({ owner: 'alice', packageGroupId: pkg.packageGroupId, limit: 10 })).instances;
    // Before the fix both read awaiting_owner and both installed: two installs.
    expect(installs).toHaveLength(1);
    expect(answers.filter(a => a.ok)).toHaveLength(1);
    const refused = answers.find(a => !a.ok);
    expect(refused && !refused.ok && ['ALREADY_SETTLED', 'DECISION_IN_PROGRESS']).toContain(refused && !refused.ok ? refused.code : '');
    const read = await first.readRequestFor(deps(), person('alice'), asked.request.id);
    expect(read.ok && read.request.state).toBe('approved');
  });
});

describe('two migrations of one install run one after the other (F-01db3e7c22)', () => {
  it('the second reads the install after the first wrote it, and both finish', async () => {
    const v1 = await publish('bob', 'serialkit', [csmPart('1')]);
    const inst = await installPackage(deps(), person('carol'), { groupId: v1.packageGroupId });
    if (!inst.ok || inst.kind !== 'installed') throw new Error(JSON.stringify(inst).slice(0, 300));
    const v2 = await addPackageVersion(deps(), { owner: 'bob' }, { groupId: v1.packageGroupId, components: [csmPart('2')], status: 'published' });
    if (!v2.ok) throw new Error(v2.message);
    const events: string[] = [];
    const getInstance = storage.getInstance.bind(storage);
    const updateInstance = storage.updateInstance.bind(storage);
    const g = vi.spyOn(storage, 'getInstance').mockImplementation(async id => { if (id === inst.instance.id) events.push('read'); return getInstance(id); });
    const u = vi.spyOn(storage, 'updateInstance').mockImplementation(async (id, p) => { if (id === inst.instance.id) events.push('write'); return updateInstance(id, p); });
    try {
      const actions = [{ componentId: 'csm-core', action: 'replace' as const }];
      const both = await Promise.all([
        applyInstanceMigration(deps(), person('carol'), { instanceId: inst.instance.id, targetVersion: v2.package.version, actions }),
        applyInstanceMigration(deps(), person('carol'), { instanceId: inst.instance.id, targetVersion: v2.package.version, actions }),
      ]);
      // Before the fix both read the install before either wrote it: read, read, write, write.
      expect(events.slice(0, 3)).toEqual(['read', 'write', 'read']);
      expect(both.every(b => b.ok)).toBe(true);
    } finally { g.mockRestore(); u.mockRestore(); }
    expect((await storage.getInstance(inst.instance.id))?.packageVersion).toBe(v2.package.version);
  });
});

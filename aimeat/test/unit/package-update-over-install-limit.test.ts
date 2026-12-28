/**
 * @file test/unit/package-update-over-install-limit.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An account holds more extensions, cortexes or apps than its limit, which was lowered after
 *   they were installed. A package update that replaces one of them adds nothing, so it keeps the part in
 *   its new version (services/packages/install/internal/package-migrate.ts, services/component/registrar.ts).
 *   Use kept: a part the update adds, and a first install, still count against the limit.
 * @usage cd aimeat && pnpm exec vitest run test/unit/package-update-over-install-limit.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 87).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createStorage } from '../../src/storage/storage-factory.js';
import { standingAccount } from '../helpers/standing-account.js';
import type { Storage, PackageRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { createPackageGroup, nextPackageVersion } from '../../src/services/packages/compose/package-create.js';
import { installPackage } from '../../src/services/packages/install/package-install.js';
import { applyInstanceMigration } from '../../src/services/packages/install/internal/package-migrate.js';
import { setAccountLimits } from '../../src/services/operator/account-limits.js';
import { NS_INSTALL_CEILINGS } from '../../src/services/quota/install-quotas.js';

const NODE = 'aimeat-update-over-limit-001';
const ALICE = `alice@${NODE}`;
type Kind = 'extension' | 'cortex' | 'app';
type Part = { componentId: string; registeredAs: string };

const contentOf: Record<Kind, (id: string, version: string) => string> = {
  extension: (id, version) => JSON.stringify({
    manifest: ['metadata:', `  name: ${id}`, `  version: ${version}`, '  description: a fixture', '  author: bob',
      'actions:', '  - id: read', '    method: POST', '    path: /read', '    script: read',
      'config:', '  city: Helsinki'].join('\n'),
    scripts: { read: `export default async function(){ return { version: '${version}' }; }` },
  }),
  cortex: (id, version) => JSON.stringify({
    manifest: ['metadata:', `  name: ${id}`, `  version: ${version}`, '  description: a fixture', 'spec:', '  components:',
      '    - type: lib', '      name: tool', '      file: tool.js'].join('\n'),
    libs: { 'tool.js': `window.tool = '${version}';` },
  }),
  app: (id, version) => `<!doctype html><html lang="en"><head><title>${id}</title></head><body><p>${version}</p></body></html>`,
};

let storage: Storage;
let config: AimeatConfig;
beforeEach(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
  for (const name of ['alice', 'bob']) await standingAccount(storage, name);
  config = { ...loadConfig({}).config, nodeId: NODE, baseUrl: 'https://node.test' } as AimeatConfig;
});
afterEach(async () => { await (storage as unknown as { close?: () => void | Promise<void> }).close?.(); });

const deps = () => ({ storage, config });
const person = (n: string) => ({ owner: n, ownerGhii: `${n}@${NODE}`, sub: n, roles: ['owner'], scopes: [] as string[] });
const components = (kind: Kind, ids: string[], version: string) =>
  ids.map(id => ({ id, type: kind, label: id, dependencies: [], content: contentOf[kind](id, version) }));

/** Bob's package of three parts of one kind, installed by alice, and its next version, which adds a fourth. */
async function installed(kind: Kind): Promise<{ instanceId: string; parts: Part[]; next: PackageRecord }> {
  const ids = ['one', 'two', 'three'].map(n => `${n}-${kind}`);
  const made = await createPackageGroup(deps(), { owner: 'bob' }, {
    name: `${kind}kit`, visibility: 'public', status: 'published', category: 'utility', description: 'A fixture',
    components: components(kind, ids, '1.0.0'),
  } as never);
  if (!made.ok) throw new Error(JSON.stringify(made));
  const out = await installPackage(deps(), person('alice'), { groupId: made.package.packageGroupId });
  if (!out.ok || out.kind !== 'installed') throw new Error(JSON.stringify(out).slice(0, 400));
  const next = await storage.createPackage({
    ...made.package, id: randomUUID(), version: await nextPackageVersion(storage, made.package.packageGroupId),
    createdAt: new Date(Date.parse(made.package.createdAt) + 60_000).toISOString(),
    components: [
      ...made.package.components.map(c => ({ ...c, content: contentOf[kind](c.id, '1.1.0') })),
      ...made.package.components.slice(0, 1).map(c => ({ ...c, id: `four-${kind}`, label: `four-${kind}`, content: contentOf[kind](`four-${kind}`, '1.1.0') })),
    ],
  });
  return { instanceId: out.instance.id, parts: out.instance.installedComponents, next };
}
const update = (instanceId: string, next: PackageRecord, action: 'replace' | 'install_new', componentId: string) =>
  applyInstanceMigration(deps(), person('alice'), { instanceId, targetVersion: next.version, actions: [{ componentId, action }] });
const ownLimit = async (limits: Record<string, number>) =>
  expect((await setAccountLimits(deps(), { operatorGhii: `bob@${NODE}`, actorGaii: `bob@${NODE}` }, 'alice', limits)).ok).toBe(true);

/** The part's text as it is stored now, or null when there is no such part. */
const stored: Record<Kind, (name: string) => Promise<string | null>> = {
  extension: async name => { const e = await storage.getExtension(name); return e ? JSON.stringify(e.actions) : null; },
  cortex: async name => { const c = await storage.getCortexExtension(name); return c ? JSON.stringify(c) : null; },
  app: async name => { const a = await storage.getApp(ALICE, name); return a ? Buffer.from(a.data as Uint8Array).toString('utf8') : null; },
};

describe('a package update on an account that holds more parts than its limit', () => {
  const lowered: Array<[string, Kind, () => Promise<void>]> = [
    ['the account\'s own number of cortexes', 'cortex', () => ownLimit({ cortexes: 1 })],
    ['the node-wide number of cortexes', 'cortex', async () => { config = { ...config, cortexMaxInstalled: 1 }; }],
    ['the account\'s own number of extensions', 'extension', () => ownLimit({ extensions: 1 })],
    ['a node that takes no new extension', 'extension', async () => { config = { ...config, extensionMaxInstalled: 0 }; }],
    ['the account\'s own number of apps', 'app', () => ownLimit({ apps: 1 })],
  ];
  for (const [what, kind, lower] of lowered) {
    it(`replaces a part under ${what}, and still refuses one more`, async () => {
      const { instanceId, parts, next } = await installed(kind);
      const part = parts[0]!;
      await lower();

      const out = await update(instanceId, next, 'replace', part.componentId);
      expect(out, JSON.stringify(out).slice(0, 400)).toMatchObject({ ok: true, outcome: { updatedComponents: [part.componentId], failedComponents: [] } });
      expect(await stored[kind](part.registeredAs)).toContain('1.1.0');

      // Use kept: the part that is new in the version counts, and nothing of it is stored.
      const more = await update(instanceId, next, 'install_new', `four-${kind}`);
      expect(more).toMatchObject({ ok: true, outcome: { newComponents: [], failedComponents: [{ componentId: `four-${kind}` }] } });
      expect(JSON.stringify(more)).toMatch(/Maximum|maximum/);
    }, 60_000);
  }

  it('keeps what the owner configured on the extension, and reserves no place for it', async () => {
    const { instanceId, parts, next } = await installed('extension');
    const name = parts[0]!.registeredAs;
    await storage.updateExtension(name, { config: { ...(await storage.getExtension(name))!.config, city: 'Oulu' } });
    await ownLimit({ extensions: 1 });
    await update(instanceId, next, 'replace', parts[0]!.componentId);
    expect((await storage.getExtension(name))?.config?.city).toBe('Oulu');
    expect(Object.keys(((await storage.getMemory(NS_INSTALL_CEILINGS, 'extensions'))?.value ?? {}) as object)).not.toContain(name);
  }, 60_000);

  it('a part whose record is gone counts as new: it is refused, and the update leaves the rest', async () => {
    const { instanceId, parts, next } = await installed('cortex');
    await storage.deleteCortexExtension(parts[0]!.registeredAs);
    await ownLimit({ cortexes: 1 });
    expect(await update(instanceId, next, 'replace', parts[0]!.componentId)).toMatchObject({ ok: false, code: 'CORTEX_LIMIT' });
    expect(await stored.cortex(parts[1]!.registeredAs)).toContain('1.0.0');
  }, 60_000);
});

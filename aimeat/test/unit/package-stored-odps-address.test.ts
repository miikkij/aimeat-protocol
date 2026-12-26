/**
 * @file test/unit/package-stored-odps-address.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A package stored before an ODPS address had to be http or https still installs, gets new
 *   versions and updates its installs, while new content with such an address is refused (security
 *   review U8). On real storage (SQLite), through the services the REST routes and the MCP tools call:
 *   the registrar (component/registrar.ts), create, new version and ZIP import (packages/compose), and
 *   install and migration (packages/install).
 * @usage cd aimeat && pnpm exec vitest run test/unit/package-stored-odps-address.test.ts
 * @version-history
 *   2026-12-26 — Initial (security review U8).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createStorage } from '../../src/storage/storage-factory.js';
import { standingAccount } from '../helpers/standing-account.js';
import type { Storage, PackageRecord, ExtensionRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { registerComponent } from '../../src/services/component/registrar.js';
import { createPackageGroup, addPackageVersion, nextPackageVersion } from '../../src/services/packages/compose/package-create.js';
import { importParsedPackage } from '../../src/services/packages/compose/package-import.js';
import type { ParsedPackage } from '../../src/services/packages/compose/package-zip.js';
import { installPackage } from '../../src/services/packages/install/package-install.js';
import { applyInstanceMigration } from '../../src/services/packages/install/package-migrate.js';

const NODE = 'aimeat-odps-001';
const WEB = 'https://docs.example/weather';
const OLD = 'ftp://docs.example/weather';
const OTHER = 'ftp://docs.example/other';
let storage: Storage;
let config: AimeatConfig;

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
  for (const name of ['alice', 'bob']) await standingAccount(storage, name);
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test' } as AimeatConfig;
});
afterAll(async () => { await (storage as unknown as { close?: () => void | Promise<void> }).close?.(); });

const deps = () => ({ storage, config });
const person = (n: string) => ({ owner: n, ownerGhii: `${n}@${NODE}`, sub: n, roles: ['owner'], scopes: [] as string[] });
const content = (address: string, version = '1.0.0') => JSON.stringify({
  manifest: ['metadata:', '  name: weather', `  version: ${version}`, '  description: a fixture', '  author: bob',
    'actions:', '  - id: read', '    method: POST', '    path: /read', '    script: read', '    commercial:',
    '      exchange: true', '      payMoney: { amount: 5000, currency: EUR }', '      usageTerms: { derivatives: true, resale: false, attribution: true }',
    `      odps: { documentationURL: "${address}" }`].join('\n'),
  scripts: { read: 'export default async function(){ return { ok: true }; }' },
});
const part = (address: string, version?: string) => ({ id: 'weather', type: 'extension' as const, label: 'Weather', dependencies: [] as string[], content: content(address, version) });
const addressOf = (e: ExtensionRecord | null) =>
  (e?.actions[0]?.commercial as { odps?: { documentationURL?: string } } | undefined)?.odps?.documentationURL;

/** A published package of bob; `address` is written straight into the store, as an earlier release stored it. */
async function storedPackage(name: string, address: string): Promise<PackageRecord> {
  const made = await createPackageGroup(deps(), { owner: 'bob' },
    { name, components: [part(WEB)], visibility: 'public', status: 'published', category: 'utility', description: 'A fixture' });
  if (!made.ok) throw new Error(JSON.stringify(made));
  if (address === WEB) return made.package;
  return laterVersion(made.package, address, '1.0.0');
}
/** A later stored version of `pkg`, whose extension has `address`. */
async function laterVersion(pkg: PackageRecord, address: string, version: string): Promise<PackageRecord> {
  const at = new Date(Date.parse(pkg.createdAt) + 60_000).toISOString();
  return storage.createPackage({
    ...pkg, id: randomUUID(), version: await nextPackageVersion(storage, pkg.packageGroupId), createdAt: at, publishedAt: at,
    components: pkg.components.map(c => ({ ...c, content: content(address, version) })),
  });
}
const refusedAddress = (out: { ok: boolean }) => {
  expect(out.ok).toBe(false);
  expect(JSON.stringify(out)).toContain('ODPS_ADDRESS_NOT_WEB');
};

describe('the registrar', () => {
  const register = (name: string, dryRun: boolean, address: string, odpsFrom?: { stored?: boolean; replaced?: ExtensionRecord | null }) =>
    registerComponent(storage, {
      config, dryRun, componentId: 'weather', type: 'extension', registeredAs: name, label: 'Weather', content: content(address),
      owner: 'alice', ownerGaii: `alice@${NODE}`, packageName: 'kit', odpsFrom,
    });

  it('refuses new content with an address that is not http or https, and registers a stored package with it', async () => {
    for (const dry of [true, false]) {
      const fresh = await register('alice-weather-a', dry, OLD);
      expect(fresh.success).toBe(false);
      expect(JSON.stringify(fresh)).toContain('ODPS_ADDRESS_NOT_WEB');
    }
    expect(await storage.getExtension('alice-weather-a')).toBeNull();
    for (const dry of [true, false]) {
      const kept = await register('alice-weather-a', dry, OLD, { stored: true });
      expect(kept.success, JSON.stringify(kept)).toBe(true);
    }
    expect(addressOf(await storage.getExtension('alice-weather-a'))).toBe(OLD);
  });

  it('content that replaces an extension keeps the address that one has, and no other', async () => {
    expect((await register('alice-weather-b', false, OLD, { stored: true })).success).toBe(true);
    const replaced = await storage.getExtension('alice-weather-b');
    const same = await register('alice-weather-b', true, OLD, { replaced });
    expect(same.success, JSON.stringify(same)).toBe(true);
    const other = await register('alice-weather-b', true, OTHER, { replaced });
    expect(other.success).toBe(false);
    expect(JSON.stringify(other)).toContain('ODPS_ADDRESS_NOT_WEB');
  });
});

describe('create, new version and import', () => {
  it('a new package with such an address is refused, and a new version keeps the address the stored one has', async () => {
    refusedAddress(await createPackageGroup(deps(), { owner: 'bob' },
      { name: 'freshkit', components: [part(OLD)], visibility: 'public', status: 'published', category: 'utility', description: 'A fixture' }));

    const { packageGroupId: groupId } = await storedPackage('oldkit', OLD);
    refusedAddress(await addPackageVersion(deps(), { owner: 'bob' }, { groupId, components: [part(OTHER)], status: 'published' }));
    const next = await addPackageVersion(deps(), { owner: 'bob' }, { groupId, components: [part(OLD, '1.1.0')], status: 'published' });
    expect(next.ok, JSON.stringify(next).slice(0, 400)).toBe(true);
  });

  it('a ZIP keeps such an address when a known node signed it or the stored version has it', async () => {
    const parsed = (name: string): ParsedPackage => ({
      name, author: 'bob', version: 'v1', description: '', category: 'utility', tags: [], components: [{ ...part(OLD), contentHash: '' }],
    });
    const upstream = (verifiedAt: string | null) => ({
      node: 'peer-1', url: 'https://peer.test', groupId: 'zipkit::bob', version: 'v1', publishedAt: new Date().toISOString(),
      authorGhii: 'bob@peer-1', publicKey: verifiedAt ? 'pk' : '', verifiedAt,
    });
    const send = (name: string, from?: ReturnType<typeof upstream>) =>
      importParsedPackage(deps(), { owner: 'alice' }, { parsed: parsed(name), upstream: from as never, via: 'zip' });
    refusedAddress(await send('zipkit'));
    // A signature nobody here can check proves nothing about the content.
    refusedAddress(await send('zipkit', upstream(null)));
    const signed = await send('zipkit', upstream(new Date().toISOString()));
    expect(signed.ok, JSON.stringify(signed).slice(0, 400)).toBe(true);
    // The same person's next ZIP of that package.
    const again = await send('zipkit');
    expect(again.ok, JSON.stringify(again).slice(0, 400)).toBe(true);
  });
});

describe('install and migration', () => {
  const only = async (id: string) => storage.getExtension((await storage.getInstance(id))!.installedComponents[0].registeredAs);

  it('a stored package with such an address installs', async () => {
    const { packageGroupId: groupId } = await storedPackage('installkit', OLD);
    const out = await installPackage(deps(), person('alice'), { groupId });
    if (!out.ok || out.kind !== 'installed') throw new Error(JSON.stringify(out).slice(0, 400));
    expect(addressOf(await only(out.instance.id))).toBe(OLD);
  });

  it('an install moves to a stored version with it; content sent there keeps the installed address and takes no other', async () => {
    const first = await storedPackage('movekit', WEB);
    const out = await installPackage(deps(), person('alice'), { groupId: first.packageGroupId });
    if (!out.ok || out.kind !== 'installed') throw new Error(JSON.stringify(out).slice(0, 400));
    const second = await laterVersion(first, OLD, '1.1.0');
    const move = (targetVersion: string, action: 'replace' | 'custom', sent?: string) => applyInstanceMigration(deps(), person('alice'), {
      instanceId: out.instance.id, targetVersion, actions: [{ componentId: 'weather', action, ...(sent ? { content: sent } : {}) }],
    });

    expect((await move(second.version, 'custom', content(OTHER))).ok).toBe(false);
    expect(addressOf(await only(out.instance.id))).toBe(WEB);

    const moved = await move(second.version, 'replace');
    expect(moved.ok, JSON.stringify(moved).slice(0, 400)).toBe(true);
    expect(addressOf(await only(out.instance.id))).toBe(OLD);

    const third = await laterVersion(second, WEB, '1.2.0');
    const custom = await move(third.version, 'custom', content(OLD, '1.2.1'));
    expect(custom.ok, JSON.stringify(custom).slice(0, 400)).toBe(true);
    expect(addressOf(await only(out.instance.id))).toBe(OLD);
  });
});

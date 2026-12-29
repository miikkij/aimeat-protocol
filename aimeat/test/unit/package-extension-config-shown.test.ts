/**
 * @file test/unit/package-extension-config-shown.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What another account and a caller with no sign-in read of the settings of an extension that
 *   a package installed (services/extension/config-shown.ts, services/component/extension-config.ts):
 *   - a value the installer typed at the install, and one set later, before and after a package update;
 *   - a record from before the mark that says which values the owner set, with the snapshot a start kept
 *     of it, with a mark that names only another field, and one whose snapshot cannot be read.
 *   Use kept: the installer reads every value, an update keeps them, and the manifest's own values are
 *   public.
 * @usage cd aimeat && pnpm exec vitest run test/unit/package-extension-config-shown.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (security review portion 92, H-1).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { ExtensionRecord, PackageRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { createPackageGroup, nextPackageVersion } from '../../src/services/packages/compose/package-create.js';
import { installPackage } from '../../src/services/packages/install/package-install.js';
import { applyInstanceMigration } from '../../src/services/packages/install/internal/package-migrate.js';
import { publicConfig, shownConfig } from '../../src/services/extension/config-shown.js';
import { setExtensionConfig } from '../../src/services/extension/config-set.js';
import { writeExtensionRecord } from '../../src/services/extension/lifecycle.js';
import { buildExtensionRecordFromManifest } from '../../src/services/extension/manifest.js';
import { OWNER_SET_KEY } from '../../src/services/extension/owner-config.js';
import { backfillComponentVersions } from '../../src/services/component-address/versions.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { standingAccount } from '../helpers/standing-account.js';

const NODE = 'aimeat-config-shown-001';
type Shown = Record<string, unknown>;

const manifestOf = (version: string, city = 'Helsinki', extra: string[] = []): string => [
  'metadata:', '  name: weather', `  version: ${version}`, '  description: a fixture', '  author: bob',
  'actions:', '  - id: read', '    method: POST', '    path: /read', '    script: read',
  'config:', `  city: ${city}`, '  contact: nobody', '  unit: celsius', ...extra].join('\n');
const scriptOf = (version: string) => ({ read: `export default async function(){ return '${version}'; }` });
const partsOf = (version: string, city?: string) => [
  { id: 'the-extension', type: 'extension', label: 'extension', dependencies: ['shop.html'],
    content: JSON.stringify({ manifest: manifestOf(version, city, ['  shop:', '    type: string', '    default: { $app: shop.html }']), scripts: scriptOf(version) }) },
  { id: 'shop.html', type: 'app', label: 'app', dependencies: [], content: '<!doctype html><html lang="en"><head><title>Shop</title></head><body></body></html>' },
];

let storage: SqliteStorage;
let config: AimeatConfig;
const s = (): Storage => storage as unknown as Storage;
const deps = () => ({ storage: s(), config });
beforeEach(async () => {
  setThisNodeId(NODE);
  storage = new SqliteStorage(':memory:');
  for (const name of ['alice', 'bob', 'carol']) {
    await standingAccount(s(), name);
    const at = new Date().toISOString();
    await s().createGHII({ username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, ownerName: name, verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at } as never);
  }
  config = { ...loadConfig({}).config, nodeId: NODE, baseUrl: 'https://node.test', appHost: 'apps.node.test' } as AimeatConfig;
});
afterEach(() => { vi.restoreAllMocks(); setThisNodeId(null); storage.close(); });

const person = (n: string) => ({ owner: n, ownerGhii: `${n}@${NODE}`, sub: n, roles: ['owner'], scopes: [] as string[] });

/** Bob's package installed by alice with `typed`. */
async function install(typed?: Shown): Promise<{ ext: string; app: string; instanceId: string; pkg: PackageRecord }> {
  const made = await createPackageGroup(deps(), { owner: 'bob' }, {
    name: 'shopkit', visibility: 'public', status: 'published', category: 'utility', description: 'A fixture', components: partsOf('1.0.0'),
  } as never);
  if (!made.ok) throw new Error(JSON.stringify(made));
  const out = await installPackage(deps(), person('alice'), {
    groupId: made.package.packageGroupId, ...(typed ? { config: { 'the-extension': typed } } : {}),
  } as never);
  if (!out.ok || out.kind !== 'installed') throw new Error(JSON.stringify(out).slice(0, 600));
  const named = (type: string) => out.instance.installedComponents.find(c => c.type === type)!.registeredAs;
  return { ext: named('extension'), app: named('app'), instanceId: out.instance.id, pkg: made.package };
}

/** The package's next version, taken by alice's install. */
async function update(at: { instanceId: string; pkg: PackageRecord }, city?: string): Promise<void> {
  const next = await s().createPackage({
    ...at.pkg, id: randomUUID(), version: await nextPackageVersion(s(), at.pkg.packageGroupId),
    createdAt: new Date(Date.parse(at.pkg.createdAt) + 60_000).toISOString(), components: partsOf('1.1.0', city) as never,
  });
  const out = await applyInstanceMigration(deps(), person('alice'), {
    instanceId: at.instanceId, targetVersion: next.version, actions: partsOf('1.1.0', city).map(c => ({ componentId: c.id, action: 'replace' })),
  } as never);
  expect(out.ok, JSON.stringify(out).slice(0, 600)).toBe(true);
}

const stored = async (name: string): Promise<ExtensionRecord> => (await s().getExtension(name))!;
const shown = async (name: string, who: string | null): Promise<Shown> =>
  shownConfig(s(), config, await stored(name), who ? person(who) as never : null);

/** The record as it was stored before the marks: the same values with no word of who set them. */
async function withoutMarks(name: string, mark?: string[]): Promise<void> {
  const ext = await stored(name);
  const plain = Object.fromEntries(Object.entries(ext.config).filter(([k]) => !k.startsWith('__ownerSet')));
  await s().updateExtension(name, { config: { ...plain, ...(mark ? { [OWNER_SET_KEY]: mark } : {}) } });
}
/** The snapshot a start of the node keeps, a day after the install. */
async function keptAtNextStart(): Promise<void> {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 86_400_000 });
  try { await backfillComponentVersions(s()); } finally { vi.useRealTimers(); }
}

describe('a package\'s extension: what the installer typed', () => {
  it('is not shown to another account or with no sign-in, at the install, after a start and after an update', async () => {
    const at = await install({ contact: 'alice typed this' });
    const nobodyReadsIt = async (value: string) => {
      for (const who of ['bob', 'carol', null]) {
        const read = await shown(at.ext, who);
        expect(JSON.stringify(read), String(who)).not.toContain(value);
        expect(read.city, String(who)).toBe('Helsinki');
        expect(read.unit, String(who)).toBe('celsius');
      }
      expect((await shown(at.ext, 'alice')).contact).toBe(value);
    };
    await nobodyReadsIt('alice typed this');
    await keptAtNextStart();
    await nobodyReadsIt('alice typed this');
    await update(at);
    await nobodyReadsIt('alice typed this');
  });

  it('is not shown after an update when it was set with PATCH', async () => {
    const at = await install();
    expect((await setExtensionConfig(deps(), await stored(at.ext), { contact: 'set by patch' })).ok).toBe(true);
    await update(at);
    expect(JSON.stringify(await shown(at.ext, 'bob'))).not.toContain('set by patch');
    expect(JSON.stringify(await shown(at.ext, null))).not.toContain('set by patch');
    expect((await shown(at.ext, 'alice')).contact).toBe('set by patch');
  });

  it('keeps the manifest\'s own values public, an app of the package named by its installed name included', async () => {
    const at = await install({ contact: 'alice typed this' });
    const read = await shown(at.ext, 'bob');
    expect(read).toMatchObject({ city: 'Helsinki', unit: 'celsius', contact: 'nobody', shop: `alice/${at.app}` });
    expect(Object.keys(read).filter(k => k.startsWith('__ownerSet'))).toEqual([]);
  });

  it('is kept by the next direct deploy of the extension too, whose new values are public', async () => {
    const at = await install({ contact: 'alice typed this' });
    await s().updateInstance(at.instanceId, { mode: 'editable' });
    const built = buildExtensionRecordFromManifest(manifestOf('2.0.0', 'Turku'), scriptOf('2.0.0'), config, 'alice', new Date().toISOString(), false);
    if (!built.ok) throw new Error(built.message);
    const out = await writeExtensionRecord(deps() as never, { ...built.record, name: at.ext },
      { ownerName: 'alice', actor: 'alice', isOperator: false, existing: await stored(at.ext) } as never);
    expect(out.ok, JSON.stringify(out).slice(0, 400)).toBe(true);
    expect(await shown(at.ext, 'alice')).toMatchObject({ contact: 'alice typed this', city: 'Turku' });
    const read = await shown(at.ext, 'bob');
    expect(read.city).toBe('Turku');
    expect(JSON.stringify(read)).not.toContain('alice typed this');
  });
});

describe('a package\'s extension stored before the mark', () => {
  for (const [what, mark] of [['no mark', undefined], ['a mark that names another field', ['unit']]] as const) {
    it(`shows no typed value, and the manifest's own ones (${what})`, async () => {
      const at = await install({ contact: 'alice typed this' });
      await withoutMarks(at.ext, mark ? [...mark] : undefined);
      await keptAtNextStart();
      const read = await shown(at.ext, 'bob');
      expect(JSON.stringify(read)).not.toContain('alice typed this');
      expect(read).toMatchObject({ city: 'Helsinki', contact: 'nobody', unit: 'celsius', shop: `alice/${at.app}` });
      expect((await shown(at.ext, 'alice')).contact).toBe('alice typed this');
    });
  }

  it('learns at the next update which values the owner set', async () => {
    const at = await install({ contact: 'alice typed this' });
    await withoutMarks(at.ext);
    await update(at, 'Tampere');
    expect((await stored(at.ext)).config[OWNER_SET_KEY]).toEqual(['contact']);
    const read = await shown(at.ext, 'bob');
    expect(JSON.stringify(read)).not.toContain('alice typed this');
    expect(read.unit).toBe('celsius');
  });

  it('leaves out what nobody can tell when the package version is gone', async () => {
    const at = await install({ contact: 'alice typed this' });
    await withoutMarks(at.ext);
    await keptAtNextStart();
    vi.spyOn(storage, 'getPackageByGroupAndVersion').mockResolvedValue(null);
    const read = await shown(at.ext, 'bob');
    for (const field of ['contact', 'city', 'unit']) expect(field in read, field).toBe(false);
  });
});

describe('an extension installed directly', () => {
  async function direct(): Promise<string> {
    const built = buildExtensionRecordFromManifest(manifestOf('1.0.0'), scriptOf('1.0.0'), config, 'alice', new Date().toISOString(), false);
    if (!built.ok) throw new Error(built.message);
    const out = await writeExtensionRecord(deps() as never, { ...built.record, name: 'alice/weather' }, { existing: null, ownerName: 'alice', actor: 'alice', isOperator: false });
    if (!out.ok) throw new Error(JSON.stringify(out));
    return out.record.name;
  }

  it('shows its manifest\'s values', async () => {
    const name = await direct();
    expect(await shown(name, 'bob')).toMatchObject({ city: 'Helsinki', contact: 'nobody', unit: 'celsius' });
    expect(await shown(name, null)).toMatchObject({ city: 'Helsinki', contact: 'nobody', unit: 'celsius' });
  });

  it('leaves the plain fields out when the kept version cannot be read and no mark says who set them', async () => {
    const name = await direct();
    await s().updateExtension(name, { config: { ...(await stored(name)).config, contact: 'set before the mark' } });
    vi.spyOn(storage, 'getComponentVersion').mockRejectedValue(new Error('database is away'));
    expect(JSON.stringify(await shown(name, 'bob'))).not.toContain('set before the mark');
    expect((await shown(name, 'alice')).contact).toBe('set before the mark');
  });

  it('leaves them out when the kept version is one a later start made of the record itself', async () => {
    const name = await direct();
    await s().updateExtension(name, { config: { ...(await stored(name)).config, contact: 'set before the mark' } });
    await s().deleteComponentVersions('extension', name);
    await keptAtNextStart();
    expect(JSON.stringify(await shown(name, 'bob'))).not.toContain('set before the mark');
  });

  it('shows the kept value of a field set before the mark when a later change marked only another one', () => {
    const read = publicConfig({ contact: 'set before the mark', city: 'Oulu', [OWNER_SET_KEY]: ['city'] }, [], { contact: 'nobody', city: 'Helsinki' });
    expect(read).toEqual({ contact: 'nobody', city: 'Helsinki' });
  });
});

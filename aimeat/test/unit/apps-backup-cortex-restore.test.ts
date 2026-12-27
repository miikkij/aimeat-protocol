/**
 * @file test/unit/apps-backup-cortex-restore.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A cortex restored from an app backup is an install: the same name rules decide where it
 *   lands (services/cortex/lifecycle.ts installCortex), its version is kept and its extension calls go
 *   into the dependency map. An honest backup, of an active cortex and of one never switched on, comes
 *   back with its library files; a repeated entry in the archive's list is refused.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/apps-backup-cortex-restore.test.ts
 * @version-history
 *   2026-12-26 — Each person has an account: an install and a restore hold the account they write for
 *     since portion 60.
 *   2026-12-26 — Initial (security review portion 63). Red on the code before: a restore took a name
 *     the node ships, the node's own prefix and a name another account had released.
 */
import { randomUUID } from 'node:crypto';
import { ZipArchive } from 'archiver';
import { afterAll, describe, expect, it } from 'vitest';
import { createStorage } from '../../src/storage/storage-factory.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { APPS_BACKUP_VERSION, exportAppsBackup } from '../../src/services/apps-backup/export.js';
import { inspectAppsBackup, parseAppsBackup, restoreAppsBackup, type ExtSelection } from '../../src/services/apps-backup/import.js';
import { activateCortex, deleteCortex, installCortex } from '../../src/services/cortex/lifecycle.js';
import { bundledCortexNames } from '../../src/services/component-address/bundled-cortex-names.js';

const NODE = 'node-test';
const config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'http://localhost:40458', cortexMaxInstalled: 1000 } as AimeatConfig;
const storage = await createStorage({ provider: 'memory' });
afterAll(async () => { await (storage as unknown as { close?: () => unknown }).close?.(); });

const LIB = 'window.Notes = { hello: function () { return "hello"; } };\n';
const yaml = (name: string, namespace: string) => [
  'apiVersion: cortex.aimeat.org/v1', 'kind: Extension', 'metadata:', `  name: ${name}`, `  namespace: ${namespace}`,
  'spec:', '  version: "1.0.0"', '  description: "Restore fixture"', '  components:',
  '    - type: lib', '      name: kit', '      filename: kit.js',
].join('\n') + '\n';

/** A person with an account: an install and a restore write only for one that stands (services/account/late-write.ts). */
const person = async (name: string) => {
  const owner = `${name}${randomUUID().slice(0, 6)}`;
  const ghii = `${owner}@${NODE}`;
  const at = new Date().toISOString();
  await storage.createOwner({ name: owner, displayName: owner, publicKey: 'pk', roles: ['owner'], createdAt: at });
  await storage.createGHII({ ghii, username: owner, nodeId: NODE, ownerName: owner, displayName: owner, verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
  return { owner, ghii };
};
type Person = Awaited<ReturnType<typeof person>>;
const callerOf = (p: Person, isOperator = false) => ({ ownerName: p.owner, gaii: p.ghii, identity: p.ghii, isOperator });

/** A backup ZIP holding cortexes only, `listed` naming them in the archive's own list. */
async function extZip(source: string, exts: Array<{ name: string; manifest: string }>, listed = exts.map(e => e.name)): Promise<Buffer> {
  const zip = new ZipArchive({ zlib: { level: 6 } });
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    zip.on('error', reject); zip.on('data', (c: Buffer) => chunks.push(c)); zip.on('end', () => resolve(Buffer.concat(chunks)));
  });
  zip.append(JSON.stringify({
    aimeatAppsBackup: APPS_BACKUP_VERSION, exportedAt: '2026-06-12T00:00:00.000Z', source: { nodeId: 'other-node', owner: source },
    apps: [], extensions: listed.map(name => ({ name })),
  }), { name: 'backup-manifest.json' });
  for (const e of exts) {
    zip.append(JSON.stringify({ name: e.name, manifest: e.manifest }), { name: `extensions/${e.name}/ext.json` });
    zip.append(LIB, { name: `extensions/${e.name}/libs/kit.js` });
  }
  zip.finalize();
  return done;
}

const restore = async (p: Person, zip: Buffer, extensions: ExtSelection[], isOperator = false) =>
  restoreAppsBackup(storage, { owner: p.owner, ownerGhii: p.ghii, parsed: await parseAppsBackup(zip), selections: [], extensions, config, isOperator });

describe('a cortex restored from a backup', () => {
  it('a name the node ships, and the node\'s prefix, stay the node\'s own', async () => {
    const alice = await person('alice');
    const shipped = [...bundledCortexNames()][0]!;
    const zip = await extZip(alice.owner, [{ name: shipped, manifest: yaml(shipped, alice.owner) }, { name: 'aimeat-notes-kit', manifest: yaml('aimeat-notes-kit', alice.owner) }]);
    const out = await restore(alice, zip, [{ name: shipped }, { name: 'aimeat-notes-kit' }]);
    expect(out.extensions_created).toEqual([]);
    expect(out.errors.map(e => e.message.split(':')[0])).toEqual(['NAME_RESERVED', 'NAME_RESERVED']);
    expect(await storage.getCortexExtension(shipped)).toBeNull();
    expect(await storage.getCortexExtension('aimeat-notes-kit')).toBeNull();
  });

  it('a bare name another account released goes under the restoring owner\'s own prefix', async () => {
    const alice = await person('alice'); const bob = await person('bob');
    const name = `kit-${randomUUID().slice(0, 8)}`;
    const made = await installCortex({ storage, config }, callerOf(bob), { manifest: yaml(name, bob.owner), libs: { 'kit.js': LIB } });
    expect(made.ok).toBe(true);
    expect((await deleteCortex({ storage, config }, callerOf(bob), name)).ok).toBe(true);

    const out = await restore(alice, await extZip(alice.owner, [{ name, manifest: yaml(name, alice.owner) }]), [{ name }]);
    expect(out.errors).toEqual([]);
    expect(await storage.getCortexExtension(name)).toBeNull();
    const stored = await storage.getCortexExtension(`${alice.owner}/${name}`);
    expect(stored).toMatchObject({ installedBy: alice.owner, namespace: alice.owner, status: 'inactive' });
    expect(out.extensions_created).toEqual([`${alice.owner}/${name}`]);
  });

  it('a name held by another account is not in the way: stored under the own prefix, or as a copy, with its libraries and its version', async () => {
    const alice = await person('alice'); const bob = await person('bob');
    const name = `held-${randomUUID().slice(0, 8)}`;
    await installCortex({ storage, config }, callerOf(bob), { manifest: yaml(name, bob.owner), libs: { 'kit.js': 'window.Bob = 1;\n' } });
    const zip = await extZip('erin', [{ name, manifest: yaml(name, 'erin') }]);
    expect((await inspectAppsBackup(storage, alice.ghii, await parseAppsBackup(zip))).extensions).toEqual([{ name, exists: false, stored_as: `${alice.owner}/${name}` }]);
    expect((await restore(alice, zip, [{ name }])).extensions_created).toEqual([`${alice.owner}/${name}`]);
    expect(await storage.getCortexLibFile(`${alice.owner}/${name}`, 'kit.js')).toBe(LIB);
    expect((await restore(alice, zip, [{ name }])).extensions_skipped).toEqual([name]);
    const out = await restore(alice, zip, [{ name, conflict: 'copy' }]);
    expect(out.extensions_copied).toEqual([{ from: name, to: `${name}-restored` }]);
    expect(await storage.getCortexExtension(`${name}-restored`)).toMatchObject({ installedBy: alice.owner, namespace: alice.owner });
    expect(await storage.getCortexLibFile(`${name}-restored`, 'kit.js')).toBe(LIB);
    expect(await storage.getCortexLibFile(name, 'kit.js')).toBe('window.Bob = 1;\n');
    expect(await storage.getComponentVersion('cortex', `${name}-restored`, '1.0.0')).not.toBeNull();
  });

  it('an honest backup comes back: a cortex in use and one never switched on, each with its file', async () => {
    const alice = await person('alice');
    const used = `used-${randomUUID().slice(0, 8)}`; const idle = `idle-${randomUUID().slice(0, 8)}`;
    for (const name of [used, idle]) {
      const made = await installCortex({ storage, config }, callerOf(alice), { manifest: yaml(name, alice.owner), libs: { 'kit.js': LIB } });
      expect(made.ok, JSON.stringify(made)).toBe(true);
    }
    expect((await activateCortex({ storage, config }, callerOf(alice), used)).ok).toBe(true);
    const zip = (await exportAppsBackup(storage, config, { owner: alice.owner, ownerGhii: alice.ghii, exportedAt: new Date().toISOString() })).buffer;
    for (const name of [used, idle]) expect((await deleteCortex({ storage, config }, callerOf(alice), name)).ok).toBe(true);

    const out = await restore(alice, zip, [{ name: used }, { name: idle }]);
    expect(out.errors).toEqual([]);
    expect([...out.extensions_created].sort()).toEqual([idle, used].sort());
    for (const name of [used, idle]) {
      expect(await storage.getCortexExtension(name)).toMatchObject({ installedBy: alice.owner, status: 'inactive', version: '1.0.0' });
      expect(await storage.getCortexLibFile(name, 'kit.js')).toBe(LIB);
    }
  });

  it('a cortex stored as <owner>/<name> comes back under that name from its own backup, with its file', async () => {
    const alice = await person('alice'); const bob = await person('bob');
    const name = `both-${randomUUID().slice(0, 8)}`; const hers = `${alice.owner}/${name}`;
    for (const p of [bob, alice]) {
      expect((await installCortex({ storage, config }, callerOf(p), { manifest: yaml(name, p.owner), libs: { 'kit.js': p === bob ? 'window.Bob = 1;\n' : LIB } })).ok).toBe(true);
    }
    expect((await storage.getCortexExtension(hers))?.installedBy).toBe(alice.owner);
    const zip = (await exportAppsBackup(storage, config, { owner: alice.owner, ownerGhii: alice.ghii, exportedAt: new Date().toISOString() })).buffer;
    expect((await deleteCortex({ storage, config }, callerOf(alice), hers)).ok).toBe(true);

    const out = await restore(alice, zip, [{ name }]);
    expect(out).toMatchObject({ errors: [], extensions_created: [hers] });
    expect(await storage.getCortexLibFile(hers, 'kit.js')).toBe(LIB);
    expect(await storage.getCortexLibFile(name, 'kit.js')).toBe('window.Bob = 1;\n');
  });

  it('whether the parts take the visibility is the backup\'s answer, not the setting for a new cortex', async () => {
    const alice = await person('alice');
    for (const [setting, mark] of [[true, false], [false, true]] as const) {
      const name = `mark-${randomUUID().slice(0, 8)}`;
      const parsed = await parseAppsBackup(await extZip(alice.owner, [{ name, manifest: yaml(name, alice.owner) }]));
      if (mark) parsed.extensions[0]!.record.partsFollowVisibility = true;
      const out = await restoreAppsBackup(storage, {
        owner: alice.owner, ownerGhii: alice.ghii, parsed, selections: [], extensions: [{ name }], config: { ...config, cortexPrivateParts: setting },
      });
      expect(out.errors).toEqual([]);
      expect((await storage.getCortexExtension(name))!.partsFollowVisibility === true, `setting ${setting}`).toBe(mark);
    }
  });

  it('the operator restores a shipped name, as an install by the operator does', async () => {
    const carol = await person('carol');
    const shipped = [...bundledCortexNames()][1]!;
    const out = await restore(carol, await extZip(carol.owner, [{ name: shipped, manifest: yaml(shipped, carol.owner) }]), [{ name: shipped }], true);
    expect(out.errors).toEqual([]);
    expect(out.extensions_created).toEqual([shipped]);
  });

  it('an entry the archive lists twice is refused, and one restore takes an extension once', async () => {
    const alice = await person('alice');
    const name = `twice-${randomUUID().slice(0, 8)}`;
    const ext = { name, manifest: yaml(name, alice.owner) };
    await expect(extZip(alice.owner, [ext], [name, name]).then(parseAppsBackup)).rejects.toThrow(/more than once/);
    const out = await restore(alice, await extZip(alice.owner, [ext]), [{ name }, { name, conflict: 'copy' }, { name, conflict: 'copy' }]);
    expect(out.extensions_created).toEqual([name]);
    expect(out.extensions_copied).toEqual([]);
    expect(out.errors).toHaveLength(2);
  });
});

/**
 * @file test/unit/cortex-delete-lib-files.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Deleting a cortex record takes every library file stored under its name with it, on both
 *   storage providers (methods/node-ext-escrow.ts deleteCortexExtension), in one step: a file the record
 *   did not list stayed on PostgreSQL and was served again for whoever took the name next. A kept
 *   version holds its own copy of the files and is not touched.
 * @usage cd aimeat && pnpm exec vitest run test/unit/cortex-delete-lib-files.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 65).
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, now } from './erasure-test-kit.js';
import { resolveCortexLib, snapshotCortexVersion } from '../../src/services/component-address/versions.js';
import type { CortexExtensionRecord } from '../../src/storage/interface.js';

requirePostgresWhenAsked('cortex-delete-lib-files');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

const cortex = (name: string, installedBy: string): CortexExtensionRecord => ({
  name, namespace: installedBy, shortName: name, apiVersion: 'cortex.aimeat.org/v1', version: '1.0.0', description: '', author: installedBy,
  tags: [], labels: {}, status: 'active', visibility: 'public', installedAt: now(), installedBy, manifest: '',
  components: [{ type: 'lib', name: 'main', filename: 'main.js', exports: ['run'] }] as never,
  activationArtifacts: { schemaKeys: [], promptKeys: [], actionIds: [], boardIds: [], seedDataKeys: [], ontologyKeys: [], libFiles: ['main.js'] },
});

describe.each(names)('deleteCortexExtension (%s)', (which) => {
  it('takes every library file of the name, and the next holder of the name serves its own alone', async () => {
    const s = storageOf(which);
    const name = `cx-${randomUUID()}`, other = `${name}-two`;
    for (const n of [name, other]) {
      await s.createCortexExtension(cortex(n, 'alice'));
      for (const file of ['main.js', 'old.js']) await s.setCortexLibFile(n, file, `// ${file} of alice`);
    }
    expect(await s.deleteCortexExtension(name)).toBe(true);
    for (const file of ['main.js', 'old.js']) expect(await s.getCortexLibFile(name, file), file).toBeNull();
    expect(await s.getCortexLibFile(other, 'old.js'), 'another cortex keeps its files').toBe('// old.js of alice');

    await s.createCortexExtension(cortex(name, 'bob'));
    await s.setCortexLibFile(name, 'main.js', '// main.js of bob');
    expect(await resolveCortexLib(s, name, 'main.js')).toMatchObject({ ok: true, content: '// main.js of bob' });
    expect(await resolveCortexLib(s, name, 'old.js')).toMatchObject({ ok: false, reason: 'file' });
    for (const n of [name, other]) await s.deleteCortexExtension(n);
  });

  it('removes nothing when there is no record of the name', async () => {
    const s = storageOf(which);
    const name = `cx-${randomUUID()}`;
    await s.setCortexLibFile(name, 'main.js', '// written before its record');
    expect(await s.deleteCortexExtension(name)).toBe(false);
    expect(await s.getCortexLibFile(name, 'main.js')).toBe('// written before its record');
    await s.deleteCortexLibFile(name, 'main.js');
  });

  it('joins an open transaction: record and files come back together when it fails', async () => {
    const s = storageOf(which);
    const name = `cx-${randomUUID()}`;
    await s.createCortexExtension(cortex(name, 'alice'));
    await s.setCortexLibFile(name, 'main.js', '// main.js');
    await expect(s.transaction(async () => {
      await s.deleteCortexExtension(name);
      throw new Error('a later step fails');
    })).rejects.toThrow('a later step fails');
    expect(await s.getCortexExtension(name)).not.toBeNull();
    expect(await s.getCortexLibFile(name, 'main.js')).toBe('// main.js');
    await s.deleteCortexExtension(name);
  });

  it('leaves the files a kept version holds', async () => {
    const s = storageOf(which);
    const name = `cx-${randomUUID()}`;
    const record = cortex(name, 'alice');
    await s.createCortexExtension(record);
    await s.setCortexLibFile(name, 'main.js', '// main.js');
    await snapshotCortexVersion(s, record, { 'main.js': '// main.js' }, 'alice');
    await s.deleteCortexExtension(name);
    const kept = await s.getComponentVersion('cortex', name, '1.0.0');
    expect((kept!.snapshot as { libs: Record<string, string> }).libs).toEqual({ 'main.js': '// main.js' });
    await s.deleteComponentVersions('cortex', name);
  });
});

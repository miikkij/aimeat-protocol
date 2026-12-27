/**
 * @file test/unit/cortex-delete-beside-erasure.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A cortex removed at the moment its installer's account is erased: the two delete the same
 *   rows in opposite order, PostgreSQL ends one of them, and both still finish (security review portion
 *   65, change proof). PostgreSQL only: SQLite has one writer at a time.
 * @usage cd aimeat && node --env-file=.env.test.postgres-kysely node_modules/vitest/vitest.mjs run test/unit/cortex-delete-beside-erasure.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import pg from 'pg';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { holdFirst, twoProviders, now, NODE, people } from './erasure-test-kit.js';
import { removeCortex } from '../../src/services/cortex/lifecycle.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { snapshotCortexVersion } from '../../src/services/component-address/versions.js';
import type { AimeatConfig } from '../../src/config.js';
import type { CortexExtensionRecord } from '../../src/storage/interface.js';

requirePostgresWhenAsked('cortex-delete-beside-erasure.test.ts');
const url = process.env.DATABASE_URL;
const { storageOf } = twoProviders(url ? ['postgres-kysely'] : []);

it.runIf(url)('a cortex is removed while its installer is erased, and both finish', async () => {
  const s = storageOf('postgres-kysely');
  const p = await people(s);
  const name = `cx-${randomUUID()}`;
  const record: CortexExtensionRecord = {
    name, namespace: p.alice, shortName: name, apiVersion: 'cortex.aimeat.org/v1', version: '1.0.0', description: '', author: p.alice,
    tags: [], labels: {}, status: 'inactive', visibility: 'public', installedAt: now(), installedBy: p.alice, manifest: '',
    components: [{ type: 'lib', name: 'main', filename: 'main.js', exports: ['run'] }] as never,
    activationArtifacts: { schemaKeys: [], promptKeys: [], actionIds: [], boardIds: [], seedDataKeys: [], ontologyKeys: [], libFiles: ['main.js'] },
  };
  await s.createCortexExtension(record);
  await s.setCortexLibFile(name, 'main.js', '// main.js');
  await s.setCortexLibFile(name, 'old.js', '// a file the record does not list');
  await snapshotCortexVersion(s, record, { 'main.js': '// main.js' }, p.alice);

  const third = new pg.Client({ connectionString: url });
  const watch = new pg.Client({ connectionString: url });
  await third.connect();
  await watch.connect();
  const waiting = async (part: string): Promise<void> => {
    // Counted in time, not in tries: a loaded machine needs more than a few seconds to get here.
    for (const end = Date.now() + 25_000; Date.now() < end;) {
      const { rows } = await watch.query('SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = \'Lock\' AND query LIKE $1', [`%${part}%`]);
      if (rows.length) return;
      await new Promise(r => setTimeout(r, 5));
    }
    throw new Error(`nothing waits on ${part}`);
  };
  const held = holdFirst(s, 'deleteCortexExtension');
  try {
    const removed = removeCortex(s, record, { gaii: p.alice, identity: p.aliceGhii }).then(ok => ({ ok }), (e: Error) => ({ error: e.message }));
    await held.began;
    // The kept version's row is held, so the erasure has deleted the files and stops before the record.
    await third.query('BEGIN');
    await third.query('SELECT 1 FROM "ComponentVersion" WHERE name = $1 FOR UPDATE', [name]);
    const erased = eraseOwner(s, NODE, p.alice, { nodeId: NODE } as AimeatConfig);
    await waiting('delete from "ComponentVersion"');
    held.release();
    await waiting('delete from "CortexLibFile"');
    await third.query('COMMIT');
    expect(await removed).toEqual({ ok: expect.any(Boolean) });
    await erased;
    expect(await s.getCortexExtension(name)).toBeNull();
    expect(await s.getCortexLibFile(name, 'old.js')).toBeNull();
  } finally {
    held.restore();
    await third.query('ROLLBACK').catch(() => undefined);
    await third.end();
    await watch.end();
  }
}, 60_000);

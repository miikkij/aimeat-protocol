/**
 * @file test/unit/incident-files-large.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Large uploads of several accounts refused at the same moment, together below the node's total:
 *   every one is kept.
 * @usage cd aimeat && pnpm exec vitest run test/unit/incident-files-large.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (change-prover, security review portion 45, round 4).
 */
import { describe, it, expect, vi } from 'vitest';
import { randomBytes } from 'node:crypto';
import { twoProviders } from './erasure-test-kit.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { recordSecurityIncident, findSecurityIncident, securityOwner, type SecurityIncidentValue } from '../../src/services/security-incident.js';
import { FILES_NODE_BYTES } from '../../src/services/incident/files.js';
import type { AimeatConfig } from '../../src/config.js';

requirePostgresWhenAsked('incident-files-large');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
/** A node of this file's own: other files count and delete the kept files of theirs in the same database. */
const NODE = 'files-large-node';
const config = { nodeId: NODE } as AimeatConfig;
const OWNER = securityOwner(NODE);
const MB = 1024 * 1024;

describe.each(names)('%s', (backend) => {
  it.each([[8, 9], [10, 10], [30, 3]])('%i accounts with %i MB each, refused at the same moment: all fit and all are kept', async (n, mb) => {
    const s = storageOf(backend);
    for (const f of await s.listStorageFiles(OWNER)) await s.deleteStorageFile(OWNER, f.key);
    const tag = randomBytes(4).toString('hex');
    const zip = Buffer.alloc(mb * MB, 1);
    zip.set([0x50, 0x4b, 0x03, 0x04]);
    expect(n * zip.length).toBeLessThanOrEqual(FILES_NODE_BYTES);
    const all = await Promise.all(Array.from({ length: n }, (_, i) =>
      recordSecurityIncident(s, config, { type: 'zip_import', code: 'ZIP_SLIP', actorGhii: `p${i}x${tag}@${NODE}`, detail: 'refused', blob: zip })));
    const why = await Promise.all(all.map(async r => ((await findSecurityIncident(s, config, r.id))!.value as SecurityIncidentValue).file_not_kept ?? 'kept'));
    for (const f of await s.listStorageFiles(OWNER)) await s.deleteStorageFile(OWNER, f.key);
    expect(why.filter(w => w !== 'kept')).toEqual([]);
  }, 240_000);
});

describe.runIf(process.env.DATABASE_URL)('two processes on one database', () => {
  it.each([10, 20, 40])('%i small files refused at the same moment: every one is kept', async (n) => {
    const s = storageOf('postgres-kysely');
    for (const f of await s.listStorageFiles(OWNER)) await s.deleteStorageFile(OWNER, f.key);
    // Each load of the module has its own queue, as each process of a node has.
    vi.resetModules();
    const one = await import('../../src/services/incident/files.js');
    vi.resetModules();
    const two = await import('../../src/services/incident/files.js');
    expect(one).not.toBe(two);
    const tag = randomBytes(4).toString('hex');
    const zip = Buffer.alloc(1000, 1);
    zip.set([0x50, 0x4b, 0x03, 0x04]);
    const all = await Promise.all(Array.from({ length: n }, (_, i) => (i % 2 ? one : two).keepIncidentFile(s, OWNER, `${tag}-${i}`, `p${i}x${tag}@${NODE}`, zip)));
    for (const f of await s.listStorageFiles(OWNER)) await s.deleteStorageFile(OWNER, f.key);
    expect(all.flatMap(f => f.notKept ?? [])).toEqual([]);
  }, 120_000);
});

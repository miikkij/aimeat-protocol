/**
 * @file test/unit/incident-files-at-once.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Small uploads of many accounts refused at the same moment, far below the node's total.
 * @usage cd aimeat && pnpm exec vitest run test/unit/incident-files-at-once.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (change-prover, security review portion 45, round 2).
 */
import { describe, it, expect } from 'vitest';
import { randomBytes } from 'node:crypto';
import { twoProviders } from './erasure-test-kit.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { recordSecurityIncident, findSecurityIncident, securityOwner, type SecurityIncidentValue } from '../../src/services/security-incident.js';
import type { AimeatConfig } from '../../src/config.js';

requirePostgresWhenAsked('incident-files-at-once');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
/** A node of this file's own: other files count and delete the kept files of theirs in the same database. */
const NODE = 'files-at-once-node';
const config = { nodeId: NODE } as AimeatConfig;
const OWNER = securityOwner(NODE);

describe.each(names)('%s', (backend) => {
  it.each([5, 10, 20, 40])('%i accounts refused at the same moment: every file that fits is kept', async (n) => {
    const s = storageOf(backend);
    for (const f of await s.listStorageFiles(OWNER)) await s.deleteStorageFile(OWNER, f.key);
    const tag = randomBytes(4).toString('hex');
    const zip = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), randomBytes(1000)]);
    const all = await Promise.all(Array.from({ length: n }, (_, i) =>
      recordSecurityIncident(s, config, { type: 'zip_import', code: 'ZIP_SLIP', actorGhii: `p${i}x${tag}@${NODE}`, detail: 'refused', blob: zip })));
    const why = await Promise.all(all.map(async r => ((await findSecurityIncident(s, config, r.id))!.value as SecurityIncidentValue).file_not_kept ?? 'kept'));
    const lost = why.filter(w => w !== 'kept');
    for (const f of await s.listStorageFiles(OWNER)) await s.deleteStorageFile(OWNER, f.key);
    expect(lost).toEqual([]);
  }, 120_000);
});

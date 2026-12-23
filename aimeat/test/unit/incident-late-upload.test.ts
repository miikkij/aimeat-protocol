/**
 * @file test/unit/incident-late-upload.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An upload refused before the erasure of its account, whose file reaches the store after the
 *   erasure's sweep: what the node keeps of the person then.
 *   The usage case: an account that stays keeps its file and its name.
 * @usage cd aimeat && pnpm exec vitest run test/unit/incident-late-upload.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (change-prover, security review portion 45).
 */
import { describe, it, expect } from 'vitest';
import { randomBytes } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, holdFirst, NODE } from './erasure-test-kit.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { recordSecurityIncident, findSecurityIncident, securityOwner, type SecurityIncidentValue } from '../../src/services/security-incident.js';
import type { AimeatConfig } from '../../src/config.js';

requirePostgresWhenAsked('incident-late-upload');

const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config = { nodeId: NODE } as AimeatConfig;

describe.each(names)('%s', (backend) => {
  it('an upload refused before the erasure and stored after it keeps no file and no name', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const held = holdFirst(s, 'createStorageFile');
    const write = recordSecurityIncident(s, config, {
      type: 'zip_import', code: 'ZIP_SLIP', actorGhii: p.aliceGhii, actorName: p.alice, detail: 'refused', blob: Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), randomBytes(100)]),
    });
    await held.began;
    await eraseOwner(s, NODE, p.alice, config);
    held.release();
    const { id } = await write;
    held.restore();
    const v = (await findSecurityIncident(s, config, id))?.value as SecurityIncidentValue | undefined;
    expect({ actor: v?.actor ?? '', file: v?.quarantine_key ?? null }).toEqual({ actor: expect.not.stringContaining(p.alice), file: null });
    expect(await s.getStorageFile(securityOwner(NODE), `security.quarantine.${id}`)).toBeNull();
  });

  it('usage: the file and the name stay when the account stays', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const r = await recordSecurityIncident(s, config, {
      type: 'zip_import', code: 'ZIP_SLIP', actorGhii: p.aliceGhii, actorName: p.alice, detail: 'refused', blob: Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), randomBytes(100)]),
    });
    expect(r.quarantined).toBe(true);
    expect((await findSecurityIncident(s, config, r.id))?.value).toMatchObject({ actor: p.aliceGhii, actor_name: p.alice, quarantine_key: `security.quarantine.${r.id}` });
  });
});

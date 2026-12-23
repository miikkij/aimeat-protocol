/**
 * @file test/unit/incident-names-last-places.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two places an erased account's name leaves: the record of the start step that moved the app
 *   tool manifests, and an incident's grant target that is the bare account.
 * @usage cd aimeat && pnpm exec vitest run test/unit/incident-names-last-places.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (change-prover, security review portion 45, round 4).
 */
import { describe, it, expect } from 'vitest';
import { twoProviders, people, now, NODE } from './erasure-test-kit.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { loadConfig } from '../../src/config.js';
import { securityIncidentsOfType } from '../../src/services/security-incident.js';
import { APP_TOOLS_KEY_MIGRATION_KEY, migrateAppToolsKeysOnce } from '../../src/services/app/tools-key.js';
import { APP_ID_MIGRATION_KEY, assignAppIdsOnce, EMPTY_APP_GRANTS_INCIDENT_TYPE } from '../../src/services/app-space/id-migration.js';
import type { Storage } from '../../src/storage/interface.js';

requirePostgresWhenAsked('incident-names-last-places');

const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config = { ...loadConfig().config, nodeId: NODE };
const around = (v: unknown, name: string): string[] => [...JSON.stringify(v ?? null).matchAll(new RegExp(`.{0,40}${name}.{0,30}`, 'g'))].map(m => m[0]);

async function erased(s: Storage, name: string): Promise<void> {
  expect((await eraseOwner(s, NODE, name, config)).nameReservedFor).toBeUndefined();
}

describe.each(names)('%s: the erased person\'s bare name', (backend) => {
  it('app/tools-key.ts: the record of the start step that moved the manifests', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    await s.createApp({
      ownerGaii: p.aliceGhii, ownerName: p.alice, filename: 'shop.html', versionNumber: 1,
      manifest: { name: 'shop.html', description: 'fixture', version: '1', category: 'tool', tags: [], authorDisplay: p.alice, usesCortex: [] },
      mimeType: 'text/html', size: 4, data: Buffer.from('test'), createdAt: now(),
    });
    await s.setMemory({
      key: 'apps.shop.tools', ownerGaii: p.aliceGhii, value: { tools: [{ name: 'search' }] }, visibility: 'public', tags: [], ttlHours: null, version: 1, createdAt: now(), updatedAt: now(),
    });
    await s.deleteMemory(`system@${NODE}`, APP_TOOLS_KEY_MIGRATION_KEY);
    await migrateAppToolsKeysOnce(s, { nodeId: NODE });
    const record = async () => around((await s.getMemory(`system@${NODE}`, APP_TOOLS_KEY_MIGRATION_KEY))?.value, p.alice);
    expect(await record(), 'the step names the account').toHaveLength(1);
    await erased(s, p.alice);
    expect(await record()).toEqual([]);
  });

  it('app-space/id-migration.ts: a grant whose target is the account alone', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    await s.createAppGrant({ grantId: `appgrant-${p.alice.slice(5)}`, app: p.alice, appName: 'x', appOrigin: 'https://x.example', owner: p.bob, gaii: p.bobGhii, scopes: ['memory:read'], createdAt: now(), revoked: false } as never);
    await s.deleteMemory(`system@${NODE}`, APP_ID_MIGRATION_KEY);
    await assignAppIdsOnce(s, config);
    const texts = async () => (await securityIncidentsOfType(s, config, EMPTY_APP_GRANTS_INCIDENT_TYPE)).flatMap(r => around(r.value, p.alice));
    expect(await texts()).toHaveLength(1);
    await erased(s, p.alice);
    expect(await texts()).toEqual([]);
  });
});

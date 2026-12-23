/**
 * @file test/unit/incident-names-manifest-id.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The record of the start step that moved the app tool manifests, after the erasure of an account
 *   whose manifest id ends in a space: the memory write takes such a key, and the app lookup trims it.
 * @usage cd aimeat && pnpm exec vitest run test/unit/incident-names-manifest-id.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (change-prover, security review portion 45, round 5).
 */
import { describe, it, expect } from 'vitest';
import { twoProviders, people, now, NODE } from './erasure-test-kit.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { loadConfig } from '../../src/config.js';
import { writeMemoryRecord } from '../../src/services/memory/write.js';
import { MemoryWriteSchema } from '../../src/models/schemas.js';
import { APP_TOOLS_KEY_MIGRATION_KEY, migrateAppToolsKeysOnce } from '../../src/services/app/tools-key.js';

requirePostgresWhenAsked('incident-names-manifest-id');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config = { ...loadConfig().config, nodeId: NODE };

describe.each(names)('%s', (backend) => {
  it.each(['shop', 'shop '])('the start step names no erased account, manifest id "%s"', async (id) => {
    const s = storageOf(backend);
    const p = await people(s);
    // Written before the app exists, so the id stands as given.
    const body = MemoryWriteSchema.parse({ key: `apps.${id}.tools`, value: { tools: [{ name: 'search' }] }, visibility: 'private' });
    const wrote = await writeMemoryRecord({ storage: s, config } as never,
      { principal: p.aliceGhii, targetGaii: p.aliceGhii, ownerGhii: p.aliceGhii, owner: p.alice, roles: ['owner'], scopes: [] } as never, body as never);
    expect(wrote).toMatchObject({ ok: true });
    await s.createApp({
      ownerGaii: p.aliceGhii, ownerName: p.alice, filename: 'shop.html', versionNumber: 1,
      manifest: { name: 'shop.html', description: 'fixture', version: '1', category: 'tool', tags: [], authorDisplay: p.alice, usesCortex: [] },
      mimeType: 'text/html', size: 4, data: Buffer.from('test'), createdAt: now(),
    });
    await s.deleteMemory(`system@${NODE}`, APP_TOOLS_KEY_MIGRATION_KEY);
    expect((await migrateAppToolsKeysOnce(s, { nodeId: NODE })).moved).toContain(`${p.alice}: ${id} -> shop.html`);
    expect((await eraseOwner(s, NODE, p.alice, config)).nameReservedFor).toBeUndefined();
    const text = JSON.stringify((await s.getMemory(`system@${NODE}`, APP_TOOLS_KEY_MIGRATION_KEY))?.value);
    expect(text.match(new RegExp(`${p.alice}.{0,30}`, 'g')) ?? []).toEqual([]);
  });
});

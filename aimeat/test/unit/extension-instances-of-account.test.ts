/**
 * @file test/unit/extension-instances-of-account.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An extension instance belongs to the account whose identity made it, also when one of
 *   the account's agents did (security review portion 60, coherence C5). The person's data export lists
 *   it and the account's erasure deletes it; another account's instances, a name that only starts or
 *   ends the same included, are in neither. On SQLite and, when DATABASE_URL is set, on PostgreSQL.
 * @usage cd aimeat && pnpm exec vitest run test/unit/extension-instances-of-account.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, now, NODE, type People } from './erasure-test-kit.js';
import { tableSections } from '../../src/services/owner-export/internal/erased-store-tables.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import type { AimeatConfig } from '../../src/config.js';
import type { ExtensionInstanceRecord, Storage } from '../../src/storage/interface.js';

requirePostgresWhenAsked('extension-instances-of-account');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

/** One instance per maker, on an extension nobody of the test installed. Answers its name. */
async function seed(s: Storage, p: People): Promise<{ ext: string; theirs: string[] }> {
  const ext = `weather-${randomUUID().slice(0, 8)}`;
  const theirs = [`bot#${p.bobGhii}`, p.bobGhii, `bot#x${p.aliceGhii}`, `bot#${p.aliceGhii}2`, `x${p.aliceGhii}`];
  for (const [i, by] of [p.aliceGhii, p.alice, p.star, `eco:news#${p.aliceGhii}`, ...theirs].entries()) {
    await s.createExtensionInstance({ id: `i${i}`, extensionName: ext, config: { by }, status: 'active', createdBy: by, createdAt: now(), updatedAt: now() });
  }
  return { ext, theirs };
}
const makers = (rows: { createdBy: string }[]): string[] => rows.map(r => r.createdBy).sort();
async function exportedInstances(s: Storage, p: People): Promise<ExtensionInstanceRecord[]> {
  const who = { name: p.alice, ghii: p.aliceGhii, agents: [p.star, p.scout], identities: [p.aliceGhii, p.alice, p.star, p.scout] };
  for await (const [key, value] of tableSections(s, who as never, [])) if (key === 'extension_instances') return value as ExtensionInstanceRecord[];
  throw new Error('no extension_instances section');
}

describe.each(names)('extension instances an account made: %s', which => {
  it('the person\'s export lists the instances their agents made, once each, and no other account\'s', async () => {
    const s = storageOf(which);
    const p = await people(s);
    await seed(s, p);
    const rows = await exportedInstances(s, p);
    expect(makers(rows)).toEqual([p.aliceGhii, p.alice, p.star, `eco:news#${p.aliceGhii}`].sort());
    expect(rows.find(r => r.createdBy === p.star)?.config).toEqual({ by: p.star });
  });

  it('the erasure deletes the instances the account\'s agents made, and leaves every other account\'s', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const { ext, theirs } = await seed(s, p);
    await eraseOwner(s, NODE, p.alice, { nodeId: NODE } as AimeatConfig);
    expect(makers(await s.listExtensionInstances(ext))).toEqual([...theirs].sort());
  });

  it('a page of the list goes on where the last one ended, agents\' instances among the others', async () => {
    const s = storageOf(which);
    const p = await people(s);
    await seed(s, p);
    const all: ExtensionInstanceRecord[] = [];
    for (let offset = 0; ; offset++) {
      const [one] = await s.listExtensionInstancesByOwner(p.aliceGhii, { limit: 1, offset });
      if (!one) break;
      all.push(one);
    }
    expect(makers(all)).toEqual([p.aliceGhii, p.star, `eco:news#${p.aliceGhii}`].sort());
    expect(makers(await s.listExtensionInstancesByOwner(p.alice, { limit: 10 }))).toEqual([p.alice]);
  });
});

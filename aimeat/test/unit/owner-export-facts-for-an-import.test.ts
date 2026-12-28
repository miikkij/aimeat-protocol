/**
 * @file test/unit/owner-export-facts-for-an-import.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the account export says about an app and a note so that an import (AIMEAT Desktop,
 *   "bring a copy home") can keep it: who may open each app, and how long each note lives. On SQLite
 *   and, when DATABASE_URL is set, on PostgreSQL.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/owner-export-facts-for-an-import.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial. Red on the code before: neither field was in the export.
 */
import { describe, expect, it } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { NODE, now, people, twoProviders } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { OwnerRecord } from '../../src/storage/interface.js';
import { readerFor } from '../../src/services/classification/reader.js';
import { memoryPages, ownerExportSections } from '../../src/services/owner-export/account-sections.js';
import { sectionsAsJsonObject } from '../../src/services/owner-export/json-stream.js';

requirePostgresWhenAsked('owner-export-facts-for-an-import');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.example' } as AimeatConfig;

interface Exported {
  published_apps: Array<{ filename: string; access?: string; protected_by_access_code: boolean }>;
  memories: Array<{ key: string; ttl_hours?: number | null; created_at: string }>;
}

describe.each(names)('the account export: %s', which => {
  it('says who may open each app', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const apps: Record<string, string | undefined> = {
      'mine.html': 'owner', 'members.html': 'signed-in', 'team.html': 'organism:org-1', 'open.html': undefined,
    };
    for (const [filename, access] of Object.entries(apps)) {
      await s.createApp({
        ownerGaii: p.aliceGhii, ownerName: p.alice, filename, versionNumber: 1, mimeType: 'text/html', size: 4, data: Buffer.from('page'),
        manifest: { name: filename, description: '', version: '1.0.0', category: 'tool', tags: [], authorDisplay: '', usesCortex: [] },
        createdAt: now(), ...(access ? { access } : {}),
      } as never);
    }
    const exported = await exportOf(s, p.alice);
    expect(Object.fromEntries(exported.published_apps.map(a => [a.filename, a.access]))).toEqual({
      'mine.html': 'owner', 'members.html': 'signed-in', 'team.html': 'organism:org-1', 'open.html': 'anyone',
    });
  });

  it('says how long each note lives, and null for one with no end', async () => {
    const s = storageOf(which);
    const p = await people(s);
    for (const [key, ttlHours] of [['note.short', 48], ['note.kept', null]] as const) {
      await s.setMemory({ key, ownerGaii: p.aliceGhii, value: 'x', visibility: 'owner', tags: [], ttlHours, version: 1, createdAt: now(), updatedAt: now() } as never);
    }
    const lifetimes = (rows: Exported['memories']) => Object.fromEntries(rows.filter(m => m.key.startsWith('note.')).map(m => [m.key, m.ttl_hours]));
    expect(lifetimes((await exportOf(s, p.alice)).memories)).toEqual({ 'note.short': 48, 'note.kept': null });
    // The ZIP files' lines come from the same pages.
    const lines = [];
    for await (const m of memoryPages(s, readerOf(s, p.alice), p.aliceGhii, () => {})) lines.push(JSON.parse(JSON.stringify(m)));
    expect(lifetimes(lines)).toEqual({ 'note.short': 48, 'note.kept': null });
  });
});

function readerOf(s: ReturnType<typeof storageOf>, name: string) {
  return readerFor({ storage: s, config }, { sub: name, owner: name, roles: ['owner'], scopes: [] });
}

async function exportOf(s: ReturnType<typeof storageOf>, name: string): Promise<Exported> {
  let text = '';
  for await (const piece of sectionsAsJsonObject(ownerExportSections({ storage: s, config }, {
    name, owner: (await s.getOwner(name)) as OwnerRecord, reader: readerOf(s, name), memories: true, provenance: false,
  }))) text += piece;
  return JSON.parse(text) as Exported;
}

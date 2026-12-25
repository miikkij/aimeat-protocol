/**
 * @file test/unit/owner-export-app-drafts.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An app's draft in its owner's data export, on SQLite and, when DATABASE_URL is set, on
 *   PostgreSQL: `app_drafts` lists it beside the published apps, the measured size of the part app_code
 *   counts it, and the ZIP holds the page. Another person's draft is in none of them (security review
 *   portion 60: the account erasure deletes a draft, so the export holds it).
 * @usage cd aimeat && pnpm exec vitest run test/unit/owner-export-app-drafts.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 60).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import yauzl from 'yauzl';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { NODE, now, people, twoProviders } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { OwnerRecord } from '../../src/storage/interface.js';
import { readerFor } from '../../src/services/classification/reader.js';
import { ownerExportSections } from '../../src/services/owner-export/account-sections.js';
import { buildExport } from '../../src/services/owner-export/build.js';
import { ensureExportFolder, exportFolderPath } from '../../src/services/owner-export/folders.js';
import type { ExportJob } from '../../src/services/owner-export/job-store.js';
import { sectionsAsJsonObject } from '../../src/services/owner-export/json-stream.js';
import { measureExport } from '../../src/services/owner-export/parts.js';

requirePostgresWhenAsked('owner-export-app-drafts');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
let exportDir: string;
let config: AimeatConfig;
beforeAll(() => {
  exportDir = mkdtempSync(join(tmpdir(), 'aimeat-export-drafts-'));
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.example', exportDir };
});
afterAll(() => { rmSync(exportDir, { recursive: true, force: true }); });

/** The files of a ZIP volume under `apps/`, with their text. */
function appFilesOf(path: string): Promise<Record<string, string>> {
  return new Promise((resolve, reject) => {
    yauzl.open(path, { lazyEntries: true }, (err, zip) => {
      if (err || !zip) { reject(err); return; }
      const out: Record<string, string> = {};
      zip.on('entry', (e: yauzl.Entry) => {
        zip.openReadStream(e, (er, s) => {
          if (er || !s) { reject(er); return; }
          const chunks: Buffer[] = [];
          s.on('data', (c: Buffer) => chunks.push(c));
          s.on('end', () => { if (e.fileName.startsWith('apps/')) out[e.fileName] = Buffer.concat(chunks).toString('utf8'); zip.readEntry(); });
        });
      });
      zip.on('end', () => { zip.close(); resolve(out); });
      zip.readEntry();
    });
  });
}

describe.each(names)('an app draft in the data export: %s', which => {
  it('is listed, counted and in the ZIP with its page, and another person\'s draft is not', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const page = '<p>not published</p>';
    for (const [name, text] of [[p.alice, page], [p.bob, '<p>bob</p>']]) {
      await s.saveAppDraft({
        ownerGaii: `${name}@${NODE}`, ownerName: name, filename: 'plan.html', manifest: { name: 'Plan', description: 'A plan', tags: [] },
        mimeType: 'text/html', size: text.length, data: Buffer.from(text), updatedAt: now(),
      } as never);
    }
    const reader = readerFor({ storage: s, config }, { sub: p.alice, owner: p.alice, roles: ['owner'], scopes: [] });
    let text = '';
    for await (const piece of sectionsAsJsonObject(ownerExportSections({ storage: s, config }, {
      name: p.alice, owner: (await s.getOwner(p.alice)) as OwnerRecord, reader, memories: false, provenance: false,
    }))) text += piece;
    expect((JSON.parse(text) as { app_drafts: unknown[] }).app_drafts).toEqual([
      { filename: 'plan.html', name: 'Plan', description: 'A plan', size: page.length, mime_type: 'text/html', updated_at: expect.any(String) },
    ]);
    expect((await measureExport(s, { ghii: p.aliceGhii, agents: [] })).app_code).toEqual({ count: 1, bytes: page.length });

    const id = `exp-${randomUUID().slice(0, 8)}`;
    const job = {
      id, owner: p.alice, ghii: p.aliceGhii, parts: ['app_code'], state: 'running', requested_by: p.aliceGhii,
      requested_at: '2026-12-25T10:00:00.000Z', estimate: {}, estimate_bytes: 0, folder: `${p.alice}/${id}`, attempts: 1,
    } as unknown as ExportJob;
    await ensureExportFolder(config, job.folder);
    const { volumes } = await buildExport({ storage: s, config }, job, new AbortController().signal, () => {});
    expect(await appFilesOf(join(exportFolderPath(config, job.folder), volumes[0].file))).toEqual({ 'apps/you/plan.html/draft/plan.html': page });
  });
});

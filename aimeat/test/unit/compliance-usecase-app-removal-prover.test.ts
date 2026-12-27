/**
 * @file compliance-usecase-app-removal-prover.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description change-prover: the app-delete sweep's step 'ai act register' (usecase-app-removal.ts)
 *   must remove only the deleted app's entries. Two apps of one owner whose names differ only in the
 *   extension are two apps (services/app-record/app-ref.ts, THE RULE: "never shadowed by a same-named .html app").
 * @usage cd aimeat && pnpm exec vitest run test/unit/compliance-usecase-app-removal-prover.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-16 — Initial: written by the change-prover run on the use case patch change; red on
 *     54a4c5e2f6 (the source was broken: the match removed every name that differed only in the extension).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { readUseCases, writeUseCases } from '../../src/services/compliance-record/register.js';
import { removeAppFromUseCases } from '../../src/services/compliance/usecase-app-removal.js';

const NODE = 'test-node';
const ALICE = 'alice@test-node';
let storage: Storage;

async function app(filename: string): Promise<void> {
  await storage.createApp({
    ownerGaii: ALICE, ownerName: 'alice', filename, versionNumber: 1,
    manifest: { name: filename, description: 'fixture', version: '1', category: 'tool', tags: [], authorDisplay: 'alice', usesCortex: [] },
    mimeType: 'text/html', size: 4, data: Buffer.from('test'), createdAt: new Date().toISOString(),
  } as never);
}

beforeEach(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  await app('report.html');
  await app('report.htm');
  await app('report');
  await writeUseCases(storage, NODE, [
    { id: 'uc-html', title: 'html', apps: ['alice/report.html'] },
    { id: 'uc-htm', title: 'htm', apps: ['alice/report.htm'] },
    { id: 'uc-bare', title: 'no extension', apps: ['alice/report'] },
  ], 'operator@test-node');
});

describe('removeAppFromUseCases, deleting alice/report.html', () => {
  it('stores each entry under its own app', async () => {
    const stored = await readUseCases(storage, NODE);
    expect(stored.map(u => u.apps)).toEqual([['alice/report.html'], ['alice/report.htm'], ['alice/report']]);
  });

  it('keeps the entries of alice/report.htm and alice/report, which still run', async () => {
    // The appId the sweep passes: delete-sweep.ts `${t.ownerName}/${t.filename}`.
    await removeAppFromUseCases(storage, NODE, 'alice/report.html');
    const ids = (await readUseCases(storage, NODE)).map(u => u.id);
    expect(ids).toEqual(['uc-htm', 'uc-bare']);
  });
});

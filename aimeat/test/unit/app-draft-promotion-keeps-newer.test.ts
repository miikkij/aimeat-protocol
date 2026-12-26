/**
 * @file test/unit/app-draft-promotion-keeps-newer.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description publishAppDraft against real SQLite: the promotion deletes the draft it published and
 *   no other (secaudit 2026-12, portion 24, F-7d50e9f90f).
 *
 *   The door loads the draft and passes it in; publishApp then lints, gates and stores those bytes.
 *   A builder who saves a newer draft in that time had it deleted by the unconditional deleteAppDraft
 *   after the publish, and the newer draft could be the only copy of that work. Here the newer save
 *   is made between the load and the promotion, which is the same order without the timing.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-draft-promotion-keeps-newer.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-25 — The setup makes alice's account; no assertion changed.
 *   v1.0.0 — 2026-12-17 — Initial (secaudit 2026-12, portion 24, F-7d50e9f90f). Red on the code before
 *     the change: the slot was empty after the promotion.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { standingAccount } from '../helpers/standing-account.js';
import type { AimeatConfig } from '../../src/config.js';
import type { AppDraftRecord } from '../../src/storage/interface.js';
import { publishAppDraft } from '../../src/services/app/lifecycle.js';

const stores: SqliteStorage[] = [];
afterEach(() => { for (const s of stores.splice(0)) s.close(); });

const config = {
  nodeId: 'node-test', baseUrl: 'http://localhost:40319', port: 40319,
  aiProvenance: true, aiLabelPublic: 'strict', aiProvenanceDetail: 'full',
  maxAppsPerAgent: 0, appAssetProbe: false,
} as unknown as AimeatConfig;

const OWNER = 'alice@node-test';
const FILE = 'notes.html';
const page = (word: string) => Buffer.from(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${word}</title></head><body><p>${word}</p></body></html>`);

function draft(word: string, updatedAt: string): AppDraftRecord {
  const data = page(word);
  return {
    ownerGaii: OWNER, ownerName: 'alice', filename: FILE, mimeType: 'text/html', size: data.length, data, updatedAt,
    manifest: { name: 'Notes', description: 'Notes kept by alice.', version: '1.0.0', category: 'tool', tags: [], authorDisplay: 'alice', usesCortex: [] },
  };
}

async function storageWith(first: AppDraftRecord): Promise<SqliteStorage> {
  const storage = new SqliteStorage(':memory:');
  stores.push(storage);
  await standingAccount(storage, OWNER);
  expect(await storage.saveAppDraft(first)).toBe(true);
  return storage;
}

const promote = (storage: SqliteStorage, loaded: AppDraftRecord) => publishAppDraft(storage, config, {
  ownerName: 'alice', ownerGhii: OWNER, callerGaii: OWNER, filename: FILE, draft: loaded, publishGate: null,
});

describe('publishAppDraft deletes only the draft it published (F-7d50e9f90f)', () => {
  it('a newer draft saved after the load stays in the slot, and the live app is the loaded draft', async () => {
    const storage = await storageWith(draft('first', '2026-12-17T10:00:00.000Z'));
    const loaded = (await storage.getAppDraft(OWNER, FILE))!;
    // bob, a builder of the app, saves his work while alice's promotion runs.
    expect(await storage.saveAppDraft(draft('newer', '2026-12-17T10:00:05.000Z'))).toBe(true);

    const out = await promote(storage, loaded);
    expect('refusal' in out ? out.refusal : null).toBeNull();

    const live = await storage.getApp(OWNER, FILE);
    expect(live?.data.toString('utf8')).toContain('<p>first</p>');
    const slot = await storage.getAppDraft(OWNER, FILE);
    expect(slot?.data.toString('utf8')).toContain('<p>newer</p>');
  });

  it('use kept: with no newer save, the promotion clears the slot', async () => {
    const storage = await storageWith(draft('only', '2026-12-17T11:00:00.000Z'));
    const loaded = (await storage.getAppDraft(OWNER, FILE))!;
    const out = await promote(storage, loaded);
    expect('refusal' in out ? out.refusal : null).toBeNull();
    expect((await storage.getApp(OWNER, FILE))?.data.toString('utf8')).toContain('<p>only</p>');
    expect(await storage.getAppDraft(OWNER, FILE)).toBeNull();
  });
});

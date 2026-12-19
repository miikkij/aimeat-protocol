/**
 * @file test/unit/library-proof-ledger.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The proof ledger (src/data/library-packs/proof-ledger.ts) reaches the registry: a
 *   pack's proofs are the rows of its own file followed by the ledger's rows, every ledger row
 *   belongs to a pack that exists, names a test set and an evidence file that are in the tree, and
 *   a failed run stays in the list beside the run that passed after it.
 * @usage pnpm exec vitest run test/unit/library-proof-ledger.test.ts
 * @version-history
 *   v1.0.0 - 2026-12-19 - Initial.
 */
import { describe, it, expect } from 'vitest';
import { existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getLibraryPack } from '../../src/data/library-packs.js';
import { PROOF_LEDGER } from '../../src/data/library-packs/proof-ledger.js';
import { SDK_PACKS } from '../../src/data/library-packs/sdk.js';

const AIMEAT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

describe('the proof ledger', () => {
  it('has rows only for packs of the registry', () => {
    for (const id of Object.keys(PROOF_LEDGER)) expect(getLibraryPack(id), id).toBeDefined();
  });

  it('names a test set and an evidence file that exist', () => {
    for (const [id, rows] of Object.entries(PROOF_LEDGER)) {
      for (const row of rows) {
        expect(existsSync(resolve(AIMEAT_DIR, 'tools/aeb/specs', `${row.testSet}.spec.md`)), `${id}: ${row.testSet}`).toBe(true);
        expect(existsSync(resolve(AIMEAT_DIR, row.evidence)), `${id}: ${row.evidence}`).toBe(true);
      }
    }
  });

  it('follows the rows a pack file already has, and removes none', () => {
    const own = SDK_PACKS.find((p) => p.id === 'aimeat-auth')!.proofs ?? [];
    const served = getLibraryPack('aimeat-auth')!.proofs ?? [];
    expect(own.length).toBeGreaterThan(0);
    expect(served.slice(0, own.length)).toEqual(own);
    expect(served.slice(own.length)).toEqual(PROOF_LEDGER['aimeat-auth']);
  });

  it('reaches a pack whose own file has no proofs', () => {
    expect(getLibraryPack('aimeat-print')!.proofs).toEqual(PROOF_LEDGER['aimeat-print']);
  });

  it('keeps a failed run beside the run that passed after it', () => {
    const rows = getLibraryPack('aimeat-input')!.proofs ?? [];
    expect(rows.map((r) => r.verdict)).toEqual(['fail', 'pass']);
  });
});

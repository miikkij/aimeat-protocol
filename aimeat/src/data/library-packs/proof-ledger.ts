/**
 * @file src/data/library-packs/proof-ledger.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Proof rows written by a run that covers many libraries at once, one list per pack
 *   id. library-packs.ts appends these to the rows a pack's own file has, so a pack's `proofs` is
 *   one list wherever its rows were written. Append-only: a new run adds rows and removes none,
 *   and a failed run is a row too. A row here says what its test set measures and nothing more:
 *   a `-smoke` set is one small app per library, built once, and checked by `pnpm aeb:check`
 *   (the publish answer, static rules, steps in a real browser). It shows the model can use the
 *   library from the guide. It does not show that the library makes a build cheaper, and it moves
 *   no pack from `preview` to `stable`.
 * @structure PROOF_LEDGER: pack id → PackProof[]
 * @usage import { PROOF_LEDGER } from './proof-ledger.js';
 * @version-history
 *   v1.0.0 — 2026-12-19 — Initial: the smoke run of twenty libraries on one model.
 */

import type { PackProof } from './types.js';

const SMOKE_2026_12 = 'tools/aeb/results/aeb4-smoke-opus-2026-12.md';

/** One passed smoke row of the December 2026 run. */
function smoke(packId: string): PackProof {
  return { model: 'claude-opus-5-5', verdict: 'pass', testSet: `${packId}-smoke`, evidence: SMOKE_2026_12, date: '2026-12-19' };
}

const SMOKE_2026_12_PASSED = [
  'aimeat-agentface', 'aimeat-agents', 'aimeat-ai', 'aimeat-audio', 'aimeat-auth', 'aimeat-calendar',
  'aimeat-data', 'aimeat-i18n', 'aimeat-iam', 'aimeat-intake', 'aimeat-live', 'aimeat-markdown',
  'aimeat-offline', 'aimeat-organism', 'aimeat-phaser', 'aimeat-print', 'aimeat-speech',
  'aimeat-storage', 'aimeat-validate',
];

export const PROOF_LEDGER: Record<string, PackProof[]> = {
  ...Object.fromEntries(SMOKE_2026_12_PASSED.map((id) => [id, [smoke(id)]])),
  // The first run failed on both arms: each app added a keydown listener of its own beside the
  // library's. The guide's opening then said that Enter, Space and the arrow keys already fire the
  // gestures, and the second run passed. Both rows stay.
  'aimeat-input': [{ ...smoke('aimeat-input'), verdict: 'fail' }, smoke('aimeat-input')],
};

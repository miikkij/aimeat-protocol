/**
 * @file src/services/workflow/index-erasure.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Takes an erased person's lines out of the workflow indexes. The indexes are records of
 *   system@<node> whose entries name an owner by GHII: the live runs, the events that wait for a run
 *   to end, and the two event-trigger indexes. The storage cascade deletes what the person's own
 *   namespace holds and never reads these, and the name is released for reuse. A line that stayed
 *   named the erased person, and the watchdog started a waiting event in the account of the next
 *   holder of the name when they had saved a workflow with the same id (change-prover run, 2026-12-23).
 * @structure forgetWorkflowIndexLinesOf(storage, nodeId, ghii)
 * @usage const n = await forgetWorkflowIndexLinesOf(storage, nodeId, ghii);   // services/owner/erasure.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import type { Storage } from '../../storage/interface.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';
import { WORKFLOW_INDEX_KEYS } from './lifecycle.js';
import { WAITING_KEY } from './internal/engine-coalesce.js';

/** Remove every line of `ghii` from the four indexes. Answers how many lines were removed. */
export async function forgetWorkflowIndexLinesOf(storage: Storage, nodeId: string, ghii: string): Promise<number> {
  let removed = 0;
  for (const key of [...WORKFLOW_INDEX_KEYS, WAITING_KEY]) {
    let lines = 0;
    await updateRecord(storage, `system@${nodeId}`, key, v => (Array.isArray(v) ? v as Array<{ ownerGhii: string }> : []), entries => {
      const kept = entries.filter(e => e.ownerGhii !== ghii);
      lines = entries.length - kept.length;
      return lines ? kept : UNCHANGED;
    }, { tag: 'workflow-index' });
    removed += lines;
  }
  return removed;
}

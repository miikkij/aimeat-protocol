/**
 * @file test/helpers/run-record.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A suite that writes a run record the way an older node left it: the run is read and saved
 *   through services/workflow-authority/run-store.ts, as the node does, since runs moved to the run table on
 *   2026-12-08 and are no memory key a suite can rewrite.
 * @structure dropRunFields(storage, holder, workflowId, runId, fields)
 * @usage const rec = await dropRunFields(storage, owner.gaii, 'held-old-wf', runId, ['principal']);
 * @version-history
 *   v1.0.0 — 2026-12-08 — Initial (workflow pipelines plan, landing L1).
 */
import type { Storage } from '../../src/storage/interface.js';
import type { WorkflowRun } from '../../src/models/workflow-schemas.js';
import { readStoredRun, saveRun } from '../../src/services/workflow-authority/run-store.js';

/**
 * Save one run without the named fields, as a run recorded before those fields existed. Returns the run
 * as it was read, or null when the holder has no such run (and then nothing is written).
 */
export async function dropRunFields(
    storage: Storage, holder: string, workflowId: string, runId: string, fields: string[],
): Promise<{ value: WorkflowRun } | null> {
    const stored = await readStoredRun(storage, holder, workflowId, runId);
    if (!stored) return null;
    const older = { ...stored.run } as unknown as Record<string, unknown>;
    for (const f of fields) delete older[f];
    await saveRun(storage, holder, older as unknown as WorkflowRun);
    return { value: stored.run };
}

/**
 * @file src/services/schedule/internal/known-to.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who may learn that a schedule exists. Another account's schedule answers a stranger
 *   exactly as an id that names nothing: the same status, code and message, after the same lookups
 *   (Jouni, 2026-12-25).
 *
 *   KNOWN means any relation, never a right: the account the schedule belongs to with everything that
 *   acts for it, the account of the agent it gives work to, and the node's operator with what acts for
 *   them. Such a caller meets the schedule's own refusals as before (canManageSchedule in write.ts).
 * @structure knownSchedule(deps, caller, id) → the schedule or null
 * @usage const job = await knownSchedule({ storage, config }, caller, id);
 *   if (!job) return { ok: false, status: 404, ... };   // hidden and missing are one answer
 * @version-history
 *   2026-12-26 — Initial (consumer accounts phase 3).
 */
import type { AimeatConfig } from '../../../config.js';
import type { ScheduledJobRecord, Storage } from '../../../storage/interface.js';
import { ownerGhiiOf } from '../../../utils/gaii.js';
import { actsForOperatorAccount } from '../../operator/override.js';
import type { ScheduleWriteCaller } from './write-types.js';

/** The schedule when the caller may know of it, else null, whether it exists or not. */
export async function knownSchedule(
    { storage, config }: { storage: Storage; config: Pick<AimeatConfig, 'nodeId'> }, caller: ScheduleWriteCaller, id: string,
): Promise<ScheduledJobRecord | null> {
    const account = `${caller.owner}@${config.nodeId}`;
    const [job, operator] = await Promise.all([
        storage.getScheduledJob(id),
        actsForOperatorAccount(storage, undefined, { principal: caller.identity, owner: caller.owner }),
    ]);
    if (!job) return null;
    const own = job.ownerScope === account || [job.agentGaii, job.createdBy].some(who => !!who && ownerGhiiOf(who) === account);
    return own || operator ? job : null;
}

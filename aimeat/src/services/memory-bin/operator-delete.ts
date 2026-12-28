/**
 * @file src/services/memory-bin/operator-delete.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An operator's delete of a memory record in a namespace they name, whole: the reason the act
 *   needs, the delete, the operator's trail, and the act kept as a decision. `DELETE /v1/admin/memory/:owner/:key`
 *   and `DELETE /v1/memory/:key?owner=` both call it, so the two addresses answer and record the same.
 *
 *   The reason and the decision exist where moderation.binding_decisions is on, and for another person's
 *   record: services/moderation/decision.ts answers both. An operator's own record asks for none.
 * @structure operatorDeleteRecord()
 * @usage const out = await operatorDeleteRecord({ storage, config }, req.auth!, { caller, ownerName, key, ownerOverride, roles }, reason);
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial, moved out of routes/admin/memory.ts (security review portion 85, H-4).
 */
import { actDone, actGate, type ActTarget } from '../moderation/decision.js';
import type { ModerationAuth, Refusal } from '../moderation/review.js';
import { operatorActor, recordOperatorAccess } from '../operator-record/access-audit.js';
import { deleteMemoryRecord, type MemoryBinDeps, type MemoryBinOutcome, type MemoryBinRequest } from './bin.js';

/**
 * The caller has established that the principal is an operator, and passes the roles rolesWithOperator()
 * computed. The append-only guard and the retained records still refuse: an operator is not above them.
 */
export async function operatorDeleteRecord(
    deps: MemoryBinDeps, auth: ModerationAuth, req: MemoryBinRequest & { ownerOverride: string }, reason?: unknown,
): Promise<MemoryBinOutcome | Refusal> {
    const record: ActTarget = { type: 'memory', id: `${req.ownerOverride}::${req.key}`, owner: req.ownerOverride };
    const held = await actGate(deps, auth, record, 'delete', reason);
    if (held) return held;
    const out = await deleteMemoryRecord(deps, req);
    if (!out.ok) return out;
    await recordOperatorAccess(deps.storage, deps.config, { ...operatorActor(req.caller), ownerOf: out.ownerGaii, action: 'delete', key: out.key });
    await actDone(deps, auth, { ...record, id: `${out.ownerGaii}::${out.key}` }, 'delete', reason);
    return out;
}

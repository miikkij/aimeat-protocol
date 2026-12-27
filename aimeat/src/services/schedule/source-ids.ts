/**
 * @file src/services/schedule/source-ids.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Checks which lists of this node a scheduled `ai` job may read beside its memory records
 *   (`input_sources`; the lists are data/schedule-node-sources.ts). A leaf module: the check of a new input
 *   (kind-input.ts) and the run (ai-job.ts, node-sources.ts) both read it, and the readers themselves
 *   import the team and the invoice services, which the schedule write must not.
 *
 *   A SOURCE ASKS WHAT ITS TOOL ASKS. `team_waiting` is the list of aimeat_team_waiting
 *   (organism:read) and `late_invoices` a part of aimeat_finance_invoice's list (finance:read). A
 *   schedule may not be a way to a list its maker may not read, so the permission is asked when the
 *   schedule is made or edited and again at every fire.
 * @structure DELIVER_SCOPE · nodeSourcesOf(raw) · sourceRefusal(ids, who)
 * @usage const asked = nodeSourcesOf(body.input_sources); if (!asked.ok) …
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial: an ai schedule reads what waits in the person's teams, or their late invoices.
 */
import { NODE_SOURCES, type NodeSourceId } from '../../data/schedule-node-sources.js';
import { scopeIsCovered } from '../../utils/scope-coverage.js';

/** What a schedule's maker needs to have the node send the owner a notification with the answer. */
export const DELIVER_SCOPE = 'notifications:send';

const isSource = (v: unknown): v is NodeSourceId => typeof v === 'string' && Object.hasOwn(NODE_SOURCES, v);

/** The sources a body names, once each, or which one this node does not have. */
export function nodeSourcesOf(raw: unknown): { ok: true; ids: NodeSourceId[] } | { ok: false; message: string } {
    if (raw === undefined || raw === null) return { ok: true, ids: [] };
    if (!Array.isArray(raw)) return { ok: false, message: `input_sources is a list of: ${Object.keys(NODE_SOURCES).join(', ')}.` };
    const unknown = raw.find((v) => !isSource(v));
    if (unknown !== undefined) {
        return { ok: false, message: `input_sources has no "${String(unknown).slice(0, 60)}". This node has: ${Object.keys(NODE_SOURCES).join(', ')}.` };
    }
    return { ok: true, ids: [...new Set(raw as NodeSourceId[])] };
}

/** Why this principal may not have the schedule read `ids`, or null. The owner in person may. */
export function sourceRefusal(ids: readonly NodeSourceId[], who: { isOwner: boolean; scopes: readonly string[] }): string | null {
    if (who.isOwner) return null;
    const lacks = ids.find((id) => !scopeIsCovered([...who.scopes], NODE_SOURCES[id]));
    return lacks ? `The source "${lacks}" needs the permission ${NODE_SOURCES[lacks]}, which the maker of this schedule does not hold.` : null;
}

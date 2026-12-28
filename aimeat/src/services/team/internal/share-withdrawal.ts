/**
 * @file src/services/team/internal/share-withdrawal.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The record that withdraws a shared decision from one team (services/team/share-decision.ts):
 *   which id it has, and whether it is there already. It reads the rows of that team's Decisions for their ids,
 *   their moments and whether they withdraw a share; no row of theirs goes into an answer.
 * @structure withdrawalIn
 * @usage const { id, stands } = await withdrawalIn(storage, prefix, shareId, { by, organismId, decisionId, title });
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial: moved out of share-decision.ts (security review portion 88).
 */
import type { Storage } from '../../../storage/interface.js';
import { freeId, recordStored } from './free-id.js';

const str = (v: unknown) => (typeof v === 'string' ? v : '');

/** Whether a record withdraws a share, in either form a team's schema takes (share-decision.ts compactShare). */
const withdraws = (v: Record<string, unknown>) => v.status === 'withdrawn' || str(v.why).startsWith('WITHDRAWN: ');

/**
 * The record that withdraws the share from a team whose Decisions lie under `prefix`. Its id comes from who
 * withdraws and which share: the latest moment that team got the decision. So the same call made again after an
 * approval names the same record, and one that is there already `stands`: a call to several teams asks a team
 * that has it nothing more. A withdrawal after a new share is a record of its own.
 */
export async function withdrawalIn(storage: Storage, prefix: string, shareId: string, what: { by: string; organismId: string; decisionId: string; title: string }): Promise<{ id: string; stands: boolean }> {
    const { items } = await storage.listAllMemory({ prefix, limit: 5000, excludeVersionRows: true });
    const rows = items.flatMap(r => (r.value && typeof r.value === 'object' ? [{ id: r.key.slice(prefix.length).replace(/\.(latest|draft)$/, ''), at: r.updatedAt, value: r.value as Record<string, unknown> }] : []));
    const given = rows.filter(({ id, value }) => {
        const from = value.from as { organism_id?: unknown; decision_id?: unknown } | undefined;
        return (id === shareId || (from?.organism_id === what.organismId && from.decision_id === what.decisionId)) && value.status !== 'not_adopted' && !withdraws(value);
    }).map(r => str(r.value.shared_at) || r.at).sort().at(-1) ?? '';
    let stands = false;
    const id = await freeId([what, given], d => `${`withdrawn-${shareId}`.slice(0, 105)}-${d.slice(0, 14)}`, async one => {
        const there = rows.filter(r => r.id === one);
        stands = there.length > 0 && there.every(r => withdraws(r.value));
        return !stands && recordStored(storage, `${prefix}${one}`);
    });
    return { id, stands };
}

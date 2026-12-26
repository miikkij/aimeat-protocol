/**
 * @file src/services/ai-tools-inventory/survey.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The team onboarding's question "which AI tools do you use at work" as sums in the
 *   inventory (record.ts). An answer adds one to the count of each program it names and nothing
 *   else: no account, no team and no time of the person reaches the inventory, so the operator
 *   reads tool names and sums. Whether a team also keeps who named what is the team's own record
 *   and its lead's choice (services/team/onboarding.ts); it is never read here.
 *
 *   A program the node has not seen connect gets a row that reads `reported`: a tool people use at
 *   work that never contacted this node is exactly what this question is for.
 * @structure MAX_ANSWER_TOOLS · answeredTools · countToolAnswers
 * @usage const tools = answeredTools(body.ai_tools); if (tools) await countToolAnswers(deps, tools);
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (wish-varjoagenttien-kartoitus).
 */
import { logger } from '../../utils/logger.js';
import { programIdOf, programNameOf } from './program-id.js';
import { addSource, updateInventory, upsertRow, UNCHANGED, type InventoryDeps } from './internal/record.js';

/** The most tools one answer names. */
export const MAX_ANSWER_TOOLS = 20;

/**
 * One person's answer as distinct programs: `{ id, name }` each, at most MAX_ANSWER_TOOLS. Undefined
 * when no answer was given; an empty list is the answer "none".
 */
export function answeredTools(raw: unknown): { id: string; name: string }[] | undefined {
    if (!Array.isArray(raw)) return undefined;
    const out = new Map<string, { id: string; name: string }>();
    for (const item of raw) {
        const id = programIdOf(item);
        if (id && !out.has(id) && out.size < MAX_ANSWER_TOOLS) out.set(id, { id, name: programNameOf(item) || id });
    }
    return [...out.values()];
}

/** Add one answer to each named program's count. Answers how many programs it counted; never throws. */
export async function countToolAnswers(deps: InventoryDeps, tools: readonly { id: string; name: string }[], now: Date = new Date()): Promise<number> {
    if (!tools.length) return 0;
    const at = now.toISOString();
    let counted = 0;
    try {
        await updateInventory(deps, (inv) => {
            counted = 0;
            for (const tool of tools) {
                const hit = upsertRow(inv, tool.name, at, { state: 'reported', source: 'survey' });
                if (!hit) continue;
                hit.row.answers = (hit.row.answers ?? 0) + 1;
                addSource(hit.row, 'survey');
                if (at > hit.row.last_seen) hit.row.last_seen = at;
                counted++;
            }
            return counted || inv.full_on === at.slice(0, 10) ? inv : UNCHANGED;
        });
    } catch (err) {
        // The onboarding itself is recorded; only the sum is missing, and the log says so.
        logger.warn('ai-tools inventory: an onboarding answer was not counted', { tools: tools.length, error: String(err) });
        return 0;
    }
    return counted;
}

/**
 * @file src/services/moderation/standing.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Does a decision of the node stand against this piece of content, so that its owner cannot put
 *   it back? The endpoints that put content back ask it: the memory bin's restore and the switch-on of an
 *   extension or a cortex. Read from the stored flags on every question, never from the in-memory state,
 *   because an act must not depend on a state that is seconds old.
 *
 *   With moderation.binding_decisions off the answer is always no, so those endpoints do what they did.
 * @structure standingDecision() · decisionHoldRefusal()
 * @usage const held = await standingDecision(storage, config, 'extension', ext.name); if (held) return decisionHoldRefusal(held);
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial (consumer accounts phase 5, row 8).
 */
import type { AimeatConfig } from '../../config.js';
import type { FlagRecord, Storage } from '../../storage/interface.js';
import { isStaffAccount } from './staff.js';

/** The node's decision that stands against this target, or null. Null always with moderation.binding_decisions off. */
export async function standingDecision(storage: Storage, config: Pick<AimeatConfig, 'bindingDecisions'>, type: FlagRecord['targetType'], id: string): Promise<FlagRecord | null> {
    if (!config.bindingDecisions) return null;
    for (const f of await storage.getFlagsByTarget(type, id)) {
        if (f.status !== 'actioned') continue;
        if (f.reviewedAs === 'node' || (!f.reviewedAs && await isStaffAccount(storage, f.reviewedBy))) return f;
    }
    return null;
}

/** What an endpoint that would put the content back answers its owner. */
export function decisionHoldRefusal(flag: Pick<FlagRecord, 'id' | 'reviewNote'>): { ok: false; status: 403; code: 'DECIDED_BY_MODERATOR'; message: string } {
    return {
        ok: false, status: 403, code: 'DECIDED_BY_MODERATOR',
        message: `A moderator of this server decided against this content${flag.reviewNote ? ` (the reason: ${flag.reviewNote})` : ''}, and the decision holds until a moderator changes it. `
            + `The owner can appeal once, with their reason: POST /v1/flags/${flag.id}/appeal, or aimeat_flag_appeal with the flag id ${flag.id}.`,
    };
}

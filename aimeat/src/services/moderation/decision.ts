/**
 * @file src/services/moderation/decision.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An operator's or a moderator's act against one piece of somebody's content, kept as a
 *   decision: a flag with the status actioned, filed under the node's own name. One record then does the
 *   whole work: it hides the content (withheld.ts), it tells the owner why (tell-owner.ts), the owner
 *   appeals it once (review.ts), and it holds until an operator or a moderator withdraws it (standing.ts).
 *
 *   FILED UNDER THE NODE'S NAME (system@<node>), because an erased account's own flags go with it, and a
 *   moderator who leaves must not take their decisions along. The flag's reviewedBy names who decided.
 *
 *   ACTS THROUGH THE CONTENT'S OWN ENDPOINT. An operator switches off or deletes somebody's extension on
 *   the same endpoint its owner uses. actGate answers before the act (a reason is needed, or a decision
 *   stands against switching it on), and actDone keeps the act as a decision. Both do nothing while
 *   moderation.binding_decisions is off, and nothing for what the owner does to their own content.
 * @structure recordDecision() · liftDecision() · Act · actGate() · actDone()
 * @usage
 *   const no = await actGate(deps, auth, { type: 'extension', id: ext.name, owner: ext.installedBy }, 'off', reason);
 *   if (no) return refuse(no);
 *   await deactivateExtension(…);
 *   await actDone(deps, auth, { type: 'extension', id: ext.name, owner: ext.installedBy }, 'off', reason);
 * @version-history
 *   v1.1.0 — 2026-12-28 — An act that is made is kept also when somebody else decided at the same moment (A-10),
 *     and liftDecision takes `all` (H-5; security review portion 85).
 *   v1.0.0 — 2026-12-27 — Initial (consumer accounts phase 5, rows 8 and 10).
 */
import type { AimeatConfig } from '../../config.js';
import type { FlagRecord, Storage } from '../../storage/interface.js';
import { localAccountName } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { createModerationFlag, type FlagReason } from './flags.js';
import { NODE_REPORTER, reasonProblem, reviewFlag, type ModerationAuth, type Refusal } from './review.js';
import { moderatorCheck } from './staff.js';
import { decisionHoldRefusal, standingDecision } from './standing.js';
import type { Target } from './target.js';
import type { DecisionEffect } from './tell-owner.js';

interface Deps { storage: Storage; config: AimeatConfig }

const ownerIdentity = (owner: string, nodeId: string): string => (owner.includes('@') ? owner : `${owner}@${nodeId}`);

/**
 * Keep an act against `target` as the node's decision, and tell the owner. The caller has established that
 * the principal moderates the node, and has made the act; `effect` says what it did. `owner` is whose content
 * it was, needed when the act deleted it.
 */
export async function recordDecision(
    deps: Deps, auth: ModerationAuth, target: Target, input: { category?: FlagReason; reason?: unknown; effect: DecisionEffect; owner?: string },
): Promise<{ ok: true; flag: FlagRecord } | Refusal> {
    const { storage, config } = deps;
    const filedBy = `${NODE_REPORTER}@${config.nodeId}`;
    let flag = await storage.getFlagByUser(target.type, target.id, filedBy);
    if (!flag) {
        const made = await createModerationFlag(deps, filedBy, { targetType: target.type, targetId: target.id, reason: input.category ?? 'other' }, { staff: true, ...(input.owner ? { contentOwner: ownerIdentity(input.owner, config.nodeId) } : {}) });
        // Two acts at once: the other one filed the flag first, and this act is decided on it.
        flag = made.ok ? made.flag : await storage.getFlagByUser(target.type, target.id, filedBy);
        if (!flag) return made.ok ? { ok: false, status: 500, code: 'INTERNAL_ERROR', message: 'The decision could not be stored.' } : made;
    }
    const keep = () => reviewFlag(deps, auth, flag.id, 'actioned', { reason: input.reason, effect: input.effect });
    let out = await keep();
    // Somebody else decided at the same moment. An act that is made already is still kept, on the status the
    // other decision wrote; a hide of a record is made by the decision alone, so there the first one holds.
    const made = input.effect === 'deleted' || input.effect === 'stopped' || target.type === 'app';
    if (!out.ok && out.code === 'ALREADY_REVIEWED' && made) out = await keep();
    return out.ok ? { ok: true, flag: out.flag } : out;
}

/**
 * An operator or a moderator put the content back: the node's decisions against it are withdrawn. While
 * decisions do not bind, only the ones the node filed itself, so nobody's report is decided by the way.
 * `all` is for the act whose whole purpose is to show the content again: every decision against it goes.
 */
export async function liftDecision(deps: Deps, auth: ModerationAuth, target: Target, opts: { all?: boolean } = {}): Promise<Refusal | null> {
    const filedBy = `${NODE_REPORTER}@${deps.config.nodeId}`;
    for (const f of await deps.storage.getFlagsByTarget(target.type, target.id)) {
        if (f.status !== 'actioned' || !(opts.all || deps.config.bindingDecisions || f.flaggedBy === filedBy)) continue;
        const out = await reviewFlag(deps, auth, f.id, 'dismissed');
        if (!out.ok) return out;
    }
    return null;
}

/** What somebody does to a component on its own endpoint. */
export type Act = 'on' | 'off' | 'delete';
export interface ActTarget extends Target { owner: string }

const ownAct = (auth: ModerationAuth, target: ActTarget): boolean => localAccountName(auth.owner) === localAccountName(target.owner);

/**
 * Before the act: may it be made as it was asked? Switching on what the node decided against is refused to
 * the owner, and withdraws the decision when an operator or a moderator does it. Switching off or deleting
 * somebody else's content needs a reason.
 */
export async function actGate(deps: Deps, auth: ModerationAuth, target: ActTarget, act: Act, reason?: unknown): Promise<Refusal | null> {
    if (!deps.config.bindingDecisions) return null;
    if (act === 'on') {
        const standing = await standingDecision(deps.storage, deps.config, target.type, target.id);
        if (!standing) return null;
        if (!(await moderatorCheck(deps.storage, auth)).ok) return decisionHoldRefusal(standing);
        return liftDecision(deps, auth, target);
    }
    return ownAct(auth, target) ? null : reasonProblem(deps.config, reason);
}

/** After the act: somebody else's content that was switched off or deleted keeps the act as a decision. */
export async function actDone(deps: Deps, auth: ModerationAuth, target: ActTarget, act: 'off' | 'delete', reason?: unknown): Promise<void> {
    if (!deps.config.bindingDecisions || ownAct(auth, target)) return;
    const out = await recordDecision(deps, auth, target, { reason, effect: act === 'delete' ? 'deleted' : 'stopped', owner: target.owner });
    if (!out.ok) logger.error('moderation: an operator\'s act was made, and its decision could not be stored', { target: `${target.type}:${target.id}`, code: out.code, message: out.message });
}

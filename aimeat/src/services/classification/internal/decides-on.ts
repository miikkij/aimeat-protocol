/**
 * @file src/services/classification/internal/decides-on.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description WHAT an agent holding classification:decide decides on: content it may read. label-core.ts
 *   decidesAlone answers whether the actor holds the right at all; this file asks the item.
 *
 *   A person and their app's screen decide on whatever they may label, so nothing is read for them. An
 *   agent does not decide in two cases, and in both it keeps what it had without the right:
 *   - A memory record or a file of another identity of its owner that it may not read with owner_scope
 *     (memory:read-as-owner, owner-scope-labels.ts). A record that does not exist gets the same answer,
 *     so the answer does not tell a hidden record from an absent one.
 *   - Content classified above the clearance the owner set on this agent (clearance.ts). An agent never
 *     changes its own clearance (services/agent/clearance.ts), and lowering the label of what the
 *     clearance hides would be the same change. For the same reason an agent with a clearance does not
 *     loosen a policy, which its clearance is read from (limitedByClearance).
 * @structure undecidable() · decidesOn() · assertDecidesOn() · limitedByClearance() · clearanceRefusal()
 * @usage
 *   const decides = await decidesOn(deps, actor, target, policy, fromId);
 *   await assertDecidesOn(deps, actor, target, policy, fromId);
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (security review, item 50.5d).
 */
import type { ContentLabelTarget } from '../../../storage/interface.js';
import { READ_AS_OWNER_SCOPE } from '../../../utils/scope-coverage.js';
import { serviceAsk } from '../../permission-ask.js';
import { clearanceFor } from '../clearance.js';
import type { ClassificationPolicy } from '../defaults.js';
import { decidingLabels, effectiveLabels } from '../effective.js';
import { ClassificationError, decidesAlone, type ClassificationDeps, type LabelActor } from '../label-core.js';
import { targetId } from '../label-rows.js';
import { ownerScopeLabelView } from '../owner-scope-labels.js';

/** Why an actor that holds the right does not decide on this item, or null when it does. `ownId` is the item's own label. */
async function undecidable(
  deps: ClassificationDeps, actor: LabelActor, target: ContentLabelTarget, policy: ClassificationPolicy, ownId: string | null,
): Promise<'unreadable' | 'clearance' | null> {
  if (actor.kind !== 'ai') return null;
  if (!(await ownerScopeLabelView(deps.storage, actor).reads(target))) return 'unreadable';
  const clearance = clearanceFor(deps, actor);
  const eff = (await effectiveLabels(deps.storage, policy, [target])).get(targetId(target))?.label;
  for (const label of decidingLabels(policy, ownId, eff)) if (await clearance.refuses(label, policy)) return 'clearance';
  return null;
}

/** May this actor decide on this item alone? */
export async function decidesOn(
  deps: ClassificationDeps, actor: LabelActor, target: ContentLabelTarget, policy: ClassificationPolicy, ownId: string | null,
): Promise<boolean> {
  return decidesAlone(actor) && (await undecidable(deps, actor, target, policy, ownId)) === null;
}

/** What an agent is told about content above its clearance: who decides instead, and where the limit is changed. */
export function clearanceRefusal(what: string): ClassificationError {
  return new ClassificationError('CLEARANCE_LIMIT', 403,
    `${what} The owner does it, or raises what you may read on your agent page, or another agent of theirs that may read it and decide on classifications does it.`);
}

/** Refuse an actor that holds the right and does not decide on this item. The right itself is asked before this. */
export async function assertDecidesOn(
  deps: ClassificationDeps, actor: LabelActor, target: ContentLabelTarget, policy: ClassificationPolicy, ownId: string | null,
): Promise<void> {
  const why = await undecidable(deps, actor, target, policy, ownId);
  if (why === 'clearance') throw clearanceRefusal('This content is classified above what you may read, so you do not decide on it.');
  if (why === 'unreadable') {
    const ask = serviceAsk(actor.principal, [READ_AS_OWNER_SCOPE]);
    throw new ClassificationError('READ_AS_OWNER_REQUIRED', 403,
      `You decide only on content you may read, and this is not among it: it is private to your owner or to another of their agents, or it does not exist. ${ask?.text ?? `The owner gives you ${READ_AS_OWNER_SCOPE}, or decides on it.`}`,
      { needed: [READ_AS_OWNER_SCOPE], ...(ask?.allow_url ? { allow_url: ask.allow_url } : {}) });
  }
}

/** Did the owner limit what this agent reads? Such an agent does not loosen the policy the limit is read from. */
export async function limitedByClearance(deps: ClassificationDeps, actor: LabelActor): Promise<boolean> {
  if (actor.kind !== 'ai') return false;
  return !!(await deps.storage.getAgent(actor.principal))?.clearance;
}

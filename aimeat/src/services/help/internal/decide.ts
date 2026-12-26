/**
 * @file src/services/help/internal/decide.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who decides in a helper's place in Ask someone who knows: approves a draft, passes or
 *   refers a question, and changes what the helper's AI may do. The helper does, and so does their
 *   agent holding `help:decide`, which the owner gives on the agent's page (Jouni, 2026-12-24). An
 *   agent without it is answered with the permission ask. What the helper's AI level already lets an
 *   agent do (rules.ts agentMaySend, and passing or referring at the level `auto`) needs no such word.
 * @structure decidesForHelper(caller) · decideRefusal(deps, caller, act)
 * @usage if (!decidesForHelper(caller)) return decideRefusal(deps, caller, 'Approving a draft');
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (security review, item 50.5f).
 */
import type { CallerContext } from '../../caller-context.js';
import { HELP_DECIDE_SCOPE } from '../../../utils/scope-coverage.js';
import { noteStandingUse } from '../../ai-standing/use.js';
import { serviceAsk } from '../../permission-ask.js';
import { refuse, type HelpDeps, type HelpRefusal } from '../rules.js';

/** May this caller decide in the helper's place? A yes to an agent is a line on the owner's feed. */
export function decidesForHelper(caller: CallerContext): boolean {
  if (caller.isPerson) return true;
  if (!caller.has(HELP_DECIDE_SCOPE)) return false;
  // The owner's feed line of an act on a word given by name (services/ai-standing/use.ts).
  noteStandingUse(caller.principal, [HELP_DECIDE_SCOPE]);
  return true;
}

/** The refusal of `act`: the permission the agent lacks, and where its owner gives it. */
export function decideRefusal(deps: Pick<HelpDeps, 'config'>, caller: CallerContext, act: string): HelpRefusal {
  const ask = serviceAsk(caller.principal, [HELP_DECIDE_SCOPE], deps.config.baseUrl);
  return refuse(403, 'SCOPE_DENIED',
    `${act} needs the ${HELP_DECIDE_SCOPE} permission. ${ask?.text ?? 'The person does it on the page Ask someone who knows.'}`,
    { needed: [HELP_DECIDE_SCOPE], ...(ask?.allow_url ? { allow_url: ask.allow_url } : {}) });
}

/**
 * @file src/services/agent/node-scope-limit.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The permissions a new agent gets when the node itself writes the list (an approved
 *   proposal, the basic agents), within the most an agent may hold here (config.maxAgentScopes, the
 *   operator's setting).
 *
 *   A WORD ABOVE THE LIMIT IS LEFT OUT, NOT REFUSED. A person's page sends a fixed starting list and an
 *   app's bundled agent a declared one, so a refusal of the whole list would leave them with no agent on a
 *   node with a limit. The proposal, its page and its warning name what is left out. A wider word becomes
 *   the words of the limit it covers: "everything" is everything this node lets an agent hold, without
 *   the words no wildcard has. The places where the caller chooses the list (a sign-in, a registration,
 *   the agent's page) refuse a list above the limit as before.
 * @structure withinNodeLimit(config, words) · nodeLimitWarnings(config, words)
 * @usage
 *   const { scopes, above } = withinNodeLimit(config, asked);
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (security review portion 92, L-1): a proposal and the basic agents did not ask the limit.
 */
import type { AimeatConfig } from '../../config.js';
import { exceedsCeiling, scopeIsCovered } from '../../utils/scope-coverage.js';
import { CREW_RUNTIME_SCOPES } from '../../data/crew-runtime-scopes.js';
import type { CrewDefWarning } from '../crews/def-warnings.js';

type LimitConfig = Pick<AimeatConfig, 'maxAgentScopes'>;

/** `words` as an agent may hold them on this node, in order, and the ones above the limit. */
export function withinNodeLimit(config: LimitConfig, words: readonly string[]): { scopes: string[]; above: string[] } {
  const limit = config.maxAgentScopes;
  const above = limit ? exceedsCeiling(limit, words) : [];
  if (above.length === 0) return { scopes: [...words], above };
  const scopes: string[] = [];
  for (const w of words) {
    // The setting of "no permission at all" is one empty word (config/list-text.ts scopeCeiling).
    const allowed = above.includes(w) ? limit.filter(l => l !== '' && scopeIsCovered([w], l)) : [w];
    for (const a of allowed) if (!scopes.includes(a)) scopes.push(a);
  }
  return { scopes, above };
}

/** The warning of a proposal that needs a word above the limit; none when every word is within it. */
export function nodeLimitWarnings(config: LimitConfig, words: readonly string[]): CrewDefWarning[] {
  const above = [...new Set(withinNodeLimit(config, words).above)];
  if (above.length === 0) return [];
  const base = CREW_RUNTIME_SCOPES.filter(w => above.includes(w));
  return [{
    code: 'SCOPES_ABOVE_SERVER_LIMIT',
    message: `The person who runs this server lets an agent hold less than this proposal needs, so the proposal leaves out ${above.join(', ')}. `
      + (base.length > 0 ? `An agent that runs a crew definition does not work without ${base.join(' and ')}. ` : '')
      + 'Whoever runs the server can change the limit.',
  }];
}

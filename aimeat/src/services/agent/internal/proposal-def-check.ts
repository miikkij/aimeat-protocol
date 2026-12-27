/**
 * @file src/services/agent/internal/proposal-def-check.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A proposed agent's crew definition, checked by a connected crew runtime before the
 *   owner sees the proposal.
 *
 *   The node does not know a definition's rules: the crew runtime does (services/crews/def-store.ts).
 *   proposeAgent checked only the cheap subset (agents and tasks exist, `{{ctx.prompt}}`, the task
 *   references, the offer's signals, the browser sites), and the approval wrote the definition
 *   through crewSeedAuthored, which asks no runtime. So a definition with a tool the runtime does not
 *   have, or a malformed `record_spaces`, was approved, the agent was made, and its first run refused
 *   to load the definition (crewaimeat json_agent.py validates at load). Measured on a sandbox
 *   2026-12-20: three proposals, all approved with revision 1 written; crewaimeat's validate_crew_doc
 *   refused two of the three written definitions.
 *
 *   WHO CHECKS. Any connected agent of the owner that a crew runtime runs, the first by GAII so a
 *   retry asks the same runtime: the agent being proposed does not exist yet, and crewaimeat's
 *   `crew.validate` reads the document alone, so it can check a definition for an agent that is not
 *   there (crewaimeat crew_invoke.py, validate_crew_doc). The document checked is the one the
 *   approval writes: the proposer's definition completed with its default offer (default-offer.ts).
 *
 *   THREE OUTCOMES. The runtime finds problems: the proposal is refused with the runtime's own words,
 *   and nothing is written. The runtime finds none: the proposal records who checked it. No runtime
 *   can be asked, or the one asked does not answer: the proposal is written as before and records
 *   that its definition was not checked, so the approval page can say so; an unchecked definition is
 *   not a clean one.
 * @structure ProposalDefCheck · pickCrewValidator() · checkProposalDefinition()
 * @usage
 *   const checked = await checkProposalDefinition({ config, storage }, owner, principal, doc);
 *   if (!checked.ok) return refusal; else proposal.def_check = checked.check;
 * @version-history
 *   2026-12-20 — pickCrewValidator() on its own, so the permission count asks the same runtime
 *     (crewfive recommendation 05).
 *   2026-12-20 — Initial (crewfive recommendation 07).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage, AgentRecord } from '../../../storage/interface.js';
import { askCrew } from '../../crews/ops.js';
import { crewRuntimesFor, callerSeesComputers } from '../../crews/runtime-presence.js';
import { nodeContext } from '../../node/context.js';
import { loadOwnerAgents } from '../../owner-scope/owner-identity.js';
import { logger } from '../../../utils/logger.js';

/** What the proposal records about its definition's check. */
export type ProposalDefCheck =
  | { checked: true; by: string; at: string }
  | { checked: false; reason: 'no_runtime' | 'runtime_failed'; at: string };

type Ctx = { config: AimeatConfig; storage: Storage };

/**
 * The connected agent of `owner` that a crew runtime runs, the first by GAII, so a retry and the
 * permission count (proposal-scope-check.ts) ask the same runtime. Undefined when there is none.
 */
export async function pickCrewValidator(ctx: Ctx, owner: string): Promise<AgentRecord | undefined> {
  const tunnel = nodeContext().tunnel;
  const runtimeOf = await crewRuntimesFor(ctx, owner);
  return (await loadOwnerAgents(ctx.storage, owner))
    .filter(a => !!tunnel?.isConnected(a.gaii) && runtimeOf(a).present)
    .sort((x, y) => x.gaii.localeCompare(y.gaii))[0];
}

/**
 * Ask a connected crew runtime of `owner` whether `doc` can run. `ok: false` carries the runtime's
 * problems in its own words and who found them; `ok: true` carries what the proposal records.
 * `chosen` is the runtime pickCrewValidator already chose (null: none), so the caller asks it once.
 */
export async function checkProposalDefinition(
  ctx: Ctx, owner: string, principal: { sub: string; roles: readonly string[] }, doc: Record<string, unknown>,
  chosen?: AgentRecord | null,
): Promise<{ ok: true; check: ProposalDefCheck } | { ok: false; errors: string[]; by: string; byName: string }> {
  const at = new Date().toISOString();
  const validator = chosen === undefined ? await pickCrewValidator(ctx, owner) : (chosen ?? undefined);
  if (!validator) return { ok: true, check: { checked: false, reason: 'no_runtime', at } };

  const asked = await askCrew(
    ctx, validator, 'crew.validate', { doc }, principal.sub,
    ctx.config.connectTunnelRequestTimeoutMs, callerSeesComputers(principal.roles),
  );
  const result = asked.ok && asked.result && typeof asked.result === 'object' ? asked.result as { errors?: unknown } : null;
  if (!result || !Array.isArray(result.errors)) {
    // The runtime went away between the choice and the answer, timed out, or answered in a shape this
    // node does not read: the proposal is still written, marked unchecked, as with no runtime at all.
    logger.warn('Agent proposal: the crew runtime did not check the definition', {
      event: 'agent_v2.proposal_def_unchecked', owner, validator: validator.gaii,
      reason: asked.ok ? 'unreadable verdict' : asked.code,
    });
    return { ok: true, check: { checked: false, reason: 'runtime_failed', at } };
  }
  const errors = result.errors.filter((e): e is string => typeof e === 'string');
  if (errors.length > 0) return { ok: false, errors, by: validator.gaii, byName: validator.displayName ?? validator.name };
  return { ok: true, check: { checked: true, by: validator.gaii, at } };
}

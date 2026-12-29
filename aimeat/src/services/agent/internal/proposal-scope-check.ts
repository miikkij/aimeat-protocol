/**
 * @file src/services/agent/internal/proposal-scope-check.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A proposed agent's permissions, as the connected crew runtime counts them for its
 *   definition, before the owner sees the proposal.
 *
 *   The node knew one list for every crew agent (data/crew-runtime-scopes.ts) and nothing about what a
 *   definition's tools call, so an agent whose definition named `dm` and `schedule` was approved with
 *   memory:read, memory:write and ai:use: it could not read its inbox or make its schedule. Measured on a
 *   local node 2026-12-20; crewaimeat named messages:read, messages:send, workflow:read and task:write for
 *   the same definition. The runtime answers `crew.menu` with every tool's words (crewaimeat 57bc663:
 *   `tools[].scopes`, `selector_tools`, `field_scopes`, beside `required_scopes`), so the node adds a
 *   definition up from the runtime's own table instead of keeping a copy.
 *
 *   WHO IS ASKED. The runtime that checks the definition (proposal-def-check.ts pickCrewValidator), so one
 *   runtime answers both questions about one proposal.
 *
 *   TWO KINDS OF WORD. The words every crew agent needs to start (RUNTIME_OWN: CREW_RUNTIME_SCOPES and
 *   ai:use) are added after the proposer's ceiling when `required_scopes` names them. That list is the
 *   node's and not the answer's, because any agent of the owner can connect as a crew runtime: another
 *   word of `required_scopes` is handled as a tool's word, and a crew runtime that needs one more gets it
 *   added to RUNTIME_OWN. A tool's or a field's words are the job's: a proposer that is an agent cannot
 *   give more than it holds, so they are capped at the proposer and the words left out are named for the
 *   owner (the same rule as the ceiling in proposeAgent and bundledAgentScopes). An owner session has no
 *   ceiling. The most an agent may hold on this node (node-scope-limit.ts) holds for both kinds.
 *
 *   THREE OUTCOMES. The runtime answers with every tool's words: the proposal records what was added and
 *   what was left out. No runtime can be asked, the one asked does not answer, or it answers without tool
 *   words (a crewaimeat older than 57bc663): the proposal keeps the node's fallback list and records that
 *   no runtime counted it, so the approval page says so.
 * @structure ProposalScopeCheck · definitionScopes() · checkProposalScopes() · scopeCheckWarnings() · mergeCounted()
 * @usage
 *   const counted = await checkProposalScopes(ctx, validator, principal, doc);
 *   if (counted.check.checked) scopes = mergeCounted(scopes, counted, principal);
 * @version-history
 *   2026-12-29 — Only the node's own list of runtime words is added past the proposer's ceiling; every
 *     other word a runtime says it needs is a tool's word. The node's limit for agents holds for the
 *     counted words (security review portion 92, L-1).
 *   2026-12-20 — Initial (crewfive recommendation 05).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage, AgentRecord } from '../../../storage/interface.js';
import { askCrew } from '../../crews/ops.js';
import { callerSeesComputers } from '../../crews/runtime-presence.js';
import { uncoveredScopes } from '../../../utils/scope-coverage.js';
import type { CrewDefWarning } from '../../crews/def-warnings.js';
import { logger } from '../../../utils/logger.js';
import { CREW_RUNTIME_SCOPES } from '../../../data/crew-runtime-scopes.js';
import { withinNodeLimit } from '../node-scope-limit.js';

/** The words a crew runtime may add for itself, whatever the proposer holds; crewaimeat names these three. */
const RUNTIME_OWN: readonly string[] = [...CREW_RUNTIME_SCOPES, 'ai:use'];

/** What the proposal records about how its permissions were counted. */
export type ProposalScopeCheck =
  | { checked: true; by: string; at: string; added: string[]; runtime_added: string[]; left_out: string[] }
  | { checked: false; reason: 'no_runtime' | 'runtime_failed' | 'old_runtime'; at: string };

type Ctx = { config: AimeatConfig; storage: Storage };

/** The part of a `crew.menu` answer this module reads. */
interface MenuRow { id?: unknown; scopes?: unknown }
interface CrewMenuScopes {
  required_scopes?: unknown;
  tools?: unknown;
  selector_tools?: unknown;
  field_scopes?: unknown;
}

const words = (v: unknown): string[] | null =>
  Array.isArray(v) && v.every(w => typeof w === 'string') ? v as string[] : null;

/**
 * The words a definition needs, from one `crew.menu` answer: `runtime` is the runtime's own list
 * (`required_scopes`), `job` every tool's and set field's words, each once. Null when the answer carries
 * no tool words, or a tool the definition names has no row: then the runtime did not count this
 * definition, and an empty list must not read as "needs nothing".
 */
export function definitionScopes(menu: CrewMenuScopes, doc: Record<string, unknown>): { runtime: string[]; job: string[] } | null {
  const runtime = words(menu.required_scopes);
  if (!runtime || !Array.isArray(menu.tools)) return null;
  const rows = new Map<string, string[]>();
  for (const r of menu.tools as MenuRow[]) {
    const w = words(r?.scopes);
    if (typeof r?.id === 'string' && w) rows.set(r.id, w);
  }
  if (rows.size === 0) return null; // a runtime older than per-tool words
  const selectors = (menu.selector_tools && typeof menu.selector_tools === 'object') ? menu.selector_tools as Record<string, { scopes?: unknown }> : {};
  const fields = (menu.field_scopes && typeof menu.field_scopes === 'object') ? menu.field_scopes as Record<string, { scopes?: unknown }> : {};

  const job: string[] = [];
  const add = (w: readonly string[]) => { for (const s of w) if (!job.includes(s)) job.push(s); };
  const agents = Array.isArray(doc.agents) ? doc.agents as Array<{ tools?: unknown }> : [];
  for (const a of agents) {
    for (const t of Array.isArray(a?.tools) ? a.tools : []) {
      if (typeof t !== 'string') continue;
      const own = rows.get(t) ?? words(selectors[t.split(':', 1)[0] ?? '']?.scopes);
      if (!own) return null; // a tool the runtime has no row for: not counted
      add(own);
    }
  }
  for (const [field, row] of Object.entries(fields)) {
    const set = doc[field];
    if (set === undefined || set === null || (Array.isArray(set) && set.length === 0)) continue;
    const w = words(row?.scopes);
    if (w) add(w);
  }
  return { runtime: [...runtime], job };
}

/**
 * Ask `validator`'s crew runtime for its menu and count `doc`'s words. `runtime` and `job` are empty when
 * the check did not happen; `check` says why.
 */
export async function checkProposalScopes(
  ctx: Ctx, validator: AgentRecord | undefined, principal: { sub: string; roles: readonly string[] }, doc: Record<string, unknown>,
): Promise<{ check: ProposalScopeCheck; runtime: string[]; job: string[] }> {
  const at = new Date().toISOString();
  if (!validator) return { check: { checked: false, reason: 'no_runtime', at }, runtime: [], job: [] };
  const asked = await askCrew(
    ctx, validator, 'crew.menu', {}, principal.sub,
    ctx.config.connectTunnelRequestTimeoutMs, callerSeesComputers(principal.roles),
  );
  if (!asked.ok || !asked.result || typeof asked.result !== 'object') {
    logger.warn('Agent proposal: the crew runtime did not count the permissions', {
      event: 'agent_v2.proposal_scopes_uncounted', validator: validator.gaii, reason: asked.ok ? 'unreadable menu' : asked.code,
    });
    return { check: { checked: false, reason: 'runtime_failed', at }, runtime: [], job: [] };
  }
  const counted = definitionScopes(asked.result as CrewMenuScopes, doc);
  if (!counted) return { check: { checked: false, reason: 'old_runtime', at }, runtime: [], job: [] };
  return { check: { checked: true, by: validator.gaii, at, added: [], runtime_added: [], left_out: [] }, ...counted };
}

/**
 * The warning for a proposal whose permissions no crew runtime counted (SCOPES_NOT_COUNTED: `scopes` is
 * the node's fallback), or whose tools need words the proposer could not give (SCOPES_LEFT_OUT). The
 * proposer learns it in the answer, and the owner on the proposal's page before approving. A word
 * above the node's limit for agents has a warning of its own (node-scope-limit.ts nodeLimitWarnings).
 */
export function scopeCheckWarnings(check: ProposalScopeCheck | null, config: Pick<AimeatConfig, 'maxAgentScopes'>): CrewDefWarning[] {
  if (!check) return [];
  if (!check.checked) {
    return [{
      code: 'SCOPES_NOT_COUNTED',
      message: (check.reason === 'old_runtime'
        ? 'The crew runtime asked is older than the one that names each tool\'s permissions, so nothing counted what this definition\'s tools need.'
        : check.reason === 'runtime_failed'
          ? 'The computer asked to count this definition\'s permissions did not answer.'
          : 'No computer that runs crew definitions was connected, so nothing counted what this definition\'s tools need.')
        + ' The agent gets only the permissions every crew agent needs, and the owner sees that before approving. Propose the same agent again once an up-to-date crewaimeat runs on one of the owner\'s computers, and the waiting proposal is counted then.',
    }];
  }
  const above = withinNodeLimit(config, check.left_out).above;
  const left = check.left_out.filter(w => !above.includes(w));
  if (left.length === 0) return [];
  return [{
    code: 'SCOPES_LEFT_OUT',
    message: `The definition's tools need ${left.join(', ')}, which the proposer does not hold, so the proposal leaves them out. The owner can give them on the agent's page after approving it.`,
  }];
}

/**
 * `scopes` with the counted words in: the runtime's (RUNTIME_OWN) after the ceiling, every other word
 * within it, and none above the node's limit for agents. Fills the check's `runtime_added` and `added`
 * (the runtime's and the tools' words the list did not have) and `left_out` (words beyond an agent
 * proposer or above the limit). A screen that showed the proposer's own list reads
 * `added` to know what its owner has not seen yet.
 */
export function mergeCounted(
  scopes: readonly string[],
  counted: { check: ProposalScopeCheck; runtime: string[]; job: string[] },
  proposer: { scopes: readonly string[] } | null,
  config: Pick<AimeatConfig, 'maxAgentScopes'> = { maxAgentScopes: ['*'] },
): { scopes: string[]; check: ProposalScopeCheck } {
  if (!counted.check.checked) return { scopes: [...scopes], check: counted.check };
  const own = counted.runtime.filter(s => RUNTIME_OWN.includes(s));
  const job = [...new Set([...counted.runtime.filter(s => !own.includes(s)), ...counted.job])];
  const above = withinNodeLimit(config, [...new Set([...own, ...job])]).above;
  const out = [...scopes];
  const runtimeAdded: string[] = [];
  const added: string[] = [];
  for (const s of own) if (!above.includes(s) && !out.includes(s)) { out.push(s); runtimeAdded.push(s); }
  const left = [...new Set([...(proposer ? uncoveredScopes(proposer.scopes, job) : []), ...above])];
  for (const s of job) if (!left.includes(s) && !out.includes(s)) { out.push(s); added.push(s); }
  return {
    scopes: out,
    check: { ...counted.check, added, runtime_added: runtimeAdded, left_out: left.filter(w => !out.includes(w)) },
  };
}

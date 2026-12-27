/**
 * @file src/services/owner/internal/erasure-agent-records.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The account erasure's step for what the node's own records say about the erased person's
 *   agents. These records belong to the node (`system@<node>`, `security-system@<node>`), so no deletion by
 *   owner reaches them, and an agent's address in them holds the person's account name:
 *     - what an earlier removal could not clear (services/agent/clear-removed-agent-grants-once.ts): the
 *       steps left run now, because after the erasure nobody would know of them, and the entry goes
 *     - the store place's default, which an agent gets once (services/agent/place-agent-scopes.ts)
 *     - the stops of all agents (services/agent/stop-state.ts): the person's own stop and their agents in
 *       the node's list go; a stop of the node or of a shared place that the person made holds, and
 *       names the pseudonym
 * @structure forgetAgentsInNodeRecords(deps, name, pseudonym)
 * @usage const n = await forgetAgentsInNodeRecords({ storage, config }, name, pseudonym);   // services/owner/erasure.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 31, round 10).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { clearLeftOfAccount } from '../../agent/clear-removed-agent-grants-once.js';
import type { ReachStop, StopState } from '../../agent-record/stop-rules.js';
import { changeStopState, loadStopState } from '../../agent/stop-state.js';
import { forgetPlaceDefaults } from '../../agent/place-agent-scopes.js';

/** Answers how many of the records named the person or an agent of theirs. Throws when one could not be cleared. */
export async function forgetAgentsInNodeRecords(
  deps: { storage: Storage; config: AimeatConfig }, name: string, pseudonym: string,
): Promise<number> {
  const { storage, config } = deps;
  const ghii = `${name}@${config.nodeId}`;
  const theirs = (id: string) => id === name || id === ghii || id.endsWith(`#${ghii}`);
  let n = 0;
  if (await clearLeftOfAccount(storage, config, ghii)) n++;
  if (await forgetPlaceDefaults(storage, config, theirs)) n++;

  const without = (cur: StopState): StopState => {
    const signed = <T extends ReachStop>(stop: T): T => (theirs(stop.by) ? { ...stop, by: pseudonym } : stop);
    return {
      node: cur.node ? { ...signed(cur.node), except: cur.node.except.filter(g => !theirs(g)) } : null,
      places: Object.fromEntries(Object.entries(cur.places).map(([id, stop]) => [id, signed(stop)])),
      owners: Object.fromEntries(Object.entries(cur.owners).filter(([owner]) => owner !== name)),
    };
  };
  const stops = await loadStopState(deps);
  if (JSON.stringify(without(stops)) !== JSON.stringify({ node: stops.node, places: stops.places, owners: stops.owners })) {
    await changeStopState(deps, without);
    n++;
  }
  return n;
}

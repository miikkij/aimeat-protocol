/**
 * @file src/services/value/internal/goal-results.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The kept state of the records a goal's works delivered, for the person whose goal it is.
 *   A work names its result by key (`deliverableKey`), and the name is the agent's own word: it can name
 *   a workspace the goal's owner may not read. The state of a record (that it is there, when it was
 *   made, whether others opened or changed it) is given only when:
 *     - the owner's own AI made it: those counts are already in the owner's report, or
 *     - it is in the namespace of the owner or of one of their agents, or
 *     - it is a workspace record and the owner may read the workspace, by the gate the workspace's
 *       records read asks (services/access-guard.ts canReadWorkspaceRecords); for a key of an organism
 *       outside every workspace, when the owner is an active member.
 *   A record that is left out answers as one that is gone, so the report does not say which it was.
 * @structure goalResultStates(deps, ownerGhii, records)
 * @usage const states = await goalResultStates({ storage, config }, ownerGhii, pairs);
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial.
 */
import type { Storage } from '../../../storage/interface.js';
import type { ValueKeyRow } from '../../../storage/types/value.js';
import type { AimeatConfig } from '../../../config.js';
import { canReadWorkspaceRecords } from '../../access-guard.js';
import { localAccountName, ownerGhiiOf } from '../../../utils/gaii.js';

const ORGANISM_KEY = /^organism\.([^.]+)\.(?:w\.([^.]+)\.)?/;

/**
 * The states of `records` (valueRecordOf pairs) that `ownerGhii` may know of. Without a `config` no
 * workspace gate can be asked, so of the workspace records only those the owner's own AI made remain.
 */
export async function goalResultStates(
  deps: { storage: Storage; config?: AimeatConfig }, ownerGhii: string, records: Array<{ ownerGaii: string; key: string }>,
): Promise<ValueKeyRow[]> {
  if (records.length === 0) return [];
  const { storage, config } = deps;
  const states = await storage.getValueKeys(records);
  const asked = new Map<string, Promise<boolean>>();
  const mayRead = (key: string): Promise<boolean> => {
    const m = ORGANISM_KEY.exec(key);
    if (!m || !config) return Promise.resolve(false);
    let answer = asked.get(m[0]);
    if (!answer) { answer = readsPlace(storage, config, ownerGhii, m[1], m[2]); asked.set(m[0], answer); }
    return answer;
  };
  // An empty namespace is a workspace record's (signal-buffer.ts valueRecordOf). Any other record is in
  // the namespace of the agent that delivered it, and a goal's agents are the owner's own.
  const own = (principal: string): boolean => ownerGhiiOf(principal) === ownerGhii;
  const known = await Promise.all(states.map(s => own(s.producer) || (s.ownerGaii === '' ? mayRead(s.key) : own(s.ownerGaii))));
  return states.filter((_, i) => known[i]);
}

async function readsPlace(storage: Storage, config: AimeatConfig, ownerGhii: string, organismId: string, ws: string | undefined): Promise<boolean> {
  const organism = await storage.getOrganism(organismId);
  if (!organism) return false;
  const name = localAccountName(ownerGhii);
  if (ws) return canReadWorkspaceRecords(storage, config, organism, name, name, ownerGhii, ws);
  return (await storage.getMembership(organismId, name))?.status === 'active';
}

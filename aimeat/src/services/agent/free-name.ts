/**
 * @file src/services/agent/free-name.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Is the name of a removed agent free for a new one? A GAII is rebuilt from the name, so what is
 *   still to clear of the removed agent would be the new one's: its roles, its keys, its place in a group.
 *   The name is free when no entry of the list of removals (services/agent/removal-entries.ts) stands for it.
 *
 *   EVERY CODE PATH THAT MAKES AN AGENT ASKS HERE FIRST, after it read that no agent has the name and before
 *   it writes anything (test/unit/agent-removal-entry.test.ts lists the files). In that order no removal can
 *   come between: the entry is written before the record goes. The steps still open run then and there. When
 *   one fails again, the answer depends on what it clears (services/agent-record/clearing.ts REMOVAL_STEPS): the
 *   agent is made when no open step gives it anything, and otherwise the caller hears that the name is
 *   not ready and to try again in a moment. Another name is free all the time.
 *
 *   Two forms, one rule: removedNameRefusal answers the refusal for a caller that has an answer to give, and
 *   holdNameFree throws it as NameNotReadyError for one that answers with the agent.
 * @structure NameRefusal · removedNameRefusal(deps, gaii) · NameNotReadyError · holdNameFree(deps, gaii)
 * @usage
 *   const refused = await removedNameRefusal({ storage, config }, gaii);
 *   if (refused) return res.status(refused.status).json(error(config.nodeId, refused.code, refused.message));
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial, in place of finish-removal.ts (security review portion 31, round 11).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { REMOVAL_STEPS, type RemovalStep } from '../agent-record/clearing.js';
import { agentNamed, readRemovalEntries, runRemoval } from './removal-entries.js';
import { logger } from '../../utils/logger.js';

export interface NameRefusal { ok: false; status: 503; code: 'RETRY'; message: string }

/** Null when a new agent may have the name `gaii`; otherwise why not yet. Finishes the removal that holds it. */
export async function removedNameRefusal(deps: { storage: Storage; config: AimeatConfig }, gaii: string): Promise<NameRefusal | null> {
  const { storage, config } = deps;
  const entries = (await readRemovalEntries(storage, config.nodeId)).filter(e => e.gaii === gaii);
  // An agent has the name: nobody is about to make one, or the store refuses the second.
  if (!entries.length || await storage.getAgent(gaii)) return null;
  const open = new Set<RemovalStep>();
  for (const entry of entries) for (const step of await runRemoval(deps, entry)) open.add(step);
  const holding = [...open].filter(step => REMOVAL_STEPS[step] === 'grants');
  if (!holding.length) return null;
  logger.warn('A new agent was not made: what a removed agent of the name had is not all cleared', { gaii, steps: holding });
  return {
    ok: false, status: 503, code: 'RETRY',
    message: `An agent named "${agentNamed(gaii).name}" was removed, and the server could not yet clear everything it had been given. Nothing was changed. Try again in a moment, or use another name.`,
  };
}

/** The refusal of removedNameRefusal, thrown. */
export class NameNotReadyError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(refusal: NameRefusal) {
    super(refusal.message);
    this.name = 'NameNotReadyError';
    this.status = refusal.status;
    this.code = refusal.code;
  }
}

/** Throws NameNotReadyError when a new agent may not have the name `gaii` yet. */
export async function holdNameFree(deps: { storage: Storage; config: AimeatConfig }, gaii: string): Promise<void> {
  const refused = await removedNameRefusal(deps, gaii);
  if (refused) throw new NameNotReadyError(refused);
}

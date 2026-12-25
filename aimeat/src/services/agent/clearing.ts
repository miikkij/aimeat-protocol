/**
 * @file src/services/agent/clearing.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The steps that clear what a removed agent had by name, and one run of a step
 *   (forget-agent-grants.ts and the modules it calls).
 *
 *   The agent's record is gone when the steps run (services/agents/remove-agent.ts). The steps still open
 *   stand in an entry of the node's list of removals (removal-entries.ts), and a run that stopped is
 *   finished from there: by the next start of the node, or by the next agent of the name
 *   (services/agents/free-name.ts). So a step runs again on what is left: only the open steps run (`only`),
 *   what was written after the removal stays wherever the record tells its time (`before`), and each step
 *   first asks `still`, because another run may have finished the entry, and the name may be a new agent's.
 *
 *   REMOVAL_STEPS IS THE LIST. A step says here whether what it clears GIVES the next agent of the name
 *   something: a right, a key, money, a role, a setting the owner made for the removed one, or work. While
 *   such a step is open, no new agent of the name is made. A step that clears a record of the past, or
 *   something that only takes away, does not hold the name. A new step does not compile without the answer.
 * @structure REMOVAL_STEPS · RemovalStep · ALL_REMOVAL_STEPS · ClearingScope · RemovalOvertaken ·
 *   clearStep(scope, left, what, run, note) · deleteFrom(storage, ownerGaii, key, before)
 * @usage await clearStep(scope, left, 'goals', () => forgetAgentInGoals(deps, ownerGhii, agent), { agent: gaii });
 * @version-history
 *   2026-12-25 — The step 'waiting posts' (security review portion 55, change-prover).
 *   2026-12-23 — The step 'decision runs' (security review portion 42, F-b9de6a9a78).
 *   2026-12-23 — The step 'content facts' (security review portion 41, F-f7fd1ba68d).
 *   2026-12-23 — The step 'message marks' (security review portion 41).
 *   v2.0.0 — 2026-12-22 — REMOVAL_STEPS names every step and whether it holds the name; `done` tells which
 *     step finished. The agent's record is gone during the clearing (security review portion 31, round 11).
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 31, round 10).
 */
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';

/** Every step, with what its records give an agent of the name: `grants` holds the name while it is open. */
export const REMOVAL_STEPS = {
  // What the agent has running (stop-removed-agent.ts).
  sessions: 'nothing',             // a session row holds a token of the removed agent, which no later agent has
  'delivery targets': 'grants',    // an address the removed agent chose gets a sibling's messages
  schedules: 'grants',             // work, on the owner's schedule for the removed agent
  notices: 'grants',               // a button in the bell that allows the agent something
  'connection rows': 'nothing',    // the list of connected tools names the agent
  // Its own audit records (refusals.ts).
  refusals: 'nothing',             // what it was refused
  'scope request': 'nothing',      // what it asked for when it was approved
  // The owner's AI settings (forget-ai-settings.ts).
  'ai keys': 'grants',
  'openrouter key': 'grants',
  'decide key': 'grants',
  'ai routing': 'grants',
  'crew model': 'grants',
  'ai quota': 'grants',
  'model policy': 'grants',
  'decision provider': 'grants',
  'decision gate': 'grants',
  'generation rules': 'grants',
  // The owner's other records (forget-owner-records.ts).
  'skill links': 'grants',
  workplace: 'grants',
  'purchase limit': 'grants',
  'scope use': 'nothing',          // which permissions it was seen using
  'tool limit notice': 'nothing',  // which notice its owner got: left behind, the next agent's first is not sent
  'message marks': 'nothing',      // the content risk marks of messages it was sent, which went with it
  'content facts': 'grants',       // what the node read from its files and records: an agent of the name reads it as its own
  'decision runs': 'grants',       // an agent of the name reads, resumes and stops the runs that carry it
  // What names it inside a record (forget-agent-grants.ts).
  'company pages': 'grants',
  'living documents': 'grants',
  'allow always': 'grants',
  goals: 'grants',
  'goal spending asks': 'grants',
  'crew model asks': 'grants',
  'workflow steps': 'grants',
  'service roles': 'grants',
  'ai functions': 'grants',
  'place default': 'nothing',      // "got the default already": left behind, the next agent gets less
  connectors: 'grants',
  'stop lists': 'grants',
  engagements: 'grants',
  'group conversations': 'grants',
  'automation recipes': 'grants',
  proposals: 'grants',
  'waiting posts': 'grants',       // a post it made would go out as one of the next agent of the name
  'mcp grants': 'grants',          // a limit set for the removed agent, and the servers it was given
} as const satisfies Record<string, 'grants' | 'nothing'>;

export type RemovalStep = keyof typeof REMOVAL_STEPS;
export const ALL_REMOVAL_STEPS = Object.keys(REMOVAL_STEPS) as RemovalStep[];

export interface ClearingScope {
  /** Asked before each step; throws RemovalOvertaken when this run may touch nothing more under the name. */
  still?: () => Promise<void>;
  /** The steps to run. All of them when left out. */
  only?: readonly RemovalStep[];
  /** When the agent was removed. What a record says was written later stays. */
  before?: string;
  /** Told of each step that finished, with what it answered. */
  done?: (what: RemovalStep, answer: unknown) => Promise<void>;
}

/** Another run finished this removal, or a new agent has the name. Nothing under it may be touched any more. */
export class RemovalOvertaken extends Error {
  constructor(gaii: string) {
    super(`the removal of the agent ${gaii} was finished by another call meanwhile`);
    this.name = 'RemovalOvertaken';
  }
}

/** Run one step when it is in scope. A step that fails is noted in `left` and does not keep the others. */
export async function clearStep(
  scope: ClearingScope, left: RemovalStep[], what: RemovalStep, run: () => Promise<unknown>, note: Record<string, unknown>,
): Promise<void> {
  if (scope.only && !scope.only.includes(what)) return;
  let answer: unknown;
  try {
    await scope.still?.();
    answer = await run();
  } catch (err) {
    if (err instanceof RemovalOvertaken) throw err;
    left.push(what);
    logger.warn('deleteAgent: a record that names the agent was not cleared', { what, ...note, error: String(err) });
    return;
  }
  await scope.done?.(what, answer);
}

/** Delete the record `key`, unless it was written after `before`. */
export async function deleteFrom(storage: Storage, ownerGaii: string, key: string, before?: string): Promise<void> {
  if (before !== undefined && ((await storage.getMemory(ownerGaii, key))?.updatedAt ?? '') > before) return;
  await storage.deleteMemory(ownerGaii, key);
}

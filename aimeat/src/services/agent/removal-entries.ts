/**
 * @file src/services/agent/removal-entries.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The removals of agents that are not finished: one record in the node's own namespace,
 *   `agents.removed.left-behind` = `{ agents: [{ id, gaii, createdAt, at, steps }] }`.
 *
 *   AN AGENT'S RECORD SAYS NOTHING ABOUT ITS REMOVAL. It stands and the agent has all it had, or it is
 *   gone. What is still to clear stands here, so no reader of agents has to know of a third state:
 *     1. remove-agent.ts writes an entry for this exact agent (its GAII and when it was made), every step open
 *     2. it deletes the record of that agent. When that fails, the entry goes and nothing has changed
 *     3. the steps of clearing.ts run; each finished one comes off the entry, and the entry goes last
 *
 *   WHO FINISHES ONE THAT STOPPED. The next start of the node (clear-removed-agent-grants-once.ts), the next
 *   agent of the name (services/agent/free-name.ts), or the erasure of the account. An entry whose agent has
 *   a record is of a removal that ended before its delete, or was followed by a new agent: nothing is
 *   cleared for it. A run asks before each step whether its entry still stands and the name still has no
 *   agent, so the slower one of two stops.
 *
 *   AN ENTRY WITHOUT createdAt is of an agent removed before it was written: what the start step found
 *   (noteLeftBehind).
 * @structure RemovalEntry · readRemovalEntries · openRemoval · confirmRemoval · dropRemovals · noteLeftBehind ·
 *   runRemoval(deps, entry, opts) · agentNamed(gaii)
 * @usage
 *   const entry = await openRemoval(storage, nodeId, agent);
 *   if (await storage.deleteAgent(agent.gaii, agent.createdAt)) await runRemoval(deps, await confirmRemoval(storage, nodeId, entry));
 *   else await dropRemovals(storage, nodeId, [entry]);
 * @version-history
 *   v1.0.1 — 2026-12-22 — noteLeftBehind leaves the entry of a removal that is running as it is (security
 *     review portion 31, round 12).
 *   v1.0.0 — 2026-12-22 — Initial; the list and noteLeftBehind stood in clear-removed-agent-grants-once.ts
 *     (security review portion 31, round 11).
 */
import { randomInt, randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { AgentRecord, Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { UNCHANGED, updateRecord } from '../record-cas.js';
import { ALL_REMOVAL_STEPS, RemovalOvertaken, REMOVAL_STEPS, type RemovalStep } from '../agent-record/clearing.js';
import { forgetRemovedAgent } from './internal/forget-agent-grants.js';

const ENTRIES_KEY = 'agents.removed.left-behind';

export interface RemovalEntry {
  id: string;
  gaii: string;
  /** When the removed agent was made: which agent of the name this is. */
  createdAt?: string;
  /** When it was removed. */
  at: string;
  /** The steps still open. */
  steps: RemovalStep[];
}

const isStep = (s: string): s is RemovalStep => Object.hasOwn(REMOVAL_STEPS, s);

function parseEntries(v: unknown): RemovalEntry[] {
  const agents = (v as { agents?: unknown } | null | undefined)?.agents;
  return (Array.isArray(agents) ? agents as Partial<Omit<RemovalEntry, 'steps'> & { steps: unknown[] }>[] : []).flatMap(a => {
    if (typeof a?.gaii !== 'string' || typeof a.at !== 'string' || !Array.isArray(a.steps)) return [];
    // A step this version does not know may be any of them: all run again.
    const steps = a.steps.every((s): s is RemovalStep => typeof s === 'string' && isStep(s)) ? a.steps : ALL_REMOVAL_STEPS;
    return [{
      id: typeof a.id === 'string' ? a.id : `${a.gaii}|${a.at}`, gaii: a.gaii, at: a.at, steps: [...steps],
      ...(typeof a.createdAt === 'string' ? { createdAt: a.createdAt } : {}),
    }];
  });
}

export const readRemovalEntries = async (storage: Storage, nodeId: string): Promise<RemovalEntry[]> =>
  parseEntries((await storage.getMemory(`system@${nodeId}`, ENTRIES_KEY))?.value);

/** How many times a change of the list is tried: many removals at once write the one record. */
const WRITE_TRIES = 6;

async function changeEntries(storage: Storage, nodeId: string, change: (cur: RemovalEntry[]) => RemovalEntry[] | typeof UNCHANGED): Promise<void> {
  for (let tried = 1; ; tried++) {
    try {
      await updateRecord<{ agents: RemovalEntry[] }>(storage, `system@${nodeId}`, ENTRIES_KEY, v => ({ agents: parseEntries(v) }), cur => {
        const next = change(cur.agents);
        return next === UNCHANGED ? UNCHANGED : { agents: next };
      }, { tag: 'agent-removed' });
      return;
    } catch (err) {
      if (tried >= WRITE_TRIES) throw err;
      await new Promise<void>(done => { setTimeout(done, randomInt(5, 40 * tried)); });
    }
  }
}

/**
 * Write the entry of a removal that is about to delete this agent, every step open. What an earlier removal
 * of the name had left is part of it. A second removal of the same agent has an entry of its own.
 */
export async function openRemoval(storage: Storage, nodeId: string, agent: Pick<AgentRecord, 'gaii' | 'createdAt'>): Promise<RemovalEntry> {
  const entry: RemovalEntry = { id: randomUUID(), gaii: agent.gaii, createdAt: agent.createdAt, at: new Date().toISOString(), steps: [...ALL_REMOVAL_STEPS] };
  await changeEntries(storage, nodeId, cur => [...cur.filter(e => e.gaii !== agent.gaii || e.createdAt === agent.createdAt), entry]);
  return entry;
}

/**
 * The record of the agent is deleted: the time of the removal is now. The entry gets a new id, and is put back
 * when it is gone: a start of another process that read the agent while its record stood drops the entry it
 * read (clear-removed-agent-grants-once.ts), before this write or after it.
 */
export async function confirmRemoval(storage: Storage, nodeId: string, entry: RemovalEntry): Promise<RemovalEntry> {
  const now = { ...entry, id: randomUUID(), at: new Date().toISOString() };
  await changeEntries(storage, nodeId, cur => [...cur.filter(e => e.id !== entry.id), now]);
  return now;
}

/** Take these entries off the list. */
export async function dropRemovals(storage: Storage, nodeId: string, entries: readonly RemovalEntry[]): Promise<void> {
  if (!entries.length) return;
  await changeEntries(storage, nodeId, cur => {
    const kept = cur.filter(e => !entries.some(d => d.id === e.id));
    return kept.length === cur.length ? UNCHANGED : kept;
  });
}

/** These steps are still open for an agent that was removed at `at`. Another entry of the name stays: a removal
 *  that runs in another process has more steps open than these. */
export async function noteLeftBehind(storage: Storage, nodeId: string, gaii: string, at: string, steps: readonly RemovalStep[]): Promise<void> {
  await changeEntries(storage, nodeId, cur => [...cur, { id: randomUUID(), gaii, at, steps: [...steps] }]);
}

/** The entry has these steps left; with none, it goes. */
const settle = (storage: Storage, nodeId: string, id: string, left: (e: RemovalEntry) => RemovalStep[]): Promise<void> =>
  changeEntries(storage, nodeId, cur => {
    const entry = cur.find(e => e.id === id);
    if (!entry) return UNCHANGED;
    const steps = left(entry);
    if (steps.length === entry.steps.length) return UNCHANGED;
    return cur.flatMap(e => (e.id !== id ? [e] : steps.length ? [{ ...e, steps }] : []));
  });

export const agentNamed = (gaii: string): Pick<AgentRecord, 'name' | 'gaii'> => ({ name: gaii.slice(0, gaii.indexOf('#')), gaii });

/**
 * Run the steps the entry still has. Each finished one comes off it, and the entry goes last. Answers the
 * steps that failed: they stay on the entry. Stops, and answers none, when another run finished the entry or
 * the name has an agent again. `inErasure`: the account goes with all its agents, so theirs is not asked.
 */
export async function runRemoval(
  deps: { storage: Storage; config: AimeatConfig }, entry: RemovalEntry,
  opts: { onStep?: (what: RemovalStep, answer: unknown) => void; inErasure?: boolean } = {},
): Promise<RemovalStep[]> {
  const { storage, config: { nodeId } } = deps;
  const still = async () => {
    if (!(await readRemovalEntries(storage, nodeId)).some(e => e.id === entry.id)) throw new RemovalOvertaken(entry.gaii);
    if (!opts.inErasure && await storage.getAgent(entry.gaii)) throw new RemovalOvertaken(entry.gaii);
  };
  try {
    const missed = await forgetRemovedAgent(deps, agentNamed(entry.gaii), {
      only: entry.steps, before: entry.at, still,
      done: async (what, answer) => {
        opts.onStep?.(what, answer);
        // A step that stays on the entry by this runs once more, and finds nothing.
        await settle(storage, nodeId, entry.id, e => e.steps.filter(s => s !== what))
          .catch(err => logger.warn('deleteAgent: a finished step is still on the list of removals', { gaii: entry.gaii, what, error: String(err) }));
      },
    });
    await settle(storage, nodeId, entry.id, e => e.steps.filter(s => missed.includes(s)));
    return missed;
  } catch (err) {
    if (err instanceof RemovalOvertaken) return [];
    throw err;
  }
}

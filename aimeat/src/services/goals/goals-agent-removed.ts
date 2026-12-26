/**
 * @file src/services/goals/goals-agent-removed.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the owner's goals (`agent-goals.<id>`) gave one agent, taken back when the agent is
 *   removed (services/agent/internal/forget-agent-grants.ts). A goal names its agents by name and by GAII, and
 *   both pass to a new agent of the same name. Taken back:
 *     - the coordinator's place, with what the goal lets its coordinator do without asking
 *     - the substitute's place: the node's rules carry the goal instead
 *     - the list of agents that may take the goal's works, and the lists of agents that may not
 *     - the owner's yes to spend their AI allowance in the goal (`modelSpendAllowed`)
 *     - a work the agent had taken: it goes back to open work, as the minute sweep returns one whose task
 *       is gone (goals-sweep.ts)
 *     - a question that waits for the owner's yes to spending: its work stops with the reason
 *   STAYS: a work, a reaction or a round's plan that names who does it. That is the owner's plan, shown on
 *   the goal, and without the name any agent could take the work. A finished work keeps who did it, and
 *   the log keeps what was done. An ended goal is changed too: the owner can renew an expired one.
 * @structure forgetAgentInGoals(deps, ownerGhii, agent)
 * @usage await forgetAgentInGoals({ storage, config }, 'alice@node', { name: 'scout', gaii: 'scout#alice@node' });
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 31, the search inside records after F-a5a5de40fe).
 */
import { UNCHANGED } from '../record-cas.js';
import { listGoals, logEntry, updateGoal, type GoalDeps } from './goals-store.js';
import type { GoalRecord, GoalWork } from './goals-types.js';

interface RemovedAgent { name: string; gaii: string }

/** One work without what it gave the agent; the same object when it gave nothing. */
function workWithout(w: GoalWork, agent: RemovedAgent, at: string): GoalWork {
  let out = w;
  if (w.exclude?.includes(agent.name)) out = { ...out, exclude: w.exclude.filter(n => n !== agent.name) };
  if (w.status === 'claimed' && w.claimedBy === agent.name) {
    out = { ...out, status: 'open', claimedBy: undefined, claimedAt: undefined, deadlineAt: undefined, taskId: undefined, offeredAt: undefined };
  }
  if (w.status === 'waiting' && w.spendAsk?.agent === agent.gaii) {
    out = {
      ...out, status: 'failed', spendAsk: undefined, settledAt: at,
      reason: `${agent.name} was removed before you answered whether it may spend the AI allowance on this work.`,
    };
  }
  return out;
}

/** The goal without what it gave the agent, or the same object when it gave nothing. */
function goalWithout(goal: GoalRecord, agent: RemovedAgent, at: string): GoalRecord {
  const works = goal.works.map(w => workWithout(w, agent, at));
  const coordinates = goal.coordinator === agent.name;
  const substitutes = typeof goal.substitute === 'object' && goal.substitute.agent === agent.name;
  const takes = goal.participants.agents.includes(agent.name);
  const spends = !!goal.modelSpendAllowed?.includes(agent.gaii);
  if (!coordinates && !substitutes && !takes && !spends && works.every((w, i) => w === goal.works[i])) return goal;
  return {
    ...goal, works,
    ...(coordinates ? { coordinator: null, wake: undefined } : {}),
    ...(substitutes ? { substitute: 'node' as const } : {}),
    ...(takes ? { participants: { ...goal.participants, agents: goal.participants.agents.filter(n => n !== agent.name) } } : {}),
    ...(spends ? { modelSpendAllowed: goal.modelSpendAllowed!.filter(g => g !== agent.gaii) } : {}),
    log: [...goal.log, logEntry('node', 'changed', coordinates
      ? `${agent.name} was removed, so this goal has no coordinator. Choose another one for it.`
      : `${agent.name} was removed, so it is no longer among this goal's agents.`)],
  };
}

/** Take the agent out of every goal of the owner. */
export async function forgetAgentInGoals(deps: GoalDeps, ownerGhii: string, agent: RemovedAgent): Promise<void> {
  const at = new Date().toISOString();
  for (const goal of await listGoals(deps, ownerGhii)) {
    if (goalWithout(goal, agent, at) === goal) continue;
    await updateGoal(deps, ownerGhii, goal.id, cur => {
      const next = goalWithout(cur, agent, at);
      return next === cur ? UNCHANGED : next;
    });
  }
}

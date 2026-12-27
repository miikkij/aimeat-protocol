/**
 * @file src/services/agent/stop-removed-agent.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a removed agent left running, stopped first after its record is gone
 *   (services/agents/remove-agent.ts, forget-agent-grants.ts forgetRemovedAgent). No credential of it works
 *   by then: a token counts only while the agent it names has a record (auth/agent-alive.ts), and
 *   storage.deleteAgent took its OAuth refresh tokens and the delivery targets addressed to it. Here:
 *     - its session rows are revoked, so the list of open sessions shows none
 *     - the delivery targets it registered for a sibling end: they send that agent's messages to an
 *       address the removed one chose
 *     - the schedules somebody else made to give it work are turned off
 *     - its open questions leave the bell, buttons that call its address included
 *     - the MCP connection rows that name it go
 *
 *   Each is a step of clearing.ts, so one that failed or was not reached runs again, and by then a new
 *   agent may have the name: each takes the time of the removal and leaves what is newer.
 * @structure ScheduleTurnedOff · stopRemovedAgent(storage, agent, scope)
 * @usage const left = await stopRemovedAgent(storage, { name, gaii }, scope);   // [] when all of it stopped
 * @version-history
 *   v1.0.1 — 2026-12-23 — The change event of the connection rows names the account (security review
 *     portion 42, F-dd36ce8ad1).
 *   v1.0.0 — 2026-12-22 — Initial: the steps stood in remove-agent.ts, best effort after the delete, and
 *     nothing ran again what a crash left (security review portion 31, round 11).
 */
import type { AgentRecord, Storage } from '../../storage/interface.js';
import { localAccountName, ownerGhiiOf } from '../../utils/gaii.js';
import { emitChange } from '../event-bus.js';
import { nodeContext } from '../node/context.js';
import { retireAgentNotices } from '../notifications/agent-gone.js';
import { clearStep, type ClearingScope, type RemovalStep } from '../agent-record/clearing.js';
import { endTargetsRegisteredBy } from './credential-cut.js';

/** A schedule the removal turned off, as its answer names it. */
export interface ScheduleTurnedOff { id: string; display_name: string }

/**
 * Turn off the enabled agent_task schedules that give work to `gaii` and that `gaii` did not make, in the
 * account `ownerGhii`: left on, each would queue a task for an agent that no longer exists, and then for the
 * next one of the name. The ones the agent made itself stop at their next fire (standing-work.ts).
 */
async function turnOffSchedulesFor(storage: Storage, ownerGhii: string, gaii: string, before: string): Promise<ScheduleTurnedOff[]> {
  const off: ScheduleTurnedOff[] = [];
  const now = new Date().toISOString();
  for (const job of await storage.listScheduledJobs({ ownerScope: ownerGhii })) {
    if (job.type !== 'agent_task' || job.agentGaii !== gaii || job.enabled === false || job.createdBy === gaii || job.createdAt > before) continue;
    nodeContext().scheduler?.removeJob(job.id);
    // null, not undefined: the PostgreSQL provider skips an undefined field (scheduler.ts autoDisable).
    await storage.updateScheduledJob(job.id, { enabled: false, nextRunAt: null as unknown as string | undefined, updatedAt: now });
    off.push({ id: job.id, display_name: job.displayName ?? job.name ?? job.id });
  }
  if (off.length) emitChange('scheduler');
  return off;
}

/** The MCP connection rows are per tool, and each keeps the agent that opened the tool's first session. */
async function dropConnectionRows(storage: Storage, owner: string, gaii: string, before: string): Promise<void> {
  const rows = (await storage.listChatInstances({ ownerName: owner })).filter(r => r.agentGaii === gaii && r.createdAt <= before);
  for (const r of rows) await storage.deleteChatInstance(r.id);
  if (rows.length) emitChange('chat', ownerGhiiOf(gaii));
}

/** Stop them, as far as `scope` reaches (clearing.ts). One that fails does not keep the others: answers the steps left open. */
export async function stopRemovedAgent(storage: Storage, agent: Pick<AgentRecord, 'name' | 'gaii'>, scope: ClearingScope = {}): Promise<RemovalStep[]> {
  const { name, gaii } = agent;
  const ownerGhii = ownerGhiiOf(gaii);
  const owner = localAccountName(ownerGhii);
  const before = scope.before ?? new Date().toISOString();
  const left: RemovalStep[] = [];
  const step = (what: RemovalStep, run: () => Promise<unknown>) => clearStep(scope, left, what, run, { agent: gaii });
  await step('sessions', () => storage.revokeSessionsByGaii(gaii, before));
  await step('delivery targets', () => endTargetsRegisteredBy(storage, owner, gaii, before));
  await step('schedules', () => turnOffSchedulesFor(storage, ownerGhii, gaii, before));
  await step('notices', () => retireAgentNotices(storage, ownerGhii, name, before));
  await step('connection rows', () => dropConnectionRows(storage, owner, gaii, before));
  return left;
}

/**
 * @file src/services/crews/delivery-crew.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description When an agent_task schedule says `deliver: "owner"` (services/schedule/write.ts, on create
 *   and on edit), the node hands each result to the owner itself (services/task/result-delivery.ts), so
 *   the target agent's own notify tool goes out of its live crew definition. With it, a model that calls
 *   notify either sends the result twice or, without notifications:send, has the call refused, and the
 *   runtime then fails the whole run, so the node's delivery, which comes on completion, never comes
 *   (crew64 on guestkoey3wfwk, 2.11: a morning digest made before the template dropped notify).
 *   Published as a new revision by the owner, so the Crew tab shows the change and can restore it.
 *   A module of its own: the crew store reaches the scheduler through memory-write, so the scheduler
 *   cannot import it.
 * @structure dropNotifyOfAgent(deps, agentGaii, ownerGhii) · agentNotifiesItself(storage, agentGaii) ·
 *   dropNotifyForDelivery(deps, agent, ownerGhii)
 * @usage await dropNotifyForDelivery({ storage, config }, agent, ownerGhii);
 * @version-history
 *   v1.2.0 — 2026-12-26 — The change is made to the definition that is live when it is published, read again
 *     when another one went live meanwhile, and the owner's unpublished draft stays (security review
 *     portion 62, F-b530e6f83d).
 *   v1.1.0 — 2026-12-23 — agentNotifiesItself: a schedule an app makes does not change the definition, and
 *     its answer says when that leaves notify in it (schedule/write.ts; security review portion 40, F-6626561621).
 *   v1.0.0 — 2026-11-02 — Initial.
 */
import type { Storage, AgentRecord } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { crewKeysFor, readCrewState, publishCrewDef } from './def-store.js';
import { unwrapEnvelope } from '../crews-record/def-envelope.js';
import { CAS_ATTEMPTS } from '../record-cas.js';
import { logger } from '../../utils/logger.js';

/** dropNotifyForDelivery for the agent a schedule targets, by its GAII; nothing when it is gone. */
export async function dropNotifyOfAgent(deps: { storage: Storage; config: AimeatConfig }, agentGaii: string | undefined, ownerGhii: string): Promise<boolean> {
  if (!agentGaii) return false;
  const agent = await deps.storage.getAgent(agentGaii).catch((err: Error) => {
    logger.warn(`[delivery] the schedule's agent ${agentGaii} could not be read: ${err.message}`);
    return null;
  });
  return agent ? dropNotifyForDelivery(deps, agent, ownerGhii) : false;
}

/** Whether the agent's live definition has a crew member with the notify tool. False when it cannot be read. */
export async function agentNotifiesItself(storage: Storage, agentGaii: string | undefined): Promise<boolean> {
  try {
    const agent = agentGaii ? await storage.getAgent(agentGaii) : null;
    const members = agent ? (await readCrewState(storage, agent)).published?.doc.agents : null;
    return Array.isArray(members) && (members as Array<Record<string, unknown>>).some((m) => Array.isArray(m?.tools) && (m.tools as unknown[]).includes('notify'));
  } catch (err) {
    logger.warn(`[delivery] the definition of ${agentGaii} could not be read: ${(err as Error).message}`);
    return false;
  }
}

/** Take notify out of the agent's live definition. Answers whether it changed anything; never throws. */
export async function dropNotifyForDelivery(deps: { storage: Storage; config: AimeatConfig }, agent: AgentRecord, ownerGhii: string): Promise<boolean> {
  try {
    const hasNotify = (m: Record<string, unknown>) => Array.isArray(m?.tools) && (m.tools as unknown[]).includes('notify');
    let out: Awaited<ReturnType<typeof publishCrewDef>> | null = null;
    for (let attempt = 0; attempt < CAS_ATTEMPTS && (!out || (!out.ok && out.code === 'VERSION_CONFLICT')); attempt++) {
      const live = await deps.storage.getMemory(agent.gaii, crewKeysFor(agent.name).base);
      const doc = live ? unwrapEnvelope(live.value, agent.name)?.doc : null;
      const members = Array.isArray(doc?.agents) ? doc.agents as Array<Record<string, unknown>> : [];
      if (!live || !doc || !members.some(hasNotify)) return false;
      const next = { ...doc, agents: members.map((m) => (hasNotify(m) ? { ...m, tools: (m.tools as unknown[]).filter((t) => t !== 'notify') } : m)) };
      out = await publishCrewDef(deps, { principal: ownerGhii, scopes: ['*'], roles: ['owner'], pipeline: 'schedule-deliver' }, agent, next, undefined, false, live.version);
    }
    if (!out) return false;
    if (!out.ok) {
      logger.warn(`[delivery] notify could not be taken out of ${agent.name}'s definition: ${out.code}: ${out.message}`);
      return false;
    }
    logger.info(`[delivery] took notify out of ${agent.name}'s definition (revision ${out.revision}): the node delivers its results`);
    return true;
  } catch (err) {
    logger.warn(`[delivery] notify could not be taken out of ${agent.name}'s definition: ${(err as Error).message}`);
    return false;
  }
}

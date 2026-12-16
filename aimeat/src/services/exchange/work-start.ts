/**
 * @file src/services/exchange/work-start.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The consumer starting EXCHANGE agent work, written once for POST /v1/exchange/work and
 *   aimeat_exchange_work: find the listed agent-work offering, refuse work between two principals of
 *   one owner (services/work/parties.ts), require an active contract for the offering's coordinate,
 *   and store the open work item. Nothing is charged here; the per-task price settles on delivery
 *   (services/exchange/work-deliver.ts). Each surface sends its own notice to the provider.
 *
 *   The two surfaces held the same rules in two copies before 2026-12-16, and the note was bounded by
 *   a slice on REST and by the catalog's max(2000) on MCP (portion 17 coherence remark 17).
 * @structure startWork · StartWorkInput · StartWorkOutcome
 * @usage
 *   const out = await startWork({ storage, config }, { offeringId, consumerGaii, consumerOwner, input, note });
 *   if (!out.ok) → answer out.status with out.code and out.message
 * @version-history
 *   v1.0.0 — 2026-12-16 — Moved out of routes/exchange-agent-work.ts and mcp/exchange-run.ts as one
 *     function (portion 17 coherence remark 17).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { readEntitlementForCall } from '../metered/entitlements.js';
import { getOffering } from './market.js';
import { type AgentWork, newWorkId, putWork } from './work.js';
import { refuseWorkBetween } from '../work/parties.js';

/** The longest note a consumer leaves the provider. */
export const WORK_NOTE_MAX = 2000;

export interface StartWorkInput {
  offeringId: string;
  /** The RESOLVED caller: the consumer of the work. */
  consumerGaii: string;
  /** The caller's account name. */
  consumerOwner: string;
  input?: unknown;
  note?: unknown;
}

export type StartWorkOutcome =
  | { ok: true; work: AgentWork; agentName: string }
  | { ok: false; status: number; code: string; message: string };

/** Start one agent-work task under the caller's contract, or the refusal. */
export async function startWork(deps: { storage: Storage; config: AimeatConfig }, i: StartWorkInput): Promise<StartWorkOutcome> {
  const { storage, config } = deps;
  if (!i.offeringId) return { ok: false, status: 400, code: 'BAD_REQUEST', message: 'offering_id is required' };
  const o = await getOffering(storage, i.offeringId);
  if (!o || o.state !== 'listed' || o.kind !== 'agent-work' || !o.surface || o.surface.kind !== 'agent-work') {
    return { ok: false, status: 404, code: 'NOT_FOUND', message: 'No such listed agent-work offering' };
  }
  // The provider of agent work is the agent that does it. No work with yourself and none between two
  // principals of one owner: the rule for every endpoint that creates work (services/work/parties.ts).
  const s = o.surface;
  const agentGaii = `${s.agentName}#${o.providerOwner}@${config.nodeId}`;
  const refused = refuseWorkBetween(i.consumerGaii, agentGaii);
  if (refused) return { ok: false, status: 400, code: refused.code, message: refused.message };
  const ent = await readEntitlementForCall(storage, i.consumerGaii, o.ext, o.action);
  if (!ent || ent.state !== 'active') {
    return { ok: false, status: 402, code: 'NO_CONTRACT', message: 'Accept a contract for this agent-work offering before starting a task' };
  }
  const now = new Date().toISOString();
  const work: AgentWork = {
    workId: newWorkId(), offeringId: i.offeringId, consumerGaii: i.consumerGaii, consumerOwner: i.consumerOwner,
    providerGhii: o.providerGhii, providerOwner: o.providerOwner,
    agentGaii, taskType: s.taskType,
    ext: o.ext, action: o.action, input: i.input ?? {}, output: null,
    note: typeof i.note === 'string' ? i.note.slice(0, WORK_NOTE_MAX) : '',
    state: 'open', unit: ent.unit, currency: ent.currency, chargedUnits: 0, createdAt: now, deliveredAt: null,
  };
  await putWork(storage, work);
  return { ok: true, work, agentName: s.agentName };
}

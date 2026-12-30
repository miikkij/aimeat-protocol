/**
 * @file src/services/exchange/work-start.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The consumer starting EXCHANGE agent work, written once for POST /v1/exchange/work and
 *   aimeat_exchange_work: find the agent-work offering, refuse work between two principals of
 *   one owner (services/work-record/parties.ts), require an active contract for the offering's coordinate,
 *   and store the open work item. Nothing is charged here; the per-task price settles on delivery
 *   (services/exchange/work-deliver.ts), so what would refuse that settlement is asked here, before the
 *   agent does the work. Each surface sends its own notice to the provider.
 *
 *   A contract goes on after its listing is taken down, as for every other product (Jouni, 2026-12-22): the
 *   buyer starts tasks under it, and somebody without a contract hears that nothing is listed.
 *
 *   The two surfaces held the same rules in two copies before 2026-12-16, and the note was bounded by
 *   a slice on REST and by the catalog's max(2000) on MCP (portion 17 coherence remark 17).
 * @structure startWork · StartWorkInput · StartWorkOutcome
 * @usage
 *   const out = await startWork({ storage, config }, { offeringId, consumerGaii, consumerOwner, input, note });
 *   if (!out.ok) → answer out.status with out.code and out.message
 * @version-history
 *   2026-12-30 — An `input` larger than one memory value is refused (security review portion 98, V8-4).
 *   2026-12-27 — A listing that is not shown (./shown.ts) starts work only for who holds a contract
 *     (consumer accounts phase 5).
 *   v1.1.0 — 2026-12-22 — A task is started only when its delivery can be paid: the open tasks count against
 *     the budget (F-f3ab27aead), and an agent without a daily limit and a closed seller are refused here
 *     instead of at the delivery. A contract made before the listing was taken down goes on (coherence C3).
 *   v1.0.0 — 2026-12-16 — Moved out of routes/exchange-agent-work.ts and mcp/exchange-run.ts as one
 *     function (portion 17 coherence remark 17).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { parseGAII } from '../../utils/gaii.js';
import { sellerMaySell } from '../../commerce/seller-open.js';
import { meteredRefusalText } from '../extension-access/metered-response.js';
import { agentAcceptRefusal } from '../metered/agent-contract-limit.js';
import { readEntitlementForCall, type MeteredEntitlement } from '../metered/entitlements.js';
import { tasksFit } from '../metered/meter.js';
import { getOffering } from './market.js';
import { offeringShown } from './shown.js';
import { type AgentWork, newWorkId, putWork, workValueRefusal } from './work.js';
import { OPEN_WORK_MAX, takeOpenPlace } from './internal/work-open.js';
import { refuseWorkBetween } from '../work-record/parties.js';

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

interface StartRefusal { ok: false; status: number; code: string; message: string }
export type StartWorkOutcome = { ok: true; work: AgentWork; agentName: string } | StartRefusal;
const refuse = (status: number, code: string, message: string): StartRefusal => ({ ok: false, status, code, message });

/** Why the delivery of one more task, after the `open` ones, would be refused on this contract; null when it would be paid. */
async function notPayable(deps: { storage: Storage; config: AimeatConfig }, t: {
  consumerGaii: string; live: MeteredEntitlement; open: number; label: string; sellerGhii: string;
}): Promise<StartRefusal | null> {
  const { live, open, label } = t;
  const { refusal, charge } = tasksFit(live, open + 1, Date.now());
  if (refusal === 'budget') {
    const spent = meteredRefusalText({ kind: 'refused_budget', entitlement: live }, label);
    return refuse(spent.status, spent.code, open === 0 ? `${spent.message} Accept the contract again with a higher budget to start this task.`
      : `The ${open} ${open === 1 ? 'task' : 'tasks'} you have open with ${label} use what is left of the budget of your contract, so another one could not be `
        + 'paid when it is delivered. Nothing was started. Wait for a delivery, or accept the contract again with a higher budget.');
  }
  if (refusal === 'grant_cap') {
    const full = meteredRefusalText({ kind: 'refused_grant_cap', entitlement: live }, label);
    return refuse(full.status, full.code, full.message);
  }
  if (refusal) return refuse(402, 'NO_CONTRACT', 'Accept a contract for this agent-work offering before starting a task');
  if (live.unit !== 'money' || charge <= 0) return null;
  const closed = await sellerMaySell(deps.storage, t.sellerGhii, { what: live.capabilityLabel });
  if (closed) return refuse(closed.statusCode, closed.code, closed.message);
  // On its owner's contract an agent works within the cap the owner set, as at the delivery (services/metered/agent-contract-limit.ts).
  const noLimit = parseGAII(live.consumerGaii)
    ? await agentAcceptRefusal(deps, { consumerGaii: t.consumerGaii, unit: live.unit, currency: live.currency, charge, act: 'start this task' }) : null;
  return noLimit ? refuse(noLimit.status, noLimit.code, noLimit.message) : null;
}

/** Start one agent-work task under the caller's contract, or the refusal. */
export async function startWork(deps: { storage: Storage; config: AimeatConfig }, i: StartWorkInput): Promise<StartWorkOutcome> {
  const { storage, config } = deps;
  if (!i.offeringId) return refuse(400, 'BAD_REQUEST', 'offering_id is required');
  const unlisted = refuse(404, 'NOT_FOUND', 'No such listed agent-work offering');
  const o = await getOffering(storage, i.offeringId);
  if (!o || o.kind !== 'agent-work' || !o.surface || o.surface.kind !== 'agent-work') return unlisted;
  // The provider of agent work is the agent that does it. No work with yourself and none between two
  // principals of one owner: the rule for every endpoint that creates work (services/work-record/parties.ts).
  const s = o.surface;
  const agentGaii = `${s.agentName}#${o.providerOwner}@${config.nodeId}`;
  const parties = refuseWorkBetween(i.consumerGaii, agentGaii);
  if (parties) return refuse(400, parties.code, parties.message);
  const ent = await readEntitlementForCall(storage, i.consumerGaii, o.ext, o.action);
  const holds = !!ent && (ent.state === 'active' || ent.state === 'exhausted');
  // A listing that was taken down takes no new buyer, and a contract made before goes on (Jouni, 2026-12-22).
  if (!holds && !(o.state === 'listed' && await offeringShown(storage, o, i.consumerGaii))) return unlisted;
  if (!ent || !holds) return refuse(402, 'NO_CONTRACT', 'Accept a contract for this agent-work offering before starting a task');
  if (!await storage.getAgent(agentGaii)) {
    return refuse(404, 'NOT_FOUND', `The agent ${s.agentName} that does this work is not on this server any more, so no task was started and nothing is charged.`);
  }

  const tooLarge = workValueRefusal(config, 'input', i.input);
  if (tooLarge) return refuse(tooLarge.status, tooLarge.code, tooLarge.message);

  // The task is charged when it is delivered, so everything that delivery would be refused for is asked now,
  // before the seller's agent does the work: the budget with every open task counted, the seller's account,
  // and the daily purchase limit of an agent that buys.
  const workId = newWorkId();
  const held = await takeOpenPlace(storage, { consumerGaii: i.consumerGaii, ext: o.ext, action: o.action }, workId, async (open) => {
    if (open >= OPEN_WORK_MAX) {
      return refuse(409, 'TOO_MUCH_OPEN_WORK', `You have ${open} open tasks with this agent, the most one buyer keeps open. Wait for a delivery before you start another.`);
    }
    const live = await readEntitlementForCall(storage, i.consumerGaii, o.ext, o.action) ?? ent;
    return notPayable(deps, { consumerGaii: i.consumerGaii, live, open, label: `${agentGaii}:${s.taskType}`, sellerGhii: o.providerGhii });
  });
  if (held) return held;

  const now = new Date().toISOString();
  const work: AgentWork = {
    workId, offeringId: i.offeringId, consumerGaii: i.consumerGaii, consumerOwner: i.consumerOwner,
    providerGhii: o.providerGhii, providerOwner: o.providerOwner,
    agentGaii, taskType: s.taskType,
    ext: o.ext, action: o.action, input: i.input ?? {}, output: null,
    note: typeof i.note === 'string' ? i.note.slice(0, WORK_NOTE_MAX) : '',
    state: 'open', unit: ent.unit, currency: ent.currency, chargedUnits: 0, createdAt: now, deliveredAt: null,
  };
  await putWork(storage, work);
  return { ok: true, work, agentName: s.agentName };
}

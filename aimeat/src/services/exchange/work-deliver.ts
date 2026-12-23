/**
 * @file src/services/exchange/work-deliver.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The provider delivering EXCHANGE agent work, written once for POST
 *   /v1/exchange/work/:id/deliver and aimeat_exchange_work_deliver: claim the work, settle the per-task
 *   price against the consumer's contract, book the provider's beneficiaries, strip the `_revenue` block
 *   from what the buyer receives, stamp how the answer was made and store it.
 *
 *   THE BENEFICIARY SPLIT ON DELIVERY. A settled outcome is followed by exactly one of `refund()` or
 *   `accrue()` (services/metered/access.ts), and a capability may name its beneficiaries per call by
 *   returning `_revenue`, which the node reads, resolves and strips before the buyer sees it (commit
 *   e5a3b4a10, 2026-07-30). The MCP tool did both; the REST route settled and never accrued, and handed
 *   the `_revenue` block to the buyer, so the beneficiaries of a declared split lost the share of every
 *   delivery made in the EXCHANGE app, the connector or the CLI (security review portion 17, coherence C3).
 * @structure deliverWork · DeliverInput · DeliverOutcome
 * @usage
 *   const out = await deliverWork({ storage, config }, { workId, owner, principal, scopes, output, note, ... });
 *   if (!out.ok) → answer out.status with out.code and out.message (a 402 with `challenge` carries x402)
 * @version-history
 *   v1.1.0 — 2026-12-23 — The provenance record is built before the claim and the charge, and a store
 *     that fails after the charge returns it and opens the work again (security review portion 38,
 *     F-0b0ffc752b).
 *   v1.0.0 — 2026-12-16 — Moved out of routes/exchange-agent-work.ts and mcp/exchange-run.ts; the REST
 *     delivery now books the split and strips `_revenue` as the MCP tool did (security review portion 17, C3).
 */
import type { AimeatConfig } from '../../config.js';
import type { AiProvenanceRecordRow, Storage } from '../../storage/interface.js';
import { readEntitlementForCall } from '../metered/entitlements.js';
import { authoriseMeteredCall } from '../metered/access.js';
import { meteredRefusalText } from '../extension-access/metered-response.js';
import { takeDesignations } from '../../commerce/beneficiary-designation.js';
import { type AgentWork, getWork, putWork, claimWorkForDelivery, releaseWorkClaim } from './work.js';
import { provenanceForWrite, provenanceDeclarationRefusal, storeHeldProvenance, type DeclaredProvenance } from '../ai/provenance.js';
import { logger } from '../../utils/logger.js';

type Deps = { storage: Storage; config: AimeatConfig };

export interface DeliverInput {
  workId: string;
  /** The caller's account name: the work's provider owner. */
  owner: string;
  /** The RESOLVED caller, never a field off the work item: whoever holds the token delivered. */
  principal: string;
  scopes: readonly string[];
  output: unknown;
  note?: string;
  declared?: DeclaredProvenance;
  declaredId?: string;
  /** Which surface delivered, for the provenance record: `rest.exchange_work_deliver` or `mcp.…`. */
  pipeline: string;
}

export type DeliverOutcome =
  | {
      ok: true; work: AgentWork; aiProvenanceId?: string;
      /** True when a buyer on this node was charged now, and is told so. */
      settledLocally: boolean;
    }
  | {
      ok: false; status: number; code: string; message: string;
      /** A metered 402: the REST answer carries the x402 payment challenge beside the error. */
      challenge?: boolean;
    };

const refuse = (status: number, code: string, message: string, challenge?: boolean): DeliverOutcome =>
  ({ ok: false, status, code, message, ...(challenge ? { challenge } : {}) });

/** Deliver one work item → settle ON DELIVERY, book the split, store the answer. */
export async function deliverWork({ storage, config }: Deps, input: DeliverInput): Promise<DeliverOutcome> {
  const w = await getWork(storage, input.workId);
  if (!w || w.providerOwner !== input.owner) return refuse(404, 'NOT_FOUND', 'No such work of yours to deliver');
  if (w.state !== 'open') {
    return refuse(409, 'WORK_NOT_OPEN', `This work is ${w.state}, so it cannot be changed now. Open it to see where it got to.`);
  }
  // Validated, and the scope refusal asked, BEFORE anything settles (invariant 14): a refusal heard
  // after the charge leaves the buyer paying for work that is still open, and a retry charged again.
  const provenanceRefused = await provenanceDeclarationRefusal(storage, {
    principal: input.principal, declaredId: input.declaredId, declared: input.declared, enabled: config.aiProvenance, scopes: input.scopes,
  });
  if (provenanceRefused) return refuse(403, provenanceRefused.code, provenanceRefused.message);

  // The delivering provider may name who shares this task's revenue, the same way a capability does:
  // it is their own cut either way, and the pool size stays their config. The block is taken out of
  // what the buyer receives on every branch.
  const shared = takeDesignations(input.output ?? null);
  const note = input.note ?? '';
  // The hash covers the output as STORED plus the note, which is exactly what the buyer receives and reads.
  // Built and checked in full before the claim and the charge, and stored with the answer: a statement
  // the record refuses stops the delivery while nobody has paid for it.
  const held: AiProvenanceRecordRow[] = [];
  const aiProvenanceId = await provenanceForWrite(storage, {
    principal: input.principal, scopes: [...input.scopes],
    content: `${JSON.stringify(shared.result ?? null)}\n\n${note}`,
    declaredId: input.declaredId, declared: input.declared,
    pipeline: input.pipeline,
    // Delivered privately to one buyer, a person deciding what to do with an answer.
    surface: { visibility: 'private', humanAudience: true },
    labelPolicy: config.aiLabelPublic,
    nodeId: config.nodeId,
    baseUrl: config.baseUrl,
    enabled: config.aiProvenance,
    held,
  });

  // Claimed before anything settles: of two deliveries at the same moment, the second is refused here
  // and charges nothing. A refusal below that settles nothing puts it back to open.
  if (!await claimWorkForDelivery(storage, w.workId)) {
    return refuse(409, 'WORK_NOT_OPEN', 'This work is being delivered or was delivered already, so it cannot be changed now. Open it to see where it got to.');
  }

  /**
   * Store the answer, or put everything back: the charge is returned (`undo`) and the work is open
   * again, so a store that fails never leaves a buyer paying for work nobody can deliver or cancel.
   */
  const store = async (charged: number, undo?: () => Promise<void>): Promise<{ work: AgentWork } | { failed: DeliverOutcome }> => {
    const work: AgentWork = {
      ...w, state: 'delivered', output: shared.result ?? null, chargedUnits: charged, deliveredAt: new Date().toISOString(),
      ...(aiProvenanceId ? { aiProvenanceId } : {}),
      ...(note ? { note: note.slice(0, 2000) } : {}),
    };
    try {
      await putWork(storage, work);
      await storeHeldProvenance(storage, held);
      return { work };
    } catch (err) {
      logger.error('exchange work: the delivery could not be stored, so the charge is returned', { workId: w.workId, error: String(err) });
      await undo?.();
      await releaseWorkClaim(storage, w);
      return { failed: refuse(500, 'DELIVERY_FAILED', 'The delivery could not be stored, so nothing was charged for it and the work is open again. Deliver it once more.') };
    }
  };

  // WORK PAID UP FRONT SETTLES ONCE, AND IT ALREADY HAS. A buyer from another node holds no contract
  // and no balance here — its money moved at the A2A endpoint before the work was opened — so metering
  // it again would refuse a task the provider was paid for or charge for it twice. Both markers are
  // written by that endpoint and neither can be produced through POST /v1/exchange/work, which always
  // stamps `consumerOwner` from the caller; `chargedUnits` is 0 until something settles.
  if (w.consumerOwner === '' && w.chargedUnits > 0) {
    const stored = await store(w.chargedUnits);
    if ('failed' in stored) return stored.failed;
    return { ok: true, work: stored.work, ...(aiProvenanceId ? { aiProvenanceId } : {}), settledLocally: false };
  }
  // Work the A2A endpoint opened and nobody has paid for yet settles only through its own x402
  // payment, never against a local contract: the consumer named on it is the stranger's own claim
  // (secaudit2026oct22, self-asserted-gaii-settled-as-local-consumer).
  if (w.consumerOwner === '') {
    await releaseWorkClaim(storage, w);
    return refuse(402, 'A2A_UNPAID', 'This work came from an agent on another node and is not paid for yet. Deliver it after the payment arrives.');
  }

  // Settle the per-task price against the CONSUMER's contract (the consumer pays; the provider is credited).
  const before = await readEntitlementForCall(storage, w.consumerGaii, w.ext, w.action);
  if (!before || before.state !== 'active') {
    await releaseWorkClaim(storage, w);
    return refuse(402, 'CONTRACT_INACTIVE', 'The agreement behind this work has ended, so it cannot be settled. Ask the other side to renew it.');
  }
  const label = `${w.agentGaii}:${w.taskType}`;
  const outcome = await authoriseMeteredCall({
    config, storage, caller: w.consumerGaii, product: { ext: w.ext, action: w.action, label },
  });
  if (outcome.kind !== 'settled' && outcome.kind !== 'free_owner') {
    await releaseWorkClaim(storage, w);
    if (outcome.kind === 'no_right') return refuse(402, 'NO_CONTRACT', 'There is no live agreement to settle against. Accept one first, then deliver.');
    const r = meteredRefusalText(outcome, label, config);
    return refuse(r.status, r.code, r.message, true);
  }
  const after = await readEntitlementForCall(storage, w.consumerGaii, w.ext, w.action);
  const charged = after ? Math.max(0, after.budget.spentUnits - before.budget.spentUnits) : 0;
  const stored = await store(charged, outcome.kind === 'settled' ? outcome.refund : undefined);
  if ('failed' in stored) return stored.failed;
  // Delivered → book whoever the provider owes a share of this task, out of their own cut.
  if (outcome.kind === 'settled') await outcome.accrue(shared.designations);
  return { ok: true, work: stored.work, ...(aiProvenanceId ? { aiProvenanceId } : {}), settledLocally: true };
}

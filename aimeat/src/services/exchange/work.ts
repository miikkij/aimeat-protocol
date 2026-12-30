/**
 * @file src/services/exchange/work.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description AGENT WORK records for EXCHANGE (TARGET-045 Gap 2) — the async third sellable surface
 *   (DATA / SERVICES / AGENT WORK). A consumer holding a metered contract for a provider agent's TASK TYPE
 *   STARTS a work item (input); the provider agent DELIVERS (output); the per-task price is metered ON
 *   DELIVERY — charge the consumer, credit the provider its cut, route the platform rake, decrement the
 *   budget — through the SAME G1 entitlement + G2 settlement as a synchronous call (settlement-rail ⊥
 *   pricing-model). Unlike data/app-tool calls (synchronous), the charge fires when the agent delivers, not
 *   on a request. Memory-backed under a system namespace; surfaced to the two parties by the authorised routes.
 * @structure AgentWork · newWorkId · putWork · isOpenForDelivery · claimWorkForDelivery · changeClaimedWork ·
 *   releaseWorkClaim · WorkClaimLost · isOpenForPayment ·
 *   claimWorkForPayment · settleWorkPayment · releaseWorkPayment · cancelOpenWork · getWork ·
 *   workValueRefusal · listWorkByConsumer / ByProvider · workOf · workView / workViews
 * @usage
 *   const w = await putWork(storage, { workId: newWorkId(), offeringId, consumerGaii, ... });
 *   // on delivery the exchange route settles via settleMeteredCoordinate against the consumer.
 *   res.json(success(nodeId, { work: await workView(storage, config, w) }));
 * @version-history
 *   2026-12-30 — Each record carries tags of its parties, so a list reads the party's rows only
 *     (./internal/work-index.ts). `input` and `output` have the limit of a memory value (workValueRefusal), a
 *     quote nobody paid ends after QUOTE_HOURS, and a list over LIST_BYTES leaves out the values of its oldest
 *     items, which workOf reads one at a time (security review portion 98, V8-4).
 *   2026-12-23 — A delivery names its task to the charge, so a charge left by another task's stopped delivery
 *     does not pay for it (change-prover on portion 36).
 *   2026-12-22 — A delivery's claim has an id and a time: it is changed and released on the stored version while
 *     it holds (it was released by writing an old copy back), and it lapses after DELIVERY_CLAIM_HOLD_MS, so work
 *     whose delivery stopped is delivered again. The claim remembers that the price was settled (security review
 *     portion 36, F-195c550459, F-25458831ee).
 *   2026-12-22 — The lists read every work item of the node, not its first 5000 (security review portion 36,
 *     F-76770e102e), and leave out what an earlier holder of the account name started or was given.
 *     listOpenWorkOf seeds the count of open work per contract (./work-open.ts, F-f3ab27aead).
 *   2026-12-16 — AgentWork.consumerPin: the key pin of the A2A caller with no account that opened the
 *     work, by which the A2A handler fences it (security review portion 21, F-b14783a1d8).
 *   2026-11-08 — claimWorkForPayment / settleWorkPayment / releaseWorkPayment / cancelOpenWork: an A2A
 *     paid turn claims the work (`paying`) on its record's version before it collects, writes the paid
 *     record only while it holds that claim, and a cancel is written on the version it read
 *     (secaudit2026nov08 round 14, continueWork:no-claim-before-collect).
 *   2026-10-27 — The work listings read only the service's own namespace (secaudit2026oct26).
 *   v1.3.0 — 2026-10-18 — claimWorkForDelivery / releaseWorkClaim: a delivery claims the work on its
 *     record's version before it settles, so two deliveries at the same moment settle once
 *     (wish-rahapolkujen-kilpatilanteet).
 *   v1.2.0 — 2026-10-08 — workView / workViews: the one wire shape of a work item, used by the REST
 *     routes and the MCP tools. It carries ai_provenance_id and the record itself, because the
 *     record is private and the buyer could not resolve a bare id.
 *   v1.1.1 — 2026-09-29 — Says why the work reads pass no classification reader (TARGET-082 V4): the
 *     records are the node's own ledger of what two parties exchanged. No behaviour change.
 *   v1.1.0 — 2026-08-01 — TARGET-058 Phase 8b: AgentWork carries `aiProvenanceId`, set at delivery, so
 *     the buyer can find out how the answer they paid for was made.
 *   v1.0.0 — 2026-07-21 — Initial agent-work records (start → deliver → settle on delivery); metered per task.
 */
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { localAccountName } from '../../utils/gaii.js';
import type { EntitlementUnit } from '../metered/entitlements.js';
import { heldSince } from '../metered/holder.js';
import { loadServedProvenanceMany, provenanceItemBlock, type AiProvenanceItemBlock } from '../ai/provenance-marks.js';
import { updateMemoryRecord, UNCHANGED } from '../record-cas.js';
import { findWork, forgetUntagged, isUnpaidQuote, readWorkRows, workKey, workTags, WORK_NS, WORK_TAG } from './internal/work-index.js';

/** One unit of agent work under a contract: started by the consumer, delivered + settled by the provider. */
export interface AgentWork {
  workId: string;
  offeringId: string;
  consumerGaii: string;
  /**
   * Work an A2A caller with no account opened: the id of the key pin that caller holds
   * (services/a2a/foreign.ts foreignPeerPin). Two key holders may present one gaii, so the A2A
   * handler fences the work by this, not by `consumerGaii` alone. Absent on local work and on A2A
   * work written before 2026-12-16, which keeps matching on the gaii.
   */
  consumerPin?: string;
  consumerOwner: string;
  providerGhii: string;
  providerOwner: string;
  agentGaii: string;
  taskType: string;
  ext: string;           // metered coordinate — `agentwork:{owner}/{agent}`
  action: string;        // metered coordinate — the task type
  input: unknown;
  output: unknown;
  note: string;
  /** `delivering` while one delivery holds the claim and settles (claimWorkForDelivery); `paying`
   *  while one paid A2A turn holds the claim and collects (claimWorkForPayment). */
  state: 'open' | 'paying' | 'delivering' | 'delivered' | 'cancelled';
  /** The paid turn holding the `paying` claim: its own id and when it took the claim. */
  payingClaim?: { id: string; at: string };
  /** A payment for this work may have moved money without an answer that says so: the record stays, whatever its age. */
  paymentUnclear?: boolean;
  /** Set on an item of a list whose input and output were left out (LIST_BYTES); never stored. */
  valuesLeftOut?: boolean;
  /**
   * The delivery holding the `delivering` claim. `settled` says that the price is settled (`chargedUnits`). It
   * stays when a delivery stops, so the next one stores the answer and does not charge again (./work-deliver.ts).
   */
  deliveryClaim?: { id: string; at: string; settled?: boolean };
  unit: EntitlementUnit;
  currency: string | null;
  chargedUnits: number;  // amount settled on delivery, in `unit` (0 until delivered)
  /**
   * TARGET-058: the provenance record describing the DELIVERED OUTPUT — how much of the answer the
   * buyer paid for a model wrote. Set at delivery, absent until then, and absent means UNSTATED
   * rather than "a person wrote it". Stored on the work value itself, which is a plain JSON memory
   * record, so no column and no migration.
   */
  aiProvenanceId?: string;
  createdAt: string;
  deliveredAt: string | null;
}

export function newWorkId(): string { return `work-${randomUUID().slice(0, 12)}`; }

// CLASSIFICATION (TARGET-082 V4, decided 2026-09-29). The reads below are the node's own ledger and
// pass no classification reader. A work record lives in the node's own namespace (`exchange-work`),
// and its input and output are values the two parties handed each other under a contract, through
// the start and deliver calls, not copies of a stored record. No label can be set on this namespace
// (setLabel admits only the owner of a scope, and this scope has none), so show() would decide every
// record by the node's default label alone: a default that hides content from AI would hide an
// agent's own work from it, with nobody able to correct it. The parties' own records are checked
// where they read them, before a value is passed in; the callers fence each record to its two
// parties (consumerOwner, providerOwner, consumerGaii).

/**
 * How long a quote for a caller with no account waits for its payment. The x402 payment follows the quote in
 * the caller's next message, and the seller's daily limit counts a day; paid work has no end.
 */
export const QUOTE_HOURS = 24;

/** The life of the record: only a quote that nobody has paid ends by itself. */
const lifeOf = (w: AgentWork): number | null => (isUnpaidQuote(w) ? QUOTE_HOURS : null);

/** The refusal of an `input` or `output` larger than one memory value, or null. It is kept as one, and both parties read it. */
export function workValueRefusal(
  config: Pick<AimeatConfig, 'memoryMaxValueSizeKb'>, name: 'input' | 'output', value: unknown,
): { status: 413; code: 'QUOTA_EXCEEDED'; message: string } | null {
  const size = Buffer.byteLength(JSON.stringify(value ?? null) ?? '', 'utf8');
  if (!(size > config.memoryMaxValueSizeKb * 1024)) return null;
  return {
    status: 413, code: 'QUOTA_EXCEEDED',
    message: `The ${name} of the work is ${Math.ceil(size / 1024)} kB and may be ${config.memoryMaxValueSizeKb} kB at most. Store the large part as a file and send its address in the ${name}.`,
  };
}

export async function putWork(storage: Storage, w: AgentWork): Promise<AgentWork> {
  const now = new Date().toISOString();
  await storage.setMemory({
    key: workKey(w.workId), ownerGaii: WORK_NS, value: w, visibility: 'private', tags: workTags(w),
    ttlHours: lifeOf(w), version: 1, createdAt: w.createdAt || now, updatedAt: now,
  });
  return w;
}

/**
 * Change a stored work item on its version. `change` gets the item (null when there is none) and answers the
 * item to store, or UNCHANGED. The record's tags and life follow from the item each time it is written.
 */
async function updateWork(storage: Storage, id: string, change: (cur: AgentWork | null) => AgentWork | typeof UNCHANGED): Promise<AgentWork | null> {
  const rec = await updateMemoryRecord(storage, WORK_NS, workKey(id), stored => {
    const next = change((stored?.value ?? null) as AgentWork | null);
    return next === UNCHANGED ? UNCHANGED : { value: next, tags: workTags(next), ttlHours: lifeOf(next) };
  });
  if (rec) forgetUntagged(storage, id);
  return rec ? rec.value as AgentWork : null;
}

/**
 * How long a `delivering` claim holds. A delivery whose process ended leaves its claim behind; after this the
 * work can be delivered again. Far longer than a settlement waits for a contract that others use (20 s).
 */
export const DELIVERY_CLAIM_HOLD_MS = 10 * 60_000;

/** May a delivery claim this work: open, or left `delivering` past the hold? */
export function isOpenForDelivery(w: AgentWork, nowMs = Date.now()): boolean {
  if (w.state === 'open') return true;
  if (w.state !== 'delivering') return false;
  const at = w.deliveryClaim ? Date.parse(w.deliveryClaim.at) : NaN;
  return !Number.isFinite(at) || nowMs - at > DELIVERY_CLAIM_HOLD_MS;
}

/**
 * Move a work item from `open` to `delivering` on the stored record's version (services/record-cas.ts),
 * before its delivery settles anything. Of two deliveries that both read it open, one claims it and
 * goes on; the other gets null and is refused WORK_NOT_OPEN, so the consumer is charged once.
 */
export async function claimWorkForDelivery(storage: Storage, id: string): Promise<AgentWork | null> {
  const out: { claimed: AgentWork | null } = { claimed: null };
  await updateWork(storage, id, cur => {
    out.claimed = cur && cur.workId && isOpenForDelivery(cur)
      ? { ...cur, state: 'delivering', deliveryClaim: { ...cur.deliveryClaim, id: randomUUID(), at: new Date().toISOString() } } : null;
    return out.claimed ?? UNCHANGED;
  });
  return out.claimed;
}

/** Another delivery holds the work by now: this one's claim lapsed. */
export class WorkClaimLost extends Error {}

/** Change a claimed work item on its stored version, while this delivery holds it. Throws WorkClaimLost when it does not. */
export async function changeClaimedWork(storage: Storage, claim: AgentWork, change: (w: AgentWork) => AgentWork): Promise<AgentWork> {
  return updateWork(storage, claim.workId, (cur): AgentWork => {
    if (!cur || cur.state !== 'delivering' || cur.deliveryClaim?.id !== claim.deliveryClaim?.id) {
      throw new WorkClaimLost(`Work ${claim.workId} is delivered by another call by now.`);
    }
    return change(cur);
  }) as Promise<AgentWork>;
}

/** The work item without a delivery's claim on it. */
export function withoutDeliveryClaim(w: AgentWork): AgentWork {
  const out = { ...w };
  delete out.deliveryClaim;
  return out;
}

/**
 * Put a claimed work item back to `open`. After a refusal nothing was settled, and the claim goes. `keep`:
 * the delivery failed after it may have settled, so what the claim remembers of that stays. A claim that is
 * another delivery's by now is left alone.
 */
export async function releaseWorkClaim(storage: Storage, claim: AgentWork, opts: { keep?: boolean } = {}): Promise<void> {
  try {
    await changeClaimedWork(storage, claim, cur => ({ ...(opts.keep ? cur : withoutDeliveryClaim(cur)), state: 'open' }));
  } catch (err) {
    if (!(err instanceof WorkClaimLost)) throw err;
  }
}

/**
 * How long a `paying` claim holds. A turn whose process ended during the collect leaves the claim
 * behind; after this the work takes a payment again. Far longer than a facilitator call takes.
 */
export const PAYING_CLAIM_HOLD_MS = 10 * 60_000;

/** The work item without a paid turn's claim on it. */
function withoutPayingClaim(w: AgentWork): AgentWork {
  const out = { ...w };
  delete out.payingClaim;
  return out;
}

/** True when an A2A paid turn may claim this work: open and unpaid, or left `paying` past the hold. */
export function isOpenForPayment(w: AgentWork, nowMs = Date.now()): boolean {
  if (w.chargedUnits > 0) return false;
  if (w.state === 'open') return true;
  if (w.state !== 'paying') return false;
  const at = w.payingClaim ? Date.parse(w.payingClaim.at) : NaN;
  return !Number.isFinite(at) || nowMs - at > PAYING_CLAIM_HOLD_MS;
}

/**
 * Move a work item to `paying` on the stored record's version before an A2A paid turn collects
 * (secaudit2026nov08 round 14). Of two turns that both read it open, one claims it and collects; the
 * other gets `claimed: null` and collects nothing. `current` is the record as last read.
 */
export async function claimWorkForPayment(storage: Storage, id: string): Promise<{ claimed: AgentWork | null; current: AgentWork | null }> {
  const out: { claimed: AgentWork | null; current: AgentWork | null } = { claimed: null, current: null };
  await updateWork(storage, id, cur => {
    out.current = cur && cur.workId ? cur : null;
    out.claimed = out.current && isOpenForPayment(out.current)
      ? { ...out.current, state: 'paying', payingClaim: { id: randomUUID(), at: new Date().toISOString() } }
      : null;
    return out.claimed ?? UNCHANGED;
  });
  return out;
}

/**
 * Write the paid record of a claimed work item: `change` applied to the stored record, back to `open`
 * for the provider. Throws when the claim is no longer this turn's, so the caller's sale is not booked
 * and the collected payment is handled as undelivered.
 */
export async function settleWorkPayment(storage: Storage, claim: AgentWork, change: (w: AgentWork) => AgentWork): Promise<AgentWork> {
  return updateWork(storage, claim.workId, (cur): AgentWork => {
    if (!cur || cur.state !== 'paying' || cur.payingClaim?.id !== claim.payingClaim?.id) {
      throw new Error(`Work ${claim.workId} changed while its payment was settled.`);
    }
    return { ...withoutPayingClaim(change(cur)), state: 'open' };
  }) as Promise<AgentWork>;
}

/**
 * Put a work item this turn claimed back to `open`, after a payment that moved no money. `unclear`: the money
 * may have moved, so the record does not end with the quotes that nobody paid.
 */
export async function releaseWorkPayment(storage: Storage, claim: AgentWork, opts: { unclear?: boolean } = {}): Promise<void> {
  await updateWork(storage, claim.workId, (cur): AgentWork | typeof UNCHANGED => {
    if (!cur || cur.state !== 'paying' || cur.payingClaim?.id !== claim.payingClaim?.id) return UNCHANGED;
    return { ...withoutPayingClaim(cur), state: 'open', ...(opts.unclear ? { paymentUnclear: true } : {}) };
  });
}

/**
 * Cancel an open, unpaid work item on the stored record's version. Answers the record as stored after
 * the attempt, and whether this call cancelled it.
 */
export async function cancelOpenWork(storage: Storage, id: string): Promise<{ cancelled: boolean; current: AgentWork | null }> {
  const out: { cancelled: boolean; current: AgentWork | null } = { cancelled: false, current: null };
  await updateWork(storage, id, cur => {
    out.current = cur && cur.workId ? cur : null;
    out.cancelled = !!out.current && isOpenForPayment(out.current);
    if (!out.cancelled) return UNCHANGED;
    out.current = { ...withoutPayingClaim(out.current!), state: 'cancelled' };
    return out.current;
  });
  return out;
}

export async function getWork(storage: Storage, id: string): Promise<AgentWork | null> {
  const rec = await storage.getMemory(WORK_NS, workKey(id));
  return rec ? (rec.value as AgentWork) : null;
}

// The lists read the service's own namespace only: a record under the same key in an account's namespace,
// written through the memory routes, is not a work item (secaudit2026oct26). They read every row of the
// party, in pages (security review portion 36, F-76770e102e).

/** The work a buyer's account has open under its contract at one coordinate, for the count kept in ./work-open.ts. */
export async function listOpenWorkOf(storage: Storage, slot: { consumerGaii: string; ext: string; action: string }): Promise<Array<Pick<AgentWork, 'workId' | 'createdAt'>>> {
  const owner = localAccountName(slot.consumerGaii);
  const out: Array<Pick<AgentWork, 'workId' | 'createdAt'>> = [];
  for await (const items of readWorkRows(storage, [WORK_TAG.consumer(owner)])) {
    for (const w of items) {
      if (w.consumerOwner === owner && w.ext === slot.ext && w.action === slot.action && (w.state === 'open' || w.state === 'delivering')) {
        out.push({ workId: w.workId, createdAt: w.createdAt });
      }
    }
  }
  return out;
}

/**
 * How many bytes of inputs and outputs one list answers. A party's list grows with what others send it, and
 * at a memory value each, a few hundred items would take the memory of the whole process.
 */
export const LIST_BYTES = 32 * 1024 * 1024;

type Party = 'consumerOwner' | 'providerOwner';
const partyTag = (owner: string, party: Party): string => (party === 'providerOwner' ? WORK_TAG.provider(owner) : WORK_TAG.consumer(owner));

/**
 * A party's work, newest first. A work item names its parties by account name, and an erased name is free for
 * the next person: what was started before the present account was made is the earlier holder's, with their
 * inputs and answers in it (services/metered/holder.ts, the rule the contracts and the proposals follow).
 * Every item is listed. Past LIST_BYTES the older ones come without their input and output (`valuesLeftOut`).
 */
async function listWorkOf(storage: Storage, owner: string, party: Party, listBytes: number): Promise<AgentWork[]> {
  const since = await heldSince(storage, owner);
  const tag = partyTag(owner, party);
  const whole = new Set<string>();
  let bytes = 0;
  for (const row of (await findWork(storage, [tag])).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))) {
    bytes += row.byteSize;
    if (bytes > listBytes) break;
    whole.add(row.key);
  }
  const out: AgentWork[] = [];
  for await (const items of readWorkRows(storage, [tag])) {
    for (const w of items) {
      if (w[party] !== owner || new Date(w.createdAt).getTime() < since) continue;
      out.push(whole.has(workKey(w.workId)) ? w : { ...w, input: null, output: null, valuesLeftOut: true });
    }
  }
  return out.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}

/** One work item of a party, whole, or null when there is none of that id that is the party's. */
export async function workOf(storage: Storage, owner: string, party: 'consumer' | 'provider', id: string): Promise<AgentWork | null> {
  const w = await getWork(storage, id);
  if (!w || !w.workId || w[party === 'provider' ? 'providerOwner' : 'consumerOwner'] !== owner) return null;
  return new Date(w.createdAt).getTime() >= await heldSince(storage, owner) ? w : null;
}

export const listWorkByConsumer = (storage: Storage, owner: string, listBytes = LIST_BYTES): Promise<AgentWork[]> =>
  listWorkOf(storage, owner, 'consumerOwner', listBytes);

export const listWorkByProvider = (storage: Storage, owner: string, listBytes = LIST_BYTES): Promise<AgentWork[]> =>
  listWorkOf(storage, owner, 'providerOwner', listBytes);

/**
 * The wire shape of one work item, for POST /v1/exchange/work*, GET /v1/exchange/work and the
 * aimeat_exchange_work* MCP tools. One shape, so the REST route and the MCP tool cannot disagree
 * about a field again (the REST copy had no ai_provenance_id).
 *
 * `ai_provenance` carries the record itself. The record is private, because the delivery is: GET
 * /v1/provenance/:id answers 404 to everyone but its owner, so a bare id told the buyer that a
 * record existed and gave them no way to read it. Whoever may read the work item may know how its
 * answer was made, which is the same contract loadServedProvenance() states.
 */
export type WorkView = Record<string, unknown>;

function workViewOf(w: AgentWork, prov: AiProvenanceItemBlock | Record<string, never>): WorkView {
  return {
    work_id: w.workId, offering_id: w.offeringId, consumer: w.consumerGaii, provider: w.providerGhii,
    agent: w.agentGaii, task_type: w.taskType, ext: w.ext, action: w.action, input: w.input, output: w.output,
    note: w.note, state: w.state, unit: w.unit, currency: w.currency, charged_units: w.chargedUnits,
    // Absent until delivery, and absent is UNSTATED, never a claim that a person wrote it.
    ...(w.aiProvenanceId ? { ai_provenance_id: w.aiProvenanceId } : {}),
    ...prov,
    created_at: w.createdAt, delivered_at: w.deliveredAt,
    // The list was too large for every value; the item alone is read with its `work_id`.
    ...(w.valuesLeftOut ? { values_left_out: true } : {}),
  };
}

/** The views of a page of work items, with their records read in one query. */
export async function workViews(storage: Storage, config: AimeatConfig, works: readonly AgentWork[]): Promise<WorkView[]> {
  const byId = await loadServedProvenanceMany(storage, config, works.map(w => w.aiProvenanceId));
  return works.map(w => workViewOf(w, provenanceItemBlock(w.aiProvenanceId ? byId.get(w.aiProvenanceId) : undefined)));
}

/** The view of one work item. */
export async function workView(storage: Storage, config: AimeatConfig, w: AgentWork): Promise<WorkView> {
  return (await workViews(storage, config, [w]))[0];
}

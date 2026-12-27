/**
 * @file src/services/dataspace/owner.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The owner's side of the Dataspace Protocol (plan doc-mvwxcas3dom3, D8.3): the
 *   negotiations of the owner's packages, approving or declining a request that waits, ending an
 *   agreement, and the per-package choice to agree on its own. REST (/v1/dataspace) and the MCP tool
 *   aimeat_dataspace call these functions, so the permission, the checks and the writes are one.
 *
 *   WHO. The owner in person, or a principal of the owner holding party:manage (an agreement makes an
 *   outside party and shares a package with it, which is what that word governs, and no wildcard
 *   carries it). A visitor from another node and the anonymous identity are refused. Every refusal
 *   comes before any write.
 *
 *   DECLINE. A request that waits is terminated, with a termination message to the consumer. An
 *   agreement not yet finalised is terminated the same way. A finalised agreement is ended: its share
 *   and contract end, its transfers are terminated, and the negotiation records `agreementEndedAt`.
 * @structure DataspaceAnswer · DataspaceOwnerCtx · negotiationView · listOwnerNegotiations ·
 *   getOwnerNegotiation · approveNegotiation · declineNegotiation · dataspaceSettings
 * @usage const out = await approveNegotiation(ctx, providerPid); if (!out.ok) render(out);
 * @version-history
 *   2026-12-24 — A priced agreement shows its sale (`sale`): booked, cancelled, paid, returned; a decline answers
 *     the unused paid part it left (`paid_contracts`; Jouni, 2026-12-24).
 *   2026-12-23 — A decline ends the negotiation as it is when the end is written, so one that crosses the
 *     FINALIZED message ends it too; an approval that crosses a stop answers 409 PARTY_STOPPED and the request
 *     still waits (security review portion 48, change-prover round 1).
 *   2026-12-23 — No agreement is made with a stopped participant (409 PARTY_STOPPED, the request still waits, and
 *     the view says `party_stopped`); a second decline of a finalised agreement answers ALREADY_ENDED; a request
 *     whose agreement message failed is on the waiting list (security review portion 48).
 *   2026-12-22 — A priced request that is open shows the price the listing asks now beside the price of the
 *     request, and what the participant gives up of an earlier paid plan (Jouni, 2026-12-22; security review
 *     portion 36, coherence C1 and C4).
 *   2026-11-28 — managerRefusal refuses caller.anonymous, which covers the minted anonymous token (secaudit2026nov26).
 *   2026-11-08 — Reading the negotiations first ends a share-offer agreement whose share reached its
 *     end date (./source-share.ts; secaudit2026nov08 round 14b).
 *   2026-11-08 — An approval that arrives while another one makes the agreement answers 409 NOT_WAITING
 *     and writes nothing (secaudit2026nov08 round 14).
 *   v1.0.0 — 2026-11-01 — Initial (plan doc-mvwxcas3dom3, D8.3).
 */
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import type { CallerContext } from '../caller-context.js';
import { PARTY_MANAGE_SCOPE, partyRefOf, type PartyRecord } from '../parties/contract.js';
import { readParties } from '../parties/store.js';
import { readPointer } from '../datapackage/version-audience.js';
import { PACKAGE_NAME_RE } from '../datapackage-record/contract.js';
import { emitChange } from '../event-bus.js';
import { localAccountName } from '../../utils/gaii.js';
import { givenUpView } from '../exchange/accept.js';
import { datapackageCoordinate } from '../exchange/datapackage.js';
import { getOffering } from '../exchange/market.js';
import { readContractForCall } from '../metered/entitlements.js';
import { givenUpBySale } from '../metered/meter.js';
import { pricedTermsOf } from './catalog.js';
import { findParticipantParty, partyOfParticipant } from './internal/participant.js';
import { agreementStands, locatePid, waitsForOwner, type NegotiationRecord, type TransferRecord } from '../dataspace-record/contract.js';
import { listNegotiations, listTransfers, readNegotiation } from './internal/store.js';
import { ownerAgree } from './negotiation.js';
import type { PaidLeftRow } from '../exchange/product-ended.js';
import { endNegotiation } from './internal/end-final.js';
import { finishSaleCancels, hasSale } from './internal/sale-cancel.js';
import { readOwnerSettings, writeOwnerSettings } from './settings.js';
import { endAgreementsOnEndedSources } from './source-share.js';

export type DataspaceAnswer<T> =
    | { ok: true; data: T }
    | { ok: false; status: number; code: string; message: string };

export interface DataspaceOwnerCtx {
    deps: { storage: Storage; config: AimeatConfig };
    caller: CallerContext;
}

type Refusal = Extract<DataspaceAnswer<never>, { ok: false }>;
const refuse = (status: number, code: string, message: string): Refusal => ({ ok: false, status, code, message });

function managerRefusal(caller: CallerContext): Refusal | null {
    if (caller.visitor || caller.anonymous) return refuse(403, 'FORBIDDEN', 'Dataspace negotiations belong to an account of this node. Sign in to your own account.');
    if (!caller.has(PARTY_MANAGE_SCOPE)) return refuse(403, 'SCOPE_DENIED', `Deciding on dataspace agreements needs the "${PARTY_MANAGE_SCOPE}" permission, which only the owner gives, on the agent's page.`);
    return null;
}

/** The states in which the owner still decides on a priced request. */
const UNDECIDED = ['REQUESTED', 'OFFERED', 'ACCEPTED'];

/**
 * What the owner needs beside the price of a priced request that is still open. The agreement is made at the
 * price of the signed request (Jouni, 2026-12-22), so the view also names what the listing asks now
 * (`listing_price`, null when it is no longer listed) and whether the two differ, and the owner can decline.
 * `gives_up` is what the participant loses of a month or block they paid for earlier on another plan.
 * `party_stopped` is on a request of a participant whose access is stopped: no agreement is made with it until
 * it is resumed, priced or not. `parties` are the owner's parties, read once by the caller.
 */
async function decisionFacts(ctx: DataspaceOwnerCtx, n: NegotiationRecord, parties: PartyRecord[]): Promise<Record<string, unknown>> {
    if (!n.packageName || !UNDECIDED.includes(n.state)) return {};
    const party = partyOfParticipant(parties, n.participantId);
    const stopped = party?.status === 'stopped' ? { party_stopped: true } : {};
    if (!n.priced) return stopped;
    const { storage, config } = ctx.deps;
    const o = await getOffering(storage, n.priced.offeringId);
    const now = o?.state === 'listed' ? pricedTermsOf(o) : null;
    const { amount, currency, model } = n.priced;
    const { ext, action } = datapackageCoordinate(localAccountName(n.ownerGhii), n.packageName);
    const held = party ? await readContractForCall(storage, partyRefOf(localAccountName(n.ownerGhii), party.name, config.nodeId), ext, action) : null;
    const lost = givenUpBySale(held, { model: model === 'per_read' ? 'bundle' : 'subscription', currency }, Date.now());
    return {
        listing_price: now ? { amount: now.amount, currency: now.currency, model: now.model } : null,
        price_changed: !now || now.amount !== amount || now.currency !== currency || now.model !== model,
        ...(lost ? { gives_up: givenUpView(lost) } : {}),
        ...stopped,
    };
}

/**
 * The sale of a priced agreement as the owner reads it. `payment_reference` is what the owner writes into the
 * payment's metadata (`aimeat_reference`), so its report finds the agreement (./sale-refund.ts). `status`:
 * `cancelled`, the buyer ended before it was final and had read nothing; `returned`, the payment went back in full.
 */
function saleView(n: NegotiationRecord): Record<string, unknown> {
    if (!n.sale || !n.agreementId || !hasSale(n)) return {};
    const cancelled = n.saleCancel?.state === 'done' ? n.saleCancel.at : null;
    return {
        sale: {
            amount: n.sale.gross, currency: n.sale.currency, booked_at: n.saleBookedAt ?? null,
            status: n.refundedAt ? 'returned' : cancelled ? 'cancelled' : 'booked',
            payment_reference: n.agreementId, payment: n.salePayment ?? null,
            ...(cancelled ? { cancelled_at: cancelled } : {}), ...(n.refundedAt ? { returned_at: n.refundedAt } : {}),
        },
    };
}

/** A negotiation as the owner reads it. `facts` is what decisionFacts answers for one still open. */
export function negotiationView(n: NegotiationRecord, transfers: TransferRecord[] = [], facts: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        provider_pid: n.providerPid, consumer_pid: n.consumerPid, state: n.state,
        waiting_for_you: waitsForOwner(n),
        participant: n.participantId, auth: n.authMethod, ...(n.dataspace ? { dataspace: n.dataspace } : {}),
        dataset: n.datasetId, package: n.packageName ?? null, offer_id: n.offerId, offer_kind: n.offerKind,
        ...(n.priced ? { price: { amount: n.priced.amount, currency: n.priced.currency, model: n.priced.model, offering_id: n.priced.offeringId, paid_by: 'invoice, outside this server' } } : {}),
        ...facts,
        ...saleView(n),
        policy: n.offer,
        ...(n.agreementId ? { agreement_id: n.agreementId } : {}),
        ...(n.materialised ? { party: n.materialised.partyName, share_id: n.materialised.shareId, ...(n.materialised.entitlementId ? { entitlement_id: n.materialised.entitlementId } : {}) } : {}),
        ...(n.agreementEndedAt ? { agreement_ended_at: n.agreementEndedAt } : {}),
        ...(n.endedReason ? { ended_reason: n.endedReason } : {}),
        ...(n.decidedBy ? { decided_by: n.decidedBy, decided_at: n.decidedAt } : {}),
        ...(n.callbackError ? { callback_error: n.callbackError } : {}),
        created_at: n.createdAt, updated_at: n.updatedAt,
        history: n.history,
        ...(transfers.length ? {
            transfers: transfers.map(t => ({ provider_pid: t.providerPid, consumer_pid: t.consumerPid, state: t.state, token_expires_at: t.tokenExpiresAt ?? null, created_at: t.createdAt, updated_at: t.updatedAt, ...(t.callbackError ? { callback_error: t.callbackError } : {}) })),
        } : {}),
    };
}

/** The negotiation of the caller's account a pid names, or the 404. */
async function ownNegotiation(ctx: DataspaceOwnerCtx, pid: string): Promise<NegotiationRecord | Refusal> {
    const at = locatePid(pid, 'cn');
    const n = at && `${at.owner}@${ctx.deps.config.nodeId}` === ctx.caller.ownerGhii ? await readNegotiation(ctx.deps.storage, ctx.caller.ownerGhii, at.hex) : null;
    return n ?? refuse(404, 'NOT_FOUND', 'You have no dataspace negotiation with that id.');
}
const isRefusal = (v: unknown): v is Refusal => !!v && (v as Refusal).ok === false;

export async function listOwnerNegotiations(ctx: DataspaceOwnerCtx, filter: { state?: string; waiting?: boolean } = {}): Promise<DataspaceAnswer<Record<string, unknown>>> {
    const denied = managerRefusal(ctx.caller);
    if (denied) return denied;
    // A share an agreement stood on may have reached its end date since: that agreement ends first.
    await endAgreementsOnEndedSources(ctx.deps, ctx.caller.ownerGhii);
    await finishSaleCancels(ctx.deps, ctx.caller.ownerGhii);
    let list = await listNegotiations(ctx.deps.storage, ctx.caller.ownerGhii);
    if (filter.state) list = list.filter(n => n.state === filter.state);
    if (filter.waiting) list = list.filter(waitsForOwner);
    const waiting = list.filter(waitsForOwner).length;
    const { parties } = await readParties(ctx.deps.storage, ctx.caller.ownerGhii);
    const facts = await Promise.all(list.map(n => decisionFacts(ctx, n, parties)));
    return { ok: true, data: { negotiations: list.map((n, i) => negotiationView(n, [], facts[i])), total: list.length, waiting_for_you: waiting } };
}

export async function getOwnerNegotiation(ctx: DataspaceOwnerCtx, pid: string): Promise<DataspaceAnswer<Record<string, unknown>>> {
    const denied = managerRefusal(ctx.caller);
    if (denied) return denied;
    await endAgreementsOnEndedSources(ctx.deps, ctx.caller.ownerGhii);
    await finishSaleCancels(ctx.deps, ctx.caller.ownerGhii);
    const n = await ownNegotiation(ctx, pid);
    if (isRefusal(n)) return n;
    const transfers = (await listTransfers(ctx.deps.storage, ctx.caller.ownerGhii)).filter(t => t.negotiationPid === n.providerPid);
    const { parties } = await readParties(ctx.deps.storage, ctx.caller.ownerGhii);
    return { ok: true, data: { negotiation: negotiationView(n, transfers, await decisionFacts(ctx, n, parties)) } };
}

/** The answer to an approval of a participant whose access is stopped. */
const stoppedRefusal = (n: NegotiationRecord, party: PartyRecord | undefined): Refusal => refuse(409, 'PARTY_STOPPED',
    `The access of ${n.participantId} is stopped, so no agreement is made with it. The request still waits. `
    + (party?.stoppedBy === 'operator' ? 'The operator of this server stopped it: ask the operator to resume it, or decline the request.'
        : `Resume the outside party "${party?.name ?? n.participantId}" and approve again, or decline the request.`));

/** Approve a request that waits: the agreement is made and sent. */
export async function approveNegotiation(ctx: DataspaceOwnerCtx, pid: string): Promise<DataspaceAnswer<Record<string, unknown>>> {
    const denied = managerRefusal(ctx.caller);
    if (denied) return denied;
    const n = await ownNegotiation(ctx, pid);
    if (isRefusal(n)) return n;
    if (n.state !== 'REQUESTED' && n.state !== 'ACCEPTED') return refuse(409, 'NOT_WAITING', `This negotiation is ${n.state}; there is nothing to approve.`);
    // A stopped participant could read nothing of what the agreement gives, and would owe its price. The request
    // stays as it is, so the owner resumes the access and approves, or declines.
    const party = await findParticipantParty(ctx.deps.storage, n.ownerGhii, n.participantId);
    if (party?.status === 'stopped') return stoppedRefusal(n, party);
    const { n: after, stopped } = await ownerAgree(ctx.deps, n, ctx.caller.principal);
    // Stopped while this call was making the agreement: the same answer, and the request still waits.
    if (stopped) return stoppedRefusal(n, await findParticipantParty(ctx.deps.storage, n.ownerGhii, n.participantId));
    if (!after) return refuse(404, 'NOT_FOUND', 'The negotiation is gone.');
    // Another approval (a second press, or the agent and the owner together) is making this agreement now.
    if ((after.state === 'REQUESTED' || after.state === 'ACCEPTED') && after.agreeing) {
        return refuse(409, 'NOT_WAITING', 'Another approval of this request is making the agreement now. Read the negotiation again in a moment.');
    }
    // VERIFIED or FINALIZED: the consumer took the agreement and answered it before this call was done.
    if (!agreementStands(after)) {
        return refuse(after.state === 'TERMINATED' ? 409 : 502, after.state === 'TERMINATED' ? 'AGREEMENT_REFUSED' : 'CALLBACK_FAILED',
            after.state === 'TERMINATED' ? `The agreement could not be made: ${after.endedReason ?? 'see the negotiation'}.` : `The consumer did not take the agreement: ${after.callbackError ?? 'no answer'}. The request still waits; try again later.`);
    }
    return { ok: true, data: { negotiation: negotiationView(after), say: `${after.participantId} can now pull "${after.packageName}" once its connector finishes the negotiation. You can end the agreement at any time, and the next read is refused.` } };
}

/** Decline a request, terminate an agreement not yet finalised, or end a finalised one. */
export async function declineNegotiation(ctx: DataspaceOwnerCtx, pid: string, reason?: string): Promise<DataspaceAnswer<Record<string, unknown>>> {
    const denied = managerRefusal(ctx.caller);
    if (denied) return denied;
    const n = await ownNegotiation(ctx, pid);
    if (isRefusal(n)) return n;
    const why = (reason ?? '').trim().slice(0, 300) || 'The owner declined.';
    // The state it is in when the end is written decides how it ends (./end-final.ts), not the one read above. Another
    // decline, or the end of the share it stood on, may end it at the same moment: one of them does.
    let owed: PaidLeftRow[] = [];
    const ended = await endNegotiation(ctx.deps, n, {
        why, code: 'DECLINED', by: 'owner', decidedBy: ctx.caller.principal, finalShareReason: 'dsp-ended-by-owner', onOwed: rows => { owed = rows; },
    });
    if (!ended) return refuse(409, 'ALREADY_ENDED', 'This negotiation has ended already.');
    const after = await readNegotiation(ctx.deps.storage, n.ownerGhii, locatePid(n.providerPid, 'cn')!.hex);
    return {
        ok: true, data: {
            negotiation: negotiationView(after ?? ended), paid_contracts: owed,
            ...(owed.length ? { say: 'The buyer had paid for more of this agreement than they used, and paid_contracts says how much. The server moves no money: return the unused part, or agree on it with the buyer. The record of it is in your memory under commerce.undelivered.' } : {}),
        },
    };
}

/** Read the per-package choices, or set one: { package, auto_agree: true | false | null }. */
export async function dataspaceSettings(ctx: DataspaceOwnerCtx, body?: Record<string, unknown>): Promise<DataspaceAnswer<Record<string, unknown>>> {
    const denied = managerRefusal(ctx.caller);
    if (denied) return denied;
    const { storage } = ctx.deps;
    if (body && body.package !== undefined) {
        const pkg = typeof body.package === 'string' ? body.package.trim() : '';
        if (!PACKAGE_NAME_RE.test(pkg)) return refuse(400, 'INVALID_INPUT', 'package is the name of one of your data packages.');
        const auto = body.auto_agree;
        if (auto !== true && auto !== false && auto !== null) return refuse(400, 'INVALID_INPUT', 'auto_agree is true (agree at once on an offer within the published policy), false (wait for you), or null (back to the default, wait).');
        const pointer = await readPointer(ctx.deps, ctx.caller.ownerGhii, pkg);
        if (!pointer?.contentHash && auto !== null) return refuse(404, 'NOT_FOUND', `You have no data package called "${pkg}".`);
        await writeOwnerSettings(storage, ctx.caller.ownerGhii, pkg, auto as boolean | null, ctx.caller.principal);
        emitChange('dataspace', ctx.caller.ownerGhii);
    }
    const s = await readOwnerSettings(storage, ctx.caller.ownerGhii);
    return {
        ok: true, data: {
            packages: Object.entries(s.packages).map(([name, p]) => ({ package: name, auto_agree: p.autoAgree, updated_at: p.updatedAt, updated_by: p.updatedBy })),
            default: 'A package that is not listed waits for your approval of each agreement. A priced offer always waits, because the price is paid outside this server.',
            enabled: ctx.deps.config.dataspaceEnabled === true,
        },
    };
}

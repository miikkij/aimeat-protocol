/**
 * @file src/services/dataspace/negotiation.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The provider side of DSP 2025-1 contract negotiation (plan doc-mvwxcas3dom3, D8.3): the
 *   consumer's messages, the state machine, and what the provider does next.
 *
 *   THE CONSUMER'S MESSAGES. A request opens a negotiation in REQUESTED (201) when its offer is one this
 *   node published for the target dataset to this participant; a counter-offer moves OFFERED to
 *   REQUESTED; the ACCEPTED event moves OFFERED to ACCEPTED, and only when the offer on the table was the
 *   provider's; the verification moves AGREED to VERIFIED; a termination moves any live state to
 *   TERMINATED. Anything else is 400 with a ContractNegotiationError and changes nothing. A negotiation of
 *   another participant, or one that does not exist, is 404 (DSP: unauthorized access is 404).
 *
 *   WHAT THE PROVIDER DOES NEXT, after the answer is sent (./callbacks.ts later):
 *     on a request   agree at once when the owner set the package to agree on its own and the offer is
 *                    free (an open or a share offer); otherwise the request waits for the owner, who is
 *                    told (account event `dataspace_request`) and approves or declines (./owner.ts). A
 *                    priced offer always waits: DSP moves no money (./agreement.ts).
 *     on agreeing    one call claims the record (`agreeing`), so two approvals that arrive together make
 *                    one agreement; then the agreement materialises (./agreement.ts), then the record is
 *                    AGREED, then the ContractAgreementMessage goes out. The record moves before the
 *                    send, because the consumer answers the agreement with its verification at once.
 *                    After the send the record is read again: an agreement still AGREED that the consumer
 *                    did not take is undone and the request waits for the owner; one the consumer
 *                    verified stands, whatever it answered; one it terminated has ended already.
 *     on VERIFIED    the FINALIZED event, after the sale of a priced agreement is booked (./steps.ts).
 *   In the TCK mode a TCK dataset follows its scripted reactions instead (./tck.ts).
 * @structure DspAnswer · requestNegotiation · readNegotiationFor · counterOffer · negotiationEvent ·
 *   verifyAgreement · terminateNegotiation · providerAgree · ownerAgree · providerOffer · locateNegotiation
 * @usage const out = await requestNegotiation(deps, participant, req.body); res.status(out.status).json(out.body);
 * @version-history
 *   2026-12-24 — A consumer who ends a priced agreement before it is final and has read nothing owes nothing:
 *     the sale and the operator's fee are cancelled (./sale-cancel.ts; Jouni, 2026-12-24).
 *   2026-12-23 — An approval first ends what a stopped call left of the same agreement; one that crosses a stop of
 *     the participant leaves the request waiting; a termination is ./end-final.ts, one transaction; a request is
 *     counted and written under one lock (security review portion 48, change-prover round 1).
 *   2026-12-23 — An agreement is undone or kept by what its record says after the message, not by the
 *     consumer's answer alone; a request whose agreement message failed waits for the owner again; a stopped
 *     participant is refused; the record moves and the sale are in ./steps.ts, the room in ./room.ts and the
 *     owner's events in ./owner-events.ts (security review portion 48).
 *   2026-11-08 — providerTerminate takes EndOptions and answers whether it moved the record
 *     (secaudit2026nov08 round 14b, ./source-share.ts).
 *   2026-11-08 — providerAgree claims the record before it materialises, so a second approval that
 *     arrives meanwhile writes nothing; a call that loses the move takes back only its own addition to
 *     the contract slot (secaudit2026nov08 round 14).
 *   v1.1.0 — 2026-11-02 — The sale of a priced agreement is booked after the consumer took the
 *     agreement, once (secaudit2026nov02d round 13).
 *   v1.0.2 — 2026-11-02 — A share offer records the pinned version of its share (secaudit2026nov02d
 *     round 13).
 *   v1.0.1 — 2026-11-02 — A new request asks the process room (./settings.ts processRoomRefusal): ended
 *     processes take none, one participant a share only (secaudit2026nov02d round 13).
 *   v1.0.0 — 2026-11-01 — Initial (plan doc-mvwxcas3dom3, D8.3).
 */
import { randomUUID } from 'node:crypto';
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { emitChange } from '../event-bus.js';
import { localAccountName } from '../../utils/gaii.js';
import { UNCHANGED } from '../record-cas.js';
import {
    NEGOTIATION_TERMINAL, agreementIdOf, agreementStands, dspBody, locatePid, negotiationAck,
    negotiationError, negotiationNext, negotiationPid, newProcessHex, parseDatasetId, waitsForOwner, withHistory,
    type NegotiationRecord, type NegotiationState,
} from '../dataspace-record/contract.js';
import { datasetFor, offerById, type OfferEntry } from './catalog.js';
import { agreementOf } from './internal/policy.js';
import { clearUnfinished, endOwnShare, materialiseAgreement } from './internal/agreement.js';
import { callbackAllowed, later, sendCallback } from './internal/callbacks.js';
import { changeNegotiation, createNegotiation, readNegotiation, sweepArchive } from './internal/store.js';
import { autoAgreeFor, nodeParticipantId, tckModeOn } from './settings.js';
import { agreeingNow, bookSaleOnce, cbUrl, move, moveBack, providerFinalize, to } from './internal/steps.js';
import { endInOneAct, providerTerminate } from './internal/end-final.js';
import { finishSaleCancel, markSaleCancel } from './internal/sale-cancel.js';
import { isVouched, openInRoom } from './internal/room.js';
import { tellOwner } from './internal/owner-events.js';
import { findParticipantParty } from './internal/participant.js';
import { negotiationScript, tckDataset, tckOwnerGhii } from './tck.js';
import type { Participant } from './verifier.js';

type Deps = { storage: Storage; config: AimeatConfig };
export interface DspAnswer { status: number; body: Record<string, unknown> }

const FIRST_STEP_MS = 300;
const NEXT_STEP_MS = 1000;
const bad = (n: { providerPid?: string; consumerPid?: string }, code: string, reason: string, status = 400): DspAnswer =>
    ({ status, body: negotiationError(n.providerPid ?? '', n.consumerPid ?? '', code, reason) });
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** The owner and record hex a provider pid names, or null (any other pid is 404). */
export function locateNegotiation(pid: string, nodeId: string): { ownerGhii: string; hex: string } | null {
    const at = locatePid(pid, 'cn');
    return at ? { ownerGhii: `${at.owner}@${nodeId}`, hex: at.hex } : null;
}

/** The negotiation this participant may act on, or the 404 answer. */
async function own(deps: Deps, participant: Participant, pid: string, consumerPid = ''): Promise<{ n: NegotiationRecord; hex: string } | DspAnswer> {
    const at = locateNegotiation(pid, deps.config.nodeId);
    const n = at ? await readNegotiation(deps.storage, at.ownerGhii, at.hex) : null;
    if (!at || !n || n.participantId !== participant.id) return bad({ providerPid: pid, consumerPid }, 'NOT_FOUND', 'No such negotiation for this participant.', 404);
    return { n, hex: at.hex };
}
const isAnswer = (v: unknown): v is DspAnswer => !!v && typeof (v as DspAnswer).status === 'number';

/** Send the provider's offer (TCK scripts only: this node publishes its offers in the catalog). */
export async function providerOffer(deps: Deps, n: NegotiationRecord): Promise<void> {
    const moved = await move(deps, n, ['REQUESTED'], 'OFFERED', 'offer', 'provider', { lastOfferFrom: 'provider' });
    if (!moved) return;
    const out = await sendCallback(deps.config, to(n), cbUrl(n, 'offers'), dspBody('ContractOfferMessage', {
        providerPid: n.providerPid, consumerPid: n.consumerPid, offer: { ...n.offer, target: n.datasetId },
    }));
    if (!out.ok) await moveBack(deps, n, 'REQUESTED', 'OFFERED', out.error, { lastOfferFrom: 'consumer' });
}

/**
 * Claim the record for one call that makes its agreement, before anything is written for it: the
 * record is still REQUESTED or ACCEPTED and no other call holds a fresh claim. Answers the claim, or
 * null when another call makes the agreement or the record moved on. `unfinished`: the record held the
 * claim of a call that stopped, so what that call made or did not take back is still there.
 */
async function claimAgreeing(deps: Deps, n: NegotiationRecord, hex: string): Promise<{ claim: string; unfinished: boolean } | null> {
    const claim = randomUUID();
    let won = false;
    let unfinished = false;
    await changeNegotiation(deps.storage, n.ownerGhii, hex, cur => {
        won = false;
        if (cur.state !== 'REQUESTED' && cur.state !== 'ACCEPTED') return UNCHANGED;
        if (agreeingNow(cur)) return UNCHANGED;
        won = true;
        unfinished = !!cur.agreeing;
        return { ...cur, agreeing: { claim, at: new Date().toISOString() } };
    });
    return won ? { claim, unfinished } : null;
}

/** Agree as the owner. `stopped`: the participant's access is stopped, so nothing was made and the request still waits. */
export const ownerAgree = (deps: Deps, n: NegotiationRecord, decidedBy: string): Promise<{ n: NegotiationRecord | null; stopped?: boolean }> =>
    agree(deps, n, 'owner', decidedBy);

/** Agree: claim, materialise, move to AGREED, send the agreement. Answers the record as it stands after. */
export async function providerAgree(deps: Deps, n: NegotiationRecord, by: 'provider' | 'owner', decidedBy?: string): Promise<NegotiationRecord | null> {
    return (await agree(deps, n, by, decidedBy)).n;
}

const NOT_MADE = 'dsp-agreement-not-made';

async function agree(deps: Deps, n: NegotiationRecord, by: 'provider' | 'owner', decidedBy?: string): Promise<{ n: NegotiationRecord | null; stopped?: boolean }> {
    if (n.state !== 'REQUESTED' && n.state !== 'ACCEPTED') return { n };
    const hex = locatePid(n.providerPid, 'cn')!.hex;
    const asItStands = async () => ({ n: await readNegotiation(deps.storage, n.ownerGhii, hex) });
    // One call makes the agreement: a second approval that arrives meanwhile writes nothing.
    const won = await claimAgreeing(deps, n, hex);
    if (!won) return asItStands();
    const { claim } = won;
    if (won.unfinished) await clearUnfinished(deps, n, NOT_MADE);
    const agreementId = agreementIdOf(localAccountName(n.ownerGhii), hex);
    const made = await materialiseAgreement(deps, { ...n, agreementId });
    if (!made.ok) {
        if (made.code === 'PARTY_STOPPED' && by === 'owner') {
            // Stopped after the owner's call looked (./owner.ts). The contract may be written already, so what
            // was made ends before the claim goes, and the owner decides again. A call that took over after this
            // one's claim ran out made the same agreement, or clears it itself: its share and block stay.
            const mine = (await readNegotiation(deps.storage, n.ownerGhii, hex))?.agreeing?.claim === claim;
            if (mine) await clearUnfinished(deps, n, NOT_MADE);
            await releaseClaim(deps, n, hex, claim);
            return { ...await asItStands(), stopped: true };
        }
        // Ends what was made before the refusal too, because the record holds this call's claim (./end-final.ts).
        await providerTerminate(deps, n, made.code, made.message, by);
        return asItStands();
    }
    const agreement = agreementOf(agreementId, n.offer, { target: n.datasetId, assigner: nodeParticipantId(deps.config), assignee: n.participantId });
    const moved = await move(deps, n, ['REQUESTED', 'ACCEPTED'], 'AGREED', 'agreement', by, {
        agreementId, agreement, waitingForOwner: false, agreeing: undefined, callbackError: undefined,
        ...(made.value ? { materialised: made.value } : {}), ...(made.sale ? { sale: made.sale } : {}),
        ...(decidedBy ? { decidedBy, decidedAt: new Date().toISOString() } : {}),
    }, cur => cur.agreeing?.claim === claim);
    if (!moved) {
        // Terminated meanwhile, or another call took over after this call's claim ran out: what this call
        // made ends again. The other call's agreement has the same id, so the contract holds its month or
        // block once whichever of the two added it, and only this call's own share is taken back. A request that
        // ended keeps the claim it had, and no call makes an agreement of it any more.
        const cur = await readNegotiation(deps.storage, n.ownerGhii, hex);
        if (made.value && cur && (agreementStands(cur) || (cur.state !== 'TERMINATED' && agreeingNow(cur)))) await endOwnShare(deps, n.ownerGhii, made.value.shareId, 'dsp-terminated');
        else if (made.value) await clearUnfinished(deps, { ...n, materialised: made.value }, 'dsp-terminated');
        return asItStands();
    }
    const out = await sendCallback(deps.config, to(n), cbUrl(n, 'agreement'), dspBody('ContractAgreementMessage', {
        providerPid: n.providerPid, consumerPid: n.consumerPid, agreement,
    }));
    // The consumer's answer to the message is one proof; what it sent meanwhile is another. The record says
    // which: AGREED is an agreement it did not take, VERIFIED or FINALIZED one it took, and TERMINATED one
    // whose end the termination undid already (terminateNegotiation).
    if (!out.ok && await undoAgreed(deps, moved, n.state, claim, out.error)) return asItStands();
    const taken = await readNegotiation(deps.storage, n.ownerGhii, hex);
    if (made.value && taken && agreementStands(taken)) {
        await bookSaleOnce(deps, taken);
        await tellOwner(deps, taken, 'contract_started', by);
    }
    return asItStands();
}

/** Take this call's claim off the record: nothing it made is left, and a request nobody scripted waits for the owner. */
async function releaseClaim(deps: Deps, n: NegotiationRecord, hex: string, claim: string): Promise<void> {
    await changeNegotiation(deps.storage, n.ownerGhii, hex, cur => (cur.agreeing?.claim === claim
        ? { ...cur, agreeing: undefined, ...(cur.state === 'REQUESTED' && !cur.tck ? { waitingForOwner: true } : {}) } : UNCHANGED));
    emitChange('dataspace', n.ownerGhii);
}

/**
 * Take back an agreement the consumer did not take: the record goes back to where it was and waits for the
 * owner, and what the agreement made ends. The record goes first and keeps this call's claim, so neither a
 * verification nor another approval meets a half-ended agreement. When the process stops before the claim is
 * taken off, the next approval finds it and ends what is left first (claimAgreeing). False: the consumer moved
 * the record.
 */
async function undoAgreed(deps: Deps, n: NegotiationRecord, was: NegotiationState, claim: string, error: string): Promise<boolean> {
    const back = await moveBack(deps, n, was, 'AGREED', error, {
        agreeing: { claim, at: new Date().toISOString() }, agreementId: undefined, agreement: undefined, materialised: undefined, sale: undefined,
    });
    if (!back) return false;
    if (n.materialised) await clearUnfinished(deps, n, 'dsp-callback-failed');
    await releaseClaim(deps, n, locatePid(n.providerPid, 'cn')!.hex, claim);
    return true;
}

/** The offer of a request: the one published for the dataset to this participant, or the refusal. */
async function offerFor(deps: Deps, participant: Participant, target: string, offerId: string):
    Promise<{ ok: true; owner: string; entry: OfferEntry; packageName?: string; tck?: string } | { ok: false; code: string; reason: string; status: number }> {
    if (tckModeOn(deps.config) && negotiationScript(target)) {
        const ds = tckDataset(target)!;
        return { ok: true, owner: tckOwnerGhii(deps.config.nodeId), entry: { ...ds.offers[0]!, offer: { ...ds.offers[0]!.offer, '@id': offerId || ds.offers[0]!.offer['@id'] } }, tck: target };
    }
    if (!parseDatasetId(target)) return { ok: false, status: 400, code: 'UNKNOWN_DATASET', reason: 'offer.target is not a dataset of this server.' };
    const ds = await datasetFor(deps, participant, target);
    if (!ds) return { ok: false, status: 400, code: 'UNKNOWN_DATASET', reason: 'offer.target is not a dataset this server offers you.' };
    const entry = offerById(ds, offerId);
    if (!entry) return { ok: false, status: 400, code: 'UNKNOWN_OFFER', reason: 'offer.@id is not an offer this server published for that dataset. Read the dataset from the catalog and send one of its offers.' };
    return { ok: true, owner: ds.ownerGhii, entry, packageName: ds.name };
}

/** POST /negotiations/request: the consumer's first ContractRequestMessage. */
export async function requestNegotiation(deps: Deps, participant: Participant, msg: Record<string, unknown>): Promise<DspAnswer> {
    const consumerPid = str(msg.consumerPid);
    if (msg['@type'] !== 'ContractRequestMessage' || !consumerPid) return bad({ consumerPid }, 'INVALID_MESSAGE', 'A ContractRequestMessage with consumerPid is expected.');
    if (msg.providerPid !== undefined) return bad({ consumerPid }, 'INVALID_MESSAGE', 'The first request carries no providerPid; a counter-offer goes to /negotiations/{providerPid}/request.');
    if (!callbackAllowed(deps.config, msg.callbackAddress)) return bad({ consumerPid }, 'INVALID_CALLBACK', 'callbackAddress is an https URL this server can reach.');
    const offer = (msg.offer ?? {}) as Record<string, unknown>;
    const target = str(offer.target);
    const offerId = str(offer['@id']);
    if (!target || !offerId) return bad({ consumerPid }, 'INVALID_MESSAGE', 'offer carries its @id and its target, the dataset id.');
    const found = await offerFor(deps, participant, target, offerId);
    if (!found.ok) return bad({ consumerPid }, found.code, found.reason, found.status);
    if (!found.tck && (await findParticipantParty(deps.storage, found.owner, participant.id))?.status === 'stopped') {
        return bad({ consumerPid }, 'PARTY_STOPPED', 'This provider has stopped your access, so it takes no request from you now. Ask the provider to resume it.');
    }

    await sweepArchive(deps.storage, found.owner);
    // A named share is the owner's own choice of this participant, so its request does not count as a newcomer's.
    const asker = { id: participant.id, chosen: isVouched(participant) || found.entry.kind === 'share' };
    const hex = newProcessHex();
    const now = new Date().toISOString();
    const n: NegotiationRecord = {
        providerPid: negotiationPid(localAccountName(found.owner), hex), consumerPid, state: 'REQUESTED', ownerGhii: found.owner,
        participantId: participant.id, authMethod: participant.method, ...(participant.dataspace ? { dataspace: participant.dataspace } : {}),
        callbackAddress: msg.callbackAddress as string, datasetId: target, ...(found.packageName ? { packageName: found.packageName } : {}),
        offerId, offerKind: found.entry.kind, offer: found.entry.offer, ...(found.entry.ref ? { offerRef: found.entry.ref } : {}),
        ...(found.entry.kind === 'share' ? { terms: {
            purpose: found.entry.purpose, expires: found.entry.expires ?? null, ...(found.entry.pinnedVersion ? { pinnedVersion: found.entry.pinnedVersion } : {}),
        } } : {}),
        ...(found.entry.priced ? { priced: found.entry.priced } : {}),
        lastOfferFrom: 'consumer', ...(found.tck ? { tck: found.tck } : {}),
        history: [{ at: now, event: 'request', from: '', to: 'REQUESTED', by: 'consumer' }], createdAt: now, updatedAt: now,
    };
    const refused = await openInRoom(deps, found.owner, asker, 'negotiations', () => createNegotiation(deps.storage, n, hex));
    if (refused) return bad({ consumerPid }, refused.code, refused.reason, refused.status);
    emitChange('dataspace', n.ownerGhii);
    later(() => afterRequest(deps, n), FIRST_STEP_MS);
    return { status: 201, body: negotiationAck(n) };
}

/** What the provider does after a request. */
async function afterRequest(deps: Deps, n: NegotiationRecord): Promise<void> {
    if (n.tck) {
        const s = negotiationScript(n.tck)!;
        if (s.onRequest === 'offer') {
            await providerOffer(deps, n);
            if (s.terminateAfterOffer) {
                await new Promise(r => setTimeout(r, NEXT_STEP_MS));
                const cur = await readNegotiation(deps.storage, n.ownerGhii, locatePid(n.providerPid, 'cn')!.hex);
                if (cur) await providerTerminate(deps, cur, 'TCK', 'Scripted termination after the offer.', 'provider');
            }
        } else if (s.onRequest === 'agree') await providerAgree(deps, n, 'provider');
        else if (s.onRequest === 'terminate') await providerTerminate(deps, n, 'TCK', 'Scripted termination of the request.', 'provider');
        return;
    }
    const free = n.offerKind === 'open' || n.offerKind === 'share';
    if (free && n.packageName && await autoAgreeFor(deps.storage, n.ownerGhii, n.packageName)) {
        const after = await providerAgree(deps, n, 'provider');
        // The consumer did not take the agreement: the request waits for the owner now, who is told as of any other.
        if (after && waitsForOwner(after)) await tellOwner(deps, after, 'dataspace_request', 'provider');
        return;
    }
    let waits = false;
    await changeNegotiation(deps.storage, n.ownerGhii, locatePid(n.providerPid, 'cn')!.hex, cur => {
        waits = cur.state === 'REQUESTED';
        return waits ? { ...cur, waitingForOwner: true } : UNCHANGED;
    });
    if (!waits) return;
    await tellOwner(deps, n, 'dataspace_request', 'provider');
    emitChange('dataspace', n.ownerGhii);
}

/** GET /negotiations/:pid */
export async function readNegotiationFor(deps: Deps, participant: Participant, pid: string): Promise<DspAnswer> {
    const o = await own(deps, participant, pid);
    return isAnswer(o) ? o : { status: 200, body: negotiationAck(o.n) };
}

/** Apply one consumer message's transition. Answers the record or the 400 of a transition the state does not allow. */
async function consumerMove(...of: Parameters<typeof consumerWrite>): ReturnType<typeof consumerWrite> {
    const moved = await consumerWrite(...of);
    if (moved.ok) emitChange('dataspace', moved.n.ownerGhii);
    return moved;
}

/** The write of consumerMove alone, for a transaction (terminateNegotiation). */
async function consumerWrite(deps: Deps, n: NegotiationRecord, hex: string, msg: 'counter' | 'accepted' | 'verification' | 'termination', extra: (cur: NegotiationRecord) => Partial<NegotiationRecord> = () => ({})): Promise<{ ok: true; n: NegotiationRecord } | { ok: false; answer: DspAnswer }> {
    let refusedIn: NegotiationState | null = null;
    const after = await changeNegotiation(deps.storage, n.ownerGhii, hex, cur => {
        const next = negotiationNext(cur.state, msg);
        if (!next) { refusedIn = cur.state; return UNCHANGED; }
        refusedIn = null;
        return withHistory({ ...cur, ...extra(cur), state: next }, { event: msg, from: cur.state, to: next, by: 'consumer' });
    });
    if (refusedIn) return { ok: false, answer: bad(n, 'INVALID_STATE', `A ${msg} is not allowed in state ${refusedIn}.`) };
    return { ok: true, n: after! };
}

/** The pids of a message must match the negotiation it was sent to. */
function pidsMatch(n: NegotiationRecord, msg: Record<string, unknown>): boolean {
    return (msg.providerPid === undefined || msg.providerPid === n.providerPid) && (msg.consumerPid === undefined || msg.consumerPid === n.consumerPid);
}

/** POST /negotiations/:pid/request: a counter-offer. */
export async function counterOffer(deps: Deps, participant: Participant, pid: string, msg: Record<string, unknown>): Promise<DspAnswer> {
    const o = await own(deps, participant, pid, str(msg.consumerPid));
    if (isAnswer(o)) return o;
    if (msg['@type'] !== 'ContractRequestMessage' || !pidsMatch(o.n, msg)) return bad(o.n, 'INVALID_MESSAGE', 'A ContractRequestMessage with this negotiation\'s pids is expected.');
    if (msg.callbackAddress !== undefined) return bad(o.n, 'INVALID_MESSAGE', 'A counter-offer carries providerPid and no callbackAddress.');
    const moved = await consumerMove(deps, o.n, o.hex, 'counter', () => ({ lastOfferFrom: 'consumer' }));
    if (!moved.ok) return moved.answer;
    if (moved.n.tck && negotiationScript(moved.n.tck)?.onCounter === 'terminate') {
        later(() => providerTerminate(deps, moved.n, 'TCK', 'Scripted termination of the counter-offer.', 'provider'), FIRST_STEP_MS);
    } else if (!moved.n.tck) {
        // This node does not negotiate terms: its offers are the published ones. A counter-offer waits for the owner.
        later(() => afterRequest(deps, moved.n), FIRST_STEP_MS);
    }
    return { status: 200, body: negotiationAck(moved.n) };
}

/** POST /negotiations/:pid/events: the consumer's ACCEPTED (a FINALIZED from a consumer is 400). */
export async function negotiationEvent(deps: Deps, participant: Participant, pid: string, msg: Record<string, unknown>): Promise<DspAnswer> {
    const o = await own(deps, participant, pid, str(msg.consumerPid));
    if (isAnswer(o)) return o;
    if (msg['@type'] !== 'ContractNegotiationEventMessage' || !pidsMatch(o.n, msg)) return bad(o.n, 'INVALID_MESSAGE', 'A ContractNegotiationEventMessage with this negotiation\'s pids is expected.');
    const ev = str(msg.eventType).replace(/^.*[/:]/, '');
    if (ev !== 'ACCEPTED') return bad(o.n, 'INVALID_EVENT', 'A consumer sends the ACCEPTED event only; FINALIZED is the provider\'s.');
    if (o.n.lastOfferFrom !== 'provider') return bad(o.n, 'INVALID_STATE', 'The offer on the table is the consumer\'s own; it is not accepted with an event.');
    const moved = await consumerMove(deps, o.n, o.hex, 'accepted');
    if (!moved.ok) return moved.answer;
    const script = moved.n.tck ? negotiationScript(moved.n.tck) : null;
    const next = script ? script.onAccepted : 'agree';
    if (next === 'agree') later(() => providerAgree(deps, moved.n, 'provider'), FIRST_STEP_MS);
    else if (next === 'terminate') later(() => providerTerminate(deps, moved.n, 'TCK', 'Scripted termination after ACCEPTED.', 'provider'), FIRST_STEP_MS);
    return { status: 200, body: negotiationAck(moved.n) };
}

/** POST /negotiations/:pid/agreement/verification */
export async function verifyAgreement(deps: Deps, participant: Participant, pid: string, msg: Record<string, unknown>): Promise<DspAnswer> {
    const o = await own(deps, participant, pid, str(msg.consumerPid));
    if (isAnswer(o)) return o;
    if (msg['@type'] !== 'ContractAgreementVerificationMessage' || !pidsMatch(o.n, msg)) return bad(o.n, 'INVALID_MESSAGE', 'A ContractAgreementVerificationMessage with this negotiation\'s pids is expected.');
    const moved = await consumerMove(deps, o.n, o.hex, 'verification');
    if (!moved.ok) return moved.answer;
    const script = moved.n.tck ? negotiationScript(moved.n.tck) : null;
    if (script?.onVerified === 'terminate') later(() => providerTerminate(deps, moved.n, 'TCK', 'Scripted termination after the verification.', 'provider'), FIRST_STEP_MS);
    else later(() => providerFinalize(deps, moved.n), FIRST_STEP_MS);
    return { status: 200, body: negotiationAck(moved.n) };
}

/** POST /negotiations/:pid/termination: the consumer ends the negotiation, and with it what an agreement made. */
export async function terminateNegotiation(deps: Deps, participant: Participant, pid: string, msg: Record<string, unknown>): Promise<DspAnswer> {
    const o = await own(deps, participant, pid, str(msg.consumerPid));
    if (isAnswer(o)) return o;
    if (msg['@type'] !== 'ContractNegotiationTerminationMessage' || !pidsMatch(o.n, msg)) return bad(o.n, 'INVALID_MESSAGE', 'A ContractNegotiationTerminationMessage with this negotiation\'s pids is expected.');
    if (NEGOTIATION_TERMINAL.includes(o.n.state)) return bad(o.n, 'INVALID_STATE', `The negotiation is ${o.n.state}; nothing is left to terminate.`);
    const reason = Array.isArray(msg.reason) ? msg.reason.map(r => (typeof r === 'string' ? r : JSON.stringify(r))).join('; ').slice(0, 500) : '';
    let refusal: DspAnswer | null = null;
    const ended = await endInOneAct(deps, async () => {
        const moved = await consumerWrite(deps, o.n, o.hex, 'termination', cur => ({ waitingForOwner: false, endedReason: reason || 'Terminated by the consumer.', ...markSaleCancel(cur) }));
        refusal = moved.ok ? null : moved.answer;
        return moved.ok ? moved.n : null;
    }, null);
    // Ended before it was final: a sale of which nothing was read leaves the books (Jouni, 2026-12-24).
    if (ended) await finishSaleCancel(deps, ended);
    return ended ? { status: 200, body: negotiationAck(ended) } : refusal!;
}

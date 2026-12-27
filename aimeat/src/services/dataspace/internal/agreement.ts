/**
 * @file src/services/dataspace/internal/agreement.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a DSP agreement IS on this node (plan doc-mvwxcas3dom3, D8.3): the grants that
 *   exist already, never a third list of agreements. The negotiation record names what it made.
 *
 *     open or share offer   a named share (a consent record, services/parties/shares.ts) of the package
 *                           to the participant's party (./participant.ts), its purpose and end copied
 *                           from the offer, marked with the agreement (`dspAgreement`, node-written).
 *                           The share is no wider than the offer: an open offer stood on the package
 *                           being public, so its share reads what a public reader reads (`publicOnly`);
 *                           a share offer keeps the version the share it stood on pins, and stands
 *                           on that share (`sourceShare`): it is made only while that share is live,
 *                           and reads only while it stays live (services/parties/shares.ts
 *                           standingShares).
 *     exchange offer        an EXCHANGE contract: an entitlement on the listing's coordinate, prepaid
 *                           for what the compensate duty prices (a month of reads, or a block of
 *                           PER_READ_BLOCK reads), the share bound to it (`contract`), and the sale
 *                           booked on the manual-invoice rail (commerce/invoice-handler.ts): DSP moves
 *                           no money, so the provider collects it from the participant out of band.
 *                           That is why a priced agreement always waits for the owner's approval. The
 *                           sale is booked once, when the agreement is made: when the consumer takes the
 *                           agreement message or verifies the agreement, whichever comes first, and
 *                           always before it is FINALIZED and can be read (./steps.ts bookSaleOnce).
 *
 *   The share is granted in the owner's name: the owner's published policy (autoAgree) or the owner's
 *   approval is the consent, as listing a package for sale is in services/exchange/party-buy.ts.
 *   ENDING an agreement (a termination, the owner's decline after it was finalised) revokes the share
 *   and deletes every transfer key of the share, so the next read is refused. The contract is one slot
 *   per participant and package, which later agreements stack onto: ending one agreement takes back
 *   what that agreement added (its month or its block of reads) while another agreement of the same
 *   participant on the package is live, and revokes the contract when it was the last one.
 *
 *   ONCE. An end is one storage transaction with the record that says so (endGrants), so a stop in the middle
 *   leaves the agreement as it was. Making an agreement is several steps, so what it makes carries marks: the
 *   share names the agreement, and the contract names the agreements whose block or month it holds
 *   (`prepaidSales`). The next call reads them and ends what a stopped one left (clearUnfinished).
 * @structure Materialised · materialiseAgreement · bookAgreementSale · EndedGrants · endGrants ·
 *   noteGrantsEnded · endUnfinished · clearUnfinished · endOwnShare
 * @usage const m = await materialiseAgreement(deps, negotiation); if (!m.ok) terminate(m.message);
 * @version-history
 *   2026-12-27 — No new agreement on a listing EXCHANGE does not show (consumer accounts phase 5).
 *   2026-12-26 — bookAgreementSale takes the accounts of the sale (security review portion U3).
 *   2026-12-24 — endGrants answers what the agreement had left of its paid month or block (Jouni, 2026-12-24).
 *   2026-12-23 — endAgreement is endGrants, the writes for the caller's transaction, and noteGrantsEnded after
 *     the commit; clearUnfinished ends what a stopped call left, by the marks (security review portion 48,
 *     change-prover round 1).
 *   2026-12-23 — A stopped participant gets no agreement (PARTY_STOPPED), and the sale keeps one tracking
 *     code, so a repeated booking writes the same rows (security review portion 48).
 *   2026-12-22 — The contract, the sale and the fee take the price of the signed request; they took the listing's
 *     price at the approval (Jouni, 2026-12-22; security review portion 36, coherence C1). What a sale adds is
 *     metered/meter.ts withPrepaid, as for an outside party's purchase.
 *   2026-12-22 — An agreement's month or block is added to, and taken back from, the contract as it is when it
 *     is written (security review portion 36, lead of F-8158e52bc6).
 *   2026-11-08 — endAgreement's keepKeys leaves the share's transfer keys to expire, for an agreement
 *     that ends because the share it stood on ended (secaudit2026nov08 round 14b).
 *   2026-11-08 — endAgreement's keepSlot takes back only one call's addition when another call made the
 *     same negotiation's agreement (secaudit2026nov08 round 14).
 *   2026-11-08 — A share offer's agreement records the share it stood on and is made only while that
 *     share is live (secaudit2026nov08 round 14).
 *   v1.1.0 — 2026-11-02 — The sale is booked once, when the agreement is made (bookAgreementSale), never
 *     for one that is not; ending one of several stacked priced agreements takes back only what it
 *     added (secaudit2026nov02d round 13).
 *   v1.0.1 — 2026-11-02 — The share carries the offer's scope: an open offer's share reads what a public
 *     reader reads, a share offer's keeps its pin (secaudit2026nov02d round 13).
 *   v1.0.0 — 2026-11-01 — Initial (plan doc-mvwxcas3dom3, D8.3).
 */
import { randomUUID } from 'node:crypto';
import type { ConsentRecord, Storage } from '../../../storage/interface.js';
import type { AimeatConfig } from '../../../config.js';
import { localAccountName } from '../../../utils/gaii.js';
import { grantConsent } from '../../consent/write.js';
import { COLLECTION_METHOD_KEY } from '../../consent-audit/mydata-receipt.js';
import { endShares, isLiveShare, noteSharesEnded, revokeShares, setShareMeta, shareMetaOf, sharePatternOf } from '../../parties/shares.js';
import { partyRefOf } from '../../parties/contract.js';
import { changeParty } from '../../parties/store.js';
import { UNCHANGED } from '../../record-cas.js';
import { getOffering, type Offering } from '../../exchange/market.js';
import { offeringShown } from '../../exchange/shown.js';
import { changeEntitlement, createEntitlement, noteContractEnded, withoutPrepaid, type MeteredEntitlement } from '../../metered/entitlements.js';
import { withPrepaid, type PrepaidSale } from '../../metered/meter.js';
import { PER_MONTH_SECONDS } from '../../exchange/datapackage.js';
import { getPaymentHandler } from '../../../commerce/payment-handlers.js';
import { INVOICE_HANDLER_ID } from '../../../commerce/invoice-handler.js';
import { bookSessionlessSale } from '../../../commerce/session-service.js';
import type { PaymentAccounts } from '../../../commerce/payment-accounts.js';
import { emitChange } from '../../event-bus.js';
import { agreementIdOf, agreementStands, locatePid, type AgreementSale, type NegotiationRecord } from '../../dataspace-record/contract.js';
import { pricedTermsOf } from '../catalog.js';
import { ensureParticipantParty, findParticipantParty } from './participant.js';
import { PER_READ_BLOCK, type PricedTerms } from './policy.js';
import { listNegotiations } from './store.js';

type Deps = { storage: Storage; config: AimeatConfig };
/** How a share an agreement makes says it was given: the node's own stamp (services/consent/write.ts). */
const COLLECTION_METHOD = 'dataspace-agreement';
export type Materialised =
    | { ok: true; value: NonNullable<NegotiationRecord['materialised']> | null; sale?: AgreementSale }
    | { ok: false; code: string; message: string };

/** What one priced agreement buys at the price of its request: a month of reads, or a block of them. */
function saleOf(priced: PricedTerms, o: Offering): PrepaidSale {
    if (priced.model === 'per_read') return { model: 'bundle', calls: PER_READ_BLOCK, blockPrice: priced.amount * PER_READ_BLOCK };
    const plan = o.plans.find(p => p.id === 'per_month');
    const rate = plan?.model === 'subscription' ? plan : { callsPerWindow: 60, windowSeconds: 60 };
    return {
        model: 'subscription', periods: 1, periodSeconds: PER_MONTH_SECONDS, periodPrice: priced.amount,
        callsPerWindow: rate.callsPerWindow, windowSeconds: rate.windowSeconds,
    };
}

/** The agreement id of a negotiation, the same for every call that makes its agreement. */
const agreementIdFor = (n: NegotiationRecord): string => agreementIdOf(localAccountName(n.ownerGhii), locatePid(n.providerPid, 'cn')!.hex);

/** Is another agreement of the same participant on the same package live, besides `n`? */
async function anotherLiveAgreement(storage: Storage, n: NegotiationRecord): Promise<boolean> {
    return (await listNegotiations(storage, n.ownerGhii)).some(o => o.providerPid !== n.providerPid
        && o.participantId === n.participantId && o.packageName === n.packageName && !!o.materialised?.entitlementId
        && agreementStands(o));
}

/**
 * Take back from the contract of a participant and package what one priced agreement added to it (saleOf):
 * its month or its block of reads, and its name among the contract's sales. The other agreements stacked on
 * the slot keep the rest; when none is left, the contract is revoked and answered. `markedOnly` takes back only
 * what the contract still names, for a caller that does not know whether it was added (clearUnfinished).
 * `unused` is what was taken back of this agreement's own month or block. Storage writes only, in the caller's
 * transaction.
 */
async function leaveContract(storage: Storage, n: NegotiationRecord, ref: string, opts: { markedOnly?: boolean } = {}): Promise<Pick<EndedGrants, 'contract' | 'unused'>> {
    const id = agreementIdFor(n);
    let unused: MeteredEntitlement | null = null;
    const slot = { consumerGaii: ref, ext: `datapkg:${localAccountName(n.ownerGhii)}/${n.packageName}`, action: 'read' };
    const added = n.priced?.model === 'per_read' ? { calls: PER_READ_BLOCK } : { ms: PER_MONTH_SECONDS * 1000 };
    // The write comes before the question whether another agreement stands: it holds the contract until the
    // commit, so of two agreements that end at the same moment the second sees that the first has ended.
    const rest = await changeEntitlement(storage, slot, live => {
        unused = null;
        if (!live || live.state === 'revoked' || (opts.markedOnly && !live.prepaidSales?.includes(id))) return null;
        const nowMs = Date.now();
        const pricing = n.priced && live.pricing ? withoutPrepaid(live.pricing, added, nowMs) : undefined;
        if (n.priced && pricing) unused = takenBack(live, pricing, n.priced, nowMs);
        return {
            ...live, ...(pricing ? { pricing } : {}),
            ...(live.prepaidSales ? { prepaidSales: live.prepaidSales.filter(s => s !== id) } : {}), updatedAt: new Date().toISOString(),
        };
    });
    if (!rest || (n.priced && (rest.prepaidSales?.length || await anotherLiveAgreement(storage, n)))) return { contract: null, unused };
    const contract = await changeEntitlement(storage, slot, live => (live && live.state !== 'revoked' ? { ...live, state: 'revoked', updatedAt: new Date().toISOString() } : null));
    return { contract, unused };
}

/**
 * The part of one agreement's month or block that its end took back, as a contract of its own at the price of
 * the agreement: what services/exchange/product-ended.ts reads to say what is owed. Null when all of it was used.
 */
function takenBack(live: MeteredEntitlement, after: NonNullable<MeteredEntitlement['pricing']>, priced: PricedTerms, nowMs: number): MeteredEntitlement | null {
    const before = live.pricing;
    const own = { ...live, unit: 'money' as const, currency: priced.currency, term: null };
    if (before?.model === 'bundle' && after.model === 'bundle') {
        const calls = before.callsRemaining - after.callsRemaining;
        return calls > 0 ? { ...own, pricing: { ...before, blockSize: PER_READ_BLOCK, blockPrice: priced.amount * PER_READ_BLOCK, callsRemaining: calls } } : null;
    }
    if (before?.model === 'subscription' && after.model === 'subscription') {
        const ms = Date.parse(before.validUntil) - Date.parse(after.validUntil);
        return ms > 0 ? { ...own, pricing: { ...before, periodSeconds: PER_MONTH_SECONDS, periodPrice: priced.amount, validUntil: new Date(nowMs + ms).toISOString() } } : null;
    }
    return null;
}

/** The version a share offer's share pins: recorded at the request, or read from the share itself. */
async function sharePin(storage: Storage, n: NegotiationRecord): Promise<string | undefined> {
    if (n.offerKind !== 'share') return undefined;
    if (n.terms?.pinnedVersion) return n.terms.pinnedVersion;
    const source = n.offerRef ? await storage.getConsent(n.offerRef) : null;
    return source ? shareMetaOf(source).pinnedVersion : undefined;
}

/**
 * Make the grants an agreement stands for. A TCK seed agreement makes none. The sale is booked later. When it
 * answers a refusal, or does not answer because the process stopped, some of them may be there: the caller
 * calls clearUnfinished (./negotiation.ts).
 */
export async function materialiseAgreement(deps: Deps, n: NegotiationRecord): Promise<Materialised> {
    const { storage, config } = deps;
    if (n.offerKind === 'tck' || !n.packageName || !n.agreementId) return { ok: true, value: null };
    // A share offer stands on a live share: one the owner ended before the agreement makes nothing.
    let sourceShare: string | undefined;
    if (n.offerKind === 'share') {
        const source = n.offerRef ? await storage.getConsent(n.offerRef) : null;
        if (!source || !isLiveShare(source)) return { ok: false, code: 'OFFER_GONE', message: 'The share this offer was based on has ended.' };
        sourceShare = source.id;
    }
    const party = await ensureParticipantParty(storage, n.ownerGhii, n.participantId, `dsp:${n.providerPid}`);
    if (party === 'full') return { ok: false, code: 'QUOTA_EXCEEDED', message: 'The provider holds the most outside parties one account may.' };
    if (party === 'stopped') return { ok: false, code: 'PARTY_STOPPED', message: 'The provider has stopped your access, so it makes no agreement with you now.' };
    if (party === 'taken') return { ok: false, code: 'PARTY_EXISTS', message: 'The provider has another party under this participant\'s name.' };
    const owner = localAccountName(n.ownerGhii);
    const ref = partyRefOf(owner, party.name, config.nodeId);
    let entitlementId: string | undefined;
    let contract: { offeringId: string; entitlementId: string; ifaceVersion: number } | undefined;
    let sale: AgreementSale | undefined;

    if (n.offerKind === 'exchange') {
        const o = n.offerRef ? await getOffering(storage, n.offerRef) : null;
        if (!o || o.state !== 'listed' || o.unit !== 'money' || o.surface?.kind !== 'datapackage' || !await offeringShown(storage, o)) return { ok: false, code: 'OFFERING_GONE', message: 'The EXCHANGE listing this offer was based on is no longer listed.' };
        // The price of the signed request holds: the contract, the sale and its fee take it, whatever the listing
        // asks by now (Jouni, 2026-12-22). The owner reads both before the approval (./owner.ts).
        const priced = n.priced ?? pricedTermsOf(o)!;
        const surface = { ...o.surface, model: priced.model };
        const bought = saleOf(priced, o);
        // Topped up from what the slot holds when it is written, so a read or another agreement of the same
        // participant that finishes at the same moment is not written over, the participant's first two included.
        const ent = await createEntitlement(storage, {
            consumerGaii: ref, providerGhii: o.providerGhii, ext: o.ext, action: o.action,
            capabilityLabel: `${surface.packageName} v${surface.ifaceVersion}`, unit: 'money', pricePerCall: priced.amount,
            currency: priced.currency, pricing: live => withPrepaid(live, bought, Date.now()), capUnits: null, contractRef: `offering:${o.offeringId}`, surface, tollMorsels: 0,
            createdBy: `dsp:agreement:${n.agreementId}`, carrySpend: () => true, partyUid: party.uid,
            // The contract names the agreement whose block it holds, so it is added once and taken back once.
            prepaidSale: n.agreementId,
        });
        entitlementId = ent.entitlementId;
        contract = { offeringId: o.offeringId, entitlementId: ent.entitlementId, ifaceVersion: surface.ifaceVersion };
        sale = {
            gross: bought.model === 'bundle' ? bought.blockPrice : bought.periodPrice, currency: priced.currency, sellerGhii: o.providerGhii, buyerRef: ref, ext: o.ext, action: o.action, owner,
            // Fixed with the sale: a booking that is repeated after a stop writes the same rows, never a second sale.
            trackingCode: `inv_${n.agreementId}_${randomUUID().slice(0, 8)}`,
        };
    }

    const pin = await sharePin(storage, n);
    const granted = await grantConsent({ storage, config }, { ownerGaii: n.ownerGhii, roles: ['owner'], scopes: [], collectionMethod: COLLECTION_METHOD }, {
        recipient: ref, dataPattern: sharePatternOf(n.packageName),
        purpose: n.terms?.purpose || `Dataspace agreement ${n.agreementId} with ${n.participantId}.`,
        ...(n.terms?.expires ? { expires: n.terms.expires } : {}),
        metadata: { terms_required: false, ...(pin ? { pinned_version: pin } : {}) },
    });
    if (!granted.ok) return { ok: false, code: granted.code, message: granted.message };
    const publicOnly = n.offerKind === 'open';
    const share = await setShareMeta(storage, granted.value, {
        dspAgreement: n.agreementId, termsAcceptedAt: new Date().toISOString(), ...(contract ? { contract } : {}), ...(publicOnly ? { publicOnly: true } : {}),
        ...(sourceShare ? { sourceShare } : {}),
    });
    if (!share && publicOnly) {
        // A share that does not say it reads what a public reader reads would be wider than the offer.
        await endShares(storage, n.ownerGhii, c => c.id === granted.value.id, 'dsp-agreement-not-made');
        return { ok: false, code: 'AGREEMENT_NOT_MADE', message: 'The share of the agreement could not be written. Try again.' };
    }
    emitChange('consent', n.ownerGhii);
    return {
        ok: true, value: { partyName: party.name, partyUid: party.uid, shareId: (share ?? granted.value).id, ...(entitlementId ? { entitlementId } : {}) },
        ...(sale ? { sale } : {}),
    };
}

/**
 * Book the sale of a priced agreement on the manual-invoice rail: the participant pays the provider out
 * of band. Only ./steps.ts bookSaleOnce calls it, which claims the booking on the negotiation first.
 * `accounts`: those read before that claim, so nothing is booked under a provider erased meanwhile.
 */
export async function bookAgreementSale(deps: Deps, n: NegotiationRecord, sale: AgreementSale, accounts?: PaymentAccounts): Promise<void> {
    const handler = getPaymentHandler(INVOICE_HANDLER_ID);
    if (!handler || !n.agreementId) return;
    const { config, storage } = deps;
    const trackingCode = sale.trackingCode ?? (await handler.collect({ config, storage }, {
        buyerGhii: sale.buyerRef, amount: sale.gross, currency: sale.currency, reference: n.agreementId, fee: 0, instrument: undefined,
        seller: { ghii: sale.sellerGhii, owner: sale.owner, psp: null },
    })).trackingCode;
    await bookSessionlessSale(storage, config, {
        gross: sale.gross, currency: sale.currency, sellerGhii: sale.sellerGhii, buyerRef: sale.buyerRef, ext: sale.ext, action: sale.action,
        trackingCode, handler: INVOICE_HANDLER_ID, reference: n.agreementId,
    }, accounts);
}

/**
 * What an end took back: the shares as they were, and the contract when it was revoked, for noteGrantsEnded.
 * `unused`: what the agreement had left of its month or block, for the provider's end (./end-final.ts).
 */
export interface EndedGrants { shares: ConsentRecord[]; contract: MeteredEntitlement | null; unused: MeteredEntitlement | null }

/**
 * End what an agreement made: its share, its part of the contract, and every transfer key of the share.
 * STORAGE WRITES ONLY, in the caller's transaction, which also writes the negotiation record that says the
 * agreement ended (./end-final.ts): taking a month or a block back is not idempotent, so it happens with that
 * record or not at all. The caller calls noteGrantsEnded after the commit. `opts.keepKeys`: the transfer
 * keys of the share stay on the party until they expire; they open nothing once the share has ended, and a
 * read with one is refused SHARE_ENDED, which tells the reader why (./source-share.ts).
 */
export async function endGrants(deps: Deps, n: NegotiationRecord, reason: string, opts: { keepKeys?: boolean } = {}): Promise<EndedGrants> {
    const { storage, config } = deps;
    const m = n.materialised;
    if (!m) return { shares: [], contract: null, unused: null };
    const shares = await revokeShares(storage, n.ownerGhii, c => c.id === m.shareId, reason);
    const ref = partyRefOf(localAccountName(n.ownerGhii), m.partyName, config.nodeId);
    const left = m.entitlementId && n.packageName ? await leaveContract(storage, n, ref) : { contract: null, unused: null };
    if (!opts.keepKeys) await changeParty(storage, n.ownerGhii, m.partyName, p => {
        const keys = p.keys.filter(k => k.share !== m.shareId);
        return keys.length === p.keys.length ? UNCHANGED : { ...p, keys };
    });
    return { shares, ...left };
}

/** What follows endGrants, after its transaction is committed: the audit rows, the steps after a share, the events. */
export async function noteGrantsEnded(deps: Deps, ownerGhii: string, ended: EndedGrants): Promise<void> {
    await noteSharesEnded(deps.storage, ownerGhii, ended.shares);
    if (ended.contract) await noteContractEnded(deps.storage, ended.contract);
    emitChange('consent', ownerGhii);
}

/** How old a share without its agreement's mark is before clearUnfinished takes it: longer than a call that is still making it. */
const UNMARKED_AFTER_MS = 2 * 60_000;

/**
 * End what a call made for `n`'s agreement and did not finish: the process stopped, the consumer did not take
 * the agreement, or the negotiation moved on meanwhile. What is there is read from the marks the grants
 * carry (the share's `dspAgreement`, the sale's name on the contract), so it may run any number of times
 * and takes a block of reads back once. Not for a negotiation whose agreement stands: that is endGrants.
 * Storage writes only, in the caller's transaction, as endGrants; clearUnfinished is the whole step.
 */
export async function endUnfinished(deps: Deps, n: NegotiationRecord, reason: string): Promise<EndedGrants> {
    const { storage, config } = deps;
    if (n.offerKind === 'tck' || !n.packageName) return { shares: [], contract: null, unused: null };
    const id = agreementIdFor(n);
    const party = await findParticipantParty(storage, n.ownerGhii, n.participantId);
    const ref = party ? partyRefOf(localAccountName(n.ownerGhii), party.name, config.nodeId) : null;
    // A stop between the share and its mark leaves one that names no agreement; the node's own stamp says what made it.
    const named = new Set((await listNegotiations(storage, n.ownerGhii)).map(o => o.materialised?.shareId));
    const unmarked = (c: ConsentRecord): boolean => !shareMetaOf(c).dspAgreement && c.metadata?.[COLLECTION_METHOD_KEY] === COLLECTION_METHOD && !named.has(c.id)
        && c.recipient === ref && c.dataPattern === sharePatternOf(n.packageName!) && Date.now() - Date.parse(c.grantedAt) > UNMARKED_AFTER_MS;
    return {
        shares: await revokeShares(storage, n.ownerGhii, c => c.id === n.materialised?.shareId || shareMetaOf(c).dspAgreement === id || unmarked(c), reason),
        contract: ref && n.offerKind === 'exchange' ? (await leaveContract(storage, n, ref, { markedOnly: true })).contract : null,
        // An agreement that was not finished was not sold, so nothing of it is owed.
        unused: null,
    };
}

/** endUnfinished in a transaction of its own, with what follows it. */
export async function clearUnfinished(deps: Deps, n: NegotiationRecord, reason: string): Promise<void> {
    const ended = await deps.storage.transaction(() => endUnfinished(deps, n, reason));
    if (ended.shares.length || ended.contract) await noteGrantsEnded(deps, n.ownerGhii, ended);
}

/** End one share that a call made for an agreement another call makes now or has made: the contract is that call's. */
export async function endOwnShare(deps: Deps, ownerGhii: string, shareId: string, reason: string): Promise<void> {
    await endShares(deps.storage, ownerGhii, c => c.id === shareId, reason);
    emitChange('consent', ownerGhii);
}

/**
 * @file src/services/exchange/product-ended.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What happens to a paid month or a paid block of calls when the product ends before the buyer has
 *   used it: a withdrawn data package, an app given to another account, a removed AI function, a deleted outside
 *   party, a priced data space agreement the provider ended, a deleted seller. Each of those ended the buyer's
 *   use without a word about the money. Now the buyer is told what was left, and the seller gets a record that
 *   it is owed, as for a payment whose goods did not arrive. The server moves no money (Jouni, 2026-12-22). An
 *   account that closes without being deleted keeps its rule: its paid contracts run to their end.
 *
 *   THE RECORD is `commerce.undelivered.<contract id>` under the seller, `status: 'open'`, with what was left
 *   and its value at the contract's price. The same end recorded again changes nothing and tells nobody a
 *   second time, so a withdrawal repeated after the seller settled the record does not open it again. Another
 *   end of the same contract (a package published again and withdrawn again) is a record of its own.
 *
 *   A BUYER IS REACHED in the bell when they have an account here, and by mail when they are an outside party
 *   with an address in the seller's list. Nobody else can be reached: the record says so, and the seller tells
 *   them.
 *
 *   A DELETED SELLER can hold no record. What was left is read before the deletion (owedByErasedSeller), and
 *   after it the operator gets one message with every buyer (tellErasedSellersBuyers). The buyer is not given
 *   the deleted name.
 *
 *   Only money counts (paidLeft): a free contract, or one that is only paced, owes nobody anything.
 * @structure ProductEnd · unusedValue · tellPaidProductEnded(storage, end) · paidLeftWords · settleOwedPart · owedByErasedSeller ·
 *   tellErasedSellersBuyers
 * @usage
 *   const owed = await tellPaidProductEnded(storage, { sellerGhii, why: 'withdrawn', at: withdrawnAt, contracts });
 * @version-history
 *   2026-12-25 — productPage is imported from account/product-page.ts, where it moved; no change in behaviour.
 *   2026-12-24 — A priced data space agreement the provider ends (`agreement_ended`, recorded once per
 *     agreement), paidLeftWords, and settleOwedPart for a payment that went back in full (Jouni, 2026-12-24).
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 36, the product that ends in a paid term).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { formatMoneyMajor } from '../../commerce/money.js';
import { changePaymentRecord, keepPaymentRecord, plainText, quoted, readPaymentRecord, tellOperatorOfPayment } from '../../commerce/payment-record.js';
import { UNDELIVERED_PREFIX } from '../../commerce/undelivered-payment.js';
import { localAccountName, localAccountOf, ownerGhiiOf } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { productPage } from '../account/product-page.js';
import { mailPartyContact } from '../datapackage/share-notices.js';
import type { MeteredEntitlement } from '../metered/entitlements.js';
import { paidLeft, type GivenUp } from '../metered/meter.js';
import { notify, type NotifyInput } from '../notify.js';
import { parsePartyRef, type PartyRecord } from '../parties/contract.js';
import { findParty } from '../parties/store.js';
import { givenUpWords } from './accept.js';

/** What ended the product. */
type EndedBy = 'withdrawn' | 'app_transferred' | 'removed' | 'party_deleted' | 'agreement_ended';

export interface ProductEnd {
  sellerGhii: string;
  why: EndedBy;
  /** When it ended. The same contract and time is the same end. */
  at: string;
  /** The contracts of the product, as they were before anything ended them. One with nothing paid left is passed over. */
  contracts: MeteredEntitlement[];
  /** The outside party whose deletion this is: it is out of the seller's list already. */
  party?: PartyRecord;
  /** The data space agreement whose end this is: it ends once, and one contract may hold several of them. */
  agreement?: string;
}

/** What one contract had left, as an answer or a record states it. */
export interface PaidLeftRow { entitlement_id: string; buyer: string; product: string; left: GivenUp; amount: number; currency: string }

const WHY: Record<EndedBy, string> = {
  withdrawn: 'You withdrew the data package while this buyer had a paid part left. The contract gives nothing while the package is withdrawn. '
    + 'Do one of the two: return the unused part to the buyer, or publish the package again so that they can use it.',
  app_transferred: 'The app went to another account while this buyer had a paid part of your contract left, and the contract ended with it. Return the unused part to the buyer, or agree on it with them.',
  removed: 'You removed the product while this buyer had a paid part left, and the contract ended with it. Return the unused part to the buyer, or agree on it with them.',
  party_deleted: 'You deleted this outside party while it had a paid part left, and the contract ended with it. Return the unused part to the buyer, or agree on it with them.',
  agreement_ended: 'You ended this data space agreement while the buyer had a paid part of it left. Return the unused part to the buyer, or agree on it with them.',
};

/** What the unused part is worth at the contract's own price, in micro-units: its calls, or its share of the period. */
export function unusedValue(ent: MeteredEntitlement, left: GivenUp, nowMs: number): number {
  const p = ent.pricing;
  if (left.model === 'bundle' && p.model === 'bundle') return Math.round((p.blockPrice * left.callsRemaining) / Math.max(1, p.blockSize));
  if (left.model === 'subscription' && p.model === 'subscription') {
    return Math.round((p.periodPrice * Math.max(0, Date.parse(left.validUntil) - nowMs)) / Math.max(1, p.periodSeconds * 1000));
  }
  return 0;
}

/** Whole cents, or the exact value below one cent. */
const inWords = (micros: number, currency: string): string => `${formatMoneyMajor(Math.round(micros / 10_000) * 10_000 || micros)} ${currency}`;
const day = (iso: string): string => iso.slice(0, 10);
const endOf = (r: Record<string, unknown>): unknown => r.endId;

function rowOf(e: MeteredEntitlement, nowMs: number, product = plainText(e.capabilityLabel, 200) || e.action): PaidLeftRow | null {
  const left = paidLeft(e, nowMs);
  if (!left || e.state === 'revoked' || e.grant) return null;
  return { entitlement_id: e.entitlementId, buyer: ownerGhiiOf(e.consumerGaii), product, left, amount: unusedValue(e, left, nowMs), currency: e.currency ?? 'EUR' };
}

/** The locale key's ending and the variables of what was left. */
const leftVars = (left: GivenUp): { tail: 'period' | 'calls'; vars: Record<string, string> } => (left.model === 'subscription'
  ? { tail: 'period', vars: { until: day(left.validUntil) } } : { tail: 'calls', vars: { calls: String(left.callsRemaining) } });

/** The buyer's notice. `seller` null: the account was deleted. */
function buyerNotice(e: MeteredEntitlement, row: PaidLeftRow, seller: string | null): NotifyInput {
  const { tail, vars } = leftVars(row.left);
  const had = row.left.model === 'subscription' ? `You had paid until ${vars.until}.` : `Paid calls you had not used: ${vars.calls}.`;
  return {
    type: 'product_ended',
    title: `${row.product} is no longer available to you`,
    body: seller
      ? `You bought it from ${seller}. ${had} The seller has a record that the unused part is owed to you. The server moves no money: agree with ${seller} how you get it back.`
      : `The account that sold it to you was deleted. ${had} The server moves no money: contact the people who run this server about the unused part.`,
    link: productPage(e.ext),
    i18n: { key: `product_ended_${tail}${seller ? '' : '_gone'}`, vars: { product: row.product, ...(seller ? { seller } : {}), ...vars } },
  };
}

/** Tell the buyer. Answers whether it reached them: the bell, or the mail of an outside party, which counts in the mail allowance of `sender`. */
async function tellBuyer(storage: Storage, e: MeteredEntitlement, row: PaidLeftRow, seller: string | null, party: PartyRecord | null, sender: string): Promise<boolean> {
  const notice = buyerNotice(e, row, seller);
  if (party) return mailPartyContact(sender, party, notice.title, `Hello ${party.displayName || party.name},\n\n${notice.title}. ${notice.body}\n`);
  const account = parsePartyRef(e.consumerGaii) ? null : localAccountOf(e.consumerGaii);
  if (!account || !await storage.getOwner(account)) return false;
  await notify(storage, row.buyer, notice);
  return true;
}

const partyOf = async (storage: Storage, sellerGhii: string, e: MeteredEntitlement): Promise<PartyRecord | null> => {
  const ref = parsePartyRef(e.consumerGaii);
  return ref ? (await findParty(storage, sellerGhii, ref.name)) ?? null : null;
};

/**
 * Tell each buyer who had paid for more of a product that ended, and keep a record of it for the seller.
 * Answers what is owed, the ends that were recorded before included. Never throws: the withdrawal or the move
 * it follows stands, and what could not be recorded or told is logged.
 */
export async function tellPaidProductEnded(storage: Storage, end: ProductEnd): Promise<PaidLeftRow[]> {
  const nowMs = Date.now();
  const seller = localAccountName(end.sellerGhii);
  const owed: PaidLeftRow[] = [];
  for (const e of end.contracts) {
    const row = rowOf(e, nowMs);
    // A seller who bought their own product owes nobody.
    if (!row || localAccountName(row.buyer) === seller) continue;
    owed.push(row);
    const endId = `${e.entitlementId}@${end.agreement ?? end.at}`;
    try {
      if (await readPaymentRecord(storage, end.sellerGhii, UNDELIVERED_PREFIX, e.entitlementId, endId, endOf)) continue;
      const party = end.party ?? await partyOf(storage, end.sellerGhii, e);
      const buyer = party ? party.displayName || party.name : localAccountName(row.buyer);
      const { key, first } = await keepPaymentRecord(storage, end.sellerGhii, UNDELIVERED_PREFIX, e.entitlementId, endId, endOf, {
        type: 'aimeat:UnusedPaidContract',
        about: `${WHY[end.why]} The server moves no money. When it is settled, set status of this record to "returned", signed in as yourself (the Memory page, or POST /v1/memory with this key).`,
        endId, endedBy: end.why, endedAt: end.at, ...(end.agreement ? { agreementId: end.agreement } : {}),
        entitlementId: e.entitlementId, ext: e.ext, action: e.action, product: row.product,
        buyer: row.buyer, ...(party ? { buyerName: plainText(party.displayName || party.name, 200) } : {}), buyerTold: false,
        seller: end.sellerGhii, left: row.left, amount: row.amount, currency: row.currency,
        status: 'open', createdAt: new Date(nowMs).toISOString(),
      });
      if (!first) continue;
      logger.info('[exchange] a product ended with a paid part left', { entitlement: e.entitlementId, seller: end.sellerGhii, buyer: row.buyer, why: end.why, amount: row.amount, currency: row.currency });
      if (await tellBuyer(storage, e, row, seller, party, end.sellerGhii)) {
        await changePaymentRecord(storage, end.sellerGhii, UNDELIVERED_PREFIX, e.entitlementId, endId, endOf, cur => ({ ...cur, buyerTold: true }));
      }
      const { tail, vars } = leftVars(row.left);
      const amount = inWords(row.amount, row.currency);
      const ended = tail === 'period' ? `The buyer had paid until ${vars.until}, and it ended before that.` : `It ended while the buyer had paid calls left: ${vars.calls}.`;
      await notify(storage, end.sellerGhii, {
        type: 'product_owed',
        title: `You owe ${buyer} the unused part of ${row.product}`,
        body: `${ended} The unused part is ${amount} at the contract's price. `
          + `The server moves no money: return it, or agree on it with the buyer. Then open the entry ${key} on the Memory page and change its status to returned.`,
        link: '/v1/profile?tab=wallet',
        i18n: { key: `product_owed_${tail}`, vars: { product: row.product, buyer, amount, record: key, ...vars } },
      });
    } catch (err) {
      logger.error('[exchange] a paid part that is owed could not be recorded', { entitlement: e.entitlementId, seller: end.sellerGhii, buyer: row.buyer, why: end.why, amount: row.amount, currency: row.currency, error: String(err) });
    }
  }
  return owed;
}

/** What was left and what it is worth, for a sentence: `the 12 calls left in the block that is paid, 1.20 EUR`. */
export const paidLeftWords = (row: PaidLeftRow): string => `${givenUpWords(row.left)}, ${inWords(row.amount, row.currency)}`;

/** The payment of an agreement went back in full, so the unused part its end left is not owed any more. */
export async function settleOwedPart(storage: Storage, sellerGhii: string, entitlementId: string, agreement: string): Promise<boolean> {
  return changePaymentRecord(storage, sellerGhii, UNDELIVERED_PREFIX, entitlementId, `${entitlementId}@${agreement}`, endOf,
    cur => (cur.status === 'open' ? { ...cur, status: 'returned', settledAt: new Date().toISOString() } : null));
}

/** A paid part an account that is being deleted owes, read while its records still exist. */
export interface OwedByErased { contract: MeteredEntitlement; row: PaidLeftRow; party: PartyRecord | null }

/** What the account owes to its buyers, read before the deletion. The product's name does not carry the account's. */
export async function owedByErasedSeller(storage: Storage, sellerGhii: string, contracts: MeteredEntitlement[]): Promise<OwedByErased[]> {
  const name = localAccountName(sellerGhii);
  const out: OwedByErased[] = [];
  for (const e of contracts) {
    const label = plainText(e.capabilityLabel, 200);
    const row = rowOf(e, Date.now(), !label || label.toLowerCase().includes(name.toLowerCase()) ? e.action : label);
    if (row && localAccountName(row.buyer) !== name) out.push({ contract: e, row, party: await partyOf(storage, sellerGhii, e) });
  }
  return out;
}

/** How many buyers the operator's message names; the server's log names every one. */
const NAMED_IN_MESSAGE = 100;

/** After the deletion: tell each buyer, and the operator once. `pseudonym` is what the erasure calls the account. */
export async function tellErasedSellersBuyers(deps: { storage: Storage; config: AimeatConfig }, pseudonym: string, owed: OwedByErased[]): Promise<void> {
  if (!owed.length) return;
  const lines: string[] = [];
  for (const { contract, row, party } of owed) {
    let told = false;
    try {
      told = await tellBuyer(deps.storage, contract, row, null, party, pseudonym);
    } catch (err) {
      logger.warn('[exchange] a buyer of a deleted account could not be told', { entitlement: row.entitlement_id, error: String(err) });
    }
    logger.warn('[exchange] a deleted seller left a paid part unused', { entitlement: row.entitlement_id, buyer: row.buyer, seller: pseudonym, amount: row.amount, currency: row.currency, told });
    lines.push(`- ${quoted(row.buyer)}: ${quoted(row.product, 100)}, ${givenUpWords(row.left)}, ${inWords(row.amount, row.currency)} unused${told ? '' : '. This buyer could not be told'}`);
  }
  await tellOperatorOfPayment(deps, {
    sellerGhii: pseudonym, reference: owed[0]!.row.entitlement_id,
    subject: 'A deleted account had sold more than its buyers used',
    body: [
      `The account ${quoted(pseudonym)} was deleted while ${owed.length} of its contracts had a paid part left. The contracts ended with it, and the server moved no money.`,
      '',
      ...lines.slice(0, NAMED_IN_MESSAGE),
      ...(lines.length > NAMED_IN_MESSAGE ? [`- and ${lines.length - NAMED_IN_MESSAGE} more, each on its own line in the server's log`] : []),
      '',
      'Each buyer who could be told was asked to contact you.',
    ],
  });
}

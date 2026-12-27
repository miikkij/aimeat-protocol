/**
 * @file src/services/packages/sale/package-erasure.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an account erasure does to the package sale records that name the person by their
 *   account name. Called by the erasure cascade (services/owner/erasure.ts, step `package_records`).
 *
 *   WHY. An account name is released for reuse when its account is erased (decision 2026-08-10,
 *   storage/erased-account-records.ts). These records name a person by the bare name and keep no
 *   account id, so the next person to register the name was the author of the erased person's sales
 *   and the buyer of their purchases (secaudit2026nov26). The package rows' author column is
 *   pseudonymised by the storage rule list on both backends; this is the half in memory records.
 *
 *   THE RULE, per record:
 *   - an account sale (package-account-sales, `sale.<groupId>`): the author and, on each purchase, the
 *     buyer, the seller's GHII and who completed the checkout take the erasure's pseudonym. The record
 *     stays: the other party's purchases keep their access, and the author's sales history keeps the
 *     other buyers;
 *   - the person's seller list (package-entitlements, `sellers.<name>`): deleted. It names which nodes
 *     sell the person's packages, and nobody may change it after them;
 *   - the person's node subscriptions (package-sales, `subscriptions.<name>`): deleted. They hold the
 *     automatic renewal and the saved payment reference of the person's own card;
 *   - the node holders (package-sales, `holders`): an entry the person holds is released, so the
 *     node's grant at the repository stays and another buyer may renew it;
 *   - the sale requests (package-sales, `requests`): a waiting request of the person is dropped, and a
 *     settled one names the pseudonym, so the selling node's history stays.
 *   - this AIMEAT's purchases from Get apps (package-place-buys, `buys.<group>`): who opened and who
 *     paid take the pseudonym; the purchase is the node's and stays. The card that renews it, and whose
 *     it is, are kept by the selling node, which this node does not erase in; the operator stops its
 *     automatic renewal in Get apps.
 *   - the offers of the person's packages (package-entitlements, `offer.<group>`): the author takes the
 *     pseudonym and the support addresses go; the terms stay, because the sales made on them read them;
 *   - the payments noted for a refund (package-place-payments, `paid.<YYYY-MM>`): the buyer of an
 *     account's purchase takes the pseudonym, so the refund of that payment ends no later holder's purchase.
 *   - the withdrawn versions (package-withdrawals, `withdrawn.<group>`): who withdrew one and who put it
 *     back take the pseudonym; the version, the reason and the times stay for whoever has a copy.
 *   The node's grants at a repository (package-entitlements, keyed by group and node) stay: a customer
 *   node keeps the versions it was given. A selling node's record of a place's purchase names the
 *   person only as the place gave it, and goes 30 days after it finished (package-place-purchase.ts);
 *   its order stays under the seller's bookkeeping duty, as a guest order does.
 * @structure PackageErasure · packageRecordsOf() · erasePackageRecordsOf(storage, person, pseudonym) ·
 *   scrubOffersOfErasedAuthors() · scrubWithdrawalsOfErasedAccounts()
 * @usage const c = await erasePackageRecordsOf(storage, { name, identities: [ghii, ...agentGaiis] }, pseudonym);
 * @version-history
 *   2026-12-26 — The withdrawn versions name no erased account, and the ones an earlier erasure left are
 *     cleared by the daily package job (scrubWithdrawalsOfErasedAccounts; security review portion 63,
 *     change-prover). The person's data export lists the versions they withdrew or put back.
 *   2026-12-17 — The offers of the person's packages (`offer.<group>`) take the pseudonym and lose the support
 *     addresses (F-88fbe66a7a); scrubOffersOfErasedAuthors does the same for an offer an earlier erasure left,
 *     on the evidence of the package's pseudonymised author column. packageRecordsOf gives a record keyed
 *     by the name only when it was written after the account that holds the name now was made, and gives
 *     the offers (F-01817b7f39). The buyer a payment note names (an account's purchase for its node, noted
 *     since F-271c5e6c35) takes the pseudonym (secaudit portion 28).
 *   2026-12-13 — packageRecordsOf: the records that are the person's own, read by the erasure's rules,
 *     for the person's data export.
 *   2026-12-12 — The header says that the selling node keeps whose card renews a Get apps purchase.
 *   2026-12-11 — This AIMEAT's purchases from Get apps (`placeBuys`) name the pseudonym for the erased buyer
 *     (wish-sovelluskatalogi-b5-maksullinen-paketti-ostetaan-get-apps-n-).
 *   v1.0.0 — 2026-11-27 — Initial (secaudit2026nov26, package records keyed by a released name).
 */
import type { Storage } from '../../../storage/interface.js';
import { updateRecord, UNCHANGED } from '../../record-cas.js';
import { NS_PACKAGE_ACCOUNT_SALES, parseSale, type AccountSale } from './package-account-entitlement.js';
import { NS_PACKAGE_ENTITLEMENTS } from '../../package-grants/package-grant-shards.js';
import { NS_PACKAGE_SALES, type SaleRequest } from './package-sale-catalogue.js';
import { NS_PLACE_BUYS, type PlaceBuy } from '../catalogue/internal/place-buy.js';
import { NS_PLACE_PAYMENTS } from './package-place-refund.js';
import type { PackageOffer } from './package-offer.js';
import { nameHeldSince } from '../../account/instance.js';
import { ERASED_PARTY_PREFIX, erasedPartyPseudonym } from '../../../storage/erased-party.js';
import { allWithdrawals, renameInWithdrawals } from '../compose/internal/package-withdrawal-record.js';

export interface PackageErasure { sales: number; purchases: number; sellerLists: number; subscriptions: number; holders: number; requests: number; placeBuys: number; offers: number; payments: number; withdrawals: number }

type Holders = { nodes: Record<string, string> };
type Requests = { requests: Record<string, SaleRequest> };
const parseHolders = (v: unknown): Holders => ({ nodes: { ...((v as Partial<Holders> | null | undefined)?.nodes ?? {}) } });
const parseRequests = (v: unknown): Requests => ({ requests: { ...((v as Partial<Requests> | null | undefined)?.requests ?? {}) } });

/** The package sale records that are the person's own, as their data export gives them. */
export interface PackageRecordsOfPerson {
  /** The sales of the person's packages, each whole: its prices and every purchase made of it. */
  sales: AccountSale[];
  /** The person's own purchases on other people's sales: the sale's group and author, and the purchase. */
  purchases: Array<{ groupId: string; author: string; purchase: AccountSale['purchases'][number] }>;
  /** The person's seller list and node subscriptions, as stored, or null. */
  sellerList: unknown;
  subscriptions: unknown;
  /** The nodes the person holds a package on (node id → the buying identity). */
  heldNodes: Record<string, string>;
  /** The sale requests the person made. */
  requests: SaleRequest[];
  /** The offers of the person's packages on this repository: the terms and the support addresses. */
  offers: PackageOffer[];
  /** The package versions the person withdrew or put back, and which of the two is theirs. */
  withdrawals: Array<{ groupId: string; version: string; reason: string; at: string; withdrawn: boolean; putBack: boolean }>;
}

/**
 * The records erasePackageRecordsOf changes or removes for the person, read by the same rules, for the
 * person's data export. A purchase row of another buyer on someone else's sale is that buyer's, and
 * this node's own purchases from Get apps are the node's: neither is here.
 */
export async function packageRecordsOf(storage: Storage, person: { name: string; identities: string[] }): Promise<PackageRecordsOfPerson> {
  const mine = new Set([person.name, ...person.identities]);
  // A record an erasure from before 2026-11-27 left names the released name, which the account that
  // holds it now registered after: such a record is the earlier person's, so it is the person's only
  // when it was written after their account was made, the rule the sales view and the entitlement
  // apply (package-account-sale.ts isSaleAuthor, package-account-entitlement.ts activePurchase;
  // secaudit portion 28, F-01817b7f39). The GHII is released with the name, so it counts the same.
  const held = (at: string | null | undefined): Promise<boolean> => nameHeldSince(storage, person.name, at);
  const theirs = async (who: string | undefined, at: string | null | undefined): Promise<boolean> => who !== undefined && mine.has(who) && held(at);
  const out: PackageRecordsOfPerson = { sales: [], purchases: [], sellerList: null, subscriptions: null, heldNodes: {}, requests: [], offers: [], withdrawals: [] };
  for (const row of await storage.listMemory(NS_PACKAGE_ACCOUNT_SALES, { prefix: 'sale.' })) {
    const sale = parseSale(row.value);
    if (!sale) continue;
    if (mine.has(sale.author)) {
      if (await theirs(sale.author, sale.prices[0]?.createdAt)) out.sales.push(sale);
      continue;
    }
    for (const p of sale.purchases) {
      if (await theirs(p.buyer, p.boughtAt) || await theirs(p.sellerGhii, p.boughtAt) || await theirs(p.boughtBy, p.boughtAt)) {
        out.purchases.push({ groupId: sale.groupId, author: sale.author, purchase: p });
      }
    }
  }
  // The seller list and the node subscriptions, keyed by the name: only the entries made since.
  const sellers = (await storage.getMemory(NS_PACKAGE_ENTITLEMENTS, `sellers.${person.name}`))?.value as { author?: string; nodes?: Record<string, { addedAt?: string }> } | null | undefined;
  if (sellers?.nodes) {
    const nodes = Object.fromEntries(await keepAsync(Object.entries(sellers.nodes), async ([, s]) => held(s?.addedAt)));
    out.sellerList = Object.keys(nodes).length ? { ...sellers, nodes } : null;
  }
  const subs = (await storage.getMemory(NS_PACKAGE_SALES, `subscriptions.${person.name}`))?.value as { subs?: Record<string, { createdAt?: string; repository?: string; group_id?: string; node_id?: string }> } | null | undefined;
  const keptSubs = subs?.subs ? Object.fromEntries(await keepAsync(Object.entries(subs.subs), async ([, s]) => held(s?.createdAt))) : {};
  out.subscriptions = Object.keys(keptSubs).length ? { ...subs, subs: keptSubs } : null;
  // A held node names no time: it is the person's when one of their own subscriptions or requests
  // names it, or when nothing of an earlier person's names it either (a sale without a renewal).
  const holders = parseHolders((await storage.getMemory(NS_PACKAGE_SALES, 'holders'))?.value);
  const asked = parseRequests((await storage.getMemory(NS_PACKAGE_SALES, 'requests'))?.value);
  out.requests = await keepAsync(Object.values(asked.requests), r => theirs(r.buyer, r.createdAt));
  const earlierSubs = new Set(Object.keys(subs?.subs ?? {}).filter(id => !Object.hasOwn(keptSubs, id)));
  out.heldNodes = Object.fromEntries(Object.entries(holders.nodes).filter(([id, buyer]) => mine.has(buyer) && !earlierSubs.has(id)));
  // The offers of the person's packages: the terms they sell on, with the support addresses they gave.
  for (const row of await storage.listMemory(NS_PACKAGE_ENTITLEMENTS, { prefix: 'offer.' })) {
    const offer = row.value as PackageOffer | null;
    if (offer && Array.isArray(offer.terms) && await theirs(offer.author, offer.terms[0]?.createdAt)) out.offers.push(offer);
  }
  for (const { groupId, withdrawal: w } of await allWithdrawals(storage)) {
    const withdrawn = await theirs(w.by, w.at), putBack = await theirs(w.lifted?.by, w.lifted?.at);
    if (withdrawn || putBack) out.withdrawals.push({ groupId, version: w.version, reason: w.reason, at: w.at, withdrawn, putBack });
  }
  return out;
}

/**
 * The offers an erasure from before 2026-12-17 left under the released name: the package's author
 * column took the erasure's pseudonym (storage/erased-account-records.ts) and the offer did not. On that
 * evidence only, the offer takes the same pseudonym and loses the support addresses, as
 * erasePackageRecordsOf does now. Idempotent, so the daily package job runs it; answers how many changed.
 */
export async function scrubOffersOfErasedAuthors(storage: Storage): Promise<number> {
  let n = 0;
  for (const row of await storage.listMemory(NS_PACKAGE_ENTITLEMENTS, { prefix: 'offer.' })) {
    const v = row.value as PackageOffer | null;
    if (!v || !Array.isArray(v.terms) || typeof v.groupId !== 'string' || v.author.startsWith(ERASED_PARTY_PREFIX)) continue;
    const column = (await storage.listVersions(v.groupId, 1, 0)).versions[0]?.author;
    if (!column || !column.startsWith(ERASED_PARTY_PREFIX)) continue;
    await updateRecord<PackageOffer | null>(storage, NS_PACKAGE_ENTITLEMENTS, row.key, x => (x && Array.isArray((x as PackageOffer).terms) ? x as PackageOffer : null), cur => {
      if (!cur || cur.author !== v.author) return UNCHANGED;
      return { ...cur, author: column, terms: cur.terms.map(t => ({ ...t, support: {} })) };
    }, { tag: 'package-offer' });
    n++;
  }
  return n;
}

async function keepAsync<T>(items: T[], keep: (item: T) => Promise<boolean>): Promise<T[]> {
  const out: T[] = [];
  for (const item of items) if (await keep(item)) out.push(item);
  return out;
}

/**
 * Pseudonymise or remove every package sale record that names the person. `identities` are the
 * person's GHII and the identities of their agents and apps, beside the bare `name`.
 */
export async function erasePackageRecordsOf(
  storage: Storage, person: { name: string; identities: string[] }, pseudonym: string,
): Promise<PackageErasure> {
  const mine = new Set([person.name, ...person.identities]);
  const out: PackageErasure = { sales: 0, purchases: 0, sellerLists: 0, subscriptions: 0, holders: 0, requests: 0, placeBuys: 0, offers: 0, payments: 0, withdrawals: 0 };
  const swap = (v: string | undefined): string | undefined => (v !== undefined && mine.has(v) ? pseudonym : v);

  // Account sales: the person as the author, and as a buyer on someone else's sale.
  for (const row of await storage.listMemory(NS_PACKAGE_ACCOUNT_SALES, { prefix: 'sale.' })) {
    const before = parseSale(row.value);
    if (!before) continue;
    const asAuthor = mine.has(before.author);
    const asBuyer = before.purchases.filter(p => mine.has(p.buyer) || mine.has(p.sellerGhii) || (p.boughtBy !== undefined && mine.has(p.boughtBy))).length;
    if (!asAuthor && !asBuyer) continue;
    await updateRecord<AccountSale | null>(storage, NS_PACKAGE_ACCOUNT_SALES, row.key, parseSale, cur => {
      if (!cur) return UNCHANGED;
      return {
        ...cur,
        author: swap(cur.author)!,
        purchases: cur.purchases.map(p => ({ ...p, buyer: swap(p.buyer)!, sellerGhii: swap(p.sellerGhii)!, ...(p.boughtBy !== undefined ? { boughtBy: swap(p.boughtBy) } : {}) })),
      };
    }, { tag: 'package-account-sale' });
    if (asAuthor) out.sales++;
    out.purchases += asBuyer;
  }

  // The person's own seller list and node subscriptions.
  if (await storage.getMemory(NS_PACKAGE_ENTITLEMENTS, `sellers.${person.name}`)) {
    await storage.deleteMemory(NS_PACKAGE_ENTITLEMENTS, `sellers.${person.name}`);
    out.sellerLists++;
  }
  if (await storage.getMemory(NS_PACKAGE_SALES, `subscriptions.${person.name}`)) {
    await storage.deleteMemory(NS_PACKAGE_SALES, `subscriptions.${person.name}`);
    out.subscriptions++;
  }

  // The nodes the person holds, and their sale requests.
  const held = parseHolders((await storage.getMemory(NS_PACKAGE_SALES, 'holders'))?.value);
  out.holders = Object.values(held.nodes).filter(b => mine.has(b)).length;
  if (out.holders) {
    await updateRecord(storage, NS_PACKAGE_SALES, 'holders', parseHolders, cur => {
      const nodes = Object.fromEntries(Object.entries(cur.nodes).filter(([, buyer]) => !mine.has(buyer)));
      return Object.keys(nodes).length === Object.keys(cur.nodes).length ? UNCHANGED : { nodes };
    }, { tag: 'package-sales-holders' });
  }
  const asked = parseRequests((await storage.getMemory(NS_PACKAGE_SALES, 'requests'))?.value);
  out.requests = Object.values(asked.requests).filter(r => mine.has(r.buyer)).length;
  if (out.requests) {
    await updateRecord(storage, NS_PACKAGE_SALES, 'requests', parseRequests, cur => {
      const requests: Record<string, SaleRequest> = {};
      for (const [id, r] of Object.entries(cur.requests)) {
        if (!mine.has(r.buyer)) requests[id] = r;
        else if (r.state !== 'waiting') requests[id] = { ...r, buyer: pseudonym };
      }
      return { requests };
    }, { tag: 'package-sales-requests' });
  }

  // This AIMEAT's purchases from Get apps (package-place-buys, `buys.<group>`): the purchase is the
  // node's and stays; who opened and who paid take the pseudonym. Whose card renews it is the selling
  // node's record, not this node's; the operator stops its renewal in Get apps.
  for (const row of await storage.listMemory(NS_PLACE_BUYS, { prefix: 'buys.' })) {
    const v = row.value as PlaceBuy | undefined;
    const opens = Object.values(v?.open ?? {}).some(o => mine.has(o.by));
    if (!v || !(mine.has(v.opened_by) || opens || (v.bought_by !== undefined && mine.has(v.bought_by)))) continue;
    await updateRecord<PlaceBuy | null>(storage, NS_PLACE_BUYS, row.key, x => (x && typeof (x as PlaceBuy).group_id === 'string' ? x as PlaceBuy : null), cur => {
      if (!cur) return UNCHANGED;
      return {
        ...cur, opened_by: swap(cur.opened_by)!, ...(cur.bought_by !== undefined ? { bought_by: swap(cur.bought_by) } : {}),
        ...(cur.open ? { open: Object.fromEntries(Object.entries(cur.open).map(([id, o]) => [id, { ...o, by: swap(o.by)! }])) } : {}),
      };
    }, { tag: 'package-place-buy' });
    out.placeBuys++;
  }

  // The payments noted for a refund (package-place-payments, `paid.<YYYY-MM>`): an account's purchase
  // for its node names the buyer, which takes the pseudonym, so a refund of the erased person's payment
  // never ends a purchase the next holder of the name makes for the same node.
  for (const row of await storage.listMemory(NS_PLACE_PAYMENTS, { prefix: 'paid.' })) {
    const v = row.value as { payments?: Record<string, { buyer?: string }> } | null;
    if (!v?.payments || !Object.values(v.payments).some(p => p?.buyer !== undefined && mine.has(p.buyer))) continue;
    await updateRecord<{ payments: Record<string, { buyer?: string }> }>(storage, NS_PLACE_PAYMENTS, row.key, x => ({ payments: { ...((x as { payments?: Record<string, { buyer?: string }> } | null)?.payments ?? {}) } }), cur => {
      const changed = Object.values(cur.payments).some(p => p?.buyer !== undefined && mine.has(p.buyer));
      if (!changed) return UNCHANGED;
      return { payments: Object.fromEntries(Object.entries(cur.payments).map(([k, p]) => [k, p?.buyer !== undefined && mine.has(p.buyer) ? { ...p, buyer: pseudonym } : p])) };
    }, { tag: 'package-place-payment' });
    out.payments++;
  }

  // The offers of the person's packages (package-entitlements, `offer.<group>`): the author takes the
  // pseudonym, as the package rows' author column does, and the support addresses the person gave go.
  // The terms stay: a sale or a renewal made on them reads its price by the terms id (secaudit portion
  // 28, F-88fbe66a7a: the next holder of the name read the offer and the erased person's addresses).
  for (const row of await storage.listMemory(NS_PACKAGE_ENTITLEMENTS, { prefix: 'offer.' })) {
    const v = row.value as PackageOffer | null;
    if (!v || !Array.isArray(v.terms) || !mine.has(v.author)) continue;
    await updateRecord<PackageOffer | null>(storage, NS_PACKAGE_ENTITLEMENTS, row.key, x => (x && Array.isArray((x as PackageOffer).terms) ? x as PackageOffer : null), cur => {
      if (!cur || !mine.has(cur.author)) return UNCHANGED;
      return { ...cur, author: pseudonym, terms: cur.terms.map(t => ({ ...t, support: {} })) };
    }, { tag: 'package-offer' });
    out.offers++;
  }

  // The withdrawn versions (package-withdrawals, `withdrawn.<group>`): who withdrew one and who put it back
  // take the pseudonym. An author's own withdrawal is marked as the author's, so it does not read as an
  // operator's when the package's author column has a pseudonym of its own (package-withdrawal-record.ts).
  out.withdrawals = await renameInWithdrawals(storage, who => swap(who)!);
  return out;
}

/**
 * The names an erasure from before 2026-12-26 left in the withdrawn versions. Such a name is held by no
 * account, or by one registered after the withdrawal, which cannot have made it: it takes a pseudonym.
 * Idempotent, so the daily package job runs it; answers how many withdrawals changed.
 */
export async function scrubWithdrawalsOfErasedAccounts(storage: Storage): Promise<number> {
  const left = new Map<string, string>();
  const pseudonyms = new Map<string, string>();
  const idOf = (who: string, at: string): string => `${who} ${at}`;
  for (const { withdrawal: w } of await allWithdrawals(storage)) {
    for (const { by, at } of [w, ...(w.lifted ? [w.lifted] : [])]) {
      if (by.startsWith(ERASED_PARTY_PREFIX) || await nameHeldSince(storage, by, at)) continue;
      pseudonyms.set(by, pseudonyms.get(by) ?? erasedPartyPseudonym());
      left.set(idOf(by, at), pseudonyms.get(by)!);
    }
  }
  return left.size ? renameInWithdrawals(storage, (who, at) => left.get(idOf(who, at)) ?? who) : 0;
}

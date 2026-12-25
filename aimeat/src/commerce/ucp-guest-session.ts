/**
 * @file src/commerce/ucp-guest-session.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The guest checkout's own record (UCP 2026-08-25): how its lines are priced, how it is
 *   opened, read, changed and canceled, and how a checkout and an order are shaped for the platform.
 *   Its completion, its fulfilment and its webhooks are in ucp-guest-checkout.ts, which also re-exports
 *   what is here; the design is described there.
 *
 *   WHO MAY CALL A CHECKOUT. A platform profile is public, so naming one proves nothing. A checkout
 *   opened with a signed request answers signed requests only (requireOpener). One opened unsigned stays
 *   as it was: its id is random and is what the caller has to know.
 *
 *   HOW MANY A SELLER HOLDS. Anybody can open a checkout, so no caller can use up a seller's room:
 *   the unsigned ones have a part of it, and one address and one platform a part of that (ROOM).
 * @structure UCP_VERSION · GUEST_BUYER · UcpGuestSession · UcpCaller · UcpError · sellerOfSessionId ·
 *   sellerOfOrderId · priceLines · createGuestCheckout · readGuestCheckout · updateGuestCheckout ·
 *   changeStoredCheckout · cancelGuestCheckout · sellerPaymentHandlers · toUcpCheckout · toUcpOrder · readUcpOrder
 * @usage const s = await createGuestCheckout(storage, config, { profileUrl, lineItems, buyer });
 * @version-history
 *   2026-12-25 — Imports sellerKeyMode from psp-secrets.ts, where it moved.
 *   2026-12-22 — Initial: moved out of ucp-guest-checkout.ts (security review portion 34). A checkout
 *     remembers whether it was opened signed and then takes signed requests only (F-74227e8da0), the
 *     room of one seller is divided so that no stranger can use it up (F-b05bb53981), and a
 *     deactivated seller sells nothing here.
 */
import { createHmac, randomBytes } from 'node:crypto';
import type { Storage } from '../storage/interface.js';
import type { AimeatConfig } from '../config.js';
import type { CheckoutSessionRecord, PendingPayment } from './types.js';
import { getSellableResolver, type SellableRef } from './sellable-resolvers.js';
import { CommerceError } from './errors.js';
import { parseItemId } from './item-ids.js';
import { sellerMaySell } from './seller-open.js';
import { sellerKeyMode } from './psp-secrets.js';
import { readPsp } from './psp-record.js';
import { isValidEmail } from '../utils/email-validator.js';
import { logger } from '../utils/logger.js';
import { recordCheckoutStage, resolvePlaceOwner } from '../services/visibility/visibility-counter.js';
import { getFeedSettings } from '../services/visibility/merchant-feed-settings.js';
import { listOwnerProducts, resolveFeedId, feedCurrencies, feedCurrencyOf, type FeedCurrency } from '../services/visibility/merchant-feed.js';
import { ucpAgentFamily } from '../services/visibility/attribution.js';
import { updateRecord, UNCHANGED } from '../services/record-cas.js';

export const UCP_VERSION = '2026-08-25';
/** The buyer every guest line is priced for. No account can be named this: it has a colon. */
export const GUEST_BUYER = 'ucp:guest';
/** UCP's default lifetime of an open checkout. */
const OPEN_MS = 6 * 3_600_000;
/** How long a checkout record is kept: open, then two days for idempotent replays. */
const KEEP_HOURS = 54;
/**
 * How many checkouts one seller holds: open ones, and kept ones (open or closed, which bounds what the
 * records can grow to). Anybody can open a checkout without an account, so the whole is divided: the
 * unsigned requests of everybody together have half of it, and one address a part of that. A signed
 * request is measured by its platform's host and by its address, so a platform that signs keeps room
 * whatever strangers do. An address is an IPv6 /64 or an IPv4 address (middleware/rate-limit.ts ipRateKey).
 */
const ROOM = {
  seller: { open: 1_000, kept: 2_000 },
  unsigned: { open: 500, kept: 1_000 },
  unsignedAddress: { open: 100, kept: 400 },
  platform: { open: 500, kept: 1_000 },
  address: { open: 500, kept: 1_000 },
} as const;
const MAX_LINES = 20;

export const SESSION_PREFIX = 'commerce.ucp.session.';
export const sessionKey = (id: string): string => `${SESSION_PREFIX}${id}`;
export const orderKey = (id: string): string => `commerce.order.${id}`;

export type UcpStatus = 'incomplete' | 'requires_escalation' | 'ready_for_complete' | 'complete_in_progress' | 'completed' | 'canceled';

export interface UcpBuyer { first_name?: string; last_name?: string; email?: string; phone_number?: string }

export interface UcpLine {
  id: string;
  /** The item id as the platform sent it (a feed id or a sku). */
  itemId: string;
  sku: string;
  kind: 'offer' | 'app-tool';
  agent: string;
  offerId: string;
  app?: string;
  title: string;
  /** 6-decimal micro-units of the checkout's currency. */
  unitPrice: number;
  quantity: number;
}

export interface UcpGuestSession {
  id: string;
  status: UcpStatus;
  platformProfile: string;
  platformFamily: string;
  sellerGhii: string;
  sellerOwner: string;
  /** The currency every line is priced and charged in, fixed when the checkout is created. */
  currency: FeedCurrency;
  lines: UcpLine[];
  buyer: UcpBuyer | null;
  orderId: string | null;
  lastError: { code: string; message: string; at: string } | null;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
  /** Opened with a signed request, so every later call must be signed too. */
  signed?: true;
  /** A keyed digest of the address that opened it, for ROOM. The address itself is not kept. */
  opener?: string;
  /** The amount and the currency are part of the charge's idempotency key (CheckoutSessionRecord.chargeTerms). */
  chargeTerms?: true;
  /** The completion that holds this checkout, while it is `complete_in_progress`. Written since 2026-12-22. */
  completing?: { claim: string; at: string };
  /** The charge that completion makes, written before it: what the upkeep asks about when the node stopped there. */
  charging?: { instrument: string; account: string; amount: number; attempt?: number };
  /** The paid order whose writes are not finished. A checkout that has it is never charged again. */
  closing?: CheckoutSessionRecord;
  /** The paid order could not be written, and its payment is being returned: it is not written any more. */
  returning?: true;
  /** Charges with no answer yet and payments the seller still holds (commerce/collect-payment.ts). */
  pendingPayments?: PendingPayment[];
  /** Counted after a refunded try, so the next charge is a new one. */
  collectAttempt?: number;
  /** The sale of a completed checkout is not booked yet: `yes` waits, `booking` is being booked now. */
  toBook?: 'yes' | 'booking';
  /** A refund the payment provider reported before the sale was booked; it is taken back with the booking (sale-refund-books.ts). */
  refundReported?: CheckoutSessionRecord['refundReported'];
}

/** Who calls: whether the request was signed by the platform it names, and the address it came from. */
export interface UcpCaller { signed: boolean; address?: string }

/** A refusal, carrying what UCP's error vocabulary calls it. `httpStatus` 200 is a business outcome. */
export class UcpError extends Error {
  constructor(
    public httpStatus: number, public code: string, message: string,
    public severity: 'recoverable' | 'requires_buyer_input' | 'requires_buyer_review' | 'unrecoverable' = 'unrecoverable',
    public path?: string,
  ) {
    super(message);
    this.name = 'UcpError';
  }
}

export const nowIso = (): string => new Date().toISOString();
const b64u = (s: string): string => Buffer.from(s, 'utf8').toString('base64url');

function newSessionId(sellerOwner: string): string {
  return `ucs_${b64u(sellerOwner)}_${randomBytes(16).toString('hex')}`;
}

/** The seller's GHII a checkout id names, or null for an id this node did not mint. */
export function sellerOfSessionId(id: string, config: AimeatConfig): string | null {
  const m = /^ucs_([A-Za-z0-9_-]{1,120})_[0-9a-f]{32}$/.exec(id);
  if (!m) return null;
  const owner = Buffer.from(m[1]!, 'base64url').toString('utf8');
  return /^[a-z0-9_-]{1,60}$/i.test(owner) ? `${owner}@${config.nodeId}` : null;
}

/** The seller's GHII an order id names (`uco_<owner>_<hex>`), or null. */
export function sellerOfOrderId(id: string, config: AimeatConfig): string | null {
  return sellerOfSessionId(id.replace(/^uco_/, 'ucs_'), config);
}

/** An order's id. Its random part is its own: the checkout's id is known to whoever saw a checkout link. */
export const newOrderId = (sellerOwner: string): string => `uco_${b64u(sellerOwner)}_${randomBytes(16).toString('hex')}`;

const UCP_TAGS = ['commerce', 'ucp'];
/** How a checkout's own record is written, and how an order and its webhook are (kept without an end). */
export const SESSION_WRITE = { tag: 'ucp', tags: UCP_TAGS, ttlHours: KEEP_HOURS, visibility: 'owner' as const };
export const ORDER_WRITE = { tag: 'ucp', tags: UCP_TAGS, ttlHours: null, visibility: 'owner' as const };
export const parseCheckout = (v: unknown): UcpGuestSession | null => (v ?? null) as UcpGuestSession | null;

// ── Pricing the lines ─────────────────────────────────────────────────────────────────────────

export interface UcpLineInput { item?: { id?: unknown }; quantity?: unknown; id?: unknown }

/**
 * One platform item id to a sku: a feed id of the place's own products, or a sku itself. A feed id
 * is resolved whatever currency its feed was read in. A listed product this checkout does not sell
 * (an app's one-time product, a shop item) is refused by name with the page it is bought on.
 */
async function skuOf(storage: Storage, config: AimeatConfig, itemId: string, path: string): Promise<string | null> {
  if (/^(offer|app-tool):/.test(itemId)) return itemId;
  if (!/^aim[0-9a-f]{20}$/.test(itemId)) return null;
  const owner = await resolvePlaceOwner(storage, config);
  if (!owner) return null;
  const listing = await listOwnerProducts(storage, config, owner, await getFeedSettings(storage, owner), 'any');
  const product = resolveFeedId(listing, itemId);
  if (product && !product.agentCheckout) {
    throw new UcpError(200, 'item_unavailable', `Item ${itemId} (${product.title}) is not sold through this checkout. It is bought on its own page: ${product.link}`, 'unrecoverable', path);
  }
  return product?.sku ?? null;
}

/**
 * The currencies a new checkout is tried in, in order: the one the platform prefers
 * (`context.currency`, a hint in UCP), the one the place's feeds show, then every other currency
 * the payment handlers here settle. The first one every line has a price in is the checkout's.
 */
async function currencyOrder(storage: Storage, config: AimeatConfig, preferred: unknown): Promise<FeedCurrency[]> {
  const taken = feedCurrencies();
  const owner = await resolvePlaceOwner(storage, config);
  const shown = owner ? feedCurrencyOf(await getFeedSettings(storage, owner)) : null;
  const hint = typeof preferred === 'string' ? preferred.toUpperCase() : '';
  return [...new Set([hint, shown, ...taken].filter((c): c is FeedCurrency => !!c && (taken as string[]).includes(c)))];
}

/** The line an id names, for the two kinds a person without an account can buy here. */
function refOf(sku: string): SellableRef | null {
  if (!sku.startsWith('offer:') && !sku.startsWith('app-tool:')) return null;
  try {
    const ref = parseItemId(sku);
    return { ...ref, offer_id: ref.offer_id ?? ref.tool };
    // eslint-disable-next-line aimeat/no-silent-catch -- the exception IS the answer here: the id names nothing, and the caller refuses it
  } catch { return null; }
}

export type Priced = { lines: UcpLine[]; sellerGhii: string; sellerOwner: string; currency: FeedCurrency };

/**
 * Price the lines in the first of `currencies` every line has a price in. A checkout that exists is
 * priced in its own currency only, so its currency never changes between the create and the charge.
 */
export async function priceLines(storage: Storage, config: AimeatConfig, raw: UcpLineInput[], currencies: FeedCurrency[]): Promise<Priced> {
  if (!Array.isArray(raw) || raw.length === 0) throw new UcpError(400, 'invalid_request', 'line_items needs at least one line.');
  if (raw.length > MAX_LINES) throw new UcpError(400, 'invalid_request', `At most ${MAX_LINES} lines in one checkout.`);
  let noPrice: CurrencyMiss | null = null;
  for (const currency of currencies) {
    try {
      return { ...(await priceLinesIn(storage, config, raw, currency)), currency };
    } catch (e) {
      if (!(e instanceof CurrencyMiss)) throw e;
      noPrice = e;
    }
  }
  const why = !noPrice ? 'This seller\'s payment setup takes no currency, so nothing can be bought here now.'
    : currencies.length === 1 ? `Item ${noPrice.itemId} has no ${currencies[0]} price, and this checkout is in ${currencies[0]} (${noPrice.detail}).`
      : `The lines of this checkout have no common currency among ${currencies.join(' and ')}, the ones this seller's payment setup takes. Item ${noPrice.itemId}: ${noPrice.detail}.`;
  throw new UcpError(200, 'item_unavailable', why, 'unrecoverable', noPrice?.path);
}

/** A line that has no price in the currency tried: the next currency is tried before anything is refused. */
class CurrencyMiss extends Error {
  constructor(public itemId: string, public detail: string, public path: string) { super(detail); }
}

async function priceLinesIn(storage: Storage, config: AimeatConfig, raw: UcpLineInput[], currency: FeedCurrency): Promise<Omit<Priced, 'currency'>> {
  const lines: UcpLine[] = [];
  let sellerGhii = '';
  let sellerOwner = '';
  for (let i = 0; i < raw.length; i++) {
    const r = raw[i]!;
    const itemId = typeof r.item?.id === 'string' ? r.item.id.slice(0, 500) : '';
    const quantity = Number.isInteger(r.quantity) && (r.quantity as number) > 0 && (r.quantity as number) <= 100 ? r.quantity as number : (r.quantity === undefined ? 1 : -1);
    if (quantity < 1) throw new UcpError(400, 'invalid_request', `line_items[${i}].quantity must be a whole number from 1 to 100.`);
    const sku = itemId ? await skuOf(storage, config, itemId, `$.line_items[${i}].item.id`) : null;
    const ref = sku ? refOf(sku) : null;
    if (!sku || !ref) throw new UcpError(200, 'item_unavailable', `Item ${itemId || '(none)'} is not sold here.`, 'unrecoverable', `$.line_items[${i}].item.id`);
    const resolver = getSellableResolver(ref.kind!);
    if (!resolver) throw new UcpError(200, 'item_unavailable', `Item ${itemId} is not sold here.`, 'unrecoverable', `$.line_items[${i}].item.id`);
    let sellable;
    try {
      sellable = await resolver.resolve(storage, config, { ...ref, currency, quantity }, GUEST_BUYER);
    } catch (e) {
      const code = e instanceof CommerceError ? e.code : 'item_unavailable';
      if (code === 'CURRENCY_NOT_SUPPORTED') throw new CurrencyMiss(itemId, e instanceof Error ? e.message : code, `$.line_items[${i}].item.id`);
      throw new UcpError(200, 'item_unavailable', `Item ${itemId} cannot be bought here now (${code}).`, 'unrecoverable', `$.line_items[${i}].item.id`);
    }
    // A buyer with no account here holds no morsels, so an item that is free and paced is not sold to
    // them: there is nothing to pay in money and no balance to pace from.
    if (sellable.unitPrice <= 0) {
      throw new UcpError(200, 'item_unavailable', `Item ${itemId} has no money price, so it is not sold to a buyer without an account here.`, 'unrecoverable', `$.line_items[${i}].item.id`);
    }
    if (!sellerGhii) { sellerGhii = sellable.sellerGhii; sellerOwner = sellable.sellerOwner; }
    else if (sellerGhii !== sellable.sellerGhii) {
      throw new UcpError(200, 'item_unavailable', 'Every line of one checkout must be sold by the same seller.', 'unrecoverable', `$.line_items[${i}].item.id`);
    }
    lines.push({
      id: `li_${i + 1}`, itemId, sku, kind: ref.kind as 'offer' | 'app-tool', agent: sellable.agentGaii,
      offerId: sellable.offerId, ...(ref.app ? { app: ref.app } : {}), title: sellable.title,
      unitPrice: sellable.unitPrice, quantity,
    });
  }
  return { lines, sellerGhii, sellerOwner };
}

function cleanBuyer(raw: unknown): UcpBuyer | null {
  if (!raw || typeof raw !== 'object') return null;
  const b = raw as Record<string, unknown>;
  const s = (v: unknown, max: number): string | undefined => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);
  const email = s(b.email, 200);
  const out: UcpBuyer = {
    ...(s(b.first_name, 100) ? { first_name: s(b.first_name, 100) } : {}),
    ...(s(b.last_name, 100) ? { last_name: s(b.last_name, 100) } : {}),
    ...(isValidEmail(email) ? { email } : {}),
    ...(s(b.phone_number, 40) ? { phone_number: s(b.phone_number, 40) } : {}),
  };
  return Object.keys(out).length ? out : null;
}

/** A digital product is delivered by email, so the buyer's email is the one field a checkout needs. */
export function statusOf(session: Pick<UcpGuestSession, 'buyer'>): UcpStatus {
  return session.buyer?.email ? 'ready_for_complete' : 'incomplete';
}

/** The seller a create would go to, or null when the lines name nothing sold here. For the replay check. */
export async function sellerOfLines(storage: Storage, config: AimeatConfig, lineItems: UcpLineInput[], preferredCurrency?: unknown): Promise<string | null> {
  try {
    return (await priceLines(storage, config, lineItems, await currencyOrder(storage, config, preferredCurrency))).sellerGhii;
  } catch (e) {
    // The create that follows refuses the same lines with the reason; here only the seller counts.
    logger.info('ucp: the lines of a create name no seller', { error: e instanceof Error ? e.message : String(e) });
    return null;
  }
}

const stillOpen = (s: UcpGuestSession): boolean => s.status !== 'completed' && s.status !== 'canceled' && !overdue(s);
const hostOf = (profileUrl: string): string => URL.parse(profileUrl)?.host ?? profileUrl;

/** The address of a caller as a checkout keeps it: a digest under the node's own key, so nobody reads the address back. */
async function openerOf(storage: Storage, address: string | undefined): Promise<string | undefined> {
  const key = address ? (await storage.getNodeKey())?.privateKey : undefined;
  return key ? createHmac('sha256', key).update(`ucp-opener|${address}`).digest('hex').slice(0, 16) : undefined;
}

/**
 * Refuse a create when the seller's room, or this caller's part of it, is used up (ROOM). Open counts
 * the checkouts that have not run out of time; canceled, completed and overdue ones are kept KEEP_HOURS
 * for replays and count as kept only (secaudit2026oct22). The records are read only once there are as
 * many as the smallest part. Without `caller` (a direct call of the service) the platform's part applies.
 * A deactivated seller is refused too. The route asks this before it claims an Idempotency-Key, so a
 * refused create writes nothing. Answers what the checkout keeps of the caller's address.
 */
export async function requireGuestRoom(storage: Storage, sellerGhii: string, profileUrl: string, caller?: UcpCaller): Promise<string | undefined> {
  await requireSelling(storage, sellerGhii);
  const opener = await openerOf(storage, caller?.address);
  const kept = await storage.countMemory([sellerGhii], { prefix: SESSION_PREFIX });
  if (kept < ROOM.unsignedAddress.open) return opener;
  const all = (await storage.listMemory(sellerGhii, { prefix: SESSION_PREFIX })).map((r) => r.value as unknown as UcpGuestSession);
  const full = (mine: UcpGuestSession[], part: { open: number; kept: number }): boolean =>
    mine.length >= part.kept || (mine.length >= part.open && mine.filter(stillOpen).length >= part.open);
  if (full(all, ROOM.seller)) throw new UcpError(429, 'rate_limited', 'This seller has too many open checkouts. Try again later.');
  const sameAddress = (s: UcpGuestSession): boolean => !!opener && s.opener === opener;
  if (caller && !caller.signed) {
    const unsigned = all.filter((s) => !s.signed);
    if (full(unsigned, ROOM.unsigned) || full(unsigned.filter(sameAddress), ROOM.unsignedAddress)) {
      throw new UcpError(429, 'rate_limited', 'Too many checkouts were opened at this seller without a signature. Finish or cancel an open one, sign the request (RFC 9421) with a key in the platform profile, or try again later.');
    }
    return opener;
  }
  const host = hostOf(profileUrl);
  const ofPlatform = all.filter((s) => (!caller || !!s.signed) && hostOf(s.platformProfile) === host);
  if (full(ofPlatform, ROOM.platform) || (!!caller && full(all.filter((s) => !!s.signed && sameAddress(s)), ROOM.address))) {
    throw new UcpError(429, 'rate_limited', 'This platform has too many open checkouts at this seller. Finish or cancel an open one, or try again later.');
  }
  return opener;
}

// ── The lifecycle ─────────────────────────────────────────────────────────────────────────────

export async function createGuestCheckout(
  storage: Storage, config: AimeatConfig,
  args: { profileUrl: string; lineItems: UcpLineInput[]; buyer?: unknown; currency?: unknown; caller?: UcpCaller },
): Promise<UcpGuestSession> {
  const { lines, sellerGhii, sellerOwner, currency } = await priceLines(storage, config, args.lineItems, await currencyOrder(storage, config, args.currency));
  const opener = await requireGuestRoom(storage, sellerGhii, args.profileUrl, args.caller);
  const now = nowIso();
  const buyer = cleanBuyer(args.buyer);
  const session: UcpGuestSession = {
    id: newSessionId(sellerOwner), status: 'incomplete', platformProfile: args.profileUrl,
    platformFamily: ucpAgentFamily(`profile="${args.profileUrl}"`) ?? 'other',
    sellerGhii, sellerOwner, currency, lines, buyer, orderId: null, lastError: null,
    createdAt: now, updatedAt: now, expiresAt: new Date(Date.now() + OPEN_MS).toISOString(),
    chargeTerms: true, ...(args.caller?.signed ? { signed: true as const } : {}), ...(opener ? { opener } : {}),
  };
  session.status = statusOf(session);
  // The id is new, so there is nothing to change: what is stored is this checkout.
  await updateRecord(storage, sellerGhii, sessionKey(session.id), parseCheckout, () => session, SESSION_WRITE);
  recordCheckoutStage(storage, config, { sellerGhii, family: session.platformFamily, stage: 'created' });
  return session;
}

/** Refuse to sell for a seller whose account is deactivated. The words are the shared rule's (commerce/seller-open.ts). */
export async function requireSelling(storage: Storage, sellerGhii: string): Promise<void> {
  const closed = await sellerMaySell(storage, sellerGhii);
  if (closed) throw new UcpError(200, 'item_unavailable', closed.message, 'unrecoverable');
}

/**
 * Refuse an unsigned call of a checkout that was opened signed. The platform profile a request names is
 * public, so without the signature anybody who learned the id could read the buyer, change the lines or
 * cancel (F-74227e8da0). A checkout opened unsigned keeps taking unsigned calls.
 */
function requireOpener(session: UcpGuestSession, caller: UcpCaller | undefined): void {
  if (session.signed && caller && !caller.signed) {
    throw new UcpError(401, 'signature_missing', 'This checkout was opened with a signed request, so every later request must be signed by the platform too (RFC 9421).');
  }
}

/** The stored checkout, for the platform that created it. One answer for "no such checkout" and "not yours": the id is the only thing a stranger has. */
async function storedCheckout(storage: Storage, config: AimeatConfig, id: string, profileUrl: string, caller: UcpCaller | undefined): Promise<UcpGuestSession> {
  const seller = sellerOfSessionId(id, config);
  const session = seller ? parseCheckout((await storage.getMemory(seller, sessionKey(id)))?.value) : null;
  if (!session || session.platformProfile !== profileUrl) throw new UcpError(404, 'not_found', 'No such checkout.');
  requireOpener(session, caller);
  return session;
}

/**
 * Refuse a call of a checkout that is absent, another platform's, or opened signed and called unsigned,
 * with no write. The routes ask it before an Idempotency-Key is claimed, so such a request writes
 * nothing under the seller (secaudit2026oct22).
 */
export async function requireGuestCheckout(storage: Storage, config: AimeatConfig, id: string, profileUrl: string, caller?: UcpCaller): Promise<void> {
  await storedCheckout(storage, config, id, profileUrl, caller);
}

/** The checkout, for the platform that created it. A checkout past its time reads as canceled. */
export async function readGuestCheckout(storage: Storage, config: AimeatConfig, id: string, profileUrl: string, caller?: UcpCaller): Promise<UcpGuestSession> {
  const session = await storedCheckout(storage, config, id, profileUrl, caller);
  if (overdue(session)) {
    // Decided on the stored record (services/record-cas.ts): a completion that claimed the checkout
    // after this read keeps its claim, and of two reads at the same moment one writes the cancel.
    let canceled = false;
    const stored = await updateRecord(storage, session.sellerGhii, sessionKey(id), parseCheckout, (cur) => {
      canceled = !!cur && overdue(cur);
      return canceled ? { ...cur!, status: 'canceled' as const, updatedAt: nowIso() } : UNCHANGED;
    }, SESSION_WRITE);
    if (!stored) throw new UcpError(404, 'not_found', 'No such checkout.');
    if (canceled) recordCheckoutStage(storage, config, { sellerGhii: stored.sellerGhii, family: stored.platformFamily, stage: 'expired' });
    return stored;
  }
  return session;
}

/** A checkout still open for change whose time has run out. */
function overdue(s: UcpGuestSession): boolean {
  return (s.status === 'incomplete' || s.status === 'ready_for_complete') && Date.parse(s.expiresAt) < Date.now();
}

export function requireChangeable(s: UcpGuestSession): void {
  if (s.status === 'complete_in_progress') throw new UcpError(200, 'checkout_locked', 'The checkout is being completed and cannot change now.', 'recoverable');
  if (s.status === 'completed' || s.status === 'canceled') throw new UcpError(200, 'checkout_closed', `The checkout is ${s.status}.`, 'unrecoverable');
}

/** PUT: a full replacement of the lines and the buyer. */
export async function updateGuestCheckout(
  storage: Storage, config: AimeatConfig, id: string, profileUrl: string, args: { lineItems: UcpLineInput[]; buyer?: unknown; caller?: UcpCaller },
): Promise<UcpGuestSession> {
  const session = await readGuestCheckout(storage, config, id, profileUrl, args.caller);
  requireChangeable(session);
  const priced = await priceLines(storage, config, args.lineItems, [session.currency]);
  if (priced.sellerGhii !== session.sellerGhii) throw new UcpError(200, 'item_unavailable', 'A checkout keeps its seller; open a new one for another seller.', 'unrecoverable');
  const buyer = cleanBuyer(args.buyer);
  const updated = await changeStoredCheckout(storage, session, id, (cur) => {
    const next = { ...cur, lines: priced.lines, buyer, updatedAt: nowIso() };
    return { ...next, status: statusOf(next) };
  });
  recordCheckoutStage(storage, config, { sellerGhii: session.sellerGhii, family: session.platformFamily, stage: 'updated' });
  return updated;
}

/**
 * Change the STORED checkout while it may still change, on its version (services/record-cas.ts). A PUT
 * or a cancel built on a copy read before a completion's claim put it back to changeable, and the next
 * completion charged the same shared payment token again (secaudit2026oct26).
 */
export async function changeStoredCheckout(
  storage: Storage, session: UcpGuestSession, id: string, change: (cur: UcpGuestSession) => UcpGuestSession,
): Promise<UcpGuestSession> {
  let refusal: unknown = null;
  const out = await updateRecord(storage, session.sellerGhii, sessionKey(id), parseCheckout, (cur) => {
    if (!cur) { refusal = new UcpError(404, 'not_found', 'No such checkout.', 'unrecoverable'); return UNCHANGED; }
    try { requireChangeable(cur); } catch (e) { refusal = e; return UNCHANGED; }
    refusal = null;
    return change(cur);
  }, SESSION_WRITE);
  if (refusal) throw refusal;
  return out!;
}

export async function cancelGuestCheckout(storage: Storage, config: AimeatConfig, id: string, profileUrl: string, caller?: UcpCaller): Promise<UcpGuestSession> {
  const session = await readGuestCheckout(storage, config, id, profileUrl, caller);
  requireChangeable(session);
  const updated = await changeStoredCheckout(storage, session, id, (cur) => ({ ...cur, status: 'canceled', updatedAt: nowIso() }));
  recordCheckoutStage(storage, config, { sellerGhii: session.sellerGhii, family: session.platformFamily, stage: 'canceled' });
  return updated;
}

// ── What the platform reads ───────────────────────────────────────────────────────────────────

/**
 * The payment handlers a checkout of this seller offers: Stripe's `com.stripe.payments` when the
 * seller gave their Stripe network profile (`profile_…`) and has a selling key. `environment`
 * follows the key: a test key is the sandbox.
 */
export async function sellerPaymentHandlers(storage: Storage, config: AimeatConfig, sellerGhii: string): Promise<Record<string, unknown[]>> {
  const feed = await getFeedSettings(storage, sellerGhii);
  const mode = sellerKeyMode(config, await readPsp(storage, sellerGhii));
  if (!feed.stripeProfileId || mode === 'none') return {};
  return {
    'com.stripe.payments': [{
      id: 'stripe_payments',
      version: '2026-06-25',
      spec: 'https://docs.stripe.com/agentic-commerce/ucp/stripe-payments-handler',
      schema: 'https://ucp.stripe.com/payments/2026-06-25/schema.json',
      available_instruments: [{ type: 'card', constraints: { brands: ['visa', 'mastercard', 'amex', 'discover'], tokenization: 'required' } }],
      config: { environment: mode === 'test' ? 'sandbox' : 'production', business_profile: feed.stripeProfileId },
    }],
  };
}

const cents = (micros: number): number => Math.round(micros / 10_000);
/**
 * One line's total in cents, rounded once over the line, and the checkout's total as their sum. The
 * platform is shown these and the card is charged exactly their sum (ucpChargeMicros). Each unit was
 * rounded to a cent before multiplying, while the charge rounded the exact total, so a price that is
 * not a whole number of cents showed one amount and charged another (secaudit2026oct22). For a whole
 * cent price both ways give the same number.
 */
const lineCents = (l: { unitPrice: number; quantity: number }): number => Math.round((l.unitPrice * l.quantity) / 10_000);
export const ucpTotalCents = (lines: Array<{ unitPrice: number; quantity: number }>): number => lines.reduce((n, l) => n + lineCents(l), 0);
/** The amount completion charges, in micro-units: the shown total, so the rail's rounding is exact. */
export const ucpChargeMicros = (lines: Array<{ unitPrice: number; quantity: number }>): number => ucpTotalCents(lines) * 10_000;

function linksOf(config: AimeatConfig): Array<{ type: string; url: string }> {
  const b = config.baseUrl.replace(/\/$/, '');
  return [
    { type: 'terms_of_service', url: `${b}/terms` },
    { type: 'privacy_policy', url: `${b}/privacy` },
  ];
}

/** The checkout as UCP 2026-08-25 shapes it. Amounts in minor units (cents). */
export function toUcpCheckout(s: UcpGuestSession, config: AimeatConfig, handlers: Record<string, unknown[]>): Record<string, unknown> {
  const subtotal = ucpTotalCents(s.lines);
  const messages: unknown[] = [];
  if (s.status === 'incomplete' && !s.buyer?.email) {
    messages.push({ type: 'error', code: 'missing', path: '$.buyer.email', content: 'The buyer\'s email is required: a digital product is delivered by email.', severity: 'recoverable' });
  }
  if (s.lastError && s.status !== 'completed') {
    messages.push({ type: 'error', code: s.lastError.code, content: s.lastError.message, severity: s.lastError.code === 'payment_failed' || s.lastError.code === 'price_changed' ? 'recoverable' : 'requires_buyer_input' });
  }
  if (Object.keys(handlers).length === 0 && s.status !== 'completed' && s.status !== 'canceled') {
    messages.push({ type: 'error', code: 'payment_failed', content: 'This seller takes no agent payment yet.', severity: 'unrecoverable' });
  }
  return {
    ucp: { version: UCP_VERSION, capabilities: { 'dev.ucp.shopping.checkout': [{ version: UCP_VERSION }] }, payment_handlers: handlers },
    id: s.id,
    status: s.status,
    currency: s.currency,
    line_items: s.lines.map((l) => ({
      id: l.id,
      item: { id: l.itemId, title: l.title, price: cents(l.unitPrice) },
      quantity: l.quantity,
      totals: [{ type: 'subtotal', amount: lineCents(l) }, { type: 'total', amount: lineCents(l) }],
    })),
    ...(s.buyer ? { buyer: s.buyer } : {}),
    totals: [{ type: 'subtotal', amount: subtotal }, { type: 'total', amount: subtotal }],
    links: linksOf(config),
    ...(messages.length ? { messages } : {}),
    expires_at: s.expiresAt,
    ...(s.status !== 'completed' && s.status !== 'canceled' ? { continue_url: `${config.baseUrl.replace(/\/$/, '')}/` } : {}),
    ...(s.orderId ? { order: { id: s.orderId, permalink_url: orderPermalink(config, s.orderId) } } : {}),
  };
}

export const orderPermalink = (config: AimeatConfig, orderId: string): string =>
  `${config.baseUrl.replace(/\/$/, '')}/ucp/${UCP_VERSION}/orders/${encodeURIComponent(orderId)}`;

/** The order as UCP 2026-08-25 shapes it: the full snapshot a webhook sends. */
export function toUcpOrder(order: CheckoutSessionRecord, config: AimeatConfig): Record<string, unknown> {
  const u = order.ucpOrder!;
  const lines = order.items.map((item, i) => {
    const id = u.lineIds[i] ?? `li_${i + 1}`;
    const fulfilled = Math.min(item.quantity, u.fulfilled[id] ?? 0);
    const total = lineCents(item);
    return {
      id,
      item: { id: u.itemIds?.[i] ?? `${item.kind}:${item.agent}:${item.offerId}`, title: item.title, price: cents(item.unitPrice) },
      quantity: { original: item.quantity, total: item.quantity, fulfilled },
      totals: [{ type: 'subtotal', amount: total }, { type: 'total', amount: total }],
      status: fulfilled >= item.quantity ? 'fulfilled' : (fulfilled > 0 ? 'partial' : 'processing'),
    };
  });
  const grand = lines.reduce((n, l) => n + (l.totals[1]!.amount as number), 0);
  return {
    ucp: { version: UCP_VERSION, capabilities: { 'dev.ucp.shopping.order': [{ version: UCP_VERSION }] } },
    id: order.id,
    checkout_id: u.checkoutId,
    permalink_url: orderPermalink(config, order.id),
    line_items: lines,
    fulfillment: {
      expectations: [{ id: 'exp_1', line_items: lines.map((l) => ({ id: l.id, quantity: l.quantity.total })), method_type: 'digital', destination: { email: order.guest?.email ?? undefined }, description: 'Delivered by the seller by email.' }],
      events: u.events,
    },
    adjustments: [],
    currency: order.currency,
    totals: [{ type: 'subtotal', amount: grand }, { type: 'total', amount: grand }],
  };
}

/** The order, for the platform that placed it. */
export async function readUcpOrder(storage: Storage, config: AimeatConfig, orderId: string, profileUrl: string): Promise<CheckoutSessionRecord> {
  const seller = sellerOfOrderId(orderId, config);
  const order = seller ? (await storage.getMemory(seller, orderKey(orderId)))?.value as CheckoutSessionRecord | undefined : undefined;
  if (!order?.ucpOrder || order.guest?.profileUrl !== profileUrl) throw new UcpError(200, 'not_found', 'No such order.');
  return order;
}

/**
 * @file src/commerce/hold-book.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The hold lifecycle of the commerce core (TINKI phase 1): a hold is money
 *   authorized on the BUYER's instrument toward one SELLER without moving — the covered bid and
 *   the escrow-by-deferred-capture primitive. Created through a payment handler's `authorize`,
 *   settled with `capture` (seller only, up to the held amount) or cancelled with `release`
 *   (either party). Holds are memory records: `commerce.hold.{id}` under the buyer owner's GHII is
 *   what counts, and `commerce.hold-in.{id}` under the seller owner's GHII is a copy, their inbound
 *   view. Expiry is lazy and SAFELY INSIDE Stripe's ~7-day uncaptured-intent window: an expired hold
 *   read flips to 'expired' after a best-effort rail release.
 *
 *   WHO MAY PLACE ONE. A hold commits the owner's money, so it asks what a purchase asks: an app's
 *   spend permission, an agent's daily limit, and a lead's approval for an agent that works for a team.
 *   A deactivated seller takes no hold and captures none.
 *
 *   ONE CHANGE AT A TIME. A capture, a release and an expiry first write `moving` on the buyer's record,
 *   on its version, and only then ask the rail. Two of them at once cannot leave captured money on a
 *   hold that says released. A capture the provider did not answer keeps its mark, and the next request
 *   asks the provider what came of it before it does anything else.
 *
 *   THE SAME HOLD ASKED AGAIN is one hold. The record is written before the rail is asked, at an
 *   address made of the buyer, the seller, the amount, the reference and the instrument, and it keeps
 *   the key the rail is asked with. A repeat gets the open hold, and after an unanswered authorization
 *   it asks about the same one. A hold placed after an earlier one ended has a key of its own, so the
 *   provider never answers with the authorization that ended.
 *
 *   TEST MONEY SAYS SO. The rail is chosen from the seller's own payment settings: the test money rail
 *   only for a seller without a Stripe key, and never for one with a live key, also when it is named
 *   (seller-money-mode.ts). A hold whose rail moves no money carries `test: true`, and its capture books
 *   nothing.
 *
 *   A CAPTURE IS A SALE. The state `captured`, the operator's fee, the seller's beneficiary shares and the
 *   entry on the seller's list of receivables (payable-book.ts) are written in one transaction, once, and
 *   the income after it. The shares follow the
 *   split the seller declared on `ext: "hold"`, `action: <purpose>`. A refund that the payment
 *   provider reports takes the fee and the shares that are not released back, a partial one in
 *   proportion (sale-refund-books.ts); a full one ends the hold (endHoldByCharge).
 * @structure HoldRecord · createHold · getHold · listHolds · captureHold · releaseHold · endHoldByCharge
 * @usage import { createHold, captureHold, releaseHold } from '../commerce/hold-book.js';
 * @version-history
 *   2026-12-26 — A capture's fee, shares, receivable and income are one write, made only while the seller's
 *     account stands (security review portion U3).
 *   2026-12-25 — Imports sellerKeyMode from psp-secrets.ts, where it moved.
 *   2026-12-24 — A captured hold is on the seller's list of receivables with the other sales (Jouni, 2026-12-24).
 *   2026-12-23 — A capture books its shares by payment and sale line, and a partial refund takes a
 *     still-accrued share and the fee back in proportion (security review portion 43).
 *   2026-12-23 — The rail follows the seller's payment settings and a test hold is marked; a capture books
 *     the operator's fee and the beneficiary shares, and a refund of it takes them back (security review
 *     portion 43, F-11da83ce7d, F-9bea51658d).
 *   2026-12-22 — A hold asks what a purchase asks (app permission, team approval, an open seller); a
 *     capture and a release claim the record on its version before the rail moves; the same hold asked
 *     again is one hold with its own provider key; a released hold gives the agent's daily limit back
 *     (security review portion 34, F-1d38fe6068).
 *   v1.2.2 — 2026-10-13 — A money hold picks test.money whenever AIMEAT_TEST_MONEY_HANDLER is on, on
 *     any node (ruling decision-testiraha-toimii-julkisella-nodella-kun-operaattori-kytkee-s).
 *   v1.2.1 — 2026-10-11 — A money hold picks test.money only on a loopback test node
 *     (utils/test-money-guard.ts); on any other node the flag no longer routes a hold to it.
 *   v1.2.0 — 2026-10-05 — The limit is checked and the amount counted in one compare-and-swap before the
 *     rail authorizes, and given back when the rail declines (secaudit 2026-10, PKG-6).
 *   v1.1.0 — 2026-10-02 — An agent's hold is held to the daily purchase limit its owner set on its card:
 *     refused past it before the rail authorizes, and counted toward today once authorized.
 *   v1.0.0 — 2026-08-06 — Initial hold book (TINKI phase 1)
 */
import { createHash, randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { PaymentContext, PaymentHandler } from './types.js';
import { getPaymentHandler, PaymentError } from './payment-handlers.js';
import { CommerceError } from './errors.js';
import { isMoneyCurrency, percentFee } from './money.js';
import { STRIPE_HANDLER_ID } from './stripe-handler.js';
import { sellerKeyMode } from './psp-secrets.js';
import { TEST_MONEY_HANDLER_ID } from './test-money-handler.js';
import { testMoneyHandlerActive } from '../utils/test-money-guard.js';
import { logger } from '../utils/logger.js';
import { agentPurchaseRefusal, reserveAgentPurchase, releaseAgentPurchase } from './agent-purchase-limit.js';
import { sellerMaySell } from './seller-open.js';
import { writeSaleIncome } from './sale-income.js';
import { paymentAccounts } from './payment-accounts.js';
import { emitChange } from '../services/event-bus.js';
import { isTestPayment, testRailRefusal } from './seller-money-mode.js';
import { settlePurchase } from './settle-purchase.js';
import { bookPayable } from './payable-book.js';
import { PossiblePaymentError } from './possible-payment.js';
import { commerceFeePercent } from '../services/morsel/marketplace-fee.js';
import { appSpendRefusal } from '../services/metered/access.js';
import { teamAgentGate } from '../services/team-record/action-gate.js';
import { updateRecord, UNCHANGED } from '../services/record-cas.js';

/** Holds expire safely inside Stripe's ~7-day uncaptured-card-intent window. */
const HOLD_TTL_MS = 6 * 24 * 60 * 60 * 1000;
/** How long one request has for its rail call before another may take the hold over. */
const BUSY_MS = 2 * 60 * 1000;
/** How long an unanswered authorization can be asked about: under the 24 hours Stripe keeps an idempotency key. */
const ASK_WINDOW_MS = 23 * 60 * 60 * 1000;
/** How many ended holds with the same words are looked past before an address of its own is made. */
const SLOTS = 200;
const COMMERCE = { tag: 'commerce', visibility: 'owner' as const };

export interface HoldRecord {
  id: string;
  status: 'held' | 'captured' | 'released' | 'expired';
  /** Free-form purpose the caller tracks ('bid', 'deposit', …) — the book does not interpret it. */
  purpose: string;
  buyerOwner: string;
  buyerGhii: string;
  /** The acting principal at creation (owner GHII or agent GAII) for attribution. */
  buyerIdentity: string;
  sellerOwner: string;
  sellerGhii: string;
  /** Held amount in the session currency's 6-decimal micro-units. */
  amount: number;
  currency: string;
  /** Set on capture; ≤ amount (partial capture = Vickrey second price). */
  capturedAmount?: number;
  /** The operator's fee on the captured amount, which the seller owes. Absent when there is none. */
  fee?: number;
  /** Set when the payment provider reported that the whole captured amount went back. */
  refundedAt?: string;
  /** The rail moves no money (the test money rail, or the seller's Stripe test key): this hold is worth nothing. */
  test?: true;
  handler: string;
  trackingCode: string;
  reference: string;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
}

/** The rail call that runs on a hold now, or whose outcome the provider did not say (`unknown`). */
interface Moving { kind: 'capture' | 'release' | 'expire'; amount?: number; at: string; unknown?: boolean }
/** An authorization that is being asked for: `key` is what the rail knows it by. */
interface Placing { key: string; at: string; state: 'running' | 'unknown' | 'refused' }
/** The record as stored: a hold, or one the rail has not authorized yet (`placing`). */
type StoredHold = Omit<HoldRecord, 'status'> & { status: HoldRecord['status'] | 'placing'; moving?: Moving; placing?: Placing };

/** The principal that asks, when a request made the call: its roles and scopes decide what it may commit. */
export type HoldCaller = { sub: string; roles: string[]; scopes: string[]; appGrantId?: string | null };

/** Whose daily limit a hold counts toward, by the identity that placed it. */
const holderOf = (identity: string) => ({ sub: identity, roles: identity.includes('#') ? ['agent'] : ['owner'] });

const holdKey = (id: string) => `commerce.hold.${id}`;
const holdInKey = (id: string) => `commerce.hold-in.${id}`;

const stored = (v: unknown): StoredHold | null => (v && typeof v === 'object' ? v as StoredHold : null);
const held = (h: StoredHold | null): h is HoldRecord & StoredHold => !!h && h.status !== 'placing';
const running = (at: string): boolean => Date.now() - new Date(at).getTime() < BUSY_MS;

/** The hold as a party reads it, without the node's own marks. */
function shown(h: HoldRecord & StoredHold): HoldRecord {
  const hold: StoredHold = { ...h };
  delete hold.moving;
  delete hold.placing;
  return hold as HoldRecord;
}

/** Copy the hold to the seller's inbound view, never an older state over a newer one. */
async function copyToSeller(storage: Storage, hold: HoldRecord): Promise<void> {
  await updateRecord<StoredHold | null>(storage, hold.sellerGhii, holdInKey(hold.id), stored,
    cur => (cur && cur.updatedAt > hold.updatedAt ? UNCHANGED : hold), COMMERCE);
}

/** Whether a rail's refusal is definite: it answered, and nothing moved. */
function refusedByRail(err: unknown): boolean {
  const e = err as { statusCode?: unknown; code?: unknown } | null;
  return !(err instanceof PossiblePaymentError) && typeof e?.statusCode === 'number' && e.statusCode >= 400 && e.statusCode < 500 && e.code !== 'PSP_NOT_CONFIGURED';
}

/** The seller's PSP credentials ride to the handler exactly like sellables load them. */
async function sellerFor(storage: Storage, hold: Pick<HoldRecord, 'sellerGhii' | 'sellerOwner'>): Promise<{ ghii: string; owner: string; psp?: unknown }> {
  const pspRec = await storage.getMemory(hold.sellerGhii, 'commerce.psp');
  return { ghii: hold.sellerGhii, owner: hold.sellerOwner, psp: pspRec?.value };
}

/**
 * Resolve a handler that can back holds for this currency, or throw a 422 naming the gap. Without a
 * named one it follows the seller's payment settings (`psp`): the test money rail stands in only where
 * the seller has no Stripe key, and a named one never replaces a live key.
 */
function holdHandler(config: AimeatConfig, currency: string, psp: unknown, handlerId?: string): PaymentHandler {
  const id = handlerId
    ?? (isMoneyCurrency(currency)
      ? (testMoneyHandlerActive(config) && sellerKeyMode(config, psp) === 'none' ? TEST_MONEY_HANDLER_ID : STRIPE_HANDLER_ID)
      : undefined);
  const handler = id ? getPaymentHandler(id) : undefined;
  if (!handler || !handler.currencies.includes(currency) || !handler.authorize || !handler.capture || !handler.release) {
    throw new CommerceError('HOLD_UNSUPPORTED', 422,
      `No hold-capable payment handler for currency "${currency}" — holds need a money rail with authorize/capture/release`);
  }
  const wrongRail = testRailRefusal(config, { handler: handler.id, psp, liveOnly: true });
  if (wrongRail) throw wrongRail;
  return handler;
}

export interface HoldArgs {
  buyerOwner: string;
  buyerIdentity: string;
  sellerOwner: string;
  amount: number;
  currency: string;
  purpose: string;
  reference: string;
  handlerId?: string;
  instrument?: unknown;
  /** Who asks. Without it (the node's own call) the identity says whether an agent's limit applies. */
  caller?: HoldCaller | null;
}

type Parties = { buyerGhii: string; sellerGhii: string; handler: string };

/** The address of the n-th hold with these words: the same request asked twice finds the same record. */
function holdAddress(args: HoldArgs, p: Parties, n: number): string {
  const words = JSON.stringify([p.buyerGhii, p.sellerGhii, p.handler, args.amount, args.currency, args.purpose, args.reference, args.instrument ?? null, n]);
  return `hold-${createHash('sha256').update(words).digest('hex').slice(0, 32)}`;
}

/** The open hold these words name already, or the record to authorize, claimed for this request. */
async function claimPlace(storage: Storage, args: HoldArgs, p: Parties): Promise<{ open: HoldRecord } | { hold: StoredHold }> {
  for (let n = 0; ; n++) {
    const id = n < SLOTS ? holdAddress(args, p, n) : `hold-${randomUUID()}`;
    const out: { found: { open: HoldRecord } | { hold: StoredHold } | null } = { found: null };
    await updateRecord<StoredHold | null>(storage, p.buyerGhii, holdKey(id), stored, cur => {
      out.found = null;
      const now = new Date();
      if (held(cur)) {
        if (cur.status === 'held' && new Date(cur.expiresAt).getTime() > now.getTime()) out.found = { open: shown(cur) };
        return UNCHANGED;
      }
      const last = cur?.placing;
      if (last?.state === 'running' && running(last.at)) {
        throw new CommerceError('HOLD_BUSY', 409, 'The same hold is being placed now. Read your holds in a minute, or ask again.');
      }
      // An authorization nobody heard about is asked for again with the same key; one that was refused, or is too old to ask about, starts again.
      const ask = last && last.state !== 'refused' && now.getTime() - new Date(last.at).getTime() < ASK_WINDOW_MS;
      const hold: StoredHold = {
        id, status: 'placing', purpose: args.purpose,
        buyerOwner: args.buyerOwner, buyerGhii: p.buyerGhii, buyerIdentity: args.buyerIdentity,
        sellerOwner: args.sellerOwner, sellerGhii: p.sellerGhii,
        amount: args.amount, currency: args.currency, handler: p.handler, trackingCode: '', reference: args.reference,
        createdAt: ask ? cur!.createdAt : now.toISOString(), updatedAt: now.toISOString(), expiresAt: '',
        placing: { key: ask ? last.key : randomUUID(), at: now.toISOString(), state: 'running' },
      };
      out.found = { hold };
      return hold;
    }, COMMERCE);
    if (out.found) return out.found;
  }
}

/** What a hold asks of whoever places it, as a purchase does: throws the refusal, before the rail is asked. */
async function askPermission(storage: Storage, config: AimeatConfig, args: HoldArgs, p: Parties, holder: { sub?: string; roles: string[] }): Promise<void> {
  const app = await appSpendRefusal(storage, args.caller ?? null);
  if (app?.kind === 'scope_required') throw new CommerceError('SCOPE_REQUIRED', 403, `This app was not granted the "${app.scope}" permission, so it cannot spend on your behalf.`);
  if (app) throw new CommerceError('APP_SPEND_CAP_REACHED', 403, `This app has reached the spending limit you set for it (${app.capMorsels} morsels).`);
  // An agent's hold is money it commits in the owner's name, so the daily purchase limit the owner set
  // on its card applies here as it does to a checkout (commerce/agent-purchase-limit.ts).
  const limit = await agentPurchaseRefusal(storage, config, { buyerGhii: p.buyerGhii, currency: args.currency, total: args.amount, kind: 'hold' }, holder);
  if (limit) throw limit;
  if (!args.caller?.sub) return;
  // An agent that works for a team commits money only after a lead approved this hold (services/team-record/action-gate.ts).
  const team = await teamAgentGate({ storage, config }, args.caller.sub, 'pay',
    { hold: [p.sellerGhii, args.amount, args.currency, args.purpose, args.reference] },
    `place a hold of ${(args.amount / 1_000_000).toFixed(2)} ${args.currency} toward ${args.sellerOwner} (${args.purpose}: ${args.reference})`);
  if (team) throw new CommerceError(team.code, team.status, team.message);
}

export async function createHold(storage: Storage, config: AimeatConfig, args: HoldArgs): Promise<HoldRecord> {
  if (!Number.isFinite(args.amount) || args.amount <= 0) {
    throw new CommerceError('INVALID_AMOUNT', 422, 'Hold amount must be a positive number of micro-units');
  }
  const sellerGhii = await resolveSellerGhii(storage, config, args.sellerOwner);
  const buyerGhii = `${args.buyerOwner}@${config.nodeId}`;
  if (sellerGhii === buyerGhii) {
    throw new CommerceError('SELF_HOLD', 422, 'A hold toward yourself has no meaning');
  }
  const seller = await sellerFor(storage, { sellerGhii, sellerOwner: args.sellerOwner });
  const handler = holdHandler(config, args.currency, seller.psp, args.handlerId);
  const closed = await sellerMaySell(storage, sellerGhii);
  if (closed) throw closed;
  const parties: Parties = { buyerGhii, sellerGhii, handler: handler.id };
  const holder = args.caller ?? holderOf(args.buyerIdentity);
  await askPermission(storage, config, args, parties, holder);

  const place = await claimPlace(storage, args, parties);
  if ('open' in place) return place.open;
  const placing = place.hold.placing!;
  const spend = { buyerGhii, currency: args.currency, total: args.amount, kind: 'hold' as const };
  /** Put the claim down: refused, or not answered. Never touches a claim another request took over. */
  const putDown = (state: 'refused' | 'unknown'): Promise<unknown> => updateRecord<StoredHold | null>(storage, buyerGhii, holdKey(place.hold.id), stored,
    cur => (cur?.status === 'placing' && cur.placing?.at === placing.at && cur.placing.key === placing.key ? { ...cur, placing: { ...placing, state } } : UNCHANGED), COMMERCE);
  // Checked and counted in one step before the rail authorizes (secaudit 2026-10, PKG-6), and given
  // back when the rail declines.
  const reserved = await reserveAgentPurchase(storage, config, spend, holder);
  if (reserved) { await putDown('refused'); throw reserved; }
  const ctx: PaymentContext = { config, storage };
  let trackingCode: string;
  try {
    ({ trackingCode } = await handler.authorize!(ctx, {
      buyerGhii, amount: args.amount, currency: args.currency,
      reference: `${args.reference} ${placing.key}`, instrument: args.instrument, seller,
    }));
  } catch (err) {
    await releaseAgentPurchase(storage, spend, holder);
    const refused = refusedByRail(err);
    await putDown(refused ? 'refused' : 'unknown');
    if (refused || (err as { code?: unknown }).code === 'PSP_NOT_CONFIGURED') throw err;
    logger.warn('[holds] the provider did not say whether it reserved the money', { hold: place.hold.id, seller: sellerGhii, error: String(err) });
    throw new PaymentError('HOLD_OUTCOME_UNKNOWN', 502,
      'The payment provider did not answer in time, so it is not known whether the amount is reserved. Nothing was charged. '
      + 'Ask for the same hold again in a minute: this server then asks about the same reservation. If you do not, the reservation ends by itself within 7 days.');
  }
  const now = new Date().toISOString();
  const rest = { ...place.hold };
  delete rest.placing;
  const hold: HoldRecord = {
    ...rest, status: 'held', trackingCode, createdAt: now, updatedAt: now, expiresAt: new Date(Date.now() + HOLD_TTL_MS).toISOString(),
    ...(isTestPayment(config, { handler: handler.id, psp: seller.psp }) ? { test: true as const } : {}),
  };
  // A request that took a stalled claim over asked with the same key and has the same reservation.
  const after = await updateRecord<StoredHold | null>(storage, buyerGhii, holdKey(hold.id), stored,
    cur => (cur && cur.status !== 'placing' ? UNCHANGED : hold), COMMERCE);
  const kept = held(after) ? shown(after) : hold;
  await copyToSeller(storage, kept);
  return kept;
}

/** The seller must exist on this node — a hold toward a name typo would strand money authorizations. */
async function resolveSellerGhii(storage: Storage, config: AimeatConfig, sellerOwner: string): Promise<string> {
  const ghii = await storage.getGHIIByOwner(sellerOwner);
  if (!ghii) throw new CommerceError('SELLER_NOT_FOUND', 404, `No such owner on this node: ${sellerOwner}`);
  return `${sellerOwner}@${config.nodeId}`;
}

/** Where the record of a hold that counts is: the buyer's, or the seller's copy when the buyer's is gone. */
async function findHold(storage: Storage, callerGhii: string, id: string): Promise<{ hold: HoldRecord & StoredHold; owner: string; key: string } | null> {
  const own = stored((await storage.getMemory(callerGhii, holdKey(id)))?.value);
  if (held(own)) return { hold: own, owner: callerGhii, key: holdKey(id) };
  const copy = stored((await storage.getMemory(callerGhii, holdInKey(id)))?.value);
  if (!held(copy)) return null;
  const buyers = stored((await storage.getMemory(copy.buyerGhii, holdKey(id)))?.value);
  return held(buyers) && buyers.sellerGhii === callerGhii
    ? { hold: buyers, owner: copy.buyerGhii, key: holdKey(id) }
    : { hold: copy, owner: callerGhii, key: holdInKey(id) };
}

/**
 * Read a hold as one of its parties. Callers outside the hold get NOT_FOUND (no existence leak).
 * Lazy expiry happens here: an overdue 'held' hold is released on the rail (best effort) and
 * flipped to 'expired' before being returned. A hold that is being settled is returned as it is.
 */
export async function getHold(storage: Storage, config: AimeatConfig, callerOwner: string, id: string): Promise<HoldRecord> {
  const found = await findHold(storage, `${callerOwner}@${config.nodeId}`, id);
  if (!found) throw new CommerceError('HOLD_NOT_FOUND', 404, `No hold ${id} for this owner`);
  const { hold } = found;
  if (hold.status === 'held' && new Date(hold.expiresAt).getTime() < Date.now() && !(hold.moving && running(hold.moving.at) && !hold.moving.unknown)) {
    try {
      return await settle(storage, config, found, 'expire');
    } catch (err) {
      // Another request settled it meanwhile, or the provider does not say what came of a capture: read it as it is now.
      logger.warn('[holds] an overdue hold could not be ended now', { hold: id, error: String(err) });
      const now = await findHold(storage, `${callerOwner}@${config.nodeId}`, id);
      return shown(now?.hold ?? hold);
    }
  }
  return shown(hold);
}

/** List holds where the caller is buyer (default) or seller (side='seller'), newest first. */
export async function listHolds(storage: Storage, config: AimeatConfig, callerOwner: string, side: 'buyer' | 'seller', limit: number): Promise<HoldRecord[]> {
  const callerGhii = `${callerOwner}@${config.nodeId}`;
  const rows = await storage.listMemory(callerGhii, { prefix: side === 'seller' ? 'commerce.hold-in.' : 'commerce.hold.' });
  return rows
    .map((r) => stored(r.value))
    .filter(held)
    .map(shown)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, limit);
}

/** The refusal of a capture or a release of a hold that is no longer open. */
function notOpen(kind: Moving['kind'], status: string): CommerceError {
  return new CommerceError(kind === 'capture' ? 'HOLD_NOT_CAPTURABLE' : 'HOLD_NOT_RELEASABLE', 409, `Hold is ${status}, not held`);
}

/**
 * One change of an open hold, from the claim on the record to the state it ends in. The claim is taken on
 * the record's version, so of a capture and a release at the same moment one reaches the rail. A capture
 * whose answer never came is asked about first: the money may be with the seller already.
 */
async function settle(
  storage: Storage, config: AimeatConfig, at: { hold: HoldRecord; owner: string; key: string }, kind: Moving['kind'], amount?: number,
): Promise<HoldRecord> {
  const handler = getPaymentHandler(at.hold.handler);
  if (!handler) throw new CommerceError('HOLD_RAIL_GONE', 500, `Payment handler ${at.hold.handler} is not registered`);
  // Before the claim: the seller's account can be erased while the rail answers (payment-accounts.ts).
  const accounts = await paymentAccounts(storage, [at.hold.sellerGhii]);
  const mine: Moving = { kind, at: new Date().toISOString(), ...(amount === undefined ? {} : { amount }) };
  const before: { moving?: Moving } = {};
  const claimed = await updateRecord<StoredHold | null>(storage, at.owner, at.key, stored, cur => {
    if (!held(cur)) throw new CommerceError('HOLD_NOT_FOUND', 404, `No hold ${at.hold.id} for this owner`);
    if (cur.status !== 'held') throw notOpen(kind, cur.status);
    if (cur.moving && !cur.moving.unknown && running(cur.moving.at)) throw new CommerceError('HOLD_BUSY', 409, 'This hold is being settled now. Read it again in a minute.');
    before.moving = cur.moving;
    return { ...cur, moving: mine };
  }, COMMERCE);
  const hold = claimed as HoldRecord & StoredHold;
  const ctx: PaymentContext = { config, storage };
  const seller = await sellerFor(storage, hold);

  /** Write how the claim ended, on the claim itself, and copy the hold to a seller whose account stands. `book` runs only when this call wrote it. */
  const write = async (change: Partial<HoldRecord>, moving?: Moving, book?: () => Promise<unknown>): Promise<HoldRecord> => {
    let mineWrote = false;
    const after = await updateRecord<StoredHold | null>(storage, at.owner, at.key, stored, cur => {
      mineWrote = false;
      if (!held(cur) || cur.moving?.at !== mine.at || cur.moving.kind !== kind) return UNCHANGED;
      mineWrote = true;
      const rest = { ...cur };
      delete rest.moving;
      return { ...rest, ...change, updatedAt: new Date().toISOString(), ...(moving ? { moving } : {}) };
    }, COMMERCE);
    const now = shown(held(after) ? after : { ...hold, ...change });
    await accounts.claim([hold.sellerGhii], () => copyToSeller(storage, now));
    if (mineWrote && book) await book();
    return now;
  };
  const captured = async (micros: number): Promise<HoldRecord> => {
    // A hold placed before 2026-12-23 carries no mark; its rail still says it.
    const test = !!hold.test || isTestPayment(config, { handler: hold.handler, psp: seller.psp });
    const fee = test || !isMoneyCurrency(hold.currency) ? 0 : percentFee(micros, commerceFeePercent(config));
    // The state and the bookings in one transaction, and the bookings only by the call that wrote the
    // state: a capture two requests finish is booked once. The seller's income is written with them, and all
    // of it only while the seller's account stands: for an erased one the buyer's hold says how it ended.
    const state: Partial<HoldRecord> = { status: 'captured', capturedAmount: micros, ...(fee > 0 ? { fee } : {}) };
    let earned = false;
    const done = await accounts.claim([hold.sellerGhii], () => storage.transaction(async () => {
      const ended = await write(state, undefined, async () => {
        if (!test && isMoneyCurrency(hold.currency)) await bookCapture(storage, config, hold, { fee, net: micros - fee });
        await listReceivable(ctx, hold, micros - fee, test);
      });
      earned = await writeSaleIncome(storage, {
        sellerGhii: hold.sellerGhii, payment: hold.trackingCode, amount: micros, currency: hold.currency,
        what: `Hold ${hold.id}: ${hold.reference}`, counterparty: hold.buyerIdentity, test,
      });
      return ended;
    }));
    if (earned) emitChange('finance', hold.sellerGhii);
    await giveBackLimit(storage, hold, hold.amount - micros);
    return done === 'gone' ? write(state) : done;
  };

  const earlier = before.moving;
  if (earlier?.kind === 'capture' && handler.holds) {
    let made: boolean;
    try {
      made = (await handler.holds(ctx, { trackingCode: hold.trackingCode, seller })).held;
    } catch (err) {
      await write({}, { ...earlier, unknown: true });
      throw err;
    }
    if (made) {
      const done = await captured(earlier.amount ?? hold.amount);
      if (kind === 'release') throw notOpen(kind, done.status);
      return done;
    }
  }
  if (kind === 'capture') {
    try {
      await handler.capture!(ctx, { amount: amount!, currency: hold.currency, trackingCode: hold.trackingCode, reference: hold.reference, seller });
    } catch (err) {
      await write({}, refusedByRail(err) ? undefined : { ...mine, unknown: true });
      throw err;
    }
    return captured(amount!);
  }
  try {
    await handler.release!(ctx, { trackingCode: hold.trackingCode, seller });
  } catch (err) {
    // An expiry tolerates a rail that already voided the authorization; an explicit release does not:
    // the caller deserves to know the rail refused.
    if (kind === 'release') { await write({}); throw err; }
    logger.warn(`[holds] expiry release failed for ${hold.id}: ${err instanceof Error ? err.message : String(err)}`);
  }
  const done = await write({ status: kind === 'release' ? 'released' : 'expired' });
  await giveBackLimit(storage, hold, hold.amount);
  return done;
}

const sharesCode = (trackingCode: string): string => `hold_${trackingCode}`;

/** The operator's fee and the seller's beneficiary shares of a captured hold, as at a checkout. A booking that fails is logged: the money is with the seller. */
async function bookCapture(storage: Storage, config: AimeatConfig, hold: HoldRecord, sum: { fee: number; net: number }): Promise<void> {
  const context = { hold: hold.id, seller: hold.sellerGhii, trackingCode: hold.trackingCode };
  await settlePurchase(storage, config, {
    from: 'delivered',
    steps: [{
      books: [{ kind: 'fee', fee: sum.fee, currency: hold.currency, sellerGhii: hold.sellerGhii, buyerRef: hold.buyerGhii, trackingCode: hold.trackingCode, handler: hold.handler, saleTotal: sum.fee + sum.net }],
      tolerant: { message: '[holds] the operator\'s fee on a captured hold was not booked', context: { ...context, fee: sum.fee, currency: hold.currency } },
    }, {
      books: [{
        kind: 'shares', sellerGhii: hold.sellerGhii, ext: 'hold', action: hold.purpose, net: sum.net, currency: hold.currency,
        trackingCode: sharesCode(hold.trackingCode), buyerRef: hold.buyerGhii, reference: `hold:${hold.id}`,
        payment: hold.trackingCode, saleTotal: sum.fee + sum.net,
      }],
      tolerant: { message: '[holds] the revenue split of a captured hold was not booked; the seller keeps the whole cut', context },
    }],
  });
}

/**
 * The captured hold on the seller's list of receivables, as a checkout's payout entry is (stripe-handler.ts
 * payout): the net, as paid, because the charge is on the seller's own account. The test money rail keeps
 * its own ledger and has no entry here on any sale; a card in Stripe's test mode is listed as a test. A
 * failure is logged and undone alone: the money is with the seller.
 */
async function listReceivable(ctx: PaymentContext, hold: HoldRecord, net: number, test: boolean): Promise<void> {
  if (hold.handler === TEST_MONEY_HANDLER_ID || net <= 0) return;
  try {
    await ctx.storage.savepoint(() => bookPayable(ctx, hold.sellerGhii, hold.trackingCode, {
      amount: net, currency: hold.currency, reference: `hold:${hold.id}`, buyerGhii: hold.buyerGhii, method: 'stripe', status: 'settled', ...(test ? { test: true as const } : {}),
    }));
  } catch (err) {
    logger.error('[holds] a captured hold was not put on the seller\'s list of receivables', { hold: hold.id, seller: hold.sellerGhii, trackingCode: hold.trackingCode, amount: net, currency: hold.currency, error: String(err) });
  }
}

/**
 * The payment provider reported that the payment `payment` of a hold this seller captured was refunded in
 * full or lost in a chargeback: the hold says so. Its fee and shares go back before this, by the sum that
 * went back (sale-refund-books.ts), because a chargeback can be about a part of the payment. Answers the
 * hold's id, or null when no captured hold is meant or it was done before (commerce/refund-ends.ts).
 */
export async function endHoldByCharge(storage: Storage, sellerGhii: string, payment: string): Promise<string | null> {
  const rows = await storage.listMemory(sellerGhii, { prefix: 'commerce.hold-in.' });
  const copy = rows.map(r => stored(r.value)).filter(held).find(h => h.trackingCode === payment && h.sellerGhii === sellerGhii);
  const found = copy && await findHold(storage, sellerGhii, copy.id);
  if (!found || found.hold.status !== 'captured' || found.hold.refundedAt) return null;
  const at = new Date().toISOString();
  const after = await updateRecord<StoredHold | null>(storage, found.owner, found.key, stored,
    cur => (held(cur) && cur.status === 'captured' && !cur.refundedAt ? { ...cur, refundedAt: at, updatedAt: at } : UNCHANGED), COMMERCE);
  if (held(after)) await copyToSeller(storage, shown(after));
  return found.hold.id;
}

/** What a hold counted against its agent's daily limit and did not take, given back on the day it was counted. */
async function giveBackLimit(storage: Storage, hold: HoldRecord, micros: number): Promise<void> {
  if (micros <= 0 || hold.createdAt.slice(0, 10) !== new Date().toISOString().slice(0, 10)) return;
  await releaseAgentPurchase(storage, { buyerGhii: hold.buyerGhii, currency: hold.currency, total: micros, kind: 'hold' }, holderOf(hold.buyerIdentity));
}

/** Capture: SELLER only, up to the held amount (partial = second price). */
export async function captureHold(storage: Storage, config: AimeatConfig, callerOwner: string, id: string, amount?: number): Promise<HoldRecord> {
  const hold = await getHold(storage, config, callerOwner, id);
  const callerGhii = `${callerOwner}@${config.nodeId}`;
  if (callerGhii !== hold.sellerGhii) {
    throw new CommerceError('NOT_SELLER', 403, 'Only the seller may capture a hold');
  }
  if (hold.status !== 'held') throw notOpen('capture', hold.status);
  const captureAmount = amount ?? hold.amount;
  if (!Number.isFinite(captureAmount) || captureAmount <= 0 || captureAmount > hold.amount) {
    throw new CommerceError('CAPTURE_OVER_HELD', 422, `Capture must be within (0, ${hold.amount}] micro-units`);
  }
  const closed = await sellerMaySell(storage, hold.sellerGhii);
  if (closed) throw closed;
  return settle(storage, config, (await findHold(storage, callerGhii, id))!, 'capture', captureAmount);
}

/** Release: buyer or seller may cancel an open hold. */
export async function releaseHold(storage: Storage, config: AimeatConfig, callerOwner: string, id: string): Promise<HoldRecord> {
  const hold = await getHold(storage, config, callerOwner, id);
  const callerGhii = `${callerOwner}@${config.nodeId}`;
  if (hold.status !== 'held') throw notOpen('release', hold.status);
  return settle(storage, config, (await findHold(storage, callerGhii, id))!, 'release');
}

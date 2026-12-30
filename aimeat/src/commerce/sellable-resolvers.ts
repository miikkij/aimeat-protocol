/**
 * @file src/commerce/sellable-resolvers.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Sellable-resolver registry (TARGET-033 phase 4): pluggable sources of "things for
 *   sale" the checkout core can price and fulfill. Core registers the `offer` resolver (agent
 *   offers), `app-tool` (priced tools on a published app) and `ext-call` (priced raw extension
 *   calls). A resolver returns a Sellable — optionally with a custom `distribute` callback that
 *   replaces the default single-seller payout when a sale has to be split several ways.
 * @structure SellableResolver · registerSellableResolver · getSellableResolver ·
 *   resetSellableResolvers · offerSellableResolver (core 'offer' kind) ·
 *   appToolSellableResolver (core 'app-tool' kind, TARGET-034 phase A) ·
 *   extCallSellableResolver (core 'ext-call' kind — priced raw-call money channel, rm-commercial-raw-calls)
 * @usage
 *   registerSellableResolver(offerSellableResolver());
 *   registerSellableResolver(appToolSellableResolver());
 *   const sellable = await getSellableResolver(ref.kind).resolve(storage, config, ref, buyerOwner);
 * @version-history
 *   2026-12-30 — An offer is read with models/stored-offers.ts; one with a money price nobody can read is
 *     sold to nobody (security review portion 98, V2-3).
 *   2026-12-28 — An offer line that is refused answers for an agent hidden from the buyer as for a missing one;
 *     its offer that is for sale is sold as before (security review portion 87).
 *   2026-12-28 — A line whose extension was read already is priced and sold for that record (extensionOfLine;
 *     security review portions 85 and 86, F-1).
 *   2026-12-26 — An app tool delivered as a task carries the seller's fixed input over the buyer's, as a
 *     tool that is called does (security review portion 78).
 *   2026-12-27 — An offer and an extension call of a closed account, and an offer of an agent a moderator decided
 *     against, are refused as ones that do not exist (consumer accounts phase 5).
 *   2026-12-26 — Another owner's private offer answers OFFER_NOT_FOUND, and a tool of a closed or hidden app
 *     APP_TOOLS_NOT_FOUND, as an offer and an app that are not there do (consumer accounts phase 3).
 *   2026-12-26 — A paid extension call is not sold while the operator has extensions turned off: it could
 *     not run (services/feature-switch/shipped.ts; security review portion U8).
 *   2026-12-26 — A tool of an app only its owner opens is a missing one to every buyer.
 *   2026-12-25 — A paid extension call names its extension by every address its call takes, and a tool's
 *     binding is read for its app (services/component-address/address.ts).
 *   2026-12-25 — SellableRef states the price the buyer read (security review portion 56).
 *   2026-12-23 — The token of a paid extension call says which payment and checkout its share is from, and
 *     whether it was a test payment (security review portion 43, F-52cac75f0b).
 *   2026-12-22 — A paid extension call with a quantity above 1 is refused 400 INVALID_ITEM, as an app tool's
 *     is (requireOneUnit): it was charged that many times and gave one call (security review portion 34,
 *     F-f13c246be9). The choice of a line's price in the checkout's currency is one function, priceLineIn.
 *   2026-12-16 — An app-tool line item of an app the operator hid is refused 404 APP_NOT_FOUND for
 *     another owner (services/app-access/purchase-gate.ts appSaleRefused), as the catalog and the shopping
 *     feed leave the tool out (security review portion 22, C2).
 *   2026-12-07 — An app-tool line item reads the manifest at the signed-in level on a closed node.
 *   2026-11-20 — An app-tool line item's `app` takes the app named without `.html`
 *     (services/app-tools-record/manifest-read.ts resolveToolManifestId).
 *   2026-10-31 — The app-tool resolver refuses an `action_id` whose capability the seller does not own
 *     (CAPABILITY_NOT_OWNED_BY_APP) at the session's opening and at the completion re-resolve, before
 *     the collect; it refused only in fulfil, after the collect, and relied on the refund
 *     (secaudit 2026-10-31 inv-03). Fulfil keeps its own check.
 *   2026-10-25 — A tool's binding is read for the seller: their own extension by a bare name is still
 *     theirs (findBackingCapability; owner namespaces wish, secaudit2026oct22). The pay token's retry
 *     line names a stored `<owner>/<name>` as one encoded path segment.
 *   2026-10-20 — The app-tool resolver reads the manifest through publicManifestTools, so a PRIVATE
 *     apps.{appId}.tools record answers 404 APP_TOOLS_NOT_FOUND at session creation and at the
 *     completion re-resolve, as the WebMCP route does (secaudit 2026-10,
 *     sellable-resolvers.ts:appToolSellableResolver:private-manifest-sold).
 *   2026-10-20 — The app-tool fulfilment refuses an `action_id` whose capability the seller does not
 *     own (CAPABILITY_NOT_OWNED_BY_APP, the collect refunded), and carries the BUYER session's own
 *     authority, read from the completing token, in place of the asserted `{ scopes: ['mcp:use'] }`
 *     (secaudit 2026-10, capability-invoke.ts:mcp-source:server-slug-resolved-in-caller-reach).
 *   2026-10-18 — An ext-call whose split names its payees per call (dynamic) books no shares at the
 *     checkout: the seller's net rides on the pay token and is split when the paid call names its
 *     payees (sharesAtUse; Comicland v3 A-6). The payees were lost on this path.
 *   2026-10-16 — An app tool with no backing capability is marked fulfillsAsTask: it only queues a
 *     task, so the invoice rail stays open for it (QA audit S8-03).
 *   v1.7.0 — 2026-10-11 — Two values per item (decision-morseli-on-tahdistus-ei-hinta-tarjouksen-kaksi-
 *     arvoa): `unitPrice` is the money price (0 = free) and `tollMorsels` the pacing amount, which reads
 *     an old morsel price as pacing. There is no morsel currency: 'morsel' or none means the default
 *     money currency (sessionCurrency). An item with neither value stays its owner's, as before.
 *   v1.6.0 — 2026-10-09 — The ext-call fulfilment gives the seller's order `{ call_paid, expiresAt }` in
 *     place of the buyer's one-time pay token (secrets audit 2026-10-09, S-3).
 *   v1.5.1 — 2026-10-07 — An app tool is bought in money at any price it declares (toolMoneyPrices),
 *     so a tool sold only in `pricesMoney`, or in a second currency there, can be bought.
 *   v1.5.0 — 2026-10-01 — The app-tool and ext-call resolvers refuse a buyer the app's members-only
 *     stance refuses (MEMBERS_ONLY, 403) before a session opens, so nothing is collected from them.
 *   v1.4.1 — 2026-09-24 — The scope travels as the capability service's authority object; a checkout
 *     is never the owner in person.
 *   v1.4.0 — 2026-09-24 — app-tool: fulfillment hands the capability service mcp:use, because the paid
 *     checkout authorises the call; a tool bound to a remote MCP tool runs for the buyer again.
 *   v1.3.0 — 2026-07-27 — app-tool: fulfillment carries the internal pass (the checkout IS the payment,
 *     so the raw paywall must not charge it again — or refuse it outright), and a buyer the provider has
 *     GRANTED resolves at price 0 like a self-purchase.
 *   v1.2.0 — 2026-07-14 — Task path (phase B): tools without an action_id binding fulfill as an
 *     agent TASK (manifest `agent`, else the owner GHII) instead of being rejected
 *   v1.1.0 — 2026-07-14 — app-tool resolver: priced tool calls on agent-faced apps, manifest at
 *     apps.{appId}.tools, callable fulfillment via the backing capability (TARGET-034 phase A)
 *   v1.0.1 — 2026-07-14 — Money-amount coercion through the money.ts chokepoint (integerMicros)
 *   v1.0.0 — 2026-07-13 — Initial resolver registry + core offer resolver (TARGET-033 phase 4)
 */
import type { AimeatConfig } from '../config.js';
import type { ExtensionRecord, Storage } from '../storage/interface.js';
import { normalizeOfferPacing } from '../models/offer-schemas.js';
import { storedOffers } from '../models/stored-offers.js';
import { resolvePacingToll } from '../services/metered/settlement.js';
import { AppToolsDocSchema, appToolsKey, applyLockedInput, toolMoneyPrices, type AppTool } from '../models/app-tool-schemas.js';
import type { Sellable } from './types.js';
import { CommerceError } from './errors.js';
import { listPaymentHandlers } from './payment-handlers.js';
import { publicManifestTools } from './app-tool-catalog.js';
import { servedAsPublic } from '../services/closed-node-level.js';
import { integerMicros, percentFee, moneyPricesOf } from './money.js';
import { readPsp } from './psp-record.js';
import { readSplit } from './beneficiary-split.js';
import { movedNoMoney } from './seller-money-mode.js';
import { commerceFeePercent } from '../services/morsel/marketplace-fee.js';
import { membersOnlyRefusal, membersOnlyRefusalForCapability, MEMBERS_ONLY_MESSAGE } from '../services/extension-access/members-only.js';
import { findBackingCapability, findExtension, addressSegment } from '../services/component-address/address.js';
import { appNameContext } from '../services/component-address/app-name-context.js';
import { resolveToolManifestId } from '../services/app-tools-record/manifest-read.js';
import { appClosureOf } from '../services/app-access/access.js';
import { agentHiddenFrom } from '../services/known/agent.js';
import { extensionOff } from '../services/feature-switch/shipped.js';
import { contentWithheld } from '../storage/withheld.js';

/** Core 'pacing-pack' kind (pacing-pack.ts), re-exported so the route loader registers every core kind from one module. */
export { pacingPackSellableResolver } from './pacing-pack.js';

/** The buyer as an identity: a checkout opens under a bare owner name of this node, or a full one. */
function buyerIdentityOf(buyerOwner: string, config: AimeatConfig): string {
  return buyerOwner.includes('@') ? buyerOwner : `${buyerOwner}@${config.nodeId}`;
}

/**
 * The money currency a line is priced in. 'morsel', which 3.x clients may still send, and an absent
 * currency both mean the node's default: a free item is priced at 0 in it, and a morsel is never a
 * currency.
 */
export function sessionCurrency(requested: string | undefined): string {
  return requested && requested.toLowerCase() !== 'morsel' ? requested : 'EUR';
}

/** A raw line-item reference before resolution. `kind` defaults to 'offer'. */
export interface SellableRef {
  kind?: string;
  agent?: string;
  /** The offer id — or, for app-tool items, the tool name (aliased by `tool`). */
  offer_id?: string;
  /** app-tool alias for offer_id: the tool name from the app's manifest. */
  tool?: string;
  /** app-tool: "ownerName/appId" — locates the apps.{appId}.tools manifest. */
  app?: string;
  /**
   * ext-call, subscription: the stored name of the extension the line was read as already
   * (cart-extension-names.ts at the opening, the session's line at the completion). The resolver then takes
   * that record and does not read `app` again for the buyer. No request schema has this field.
   */
  storedExtension?: string;
  /** app-tool: the buyer's tool input, forwarded to the capability invoke at fulfillment. */
  input?: Record<string, unknown>;
  quantity?: number;
  /** Requested settlement currency; resolvers reject currencies they cannot price. */
  currency?: string;
  /** The price of ONE unit the buyer read, in micro-units, with its currency (commerce/expected-price.ts). */
  expected_price?: number;
  expected_currency?: string;
}

/** Is a line's `app` the name of an extension? */
export const namesAnExtension = (kind: string | undefined): boolean => kind === 'ext-call' || kind === 'subscription';

/** The extension a line of kind `ext-call` or `subscription` sells: the record it was read as already, else `app` read for the buyer. */
export function extensionOfLine(storage: Storage, ref: Pick<SellableRef, 'app' | 'storedExtension'>, buyerOwner: string): Promise<ExtensionRecord | null> {
  return ref.storedExtension ? storage.getExtension(ref.storedExtension) : findExtension(storage, ref.app ?? '', buyerOwner);
}

/**
 * Refuse a quantity above 1 for a line that delivers one thing whatever its quantity says. The checkout
 * multiplies the price by the quantity, so a resolver that does not deliver the quantity and does not
 * refuse it charges that many times for one delivery (security review portion 34, F-f13c246be9). Every
 * checkout hands the quantity to the resolver when it opens and again before it charges.
 */
export function requireOneUnit(ref: Pick<SellableRef, 'quantity'>, message: string): void {
  if ((ref.quantity ?? 1) > 1) throw new CommerceError('INVALID_ITEM', 400, message);
}

/**
 * The unit price of a line in the checkout's currency, in whole micros: one of the declared money prices
 * must be in it, else `missing` is the refusal, and some payment handler of this node must settle it.
 */
export function priceLineIn(prices: ReadonlyArray<{ amount: number; currency: string }>, currency: string, missing: string): number {
  const price = prices.find((m) => m.currency === currency);
  if (!price) throw new CommerceError('CURRENCY_NOT_SUPPORTED', 422, missing);
  if (!listPaymentHandlers().some((h) => h.currencies.includes(currency))) {
    throw new CommerceError('CURRENCY_NOT_SUPPORTED', 422, `No payment handler on this node settles ${currency}`);
  }
  return integerMicros(price.amount);
}

export interface SellableResolver {
  kind: string;
  resolve(storage: Storage, config: AimeatConfig, ref: SellableRef, buyerOwner: string): Promise<Sellable>;
}

const registry = new Map<string, SellableResolver>();

export function registerSellableResolver(resolver: SellableResolver): void {
  registry.set(resolver.kind, resolver);
}

export function getSellableResolver(kind: string): SellableResolver | undefined {
  return registry.get(kind);
}

/** Test seam: clear between embedded server boots. */
export function resetSellableResolvers(): void {
  registry.clear();
}

/**
 * The core resolver: an agent offer, with its money price and its pacing amount. Same rules the
 * offer-invoke route enforces — private offers are owner-only, cross-owner purchase needs a money
 * price or a pacing amount, self-purchase is free.
 */
export function offerSellableResolver(): SellableResolver {
  return {
    kind: 'offer',
    async resolve(storage, config, ref, buyerOwner): Promise<Sellable> {
      const identifier = ref.agent ?? '';
      if (!identifier) throw new CommerceError('INVALID_ITEM', 400, 'Offer line items need an agent reference');
      if (!ref.offer_id) throw new CommerceError('INVALID_ITEM', 400, 'Offer line items need an offer_id');
      const agentGaii = identifier.includes('#') ? identifier : `${identifier}#${buyerOwner}@${config.nodeId}`;
      const agent = await storage.getAgent(agentGaii);
      const noAgent = (): CommerceError => new CommerceError('AGENT_NOT_FOUND', 404, `Agent not found: ${identifier}`);
      if (!agent || (agent.owner !== buyerOwner && contentWithheld(agent.owner, 'agent', agentGaii))) throw noAgent();

      const agentName = agentGaii.split('#')[0] as string;
      const rec = await storage.getMemory(agentGaii, `agents.${agentName}.offers`);
      const offer = storedOffers(rec?.value).find((o) => o.id === ref.offer_id);
      const isSelf = agent.owner === buyerOwner;
      // Asked where a line is refused and never before: an unlisted agent's offer that is for sale is sold to
      // anybody. A guest's marker (GUEST_BUYER) is an identity with no relation to any agent.
      const hidden = async (): Promise<boolean> => !isSelf && agentHiddenFrom(storage, config, agent, { principal: buyerIdentityOf(buyerOwner, config) });
      // A private offer answers another owner what an offer that is not there answers.
      if (!offer || (!isSelf && (offer.visibility ?? 'private') === 'private')) {
        if (await hidden()) throw noAgent();
        throw new CommerceError('OFFER_NOT_FOUND', 404, `Offer not found: ${ref.offer_id}`);
      }
      const sellerGhii = `${agent.owner}@${config.nodeId}`;
      const currency = sessionCurrency(ref.currency);
      // Two values (ruling decision-morseli-on-tahdistus-ei-hinta-tarjouksen-kaksi-arvoa): an optional
      // money price, and the pacing amount, which reads an old morsel price as pacing.
      const toll = isSelf ? 0 : resolvePacingToll(config, normalizeOfferPacing(offer).tollMorsels);
      let unitPrice = 0;
      let psp: unknown;
      // Every money price the offer declares, `priceMoney` first and `pricesMoney` after it, as the
      // app-tool resolver reads a tool's. Reading `priceMoney` alone refused the second currency of an
      // offer sold in two (EUR and USD), while the EXCHANGE listing and the product feeds named it.
      const moneyPrices = moneyPricesOf(offer.priceMoney, offer.pricesMoney);
      if (!isSelf && moneyPrices.length > 0) {
        // Money: the offer must carry a matching money price, and SOME registered handler must
        // settle this currency. The seller's own PSP credentials (commerce.psp) are attached if
        // present; the handler decides whether it needs them (Stripe does; invoice does not). Funds
        // land on the seller.
        unitPrice = priceLineIn(moneyPrices, currency, `This offer has no ${currency} price; it is sold in ${moneyPrices.map((m) => m.currency).join(' and ')}`);
        psp = await readPsp(storage, sellerGhii);
      } else if (!isSelf && toll <= 0 && !(normalizeOfferPacing(offer).tollMorsels)) {
        // Neither a money price nor a pacing amount: the offer is for its owner, as before.
        if (await hidden()) throw noAgent();
        throw new CommerceError('OFFER_NOT_FOR_SALE', 422, 'This offer declares neither a money price nor a pacing amount, so it is not offered to other owners');
      }
      return {
        kind: 'offer', agentGaii, agentName, offerId: ref.offer_id,
        title: offer.title, sellerOwner: agent.owner,
        sellerGhii, unitPrice, tollMorsels: toll, psp,
      };
    },
  };
}

/**
 * The app-tool resolver (TARGET-034 phase A): a priced TOOL CALL on an agent-faced app. The app
 * owner declares tools in the public memory record `apps.{appId}.tools` under their GHII; a line
 * item `{ kind:'app-tool', app:'ownerName/appId', tool:'<name>', input? }` buys one call. Two
 * fulfillment paths: a tool bound to a capability via `action_id` is invoked synchronously on
 * completion with the buyer's input (the result lands on the session's fulfillment); an unbound
 * tool becomes an agent TASK on the shared commerce task path (phase B — assignee = the manifest
 * `agent`, else the app owner's GHII). Pricing/PSP rules mirror the offer resolver (self-purchase
 * free, cross-owner needs a price, money needs a matching priceMoney + a settling handler + the
 * seller's own PSP).
 */
export function appToolSellableResolver(): SellableResolver {
  return {
    kind: 'app-tool',
    async resolve(storage, config, ref, buyerOwner): Promise<Sellable> {
      const appRef = ref.app ?? '';
      const slash = appRef.indexOf('/');
      if (slash < 1 || slash === appRef.length - 1) {
        throw new CommerceError('INVALID_ITEM', 400, 'App-tool line items need app: "ownerName/appId"');
      }
      const sellerOwner = appRef.slice(0, slash);
      // `alice/shop` names the manifest of `shop.html`, as the tool reads do
      // (services/app-tools-record/manifest-read.ts); the session and the completion resolve it alike.
      const appId = await resolveToolManifestId(storage, sellerOwner, `${sellerOwner}@${config.nodeId}`, appRef.slice(slash + 1));
      const toolName = ref.tool ?? ref.offer_id ?? '';
      if (!toolName) throw new CommerceError('INVALID_ITEM', 400, 'App-tool line items need a tool name');
      requireOneUnit(ref, 'App-tool purchases are one call per line item; add multiple line items for multiple calls');

      // A provider who GRANTED this buyer carries their calls, and the checkout honours that as every
      // other call path does. Checked against the buyer's owner GHII — the identity a checkout is
      // opened under — and never against the seller's other customers.
      const { readGrantForCall } = await import('../services/metered/entitlements.js');
      const granted = await readGrantForCall(
        storage, `${buyerOwner}@${config.nodeId}`, `apptool:${sellerOwner}/${appId}`, toolName,
      );
      const carriedByProvider = granted?.state === 'active';

      // An app only its owner opens is a missing one to every buyer, one whose calls the provider
      // carries included. An app the operator hid opens no new sale of its tools, as the catalog and
      // the shopping feed leave them out (services/app-access/purchase-gate.ts appSaleRefused); a buyer whose
      // calls the provider carries buys nothing and goes on. Both are asked at the session's opening
      // and at the completion re-resolve, before the tools are named, and both answer what an app that
      // is not here answers.
      const noManifest = () => new CommerceError('APP_TOOLS_NOT_FOUND', 404, `App "${appRef}" declares no tool manifest (${appToolsKey(appId)})`);
      const closed = sellerOwner === buyerOwner ? null : await appClosureOf(storage, { ownerName: sellerOwner, filename: appId });
      if (closed && (closed.ownerOnly || !carriedByProvider)) throw noManifest();

      const sellerGhii = `${sellerOwner}@${config.nodeId}`;
      const rec = await storage.getMemory(sellerGhii, appToolsKey(appId));
      // The manifest is read through the same gate as the WebMCP route and the catalog, so a PRIVATE
      // manifest (an offer the seller withdrew) reads exactly like an absent one here too. This runs
      // at session creation and again at the completion re-resolve, so a manifest that turned private
      // after the session opened is refused before anything is collected or run.
      const tools = publicManifestTools(rec, config);
      if (!tools) {
        if (rec && servedAsPublic(config, rec.visibility)) {
          const parsed = AppToolsDocSchema.safeParse(rec.value);
          throw new CommerceError('INVALID_TOOL_MANIFEST', 422, `App "${appRef}" has a malformed tool manifest: ${parsed.success ? 'unreadable' : parsed.error.message}`);
        }
        throw noManifest();
      }
      const tool: AppTool | undefined = tools.find((t) => t.name === toolName);
      if (!tool) throw new CommerceError('TOOL_NOT_FOUND', 404, `Tool not found on app "${appRef}": ${toolName}`);

      // Who the app serves is decided before a session opens, so nothing is collected from somebody
      // the app would refuse. Without this a non-member paid here and the paywall let the call through
      // on the checkout's pass (services/extension-access/members-only.ts).
      // A bare extension name in a binding means what it means in the app (services/component-address/app-name-context.ts).
      const app = appNameContext({ storage, config }, `${sellerOwner}/${appId}`, null);
      if (await membersOnlyRefusalForCapability(storage, tool.action_id, buyerIdentityOf(buyerOwner, config), sellerOwner, app)) {
        throw new CommerceError('MEMBERS_ONLY', 403, MEMBERS_ONLY_MESSAGE);
      }

      const isSelf = sellerOwner === buyerOwner || carriedByProvider;
      const currency = sessionCurrency(ref.currency);
      // The pacing amount reads an old morsel price (`price.morsels`) as pacing.
      const toll = isSelf ? 0 : resolvePacingToll(config, tool.tollMorsels, tool.price?.morsels);
      const moneyPrices = toolMoneyPrices(tool);
      let unitPrice = 0;
      let psp: unknown;
      if (!isSelf && moneyPrices.length === 0) {
        if (!(tool.tollMorsels && tool.tollMorsels > 0) && !(tool.price && tool.price.morsels > 0)) {
          throw new CommerceError('TOOL_NOT_FOR_SALE', 422, 'This tool declares neither a money price nor a pacing amount, so it is not offered to other owners');
        }
      } else if (!isSelf) {
        // Every money price the tool declares, from `priceMoney` and `pricesMoney` both. Reading
        // `priceMoney` alone refused a tool sold only in `pricesMoney`, and the second currency of a
        // tool sold in two, while the catalog and the 402 named those prices.
        unitPrice = priceLineIn(moneyPrices, currency, `This tool has no ${currency} price`);
        psp = await readPsp(storage, sellerGhii);
      }

      const actionId = tool.action_id;
      // The manifest NAMES a capability; it does not confer one. Asked here, at the session's opening
      // and at the completion re-resolve, so a tool bound to a capability its seller does not own is
      // refused before anything is collected. A capability that does not exist is left to fulfil, as
      // before: the session opens and completion refunds (secaudit 2026-10-31 inv-03).
      if (actionId) {
        const bound = await findBackingCapability(storage, actionId, sellerOwner, app);
        if (bound) {
          const { appToolBindingRefusal } = await import('../services/capabilities/invoke.js');
          const misbound = appToolBindingRefusal(bound, sellerOwner, appRef, toolName);
          if (misbound) throw new CommerceError(misbound.code, misbound.statusCode, misbound.message);
        }
      }
      // Task-path assignee (phase B): the manifest-declared agent of the app owner, or the owner's
      // GHII itself when no agent is named (the task lands in the owner's own task space).
      const taskAssignee = tool.agent ? `${tool.agent}#${sellerOwner}@${config.nodeId}` : sellerGhii;
      return {
        kind: 'app-tool',
        // The "agent" slots carry the app reference — skus render as app-tool:<owner>/<appId>:<tool>.
        agentGaii: appRef, agentName: appId, offerId: tool.name,
        title: `${appId} · ${tool.name}`, sellerOwner, sellerGhii,
        unitPrice, tollMorsels: toll, psp,
        // An unbound tool only queues a task, so it is delivered later (commerce/session-claim.ts).
        ...(actionId ? {} : { fulfillsAsTask: true }),
        // Fulfillment — a throw refunds the collect and leaves the session open (session-service
        // contract). Callable tools invoke the backing capability with the buyer's persisted input;
        // unbound tools become an agent TASK on the shared commerce task path (phase B).
        async fulfill(ctx, { session, item, callerJwt }) {
          if (!actionId) {
            const { createFulfillmentTask } = await import('./fulfillment.js');
            // The seller's fixed input wins here as it does in the call below: the buyer paid for this
            // tool, and the task must not order the variant of a dearer one.
            const sold = tool.lockedInput ? { ...item, input: applyLockedInput(tool, item.input ?? {}) } : item;
            return { taskId: await createFulfillmentTask(ctx.storage, session, sold, taskAssignee) };
          }
          const cap = await findBackingCapability(ctx.storage, actionId, sellerOwner, app);
          if (!cap) {
            throw new CommerceError('CAPABILITY_NOT_FOUND', 404, `Backing capability not found: ${actionId}`);
          }
          const { invokeCapability, appToolBindingRefusal, authorityFromToken } =
            await import('../services/capabilities/invoke.js');
          // The manifest NAMES a capability; it does not confer one. A throw here refunds the
          // collect, so the buyer pays nothing for a tool bound to a capability its seller does not
          // own (services/extension/internal/purchase.ts has refused the same since the August 2026 audit
          // H-17; this path checked nothing until secaudit 2026-10).
          const misbound = appToolBindingRefusal(cap, sellerOwner, appRef, toolName);
          if (misbound) throw new CommerceError(misbound.code, misbound.statusCode, misbound.message);
          const { mintInternalPass } = await import('../services/extension-access/internal-pass.js');
          // The checkout is the payment: this session collected the tool's declared price before
          // fulfillment ran. The capability then runs over the node's own HTTP surface and meets the
          // raw paywall, which sees only the backing action — so without this it charges the buyer a
          // second time on whatever contract they hold, and refuses to serve them at all when they
          // hold none. Payment IS the invocation; the pass says the payment already happened.
          const invoked = await invokeCapability(
            ctx.config, ctx.storage, cap,
            applyLockedInput(tool, (item.input ?? {}) as Record<string, unknown>),
            session.buyerIdentity, callerJwt ?? '', 'normal',
            mintInternalPass(`apptool:${sellerOwner}/${appId}`, toolName),
            // What the BUYER'S OWN session holds, read from the token that completes the checkout.
            // This asserted `{ scopes: ['mcp:use'] }` on the reasoning that the purchase authorises
            // the call, and that let an agent whose owner never gave it mcp:use cause a call on an
            // attached MCP server, while the same agent is refused on POST /v1/mcp-servers/:id/call
            // (secaudit 2026-10). A purchase pays for a call; it does not grant a permission.
            await authorityFromToken(ctx.storage, callerJwt),
          );
          return { result: invoked.result };
        },
      };
    },
  };
}

/**
 * The 'ext-call' resolver (design notes doc-r6tyr3o, D1): buys ONE money-settled call of a priced
 * raw extension action. The item is `{ kind:'ext-call', app:'<extName>', tool:'<actionId>' }`; the
 * price comes from the action's `commercial.payMoney` (money only — the morsel channel is charged
 * inline by the paywall, never here). On completion the fulfill() mints a one-time invoke token
 * (services/extension-access/ext-pay-token.ts) which the buyer replays to the raw endpoint via `x-aimeat-pay-token`.
 * Settlement is the registered money handler (EE Stripe in prod; the test handler in E2E).
 */
export function extCallSellableResolver(): SellableResolver {
  return {
    kind: 'ext-call',
    async resolve(storage, config, ref, buyerOwner): Promise<Sellable> {
      const asked = ref.app ?? '';
      const actionId = ref.tool ?? ref.offer_id ?? '';
      if (!asked || !actionId) {
        throw new CommerceError('INVALID_ITEM', 400, 'ext-call items need app: "<extName>" and tool: "<actionId>"');
      }
      // One line pays for one token, and one token is one call (F-f13c246be9).
      requireOneUnit(ref, 'A paid extension call is one call per line item; add multiple line items for multiple calls');
      // The name is read as the buyer's own call reads it; the price, the split and the token are kept
      // under the stored name, which is what the paywall asks of the token.
      const ext = await extensionOfLine(storage, ref, buyerOwner);
      if (!ext || ext.status !== 'active' || (ext.installedBy !== buyerOwner && contentWithheld(ext.installedBy, 'extension', ext.name))) {
        throw new CommerceError('EXT_NOT_FOUND', 404, `Extension "${asked}" is not installed/active`);
      }
      const off = await extensionOff(storage, config, ext);
      if (off) throw new CommerceError(off.code, off.status, off.message, off.details);
      const extName = ext.name;
      const action = ext.actions.find((a) => a.id === actionId);
      if (!action) throw new CommerceError('ACTION_NOT_FOUND', 404, `Action not found: ${extName}:${actionId}`);
      // The same question the app-tool resolver asks, about the extension itself: refused before any
      // money is collected, rather than by the paywall after the pay token was bought.
      if (await membersOnlyRefusal(storage, ext, buyerIdentityOf(buyerOwner, config))) {
        throw new CommerceError('MEMBERS_ONLY', 403, MEMBERS_ONLY_MESSAGE);
      }
      const payMoney = action.commercial?.payMoney;
      if (!payMoney) throw new CommerceError('TOOL_NOT_FOR_SALE', 422, `Action "${actionId}" declares no money price`);
      const currency = ref.currency && ref.currency !== 'morsel' ? ref.currency : payMoney.currency;
      const unitPrice = priceLineIn([payMoney], currency, `This call is priced in ${payMoney.currency}, not ${currency}`);
      const sellerOwner = ext.installedBy;
      const sellerGhii = `${sellerOwner}@${config.nodeId}`;
      const psp = await readPsp(storage, sellerGhii);
      // A split that names its payees per call (one series' creators, out of one extension's sales)
      // cannot be booked here: the call that names them has not run. Its share rides on the token.
      const split = await readSplit(storage, sellerGhii, extName, actionId);
      const sharesAtUse = !!split && split.state === 'active' && split.dynamic === true;
      return {
        kind: 'ext-call', agentGaii: extName, agentName: extName, offerId: actionId,
        title: `${extName} · ${actionId}`, sellerOwner, sellerGhii,
        // The pacing of the call is charged where the call runs (the paywall), not here, or it would be charged twice.
        unitPrice, tollMorsels: 0, psp,
        ...(sharesAtUse ? { sharesAtUse: true } : {}),
        // Payment already settled by the time fulfill runs (collect → fulfill). Mint the one-time
        // token bound to this buyer + ext + action; the buyer replays it to the raw endpoint.
        async fulfill(ctx, { session, item, payment }) {
          const { mintExtPayToken } = await import('../services/extension-access/ext-pay-token.js');
          const gross = item.unitPrice * item.quantity;
          const { token, expiresAt } = await mintExtPayToken(ctx.storage, {
            buyerOwner: session.buyerOwner, ext: extName, action: actionId, currency, amount: unitPrice,
            ...(sharesAtUse ? { share: {
              net: gross - percentFee(gross, commerceFeePercent(ctx.config)), sellerGhii,
              buyerGhii: session.buyerGhii, reference: `checkout:${session.id}:${extName}:${actionId}`,
              order: session.id, payment: payment?.trackingCode,
              test: !!payment && movedNoMoney(ctx.config, { handler: payment.handler, psp, instrument: session.charging?.instrument }),
            } } : {}),
          });
          return {
            result: { pay_token: token, expiresAt, retry: `POST /v1/ext/${addressSegment(extName)}/${actionId} with header 'x-aimeat-pay-token: ${token}'` },
            // The token is the buyer's to spend; the seller's order says one was issued, never which.
            sellerResult: { call_paid: true, expiresAt },
          };
        },
      };
    },
  };
}

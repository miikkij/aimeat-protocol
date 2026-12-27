/**
 * @file src/routes/exchange-market.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The two-sided EXCHANGE MARKETPLACE surface (TARGET-045 Phase C): supply (OFFERINGs), demand
 *   (NEEDs), and BIDs against needs — the browse/post/bid/accept flow above the metered entitlement. Pricing
 *   is always AUTHORITATIVE from the provider extension action (resolveActionPricing), so listings and bids
 *   cannot undercut the provider. Accepting a bid mints the durable entitlement (same primitive as the
 *   direct acceptance route). Records are public (browsable); writes are owner-authorised. The heavy
 *   orchestration (agent negotiation, composite assembly) lives in the marketplace app/agent — this router
 *   is the generic store + capability match.
 * @structure exchangeMarketRouter — offerings (POST/GET/GET :id detail/GET :id/odps(.yaml)/GET :id/consumers/
 *   DELETE) · reconcile · needs (POST/GET/close) · bids (POST/GET/accept). Each route reads the request and
 *   answers: listing a product is services/exchange/hand-listing.ts, the detail, the ODPS context and the
 *   browse offering-read.ts, needs and bids need-bid.ts, and accepting a bid accept-bid.ts.
 * @usage import { exchangeMarketRouter } from './routes/exchange-market.js'; app.use(exchangeMarketRouter(config, storage));
 * @version-history
 *   2026-12-27 — The needs and the bids of a closed account are in no list (services/exchange/shown.ts; consumer accounts phase 5).
 *   2026-12-22 — Security review portion 36. POST /v1/exchange/offerings runs services/exchange/hand-listing.ts:
 *     a second listing of the same product changes the first one, every kind of product that delivers data
 *     passes the data intermediation gate, and sizes and counts have limits (coherence C7, C11;
 *     F-53a5663534), and the names in its body are read through HandListingBody. The detail and the ODPS
 *     document of a listing that was taken down are read by its seller and its buyers only, and others read
 *     its id and state (F-a7382e6fd6). The browse and the needs answer a page at a time, and `?mine=1` lists
 *     the caller's own offerings (F-9f5e00e0ad). A bid is accepted by services/exchange/accept-bid.ts, and a
 *     need is closed on its version.
 *   2026-12-16 — POST /v1/exchange/needs and POST /v1/exchange/needs/:id/bids run services/exchange/need-bid.ts,
 *     which aimeat_exchange_need_post and aimeat_exchange_bid run too; the answers are unchanged, and a bid's
 *     missing action names the extension (portion 17 coherence remarks 14, 15).
 *   2026-12-16 — The offering detail, its ODPS context and the browse moved as they were to
 *     services/exchange-read/offering-read.ts, so aimeat_exchange_offerings and aimeat_exchange_offering_get
 *     answer what these routes answer (security review portion 17, coherence C1, C2).
 *   v1.10.1 — 2026-12-07 — POST /v1/exchange/reconcile takes `app_id` without `.html`, as the offerings
 *     route does (wish-app-name-without-html-close-it-for-good-every-input-a-covera).
 *   v1.10.0 — 2026-12-03 — The offering detail says `money_mode` (live, test, none): whether money paid
 *     to the seller now is real, so a listing on a Stripe test key stops reading as real money.
 *   v1.9.1 — 2026-11-20 — POST /v1/exchange/needs and an app-tool offering take `app_id` named without
 *     `.html` (services/app/app-ref-inputs.ts, services/app-tools-record/manifest-read.ts).
 *   v1.9.0 — 2026-11-01 — A datapackage offering's detail and ODPS document name its pinned Table Schemas,
 *     its reads and the purchase address for an outside party; a hand listing of an ext-action carries
 *     `deliversData` (the request's, the action's, else the node's proposal from the output schema), and
 *     the data intermediation gate reads it (plan doc-mvwxcas3dom3, D5.1, D5.4, D5.5).
 *   v1.8.0 — 2026-11-01 — POST /v1/exchange/offerings of an ext-action (which delivers data) answers 403
 *     DATA_INTERMEDIATION_NOT_OFFERED before any write when AIMEAT_DATA_INTERMEDIATION is none, or owners
 *     and the provider declared no notification (services/data-intermediation-rule/gate.ts; plan D7.1).
 *   v1.7.2 — 2026-10-25 — An ext-action offering and a bid name the provider's own extension through
 *     services/component-address.ts (own first) and keep its stored name (owner namespaces wish,
 *     secaudit2026oct22). The call recipe encodes that name as one path segment and names the
 *     invoke tool's `extension_name` field.
 *   v1.7.1 — 2026-10-13 — The offering detail and the ODPS document of an ext action state its toll
 *     through extActionDeclaredToll, so a toll-only action reads toll_morsels 10, not 20.
 *   v1.7.0 — 2026-10-12 — Listing an extension action prices it with resolveExtActionPricing, so an
 *     action in the 4.0.0 form (its own tollMorsels, no payMorsels) lists instead of NOT_PRICED.
 *   v1.6.0 — 2026-10-11 — A morsel is pacing, never a price (decision-morseli-on-tahdistus-ei-hinta-
 *     tarjouksen-kaksi-arvoa). Every offering in a response carries `toll_morsels` (presentOffering);
 *     a morsel-rail offering is free, with `unit`/`basePrice` as deprecated mirrors until 4.0.0. An
 *     agent-work listing takes `toll_morsels`; its `price_morsels` and a need's `budget_unit: 'morsels'`
 *     are accepted as pacing until 4.0.0 and refused with MORSEL_PRICE_REMOVED from it. An app-tool
 *     listing reads a free tool's pacing amount. /v1/exchange/info lists money units and a pacing block.
 *   v1.5.1 — 2026-10-07 — Offering an app tool reads its money price with toolMoneyPrices, so a tool
 *     sold only in `pricesMoney` lists at that price instead of being refused as unpriced.
 *   v1.5.0 — 2026-07-25 — ODPS v4.1 (TARGET-045 §4): GET /v1/exchange/offerings/{id}/odps(.yaml) projects the
 *     listing as an Open Data Product Specification document; `provenance` is now VALIDATED (400
 *     INVALID_PROVENANCE) instead of cast, and a new `odps` authoring block carries the standard fields the
 *     node cannot derive (400 INVALID_ODPS). Detail + ODPS share one context builder.
 *   v1.4.0 — 2026-07-21 — Needs are app-bound (app_id required → 400 NEED_APP_REQUIRED) + carry an I/O
 *     interface spec (inputSchema/outputSchema) — the emergent app-to-app data-API request.
 *   v1.3.0 — 2026-07-21 — Cross-app selling (Gap 1): `kind: 'app-tool'` listing branch (a provider app sells a
 *     tool as a pinned-interface metered offering) + app-tool offering DETAIL (frozen schema + WebMCP recipe).
 *   v1.2.0 — 2026-07-20 — Legibility GATE: listing an offering now REQUIRES a published input+output schema
 *     (400 SCHEMA_REQUIRED) and usage_terms (400 USAGE_TERMS_REQUIRED) — every listing integrable + governed.
 *   v1.1.0 — 2026-07-20 — Legibility: offering detail (I/O schema + call-recipe + stats), provider consumers
 *     (lineage), usage_terms on offerings, spec on needs, ?stats=1 on the list.
 *   v1.0.0 — 2026-07-20 — Initial marketplace: offerings, needs, bids, capability match, accept-bid → mint (Phase C).
 */
import { Router } from 'express';
import type { Request, Response } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { requireAuth, requireScope } from '../auth/middleware.js';
import { success, error } from '../middleware/envelope.js';
import { resolveIdentity } from '../utils/gaii.js';
import { commerceFeePercent } from '../services/morsel/marketplace-fee.js';
import {
  getOffering, deleteOffering, getNeed, enrichNeeds, presentOffering, offeringTollMorsels,
} from '../services/exchange/market.js';
import { acceptBid } from '../services/exchange/accept-bid.js';
import { HandListingBody, listByHand } from '../services/exchange/hand-listing.js';
import { pageOf, readPage } from '../services/exchange/market-limits.js';
import { postNeed, placeBid, closeNeed } from '../services/exchange/need-bid.js';
import { offeringContext, offeringDetail, offeringFor, takenDownOffering, browseOfferings } from '../services/exchange-read/offering-read.js';
import { shownBids, shownNeeds } from '../services/exchange/shown.js';
import { offeringConsumers } from '../services/exchange/offering-stats.js';
import { offeringToOdps, odpsToYaml, ODPS_VERSION } from '../services/exchange/odps.js';
import { reconcileOwnerOfferings } from '../services/exchange/projection.js';
import { migrateLegacyOfferings } from '../services/exchange/projection-migrate.js';
import { appRefCtxFor, normalizeAppRefInput } from '../services/app/app-ref-inputs.js';
import { resolveToolManifestId } from '../services/app-tools-record/manifest-read.js';

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const posOrNull = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : null);

export function exchangeMarketRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  /** A service's refusal, with its details when it states some. */
  const refused = (res: Response, r: { status: number; code: string; message: string; details?: unknown }): Response =>
    res.status(r.status).json(error(config.nodeId, r.code, r.message, r.details !== undefined ? r.status : undefined, r.details));
  /** Who reads a public record, for what only its parties may see; null without a session. */
  const readerOf = (req: Request): string | null => (req.auth ? resolveIdentity(req.auth, config.nodeId) : null);

  // ── INFO — the marketplace's public economics (rake, currencies) ─────────────
  /** Public: what the platform takes on each metered call + the units in play. */
  router.get('/v1/exchange/info', (_req: Request, res: Response) => {
    return res.json(success(config.nodeId, {
      rake_percent: commerceFeePercent(config),
      rake_note: 'Platform fee applied to each metered call (provider keeps the rest). Set by the node operator.',
      // Money is the only price; morsels are pacing (ruling decision-morseli-on-tahdistus-ei-hinta-tarjouksen-kaksi-arvoa).
      units: ['EUR', 'USD'],
      pacing: {
        unit: 'morsels',
        burn_rate: config.burnRate,
        note: 'Every offering states toll_morsels: morsels of pacing per call, which bound how fast it can be used. '
          + 'A share burns, the operator keeps its share, and the rest goes to the provider. Morsels are never a price; '
          + 'an offering with no money price is free.',
      },
    }));
  });

  // ── OFFERINGS (supply) ─────────────────────────────────────────────────────
  /** List a product of the caller's account, or change its listing (services/exchange/hand-listing.ts): an
   *  extension action (the raw data-service surface, default), an `app-tool` (a method a provider app sells
   *  cross-app, a pinned interface version) or `agent-work`. Pricing is authoritative from the provider, and
   *  every kind requires a published I/O schema + usage terms (the legibility gate). */
  router.post('/v1/exchange/offerings', requireAuth(), requireScope('exchange:write'), async (req: Request, res: Response) => {
    const body = HandListingBody.safeParse(req.body ?? {});
    if (!body.success) {
      const issue = body.error.issues[0];
      return res.status(400).json(error(config.nodeId, 'INVALID_INPUT', `${issue.path.join('.') || 'The request'}: ${issue.message}`));
    }
    const out = await listByHand({ storage, config },
      { owner: req.auth!.owner, principal: resolveIdentity(req.auth!, config.nodeId) }, body.data);
    if (!out.ok) return refused(res, out);
    return res.status(201).json(success(config.nodeId, { offering: presentOffering(config, out.offering), changed: out.changed }));
  });

  /**
   * Offering DETAIL (public) — everything a human or agent needs to decide + integrate: the I/O SCHEMA of
   * the underlying action, the CALL RECIPE (the contract IS the access — you call as yourself, no API key),
   * usage terms, provenance, and usage STATS (reputation). One call, so the app/agent needn't stitch it.
   */
  router.get('/v1/exchange/offerings/:id', async (req: Request, res: Response) => {
    const found = await offeringFor(storage, str(req.params.id), readerOf(req));
    if (!found) {
      const gone = await takenDownOffering(storage, str(req.params.id));
      if (gone) return res.json(success(config.nodeId, gone));
      return res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No such offering'));
    }
    // The one detail body, which aimeat_exchange_offering_get answers too (services/exchange-read/offering-read.ts).
    return res.json(success(config.nodeId, await offeringDetail({ storage, config }, found.offering)));
  });

  /**
   * The offering as an **Open Data Product Specification v4.2** document (opendataproducts.org, Linux
   * Foundation) — the interoperable descriptor an outside catalogue or a negotiating agent can read without
   * knowing anything about AIMEAT. Public, like the listing itself. Derived on read (never stored in ODPS
   * form), so it cannot drift from the offering it describes. `.yaml` serves the spec's native format;
   * `/odps` serves the same document as JSON inside the standard AIMEAT envelope (`?format=yaml` for raw).
   * AIMEAT-specific truth (metered coordinate, pinned interface, provenance, observed usage) travels under
   * `product.x-aimeat`, which keeps the document valid against the official schema.
   */
  async function serveOdps(req: Request, res: Response, format: 'yaml' | 'json'): Promise<Response> {
    const found = await offeringFor(storage, str(req.params.id), readerOf(req));
    if (!found) return res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No such offering'));
    const o = found.offering;
    const ctx = await offeringContext(storage, o);
    const doc = offeringToOdps({
      offering: o, iface: ctx.iface, callRecipe: ctx.callRecipe, stats: ctx.stats,
      rakePercent: commerceFeePercent(config), baseUrl: config.baseUrl, nodeId: config.nodeId,
      tollMorsels: offeringTollMorsels(config, o, ctx.tollMorsels),
    });
    if (format === 'json') return res.json(success(config.nodeId, { odps_version: ODPS_VERSION, odps: doc }));
    res.type('text/yaml; charset=utf-8');
    return res.send(odpsToYaml(doc));
  }

  router.get('/v1/exchange/offerings/:id/odps.yaml', (req: Request, res: Response) => serveOdps(req, res, 'yaml'));
  router.get('/v1/exchange/offerings/:id/odps', (req: Request, res: Response) =>
    serveOdps(req, res, str(req.query.format) === 'yaml' ? 'yaml' : 'json'));

  /**
   * Offering CONSUMERS (provider lineage) — who holds a contract against my offering, how much they consumed,
   * when they last used it, and what they have paid for and not used. Provider-only: "where is my data used,
   * by whom?".
   */
  router.get('/v1/exchange/offerings/:id/consumers', requireAuth(), requireScope('exchange:read'), async (req: Request, res: Response) => {
    const o = await getOffering(storage, str(req.params.id));
    if (!o || o.providerOwner !== req.auth!.owner) return res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No such offering of yours'));
    const consumers = await offeringConsumers(storage, o);
    return res.json(success(config.nodeId, { offeringId: o.offeringId, consumers, count: consumers.length }));
  });

  /** Browse listed offerings (matching a capability or free text), a page at a time. Public. `?stats=1` folds
   *  in usage/reputation; `?mine=1` answers the caller's own listings (none without a session). */
  router.get('/v1/exchange/offerings', async (req: Request, res: Response) => {
    // The one browse, which aimeat_exchange_offerings asks too (services/exchange-read/offering-read.ts):
    // any supplied filter narrows, and the caller's own projections are reconciled first.
    return res.json(success(config.nodeId, await browseOfferings({ storage, config }, {
      reconcileFor: readerOf(req),
      ext: str(req.query.ext), action: str(req.query.action), q: str(req.query.q), stats: str(req.query.stats) === '1',
      mine: str(req.query.mine) === '1', page: readPage(req.query),
    })));
  });

  /**
   * Delist an offering (owner only). A PROJECTED listing (`auto`) exists because its source says so, so
   * delisting it by hand would come straight back on the next reconcile — the honest answer is to turn the
   * source's `exchange` flag off, and that is what this reports (409) instead of lying about the outcome.
   */
  router.delete('/v1/exchange/offerings/:id', requireAuth(), requireScope('exchange:write'), async (req: Request, res: Response) => {
    const o = await getOffering(storage, str(req.params.id));
    if (!o || o.providerOwner !== req.auth!.owner) return res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No such offering of yours'));
    if (o.auto && str(req.query.force) !== '1') {
      return res.status(409).json(error(config.nodeId, 'SOURCE_MANAGED',
        `This listing comes from ${o.ext}. Turn its sharing off there and it disappears from here too.`,
        409,
        { where: 'app-catalog → app details → app tools, the extension action, or the agent offer', force: 'Pass ?force=1 to delist until the next reconcile.' }));
    }
    await deleteOffering(storage, o.offeringId);
    return res.json(success(config.nodeId, { offeringId: o.offeringId, state: 'delisted' }));
  });

  /**
   * Reconcile the caller's own listings against their sources (TARGET-050). Normally automatic — writing a
   * tool manifest, an extension or an offer projects it — this is the explicit handle: a `dry_run` report
   * before anything changes, and `migrate` to adopt hand-authored listings into the projection model
   * (flag their source, keep their offeringId so existing contracts keep resolving).
   */
  router.post('/v1/exchange/reconcile', requireAuth(), requireScope('exchange:write'), async (req: Request, res: Response) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const dryRun = b.dry_run === true || str(req.query.dry_run) === '1';
    const migrate = b.migrate === true || str(req.query.migrate) === '1';
    const ownerGhii = resolveIdentity(req.auth!, config.nodeId);
    // The id the app's tool manifest is kept under: `shop` is `shop.html`, as on POST /v1/exchange/offerings.
    const namedApp = str(b.app_id);
    const appId = namedApp ? await resolveToolManifestId(storage, req.auth!.owner, ownerGhii, namedApp) : undefined;
    const report = migrate
      ? await migrateLegacyOfferings(storage, ownerGhii, { dryRun })
      : await reconcileOwnerOfferings(storage, ownerGhii, {
          dryRun,
          ...(appId ? { appId } : {}),
          ...(str(b.ext) ? { extName: str(b.ext) } : {}),
          ...(str(b.agent) ? { agentName: str(b.agent) } : {}),
        });
    return res.json(success(config.nodeId, report, [
      { description: 'Browse the marketplace', method: 'GET', url: '/v1/exchange/offerings' },
    ]));
  });

  // ── NEEDS (demand) ──────────────────────────────────────────────────────────
  /** Post an open need. Providers browse open needs and bid. */
  router.post('/v1/exchange/needs', requireAuth(), requireScope('exchange:write'), async (req: Request, res: Response) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    // `alice/shop` names `alice/shop.html` (services/app/app-ref-inputs.ts), as on the MCP tool.
    await normalizeAppRefInput('aimeat_exchange_need_post', b, appRefCtxFor(storage, config.nodeId, req.auth?.owner));
    // The need aimeat_exchange_need_post posts (services/exchange/need-bid.ts): the app it is for, the
    // morsel-budget refusal, the record and the offerings that already satisfy it.
    const out = await postNeed({ storage, config }, {
      requesterGaii: resolveIdentity(req.auth!, config.nodeId), requesterOwner: req.auth!.owner,
      description: str(b.description), appId: str(b.app_id), ext: str(b.ext), action: str(b.action),
      spec: b.spec, usageIntent: str(b.usage_intent), budgetUnit: b.budget_unit, budgetCap: b.budget_cap, autonomy: b.autonomy,
    });
    if (!out.ok) return refused(res, out);
    return res.status(201).json(success(config.nodeId, { need: out.need, matches: out.matches }));
  });

  /** Browse needs, a page at a time. `?open=1` for open only; `?mine=1` for the caller's own (auth then). */
  router.get('/v1/exchange/needs', async (req: Request, res: Response) => {
    const openOnly = str(req.query.open) === '1';
    const mine = str(req.query.mine) === '1';
    const owner = mine ? (req.auth?.owner ?? undefined) : undefined;
    const { rows, total, nextOffset } = pageOf(await shownNeeds(storage, { openOnly, owner }), readPage(req.query));
    const needs = await enrichNeeds({ storage, config }, rows, req.auth);
    return res.json(success(config.nodeId, { needs, count: needs.length, total, next_offset: nextOffset }));
  });

  /** Close a need (requester only). */
  router.post('/v1/exchange/needs/:id/close', requireAuth(), requireScope('exchange:write'), async (req: Request, res: Response) => {
    const out = await closeNeed(storage, { needId: str(req.params.id), owner: req.auth!.owner });
    if (!out.ok) return refused(res, out);
    return res.json(success(config.nodeId, { needId: out.needId, state: out.state }));
  });

  // ── BIDS ────────────────────────────────────────────────────────────────────
  /** A provider bids on an open need (must own the bid's extension). */
  router.post('/v1/exchange/needs/:id/bids', requireAuth(), requireScope('exchange:write'), async (req: Request, res: Response) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    // The bid aimeat_exchange_bid places (services/exchange/need-bid.ts): an open need, an action of an
    // extension the bidder owns, the record under the extension's stored name.
    const out = await placeBid({ storage }, {
      needId: str(req.params.id), bidderGhii: resolveIdentity(req.auth!, config.nodeId), bidderOwner: req.auth!.owner,
      ext: str(b.ext), action: str(b.action), offeringId: str(b.offering_id), planId: str(b.plan_id), note: str(b.note),
    });
    if (!out.ok) return refused(res, out);
    return res.status(201).json(success(config.nodeId, { bid: out.bid }));
  });

  /** List bids on a need (public). */
  router.get('/v1/exchange/needs/:id/bids', async (req: Request, res: Response) => {
    const bids = await shownBids(storage, str(req.params.id));
    return res.json(success(config.nodeId, { bids, count: bids.length }));
  });

  /** The requester accepts a bid → mints the entitlement (consumer = requester, provider = bidder). */
  router.post('/v1/exchange/needs/:id/bids/:bidId/accept', requireAuth(), requireScope('exchange:write'), async (req: Request, res: Response) => {
    const needId = str(req.params.id);
    const out = await acceptBid({ storage, config }, {
      needId, bidId: str(req.params.bidId), consumerGaii: resolveIdentity(req.auth!, config.nodeId), owner: req.auth!.owner,
      capUnits: posOrNull((req.body ?? {})?.cap_units),
    });
    if (!out.ok) return refused(res, out);
    const appId = (await getNeed(storage, needId))?.appId;
    return res.status(201).json(success(config.nodeId,
      { entitlement_id: out.entitlementId, ext: out.ext, action: out.action, unit: out.unit, pricing: out.pricing }, [
        { description: 'This app’s cost & contracts', method: 'GET', url: appId ? `/v1/apps/cost?app_id=${encodeURIComponent(appId)}` : '/v1/exchange/entitlements' },
      ]));
  });

  return router;
}

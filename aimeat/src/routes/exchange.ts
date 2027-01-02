/**
 * @file src/routes/exchange.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description EXCHANGE contract-acceptance surface (TARGET-045) — the WRITE side of the G1 metered
 *   entitlement. When a negotiation concludes (a human in an MCP chat, or a closed negotiation agent),
 *   the CONSUMER's owner accepts the contract here, which mints the durable entitlement the G2 gateway
 *   then honours on every call. Safety by construction: the consumer chooses only the BUDGET (their own
 *   spend cap) and the contract ref — the per-call terms are read authoritatively from the provider's
 *   source (the extension action's `commercial`, or the offering), so a consumer can neither undercut the
 *   provider nor be charged terms they did not accept. The entitlement's consumer is always the caller's
 *   own owner (strictly cross-owner via resolveIdentity), so accepting a contract authorises only one's
 *   own spend.
 *
 *   Two values per contract (ruling decision-morseli-on-tahdistus-ei-hinta-tarjouksen-kaksi-arvoa): a
 *   money price on the money rail, and the pacing every call is charged (`toll_morsels`). A morsel-rail
 *   contract is free; its per-call amount is pacing. Dynamic agent-negotiated pricing (a signed price
 *   quote that differs from the list price) is a later addition.
 * @structure exchangeRouter — POST /v1/exchange/entitlements · GET /v1/exchange/entitlements ·
 *   POST /v1/exchange/entitlements/off · GET /v1/exchange/provider/entitlements (+ /end) · grants · proposals ·
 *   history · GET /v1/exchange/earnings · the agent-work routes, which routes/exchange-agent-work.ts
 *   registers on this router
 * @usage
 *   import { exchangeRouter } from './routes/exchange.js';
 *   app.use(exchangeRouter(config, storage));
 * @version-history
 *   2027-01-02 — The merge report shows each contract's terms through presentContractTerms: a pacing amount stood in
 *     `price_per_call` (Core PACE-05).
 *   2026-12-30 — The grants of an app are listed and withdrawn also when a grant names the app without
 *     `.html` (services/metered/grant-sources.ts sourcesOfApp; security review portion 98).
 *   2026-12-23 — GET /v1/exchange/earnings leaves test payments out of the sums and marks their entries
 *     (security review portion 43, F-52cac75f0b). A grant two apps give is listed under both, and
 *     withdrawing it under one leaves it under the other (m47).
 *   2026-12-22 — Security review portion 36, the second half. POST /v1/exchange/provider/entitlements/end: the
 *     seller ends a contract in which nothing paid is left (Jouni, 2026-12-22); GET /v1/exchange/provider/
 *     entitlements lists the contracts buyers hold with the seller, for all products. An acceptance may state the
 *     price the buyer read (409 TERMS_CHANGED, F-1a61486a1b). A single grant is withdrawn by who gave it,
 *     and a grant says whom it opens to (F-201d565fa5, F-3777b56b49). Notices go through
 *     services/exchange/notice.ts (F-0a86fbf23e). Earnings sum every entry and include what the account's
 *     agents sold (F-be69762e83). The off-switch finds a short extension name.
 *   2026-12-22 — Proposing a change and deciding one run services/exchange/proposals.ts, which
 *     aimeat_exchange_proposal_decide runs too: one decision ends a proposal, a proposal made on an earlier
 *     contract answers CONTRACT_CHANGED, and a caller that is no party to the contract hears NOT_FOUND
 *     (security review portion 36: F-f979f0818b, F-f9beb1c15d, F-dbcc71c66a).
 *   2026-12-16 — The proposal view moved to services/exchange/proposals.ts as it was; aimeat_exchange_proposals
 *     answers it too (portion 17 coherence remark 12).
 *   2026-12-16 — POST /v1/exchange/entitlements runs services/exchange/accept.ts, which
 *     aimeat_exchange_accept runs too: a raw extension action is found by the namespace rule, so its
 *     short name (`weather` for `bob/weather`) is contracted instead of 404, and the contract is keyed by
 *     the stored name. The contract view moved there as it was (security review portion 17, coherence C4, C6).
 *   2026-11-20 — The app labels (`app_id`, `reason.app_id`, `?app_id`) take the app named without
 *     `.html` and are kept with its file name (services/app/app-ref-inputs.ts).
 *   2026-11-15 — POST /v1/exchange/entitlements asks the team approval gate before it mints (services/team-record/action-gate.ts, T7).
 *   2026-10-27 — Accepting a proposal on a revoked contract answers 409 CONTRACT_ENDED; a consumer's pause
 *     stands when the provider accepts (secaudit2026oct26, exchange-proposals:accept-reactivates-ended-contract).
 *   v1.10.0 — 2026-10-12 — Accepting an extension action prices it with resolveExtActionPricing, so an
 *     action in the 4.0.0 form (its own tollMorsels, no payMorsels) is contracted instead of NOT_PRICED.
 *   v1.9.0 — 2026-10-11 — A morsel is pacing, never a price (decision-morseli-on-tahdistus-ei-hinta-
 *     tarjouksen-kaksi-arvoa). A contract's `toll_morsels` is the pacing every call is charged (on the
 *     morsel rail the per-call amount plus the toll); on a morsel-rail contract `unit`, `currency` and
 *     `price_per_call` are deprecated mirrors until 4.0.0. The budget floor and the proposal notice
 *     name pacing, not a morsel price.
 *   v1.8.0 — 2026-10-05 — The operator routes ask requireOperator (askOperator with operator:admin), so the operator's agent holding operator:admin passes as on MCP (secaudit 2026-10, C2).
 *   v1.7.2 — 2026-09-26 — The agent-work routes (POST /v1/exchange/work, its deliver and the list) moved
 *     as they were to routes/exchange-agent-work.ts, which this router calls, to keep the file under
 *     the 800-line limit.
 *   v1.7.1 — 2026-09-26 — The owner behind a principal comes from localAccountName, which keeps another
 *     node's identity whole; the local ownerOf() copy of the cut is gone (secaudit 2026-09, F-1).
 *   v1.7.0 — 2026-09-24 — The notice to the other party of a proposal is the node's own message, so
 *     it does not count against the sending account's message limit (services/message-send-limit.ts).
 *   v1.6.0 — 2026-09-01 — Work that was paid up front at the A2A door delivers without a second
 *     settlement: a buyer from another node holds no contract here, and metering it again would
 *     either refuse the delivery or charge twice (Agent v2, V6a).
 *   v1.5.0 — 2026-07-28 — EARNINGS: GET /v1/exchange/earnings reads the seller's own accrued
 *     payables (per currency + the per-entry breakdown). The accrual rail booked these on every
 *     money-priced call and nothing exposed them — the exposure lived in the removed ee/ module,
 *     so a seller could see they had been used but not that they had been paid. Read-only: it does
 *     not pay out, invoice, or move an entry from `pending` to `settled`.
 *   v1.4.0 — 2026-07-27 — GRANTS: POST/GET /v1/exchange/grants + /grants/revoke — a provider carries a
 *     consumer instead of billing them, which is what "only the members I approve" means once a
 *     capability has a price. Contract-lifecycle reads (mint carry-forward, renegotiation, the
 *     consumer's off-switch) now read the CONTRACT explicitly, so a grant is never mistaken for one.
 *   v1.3.0 — 2026-07-21 — Agent work (Gap 2): POST /work (start) + /work/:id/deliver (settle on delivery) +
 *     GET /work — the async third sellable surface, metered per delivered task via the shared settlement.
 *   v1.2.0 — 2026-07-21 — Renegotiation + history: POST/GET /proposals (+ accept/decline/withdraw) with a
 *     Profile>Messages notification; GET /entitlements/history + /provider/history (superseded contracts).
 *   v1.1.0 — 2026-07-21 — Accept by `offering_id` (works for ext-action AND app-tool kinds; app-tool contract
 *     pins the offering's interface version) via the shared resolveOfferingPricing; legacy ext+action retained.
 *   v1.0.0 — 2026-07-20 — Initial acceptance surface: mint (authoritative price) / list mine / pause+revoke.
 */
import { Router } from 'express';
import type { Request, Response } from 'express';
import { z } from 'zod';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { requireAuth, requireScope, requireOperator } from '../auth/middleware.js';
import { success, error } from '../middleware/envelope.js';
import { resolveIdentity, ownerGhiiOf, localAccountName } from '../utils/gaii.js';
import {
  listEntitlementsByConsumer,
  issueGrant, revokeGrant, readGrantForCall, listGrantsByProvider,
  listEntitlementHistoryByConsumer, listEntitlementHistoryByProvider,
  type MeteredEntitlement, type EntitlementHistoryEntry, type GrantSource,
} from '../services/metered/entitlements.js';
import { grantIsUnder, grantSourcesOf, sourcesOfApp } from '../services/metered/grant-sources.js';
import { mergeOwnerEntitlements, listAllEntitlementsForMerge } from '../services/entitlement/merge.js';
import { listPayables } from '../commerce/payable-book.js';
import { presentContractTerms, resolveOfferingPricing, getOffering } from '../services/exchange/market.js';
import { acceptContract, contractView, expectedTermsOf } from '../services/exchange/accept.js';
import { CONTRACT_END_WHEN, contractEndView, endContractAsSeller, normaliseConsumer, switchContractOff } from '../services/exchange/contract-end.js';
import { readPage } from '../services/exchange/market-limits.js';
import { sellerContracts } from '../services/exchange/offering-stats.js';
import { sameSeller } from '../services/metered/coordinate.js';
import { sendExchangeNotice } from '../services/exchange/notice.js';
import { oldNamesAnswered } from '../services/morsel/pacing-names.js';
import {
  type ProposalDecision, type ProposalNotice, decideProposal, listProposalsForOwner, proposalView, proposalViews, proposeChange,
} from '../services/exchange/proposals.js';
import { logger } from '../utils/logger.js';
import { notifyGrantIssued, notifyGrantsRevoked } from '../services/app/membership-notify.js';
import { registerExchangeAgentWorkRoutes } from './exchange-agent-work.js';
import { appRefCtxFor, normalizeAppRefInput, refOwnerFilename } from '../services/app/app-ref-inputs.js';

/** The contract a seller ends: the buyer and the coordinate, with the bounds aimeat_exchange_contract_end declares. */
const EndContractBody = z.object({
  consumer: z.string().trim().min(1).max(200), ext: z.string().trim().min(1).max(300), action: z.string().trim().min(1).max(300),
  when: z.enum(CONTRACT_END_WHEN).optional(),
});

/** One contract on the wire: the view aimeat_exchange_contracts answers too (services/exchange/accept.ts). */
const view = contractView;

export function exchangeRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  /** A service's refusal, with its details when it states some (an approval's id, both prices, what is left). */
  const refused = (res: Response, r: { status: number; code: string; message: string; details?: unknown }): Response =>
    res.status(r.status).json(error(config.nodeId, r.code, r.message, r.details !== undefined ? r.status : undefined, r.details));

  /**
   * POST /v1/exchange/entitlements — accept a contract → mint a durable entitlement for the caller's
   * owner. Body: { offering_id } or { ext, action, contract_ref }, and { cap_units?, app_id?, plan_id?,
   * escrow_party?, expected_price?, expected_currency?, expected_plan? }. The per-call price is taken from
   * the provider's source (authoritative), never the request: `expected_*` is the price the buyer read, and
   * another price is refused (409 TERMS_CHANGED). A request without them accepts the price as it is now.
   */
  router.post('/v1/exchange/entitlements', requireAuth(), requireScope('exchange:write'), async (req: Request, res: Response) => {
    const consumerGaii = resolveIdentity(req.auth!, config.nodeId);
    const owner = req.auth!.owner;
    const b = (req.body ?? {}) as Record<string, unknown>;
    // `alice/shop` names `alice/shop.html`, the label the app's cost page reads (services/app/app-ref-inputs.ts).
    await normalizeAppRefInput('aimeat_exchange_accept', b, appRefCtxFor(storage, config.nodeId, owner));
    const capUnits = typeof b.cap_units === 'number' && Number.isFinite(b.cap_units) && b.cap_units >= 0
      ? Math.floor(b.cap_units) : null;
    const appId = typeof b.app_id === 'string' && b.app_id ? b.app_id : null;
    const escrowParty = b.escrow_party === 'consumer' || b.escrow_party === 'provider' ? b.escrow_party : null;
    const planId = typeof b.plan_id === 'string' && b.plan_id ? b.plan_id : null;

    // The acceptance aimeat_exchange_accept runs too (services/exchange/accept.ts): by offering, or a raw
    // extension action found by the namespace rule and keyed by its stored name.
    const offeringId = typeof b.offering_id === 'string' && b.offering_id ? b.offering_id : null;
    const contractRef = typeof b.contract_ref === 'string' ? b.contract_ref : '';
    const ext = typeof b.ext === 'string' ? b.ext : '';
    const action = typeof b.action === 'string' ? b.action : '';
    if (!offeringId && (!ext || !action || !contractRef)) {
      return res.status(400).json(error(config.nodeId, 'BAD_REQUEST', 'ext, action and contract_ref are required (or pass offering_id)'));
    }
    // A price that cannot be read is refused: taking it for absent would accept any price for a buyer who named one.
    if (b.expected_price !== undefined && b.expected_price !== null
      && !(typeof b.expected_price === 'number' && Number.isInteger(b.expected_price) && b.expected_price >= 0)) {
      return res.status(400).json(error(config.nodeId, 'INVALID_INPUT',
        'expected_price is the price you read, a whole number of 6-decimal micro-units (1 EUR = 1000000).'));
    }
    const out = await acceptContract({ storage, config }, {
      consumerGaii, owner, offeringId, ext, action, contractRef, capUnits, appId, escrowParty, planId, expected: expectedTermsOf(b),
    });
    if (!out.ok) return refused(res, out);
    return res.status(201).json(success(config.nodeId, { entitlement: view(config, out.entitlement) }, [
      { description: 'This app’s cost & contracts', method: 'GET', url: appId ? `/v1/apps/cost?app_id=${encodeURIComponent(appId)}` : '/v1/exchange/entitlements' },
    ]));
  });

  // ── GRANTS (the provider carries someone's access instead of billing it) ─────
  /**
   * A grant is what "only the members I approve may use this" means once a capability has a price.
   *
   * Before this existed a provider had exactly two things to say: charge everyone, or charge nobody.
   * Neither is an approval. Approving someone and then billing them is not one either, and the moment
   * the free raw door onto a priced product was closed, an approved member with no contract simply
   * stopped being served — the approval had never done anything on its own, the hole had been doing
   * it. So the node needs the provider to be able to say the third thing: this one, on me.
   *
   * Mechanically it is an entitlement priced at zero, in its own key space (services/
   * metered-entitlements.ts). Everything a bought contract gets, it gets: the same coordinate, the
   * same meter, the same pacing brake, the same ceiling, the same immediate off-switch — and it is
   * read at the one chokepoint every metered surface shares, so it works through the app-tool
   * endpoint, the raw extension route, the MCP twin and the checkout without any of them knowing it
   * exists. What it does NOT do is move money, in either half of the price: the consumer settles
   * nothing, and the pacing morsels burn from the PROVIDER's wallet, because a member paying the
   * throttle for access they were told was free is still a member paying.
   *
   * The cost the provider carries is counted rather than lost to a zero meter: `carried_units`
   * accumulates the list price of every call served, and `cap_carried_units` bounds it.
   */
  function grantView(config2: AimeatConfig, e: MeteredEntitlement) {
    const g = e.grant!;
    return {
      ...view(config2, e),
      granted: true,
      // A grant is held by the person, whichever of their agents it was given to: this account and
      // everything that acts in its name call without paying (F-3777b56b49).
      opens_to: ownerGhiiOf(e.consumerGaii),
      granted_by: g.grantedBy,
      // What one call would take under the listing: its money price, or the pacing of a free one.
      ...(e.unit === 'money' ? { list_price_per_call: g.listPricePerCall }
        : { list_toll_morsels: g.listPricePerCall, ...(oldNamesAnswered() ? { list_price_per_call: g.listPricePerCall } : {}) }),
      carried_units: g.carriedUnits,
      cap_carried_units: g.capCarriedUnits,
      note: g.note,
      reason: g.reason,
      // Every decision the grant stands on: it ends when the last of them is withdrawn.
      given_by: grantSourcesOf(e).map(s => ({ app_id: s.appId, role: s.role })),
      issued_at: g.issuedAt,
    };
  }

  /**
   * POST /v1/exchange/grants — issue one. Body:
   * `{ consumer, offering_id, cap_carried_units?, note?, app_id?, reason? }`.
   *
   * Provider-only over the provider's OWN listing, so nobody hands out a capability that is not
   * theirs. `exchange:grant` is its own scope because an app issuing these on the owner's behalf —
   * which is the point, an approval inside an app should be able to produce one — is giving away the
   * owner's revenue, and that is not something a memory scope should silently cover.
   */
  router.post('/v1/exchange/grants', requireAuth(), requireScope('exchange:grant'), async (req: Request, res: Response) => {
    const owner = req.auth!.owner;
    const b = (req.body ?? {}) as Record<string, unknown>;
    // The app labels (`app_id`, `reason.app_id`) are kept with the app's file name, the form the
    // revoke and the cost page compare (services/app/app-ref-inputs.ts).
    const appCtx = appRefCtxFor(storage, config.nodeId, owner);
    if (b.app_id !== undefined) b.app_id = await refOwnerFilename(appCtx, b.app_id);
    if (b.reason && typeof b.reason === 'object') {
      const r = b.reason as Record<string, unknown>;
      if (r.app_id !== undefined) r.app_id = await refOwnerFilename(appCtx, r.app_id);
    }
    const rawConsumer = typeof b.consumer === 'string' ? b.consumer.trim() : '';
    const offeringId = typeof b.offering_id === 'string' ? b.offering_id.trim() : '';
    if (!rawConsumer || !offeringId) {
      return res.status(400).json(error(config.nodeId, 'BAD_REQUEST', 'consumer and offering_id are required'));
    }
    // A grant is kept in the slot of the account the named principal belongs to, so a name that is no
    // principal of this node would make a grant no call ever reads. `opens_to` in the answer says whose it is.
    const consumer = normaliseConsumer(rawConsumer, config.nodeId);
    if (!consumer) {
      return res.status(400).json(error(config.nodeId, 'INVALID_CONSUMER',
        `"${rawConsumer}" is not a principal shape this node can grant to. Name an owner ("alice" or "alice@${config.nodeId}") or one of their agents ("bot#alice@${config.nodeId}").`));
    }
    if (localAccountName(consumer) === owner) {
      return res.status(400).json(error(config.nodeId, 'GRANT_TO_SELF',
        'You already call your own capability free — a grant to yourself would only add a record that never applies.'));
    }
    const o = await getOffering(storage, offeringId);
    if (!o || o.state !== 'listed') return res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No such listed offering'));
    // 404, not 403: whether someone else's offering exists is not this caller's business.
    if (o.providerOwner !== owner) return res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No such offering of yours'));

    // Read the listing exactly as an acceptance does — unit, coordinate, pinned surface and toll all
    // come from the source, so a granted call meters and reports like a bought one. Only the price is
    // replaced, by nothing.
    const priced = await resolveOfferingPricing(storage, o, null);
    if (!priced.ok) return res.status(priced.status).json(error(config.nodeId, priced.code, priced.message));

    const capCarried = typeof b.cap_carried_units === 'number' && Number.isFinite(b.cap_carried_units) && b.cap_carried_units >= 0
      ? Math.floor(b.cap_carried_units) : null;
    const rawReason = (b.reason ?? {}) as Record<string, unknown>;
    const reason = typeof rawReason.app_id === 'string' && typeof rawReason.role === 'string'
      ? { appId: rawReason.app_id, role: rawReason.role } : null;

    // Read the provider's existing grants BEFORE writing this one: the notification is coalesced on
    // whether this membership already existed, and reading after the write cannot tell the two apart.
    const grantsBefore = await listGrantsByProvider(storage, priced.providerGhii);

    const ent = await issueGrant(storage, {
      consumerGaii: consumer, appId: typeof b.app_id === 'string' && b.app_id ? b.app_id : null,
      providerGhii: priced.providerGhii, ext: priced.ext, action: priced.action,
      capabilityLabel: priced.capabilityLabel, unit: priced.unit, currency: priced.currency,
      surface: priced.surface, tollMorsels: priced.tollMorsels,
      listPricePerCall: priced.pricePerCall, capCarriedUnits: capCarried,
      note: typeof b.note === 'string' ? b.note : '', reason, grantedBy: owner,
    });
    logger.info('EXCHANGE grant issued: the provider carries this consumer', {
      provider: owner, consumer, ext: priced.ext, action: priced.action, listPrice: priced.pricePerCall,
    });
    // Tell the person they were let in. An app cannot do this for itself: the sandbox notify writes
    // to the CALLER's owner, which at approval time is the provider notifying themselves.
    await notifyGrantIssued(storage, config, {
      providerOwner: owner, consumerGaii: consumer,
      appId: (typeof b.app_id === 'string' && b.app_id) ? b.app_id : (reason?.appId ?? null),
      capabilityLabel: priced.capabilityLabel, existing: grantsBefore,
    });
    return res.status(201).json(success(config.nodeId, { grant: grantView(config, ent) }, [
      { description: 'Everyone you are carrying', method: 'GET', url: '/v1/exchange/grants' },
      { description: 'Who reaches this listing, bought or carried', method: 'GET', url: `/v1/exchange/offerings/${offeringId}/consumers` },
    ]));
  });

  /** GET /v1/exchange/grants — every grant the caller's owner has ISSUED, and what each has cost them. */
  router.get('/v1/exchange/grants', requireAuth(), requireScope('exchange:read'), async (req: Request, res: Response) => {
    const providerGhii = `${req.auth!.owner}@${config.nodeId}`;
    const mine = await listGrantsByProvider(storage, providerGhii);
    const appId = typeof req.query.app_id === 'string'
      ? String(await refOwnerFilename(appRefCtxFor(storage, config.nodeId, req.auth!.owner), req.query.app_id)) : '';
    const underApp = appId ? await sourcesOfApp(storage, appId) : null;
    const filtered = underApp ? mine.filter(g => grantIsUnder(g, underApp)) : mine;
    return res.json(success(config.nodeId, {
      grants: filtered.map(g => grantView(config, g)),
      count: filtered.length,
      // What the whole guest list has cost, per rail — the number a provider actually wants, and the
      // one a zero spend meter can never give them.
      carried: filtered.reduce((acc, g) => {
        const k = g.unit === 'money' ? (g.currency ?? 'EUR') : 'morsels';
        acc[k] = (acc[k] ?? 0) + (g.grant?.carriedUnits ?? 0);
        return acc;
      }, {} as Record<string, number>),
    }));
  });

  /**
   * POST /v1/exchange/grants/revoke — withdraw. Body: `{ consumer, offering_id }` for one, or
   * `{ app_id, role?, consumer? }` for every grant an app issued under an approval it is taking back.
   * Immediate: the next call reads a non-active grant and falls back to whatever the consumer bought
   * for themselves, which for most of them is nothing.
   *
   * The bulk form is what keeps an approval and its grants from drifting apart — an app demoting a
   * member withdraws exactly what its approval created, without having to remember each listing.
   */
  router.post('/v1/exchange/grants/revoke', requireAuth(), requireScope('exchange:grant'), async (req: Request, res: Response) => {
    const owner = req.auth!.owner;
    const providerGhii = `${owner}@${config.nodeId}`;
    const b = (req.body ?? {}) as Record<string, unknown>;
    const consumer = typeof b.consumer === 'string' && b.consumer.trim()
      ? normaliseConsumer(b.consumer.trim(), config.nodeId) : null;
    const offeringId = typeof b.offering_id === 'string' ? b.offering_id.trim() : '';
    const appId = typeof b.app_id === 'string'
      ? String(await refOwnerFilename(appRefCtxFor(storage, config.nodeId, owner), b.app_id.trim())) : '';
    const role = typeof b.role === 'string' ? b.role.trim() : '';

    let targets: MeteredEntitlement[] = [];
    // The app form withdraws that app's decision; a right another source also gives goes on with it.
    const underApp = await sourcesOfApp(storage, appId);
    const under = (s: GrantSource) => underApp(s) && (!role || s.role === role);
    if (offeringId) {
      if (!consumer) return res.status(400).json(error(config.nodeId, 'BAD_REQUEST', 'consumer is required alongside offering_id'));
      const o = await getOffering(storage, offeringId);
      if (!o || o.providerOwner !== owner) return res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No such offering of yours'));
      const g = await readGrantForCall(storage, consumer, o.ext, o.action);
      // Only a grant this account gave: the listing names the coordinate, and says nothing of who carries whom on it (F-201d565fa5).
      if (g?.grant && sameSeller(g.providerGhii, providerGhii)) targets = [g];
    } else if (appId) {
      // An approval records the app in EITHER place: `reason.app_id` when the caller also named a
      // role, and the entitlement's own `appId` when it passed the top-level `app_id`. Matching
      // only the first made this bulk form answer `revoked: 0` for the apps that use the second,
      // which is the exact silent nothing it exists to prevent.
      targets = (await listGrantsByProvider(storage, providerGhii)).filter(g =>
        grantIsUnder(g, under)
        // A person holds one grant for a product, so their name and their agent's name find the same one.
        && (!consumer || ownerGhiiOf(g.consumerGaii) === ownerGhiiOf(consumer)));
    } else {
      return res.status(400).json(error(config.nodeId, 'BAD_REQUEST',
        'Name what to withdraw: { consumer, offering_id } for one, or { app_id, role?, consumer? } for everything an approval issued'));
    }

    let revoked = 0;
    for (const g of targets) {
      if (g.state !== 'active') continue;
      if (await revokeGrant(storage, g.consumerGaii, g.ext, g.action, offeringId ? undefined : under)) revoked += 1;
    }
    const left = (await listGrantsByProvider(storage, providerGhii)).filter(g => g.state === 'active');
    const stillCarried = (g: MeteredEntitlement) => left.some(l => l.entitlementId === g.entitlementId);
    logger.info('EXCHANGE grants withdrawn', { provider: owner, revoked, appId: appId || null, role: role || null });
    // One notification per person, and only when nothing of that membership is left: withdrawing one
    // listing of twelve changes a membership rather than ending it. A right that goes on under another
    // app took nothing from the person, so it is not announced.
    if (revoked > 0) {
      await notifyGrantsRevoked(storage, config, {
        providerOwner: owner, revoked: targets.filter(g => !stillCarried(g)), remaining: left, ...(offeringId ? {} : { appId }),
      });
    }
    return res.json(success(config.nodeId, {
      revoked,
      grants: targets.map(g => ({
        consumer: g.consumerGaii, ext: g.ext, action: g.action, capability: g.capabilityLabel, still_carried: stillCarried(g),
      })),
    }));
  });

  /** GET /v1/exchange/entitlements — every entitlement the caller's owner holds (as consumer). */
  router.get('/v1/exchange/entitlements', requireAuth(), requireScope('exchange:read'), async (req: Request, res: Response) => {
    const consumerGaii = resolveIdentity(req.auth!, config.nodeId);
    const mine = await listEntitlementsByConsumer(storage, consumerGaii);
    return res.json(success(config.nodeId, { entitlements: mine.map(e => view(config, e)) }));
  });

  /**
   * POST /v1/exchange/entitlements/off — the consumer's off-switch. Body: { ext, action, mode }
   * with mode `pause` (reversible) or `revoke` (terminal). Only the entitlement's own consumer may.
   */
  router.post('/v1/exchange/entitlements/off', requireAuth(), requireScope('exchange:write'), async (req: Request, res: Response) => {
    const consumerGaii = resolveIdentity(req.auth!, config.nodeId);
    const owner = req.auth!.owner;
    const b = (req.body ?? {}) as Record<string, unknown>;
    const ext = typeof b.ext === 'string' ? b.ext : '';
    const action = typeof b.action === 'string' ? b.action : '';
    const mode = b.mode === 'revoke' ? 'revoke' : 'pause';
    if (!ext || !action) return res.status(400).json(error(config.nodeId, 'BAD_REQUEST', 'ext and action are required'));

    // The switch aimeat_exchange_contract_off runs too (services/exchange/contract-end.ts): a short extension
    // name finds the contract, as it does when it is accepted.
    const off = await switchContractOff(storage, { consumerGaii, owner, ext, action, mode });
    if (!off.ok) return refused(res, off);
    return res.json(success(config.nodeId, { ext: off.ext, action: off.action, mode: off.mode, applied: off.applied }));
  });

  /**
   * GET /v1/exchange/provider/entitlements — every contract buyers hold with the caller's account, for all its
   * products, a page at a time (`?limit`, `?offset`). The rows are those of GET /v1/exchange/offerings/:id/consumers;
   * here a contract whose listing was taken down is found too. aimeat_exchange_consumers without an offering
   * answers the same.
   */
  router.get('/v1/exchange/provider/entitlements', requireAuth(), requireScope('exchange:read'), async (req: Request, res: Response) => {
    return res.json(success(config.nodeId,
      await sellerContracts(storage, ownerGhiiOf(resolveIdentity(req.auth!, config.nodeId)), readPage(req.query))));
  });

  /**
   * POST /v1/exchange/provider/entitlements/end — the SELLER ends a buyer's contract in which nothing paid is
   * left (services/exchange/contract-end.ts, which aimeat_exchange_contract_end runs too). Body:
   * `{ consumer, ext, action }`, as GET /v1/exchange/offerings/:id/consumers names them. A paid period or
   * block answers 409 CONTRACT_PAID and says what is left; the buyer is told when it ends. With
   * `when: 'term_ends'` the contract ends when what was paid is used, and `when: 'keep'` takes that back.
   */
  router.post('/v1/exchange/provider/entitlements/end', requireAuth(), requireScope('exchange:write'), async (req: Request, res: Response) => {
    const body = EndContractBody.safeParse(req.body ?? {});
    if (!body.success) {
      return res.status(400).json(error(config.nodeId, 'BAD_REQUEST', 'consumer, ext and action are required, as the offering\'s list of consumers names them; when, if given, is now, term_ends or keep'));
    }
    const out = await endContractAsSeller({ storage, config }, { owner: req.auth!.owner, ...body.data });
    if (!out.ok) return refused(res, out);
    return res.json(success(config.nodeId, contractEndView(out)));
  });


  /**
   * POST /v1/exchange/entitlements/merge — fold the rights one OWNER holds over one coordinate into
   * the single record they now key to. Operator-only, `?dry_run=1` by default in practice.
   *
   * Rights used to be keyed by the exact caller, so an owner and their agent each got their own
   * contract for the same product while both drew on the one balance. Measured on production: an
   * agent's contract carried 118 calls and 17.70 EUR next to its owner's untouched one. Once the key
   * moved to the owner, the caller-keyed records stop resolving — their history would simply stop
   * being found. This is what carries it across.
   *
   * Nothing is discarded: calls and spend are summed, each source becomes a row in the surviving
   * record's caller breakdown, and every absorbed record is archived to contract history first. The
   * surviving TERMS are the most recently created ones, because that is the last thing the human
   * agreed to — and where an older record priced differently, that is a real change to what a call
   * costs, so it is reported per group rather than left to be discovered.
   */
  router.post('/v1/exchange/entitlements/merge', requireAuth(), requireOperator(storage), async (req: Request, res: Response) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const dryRun = b.dry_run !== false && String(req.query.dry_run ?? '') !== '0';

    // Group every live right by what it will key to from now on: owner + coordinate + rail.
    const all = await listAllEntitlementsForMerge(storage);
    const groups = new Map<string, Array<{ key: string; value: MeteredEntitlement }>>();
    for (const rec of all) {
      const e = rec.value;
      const rail = e.unit === 'money' ? `money:${e.currency ?? 'EUR'}` : 'morsels';
      const kind = e.grant ? 'grant' : 'contract';
      const k = `${kind}|${ownerGhiiOf(e.consumerGaii)}|${e.ext}|${e.action}|${rail}`;
      groups.set(k, [...(groups.get(k) ?? []), rec]);
    }

    const merged: Array<Record<string, unknown>> = [];
    for (const [key, records] of groups) {
      if (records.length < 2) continue;
      const outcome = await mergeOwnerEntitlements(storage, records, { dryRun });
      if (!outcome) continue;
      const { survivor, absorbed } = outcome;
      // A price or toll that differs between the records being folded is the one thing an operator
      // must see before saying yes: it changes what the absorbed callers pay from here on.
      const termsChanged = absorbed.some(a =>
        a.pricePerCall !== survivor.pricePerCall || (a.tollMorsels ?? null) !== (survivor.tollMorsels ?? null));
      merged.push({
        group: key,
        owner: survivor.consumerGaii,
        capability: survivor.capabilityLabel,
        kind: survivor.grant ? 'grant' : 'contract',
        absorbed: absorbed.map(a => ({
          consumer_gaii: a.consumerGaii, calls: a.budget.calls, spent_units: a.budget.spentUnits,
          ...presentContractTerms(config, a),
        })),
        result: {
          calls: survivor.budget.calls, spent_units: survivor.budget.spentUnits,
          ...presentContractTerms(config, survivor),
          callers: survivor.callers ?? {},
        },
        terms_changed: termsChanged,
      });
    }

    logger.info('EXCHANGE entitlement merge', { dryRun, groups: merged.length });
    return res.json(success(config.nodeId, {
      dry_run: dryRun,
      scanned: all.length,
      merged_groups: merged.length,
      terms_changed_groups: merged.filter(m => m.terms_changed).length,
      groups: merged,
    }, [
      { description: dryRun ? 'Apply it' : 'Your contracts', method: 'POST', url: '/v1/exchange/entitlements/merge' },
    ]));
  });

  // ── RENEGOTIATION (proposals) + HISTORY ─────────────────────────────────────
  /** Tell the other party of a proposal event in their messages (services/exchange/notice.ts). */
  const notify = (from: string, n: ProposalNotice): Promise<void> => sendExchangeNotice({ storage, config }, { kind: 'proposal', from, ...n });
  // proposalViews: services/exchange/proposals.ts, which aimeat_exchange_proposals answers with too.
  function historyView(config2: AimeatConfig, e: EntitlementHistoryEntry) {
    return { ...view(config2, e), archived_at: e.archivedAt, archive_reason: e.archiveReason, superseded_by_proposal: e.supersededByProposal };
  }

  /**
   * POST /v1/exchange/proposals — propose new terms for a live contract (renegotiation). Either party may:
   * a consumer renegotiates their own contract; a provider renegotiates a specific consumer's contract
   * (pass `consumer_gaii`). Body: `{ ext, action, consumer_gaii?, new_price_per_call? | new_toll_morsels?,
   * new_cap_units?, note? }`: the price of a contract sold for money, or the pacing of a free one.
   * A message is delivered to the counterparty; they accept/decline. Nothing changes until accepted.
   */
  router.post('/v1/exchange/proposals', requireAuth(), requireScope('exchange:write'), async (req: Request, res: Response) => {
    const owner = req.auth!.owner;
    const b = (req.body ?? {}) as Record<string, unknown>;
    const ext = typeof b.ext === 'string' ? b.ext : '';
    const action = typeof b.action === 'string' ? b.action : '';
    if (!ext || !action) return res.status(400).json(error(config.nodeId, 'BAD_REQUEST', 'ext and action are required'));
    const targetConsumer = typeof b.consumer_gaii === 'string' && b.consumer_gaii ? b.consumer_gaii : resolveIdentity(req.auth!, config.nodeId);
    const amount = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : null);
    const made = await proposeChange({ storage, config }, {
      owner, principal: resolveIdentity(req.auth!, config.nodeId), ext, action, consumerGaii: targetConsumer,
      newPricePerCall: amount(b.new_price_per_call), newTollMorsels: amount(b.new_toll_morsels), newCapUnits: amount(b.new_cap_units), note: typeof b.note === 'string' ? b.note : '',
    });
    if (!made.ok) return refused(res, made);
    await notify(owner, made.notice);
    const [proposal] = await proposalViews(storage, [made.proposal]);
    return res.status(201).json(success(config.nodeId, { proposal }));
  });

  /** GET /v1/exchange/proposals — every proposal the caller is party to (incoming + outgoing). */
  router.get('/v1/exchange/proposals', requireAuth(), requireScope('exchange:read'), async (req: Request, res: Response) => {
    const list = await listProposalsForOwner(storage, req.auth!.owner);
    return res.json(success(config.nodeId, { proposals: await proposalViews(storage, list), count: list.length }));
  });

  /** Decide a proposal (services/exchange/proposals.ts, which aimeat_exchange_proposal_decide runs too). */
  async function decide(auth: NonNullable<Request['auth']>, id: string, res: Response, decision: ProposalDecision) {
    const owner = auth.owner;
    const done = await decideProposal({ storage, config }, { id, owner, principal: resolveIdentity(auth, config.nodeId), decision });
    if (!done.ok) return refused(res, done);
    if (done.notice) await notify(owner, done.notice);
    return res.json(success(config.nodeId, {
      proposal: proposalView(done.proposal), ...(done.entitlement ? { entitlement: view(config, done.entitlement) } : {}),
    }));
  }

  /** POST /v1/exchange/proposals/:id/accept — the COUNTERPARTY accepts → supersede (archive old + mint new). */
  router.post('/v1/exchange/proposals/:id/accept', requireAuth(), requireScope('exchange:write'), (req: Request, res: Response) => decide(req.auth!, req.params.id as string, res, 'accept'));

  /** POST /v1/exchange/proposals/:id/decline — the counterparty declines (no change). */
  router.post('/v1/exchange/proposals/:id/decline', requireAuth(), requireScope('exchange:write'), (req: Request, res: Response) => decide(req.auth!, req.params.id as string, res, 'decline'));

  /** POST /v1/exchange/proposals/:id/withdraw — the PROPOSER withdraws their own pending proposal. */
  router.post('/v1/exchange/proposals/:id/withdraw', requireAuth(), requireScope('exchange:write'), (req: Request, res: Response) => decide(req.auth!, req.params.id as string, res, 'withdraw'));

  /** GET /v1/exchange/entitlements/history — the caller-owner's PAST (archived/superseded) contracts as consumer. */
  router.get('/v1/exchange/entitlements/history', requireAuth(), requireScope('exchange:read'), async (req: Request, res: Response) => {
    const consumerGaii = resolveIdentity(req.auth!, config.nodeId);
    const past = await listEntitlementHistoryByConsumer(storage, consumerGaii);
    return res.json(success(config.nodeId, { history: past.map(e => historyView(config, e)), count: past.length }));
  });

  /** GET /v1/exchange/provider/history — the caller-owner's PAST (archived/superseded) contracts as provider. */
  router.get('/v1/exchange/provider/history', requireAuth(), requireScope('exchange:read'), async (req: Request, res: Response) => {
    // What was sold is the account's: an agent reads its owner's list, as it does on the grants and the consumers.
    const past = await listEntitlementHistoryByProvider(storage, ownerGhiiOf(resolveIdentity(req.auth!, config.nodeId)));
    return res.json(success(config.nodeId, { history: past.map(e => historyView(config, e)), count: past.length }));
  });

  // ── EARNINGS (what the accrual rail owes the seller) ─────────────────────────
  /**
   * GET /v1/exchange/earnings — the money the caller has EARNED and not yet been paid.
   *
   * A money-priced call settles through the accrual rail (services/metered/entitlement-money.ts): no per-call
   * PSP charge, no custodial escrow — each metered call books the seller's net (price − rake) as a
   * `pending` payable (commerce/payable-book.ts). Both halves of that were already true and only one
   * of them was readable: a seller could see they had been USED (offering stats, consumer lineage)
   * and not that they had been PAID. `listPayables` existed; the route that exposed it lived in the
   * removed `ee/` module, so the figure was booked and read by nothing.
   *
   * This makes the accrued figure readable. It deliberately does NOT pay anything out, invoice
   * anything, or move an entry from `pending` to `settled` — that is a later phase, and a route that
   * implied otherwise would be the wrong kind of promise about money.
   *
   * Owner-scoped by the money identity: `ownerGhiiOf(resolveIdentity(...))`, the same key the wallet
   * and the payable book use, so an owner's agent or a granted app reads the OWNER's earnings and
   * never another seller's. `wallet:read` gates it for those non-owner principals (an owner session
   * bypasses scopes) — being handed someone's balance and being handed their receivables are the
   * same favour. `?status=pending|settled`, `?currency=EUR`, `?limit=` narrow it.
   */
  router.get('/v1/exchange/earnings', requireAuth(), requireScope('wallet:read'), async (req: Request, res: Response) => {
    const sellerGhii = ownerGhiiOf(resolveIdentity(req.auth!, config.nodeId));
    const status = req.query.status === 'settled' ? 'settled' : req.query.status === 'pending' ? 'pending' : null;
    const currency = typeof req.query.currency === 'string' && req.query.currency ? req.query.currency.toUpperCase() : null;
    const rawLimit = Number(req.query.limit);
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(Math.floor(rawLimit), 1000) : 200;

    // Every entry of the account is counted; `limit` bounds the rows shown, never the sums.
    const entries = (await listPayables(storage, sellerGhii)).filter(e => (!status || e.status === status) && (!currency || e.currency === currency));

    // The headline figure a seller wants, per currency — split by whether the money has actually
    // reached them, because "owed" and "paid" are not the same number and one total would hide it.
    const currencies: Record<string, { pending: number; settled: number; total: number; entries: number }> = {};
    // An entry of a test payment is listed and marked, and is no money anybody owes.
    for (const e of entries) {
      if (e.test) continue;
      const c = currencies[e.currency] ?? (currencies[e.currency] = { pending: 0, settled: 0, total: 0, entries: 0 });
      c[e.status] += e.amount;
      c.total += e.amount;
      c.entries += 1;
    }

    return res.json(success(config.nodeId, {
      seller: sellerGhii,
      currencies,
      entries: entries.slice(0, limit).map(e => ({
        tracking_code: e.trackingCode,
        amount: e.amount,
        currency: e.currency,
        method: e.method,
        status: e.status,
        at: e.at,
        reference: e.reference ?? null,
        buyer: e.buyerGhii ?? null,
        test: e.test === true,
      })),
      count: Math.min(entries.length, limit),
      total: entries.length,
      note: 'Amounts are net of the platform fee, in the currency’s integer micro-units. `pending` means '
        + 'booked as owed, not yet paid out — this surface reads the accrual, it does not settle it.',
    }, [
      { description: 'Who is using what you sell', method: 'GET', url: '/v1/exchange/offerings' },
    ]));
  });

  // ── AGENT WORK (async, settled per delivered task, Gap 2): the routes are in routes/exchange-agent-work.ts ──
  registerExchangeAgentWorkRoutes(router, config, storage);

  return router;
}

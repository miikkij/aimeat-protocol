/**
 * @file src/routes/agents/offers.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Agent offers routes (publish/read per-agent offers, owner aggregate feed, callable-offer invoke with settlement). Extracted from agents.ts to satisfy max-file-lines.
 * @version-history
 *   2026-12-30 — The three reads take the stored document through models/stored-offers.ts; a document of a
 *     wrong shape answered 500. The invoke refuses another owner an offer priced only in `pricesMoney`, as
 *     it refuses one priced in `priceMoney` (security review portion 98, V2-12).
 *   2026-12-26 — GET /v1/agents/:name/offers answers `record_version`; PUT takes an optional
 *     `expected_record_version` and answers 409 VERSION_CONFLICT when the stored record moved, so a
 *     read-change-write caller (aimeat_offer_price_set on the CLI) no longer overwrites a change stored in
 *     between. A PUT without it replaces the list as before (F-2052f2dd7e; security review U7, decision 5).
 *   2026-12-27 — An agent of a closed account, or one a moderator decided against, answers everybody else as
 *     an agent that is not there does, on the read and on the invoke (consumer accounts phase 5).
 *   2026-12-26 — The invoke of another owner's private offer answers 404 OFFER_NOT_FOUND, as an offer that is
 *     not there does; it was 403 OFFER_PRIVATE (consumer accounts phase 3).
 *   2026-12-25 — The version question on the old price.morsels is gone: PUT refuses it, and the GETs send
 *     no mirror of the pacing amount.
 *   2026-12-16 — The three routes read `:name` with agentGaiiFromIdentifier (utils/gaii.ts) instead of
 *     a copy of its expression; same identity (security review portion 20, coherence remark 2).
 *   2026-12-16 — PUT /v1/agents/:name/offers writes through publishAgentOffers
 *     (services/agent/offers-write.ts), the writer aimeat_offer_price_set calls, so the memory value
 *     ceiling, byte quota, schema locks, archive guard and the write's fan-out hold here too; a
 *     document past the ceiling answers 413 QUOTA_EXCEEDED (security review portion 18,
 *     F-7094b52d45). `:name` and `:offerId` are read as Express 5 decoded them: `%25zz` answers 404,
 *     not 500 (coherence C5).
 *   v1.9.1 — 2026-10-27 — The offer invoke answers 404 CAPABILITY_NOT_FOUND for a backing capability
 *     the offer's owner cannot reach by id, before any pacing (secaudit2026oct26,
 *     offer-invoke:action-id-not-owned-by-offer-owner).
 *   v1.9.0 — 2026-10-12 — requireRestScope (auth/rest-scope-gate.ts): commerce:sell on PUT /v1/agents/:name/offers. Allowed with the Deprecation headers before 4.0.0, refused from it (wish-rest-reitit-ilman-scope-tarkistusta-agentti-p-see-kaikkeen).
 *   v1.8.0 — 2026-10-11 — A morsel is pacing, never a price (decision-morseli-on-tahdistus-ei-hinta-
 *     tarjouksen-kaksi-arvoa). PUT stores an old price.morsels as part of tollMorsels; the GETs return
 *     the old field as a deprecated mirror until 4.0.0 (config-pacing.ts). The invoke charges the
 *     pacing amount through chargePacing (part burned, the operator's share kept, the rest to the
 *     provider) and refuses a money-priced offer to another owner with the checkout to use instead.
 *   v1.7.0 — 2026-09-29 — GET /v1/offers evaluates prerequisites as the caller's classification
 *     reader (TARGET-082 V4).
 *   v1.6.2 — 2026-09-26 — Whether the caller owns the agent is asked with localAccountName
 *     (utils/gaii.ts), which keeps an identity of another node whole, so it never names the local
 *     namesake (secaudit 2026-09, F-1).
 *   v1.6.1 — 2026-09-24 — …and whether the caller is the owner in person (callAuthority), so an app
 *     under a grant is never taken for its owner.
 *   v1.6.0 — 2026-09-24 — The offer invoke hands the capability service the session's scopes
 *     (heldScopes), so an offer bound to a capability over a remote MCP tool runs for a caller who
 *     holds mcp:use, the owner in person included, as on the capability door.
 *   v1.5.0 — 2026-09-13 — PUT /v1/agents/:name/offers refuses with 422 ODPS_FIELD_TOO_LONG, before the
 *     write, an offer flagged for EXCHANGE whose changed text would publish an ODPS document past a
 *     schema cap (services/exchange-odps-write.ts, the developer's decision). Unchanged text still publishes.
 *   v1.4.0 — 2026-09-13 — PUT /v1/agents/:name/offers answers with an `exchange` block naming the
 *     offers that listed, the ones skipped and why (NOT_PUBLIC, SCHEMA_REQUIRED, NOT_PRICED), and any
 *     warning. The reconcile ran and its report was dropped, so an offer flagged for sale that never
 *     reached the market answered the same as one that did.
 *   v1.3.0 — 2026-07-25 — TARGET-050: publishing offers reconciles the agent-work EXCHANGE listings
 *     projected from them (an offer flagged `exchange` is the source of truth for its listing).
 *   v1.2.0 — 2026-07-16 — SECURITY: cross-owner GET /v1/agents/:name/offers now filters out
 *     visibility:'private' offers (any authed user could read another owner's private offers +
 *     prices via the full-GAII form; invoke already blocked them, the read did not).
 *   v1.1.0 — 2026-07-16 — "Do" feed reads all agents' offers in one listMemoryForOwners (was getMemory per agent)
 *   v1.0.1 — 2026-07-14 — Fee rounding through the money.ts chokepoint (percentFee)
 *   v1.0.0 — 2026-07-13 — Extracted from agents.ts (max-file-lines)
 */
import type { Router } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth, requireRole, requireScope } from '../../auth/middleware.js';
import { callAuthority } from '../../auth/effective-scopes.js';
import { success, error } from '../../middleware/envelope.js';
import { agentGaiiFromIdentifier, resolveIdentity, localAccountName } from '../../utils/gaii.js';
import { OffersDocSchema, normalizeOfferPacing } from '../../models/offer-schemas.js';
import { storedOffers } from '../../models/stored-offers.js';
import { objectValue } from '../../utils/stored-value.js';
import { moneyPricesOf } from '../../commerce/money.js';
import { evaluateOfferPrereqs, offerHasPrereqs } from '../../services/workflow/offer-prereqs.js';
import { readerFor } from '../../services/classification/reader.js';
import { chargePacing, pacingReceipt, resolvePacingToll } from '../../services/metered/settlement.js';
import { insufficientMorselsMessage } from '../../commerce/pacing-pack.js';
import { paymentChallenge } from '../../commerce/x402.js';
import { MORSEL_PRICE_FIELDS_REMOVED_IN } from '../../config/pacing.js';
import { listWorkflows } from '../../services/workflow/store.js';
import { exchangeOutcome, type ReconcileReport } from '../../services/exchange/projection.js';
import { publishAgentOffers } from '../../services/agent/offers-write.js';
import { callerOf } from '../../middleware/caller.js';
import { isSelfAgentTarget } from '../../auth/self-or-scope.js';
import { logger } from '../../utils/logger.js';
import { requireRestScope } from '../../auth/rest-scope-gate.js';
import { capabilityHiddenFrom } from '../../services/capabilities-record/reach.js';
import { contentWithheld } from '../../storage/withheld.js';

export function registerOffersRoutes(router: Router, config: AimeatConfig, storage: Storage): void {
  // ── Agent OFFERS — the "what can I do with my agents" surface ──
  // An offer is the human-readable face of the agent's machine contract (ask + example + outcome +
  // sample deliverable). Stored as memory `agents.{name}.offers` under the agent's GAII; the same
  // record is consumed by the mesh (delegate selection). See docs/plans/2026-06-12-agent-offers-*.md.

  // PUT /v1/agents/:name/offers — an agent publishes its own offers, or the owner publishes for one of theirs.
  router.put('/v1/agents/:name/offers', requireAuth(), requireRestScope('commerce:sell', { unlessSelf: config.nodeId }), requireRole('agent'), async (req, res) => {
    // Express 5 has already decoded the parameter; a second decode threw a URIError (500) on `%25zz`.
    const identifier = req.params.name as string;
    const owner = req.auth!.owner as string;
    const agentGaii = agentGaiiFromIdentifier(identifier, owner, config.nodeId);
    const agent = await storage.getAgent(agentGaii);
    if (!agent) { res.status(404).json(error(config.nodeId, 'AGENT_NOT_FOUND', `Agent not found: ${identifier}`)); return; }
    if (agent.owner !== owner) { res.status(403).json(error(config.nodeId, 'ACCESS_DENIED', 'You can only publish offers for your own agents')); return; }

    const parsed = OffersDocSchema.safeParse(req.body);
    if (!parsed.success) { res.status(400).json(error(config.nodeId, 'INVALID_OFFERS', parsed.error.message)); return; }
    // The old morsel price is refused.
    if (parsed.data.offers.some(o => o.price)) {
      res.status(400).json(error(config.nodeId, 'MORSEL_PRICE_REMOVED',
        `price.morsels was removed in ${MORSEL_PRICE_FIELDS_REMOVED_IN}: a morsel is pacing, not a price. Set tollMorsels (the pacing amount per use) and priceMoney.`));
      return;
    }

    // ONE WRITER for the offers document (services/agent/offers-write.ts publishAgentOffers), the one
    // aimeat_offer_price_set calls: it writes through services/memory/write.ts, so the value ceiling,
    // the byte quota, the schema locks, the archive guard, the ODPS refusal and the fan-out (Tracked
    // Responses, workflow triggers, federation sync, the EXCHANGE projection) hold on this route too.
    // This route wrote with storage.setMemory past all of them (security review portion 18, F-7094b52d45).
    // The whole list replaces the stored one. A caller that read the document, changed it and writes it
    // back sends the `record_version` its GET answered as `expected_record_version`: the write lands only
    // on that version and answers 409 VERSION_CONFLICT otherwise, so a change another writer stored in
    // between is not overwritten. A PUT without the field replaces the list as before: the last PUT
    // wins (F-2052f2dd7e; security review U7, decision 5).
    const expectedRaw = (req.body as { expected_record_version?: unknown } | undefined)?.expected_record_version;
    if (expectedRaw !== undefined && !(typeof expectedRaw === 'number' && Number.isInteger(expectedRaw) && expectedRaw >= 0)) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'expected_record_version must be a whole number of 0 or more: the record_version GET /v1/agents/:name/offers answered.'));
      return;
    }
    const caller = callerOf(req, config.nodeId, storage);
    // The gate above admitted the caller under commerce:sell, or as the agent itself on its own record
    // (requireRestScope unlessSelf). The writer asks the same word, so an agent publishing its own
    // offers without it is passed the word its gate already admitted it under.
    const admittedAsSelf = isSelfAgentTarget(req.auth, identifier, config.nodeId);
    const view = caller.principalView;
    const out = await publishAgentOffers({ storage, config }, {
      ...view,
      scopes: admittedAsSelf && !caller.has('commerce:sell') ? [...view.scopes, 'commerce:sell'] : view.scopes,
      pipeline: 'rest.offers',
      authorisingScope: 'commerce:sell',
    }, identifier, parsed.data.offers.map(o => normalizeOfferPacing(o)),
      expectedRaw !== undefined ? { expectedRecordVersion: expectedRaw as number } : {});
    if (!out.ok) {
      res.status(out.status).json(error(config.nodeId, out.code, out.message, out.status, out.details));
      return;
    }
    // TARGET-050: an offer flagged `exchange` is the source of truth for its agent-work listing. What
    // the projection did is part of the answer: an offer skipped for NOT_PUBLIC must not read as sold.
    res.json(success(config.nodeId, {
      agent: out.agentName, count: out.offers.length, version: out.docVersion,
      exchange: exchangeOutcome((out.exchange as ReconcileReport | null | undefined) ?? null,
        `POST /v1/exchange/reconcile with {"dry_run": true, "agent": "${out.agentName}"}`),
    }));
  });

  // GET /v1/agents/:name/offers — read one agent's published offers. The agent's OWNER sees
  // everything; any other authenticated caller (full-GAII form) gets only offers explicitly
  // marked unlisted/public — visibility defaults to 'private' (owner-only) when unset, and the
  // invoke endpoint already refuses private offers cross-owner.
  router.get('/v1/agents/:name/offers', requireAuth(), requireScope('memory:read'), async (req, res) => {
    // As Express 5 decoded it, once (see PUT above).
    const identifier = req.params.name as string;
    const owner = req.auth!.owner as string;
    const agentGaii = agentGaiiFromIdentifier(identifier, owner, config.nodeId);
    const name = identifier.split('#')[0];
    const agent = await storage.getAgent(agentGaii);
    const isOwnerOfAgent = !!agent && agent.owner === localAccountName(owner);
    const withheld = !isOwnerOfAgent && contentWithheld(agentGaii, 'agent', agentGaii);
    const rec = withheld ? null : await storage.getMemory(agentGaii, `agents.${name}.offers`);
    const doc = objectValue(rec?.value) ?? {};
    const offers = storedOffers(doc).map(o => normalizeOfferPacing(o));
    res.json(success(config.nodeId, {
      ...doc,
      // The memory record's version (0 when none is stored), which a PUT sends back as
      // expected_record_version. `version` is the document's own publish counter (U7, decision 5).
      record_version: rec?.version ?? 0,
      offers: isOwnerOfAgent ? offers : offers.filter(o => o.visibility === 'public' || o.visibility === 'unlisted'),
    }));
  });

  // GET /v1/offers — owner aggregate (the goal-first "Do" feed): every agent's offers + the runtime
  // context the cards need (mode, last-seen/online), so the client can search across all agents.
  router.get('/v1/offers', requireAuth(), requireRole('owner'), async (req, res) => {
    const owner = req.auth!.owner as string;
    const ownerGhii = `${owner}@${config.nodeId}`;
    const agents = await storage.getAgentsByOwner(owner);
    const now = Date.now();
    // The prerequisites read owner memory and answer observed values, as this caller (TARGET-082).
    const reader = readerFor({ storage, config }, req.auth);
    // Workflows that BUNDLE an offer: the offer is a step of a multi-step chain, so the card can offer
    // "run the whole workflow" instead of just the one step. Listed once (owner-shared), matched below.
    const workflows = await listWorkflows(storage, ownerGhii).catch(err => { logger.warn('GET /v1/offers: continuing after a suppressed failure', { error: String(err) }); return []; });
    const agentInStep = (step: { agent?: string | string[] }, name: string): boolean =>
      Array.isArray(step.agent) ? step.agent.includes(name) : step.agent === name;

    // Every agent's offers record in one IN query (was getMemory per agent). Each agent stores its
    // offers under its own gaii at agents.<name>.offers, so index by gaii+key.
    const offerRecs = await storage.listMemoryForOwners(agents.map(a => a.gaii), { prefix: 'agents.' });
    const offerByGaiiKey = new Map(offerRecs.map(r => [`${r.ownerGaii}\0${r.key}`, r]));

    const out: Array<Record<string, unknown>> = [];
    let total = 0;
    for (const a of agents) {
      const rec = offerByGaiiKey.get(`${a.gaii}\0agents.${a.name}.offers`);
      const offers = storedOffers(rec?.value);
      if (!offers.length) continue;
      const online = !!(a.lastSeen && (now - new Date(a.lastSeen).getTime()) < 10 * 60 * 1000);

      const enriched: Array<Record<string, unknown>> = [];
      for (const offer of offers) {
        const o: Record<string, unknown> = normalizeOfferPacing(offer);
        // Prerequisites — evaluated only when the offer declares any (bounds the per-feed cost).
        if (offerHasPrereqs(offer)) {
          try { o.prereq = await evaluateOfferPrereqs(storage, config, owner, a.name, offer, reader); }
          catch (err) { logger.warn('offers: a prereq-eval error must never break the whole feed', { error: String(err) }); }
        }
        // Bundling workflows (a multi-step chain this offer is a step of). Each carries `scheduled`
        // (the workflow fires on a cron) so the client can surface "runs automatically" standing.
        const bundles = workflows
          .filter(w => (w.steps?.length ?? 0) > 1 && w.steps.some(s => agentInStep(s, a.name) && s.offer === offer.id))
          .map(w => ({ id: w.id, title: w.title, scheduled: w.trigger?.kind === 'schedule' }));
        if (bundles.length) o.workflows = bundles;
        // `auto`: this offer produces on a cadence — schedule-born, or a step of a scheduled workflow.
        // Drives the "⏱ Automatiikassa" pin + standing sort (value ≠ run-count).
        o.auto = !!(offer.availability?.scheduleBorn) || bundles.some(b => b.scheduled);
        enriched.push(o);
      }

      out.push({ agent: a.name, gaii: a.gaii, mode: a.mode ?? 'interactive', last_seen: a.lastSeen ?? null, online, offers: enriched });
      total += offers.length;
    }
    res.json(success(config.nodeId, { agents: out, total }));
  });

  // POST /v1/agents/:name/offers/:offerId/invoke — invoke a callable offer. Free for the owner's own
  // agent; a different owner's invocation debits the caller and credits the provider (morsels) on
  // success, refunding if dispatch fails. The offer must declare a `callable.action_id` backing
  // capability; human-prompt / task offers use the Ask flow instead. `visibility:'private'` blocks
  // cross-owner invocation. See docs/plans/2026-06-12-services-to-offers-migration.md.
  router.post('/v1/agents/:name/offers/:offerId/invoke', requireAuth(), requireScope('work:request'), async (req, res) => {
    // Both as Express 5 decoded them, once (see PUT above).
    const identifier = req.params.name as string;
    const offerId = req.params.offerId as string;
    const callerOwner = req.auth!.owner as string;
    // Cross-owner: identifier may be a full provider GAII; a bare name resolves to the caller's own agent.
    const providerGaii = agentGaiiFromIdentifier(identifier, callerOwner, config.nodeId);
    const agent = await storage.getAgent(providerGaii);
    if (!agent || (agent.owner !== callerOwner && contentWithheld(providerGaii, 'agent', providerGaii))) {
      res.status(404).json(error(config.nodeId, 'AGENT_NOT_FOUND', `Agent not found: ${identifier}`)); return;
    }

    const offerName = providerGaii.split('#')[0];
    const rec = await storage.getMemory(providerGaii, `agents.${offerName}.offers`);
    const offer = storedOffers(rec?.value).find((o) => o.id === offerId);
    const isSelf = agent.owner === callerOwner;
    // A private offer answers another owner what an offer that is not there answers.
    if (!offer || (!isSelf && ((offer.visibility as string) ?? 'private') === 'private')) {
      res.status(404).json(error(config.nodeId, 'OFFER_NOT_FOUND', `Offer not found: ${offerId}`)); return;
    }
    const actionId = offer.callable?.action_id as string | undefined;
    if (!actionId) {
      res.status(422).json(error(config.nodeId, 'OFFER_NOT_CALLABLE', 'This offer has no machine-invocable binding; use the Ask (prompt/task) flow')); return;
    }
    const cap = await storage.getCapability(actionId);
    // An offer names a capability; it does not confer one. A capability the OFFER's owner cannot reach
    // by id (another owner's private one, or one never published) answers as a missing one, before
    // any pacing (services/capabilities-record/reach.ts; secaudit2026oct26, offer-invoke:action-id-not-owned-by-offer-owner).
    if (!cap || capabilityHiddenFrom(cap, `${agent.owner}@${config.nodeId}`)) {
      res.status(404).json(error(config.nodeId, 'CAPABILITY_NOT_FOUND', `Backing capability not found: ${actionId}`)); return;
    }

    const callerGhii = resolveIdentity(req.auth!, config.nodeId);
    // A money price is paid through the checkout, never here: this route moves no money, so an offer
    // with one is refused to another owner rather than handed over for nothing. Every price the offer
    // declares counts, `pricesMoney` too, as the checkout sells it.
    const [price] = moneyPricesOf(offer.priceMoney, offer.pricesMoney);
    if (!isSelf && price) {
      res.status(402).json(error(config.nodeId, 'PAYMENT_REQUIRED',
        `This offer costs ${price.amount / 1_000_000} ${price.currency}. Buy it with a checkout `
        + `(POST /v1/commerce/checkout-sessions with { items: [{ agent: "${providerGaii}", offer_id: "${offerId}" }] }).`));
      return;
    }
    // The pacing amount (ruling decision-morseli-on-tahdistus-ei-hinta-tarjouksen-kaksi-arvoa), charged
    // before the call: part burns, the operator keeps its share, the rest goes to the provider.
    const pacing = isSelf ? 0 : resolvePacingToll(config, normalizeOfferPacing(offer).tollMorsels);
    const charge = await chargePacing({
      config, storage, caller: callerGhii, providerGhii: `${agent.owner}@${config.nodeId}`, amount: pacing,
      label: `offer:${agent.name}:${offerId}`, feePercent: config.marketplaceTransactionFeePercent ?? 5,
    });
    if (!charge) {
      res.status(402).json({ ...error(config.nodeId, 'INSUFFICIENT_MORSELS', insufficientMorselsMessage(config, pacing)), ...paymentChallenge(config) });
      return;
    }

    const jwt = (req.headers.authorization || '').replace('Bearer ', '');
    const mode = (req.query.mode as string) === 'raw' ? 'raw' as const : 'normal' as const;
    const input = req.body?.input ?? {};
    let result: unknown;
    try {
      const { invokeCapability } = await import('../../services/capabilities/invoke.js');
      // This door has a session, so the session answers the scope question, as on the capability door.
      result = await invokeCapability(config, storage, cap, input, callerGhii, jwt, mode,
        undefined, callAuthority(req.auth!));
    } catch (err) {
      await charge.reverse();   // the call failed: the pacing comes back
      const e = err as { statusCode?: number; code?: string; message?: string };
      res.status(e.statusCode || 502).json(error(config.nodeId, e.code || 'OFFER_INVOKE_FAILED', e.message || 'Offer invocation failed')); return;
    }

    // No money moved here. The receipt names the pacing; `charged` stays 0 and is kept for 3.x readers.
    const receipt: Record<string, unknown> = { charged: 0, ...(charge.morsels > 0 ? { pacing: pacingReceipt(charge) } : {}) };
    res.json(success(config.nodeId, { offer: offerId, agent: agent.name, result, receipt }));
  });
}

/**
 * @file src/routes/exchange-agent-work.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description EXCHANGE agent work (TARGET-045 Gap 2), the third kind of thing sold on EXCHANGE beside
 *   data and services: the consumer starts a task under an agent-work contract, the provider delivers
 *   it, and the per-task price is settled on delivery through the same metered settlement as a
 *   synchronous call. exchangeRouter (routes/exchange.ts) registers these routes on its own router.
 * @structure registerExchangeAgentWorkRoutes — POST /v1/exchange/work · POST /v1/exchange/work/:id/deliver ·
 *   GET /v1/exchange/work
 * @usage
 *   registerExchangeAgentWorkRoutes(router, config, storage, notify);
 * @version-history
 *   v1.3.0 — 2026-12-16 — POST /v1/exchange/work/:id/deliver runs services/exchange/work-deliver.ts, which
 *     aimeat_exchange_work_deliver runs too: a delivery settled on a money contract books the provider's
 *     beneficiary split, and the `_revenue` block is taken out of the stored output on every branch. The
 *     route settled without booking and handed the block to the buyer (security review portion 17, C3).
 *   v1.2.2 — 2026-10-25 — Work the A2A door opened and nobody has paid for answers 402 A2A_UNPAID on
 *     delivery and is never metered against a local contract (secaudit2026oct22,
 *     self-asserted-gaii-settled-as-local-consumer).
 *   v1.2.1 — 2026-10-18 — A delivery claims the work (claimWorkForDelivery) before it settles, so two
 *     deliveries at the same moment charge the consumer once; the second is 409 WORK_NOT_OPEN
 *     (wish-rahapolkujen-kilpatilanteet).
 *   v1.2.0 — 2026-10-08 — POST /v1/exchange/work/:id/deliver records how the answer was made, as
 *     aimeat_exchange_work_deliver does: it takes ai_provenance and ai_provenance_id, refuses a
 *     declaration the caller may not make (403 SCOPE_DENIED) before anything settles, stamps the
 *     delivery on both the prepaid and the settled branch, and stores the record id on the work. It
 *     minted nothing before, so an agent delivering over REST left the buyer with no record. Every
 *     work view is services/exchange-work.ts workView, with the record embedded.
 *   v1.1.0 — 2026-09-26 — POST /v1/exchange/work refuses SELF_WORK and SAME_OWNER_WORK (400) when the
 *     consumer and the agent that does the work belong to the same owner, before it reads the
 *     contract: the rule for every endpoint that creates work, from services/work-parties.ts
 *     (secaudit 2026-09, R4 5).
 *   v1.0.0 — 2026-09-26 — Moved out of routes/exchange.ts as it was, to keep that file under the
 *     800-line limit.
 */
import type { Router, Request, Response } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { requireAuth, requireScope } from '../auth/middleware.js';
import { success, error } from '../middleware/envelope.js';
import { resolveIdentity } from '../utils/gaii.js';
import { readEntitlementForCall } from '../services/metered/entitlements.js';
import { getOffering } from '../services/exchange/market.js';
import {
  type AgentWork, newWorkId, putWork, listWorkByConsumer, listWorkByProvider, workView, workViews,
} from '../services/exchange/work.js';
import { deliverWork } from '../services/exchange/work-deliver.js';
import { refuseWorkBetween } from '../services/work/parties.js';
import { parseDeclaredProvenanceInput } from '../services/ai/provenance-input.js';
import { paymentChallenge } from '../commerce/x402.js';

/** Deliver a same-node inbox message about a work event: exchangeRouter's own `notify`. */
export type ExchangeNotify = (senderOwner: string, recipientOwner: string, subject: string, body: string) => Promise<void>;

export function registerExchangeAgentWorkRoutes(router: Router, config: AimeatConfig, storage: Storage, notify: ExchangeNotify): void {
  // ── AGENT WORK (async surface — settled per delivered task, Gap 2) ───────────
  const view = (w: AgentWork) => workView(storage, config, w);

  /**
   * POST /v1/exchange/work — the CONSUMER starts a task under an agent-work contract. Body:
   * `{ offering_id, input, note? }`. Requires an active metered entitlement for the offering's coordinate
   * (contract first). Nothing is charged yet — the per-task price is metered when the provider DELIVERS.
   * The consumer and the agent that does the work belong to different owners.
   */
  router.post('/v1/exchange/work', requireAuth(), requireScope('exchange:write'), async (req: Request, res: Response) => {
    const consumerGaii = resolveIdentity(req.auth!, config.nodeId);
    const owner = req.auth!.owner;
    const b = (req.body ?? {}) as Record<string, unknown>;
    const offeringId = typeof b.offering_id === 'string' ? b.offering_id : '';
    if (!offeringId) return res.status(400).json(error(config.nodeId, 'BAD_REQUEST', 'offering_id is required'));
    const o = await getOffering(storage, offeringId);
    if (!o || o.state !== 'listed' || o.kind !== 'agent-work' || !o.surface || o.surface.kind !== 'agent-work') {
      return res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No such listed agent-work offering'));
    }
    // The provider of agent work is the agent that does it. No work with yourself and none between two
    // principals of one owner: the rule for every endpoint that creates work (services/work/parties.ts).
    const s = o.surface;
    const agentGaii = `${s.agentName}#${o.providerOwner}@${config.nodeId}`;
    const refused = refuseWorkBetween(consumerGaii, agentGaii);
    if (refused) return res.status(400).json(error(config.nodeId, refused.code, refused.message));
    const ent = await readEntitlementForCall(storage, consumerGaii, o.ext, o.action);
    if (!ent || ent.state !== 'active') {
      return res.status(402).json(error(config.nodeId, 'NO_CONTRACT', 'Accept a contract for this agent-work offering before starting a task'));
    }
    const now = new Date().toISOString();
    const work: AgentWork = {
      workId: newWorkId(), offeringId, consumerGaii, consumerOwner: owner,
      providerGhii: o.providerGhii, providerOwner: o.providerOwner,
      agentGaii, taskType: s.taskType,
      ext: o.ext, action: o.action, input: b.input ?? {}, output: null,
      note: typeof b.note === 'string' ? b.note.slice(0, 2000) : '',
      state: 'open', unit: ent.unit, currency: ent.currency, chargedUnits: 0, createdAt: now, deliveredAt: null,
    };
    await putWork(storage, work);
    await notify(owner, o.providerOwner, 'EXCHANGE — new agent work started',
      `${owner} started a "${s.taskType}" task for your agent ${s.agentName} (work ${work.workId}). Deliver it in the EXCHANGE app to get paid.`);
    return res.status(201).json(success(config.nodeId, { work: await view(work) }));
  });

  /**
   * POST /v1/exchange/work/:id/deliver — the PROVIDER delivers a task → settle ON DELIVERY (charge the
   * consumer the per-task price, credit the provider, route the rake, decrement the budget). Body:
   * `{ output, note?, ai_provenance?, ai_provenance_id? }`. A 402/429 (budget/rate) leaves the work
   * open and unpaid, and so does a 403 for a declaration the caller may not make.
   */
  router.post('/v1/exchange/work/:id/deliver', requireAuth(), requireScope('exchange:write'), async (req: Request, res: Response) => {
    const owner = req.auth!.owner;
    const b = (req.body ?? {}) as Record<string, unknown>;
    // How the delivered answer was made: the same declaration aimeat_exchange_work_deliver takes, which
    // a REST body carries unvalidated, so it is validated here.
    const parsedProvenance = parseDeclaredProvenanceInput(b.ai_provenance);
    if (!parsedProvenance.ok) {
      return res.status(400).json(error(config.nodeId, 'INVALID_PROVENANCE',
        'The ai_provenance block does not validate.', undefined, { violations: parsedProvenance.violations }));
    }
    // The delivery aimeat_exchange_work_deliver runs (services/exchange/work-deliver.ts): it books the
    // provider's beneficiaries and strips `_revenue` from what the buyer receives.
    const out = await deliverWork({ storage, config }, {
      workId: typeof req.params.id === 'string' ? req.params.id : '',
      owner, principal: resolveIdentity(req.auth!, config.nodeId), scopes: req.auth!.scopes ?? [],
      output: b.output, note: typeof b.note === 'string' ? b.note : undefined,
      declared: parsedProvenance.declared, declaredId: typeof b.ai_provenance_id === 'string' ? b.ai_provenance_id : undefined,
      pipeline: 'rest.exchange_work_deliver',
    });
    if (!out.ok) {
      const body = error(config.nodeId, out.code, out.message);
      return res.status(out.status).json(out.challenge && out.status === 402 ? { ...body, ...paymentChallenge(config) } : body);
    }
    // A buyer from another node has nobody on this node to tell: it reads the result at the A2A endpoint.
    if (out.settledLocally) {
      await notify(owner, out.work.consumerOwner, 'EXCHANGE — your agent work was delivered',
        `Your "${out.work.taskType}" task (work ${out.work.workId}) was delivered by ${owner} and charged to your contract. See it in the EXCHANGE app.`);
    }
    return res.json(success(config.nodeId, { work: await view(out.work) }));
  });

  /** GET /v1/exchange/work?role=consumer|provider — the caller-owner's agent-work items (default: consumer). */
  router.get('/v1/exchange/work', requireAuth(), requireScope('exchange:read'), async (req: Request, res: Response) => {
    const owner = req.auth!.owner;
    const role = req.query.role === 'provider' ? 'provider' : 'consumer';
    const items = role === 'provider' ? await listWorkByProvider(storage, owner) : await listWorkByConsumer(storage, owner);
    return res.json(success(config.nodeId, { work: await workViews(storage, config, items), count: items.length, role }));
  });
}

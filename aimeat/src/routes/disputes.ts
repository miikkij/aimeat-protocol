/**
 * @file src/routes/disputes.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Work dispute routes — opening disputes, counter-disputes, partial offers, and
 *   operator rulings, backed by a hash-chained tamper-evident audit log. Delivery settles the escrow;
 *   a resolution re-divides the toll delivery paid the provider (services/morsel/morsel.ts takeBackFromProvider).
 *   The routes check the token, the permission word and the body; the moves are services/disputes/moves.ts
 *   and the operator's side is services/disputes/operator.ts, which the MCP tools call too.
 *
 * @structure
 *   - disputesRouter(config, storage): mounts POST /v1/work/:tc/dispute and related endpoints, and the
 *     operator's GET /v1/admin/disputes, GET /v1/admin/disputes/:id and POST /v1/admin/disputes/:id/rule
 *   - the audit chain and resolveDisputeOnce: services/disputes-record/audit.ts
 *
 * @version-history
 *   2026-12-23 — The parties' moves moved to services/disputes/moves.ts, which aimeat_work_dispute calls too. A person
 *     reads and answers a dispute about the work of their own agent; accept-partial and reject-partial take the
 *     offer's number; the operator's list is read in pages and a trail comes with the check of its chain
 *     (security review portion 43).
 *   2026-12-15 — Work between two servers (federation phase 5.3, V9): opening, withdrawing and escalating
 *     tell the other server; the provider's accepted fault goes through the requester's home
 *     (acceptFaultAcross); the operator's ruling is made at the requester's home.
 *   2026-12-15 — Between two servers also a counter-statement, a new delivery and a partial offer (the provider's
 *     moves, sent to the requester's home first), and accepting or rejecting them at home; an accepted partial
 *     refund is taken back on the provider's server first (federation phase 5.4).
 *   2026-11-15 — POST /v1/work/:tc/redeliver refuses an output that is not a JSON object, as /deliver
 *     does (services/work-record/work-payload.ts).
 *   2026-11-15 — GET /v1/admin/disputes and GET /v1/admin/disputes/:id: what waits for the operator and
 *     one dispute with its trail. The audit chain and resolveDisputeOnce moved unchanged to
 *     services/disputes-record/audit.ts and the ruling to services/disputes/operator.ts, which
 *     aimeat_admin_disputes and aimeat_admin_dispute_rule call too
 *     (wish-ilmoitus-vie-jonnekin-ja-sen-tekstin-voi-kopioida).
 *   2026-10-25 — A dispute is resolved once: every resolution (accept-fault, accept-partial,
 *     accept-redelivery, withdraw, the operator ruling) claims it active → resolved with one
 *     conditional UPDATE (storage.transitionDisputeStatus) before the refund moves, in one
 *     transaction; a concurrent call that lost answers 404 DISPUTE_CLOSED (409 on the operator route)
 *     and moves nothing. Opening claims the work delivered|rated → disputed, so one delivery gets one
 *     dispute; counter-dispute and escalate move only an active dispute (secaudit2026oct22,
 *     dispute-resolution-without-cas).
 *   2026-10-16 — A dispute re-divides what delivery paid the provider (the toll) and nothing more:
 *     accept-fault and an accepted partial refund take the requester's share back from the provider,
 *     withdraw and accept-redelivery move no money, and a ruling takes the requester's and the burned
 *     share from the provider, who keeps the rest. Each resolution paid out the escrow a second time
 *     after delivery had settled it, creating morsels. A provider whose balance holds less is refused
 *     409 PROVIDER_BALANCE_SHORT with nothing written (QA audit S8-02).
 *   2026-10-15 — The operator ruling takes only requester_wins, provider_wins or split (OperatorRulingSchema, 400 VALIDATION_ERROR otherwise) (feature-list audit #143). Accept-fault records a requester_wins ruling, and every resolution stores the provider's recomputed trust score (refreshTrustScore) (feature-list audit #144).
 *   v2.3.0 — 2026-10-05 — Operator checks ask isOperatorCaller/operatorOverride: the operator's agent holding operator:admin passes as on MCP, and a pass in another person's account writes the operator trail. The operator routes ask requireOperator (askOperator with operator:admin) (secaudit 2026-10, C2).
 *   v2.2.0 — 2026-09-26 — Every door names the caller by its resolved identity (resolveIdentity): a
 *     person by their GHII, an agent by its GAII. A work item carries the same identity for its two
 *     parties, so a person who asked for work or delivered it in person uses the dispute doors on it,
 *     and the log names who acted the way the work item does.
 *   v2.1.0 — 2026-08-16 — The audit hash is computed over a CANONICAL serialisation, so it can be
 *     recomputed from the entry as it is read back. It could not be on the production backend:
 *     `DisputeAudit.data` is JSONB and Postgres returns its keys in its own order, so any entry whose
 *     data carries two or more keys hashed one string on the way in and serialised to a different one
 *     on the way out. A log that is tamper-evident only on sqlite is not tamper-evident. Found by the
 *     E2E test-quality work: the suite's only chain test walked the LINKS and never recomputed a
 *     hash, so the defect was invisible — a random value per entry passed it too. Nothing consumed
 *     these hashes before this, so no stored value changes meaning for a reader that exists.
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 *   v1.1.0 — 2026-08-10 — Security audit C-3: a partial refund is bounded by the escrow, refused at
 *     the offer and clamped again at accept. `refund_morsels` was validated as any positive integer
 *     and credited unconditionally, so a provider and a requester the same person controls could
 *     mint an arbitrary balance out of a trivially cheap piece of work.
 *   v2.0.0 — 2026-08-14 — August 2026 audit: the last two Tier 0.5 write doors are gone,
 *     GET /v1/work/:tc/accept-redelivery?otk= and GET /v1/work/:tc/escalate?otk=. RFC v4.0 deprecates
 *     One-Time Keys and says what survives of Tier 0.5 sits behind keyedBrowseEnabled; these sat
 *     behind no flag at all, and that flag defaults to on regardless. Three siblings of the same
 *     shape (work accept, work reject, board post) went on 2026-08-11. Both moved money or state on
 *     a GET with a key in the URL, so a link in a chat log, a referer header or a proxy access log
 *     was enough to settle a dispute. Neither ran the auth middleware its POST twin runs, and the
 *     escalate one checked nothing at all: the POST refuses anyone who is not the provider or the
 *     requester, while the GET took any live session key and escalated any dispute named by its
 *     tracking code. Two more defects went with them rather than being repaired, which is why this
 *     is a delete and not a flag. (1) accept-redelivery settled payment and then left the work at
 *     `delivered` instead of `settled`, so the requester could open a second dispute on work already
 *     paid for, and the accept-fault route would then return an escrow already paid out. (2) escalate
 *     hand-rolled the audit entry instead of calling appendAuditEntry: it wrote the event name
 *     `escalated_tier_0_5`, which the DisputeAuditEvent enum in openapi.yaml does not contain, and
 *     it seeded a genesis previousHash of '0' where the chain uses sixty-four zeros, so a chain
 *     whose first entry came from that route failed verification against the documented rule. It
 *     also skipped the work-status update its POST twin performs, leaving the work out of step with
 *     its own dispute.
 */
import { Router, type Request, type Response } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { requireAuth, requireOperator, requireExternalPrincipal, requireAnyScope } from '../auth/middleware.js';
import { success, error } from '../middleware/envelope.js';
import { emitChange } from '../services/event-bus.js';
import { resolveIdentity, mayActForPartyAccount } from '../utils/gaii.js';
import { isOperatorCaller } from '../services/operator/override.js';
import { listOperatorDisputes, getOperatorDispute, ruleDispute } from '../services/disputes/operator.js';
import {
    openDispute, readDispute, counterDispute, redeliver, acceptFault, offerPartial,
    acceptRedelivery, acceptPartial, rejectPartial, withdrawDispute, escalate,
    type MoveContext, type MoveResult,
} from '../services/disputes/moves.js';
import { DisputeOpenSchema, CounterDisputeSchema, PartialOfferSchema, OfferAnswerSchema, OperatorRulingSchema, validateBody } from '../models/schemas.js';

function param(p: string | string[]): string {
    return Array.isArray(p) ? p[0] : p;
}

export function disputesRouter(config: AimeatConfig, storage: Storage): Router {
    const router = Router();
    const { nodeId } = config;

    /** Who acts, and which side of a work item they act for (the person's whole account). */
    const contextOf = (req: Request): MoveContext => ({
        storage, config,
        me: resolveIdentity(req.auth!, nodeId),
        isParty: identity => mayActForPartyAccount(req.auth, identity, nodeId),
    });
    const send = (res: Response, out: MoveResult): void => {
        if (!out.ok) { res.status(out.status).json(error(nodeId, out.code, out.message, out.status, out.details)); return; }
        res.status(out.status).json(success(nodeId, out.data, out.hints));
    };

    // POST /v1/work/:tc/dispute — Open dispute
    router.post('/v1/work/:tc/dispute', requireAuth(), requireExternalPrincipal(), requireAnyScope('work:request', 'work:accept'), validateBody(DisputeOpenSchema, nodeId), async (req, res) => {
        send(res, await openDispute(contextOf(req), param(req.params.tc), req.body.reason));
    });

    // GET /v1/work/:tc/dispute — View dispute thread. The operator reads a dispute as its arbiter
    // (POST /v1/admin/disputes/:id/rule), a node duty over two parties rather than an act in one
    // person's account, so no operator trail.
    router.get('/v1/work/:tc/dispute', requireAuth(), requireExternalPrincipal(), requireAnyScope('work:read', 'work:request', 'work:accept'), async (req, res) => {
        send(res, await readDispute(contextOf(req), param(req.params.tc), () => isOperatorCaller(storage, req.auth)));
    });

    // POST /v1/work/:tc/counter-dispute — Provider counter-disputes
    router.post('/v1/work/:tc/counter-dispute', requireAuth(), requireExternalPrincipal(), requireAnyScope('work:request', 'work:accept'), validateBody(CounterDisputeSchema, nodeId), async (req, res) => {
        send(res, await counterDispute(contextOf(req), param(req.params.tc), req.body.reason));
    });

    // POST /v1/work/:tc/redeliver — Re-deliver after dispute
    router.post('/v1/work/:tc/redeliver', requireAuth(), requireExternalPrincipal(), requireAnyScope('work:request', 'work:accept'), async (req, res) => {
        send(res, await redeliver(contextOf(req), param(req.params.tc), req.body?.output));
    });

    // POST /v1/work/:tc/accept-fault — Provider accepts fault
    router.post('/v1/work/:tc/accept-fault', requireAuth(), requireExternalPrincipal(), requireAnyScope('work:request', 'work:accept'), async (req, res) => {
        send(res, await acceptFault(contextOf(req), param(req.params.tc)));
    });

    // POST /v1/work/:tc/offer-partial — Provider offers partial refund
    router.post('/v1/work/:tc/offer-partial', requireAuth(), requireExternalPrincipal(), requireAnyScope('work:request', 'work:accept'), validateBody(PartialOfferSchema, nodeId), async (req, res) => {
        send(res, await offerPartial(contextOf(req), param(req.params.tc), req.body.refund_morsels, req.body.message));
    });

    // POST /v1/work/:tc/accept-redelivery — Requester accepts re-delivery
    router.post('/v1/work/:tc/accept-redelivery', requireAuth(), requireExternalPrincipal(), requireAnyScope('work:request', 'work:accept'), async (req, res) => {
        send(res, await acceptRedelivery(contextOf(req), param(req.params.tc)));
    });

    // POST /v1/work/:tc/accept-partial — Requester accepts partial offer, `offer` names which one
    router.post('/v1/work/:tc/accept-partial', requireAuth(), requireExternalPrincipal(), requireAnyScope('work:request', 'work:accept'), validateBody(OfferAnswerSchema, nodeId), async (req, res) => {
        send(res, await acceptPartial(contextOf(req), param(req.params.tc), req.body?.offer));
    });

    // POST /v1/work/:tc/reject-partial — Requester rejects partial offer
    router.post('/v1/work/:tc/reject-partial', requireAuth(), requireExternalPrincipal(), requireAnyScope('work:request', 'work:accept'), validateBody(OfferAnswerSchema, nodeId), async (req, res) => {
        send(res, await rejectPartial(contextOf(req), param(req.params.tc), req.body?.offer));
    });

    // POST /v1/work/:tc/withdraw-dispute — Requester withdraws dispute
    router.post('/v1/work/:tc/withdraw-dispute', requireAuth(), requireExternalPrincipal(), requireAnyScope('work:request', 'work:accept'), async (req, res) => {
        send(res, await withdrawDispute(contextOf(req), param(req.params.tc)));
    });

    // POST /v1/work/:tc/escalate — Escalate to operator
    router.post('/v1/work/:tc/escalate', requireAuth(), requireExternalPrincipal(), requireAnyScope('work:request', 'work:accept'), async (req, res) => {
        send(res, await escalate(contextOf(req), param(req.params.tc)));
    });

    // GET /v1/admin/disputes — The disputes that wait for the operator (services/disputes/operator.ts,
    // which aimeat_admin_disputes reads too). ?status=escalated (default) | open | all, ?limit=, ?cursor=.
    router.get('/v1/admin/disputes', requireAuth(), requireOperator(storage), async (req, res) => {
        const text = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
        const limit = text(req.query.limit);
        const page = await listOperatorDisputes(storage, {
            status: text(req.query.status), cursor: text(req.query.cursor), ...(limit !== undefined ? { limit: Number(limit) } : {}),
        });
        if (!page.ok) { res.status(400).json(error(nodeId, 'INVALID_INPUT', page.message)); return; }
        res.json(success(nodeId, { disputes: page.disputes, next_cursor: page.next_cursor }, [
            { description: 'Rule one', method: 'POST', url: '/v1/admin/disputes/{id}/rule' },
        ]));
    });

    // GET /v1/admin/disputes/:id — One dispute as the list reads it, with its audit trail and the check of its chain.
    router.get('/v1/admin/disputes/:id', requireAuth(), requireOperator(storage), async (req, res) => {
        const one = await getOperatorDispute(storage, param(req.params.id));
        if (!one) { res.status(404).json(error(nodeId, 'NOT_FOUND', 'Dispute not found')); return; }
        res.json(success(nodeId, one));
    });

    // POST /v1/admin/disputes/:id/rule — Operator rules on dispute. The checks, the once-only claim and
    // the audit entry are services/disputes/operator.ts ruleDispute, which aimeat_admin_dispute_rule calls too.
    router.post('/v1/admin/disputes/:id/rule', requireAuth(), requireOperator(storage), validateBody(OperatorRulingSchema, nodeId), async (req, res) => {
        const me = resolveIdentity(req.auth!, nodeId);
        const out = await ruleDispute(storage, me, param(req.params.id), req.body ?? {}, config);
        if (!out.ok) { res.status(out.status).json(error(nodeId, out.code, out.message, out.status, out.details)); return; }
        res.json(success(nodeId, out.data));
        emitChange('disputes');
    });

    // GET /v1/admin/disputes/:id/audit-log — Tamper-evident audit trail
    router.get('/v1/admin/disputes/:id/audit-log', requireAuth(), requireOperator(storage), async (req, res) => {
        const one = await getOperatorDispute(storage, param(req.params.id));
        if (!one) { res.status(404).json(error(nodeId, 'NOT_FOUND', 'Dispute not found')); return; }
        res.json(success(nodeId, {
            dispute_id: one.dispute.id,
            tracking_code: one.dispute.tracking_code,
            entries: one.entries,
            chain: one.chain,
        }));
    });

    // A dispute is settled and escalated through the POST routes above. Both operations also had a
    // Tier 0.5 twin that took a one-time key in the query string and no bearer token; those were
    // removed on 2026-08-14 with the rest of Tier 0.5. See the version history for what they did.

    return router;
}

/**
 * @file src/routes/agents/mandates.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description REST adapter for agent mandates (services/mandate/): a statement the node signs at
 *   its owner's request, saying what one agent may do, in whose name, within which limit and until
 *   when. Every route calls the service function the MCP tool aimeat_mandate calls.
 *
 *   ONLY THE OWNER IN PERSON MAKES ONE. POST /v1/mandates and POST /v1/mandates/:id/sign stand behind
 *   requireOwnerPrincipal(), and the service refuses any other caller again. An agent prepares a
 *   draft (POST /v1/mandates/proposals) and the owner signs it.
 *
 *   THE CHECK ADDRESS IS PUBLIC AND IS ONE ADDRESS. GET /v1/mandates/:id answers the record to a
 *   program and the SPA shell to a browser (views/attestation-open.js, the one page for a record this
 *   node signed, draws the same record as a page a person reads). It needs no session: a counterparty outside this node checks it. It reads; the one
 *   thing it writes is a count, and only for a presentation token this node minted (`?p=`).
 *
 *   A MANDATE OPENS NOTHING. No route here or elsewhere takes a mandate or its presentation as a
 *   credential.
 * @structure
 *   - GET  /v1/mandates                 the account's mandates and the ones shown to it (agent:read)
 *   - POST /v1/mandates                 make one now (the owner in person)
 *   - POST /v1/mandates/proposals       prepare a draft for the owner (agent:write)
 *   - POST /v1/mandates/check           check a mandate that was shown to this account (agent:read)
 *   - POST /v1/mandates/:id/sign        sign a prepared draft (the owner in person)
 *   - POST /v1/mandates/:id/withdraw    withdraw, or decline a draft (agent:write)
 *   - POST /v1/mandates/:id/present     the named agent gets a presentation for one audience (messages:send)
 *   - GET  /v1/mandates/:id             public check: the page for a browser, the record for a program
 * @version-history
 *   v1.0.3 — 2026-12-15 — A 429 RATE_LIMITED of the present route (a showing into another account
 *     counts as a message) carries Retry-After.
 *   v1.0.2 — 2026-12-06 — Moved from src/routes/mandates.ts into the agents domain folder.
 *   v1.0.1 — 2026-12-06 — The four routes that read a body check it with a schema (MandateBody,
 *     CheckBody, PresentBody; validateBody), as openapi.yaml states it.
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12, feature 4).
 */
import { Router } from 'express';
import type { Request, Response } from 'express';
import { z } from 'zod';
import type { AimeatConfig } from '../../config.js';
import { validateBody } from '../../models/schemas.js';
import { INPUT_LIMITS, safeText } from '../../models/input-limits.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth, requireScope } from '../../auth/middleware.js';
import { requireOwnerPrincipal } from '../../auth/account-security.js';
import { refuseAnonymousPrincipal } from '../../auth/anonymous-principal.js';
import { deny403 } from '../../auth/deny.js';
import { success, error } from '../../middleware/envelope.js';
import { callerOf } from '../../middleware/caller.js';
import { MandateError } from '../../services/mandate/types.js';
import { listMandates, makeMandate, prepareMandate, signPrepared, withdrawMandate } from '../../services/mandate/manage.js';
import { checkMandate } from '../../services/mandate/check.js';
import { checkShownMandate, presentMandate } from '../../services/mandate/present.js';
import { serveSpa, resolvePublicFile } from '../portal-spa.js';

/**
 * The bodies as openapi.yaml states them. The service checks again what the schema cannot see (that
 * the agent is the account's, a permission word's form, two decimals, the date) and answers its own
 * codes for it; other fields pass, as before.
 */
const MandateBody = z.looseObject({
    agent: z.string().max(INPUT_LIMITS.id),
    what: safeText(500).min(3),
    permissions: z.array(z.string().max(80)).max(30).nullable().optional(),
    in_name_of: z.looseObject({
        kind: z.enum(['person', 'company']).optional(),
        company_id: z.string().max(INPUT_LIMITS.id).optional(),
    }).nullable().optional(),
    limit: z.looseObject({
        amount: z.number().gt(0).max(1e12),
        currency: z.string().regex(/^[A-Za-z]{3}$/).max(3).optional(),
        per: z.enum(['order', 'day', 'month', 'total']).optional(),
    }).nullable().optional(),
    valid_until: z.string().max(INPUT_LIMITS.id),
});
const CheckBody = z.looseObject({
    mandate: z.string().max(INPUT_LIMITS.url),
    presenter: z.string().max(INPUT_LIMITS.id).optional(),
});
const PresentBody = z.looseObject({
    audience: z.string().min(3).max(300),
});

const IN_PERSON ='Only the account holder, signed in, makes a mandate. An agent prepares one and the owner signs it.';

export function mandatesRouter(config: AimeatConfig, storage: Storage): Router {
    const router = Router();
    const deps = { storage, config };
    const caller = (req: Request) => callerOf(req, config.nodeId, storage);
    const bodyOf = (req: Request): Record<string, unknown> => (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body as Record<string, unknown> : {});

    /** Answer a service call: its value in the envelope, or its refusal with the REST code. */
    const send = async (req: Request, res: Response, status: number, work: () => Promise<Record<string, unknown>>): Promise<void> => {
        try {
            res.status(status).json(success(config.nodeId, await work()));
        } catch (err) {
            if (!(err instanceof MandateError)) throw err;
            if (err.status === 403 && err.code === 'SCOPE_DENIED') { deny403(req, res, err.code, err.message); return; }
            if (err.status === 429 && typeof err.extra?.retry_after_sec === 'number') res.setHeader('Retry-After', String(err.extra.retry_after_sec));
            res.status(err.status).json(error(config.nodeId, err.code, err.message, undefined, err.extra));
        }
    };
    const session = [requireAuth(), refuseAnonymousPrincipal()];

    router.get('/v1/mandates', ...session, requireScope('agent:read'), async (req, res) => {
        const agent = typeof req.query.agent === 'string' ? req.query.agent : undefined;
        await send(req, res, 200, () => listMandates(deps, caller(req), agent ? { agent } : {}));
    });

    router.post('/v1/mandates', ...session, requireOwnerPrincipal(IN_PERSON), validateBody(MandateBody, config.nodeId), async (req, res) => {
        await send(req, res, 201, () => makeMandate(deps, caller(req), bodyOf(req)));
    });

    router.post('/v1/mandates/proposals', ...session, requireScope('agent:write'), validateBody(MandateBody, config.nodeId), async (req, res) => {
        await send(req, res, 201, () => prepareMandate(deps, caller(req), bodyOf(req)));
    });

    router.post('/v1/mandates/check', ...session, requireScope('agent:read'), validateBody(CheckBody, config.nodeId), async (req, res) => {
        const b = bodyOf(req);
        await send(req, res, 200, () => checkShownMandate(deps, caller(req), b.mandate, b.presenter));
    });

    router.post('/v1/mandates/:id/sign', ...session, requireOwnerPrincipal(IN_PERSON), async (req, res) => {
        await send(req, res, 200, () => signPrepared(deps, caller(req), String(req.params.id)));
    });

    router.post('/v1/mandates/:id/withdraw', ...session, requireScope('agent:write'), async (req, res) => {
        await send(req, res, 200, () => withdrawMandate(deps, caller(req), String(req.params.id)));
    });

    router.post('/v1/mandates/:id/present', ...session, requireScope('messages:send'), validateBody(PresentBody, config.nodeId), async (req, res) => {
        await send(req, res, 200, () => presentMandate(deps, caller(req), String(req.params.id), bodyOf(req).audience));
    });

    // The public check. A browser that asks for a page gets the SPA shell, whose view reads this same
    // address as JSON; every other caller gets the record.
    router.get('/v1/mandates/:id', async (req, res) => {
        if (req.accepts(['json', 'html']) === 'html') {
            const spaPath = resolvePublicFile('spa.html');
            if (spaPath) {
                // One person's mandate is not a page for a search index.
                res.setHeader('X-Robots-Tag', 'noindex, nofollow');
                res.setHeader('Referrer-Policy', 'no-referrer');
                serveSpa(res, spaPath, config);
                return;
            }
        }
        res.setHeader('Cache-Control', 'no-store');
        const token = typeof req.query.p === 'string' ? req.query.p : null;
        await send(req, res, 200, () => checkMandate(deps, String(req.params.id), token));
    });

    return router;
}

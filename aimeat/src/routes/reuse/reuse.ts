/**
 * @file src/routes/reuse/reuse.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The HTTP endpoints of content reuse: search material in every place at once, take it into
 *   use with a receipt, read who used what, ask for what is missing, share works, and the permission a
 *   person gives their agents. The work is services/reuse/service.ts, which aimeat_reuse calls too; this
 *   file reads the request and renders the answer.
 * @structure
 *   - GET    /v1/reuse/find       search (a signed-in account)
 *   - GET    /v1/reuse/material   what one item holds, before it is taken (storage:read)
 *   - DELETE /v1/reuse/uses/:receipt   remove the receipt of a free material not used after all (memory:write)
 *   - POST   /v1/reuse/uses/:receipt/update   fetch the newest version (memory:write; into a project also storage:write, organism:write)
 *   - PATCH  /v1/reuse/uses/:receipt   whether its projects fetch new versions by themselves (the same words)
 *   - POST   /v1/reuse/uses       take one item into use (memory:write)
 *   - GET    /v1/reuse/uses       the account's receipts and credit lines (memory:read)
 *   - GET    /v1/reuse/users      who uses the account's own material (storage:read)
 *   - POST   /v1/reuse/wants      ask for material nobody offers (exchange:write)
 *   - GET, POST /v1/reuse/watches, DELETE /v1/reuse/watches/:id   saved searches (memory:read, memory:write)
 *   - GET    /v1/reuse/files/:token[/:file]   a file of a shared folder, by its address (./files.ts)
 *   - POST   /v1/reuse/share      publish or change a collection of works (storage:write, memory:write)
 *   - GET    /v1/reuse/rule       the permission for the account's agents (memory:read)
 *   - PUT    /v1/reuse/rule       give or change it (the person, signed in)
 *   - DELETE /v1/reuse/rule       take it back (the person, signed in)
 *   - POST   /v1/reuse/rule/ask   an agent asks for it (memory:read, memory:write)
 * @usage app.use(reuseRouter(config, storage))
 * @version-history
 *   v1.4.0 — 2026-12-24 — A new version of material in use.
 *   v1.3.0 — 2026-12-24 — Saved searches; `maker` in the search; `file` when one file of a folder is taken.
 *   v1.2.0 — 2026-12-24 — GET /v1/reuse/material and DELETE /v1/reuse/uses/:receipt.
 *   v1.1.0 — 2026-12-24 — POST /v1/reuse/imports.
 *   v1.0.0 — 2026-12-24 — Initial (content reuse).
 */
import { Router } from 'express';
import type { Request, Response } from 'express';
import { refuseAnonymousPrincipal } from '../../auth/anonymous-principal.js';
import { deny403 } from '../../auth/deny.js';
import { requireAuth, requireOwnerPrincipal, requireScope } from '../../auth/middleware.js';
import type { AimeatConfig } from '../../config.js';
import { callerOf } from '../../middleware/caller.js';
import { error, success } from '../../middleware/envelope.js';
import {
    ReuseAutoBodySchema, ReuseCountrySchema, ReuseImportBodySchema, ReuseRuleAskBodySchema, ReuseRuleBodySchema, ReuseShareBodySchema, ReuseTakeBodySchema, ReuseUpdateBodySchema, ReuseWantBodySchema, ReuseWatchBodySchema,
} from '../../models/reuse-schemas.js';
import { validateBody } from '../../models/schemas.js';
import { readUses, unknownUsesText } from '../../services/datapackage/reuse-terms.js';
import type { ReuseResult } from '../../services/reuse/contract.js';
import {
    reuseFind, reuseImport, reuseLook, reuseRuleAsk, reuseRuleClear, reuseRuleRead, reuseRuleSet, reuseShare, reuseTake, reuseUntake, reuseUpdate, reuseUsers, reuseUnwatch, reuseUses, reuseWant, reuseWatch, reuseWatches,
    type RuleInput,
} from '../../services/reuse/service.js';
import type { ImportInput } from '../../services/reuse/import.js';
import type { WatchInput } from '../../services/reuse/watches.js';
import { reuseFilesRouter } from './files.js';
import type { ShareInput } from '../../services/reuse/share.js';
import type { TakeInput } from '../../services/reuse/take.js';
import type { Storage } from '../../storage/interface.js';

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
const num = (v: unknown): number | undefined => { const n = Number(str(v)); return Number.isFinite(n) && n > 0 ? n : undefined; };

const yes = (v: unknown): boolean => str(v) === '1' || str(v) === 'true';

export function reuseRouter(config: AimeatConfig, storage: Storage): Router {
    const router = Router();
    const deps = { storage, config };
    const who = (req: Request) => callerOf(req, config.nodeId, storage);
    const render = (req: Request, res: Response, out: ReuseResult<unknown>, okStatus = 200, links: Array<{ description: string; method: string; url: string }> = []) => {
        if (out.ok) { res.status(okStatus).json(success(config.nodeId, out.data as Record<string, unknown>, links)); return; }
        if (out.code === 'SCOPE_DENIED') { deny403(req, res, out.code, out.message); return; }
        res.status(out.status).json(error(config.nodeId, out.code, out.message, undefined, out.details));
    };

    router.get('/v1/reuse/find', requireAuth(), refuseAnonymousPrincipal(), async (req, res) => {
        const { uses, unknown } = readUses(req.query.uses);
        if (unknown.length) { res.status(400).json(error(config.nodeId, 'INVALID_INPUT', unknownUsesText(unknown))); return; }
        const country = req.query.country === undefined ? undefined : ReuseCountrySchema.safeParse(req.query.country);
        if (country && !country.success) { res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'country is two letters, e.g. fi.')); return; }
        const where = str(req.query.where)?.split(',').map(w => w.trim()).filter(Boolean);
        render(req, res, await reuseFind(deps, who(req), {
            q: str(req.query.q), uses, free: yes(req.query.free), importable: yes(req.query.importable), country: country?.data, where, limit: num(req.query.limit), maker: str(req.query.maker),
        }), 200, [{ description: 'Take an item into use', method: 'POST', url: '/v1/reuse/uses' }]);
    });

    router.get('/v1/reuse/material', requireAuth(), refuseAnonymousPrincipal(), requireScope('storage:read'), async (req, res) => {
        const id = str(req.query.id);
        if (!id) { res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'id is the id of an item a search found.')); return; }
        render(req, res, await reuseLook(deps, who(req), { id, file: str(req.query.file), sheet: str(req.query.sheet), q: str(req.query.q), from: num(req.query.from) }), 200,
            [{ description: 'Bring it into a workspace', method: 'POST', url: '/v1/reuse/imports' }]);
    });

    router.delete('/v1/reuse/uses/:receipt', requireAuth(), refuseAnonymousPrincipal(), requireScope('memory:write'), async (req, res) => {
        render(req, res, await reuseUntake(deps, who(req), { receipt: req.params.receipt as string }));
    });

    const asApp = (req: Request) => (req.auth!.roles.includes('app') ? { app: req.auth!.app, appGrant: req.auth!.app_grant } : {});

    router.post('/v1/reuse/uses/:receipt/update', requireAuth(), refuseAnonymousPrincipal(), requireScope('memory:write'), validateBody(ReuseUpdateBodySchema, config.nodeId), async (req, res) => {
        const { accept_licence } = req.body as { accept_licence?: string };
        render(req, res, await reuseUpdate(deps, who(req), { receipt: req.params.receipt as string, accept_licence }, asApp(req)));
    });

    router.patch('/v1/reuse/uses/:receipt', requireAuth(), refuseAnonymousPrincipal(), requireScope('memory:write'), validateBody(ReuseAutoBodySchema, config.nodeId), async (req, res) => {
        render(req, res, await reuseUpdate(deps, who(req), { receipt: req.params.receipt as string, auto: (req.body as { auto: boolean }).auto }, asApp(req)));
    });

    router.post('/v1/reuse/uses', requireAuth(), refuseAnonymousPrincipal(), requireScope('memory:write'), validateBody(ReuseTakeBodySchema, config.nodeId), async (req, res) => {
        const { id, file, purpose, work, uses, name_visible, accept_price: price, accept_currency: currency } = req.body as TakeInput & { accept_price?: number; accept_currency?: string };
        const out = await reuseTake(deps, who(req), { id, file, purpose, work, uses, name_visible, stated: { price, currency } });
        render(req, res, out, out.ok && out.data.first ? 201 : 200, [{ description: 'Your receipts and credit lines', method: 'GET', url: '/v1/reuse/uses' }]);
    });

    router.post('/v1/reuse/imports', requireAuth(), refuseAnonymousPrincipal(), requireScope('storage:write', 'memory:write', 'organism:write'), validateBody(ReuseImportBodySchema, config.nodeId), async (req, res) => {
        const out = await reuseImport(deps, who(req), req.body as ImportInput, asApp(req));
        render(req, res, out, 201, [{ description: 'Your receipts and credit lines', method: 'GET', url: '/v1/reuse/uses' }]);
    });

    router.get('/v1/reuse/uses', requireAuth(), refuseAnonymousPrincipal(), requireScope('memory:read'), async (req, res) => {
        render(req, res, await reuseUses(deps, who(req), { work: str(req.query.work), limit: num(req.query.limit) }));
    });

    router.get('/v1/reuse/users', requireAuth(), refuseAnonymousPrincipal(), requireScope('storage:read'), async (req, res) => {
        render(req, res, await reuseUsers(deps, who(req), { material: str(req.query.material), limit: num(req.query.limit) }));
    });

    router.post('/v1/reuse/wants', requireAuth(), refuseAnonymousPrincipal(), requireScope('exchange:write'), validateBody(ReuseWantBodySchema, config.nodeId), async (req, res) => {
        render(req, res, await reuseWant(deps, who(req), req.body as Parameters<typeof reuseWant>[2]), 201);
    });

    router.get('/v1/reuse/watches', requireAuth(), refuseAnonymousPrincipal(), requireScope('memory:read'), async (req, res) => {
        render(req, res, await reuseWatches(deps, who(req)));
    });

    router.post('/v1/reuse/watches', requireAuth(), refuseAnonymousPrincipal(), requireScope('memory:write'), validateBody(ReuseWatchBodySchema, config.nodeId), async (req, res) => {
        render(req, res, await reuseWatch(deps, who(req), req.body as WatchInput), 201);
    });

    router.delete('/v1/reuse/watches/:id', requireAuth(), refuseAnonymousPrincipal(), requireScope('memory:write'), async (req, res) => {
        render(req, res, await reuseUnwatch(deps, who(req), { watch: req.params.id as string }));
    });

    router.post('/v1/reuse/share', requireAuth(), refuseAnonymousPrincipal(), requireScope('storage:write', 'memory:write'), validateBody(ReuseShareBodySchema, config.nodeId), async (req, res) => {
        const app = req.auth!.roles.includes('app') ? req.auth!.app : undefined;
        const out = await reuseShare(deps, who(req), req.body as ShareInput, app);
        render(req, res, out, out.ok && out.data.publish_request ? 202 : out.ok && !out.data.unchanged ? 201 : 200);
    });

    router.get('/v1/reuse/rule', requireAuth(), refuseAnonymousPrincipal(), requireScope('memory:read'), async (req, res) => {
        render(req, res, await reuseRuleRead(deps, who(req)));
    });

    // The person's own act: an agent or an app that could widen its permission would have none.
    router.put('/v1/reuse/rule', requireAuth(), refuseAnonymousPrincipal(), requireOwnerPrincipal(), validateBody(ReuseRuleBodySchema, config.nodeId), async (req, res) => {
        render(req, res, await reuseRuleSet(deps, who(req), req.body as RuleInput));
    });

    router.delete('/v1/reuse/rule', requireAuth(), refuseAnonymousPrincipal(), requireOwnerPrincipal(), async (req, res) => {
        render(req, res, await reuseRuleClear(deps, who(req)));
    });

    router.post('/v1/reuse/rule/ask', requireAuth(), refuseAnonymousPrincipal(), requireScope('memory:read', 'memory:write'), validateBody(ReuseRuleAskBodySchema, config.nodeId), async (req, res) => {
        render(req, res, await reuseRuleAsk(deps, who(req), req.body as RuleInput & { why: string }), 202);
    });

    router.use(reuseFilesRouter(config, storage));

    return router;
}

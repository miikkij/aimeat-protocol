/**
 * @file src/routes/cultivar/cultivar.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The REST routes of Cultivar, the registry of parts harvested from apps that settled
 *   in real use. Every route hands the caller object to one function of services/cultivar/ and
 *   returns its answer; the node MCP tools (mcp/cultivar.ts) call the same functions, and the
 *   connector and the CLI call these routes.
 *
 *   NO ROUTE HERE SERVES A PART AS A SCRIPT. A version leaves the node as text inside a JSON
 *   answer, to be copied into an app's source. A route that answered a part with a script content
 *   type would let an app load it from this address, which is the one thing a Cultivar part is
 *   never used as.
 *
 *     GET    /v1/cultivar/parts                     find parts by kind of use and by situation;
 *                                                   ?view=queue or ?view=health answers those lists,
 *                                                   ?view=mine the caller's own parts and who uses them
 *     POST   /v1/cultivar/parts                     offer a part, a version of one, or its promises
 *     GET    /v1/cultivar/parts/:name               one card, whole
 *     DELETE /v1/cultivar/parts/:name               remove a part no app holds
 *     GET    /v1/cultivar/parts/:name/take          one version, as the text to copy between the marks
 *     POST   /v1/cultivar/parts/:name/status        offer, withdraw or retire; mark a version urgent
 *     POST   /v1/cultivar/parts/:name/try           hold a text to the part's promises
 *     GET    /v1/cultivar/apps/:owner/:app          one app: what it holds, what was harvested, its sign
 *     GET    /v1/cultivar/queue                     the apps waiting for a harvest reading
 *     GET    /v1/admin/cultivar                     the registry's health, for the operator
 * @structure cultivarRouter(config, storage)
 * @usage app.use(cultivarRouter(config, storage));
 * @version-history
 *   2026-12-30 — A path parameter with a `%` in it is a text (routeText), not a 500 (security review portion 98).
 *   v1.1.0 — 2026-12-04 — view "mine": the caller's own parts and who uses them (cultivar/mine.ts).
 *   v1.0.0 — 2026-12-04 — Initial.
 */
import { routeText } from '../../utils/uri-decode.js';
import { Router, type Request, type Response } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth, requireOperator, requireScope } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import { callerOf } from '../../middleware/caller.js';
import { validateBody } from '../../models/schemas.js';
import { OfferSchema, StatusSchema, TrySchema } from '../../services/cultivar/input.js';
import { getPart, offerPart, removePart, searchParts, setPartStatus, takePart, tryText, type Outcome } from '../../services/cultivar/service.js';
import { appParts } from '../../services/cultivar/copies.js';
import { harvestQueue, registryHealth } from '../../services/cultivar/overview.js';
import { myParts } from '../../services/cultivar/mine.js';

export function cultivarRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  const deps = { storage, config };
  const send = (res: Response, out: Outcome): void => {
    if (out.ok) res.status(out.status ?? 200).json(success(config.nodeId, out.data));
    else res.status(out.status).json(error(config.nodeId, out.code, out.message));
  };
  const who = (req: Request) => callerOf(req, config.nodeId, storage);
  const word = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
  const name = (req: Request): string => routeText(req.params.name);

  router.get('/v1/cultivar/parts', requireAuth(), requireScope('memory:read'), async (req, res) => {
    // `view` answers one of the two lists over many apps in place of the parts, as the search tool does.
    const view = word(req.query.view);
    if (view === 'queue') { send(res, await harvestQueue(deps, who(req))); return; }
    if (view === 'health') { send(res, await registryHealth(deps, who(req))); return; }
    if (view === 'mine') { send(res, await myParts(deps, who(req))); return; }
    if (view) { res.status(400).json(error(config.nodeId, 'UNKNOWN_VIEW', 'There is no such view. Ask again with view "queue", "health" or "mine", or leave view out to find parts.')); return; }
    const limit = Number(req.query.limit);
    send(res, await searchParts(deps, who(req), {
      ...(word(req.query.use) ? { use: word(req.query.use)! } : {}),
      ...(word(req.query.situation) ? { situation: word(req.query.situation)! } : {}),
      ...(word(req.query.status) ? { status: word(req.query.status)! } : {}),
      ...(Number.isFinite(limit) ? { limit } : {}),
    }));
  });

  router.post('/v1/cultivar/parts', requireAuth(), requireScope('memory:write'), validateBody(OfferSchema, config.nodeId), async (req, res) => {
    send(res, await offerPart(deps, who(req), req.body));
  });

  router.get('/v1/cultivar/parts/:name', requireAuth(), requireScope('memory:read'), async (req, res) => {
    send(res, await getPart(deps, who(req), name(req)));
  });

  router.delete('/v1/cultivar/parts/:name', requireAuth(), requireScope('memory:write'), async (req, res) => {
    send(res, await removePart(deps, who(req), name(req)));
  });

  router.get('/v1/cultivar/parts/:name/take', requireAuth(), requireScope('memory:read'), async (req, res) => {
    send(res, await takePart(deps, who(req), name(req), {
      ...(word(req.query.version) ? { version: word(req.query.version)! } : {}),
      ...(word(req.query.from) ? { from: word(req.query.from)! } : {}),
    }));
  });

  router.post('/v1/cultivar/parts/:name/status', requireAuth(), requireScope('memory:write'), validateBody(StatusSchema, config.nodeId), async (req, res) => {
    send(res, await setPartStatus(deps, who(req), name(req), req.body));
  });

  router.post('/v1/cultivar/parts/:name/try', requireAuth(), requireScope('memory:write'), validateBody(TrySchema, config.nodeId), async (req, res) => {
    send(res, await tryText(deps, who(req), name(req), req.body));
  });

  router.get('/v1/cultivar/apps/:owner/:app', requireAuth(), requireScope('memory:read'), async (req, res) => {
    send(res, await appParts(deps, who(req), routeText(req.params.owner), routeText(req.params.app)));
  });

  router.get('/v1/cultivar/queue', requireAuth(), requireScope('memory:read'), async (req, res) => {
    send(res, await harvestQueue(deps, who(req), { node: req.query.node === 'true' }));
  });

  router.get('/v1/admin/cultivar', requireAuth(), requireOperator(storage), async (req, res) => {
    send(res, await registryHealth(deps, who(req)));
  });

  return router;
}

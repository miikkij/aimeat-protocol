/**
 * @file src/routes/packages/catalogue.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The app catalogue's two reads (aimeat-apps catalogue/sovelluskatalogi-suunnitelma.md,
 *   B2, B3):
 *   - GET /v1/packages/catalogue: a repository's public catalogue, read by other nodes with no
 *     sign-in. Every public, published package once, with its catalogue fields
 *     (services/packages/catalogue/catalogue-listing.ts). The same packages are served to anyone by
 *     GET /v1/packages/:g/export already.
 *   - GET /v1/package-catalogue: the catalogue of the repository this node's settings name, as the signed-in
 *     reader sees it: each entry with their own state (not installed, installed, update available)
 *     (services/packages/catalogue/default-repository.ts). The Apps view and the MCP tool read this.
 *   - GET /v1/package-catalogue/picture?group_id=&n=: an entry's screenshot, fetched from the address
 *     the catalogue names and served from this origin, so the SPA's img-src 'self' shows it
 *     (services/packages/catalogue/catalogue-pictures.ts).
 *   Installing is the pull (POST /v1/federation/packages/pull with `repository: true`) and then the
 *   install every package has (POST /v1/packages/:groupId/install), so nothing about installing is
 *   written twice.
 * @structure packageCatalogueRouter(config, storage)
 * @usage app.use(packageCatalogueRouter(config, storage)) — before packagesRouter, whose
 *   /v1/packages/:groupId would take "catalogue" for a group id.
 * @version-history
 *   2026-12-29 — The public catalogue names the public data packages of an app's data map only (catalogue-listing.ts; security review portion 90, A-2).
 *   2026-12-27 — A refused automatic renewal names the setting in its details (catalogue-buy.ts; security review
 *     portion U8).
 *   2026-12-21 — GET /v1/package-catalogue/picture takes `k`, the picture key a private entry's
 *     listing gives; without it a private entry answers 404 (security review portion 29, F-3e097f08ec).
 *   2026-12-12 — POST /v1/package-catalogue/auto-renew stops a bought package's automatic renewal or turns it on again.
 *   2026-12-11 — GET /v1/packages/catalogue lists a private package on sale with its selling nodes (catalogue-listing.ts);
 *     POST /v1/package-catalogue/buy and /buy/complete buy one for this AIMEAT from its seller (catalogue-buy.ts).
 *   v1.2.0 — 2026-12-05 — GET /v1/package-catalogue lists this node's packages first and answers 200
 *     with `repository_error` when the repository is not set or does not answer; `checkout.test_money`.
 *   v1.1.0 — 2026-12-04 — GET /v1/package-catalogue/picture: the app page shows the screenshots large.
 *   v1.0.0 — 2026-12-03 — Initial (wish-sovelluskatalogi-sovellukset-n-kym-oletusrepository-ja-asenn).
 */
import { Router } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { PeerInfo } from '../../services/federation.js';
import { success, error } from '../../middleware/envelope.js';
import { requireAuth, requireScope } from '../../auth/middleware.js';
import { catalogueListing } from '../../services/packages/catalogue/catalogue-listing.js';
import { catalogueFor } from '../../services/packages/catalogue/default-repository.js';
import { cataloguePicture } from '../../services/packages/catalogue/catalogue-pictures.js';
import { buyFromCatalogue, finishCatalogueBuy, autoRenewFromCatalogue } from '../../services/packages/catalogue/catalogue-buy.js';
import { callerOf } from '../../middleware/caller.js';
import { validateBody } from '../../models/schemas.js';
import { INPUT_LIMITS } from '../../models/input-limits.js';
import { z } from 'zod';

const CatalogueBuySchema = z.object({ group_id: z.string().min(1).max(300), act: z.enum(['buy', 'renew']).optional(), auto_renew: z.boolean().optional() });
const CatalogueBuyCompleteSchema = z.object({
  group_id: z.string().min(1).max(300), purchase: z.string().min(1).max(INPUT_LIMITS.id),
  stripe_session: z.string().max(INPUT_LIMITS.id).optional(), test_money: z.boolean().optional(),
});
const CatalogueAutoRenewSchema = z.object({ group_id: z.string().min(1).max(300), auto_renew: z.boolean() });
import { testMoneyHandlerActive } from '../../utils/test-money-guard.js';

export function packageCatalogueRouter(config: AimeatConfig, storage: Storage, peers: Map<string, PeerInfo> = new Map()): Router {
  const router = Router();

  // Public by design: what any node, or anyone, may install from here.
  router.get('/v1/packages/catalogue', async (_req, res) => {
    // A private package on sale names the nodes that sell it, from this node's peers (catalogue-listing.ts).
    const packages = await catalogueListing(storage, peers, config);
    res.json(success(config.nodeId, { packages, total: packages.length }));
  });

  // The reader's own view of the default repository's catalogue. The list is public, and the state is only
  // the reader's own owner's; an agent or an app reads it with packages:write, the word the pull and the
  // install ask, as aimeat_package_repository does.
  router.get('/v1/package-catalogue', requireAuth(), requireScope('packages:write'), async (req, res) => {
    // ?fresh=true reads the repository again instead of the copy kept for five minutes (a Refresh press).
    // This node's own packages are listed whatever the repository answers; a repository that is not set
    // or does not answer is named in `repository_error`, beside them.
    const out = await catalogueFor({ storage, config, peers }, req.auth!.owner, { fresh: req.query.fresh === 'true' });
    const repoError = out.repository_error ? { repository_error: out.repository_error } : {};
    // ?group_id= answers that one package; an unknown one is 404, as a package read is.
    const groupId = typeof req.query.group_id === 'string' ? req.query.group_id : '';
    if (groupId) {
      const one = out.entries.find(e => e.group_id === groupId);
      if (!one) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Get apps lists no package ${groupId}.`)); return; }
      res.json(success(config.nodeId, { repository: out.repository, ...repoError, package: one }));
      return;
    }
    // `checkout.test_money`: the node runs the test payment handler, so the page offers to pay a package
    // on sale with it (commerce/test-money-handler.ts; the Security page warns about it).
    res.json(success(config.nodeId, {
      repository: out.repository, ...repoError, packages: out.entries, total: out.entries.length,
      checkout: { test_money: testMoneyHandlerActive(config) },
    }, [
      { description: 'Make your own copy of a package', method: 'POST', url: '/v1/federation/packages/pull' },
      { description: 'Then install it', method: 'POST', url: '/v1/packages/{local_group_id}/install' },
      { description: 'A screenshot of an entry, from this origin', method: 'GET', url: '/v1/package-catalogue/picture?group_id={group_id}&n={index}' },
    ]));
  });

  // Buy a paid entry for this AIMEAT from the node that sells it (services/packages/catalogue/catalogue-buy.ts).
  // The answer is the seller's card page; the person comes back to the entry's page, which finishes it,
  // and the seller's webhook finishes it when nobody comes back. Any account here may buy (plan decision
  // 2); an agent with commerce:buy opens it and gives the person the page.
  router.post('/v1/package-catalogue/buy', requireAuth(), requireScope('commerce:buy'), validateBody(CatalogueBuySchema, config.nodeId), async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const act = body.act === 'renew' ? 'renew' : body.act === undefined || body.act === 'buy' ? 'buy' : null;
    if (!act) { res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'act is buy or renew.')); return; }
    const out = await buyFromCatalogue({ storage, config, peers }, `${req.auth!.owner}@${config.nodeId}`, {
      groupId: typeof body.group_id === 'string' ? body.group_id : '', act, autoRenew: body.auto_renew === true,
    });
    if (!out.ok) { res.status(out.status).json(error(config.nodeId, out.code, out.message)); return; }
    const data: Record<string, unknown> = { ...out };
    delete data.ok;
    res.status(201).json(success(config.nodeId, data, [
      { description: 'Back from the card page, or with test money: finish it', method: 'POST', url: '/v1/package-catalogue/buy/complete' },
    ]));
  });

  router.post('/v1/package-catalogue/buy/complete', requireAuth(), requireScope('commerce:buy'), validateBody(CatalogueBuyCompleteSchema, config.nodeId), async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const out = await finishCatalogueBuy({ storage, config, peers }, `${req.auth!.owner}@${config.nodeId}`, {
      groupId: typeof body.group_id === 'string' ? body.group_id : '', purchase: typeof body.purchase === 'string' ? body.purchase : '',
      stripeSession: typeof body.stripe_session === 'string' ? body.stripe_session : undefined, testMoney: body.test_money === true,
    });
    if (!out.ok) { res.status(out.status).json(error(config.nodeId, out.code, out.message)); return; }
    const data: Record<string, unknown> = { ...out };
    delete data.ok;
    res.json(success(config.nodeId, data, [
      { description: 'Make your own copy of the package', method: 'POST', url: '/v1/federation/packages/pull' },
    ]));
  });

  // Stop the automatic renewal of a bought entry, or turn it on again. The seller charges the card of the
  // person who paid it, so only they or the operator change it (place-buy.ts setAutoRenewAt).
  router.post('/v1/package-catalogue/auto-renew', requireAuth(), requireScope('commerce:buy'), validateBody(CatalogueAutoRenewSchema, config.nodeId), async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const caller = callerOf(req, config.nodeId, storage);
    const out = await autoRenewFromCatalogue({ storage, config, peers }, { by: `${req.auth!.owner}@${config.nodeId}`, operator: await caller.operator() }, {
      groupId: typeof body.group_id === 'string' ? body.group_id : '', autoRenew: body.auto_renew === true,
    });
    if (!out.ok) { res.status(out.status).json(error(config.nodeId, out.code, out.message, out.status, out.details)); return; }
    const data: Record<string, unknown> = { ...out };
    delete data.ok;
    res.json(success(config.nodeId, data));
  });

  // Public by design, as the catalogue is: an <img> sends no session. The caller names an entry and a
  // number, never an address; the address is the repository's catalogue's, fetched through safeFetch
  // and served only as a raster picture (services/packages/catalogue/catalogue-pictures.ts).
  router.get('/v1/package-catalogue/picture', async (req, res) => {
    const groupId = typeof req.query.group_id === 'string' ? req.query.group_id : '';
    const n = typeof req.query.n === 'string' && /^\d{1,2}$/.test(req.query.n) ? Number(req.query.n) : -1;
    if (!groupId || n < 0) {
      res.status(400).json(error(config.nodeId, 'VALIDATION_ERROR', 'Name the entry with ?group_id= and the picture with ?n= (0 is the first).'));
      return;
    }
    // A private entry's pictures need the key the signed-in listing gave it (`picture_key`), sent as ?k=.
    const key = typeof req.query.k === 'string' && req.query.k.length <= 64 ? req.query.k : undefined;
    // This route is open, so it is the `keyed` caller (catalogue-pictures.ts).
    const pic = await cataloguePicture({ storage, config }, groupId, n, { keyed: true, ...(key ? { key } : {}) });
    if (!pic.ok) {
      res.status(pic.status).json(error(config.nodeId, pic.code, pic.message));
      return;
    }
    res.set({
      'Content-Type': pic.type,
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cache-Control': 'public, max-age=3600',
    });
    res.send(pic.bytes);
  });

  return router;
}

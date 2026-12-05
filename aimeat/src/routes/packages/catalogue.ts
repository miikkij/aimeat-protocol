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
 *   v1.2.0 — 2026-12-05 — GET /v1/package-catalogue lists this node's packages first and answers 200
 *     with `repository_error` when the repository is not set or does not answer; `checkout.test_money`.
 *   v1.1.0 — 2026-12-04 — GET /v1/package-catalogue/picture: the app page shows the screenshots large.
 *   v1.0.0 — 2026-12-03 — Initial (wish-sovelluskatalogi-sovellukset-n-kym-oletusrepository-ja-asenn).
 */
import { Router } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { success, error } from '../../middleware/envelope.js';
import { requireAuth, requireScope } from '../../auth/middleware.js';
import { catalogueListing } from '../../services/packages/catalogue/catalogue-listing.js';
import { catalogueFor } from '../../services/packages/catalogue/default-repository.js';
import { cataloguePicture } from '../../services/packages/catalogue/catalogue-pictures.js';
import { testMoneyHandlerActive } from '../../utils/test-money-guard.js';

export function packageCatalogueRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();

  // Public by design: what any node, or anyone, may install from here.
  router.get('/v1/packages/catalogue', async (_req, res) => {
    const packages = await catalogueListing(storage);
    res.json(success(config.nodeId, { packages, total: packages.length }));
  });

  // The reader's own view of the default repository's catalogue. The list is public, and the state is only
  // the reader's own owner's; an agent or an app reads it with packages:write, the word the pull and the
  // install ask, as aimeat_package_repository does.
  router.get('/v1/package-catalogue', requireAuth(), requireScope('packages:write'), async (req, res) => {
    // ?fresh=true reads the repository again instead of the copy kept for five minutes (a Refresh press).
    // This node's own packages are listed whatever the repository answers; a repository that is not set
    // or does not answer is named in `repository_error`, beside them.
    const out = await catalogueFor({ storage, config }, req.auth!.owner, { fresh: req.query.fresh === 'true' });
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
    const pic = await cataloguePicture({ storage, config }, groupId, n);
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

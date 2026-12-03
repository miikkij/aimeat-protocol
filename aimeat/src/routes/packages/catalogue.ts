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
 *   Installing is the pull (POST /v1/federation/packages/pull with `repository: true`) and then the
 *   install every package has (POST /v1/packages/:groupId/install), so nothing about installing is
 *   written twice.
 * @structure packageCatalogueRouter(config, storage)
 * @usage app.use(packageCatalogueRouter(config, storage)) — before packagesRouter, whose
 *   /v1/packages/:groupId would take "catalogue" for a group id.
 * @version-history
 *   v1.0.0 — 2026-12-03 — Initial (wish-sovelluskatalogi-sovellukset-n-kym-oletusrepository-ja-asenn).
 */
import { Router } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { success, error } from '../../middleware/envelope.js';
import { requireAuth, requireScope } from '../../auth/middleware.js';
import { catalogueListing } from '../../services/packages/catalogue/catalogue-listing.js';
import { catalogueFor } from '../../services/packages/catalogue/default-repository.js';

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
    const out = await catalogueFor({ storage, config }, req.auth!.owner, { fresh: req.query.fresh === 'true' });
    if (!out.ok) {
      res.status(out.status).json(error(config.nodeId, out.code, out.message));
      return;
    }
    // ?group_id= answers that one package; an unknown one is 404, as a package read is.
    const groupId = typeof req.query.group_id === 'string' ? req.query.group_id : '';
    if (groupId) {
      const one = out.entries.find(e => e.group_id === groupId);
      if (!one) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', `The repository's catalogue has no package ${groupId}.`)); return; }
      res.json(success(config.nodeId, { repository: out.repository, package: one }));
      return;
    }
    res.json(success(config.nodeId, { repository: out.repository, packages: out.entries, total: out.entries.length }, [
      { description: 'Make your own copy of a package', method: 'POST', url: '/v1/federation/packages/pull' },
      { description: 'Then install it', method: 'POST', url: '/v1/packages/{local_group_id}/install' },
    ]));
  });

  return router;
}

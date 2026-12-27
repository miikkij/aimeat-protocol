/**
 * @file src/routes/dependencies.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description GET /v1/dependencies — the dependency map read three ways: who uses an extension
 *   (?extension=), who uses a cortex (?cortex=), what an app needs (?app=owner/filename), and with
 *   no filter the whole map as counts plus names, which is what an AI reads before building so it
 *   does not rebuild what exists. Rows come from services/dependency-map.ts, the same rows the
 *   extension, cortex and app lists carry, so no two surfaces can disagree.
 *   An app or a cortex the reader may not see is counted for everyone and not named to them.
 * @structure dependenciesRouter(config, storage) → Router
 * @usage app.use(dependenciesRouter(config, storage)) from the routes loader.
 * @version-history
 *   2026-12-26 — The 404 of ?app= names the app as the caller sent it (consumer accounts phase 3).
 *   2026-12-26 — The apps named are the ones the app list shows the reader, and a private cortex is
 *     named to its owner and to an operator only; `cortexes_total` counts them all (security review
 *     portion 63, CB1, F-8c9788387e).
 *   2026-12-24 — An app that names an extension or a cortex by its full address counts for the record it
 *     reaches (usersOf).
 *   2026-12-07 — ?app= takes the app's name without `.html` (wish-app-name-without-html-close-it-for-good-every-input-a-covera).
 *   2026-10-15 — ?app= answers 404 for an app the caller may not see, as the dependants lists name a
 *     parked or hidden app only to its owner (feature-list audit 113).
 *   v1.0.0 — 2026-09-03 — Initial (dependency map, slice 1).
 *   v1.1.0 — 2026-09-03 — ?pack= answers who uses one library pack; the whole map carries `packs`.
 */
import { Router } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { success, error } from '../middleware/envelope.js';
import { requireAuth, requireAnyScope } from '../auth/middleware.js';
import { usersOf, requirementsOf, dependencyIndex, usedBySummary, appRef } from '../services/dependency-map.js';
import { namesForReader } from '../services/cortex/names-for-reader.js';
import { isOperatorCaller } from '../services/operator/override.js';
import { resolveOwnerAppRef } from '../services/app-record/app-ref.js';

export function dependenciesRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();

  router.get('/v1/dependencies', requireAuth(), requireAnyScope('memory:read', 'app:write', 'cortex:write'), async (req, res) => {
    const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
    const extension = str(req.query.extension);
    const cortex = str(req.query.cortex);
    const pack = str(req.query.pack);
    // `alice/shop` is `alice/shop.html` (services/app-record/app-ref.ts). The visibility check below is the
    // same for either spelling.
    const askedApp = str(req.query.app);
    const app = askedApp ? await resolveOwnerAppRef(storage, askedApp) : undefined;
    const { visible, cortexes: seenCortexes } = await namesForReader(storage, config.nodeId, { auth: req.auth, operator: await isOperatorCaller(storage, req.auth) });
    const name = (a: { owner: string; filename: string }) => visible.has(appRef(a.owner, a.filename));

    if (extension || cortex || pack) {
      const d = await usersOf(storage, extension ? 'extension' : cortex ? 'cortex' : 'pack', (extension ?? cortex ?? pack)!);
      res.json(success(config.nodeId, {
        ...(extension ? { extension } : cortex ? { cortex } : { pack }),
        used_by: {
          apps: d.apps.filter(name),
          apps_total: d.apps.length,
          cortexes: d.cortexes.filter(c => seenCortexes.has(c.name)),
          cortexes_total: d.cortexes.length,
        },
      }));
      return;
    }

    if (app) {
      if (!app.includes('/')) {
        res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'app must be "owner/filename"'));
        return;
      }
      // The same rule the dependants lists follow: a parked or operator-hidden app is named only to
      // its owner, so its requirements are too. It answered any signed-in caller (feature-list audit 113).
      // The name is repeated as sent: the resolved one says by its `.html` that the app exists.
      if (!visible.has(app)) {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND', `No app ${askedApp} that you can see`));
        return;
      }
      res.json(success(config.nodeId, { app, requires: await requirementsOf(storage, 'app', app) }));
      return;
    }

    // The whole map: what exists and who uses it, for whoever is about to build something.
    const idx = await dependencyIndex(storage);
    const rows = (m: Map<string, Awaited<ReturnType<typeof usersOf>>>) =>
      [...m].map(([n, d]) => ({ name: n, ...usedBySummary(d, visible, seenCortexes) })).sort((a, b) => b.apps - a.apps || a.name.localeCompare(b.name));
    res.json(success(config.nodeId, {
      extensions: rows(idx.byExtension),
      // A cortex the reader may not see has a row only when an app they are shown names it: that app's
      // source says the name already.
      cortexes: rows(new Map([...idx.byCortex].filter(([n, d]) => seenCortexes.has(n) || d.apps.some(name)))),
      packs: rows(idx.byPack),
      apps: [...idx.byApp].filter(([ref]) => visible.has(ref)).map(([ref, r]) => ({ app: ref, requires: r })),
    }, [
      { description: 'Who uses one extension', method: 'GET', url: '/v1/dependencies?extension={name}' },
      { description: 'Who uses one cortex', method: 'GET', url: '/v1/dependencies?cortex={name}' },
      { description: 'Who uses one library pack', method: 'GET', url: '/v1/dependencies?pack={id}' },
      { description: 'What one app needs', method: 'GET', url: '/v1/dependencies?app={owner}/{filename}' },
    ]));
  });

  return router;
}

/**
 * @file memory.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Memory CRUD routes, file storage, search, and federated memory
 *   browsing (pull/push/list across nodes). Route handlers live in sibling modules
 *   under src/routes/memory/ (crud, bulk, federation, files, key); this file wires
 *   them onto one router in registration order (Express matches top-to-bottom).
 * @version-history
 *   2026-12-26 -- GET /v1/memory/tab and GET /v1/notebook answer their organisms through organismsSeenBy, the
 *     member-list rule of GET /v1/organisms (security review portion 73, F-924d222497).
 *   v1.15.1 -- 2026-11-10 -- GET /v1/memory/tab takes files_limit and files_exclude_prefix (additive).
 *   v1.15.0 -- 2026-11-10 -- GET /v1/memory/tab takes summary=true and today_from (additive): the cover's
 *     summary instead of every key row (services/db/memory-tab-summary.ts).
 *   v1.14.0 -- 2026-11-09 -- GET /v1/memory/history/:key (routes/memory/history.ts): a record's kept
 *     earlier versions and what each write changed; GET /v1/memory/context-check/:slug
 *     (routes/memory/context-check.ts): a machine check of one context.
 *   v1.13.0 -- 2026-10-18 -- /v1/publish-requests (routes/publish-requests.ts): the requests to make
 *     something public that wait for the owner (plan doc-mvcn6c7e4e5q, V4.3).
 *   v (2026-07-04) — /v1/memory/files upload + download accept external principals (agent/ecosystem/app)
 *     via requireExternalPrincipal, so H-2 app-grant sessions (role 'app') can store/preview drop files.
 *   v1.0.0 — 2026-03-15 — Initial memory routes
 *   v1.1.0 — 2026-05-22 — Add list-home, list-remote, pull-remote federation endpoints
 *   v1.2.0 — 2026-05-22 — Add discover and copy endpoints for cross-user public memory
 *   v1.3.0 -- 2026-05-28 -- Include owner_gaii in memory listing responses
 *   v1.4.0 -- 2026-06-07 -- Route public-read through shared authorizeRead() (access-guard) so
 *     memory and file storage share one access decision + audit path.
 *   v1.5.0 -- 2026-06-15 -- Fire ecosystem-app automation recipes (feature B4) on a successful
 *     memory write — a data publish on a matching key glob materialises an agent task per agent.
 *   v1.6.0 -- 2026-06-22 -- Scalable Memory tab: GET /v1/memory?include=meta (omit values, report
 *     per-entry bytes), GET /v1/memory/search?prefix= (scope to a namespace), and new bulk routes
 *     GET /v1/memory/export, POST /v1/memory/import (skip/overwrite/rename), POST /v1/memory/bulk-delete.
 *   v1.7.0 -- 2026-07-02 -- GET /v1/memory/:key honors ?owner_scope=true for non-owner same-owner
 *     principals (app grants, agents), mirroring the list route's opt-in — so a document's live
 *     aimeat-memory embed (app session) can read a key an MCP agent wrote under its GAII.
 *   v1.8.0 -- 2026-07-03 -- POST /v1/memory/bundle: ZIP export of selected memory values + storage
 *     files (+ manifest.json) for the profile "collection cart". Owner-scoped (caller's GHII + owned
 *     agents); non-owned/missing items are skipped and recorded in the manifest. Uses archiver.
 *   v1.9.0 -- 2026-07-11 -- POST /v1/memory/files response adds embed_url/embed_markdown (owner-addressed
 *     /v1/pub embed form; see services/doc-images).
 *   v1.10.0 -- 2026-07-13 -- Split handlers into sibling modules under src/routes/memory/ (max-file-lines);
 *     behavior, routes, and registration order unchanged.
 *   v1.11.0 -- 2026-09-29 -- TARGET-082 V4: GET /v1/notebook hands the caller's ContentReader to the
 *     Notebook composite, which filters the inbox notes through it.
 *   v1.12.0 -- 2026-09-29 -- TARGET-082 review: GET /v1/memory/tab hands the caller's ContentReader to
 *     the Memory tab composite, which lists only the keys and files it may show.
 */

import { Router } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { workspaceAccessMiddleware } from '../middleware/workspace-access.js';
import { resolveIdentity } from '../utils/gaii.js';
import { requireAuth, requireRole } from '../auth/middleware.js';
import { success } from '../middleware/envelope.js';
import { createMemoryTabService } from '../services/db/memory-tab-db-service.js';
import { accountUsage } from '../services/quota-record/account-scope.js';
import { createNotebookService } from '../services/db/notebook-db-service.js';
import { readerFor } from '../services/classification/reader.js';
import { organismsSeenBy } from '../services/organism/operations/privacy.js';
import { createMemoryDbService } from '../services/db/index.js';
import type { StatsCollector } from '../services/stats.js';
import type { MemoryRouteCtx } from './memory/shared.js';
import { registerCrudRoutes } from './memory/crud.js';
import { registerBulkRoutes } from './memory/bulk.js';
import { registerFederationRoutes } from './memory/federation.js';
import { registerFilesRoutes } from './memory/files.js';
import { registerPatchRoutes } from './memory/patch.js';
import { registerKeyRoutes } from './memory/key.js';
import { registerHistoryRoutes } from './memory/history.js';
import { registerContextCheckRoutes } from './memory/context-check.js';
import { registerPublishRequestRoutes } from './publish-requests.js';

export function memoryRouter(config: AimeatConfig, storage: Storage, stats?: StatsCollector, onDirectoryChange?: () => void, peers?: Map<string, import('../services/federation.js').PeerInfo>): Router {
  const router = Router();

  // Phase 2.3 — Workspace access middleware for organism.* namespace keys
  const workspaceAccess = workspaceAccessMiddleware(config, storage);

  /** Resolve effective identity for memory operations — owner sessions use GHII, agents use GAII */
  const resolve = (req: Express.Request) => resolveIdentity(req.auth!, config.nodeId);

  // Data-access redesign: the memory Application-DB-Service, built once and shared via ctx. Routes call
  // its batched whole-operations (owner-scope reads, writeMany) instead of hitting storage directly.
  const memoryDb = createMemoryDbService(storage, config);

  const ctx: MemoryRouteCtx = { config, storage, memoryDb, stats, onDirectoryChange, peers, resolve, workspaceAccess };

  // GET /v1/memory/tab — the whole Memory tab mount in ONE call (agents + owner-scope memory METADATA +
  // files + consent + sharing-groups + organisms), composed in one read scope by MemoryTabService. The
  // memory section is metadata-only (no values loaded). Owner-scope: requires 'owner' role — the Memory
  // tab is an owner view, stricter than the folded endpoints. MUST be registered before the /:key
  // captures below. The individual endpoints stay for interactive re-fetches (agent filter, archived).
  const memoryTabDb = createMemoryTabService(config, storage, accountUsage);
  router.get('/v1/memory/tab', requireAuth(), requireRole('owner'), async (req, res) => {
    const owner = req.auth!.owner as string;
    // Additive: summary=true sends the cover's summary instead of every key row; today_from is the
    // reader's own midnight for "changed today".
    const todayFrom = typeof req.query.today_from === 'string' && Number.isFinite(Date.parse(req.query.today_from))
      ? new Date(Date.parse(req.query.today_from)).toISOString() : undefined;
    const data = await memoryTabDb.overview(readerFor({ storage, config }, req.auth), owner, `${owner}@${config.nodeId}`,
      {
        summary: req.query.summary === 'true', todayFrom,
        filesLimit: req.query.files_limit !== undefined ? Math.min(1000, Math.max(0, parseInt(req.query.files_limit as string, 10) || 0)) : undefined,
        filesExcludePrefix: typeof req.query.files_exclude_prefix === 'string' && req.query.files_exclude_prefix ? req.query.files_exclude_prefix : undefined,
      });
    const organisms = await organismsSeenBy(storage, data.organisms.organisms, req.auth);
    res.json(success(config.nodeId, { ...data, organisms: { ...data.organisms, organisms } }));
  });

  // GET /v1/notebook — the Notebook tab mount in one call: inbox notes (server-side notebook.inbox.
  // prefix scan) + settings + organism names (NotebookService). Owner-scope: requires 'owner' role. The
  // individual reads stay for interactive re-fetches (post-capture, post-delete).
  const notebookDb = createNotebookService(storage);
  router.get('/v1/notebook', requireAuth(), requireRole('owner'), async (req, res) => {
    const owner = req.auth!.owner as string;
    const data = await notebookDb.overview(readerFor({ storage, config }, req.auth), owner, `${owner}@${config.nodeId}`);
    const organisms = await organismsSeenBy(storage, data.organisms.organisms, req.auth);
    res.json(success(config.nodeId, { ...data, organisms: { ...data.organisms, organisms } }));
  });

  // Registration order is load-bearing (Express matches top-to-bottom): more-specific literal paths
  // (/v1/memory/search, /export, /files, ...) MUST be registered before the /:key and /:gaii/:key
  // captures. Keep these calls in this order.
  registerCrudRoutes(router, ctx);        // POST /v1/memory, GET /v1/memory, GET /v1/memory/search
  registerBulkRoutes(router, ctx);        // export, import, bulk-delete, bundle, discover, copy
  registerFederationRoutes(router, ctx);  // pull, push-home, list-home, list-remote, pull-remote
  registerFilesRoutes(router, ctx);       // /v1/memory/files (upload, visibility, tags, list, get, delete)
  // AFTER files (which owns PATCH /v1/memory/files/:key) and before the /:gaii/:key capture.
  registerPatchRoutes(router, ctx);       // PATCH /v1/memory/:key (RFC 7386 merge patch)
  registerHistoryRoutes(router, ctx);     // GET /v1/memory/history/:key, before the /:gaii/:key capture
  registerContextCheckRoutes(router, ctx); // GET /v1/memory/context-check/:slug, likewise
  registerKeyRoutes(router, ctx);         // /v1/memory/:key (get/delete/put), cors, /v1/memory/:gaii/:key
  // Requests to make a record (or other content) public that wait for the owner (plan V4.3).
  registerPublishRequestRoutes(router, config, storage);   // /v1/publish-requests

  return router;
}

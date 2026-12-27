/**
 * @file packages.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Package API routes — CRUD, versioning, export/import for AIMEAT packages.
 *   Packages are versioned bundles of AIMEAT components (CSM, Extension, Cortex, App, MSM, Memory, Translation).
 * @structure
 *   - packagesRouter() — main router factory
 *   - POST /v1/packages — create package (first version)
 *   - POST /v1/packages/:groupId/versions — publish new version
 *   - GET /v1/packages — list packages
 *   - GET /v1/packages/:groupId — get latest published
 *   - GET /v1/packages/:groupId/versions — list all versions
 *   - GET /v1/packages/:groupId/versions/:version — get specific version
 *   - PATCH /v1/packages/:groupId — update group metadata
 *   - PATCH /v1/packages/:groupId/versions/:version — update version status
 *   - DELETE /v1/packages/:groupId/versions/:version — archive version
 *   - GET /v1/packages/:groupId/export — export as ZIP bundle
 *   - POST /v1/packages/import — import from ZIP bundle
 * @usage
 *   import { packagesRouter } from '../routes/packages.js';
 *   app.use(packagesRouter(config, storage));
 * @version-history
 *   2026-12-26 — The versions list leaves out drafts and withdrawn versions a reader may not see, and the
 *     two status routes let an operator put back a version an operator withdrew (security review portion
 *     63, decisions U4-2 and U4-3).
 *   2026-12-26 — The package list, the versions list and the Packages page carry no component content
 *     (F-a0f1331112, security review portion 63).
 *   2026-12-25 — Propose, delete and archive answer a package the caller has no relation to as a missing
 *     one (knownHere; consumer accounts phase 1, row 7).
 *   2026-12-25 — A package proposed for the gallery is listed only while its author's account stands, 410
 *     ACCOUNT_GONE (services/account/late-write.ts; security review portion 60).
 *   2026-12-24 — A text parameter given twice to the list or the export answers 400 and names it, and a
 *     `limit` or `offset` that is no number is the default; both answered 500 (Jouni, 2026-12-24).
 *   2026-12-23 — `places` and the sheet name what an install makes in the language of the reader's
 *     account, as the install writes it (services/install-set/set-texts.ts).
 *   2026-12-22 — A buyer whose purchase was a test payment reads in the 402 why it opens nothing now
 *     (security review portion 34, C4).
 *   2026-12-11 — The selling node's place purchase routes (routes/packages/place-purchases.ts).
 *   2026-12-06 — The package download is named through attachmentDisposition.
 *   2026-12-06 — GET /v1/packages/tab reads the caller's set installs by callerOf(), not req.auth.owner.
 *   2026-12-05 — GET /v1/packages/tab carries `sets` (the caller's own set installs as they stand) and
 *     `places` on a package whose install makes shared places and workspaces (services/install/set-view.ts).
 *   2026-12-04 — The export records the version it served a signed node (PackageServed), for the AIMEAT
 *     group owner's page.
 *   2026-12-03 — POST /v1/packages and POST /v1/packages/:groupId/versions take `dry_run: true` in the
 *     body, POST /v1/packages/import takes `?dry_run=true`: 200 with { dry_run, ok, problems, package }
 *     and nothing written. A write whose content the install would refuse is 400 PACKAGE_INVALID with
 *     `error.details.problems` (services/packages/compose/internal/package-validate.ts; aimeat-apps RELEASE.md V1).
 *   2026-12-03 — POST /v1/packages keeps `changelog` on the first version (aimeat-apps RELEASE.md C1).
 *   2026-11-20 — compose and compose-set take apps named without `.html` (services/app/app-ref-inputs.ts).
 *   2026-11-04 — The running scheduler is read from nodeContext() (services/node-context.ts) in place of
 *     getActiveScheduler (codebase analysis 2026-11-03, item D-i).
 *   2026-10-31 — The three package reads pass `config`, so the operator's read of a sold package is
 *     written to the operator trail in the author's account (services/packages/compose/package-read.ts).
 *   2026-10-31 — A package its author sells to accounts (services/packages/sale/package-account-sale.ts):
 *     GET /v1/packages?for_sale=true lists them; GET /v1/packages/:groupId answers a reader with no
 *     purchase the listing, the price and the line that buys it, and everyone else the package with
 *     `sale`; GET .../versions/:version and .../export answer 402 PURCHASE_REQUIRED where they answered
 *     404 while it is listed for sale. The price, sales, refund and purchases routes are registered
 *     here (routes/package-account-sales.ts).
 *   2026-10-18 — On a node that shows its content to signed-in accounts only, a package group asked
 *     public on POST /v1/packages, compose, compose-set or PATCH /v1/packages/:groupId is stored at
 *     'members' with the warning PUBLIC_IS_SIGNED_IN_HERE (package-publish-ask.ts, plan V1.6).
 *   2026-10-18 — POST /v1/packages, POST /v1/packages/compose, POST /v1/packages/compose-set and PATCH
 *     /v1/packages/:groupId ask the publish gate when they would make a group public: an agent without
 *     publish:public gets the group at the visibility it had (a new one private) and 202 with
 *     `publish_request` (services/packages/compose/package-publish-ask.ts; plan doc-mvcn6c7e4e5q, V4).
 *     The PATCH body moved to updatePackageGroup (package-create.ts).
 *   2026-10-17 — The read routes pass the request's auth to package-read.ts, which admits 'members' and
 *     'organism:<id>' packages by services/audience.ts; PATCH /v1/packages/:groupId takes both and
 *     refuses an organism the author is not in with 400 NOT_ORGANISM_MEMBER (plan V3.7).
 *   2026-10-16 — GET /v1/packages/tab carries `remote`: the other nodes' template listings stored by the
 *     last federation template sync, with per-peer fetch time and error (QA audit F1-04).
 *   2026-10-05 — Operator checks ask isOperatorCaller/operatorOverride: the operator's agent holding operator:admin passes as on MCP, and a pass in another person's account writes the operator trail (secaudit 2026-10, C2).
 *   2026-10-02 — POST /v1/packages/:groupId/versions/:version/withdraw (package sale design, phase 5: T6).
 *   2026-10-02 — POST /v1/packages/compose under a name the caller already has publishes the next
 *     version (`new_version` true) instead of 409; POST /v1/packages/compose-set (package sale design, phase 4).
 *   2026-10-01 — GET /v1/packages/:groupId carries `sheet`, the "what you get" sheet (guided journey P3).
 *   v1.0.0 — 2026-03-15 — initial implementation (Phase 2)
 *   v1.1.0 — 2026-03-15 — rename routes from /v1/packages to /v1/bundles to avoid collision with knowledge system
 *   v1.5.0 — 2026-03-18 — rename routes back from /v1/bundles to /v1/packages (knowledge moved to /v1/knowledge)
 *   v1.2.0 — 2026-03-15 — GHII resolution, YAML export, import validation, duplicate detection
 *   v1.3.0 — 2026-03-15 — support YAML bundle string import (text/yaml Content-Type) for POST /v1/packages/import
 *   v1.4.0 — 2026-03-15 — enforce packageMaxSizeMb, packageMaxComponents limits; remove (config as any) casts
 *   v2.0.0 — 2026-03-20 — change export/import from YAML to ZIP format (buildZip/parseZip)
 *   v2.1.0 — 2026-03-20 — add POST /v1/packages/:groupId/propose endpoint for template gallery proposals
 *   v2.2.0 — 2026-09-05 — The create and versions bodies move to services/packages/compose/package-create.ts, so the
 *     MCP surface and the app composer write a package through the same ceilings and the same
 *     refusals rather than a second copy of them. The three deliberate behaviour changes that came
 *     with the move (status defaults to published, visibility defaults to private, both are
 *     validated) are argued in that file's version history.
 *   v2.2.1 — 2026-09-12 — Seven doors stop reading `sub`: resolveGhii takes the node, and the caller
 *     bags handed to the package services stop carrying a field those services used only as that
 *     fallback. wish-identity-gate-sees-resolveghii.
 *   v2.3.0 — 2026-09-28 — The export serves a private package to an entitled peer node's signed pull
 *     on a node in the repository role (services/packages/sale/package-entitlements.ts), and the entitlement
 *     routes are registered here (routes/package-entitlements.ts).
 *   v2.4.0 — 2026-09-29 — The sale routes are registered here too (routes/package-sales.ts): seller
 *     nodes and their signed requests, with no token.
 *   v2.5.0 — 2026-09-30 — POST /v1/packages/compose takes `include_skills`: the composer's own skills
 *     bound to the apps travel as skill components (services/component/package-skill-component.ts).
 *   v2.6.0 — 2026-10-02 — POST /v1/packages/:groupId/versions asks packages:write and the create role,
 *     as POST /v1/packages does (it asked app:write and no role).
 *   v2.7.0 — 2026-12-05 — The publishing routes (create, version, withdraw, compose, compose-set,
 *     import) ask packages:publish, which packages:write covers; the three metadata PATCH routes take
 *     packages:publish or app:write. GET /v1/packages/:groupId and its version read answer `catalog`
 *     (wish-p-syavain-joka-saa-vain-julkaista-paketit).
 */

import { logger } from '../utils/logger.js';
import { Router, type Request } from 'express';
import { randomUUID } from 'node:crypto';
import Busboy from 'busboy';
import type { AimeatConfig } from '../config.js';
import type { Storage, TemplateListingRecord, PackageRecord } from '../storage/interface.js';
import { requireAuth, requireRole, requireScope, requireAnyScope } from '../auth/middleware.js';
import { success, error } from '../middleware/envelope.js';
import { singleQuery, wholeQuery } from '../middleware/single-query.js';
import { attachmentDisposition } from '../utils/file-download-headers.js';
import { createPackagesTabService } from '../services/db/packages-tab-db-service.js';
import { emitChange } from '../services/event-bus.js';
import { accountsNow } from '../services/account/late-write.js';
import { resolveGhii } from '../utils/ghii-resolver.js';
import { buildZip, parseZip, ZipValidationError } from '../services/packages/compose/package-zip.js';
import { catalogOf } from '../services/packages/catalogue/package-catalog.js';
import {
  createPackageGroup, addPackageVersion, setPackageVersionStatus, updatePackageGroup,
} from '../services/packages/compose/package-create.js';
import {
  packagePublishGate, filePackageAsks, composeWithPublishGate, composeSetWithPublishGate, packageGateWarnings,
} from '../services/packages/compose/package-publish-ask.js';
import { callerOf } from '../middleware/caller.js';
import {
  listPackagesFor, getPackageFor, getPackageVersionFor, listPackageVersionsFor, knowsPackage,
} from '../services/packages/compose/package-read.js';
import { withdrawVersion } from '../services/packages/compose/package-withdrawals.js';
import { nodeContext } from '../services/node/context.js';
import { packageSheet } from '../services/packages/compose/package-sheet.js';
import { importParsedPackage, upstreamFromZip } from '../services/packages/compose/package-import.js';
import type { PeerInfo } from '../services/federation.js';
import { attestationFor } from '../services/packages/peer/package-attest-serve.js';
import { checkUpstream } from '../services/packages/peer/package-pull.js';
import { resolveNodeRead } from '../services/packages/sale/package-entitlements.js';
import { registerPackageEntitlementRoutes } from './package-entitlements.js';
import { registerPackageSaleRoutes } from './package-sales.js';
import { registerPackagePlaceRoutes } from './packages/place-purchases.js';
import { registerPackageAccountSaleRoutes } from './package-account-sales.js';
import { listForSale, listingFor, saleView } from '../services/packages/sale/package-account-sale.js';
import { readAccountSale, listedSaleRefusal } from '../services/packages/sale/package-account-entitlement.js';
import { testMoneyHandlerActive } from '../utils/test-money-guard.js';
import { isOperatorCaller } from '../services/operator/override.js';
import { readRemoteTemplates } from '../services/federation/remote-templates.js';
import { appRefCtxFor, normalizeAppRefInput } from '../services/app/app-ref-inputs.js';
import { packageListRow, packageListRows } from '../services/packages/compose/package-list-rows.js';
import { ownerLanguage } from '../services/install-set/set-texts.js';
import { ownerSetInstalls } from '../services/install/set-view.js';

// The version generator, the content hash and the per-author ceiling used to live here, one copy
// per road. They are in services/packages/compose/package-create.ts now, which is the one place a package version is
// written, so this file no longer decides any of them.

export function packagesRouter(
  config: AimeatConfig,
  storage: Storage,
  peers: Map<string, PeerInfo> = new Map(),
): Router {
  const router = Router();

  // Which nodes a private package is served to, on a node in the repository role.
  registerPackageEntitlementRoutes(router, config, storage, peers);
  // Selling node to node: the author's seller nodes, their signed requests, and the selling side.
  registerPackageSaleRoutes(router, config, storage, peers);
  // A place buying a package for its own node from this selling node (app catalogue B5).
  registerPackagePlaceRoutes(router, config, storage, peers);
  // An author selling their own package to accounts of this node: price, sales, refund, purchases.
  registerPackageAccountSaleRoutes(router, config, storage);

  // The three package writes (create, versions, import) answer a refusal with its content problems in
  // `error.details.problems`, and a dry run with the record it would write, its components without
  // their content, and every problem (services/packages/compose/internal/package-validate.ts).
  const writeRefusal = (out: { status: number; code: string; message: string; problems?: string[] }) =>
    error(config.nodeId, out.code, out.message, out.status, out.problems ? { problems: out.problems } : undefined);
  const dryRunAnswer = (pkg: PackageRecord, problems: string[]) => success(config.nodeId, {
    dry_run: true, ok: problems.length === 0, problems,
    package: { ...pkg, components: pkg.components.map(({ content: _content, ...rest }) => rest) },
  });

  // An author-only act asks this before it refuses: a package the caller has no relation to answers as
  // a missing one (services/packages/compose/package-read.ts knowsPackage).
  const knownHere = async (auth: Request['auth'], pkg: PackageRecord) =>
    knowsPackage(storage, pkg, { owner: auth!.owner, isOperator: await isOperatorCaller(storage, auth) });

  // ── Static routes FIRST (before parameterized :groupId) ──────────

  // GET /v1/packages/tab — the Packages tab mount's THREE local reads (installed instances + owner's
  // packages + newest templates) in one read scope (PackagesTabService). The cross-node
  // federation-templates call stays separate (best-effort outbound). Owner-scope: requires 'owner' role.
  // MUST be registered before GET /v1/packages/:groupId. The individual endpoints stay for re-fetches.
  const packagesTabDb = createPackagesTabService(storage);
  /** The language an install would name its places in for this reader: their account's, English for nobody signed in. */
  const readerLanguage = (req: Request) => ownerLanguage(storage, req.auth && !req.auth.anonymous ? callerOf(req, config.nodeId, storage).ownerGhii : undefined);
  router.get('/v1/packages/tab', requireAuth(), requireRole('owner'), async (req, res) => {
    const data = await packagesTabDb.overview(req.auth!.owner as string);
    // `remote`: the other nodes' template listings this node stored at its last sync (POST
    // /v1/federation/templates/sync), with each peer's fetch time and last error. The page read them
    // from the peer-facing signed GET until 2026-10-16, which an owner session cannot open (QA audit F1-04).
    const remote = config.packageFederationEnabled
      ? { enabled: true, ...(await readRemoteTemplates(storage, peers)) }
      : { enabled: false, templates: [], peers: [] };
    // `checkout.test_money`: the node runs the test payment handler, so the page offers to pay a
    // package on sale with it (commerce/test-money-handler.ts; the Security page warns about it).
    // `places` on a package: the shared places and workspaces its install makes for the person, when it
    // carries an install bundle. `sets`: the caller's own set installs as they stand now, with what
    // each made and what its removal would take (services/install-set/set-examples.ts, set-view.ts).
    const lang = await readerLanguage(req);
    const withPlaces = (list: unknown[]) => packageListRows(list as PackageRecord[], lang);
    res.json(success(config.nodeId, {
      ...data,
      packages: { ...data.packages, packages: withPlaces(data.packages.packages) },
      available: { ...data.available, packages: withPlaces(data.available.packages) },
      sets: await ownerSetInstalls({ storage, config }, callerOf(req, config.nodeId, storage).owner),
      remote, checkout: { test_money: testMoneyHandlerActive(config) },
    }));
  });

  // POST /v1/packages/compose — build a package out of apps this owner already published.
  //
  // Registered with the static routes, before anything parameterized, so "compose" is never read as
  // a group id. The node already knows what each app loads (the dependency map reads it from the
  // source at publish time), so the caller names apps and nothing else.
  router.post('/v1/packages/compose', requireAuth(), requireScope('packages:publish'), async (req, res) => {
    const owner = req.auth!.owner;

    const createRole = config.packageCreateRole ?? 'owner';
    if (createRole === 'operator' && !(await isOperatorCaller(storage, req.auth))) {
      res.status(403).json(error(config.nodeId, 'FORBIDDEN', 'Only operators can create packages'));
      return;
    }
    // `shop` in `apps` names `shop.html` (services/app/app-ref-inputs.ts).
    if (req.body && typeof req.body === 'object') {
      await normalizeAppRefInput('aimeat_package_compose', req.body, appRefCtxFor(storage, config.nodeId, owner));
    }

    const {
      name, apps, description, category, tags, visibility, status,
      include_cortex: includeCortex, include_skills: includeSkills, allow_expectations: allowExpectations,
      outcome, prompts,
    } = req.body ?? {};

    const ownerGhii = await resolveGhii(storage, owner, config);
    const out = await composeWithPublishGate({ storage, config }, callerOf(req, config.nodeId, storage), req.auth?.app,
      { owner, ownerGhii }, {
        name, apps, description, category, tags, visibility, status,
        includeCortex, includeSkills, allowExpectations, outcome, prompts,
      });
    if (!out.ok) {
      res.status(out.status).json(error(config.nodeId, out.code, out.message));
      return;
    }

    res.status(out.asked.publish_request ? 202 : 201).json(success(config.nodeId, {
      ...out.package, expects: out.expects, notes: out.notes, new_version: out.newVersion === true, ...out.asked,
    }, [
      { description: 'Install it', method: 'POST', url: `/v1/packages/${encodeURIComponent(out.package.packageGroupId)}/install` },
      { description: 'Make it public', method: 'PATCH', url: `/v1/packages/${encodeURIComponent(out.package.packageGroupId)}` },
    ]));
  });

  // POST /v1/packages/compose-set — a set to sell: one package per app and the install bundle that
  // lists them (services/packages/compose/internal/package-compose-set.ts). With dry_run nothing is written.
  router.post('/v1/packages/compose-set', requireAuth(), requireScope('packages:publish'), async (req, res) => {
    const owner = req.auth!.owner;
    if ((config.packageCreateRole ?? 'owner') === 'operator' && !(await isOperatorCaller(storage, req.auth))) {
      res.status(403).json(error(config.nodeId, 'FORBIDDEN', 'Only operators can create packages'));
      return;
    }
    const b = (req.body ?? {}) as Record<string, unknown>;
    await normalizeAppRefInput('aimeat_package_compose_set', b, appRefCtxFor(storage, config.nodeId, owner));
    const ownerGhii = await resolveGhii(storage, owner, config);
    const out = await composeSetWithPublishGate({ storage, config }, callerOf(req, config.nodeId, storage), req.auth?.app, { owner, ownerGhii }, {
      name: b.name as string, apps: b.apps as string[], title: b.title as string | undefined,
      organism: b.organism as { key?: string; name?: string } | undefined,
      defaults: b.defaults as Record<string, Record<string, unknown>> | undefined,
      description: b.description as string | undefined, category: b.category as string | undefined,
      tags: b.tags as string[] | undefined, visibility: b.visibility as string | undefined,
      includeCortex: b.include_cortex as boolean | undefined, includeSkills: b.include_skills as boolean | undefined,
      allowExpectations: b.allow_expectations as boolean | undefined,
      outcome: b.outcome as string | undefined, prompts: b.prompts as string[] | undefined, dryRun: b.dry_run === true,
    });
    if (!out.ok) {
      res.status(out.status).json(error(config.nodeId, out.code, out.message, out.status, out.problems ? { problems: out.problems } : undefined));
      return;
    }
    const { ok, asked, ...answer } = out;
    void ok;
    // 202 when the groups the set created kept their visibility and making them public waits for the owner.
    res.status(answer.dry_run ? 200 : asked.publish_request ? 202 : 201).json(success(config.nodeId, { ...answer, ...asked }, answer.dry_run ? [] : [
      { description: 'Sell it: set its terms', method: 'PUT', url: `/v1/packages/${encodeURIComponent(answer.set.group_id)}/offer` },
    ]));
  });

  // POST /v1/packages/import — import from ZIP bundle
  // Cleared by the same false precondition as POST /v1/packages above, and it takes a ZIP full of
  // app, extension and cortex sources, so it is the more valuable of the two to an unpermitted
  // caller. Same word as its siblings.
  router.post('/v1/packages/import', requireAuth(), requireScope('packages:publish'), async (req, res) => {
    const owner = req.auth!.owner;

    // The second, narrower question: an operator-only node restricts import further.
    const createRole = config.packageCreateRole ?? 'owner';
    if (createRole === 'operator' && !(await isOperatorCaller(storage, req.auth))) {
      res.status(403).json(error(config.nodeId, 'FORBIDDEN', 'Only operators can import packages'));
      return;
    }

    // Collect uploaded ZIP file via busboy
    const maxBytes = config.packageMaxSizeMb * 1024 * 1024;
    let fileBuffer: Buffer | null = null;
    let fileReceived = false;
    let sizeLimitHit = false;

    try {
      await new Promise<void>((resolve, reject) => {
        const busboy = Busboy({
          headers: req.headers,
          limits: { files: 1, fileSize: maxBytes },
        });

        busboy.on('file', (_fieldname: string, stream: NodeJS.ReadableStream, _info: { filename: string; encoding: string; mimeType: string }) => {
          if (fileReceived) {
            stream.resume();
            return;
          }
          fileReceived = true;
          const chunks: Buffer[] = [];

          stream.on('data', (chunk: Buffer) => { chunks.push(chunk); });
          (stream as NodeJS.EventEmitter).on('limit', () => { sizeLimitHit = true; });
          stream.on('end', () => { fileBuffer = Buffer.concat(chunks); });
          stream.on('error', reject);
        });

        busboy.on('finish', () => resolve());
        busboy.on('error', reject);
        req.pipe(busboy);
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', msg || 'Failed to parse multipart upload'));
      return;
    }

    if (!fileBuffer) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'No file uploaded. Send a multipart/form-data request with a ZIP file.'));
      return;
    }

    if (sizeLimitHit) {
      res.status(413).json(error(config.nodeId, 'SIZE_EXCEEDED',
        `Uploaded file exceeds limit of ${config.packageMaxSizeMb}MB`));
      return;
    }

    // Parse and validate ZIP
    let parsed;
    try {
      parsed = await parseZip(fileBuffer, { maxSizeMb: config.packageMaxSizeMb });
    } catch (e: unknown) {
      if (e instanceof ZipValidationError) {
        const statusMap: Record<string, number> = {
          SIZE_EXCEEDED: 413,
        };
        const status = statusMap[e.code] ?? 400;
        res.status(status).json(error(config.nodeId, e.code, e.message));
        return;
      }
      const msg = e instanceof Error ? e.message : String(e);
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', msg));
      return;
    }

    // Check max components
    if (parsed.components.length > config.packageMaxComponents) {
      res.status(413).json(error(config.nodeId, 'COMPONENT_LIMIT_EXCEEDED',
        `Package has ${parsed.components.length} components, max is ${config.packageMaxComponents}`));
      return;
    }

    // A hand-uploaded ZIP may carry a signature, and this road does not demand one: somebody moving
    // their own package between their own nodes should not need a peering first. What it will NOT do
    // is treat a signature it cannot check as proof — the provenance is recorded either way, with
    // `verifiedAt` saying which of the two happened, and a signature that resolves to a key we DO
    // know and then fails to verify is a refusal rather than a note.
    const upstream = await upstreamFromZip(parsed, peers);
    if (upstream === 'INVALID') {
      res.status(400).json(error(config.nodeId, 'INVALID_SIGNATURE',
        'That package has a signature from a node this one knows, and it does not check out against that node\'s key.'));
      return;
    }

    const out = await importParsedPackage({ storage, config },
      { owner }, { parsed, upstream, via: 'zip', dryRun: req.query.dry_run === 'true' });
    if (!out.ok) {
      res.status(out.status).json(writeRefusal(out));
      return;
    }
    if (out.dryRun) {
      res.json(dryRunAnswer(out.package, out.problems));
      return;
    }

    res.status(201).json(success(config.nodeId, out.package, [
      { description: 'View package', method: 'GET', url: `/v1/packages/${encodeURIComponent(out.package.packageGroupId)}` },
    ]));
  });

  // GET /v1/packages — list packages
  router.get('/v1/packages', singleQuery(config.nodeId, 'author', 'category', 'status', 'search'), async (req, res) => {
    // `for_sale=true`: the packages their authors sell to accounts here, as listings (no content but
    // the preview parts), each with its price and the checkout line that buys it.
    if (req.query.for_sale === 'true') {
      const sold = await listForSale(storage, {
        category: req.query.category as string | undefined,
        author: req.query.author as string | undefined,
        search: req.query.search as string | undefined,
        limit: wholeQuery(req.query.limit, 50),
        offset: wholeQuery(req.query.offset, 0),
      });
      res.json(success(config.nodeId, { packages: sold.packages, total: sold.total }));
      return;
    }
    const result = await listPackagesFor(storage, req.auth, {
      author: req.query.author as string | undefined,
      category: req.query.category as string | undefined,
      status: req.query.status as string | undefined,
      // No `visibility` from the query. It used to be forwarded and used as the filter, which on an
      // unauthenticated door meant `?visibility=private` listed every author's private packages with
      // their components. Dropped from the parameter list rather than ignored, here and in
      // openapi.yaml, because a parameter that silently does nothing is the next person's bug.
      search: req.query.search as string | undefined,
      limit: wholeQuery(req.query.limit, 50),
      offset: wholeQuery(req.query.offset, 0),
    });

    // No component content, and `places` on a package whose install makes shared places and workspaces
    // (services/packages/compose/package-list-rows.ts).
    res.json(success(config.nodeId, { packages: packageListRows(result.packages, await readerLanguage(req)), total: result.total }));
  });

  // POST /v1/packages — create package (first version)
  // `packages:write`, and it took a code review to notice it was missing. This door was cleared in
  // security/route-scope-exemptions.json on the grounds that the role check below made it
  // operator-only — a clearance whose own sentence stated the precondition it depended on ("if the
  // node is ever set to 'owner' this branch becomes a no-op"), and config.ts later defaulted
  // packageCreateRole to 'owner', which made it exactly that. The gate went on reporting green over
  // a door that had become open to any authenticated principal, while its siblings /v1/packages/
  // compose and /v1/packages/:groupId/versions carried the scope all along. That is what the triage
  // clock in scripts/inventory/triage-clock.ts now exists to catch. Since 2026-12-05 the word is
  // packages:publish, which packages:write covers (utils/scope-coverage.ts).
  router.post('/v1/packages', requireAuth(), requireScope('packages:publish'), async (req, res) => {
    const owner = req.auth!.owner;

    // The second, narrower question: an operator-only node restricts creation further. Left as
    // written — it is a deployment choice, and it is no longer the only thing on this door.
    const createRole = config.packageCreateRole ?? 'owner';
    if (createRole === 'operator' && !(await isOperatorCaller(storage, req.auth))) {
      res.status(403).json(error(config.nodeId, 'FORBIDDEN', 'Only operators can create packages'));
      return;
    }

    const { name, description, category, tags, visibility, status, components, manifest, changelog, catalog } = req.body ?? {};

    // A new group asked to be public asks the publish gate first; on an ask it is created private.
    const gate = packagePublishGate({ storage, config }, callerOf(req, config.nodeId, storage), req.auth?.app, visibility, undefined);
    if (gate.kind === 'refused') {
      res.status(gate.status).json(error(config.nodeId, gate.code, gate.message));
      return;
    }
    const out = await createPackageGroup({ storage, config }, { owner }, {
      name, description, category, tags, visibility: gate.visibility as string | undefined, status, components, manifest,
      changelog: typeof changelog === 'string' ? changelog : undefined, catalog, dryRun: req.body?.dry_run === true,
    });
    if (!out.ok) {
      res.status(out.status).json(writeRefusal(out));
      return;
    }
    // A dry run files no publish request: nothing was written for the owner to approve.
    if (out.dryRun) {
      res.json(dryRunAnswer(out.package, out.problems));
      return;
    }

    const packageGroupId = out.package.packageGroupId;
    const asked = gate.requester ? await filePackageAsks({ storage, config }, owner, gate.requester, [packageGroupId], gate.from) : packageGateWarnings(gate);
    res.status(asked.publish_request ? 202 : 201).json(success(config.nodeId, { ...out.package, ...asked }, [
      { description: 'Publish new version', method: 'POST', url: `/v1/packages/${encodeURIComponent(packageGroupId)}/versions` },
      { description: 'View package', method: 'GET', url: `/v1/packages/${encodeURIComponent(packageGroupId)}` },
    ]));
  });

  // POST /v1/packages/:groupId/propose — propose package as template for gallery
  router.post('/v1/packages/:groupId/propose', requireAuth(), requireRole('owner'), async (req, res) => {
    const groupId = decodeURIComponent(req.params.groupId as string);
    const accounts = await accountsNow(storage, req.auth!.owner);
    const ghii = await resolveGhii(storage, req.auth!.owner, config);

    // Verify the package has at least one published version
    const pkg = await storage.getLatestPublished(groupId);
    if (!pkg || !(await knownHere(req.auth, pkg))) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Package not found or has no published version'));
      return;
    }

    // Verify ownership
    if (pkg.authorGhii !== ghii) {
      res.status(403).json(error(config.nodeId, 'FORBIDDEN', 'Only the package author can propose it as a template'));
      return;
    }

    // Check for existing listing
    const existing = await storage.getListingByPackage(groupId);
    if (existing) {
      if (existing.status === 'listed') {
        res.status(400).json(error(config.nodeId, 'ALREADY_LISTED', 'This package is already listed in the template gallery'));
        return;
      }
      // Re-propose a previously rejected/suspended listing
      await storage.updateTemplateListing(existing.id, {
        status: 'pending_review',
        proposedAt: new Date().toISOString(),
        proposedBy: ghii,
        updatedAt: new Date().toISOString(),
      });
      emitChange('templates');
      res.json(success(config.nodeId, { listingId: existing.id, status: 'pending_review' }));
      return;
    }

    // Create new listing with pending_review status
    const now = new Date().toISOString();
    const record: TemplateListingRecord = {
      id: randomUUID(),
      packageGroupId: groupId,
      packageName: pkg.name,
      packageAuthor: pkg.author,
      publishedBy: req.auth!.owner,
      publishedByGhii: ghii,
      title: pkg.name,
      description: pkg.description,
      screenshots: [],
      category: pkg.category,
      tags: pkg.tags,
      featured: false,
      installCount: 0,
      rating: 0,
      reviewCount: 0,
      status: 'pending_review',
      createdAt: now,
      updatedAt: now,
      proposedAt: now,
      proposedBy: ghii,
    };

    const created = await accounts.write(() => storage.createTemplateListing(record));
    emitChange('templates');
    res.status(201).json(success(config.nodeId, { listingId: created.id, status: 'pending_review' }));
  });

  // ── Parameterized routes ─────────────────────────────────────────

  // POST /v1/packages/:groupId/versions — publish new version
  // A new version is a package write like the first one, so it asks what POST /v1/packages asks: the
  // packages:publish word (packages:write covers it) and, on a node that keeps package writes to
  // operators, the operator role. It asked app:write and no role, so an agent refused a package could
  // still publish versions of one.
  router.post('/v1/packages/:groupId/versions', requireAuth(), requireScope('packages:publish'), async (req, res) => {
    const groupId = decodeURIComponent(req.params.groupId as string);
    const owner = req.auth!.owner;
    if ((config.packageCreateRole ?? 'owner') === 'operator' && !(await isOperatorCaller(storage, req.auth))) {
      res.status(403).json(error(config.nodeId, 'FORBIDDEN', 'Only operators can publish package versions'));
      return;
    }
    const { changelog, components, manifest, status, catalog } = req.body ?? {};

    const out = await addPackageVersion({ storage, config }, { owner }, {
      groupId, changelog, components, manifest, status, catalog, dryRun: req.body?.dry_run === true,
    });
    if (!out.ok) {
      res.status(out.status).json(writeRefusal(out));
      return;
    }
    if (out.dryRun) {
      res.json(dryRunAnswer(out.package, out.problems));
      return;
    }

    res.status(201).json(success(config.nodeId, out.package, [
      { description: 'View version', method: 'GET', url: `/v1/packages/${encodeURIComponent(groupId)}/versions/${out.package.version}` },
    ]));
  });

  // GET /v1/packages/:groupId/versions/:version — get specific version
  router.get('/v1/packages/:groupId/versions/:version', async (req, res) => {
    const groupId = decodeURIComponent(req.params.groupId as string);
    const version = req.params.version as string;

    const pkg = await getPackageVersionFor(storage, groupId, version, req.auth, config);
    if (!pkg) {
      const unpaid = await listedSaleRefusal(storage, groupId, req.auth?.owner);
      if (unpaid) { res.status(unpaid.status).json(error(config.nodeId, unpaid.code, unpaid.message)); return; }
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Version ${version} not found for package ${groupId}`));
      return;
    }

    // `catalog`: the catalogue fields this version carries in its manifest (catalogue/package-catalog.ts),
    // so a publisher reads back what it wrote without parsing the manifest text.
    res.json(success(config.nodeId, { ...pkg, catalog: catalogOf(pkg.manifest) }));
  });

  // GET /v1/packages/:groupId/versions — list all versions
  router.get('/v1/packages/:groupId/versions', async (req, res) => {
    const groupId = decodeURIComponent(req.params.groupId as string);

    const result = await listPackageVersionsFor(storage, groupId, req.auth, {
      limit: wholeQuery(req.query.limit, 50),
      offset: wholeQuery(req.query.offset, 0),
    }, config);

    // No component content: one version's content is GET .../versions/:version.
    res.json(success(config.nodeId, { versions: result.versions.map(packageListRow), total: result.total }));
  });

  // GET /v1/packages/:groupId/export — export as ZIP bundle
  router.get('/v1/packages/:groupId/export', singleQuery(config.nodeId, 'version'), async (req, res) => {
    const groupId = decodeURIComponent(req.params.groupId as string);
    const versionParam = req.query.version as string | undefined;

    // A customer node's signed pull of a private package, on a node in the repository role
    // (services/packages/sale/package-entitlements.ts). An unsigned request is decided on visibility as before.
    const nodeRead = await resolveNodeRead(storage, config, peers, req.headers, groupId, versionParam);
    if (nodeRead.kind === 'refused') {
      res.status(nodeRead.status).json(error(config.nodeId, nodeRead.code, nodeRead.message));
      return;
    }
    const pkg = nodeRead.kind === 'served' ? nodeRead.pkg : versionParam
      ? await getPackageVersionFor(storage, groupId, versionParam, req.auth, config)
      : await getPackageFor(storage, groupId, req.auth, config);
    // What this repository served the node: its AIMEAT group owner's page shows it as "last pulled"
    // (services/packages/distribution/distribution-groups.ts). Nothing is read from the node.
    if (nodeRead.kind === 'served') {
      await storage.recordPackageServed({ nodeId: nodeRead.nodeId, packageGroupId: groupId, version: nodeRead.pkg.version, servedAt: new Date().toISOString() })
        .catch(err => logger.warn('Could not record the package version served to a node', { nodeId: nodeRead.nodeId, groupId, error: String(err) }));
    }

    if (!pkg) {
      const unpaid = await listedSaleRefusal(storage, groupId, req.auth?.owner);
      if (unpaid) { res.status(unpaid.status).json(error(config.nodeId, unpaid.code, unpaid.message)); return; }
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Package not found: ${groupId}`));
      return;
    }

    // Build ZIP bundle, carrying this node's signed statement about the version when it has a key
    // of its own. That statement is what lets another node install this without trusting the
    // transport: the signature covers the component digests, so a byte changed anywhere on the way
    // is a refusal there rather than a silent install.
    const zip = await buildZip(pkg, await attestationFor(storage, config, pkg));
    const filename = `${pkg.name}-${pkg.version}.zip`;
    res.set({
      'Content-Type': 'application/zip',
      'Content-Disposition': attachmentDisposition(filename),
      'Content-Length': String(zip.length),
    });
    res.send(zip);
  });

  // GET /v1/packages/:groupId/upstream-check — is there a newer version where this came from?
  //
  // Reads the source node's signed statement rather than downloading the archive, so this is cheap
  // enough to ask often. Writes nothing: applying is a separate act, because bringing somebody
  // else's code onto your node is a decision and not a refresh.
  //
  // `packages:write` on a route that writes nothing, for the reason the scope map gives beside
  // the audit action of aimeat_app_manage: the package domain offers the owner one word, and there is no `packages:read`
  // for anybody to grant. An agent that may pull a package may ask whether a newer one exists; an
  // agent that may not, has no business making this node reach out to another one on its behalf.
  router.get('/v1/packages/:groupId/upstream-check', requireAuth(), requireScope('packages:write'), async (req, res) => {
    const groupId = decodeURIComponent(req.params.groupId as string);
    const pkg = await getPackageFor(storage, groupId, req.auth!.owner);
    if (!pkg) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Package not found: ${groupId}`));
      return;
    }
    if (pkg.author !== req.auth!.owner) {
      res.status(403).json(error(config.nodeId, 'FORBIDDEN', 'Only the package author can check its upstream'));
      return;
    }
    if (!pkg.upstream) {
      res.json(success(config.nodeId, { hasUpstream: false, updateAvailable: false }));
      return;
    }

    const out = await checkUpstream({ storage, config, peers }, pkg);
    res.status(out.ok ? 200 : out.status).json(out.ok
      ? success(config.nodeId, out.answer, [
        {
          description: 'Pull the newer version',
          method: 'POST',
          url: '/v1/federation/packages/pull',
        },
      ])
      : error(config.nodeId, out.code, out.message));
  });

  // GET /v1/packages/:groupId — get latest published version
  router.get('/v1/packages/:groupId', async (req, res) => {
    const groupId = decodeURIComponent(req.params.groupId as string);

    const pkg = await getPackageFor(storage, groupId, req.auth, config);
    // A package its author sells: a reader with no purchase gets its listing (no content but the
    // preview parts), the price and the line that buys it; a buyer, the author and the operator get
    // the package with the sale beside it (services/packages/sale/package-account-sale.ts).
    const sale = await readAccountSale(storage, groupId);
    if (!pkg) {
      const listed = await listingFor(storage, groupId);
      if (listed) {
        res.json(success(config.nodeId, listed.listing, [
          { description: 'Buy it: open a checkout with this line', method: 'POST', url: '/v1/commerce/checkout-sessions' },
        ]));
        return;
      }
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Package not found: ${groupId}`));
      return;
    }

    // The "what you get" sheet travels with the record, so the page and an AI read the same thing
    // before installing (services/packages/compose/package-sheet.ts).
    res.json(success(config.nodeId, { ...pkg, catalog: catalogOf(pkg.manifest), sheet: packageSheet(pkg, config, await readerLanguage(req)), ...(sale ? { sale: saleView(sale), entitled: true } : {}) }, [
      { description: 'List all versions', method: 'GET', url: `/v1/packages/${encodeURIComponent(groupId)}/versions` },
      { description: 'Export as ZIP', method: 'GET', url: `/v1/packages/${encodeURIComponent(groupId)}/export` },
    ]));
  });

  // PATCH /v1/packages/:groupId/versions/:version — update version status
  // packages:publish, or app:write, the word these three metadata routes asked before 2026-12-05.
  router.patch('/v1/packages/:groupId/versions/:version', requireAuth(), requireAnyScope('packages:publish', 'app:write'), async (req, res) => {
    const groupId = decodeURIComponent(req.params.groupId as string);
    const version = req.params.version as string;
    const { status } = req.body ?? {};

    const out = await setPackageVersionStatus({ storage, config },
      { owner: req.auth!.owner, isOperator: await isOperatorCaller(storage, req.auth) }, { groupId, version, status });
    if (!out.ok) {
      res.status(out.status).json(error(config.nodeId, out.code, out.message));
      return;
    }

    res.json(success(config.nodeId, out.package));
  });

  // PATCH /v1/packages/:groupId/status — publish, unpublish or archive, naming the version or not.
  //
  // WHY THIS EXISTS BESIDE THE VERSION-LEVEL PATCH ABOVE. A package is created private, and the only
  // door that could make one installable demanded an exact version string in the path — which the
  // caller has to have listed the group to learn. "Publish it" means the newest version, and a tool
  // that cannot express that could not be given the same parameters on all three MCP surfaces. The
  // version-level route stays: naming the exact version is the right act when an older one is being
  // archived.
  router.patch('/v1/packages/:groupId/status', requireAuth(), requireAnyScope('packages:publish', 'app:write'), async (req, res) => {
    const groupId = decodeURIComponent(req.params.groupId as string);
    const { status, version } = req.body ?? {};

    const out = await setPackageVersionStatus({ storage, config },
      { owner: req.auth!.owner, isOperator: await isOperatorCaller(storage, req.auth) }, { groupId, version, status });
    if (!out.ok) {
      res.status(out.status).json(error(config.nodeId, out.code, out.message));
      return;
    }

    res.json(success(config.nodeId, out.package, [
      { description: 'Install it', method: 'POST', url: `/v1/packages/${encodeURIComponent(groupId)}/install` },
    ]));
  });

  // POST /v1/packages/:groupId/versions/:version/withdraw — take a bad version back from every node
  // that has it, with a reason (services/packages/compose/package-withdrawals.ts). The author or an operator.
  router.post('/v1/packages/:groupId/versions/:version/withdraw', requireAuth(), requireScope('packages:publish'), async (req, res) => {
    const groupId = decodeURIComponent(req.params.groupId as string);
    const out = await withdrawVersion({ storage, config, scheduler: nodeContext().scheduler },
      { owner: req.auth!.owner, isOperator: await isOperatorCaller(storage, req.auth) },
      { groupId, version: req.params.version as string, reason: (req.body ?? {}).reason });
    if (!out.ok) {
      res.status(out.status).json(error(config.nodeId, out.code, out.message));
      return;
    }
    res.json(success(config.nodeId, { withdrawal: out.withdrawal, copies_here: out.copies_here }, [
      { description: 'Publish a fixed version', method: 'POST', url: `/v1/packages/${encodeURIComponent(groupId)}/versions` },
    ]));
  });

  // PATCH /v1/packages/:groupId — update group metadata (all versions)
  router.patch('/v1/packages/:groupId', requireAuth(), requireAnyScope('packages:publish', 'app:write'), async (req, res) => {
    const groupId = decodeURIComponent(req.params.groupId as string);
    const owner = req.auth!.owner;
    const { description, tags, visibility } = req.body ?? {};

    // Making the group public asks the node's publish gate (plan doc-mvcn6c7e4e5q, V4): on an ask the
    // group keeps its visibility, the rest of the change is written, and the request is filed after.
    const current = (await storage.listVersions(groupId, 1, 0)).versions[0];
    const gate = packagePublishGate({ storage, config }, callerOf(req, config.nodeId, storage), req.auth?.app, visibility, current?.visibility);
    if (gate.kind === 'refused') {
      res.status(gate.status).json(error(config.nodeId, gate.code, gate.message));
      return;
    }

    // The author check, the visibility check and the write on every version: services/packages/compose/package-create.ts.
    const out = await updatePackageGroup({ storage, config }, { owner }, {
      // gate.visibility: the one asked, or 'members' on a node closed to strangers (plan V1.6).
      groupId, description, tags, visibility: gate.requester ? undefined : gate.visibility as string | undefined,
    });
    if (!out.ok) {
      res.status(out.status).json(error(config.nodeId, out.code, out.message));
      return;
    }
    const asked = gate.requester ? await filePackageAsks({ storage, config }, owner, gate.requester, [groupId], gate.from) : packageGateWarnings(gate);
    // 202 when the group kept its visibility and making it public waits for the owner.
    res.status(asked.publish_request ? 202 : 200).json(success(config.nodeId, { ...out.package, ...asked }));
  });

  // DELETE /v1/packages/:groupId — archive ALL versions of a package group
  // Used by the profile UI's "Delete" button on own packages. Author-only.
  // Does not touch installed instances; only removes the package source itself
  // from the gallery / browse listings.
  router.delete('/v1/packages/:groupId', requireAuth(), requireScope('app:manage'), async (req, res) => {
    const groupId = decodeURIComponent(req.params.groupId as string);
    const owner = req.auth!.owner;

    // Find any version to verify ownership. Try the latest published first,
    // then fall back to any version (drafts/archived) in the group.
    let pkg = await storage.getLatestPublished(groupId);
    if (!pkg) {
      const list = await storage.listVersions(groupId, 1, 0);
      pkg = list.versions[0] ?? null;
    }
    if (!pkg || !(await knownHere(req.auth, pkg))) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Package not found: ${groupId}`));
      return;
    }
    if (pkg.author !== owner) {
      res.status(403).json(error(config.nodeId, 'FORBIDDEN', 'Only the package author can delete the package'));
      return;
    }

    const count = await storage.archivePackageGroup(groupId);
    res.json(success(config.nodeId, {
      archived: true,
      groupId,
      versionsArchived: count,
    }, [
      { description: 'Browse remaining packages', method: 'GET', url: '/v1/packages' },
    ]));
    emitChange('packages');
  });

  // DELETE /v1/packages/:groupId/versions/:version — archive version
  router.delete('/v1/packages/:groupId/versions/:version', requireAuth(), requireScope('app:manage'), async (req, res) => {
    const groupId = decodeURIComponent(req.params.groupId as string);
    const version = req.params.version as string;
    const owner = req.auth!.owner;

    const pkg = await storage.getPackageByGroupAndVersion(groupId, version);
    if (!pkg || !(await knownHere(req.auth, pkg))) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Version ${version} not found for package ${groupId}`));
      return;
    }
    if (pkg.author !== owner) {
      res.status(403).json(error(config.nodeId, 'FORBIDDEN', 'Only the package author can archive versions'));
      return;
    }

    const archived = await storage.archivePackage(pkg.id);
    if (!archived) {
      res.status(500).json(error(config.nodeId, 'ARCHIVE_FAILED', 'Failed to archive package version'));
      return;
    }

    res.json(success(config.nodeId, { archived: true, id: pkg.id, version }, [
      { description: 'List remaining versions', method: 'GET', url: `/v1/packages/${encodeURIComponent(groupId)}/versions` },
    ]));
    emitChange('packages');
  });

  return router;
}

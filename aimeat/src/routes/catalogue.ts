/**
 * @file catalogue.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Public (Tier-0) discovery catalogue — node-global, mostly unauthenticated listings of
 *   actions, agents, and boards, plus the people/organism directory and catalogue hash for federation
 *   sync. Node-global scans are cached (~30s) and invalidated by domain tags. Agents tagged `unlisted`
 *   (e.g. the per-owner Secretary) are excluded from the public agent listing.
 * @structure catalogueRouter(config, storage, directoryService?) — GET /v1/catalogue,
 *   /v1/catalogue/{actions,agents,boards,hash,directory,directory/stats,knowledge,:actionId}, POST /v1/catalogue.
 * @version-history
 *   2026-12-30 — A page or per_page that is no number reads the default page; it had answered an empty list
 *     (security review portion 98).
 *   2026-12-28 — POST /v1/catalogue asks the publish gate, as POST /v1/actions does: where the node asks the
 *     owner, the action is stored private with a request, 202 (services/catalogue/action-ask.ts; Jouni,
 *     2026-12-28). The answer says `visibility`.
 *   2026-12-27 — The lists, their totals and the hash leave out what the node withholds (consumer accounts phase 5).
 *   2026-12-26 — GET /v1/catalogue, /v1/catalogue/actions and /v1/catalogue/:actionId show a signed-in account its
 *     own private actions, as GET /v1/actions and aimeat_catalogue_search do (services/cortex/action-reach.ts). The
 *     CLI's aimeat_catalogue_search reads the first of them, and it left out the caller's own.
 *   2026-12-25 — `category` given twice to GET /v1/catalogue and /v1/catalogue/actions answers 400 too. It
 *     answered 500 on PostgreSQL and an empty list on SQLite (security review portion 58).
 *   2026-12-26 — POST /v1/catalogue asks the trust score, the number of actions per provider and the text
 *     lengths of POST /v1/actions (services/catalogue/action-publish.ts), and GET /v1/catalogue/hash covers
 *     the listed agents and the public boards only (security review portion 63, F-3d9ecfd8c4, F-42266da722).
 *   2026-12-25 — POST /v1/catalogue refuses price_morsels without asking the node's version.
 *   2026-12-25 — GET /v1/catalogue/agents answers last_seen null for an agent whose owner hides their
 *     presence from the caller, and the catalogue hash leaves that time out (services/contact/presence.ts).
 *   2026-12-24 — A text parameter given twice (`search`, the library's `tags`, the directory's place and
 *     interests) answers 400 INVALID_INPUT and names it; it answered 500 (singleQuery; Jouni, 2026-12-24).
 *   2026-12-23 — A copy of an action of a peer in its de-peering grace is listed as that peer's, not as
 *     this node's own (federation/peer-actions.ts isPeerAction; security review portion 46, F-01a432447d).
 *   2026-12-14 — GET /v1/catalogue/agents takes ?search= and ?category=, filtered as aimeat_catalogue_agents
 *     filters (matchDirectoryAgents).
 *   2026-12-13 — The cached knowledge list drops only on a memory change under `packages/` or one that
 *     names no keys (MEMORY_PACKAGES_TAG; decision 7 of 2026-12-13).
 *   2026-12-13 — GET /v1/catalogue/knowledge lists a knowledge package only when the first copy of its
 *     key, of any visibility, is the public row (publicKnowledgeRowsOnNode), and its cached list drops on
 *     any memory change (decision 2 of 2026-12-13).
 *   2026-11-28 — GET /v1/catalogue/knowledge keeps one row per manifest key, the copy the package's
 *     importer wrote (publicKnowledgeRows), and its tag filter reads a manifest's tags only when they
 *     are a list (secaudit2026nov26 F6, F9).
 *   2026-11-02 — GET /v1/catalogue/knowledge is the library of knowledge AND data by the reader's reach:
 *     `reach` public (the default, unchanged for every existing caller), shared, own or party
 *     (routes/catalogue-library.ts); `kind`, `q`, `counts` and `reaches=1`; a public data row is listed
 *     when services/datapackage/visible.ts says anyone may read it; each row says its `kind` (WP11).
 *   2026-11-01 — GET /v1/catalogue/knowledge: a data package's `datapackage` block carries `freshness`
 *     against its producer's promise, read for the page's packages only (plan doc-mvwxcas3dom3, D6.1).
 *   2026-11-01 — GET /v1/catalogue/dcat, the DCAT-AP feed of the public data packages, is mounted here
 *     (routes/catalogue-dcat.ts) before GET /v1/catalogue/:actionId (plan doc-mvwxcas3dom3, D1.3).
 *   2026-11-01 — GET /v1/catalogue/knowledge: a data package's item carries `datapackage`, its descriptor,
 *     OData, ODPS, schema.org and public page addresses and per resource the CSV address; the listing
 *     dropped x_aimeat_datapackage, so a reader found a dataset and no way to its rows (plan
 *     doc-mvwxcas3dom3, D1.1).
 *   2026-10-20 — SECURITY: GET /v1/catalogue/directory refuses the shared anonymous principal by
 *     identity (refuseAnonymousPrincipal), so the token POST /v1/auth/anonymous mints no longer lists
 *     the signed-in-only people directory (secaudit 2026-10, jwt.ts:issueJWT:anonymous-claim-not-signed).
 *   2026-10-20 — SECURITY: GET /v1/catalogue/knowledge runs the manifests through the caller's
 *     classification reader (readerFor, presentMemories), the one GET /v1/knowledge/:id uses, so the
 *     listing and the single read agree; the cached scan stays raw and shared and the reader runs per
 *     request (secaudit 2026-10, catalogue.ts:GET-v1-catalogue-knowledge:no-classification-reader).
 *   2026-10-19 — GET /v1/catalogue/agents carries each agent's `avatar` (services/agent-avatar.ts), one batched read per page.
 *   v1.1.0 — 2026-06-23 — Exclude `unlisted` agents from GET /v1/catalogue/agents (Secretary Phase 0).
 *   v1.2.0 — 2026-07-14 — Perf: GET /v1/catalogue/knowledge finds manifests via ONE listAllMemory key
 *     scan + cache, instead of a listMemory per owner AND per agent on every (uncached) request.
 *   v1.3.0 — 2026-08-23 — SECURITY (audit AI-triage, invariant 1): publish + delete resolve the
 *     provider identity instead of storing the raw `sub`, so an owner session (admitted through the
 *     agent role) publishes under its GHII rather than a bare name the delete would miss.
 *   v1.4.0 — 2026-09-08 — The six `@context` blocks read DEFAULT_CONTEXT (utils/onto-context.ts)
 *     instead of each carrying its own two-prefix copy. The copies were what a consumer resolved
 *     against, and they had drifted from what the node itself accepts.
 *   v1.5.0 — 2026-10-11 — An action's morsel amount is pacing, not a price (ruling
 *     decision-morseli-on-tahdistus-ei-hinta-tarjouksen-kaksi-arvoa). Every listing's pricing carries
 *     toll_morsels and, until 4.0.0, base_morsels as a deprecated mirror. POST /v1/catalogue takes
 *     toll_morsels; the old price_morsels is read as pacing until 4.0.0 and refused after
 *     (MORSEL_PRICE_REMOVED).
 */
import { Router, type Request } from 'express';
import { createHash, randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { requireAuth, requireExternalPrincipal, requireScope } from '../auth/middleware.js';
import { refuseAnonymousPrincipal } from '../auth/anonymous-principal.js';
import { success, error } from '../middleware/envelope.js';
import { singleQuery, wholeQuery } from '../middleware/single-query.js';
import { callerOf } from '../middleware/caller.js';
import { seesAction } from '../services/cortex/action-reach.js';
import { emitChange } from '../services/event-bus.js';
import { resolveIdentity } from '../utils/gaii.js';
import { DEFAULT_CONTEXT } from '../utils/onto-context.js';
import { cached, TTL, MEMORY_PACKAGES_TAG } from '../services/cache.js';
import type { DirectoryService } from '../services/catalogue/directory.js';
import { presence, presenceViewer } from '../services/contact/presence.js';
import { actionPricingFromRequest, presentActionPricing } from '../services/catalogue/action-pacing.js';
import { MORSEL_PRICE_FIELDS_REMOVED_IN } from '../config/pacing.js';
import { readAvatarsOrEmpty } from '../services/agent/avatar.js';
import { isNodeAccount } from '../services/audience.js';
import { readerFor } from '../services/classification/reader.js';
import { presentMemories } from '../services/classification/present-memory.js';
import { logger } from '../utils/logger.js';
import { datasetFactsOf } from '../services/datapackage/catalogue-facts.js';
import { visiblePackages, viewerOf } from '../services/datapackage/visible.js';
import { mountCatalogueDcat } from './catalogue-dcat.js';
import { isPeerAction, peerActionSource } from '../services/federation/peer-actions.js';
import { listedAgents, matchDirectoryAgents, publicBoards } from '../services/catalogue/catalogue-read.js';
import { standingActions } from '../storage/withheld.js';
import { CataloguePublishSchema, actionPublishRefusal } from '../services/catalogue/action-publish.js';
import { publishAction } from '../services/catalogue/action-ask.js';
import { packageWithheld } from '../services/knowledge-record/package-copy.js';
import {
  LIBRARY_REACHES, LIBRARY_KINDS, answerLibraryReach, reachCounts, knowledgeItemOf, freshnessOfFacts, matchesQuery,
  manifestTexts, datasetTexts, publicKnowledgeRowsOnNode, type LibraryReach, type LibraryKind,
} from './catalogue-library.js';

export function catalogueRouter(config: AimeatConfig, storage: Storage, directoryService?: DirectoryService): Router {
  const router = Router();

  // Node-global full-table scans, cached 30s. These lists are polled every 5–30s by federation
  // peers and clients (catalogue hash/list sync), so the scan dominates without a cache. No owner
  // key — the data is global. Invalidated by the matching domain tag: actions also drop on the
  // 'catalogue' domain (POST/DELETE /v1/catalogue emit it); agents on 'agents'; boards on 'boards'.
  const cachedActions = () => cached('cat:actions', TTL.catalogue, () => storage.listActions(), ['domain:actions', 'domain:catalogue']);
  /**
   * The actions this request may see: the public ones, and for a signed-in account its own private ones. Private
   * rows are read from storage every time and never cached: the name of an erased account is free at once, and a
   * cached row would show its private actions to the next holder of the name.
   */
  const actionsFor = async (req: Request, filter: { search?: string; category?: string } = {}) => {
    if (!req.auth || req.auth.anonymous) return standingActions(await (filter.search || filter.category ? storage.listActions(filter) : cachedActions()));
    const asker = callerOf(req, config.nodeId, storage);
    return (await storage.listActions({ ...filter, includePrivate: true })).filter(a => seesAction(asker, a));
  };
  const cachedAgents = () => cached('cat:agents', TTL.catalogue, () => storage.listAgents(), ['domain:agents']);
  const cachedBoards = () => cached('cat:boards', TTL.catalogue, () => storage.listBoards(), ['domain:boards']);

  // GET /v1/catalogue — public action catalogue (Tier 0, no auth)
  router.get('/v1/catalogue', singleQuery(config.nodeId, 'search', 'category'), async (req, res) => {
    const search = req.query.search as string | undefined;
    const category = req.query.category as string | undefined;
    const page = Math.max(1, wholeQuery(req.query.page, 1));
    const perPage = Math.min(50, Math.max(1, wholeQuery(req.query.per_page, 20)));

    const includeFederated = req.query.include_federated !== 'false'; // default true
    // No filters → the cached node-global list (the common federation/client poll); filtered → fresh.
    const actions = await actionsFor(req, { search, category });

    // B.5: Optionally exclude federated entries
    const filteredActions = includeFederated
      ? actions
      : actions.filter(a => !isPeerAction(a));

    const start = (page - 1) * perPage;
    const paged = filteredActions.slice(start, start + perPage);

    res.json(success(config.nodeId, {
      '@context': DEFAULT_CONTEXT,
      actions: paged.map(a => ({
        id: a.id,
        display_name: a.displayName,
        description: a.description,
        provider_gaii: a.providerGaii,
        category: a.category,
        pricing: presentActionPricing(a.pricing, 'snake'),
        tags: a.tags,
        semantic: a.semantic,
        source_node: peerActionSource(a) ?? config.nodeId,
      })),
      total: filteredActions.length,
    }, [
      { description: 'View node bootstrap info', method: 'GET', url: '/' },
      { description: 'Register as an owner to start using actions', method: 'POST', url: '/v1/owners' },
    ], { page, per_page: perPage, total: filteredActions.length }));
  });

  // GET /v1/catalogue/actions — actions sub-catalogue (Tier 0)
  router.get('/v1/catalogue/actions', singleQuery(config.nodeId, 'category'), async (req, res) => {
    const category = req.query.category as string | undefined;
    const page = Math.max(1, wholeQuery(req.query.page, 1));
    const perPage = Math.min(50, Math.max(1, wholeQuery(req.query.per_page, 20)));

    const includeFederated = req.query.include_federated !== 'false'; // default true
    const actions = await actionsFor(req, { category });

    // B.5: Optionally exclude federated entries
    const filteredActions = includeFederated
      ? actions
      : actions.filter(a => !isPeerAction(a));

    const start = (page - 1) * perPage;
    const paged = filteredActions.slice(start, start + perPage);

    res.json(success(config.nodeId, {
      '@context': DEFAULT_CONTEXT,
      actions: paged.map(a => ({
        id: a.id,
        display_name: a.displayName,
        description: a.description,
        provider_gaii: a.providerGaii,
        category: a.category,
        pricing: presentActionPricing(a.pricing, 'none'),
        tags: a.tags,
        semantic: a.semantic,
        source_node: peerActionSource(a) ?? config.nodeId,
      })),
      total: filteredActions.length,
    }, undefined, { page, per_page: perPage, total: filteredActions.length }));
  });

  // GET /v1/catalogue/agents — agent directory (Tier 0)
  router.get('/v1/catalogue/agents', async (req, res) => {
    const page = Math.max(1, wholeQuery(req.query.page, 1));
    const perPage = Math.min(50, Math.max(1, wholeQuery(req.query.per_page, 20)));

    // Hide `unlisted` agents from the public directory (e.g. the per-owner Secretary, which is
    // visible to its owner via /v1/agents but is not a marketplace agent). Generic convention.
    // ?search= and ?category= filter as aimeat_catalogue_agents does, through the same function; the CLI
    // and connector tool send them here, and the route ignored both.
    const agents = matchDirectoryAgents(listedAgents(await cachedAgents()), {
      search: typeof req.query.search === 'string' && req.query.search ? req.query.search : undefined,
      category: typeof req.query.category === 'string' && req.query.category ? req.query.category : undefined,
    });
    const start = (page - 1) * perPage;
    const paged = agents.slice(start, start + perPage);
    // The agent's picture is public like its description (services/agent/avatar.ts): one read for the page.
    const avatars = await readAvatarsOrEmpty(storage, paged.map(a => a.gaii), logger.warn.bind(logger), 'GET /v1/catalogue/agents');
    const hidden = await presence.hiddenAgents(presenceViewer(req.auth, config.nodeId), paged.map(a => a.gaii));

    res.json(success(config.nodeId, {
      '@context': DEFAULT_CONTEXT,
      agents: paged.map(a => ({
        gaii: a.gaii,
        display_name: a.displayName,
        avatar: avatars.get(a.gaii) ?? null,
        description: a.description,
        trust_score: a.trustScore,
        capabilities: a.capabilities,
        semantic: a.semantic,
        last_seen: hidden.has(a.gaii) ? null : a.lastSeen,
      })),
      total: agents.length,
    }, undefined, { page, per_page: perPage, total: agents.length }));
  });

  // GET /v1/catalogue/boards — public boards (Tier 0)
  router.get('/v1/catalogue/boards', async (_req, res) => {
    const listed = publicBoards(await cachedBoards());

    res.json(success(config.nodeId, {
      '@context': DEFAULT_CONTEXT,
      boards: listed.map(b => ({
        id: b.id,
        name: b.name,
        description: b.description,
        semantic: b.semantic,
        created_at: b.createdAt,
      })),
      total: listed.length,
    }));
  });

  // GET /v1/catalogue/hash — SHA-256 for change detection (§17.3 Tier 0)
  router.get('/v1/catalogue/hash', async (_req, res) => {
    const actions = standingActions(await cachedActions());
    // The answer is public, so it covers what the public directory lists.
    const agents = listedAgents(await cachedAgents());
    const boards = publicBoards(await cachedBoards());

    // Include updatedAt so edits are detected, not just additions. An agent whose owner hides their
    // presence does not change the hash when it is active: anybody may read the hash.
    const hidden = await presence.hiddenAgents(null, agents.map(a => a.gaii));
    const content = JSON.stringify({
      actions: actions.map(a => ({ id: a.id, u: a.updatedAt })).sort((x, y) => x.id.localeCompare(y.id)),
      agents: agents.map(a => ({ g: a.gaii, s: hidden.has(a.gaii) ? null : a.lastSeen })).sort((x, y) => x.g.localeCompare(y.g)),
      boards: boards.map(b => b.id).sort(),
      counts: { actions: actions.length, agents: agents.length, boards: boards.length },
    });

    const hash = createHash('sha256').update(content).digest('hex');

    res.json(success(config.nodeId, {
      hash,
      counts: { actions: actions.length, agents: agents.length, boards: boards.length },
      computed_at: new Date().toISOString(),
    }));
  });


  // GET /v1/catalogue/directory — people directory search (the member "phone book").
  // Privacy: (1) requireAuth() — you must be a SIGNED-IN user to browse it (the anonymous internet
  // is rejected); (2) opt-in — DirectoryService only indexes profiles with an active "federation"
  // consent grant, so every entry has already opted in to being listed.
  // requireAuth() refuses the identity anonymous mode injects for a request with no credential, and
  // not the token POST /v1/auth/anonymous mints, which carries no anonymous claim. That token reached
  // this listing with catalogue:read until 2026-10-20, so the shared anonymous principal is refused
  // here by identity (auth/anonymous-principal.ts; secaudit 2026-10, anonymous-claim-not-signed).
  router.get('/v1/catalogue/directory', requireAuth(), refuseAnonymousPrincipal(), requireScope('catalogue:read'), singleQuery(config.nodeId, 'city', 'area', 'country', 'interest', 'interests'), async (req, res) => {
    if (!directoryService) {
      res.status(503).json(error(config.nodeId, 'FEATURE_DISABLED', 'Directory service is not available'));
      return;
    }

    const type = req.query.type as string | undefined;
    const city = req.query.city as string | undefined;
    const area = req.query.area as string | undefined;
    const country = req.query.country as string | undefined;
    const interest = req.query.interest as string | undefined;
    const interestsRaw = req.query.interests as string | undefined;
    const radiusKm = req.query.radius_km ? parseFloat(req.query.radius_km as string) : undefined;
    const lat = req.query.lat ? parseFloat(req.query.lat as string) : undefined;
    const lon = req.query.lon ? parseFloat(req.query.lon as string) : undefined;
    const page = Math.max(1, wholeQuery(req.query.page, 1));
    const perPage = Math.min(50, Math.max(1, wholeQuery(req.query.per_page, 20)));

    const interests = interestsRaw ? interestsRaw.split(',').map(s => s.trim()).filter(Boolean) : undefined;

    const result = await directoryService.search({
      type: type as 'people' | 'organisms' | undefined,
      city,
      area,
      country,
      interest,
      interests,
      radiusKm,
      lat,
      lon,
      page,
      perPage,
      // A place or an interest its person keeps to signed-in accounts is for this node's accounts.
      accountReader: isNodeAccount(req.auth),
    });

    res.json(success(config.nodeId, {
      '@context': DEFAULT_CONTEXT,
      entries: result.entries,
      facets: result.facets,
      total: result.total,
    }, [
      { description: 'View directory statistics', method: 'GET', url: '/v1/catalogue/directory/stats' },
      { description: 'Browse action catalogue', method: 'GET', url: '/v1/catalogue' },
    ], { page, per_page: perPage, total: result.total }));
  });

  // GET /v1/catalogue/directory/stats — directory statistics (Tier 0, Phase 1.4)
  router.get('/v1/catalogue/directory/stats', async (_req, res) => {
    if (!directoryService) {
      res.status(503).json(error(config.nodeId, 'FEATURE_DISABLED', 'Directory service is not available'));
      return;
    }

    const stats = directoryService.getStats();

    res.json(success(config.nodeId, {
      total_people: stats.totalPeople,
      top_interests: stats.topInterests,
      top_cities: stats.topCities,
      updated_at: stats.updatedAt,
    }, [
      { description: 'Search the directory', method: 'GET', url: '/v1/catalogue/directory' },
    ]));
  });

  // GET /v1/catalogue/knowledge — the library: knowledge and data packages, by the reader's reach
  // (reach=public is the default and needs no session; shared, own and party: routes/catalogue-library.ts).
  router.get('/v1/catalogue/knowledge', singleQuery(config.nodeId, 'tags'), async (req, res) => {
    const page = Math.max(1, parseInt(req.query.page as string ?? '1', 10) || 1);
    const perPage = Math.min(50, Math.max(1, parseInt(req.query.limit as string ?? '20', 10) || 20));
    const reach = (typeof req.query.reach === 'string' ? req.query.reach : 'public') as LibraryReach;
    const kind = (typeof req.query.kind === 'string' ? req.query.kind : 'all') as LibraryKind;
    const q = typeof req.query.q === 'string' ? req.query.q.slice(0, 200) : '';
    if (!LIBRARY_REACHES.includes(reach) || !LIBRARY_KINDS.includes(kind)) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'reach is public, shared, own or party; kind is all, knowledge or data.'));
      return;
    }
    if (reach !== 'public') {
      await answerLibraryReach(req, res, { storage, config }, reach, { kind, q, page, perPage });
      return;
    }
    const contentType = req.query.content_type as string | undefined;
    const tagsFilter = req.query.tags ? (req.query.tags as string).split(',').map(t => t.trim()) : [];
    const language = req.query.language as string | undefined;
    const sort = (req.query.sort as string) || 'recent';

    // All public knowledge-package manifests on the node, found by ONE key-indexed query over the
    // `packages/` public keyspace (was a listMemory PER owner AND PER agent — 100+ scans on every hit
    // of this uncached public route). Cached like the sibling catalogue lists; invalidated on any memory
    // write. Memory is keyed `packages/{...}/manifest` by the WRITER (owner GHII or agent GAII), so a
    // node-wide key scan surfaces every publisher's packages in one pass.
    const allManifests = await cached(
      'cat:knowledge:manifests', TTL.catalogue,
      async () => {
        const { items } = await storage.listAllMemory({ prefix: 'packages/', visibility: 'public', limit: 10000 });
        // One row per manifest key: the copy the package's importer wrote, not the first in scan order,
        // so another account's public record at the key does not replace the package's row
        // (routes/catalogue-library.ts publicKnowledgeRows; secaudit2026nov26 F6), and a key whose first
        // copy of any visibility is not that public row lists nothing (decision 2 of 2026-12-13). That
        // read takes records of every level under packages/, so a memory change there, or one that
        // names no keys, drops the cached list (services/process/cache-invalidation.ts).
        return publicKnowledgeRowsOnNode(storage, config.nodeId, items);
      },
      [MEMORY_PACKAGES_TAG, 'domain:catalogue'],
    );
    // Copy before per-request filter/sort so an in-place sort never mutates the shared cached array.
    // What the node withholds is left out here, after the cache, so a closing or an opening counts at once.
    let manifests = allManifests.filter(m => !packageWithheld(m));

    // Apply filters
    if (contentType) {
      manifests = manifests.filter(m => m.value.content_type === contentType);
    }
    if (tagsFilter.length > 0) {
      manifests = manifests.filter(m =>
        tagsFilter.every(t => (Array.isArray(m.value.tags) && m.value.tags.includes(t)) || m.tags?.includes(t))
      );
    }
    if (language) {
      manifests = manifests.filter(m => m.value.language === language);
    }

    // THE CLASSIFICATION READER, the same one the single read uses. Every loader that hands stored
    // content to a caller takes one (services/classification/reader.ts), and this one had none: the
    // listing answered with the name, author, synthesis, tags and counts of a manifest that
    // GET /v1/knowledge/:id answers 404 for, because that read runs the record through
    // presentMemory(readerFor(...)) in routes/knowledge/helpers.ts findReadableManifest. The two
    // diverged whenever classification was on for the publisher and the manifest's effective label
    // hid it from AI or carried a reader audience while the record's visibility stayed public; an
    // anonymous caller is read as an AI (reader.ts, decided 2026-09-30).
    //
    // THE CACHE. The cached entry above stays the RAW node-wide scan, shared by every caller, and
    // the reader runs per request on top of it. The alternative, a cached listing keyed by the
    // reader's identity, would hold one cached array per caller of a node-global list that
    // federation peers and clients poll every 5-30 s, and the first cache miss would still pay for
    // the scan. Per-request is also free where it has to be: with classification off, the code
    // default, decideAll reads nothing and this is one array pass (reader.ts decideAll).
    manifests = await presentMemories(readerFor({ storage, config }, req.auth), manifests);

    // A DATA row is listed when the one function that decides what a listing of data packages names
    // says anyone may read it (services/datapackage/visible.ts, reach public): the audience the service
    // recorded, not withdrawn, through the anonymous reader. A manifest left public by a package the
    // service no longer records as public is not listed.
    const openData = new Set((await visiblePackages({ storage, config }, { reader: null }, 'public')).map(v => `${v.facts.ownerGhii}|${v.facts.manifestKey}`));
    const isData = (m: typeof manifests[number]) => m.value.content_type === 'dataset' && !!datasetFactsOf(m);
    manifests = manifests.filter(m => !isData(m) || openData.has(`${m.ownerGaii}|${m.key}`));
    if (q) manifests = manifests.filter(m => { const f = isData(m) ? datasetFactsOf(m) : null; return matchesQuery(q, f ? datasetTexts(f) : manifestTexts(m)); });
    const dataN = manifests.filter(isData).length;
    const counts = { all: manifests.length, knowledge: manifests.length - dataN, data: dataN };
    if (kind !== 'all') manifests = manifests.filter(m => (kind === 'data') === isData(m));

    // Sort
    if (sort === 'recent') {
      manifests.sort((a, b) => (b.updatedAt || b.createdAt).localeCompare(a.updatedAt || a.createdAt));
    }

    // Paginate
    const total = manifests.length;
    const paged = manifests.slice((page - 1) * perPage, page * perPage);

    // Each data package on this page with its freshness against its producer's promise (D6.1): the
    // pointer and the product definition of the page's packages only.
    const items = await Promise.all(paged.map(async m => {
      const f = isData(m) ? datasetFactsOf(m) : null;
      return { ...knowledgeItemOf(config, m, f ? await freshnessOfFacts({ storage, config }, f) : null), reach: 'public' };
    }));

    res.json(success(config.nodeId, {
      packages: items,
      total,
      page,
      per_page: perPage,
      pages: Math.ceil(total / perPage),
      reach: 'public',
      counts,
      // How many rows the caller's other reaches list, when the library asks (reaches=1).
      ...(req.query.reaches === '1' ? { reaches: { public: counts.all, ...(await reachCounts(req, { storage, config }, viewerOf(config, req.auth), q)) } } : {}),
    }));
  });

  // POST /v1/catalogue — publish a service/action (owner/agent auth)
  router.post('/v1/catalogue', requireAuth(), requireExternalPrincipal(), requireScope('work:publish'), async (req, res) => {
    // The provider coordinate is stored, shown as provider_gaii and matched by the delete below, so
    // it must be the resolved identity, not the raw `sub`. requireExternalPrincipal() admits an owner
    // session through the role hierarchy, and there `sub` is the bare name `alice`, which would
    // publish under a half-identity the delete could then miss (audit AI-triage 2026-08-23,
    // invariant 1). resolveIdentity keeps an agent AS the agent (attribution) and only lifts an
    // owner session to its GHII.
    const gaii = resolveIdentity(req.auth!, config.nodeId);
    const { display_name, description, category, toll_morsels, price_morsels, unit, webhook_url } = req.body ?? {};

    if (!display_name || !description) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'display_name and description are required'));
      return;
    }
    // The types and lengths of POST /v1/actions.
    const fields = CataloguePublishSchema.safeParse(req.body);
    if (!fields.success) {
      const issue = fields.error.issues[0]!;
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', `${issue.path.join('.')}: ${issue.message}`));
      return;
    }
    // The pacing amount per use is toll_morsels; the 3.x price_morsels is refused. A morsel is pacing,
    // not a price (ruling decision-morseli-on-tahdistus-ei-hinta-tarjouksen-kaksi-arvoa).
    if (price_morsels !== undefined) {
      res.status(400).json(error(config.nodeId, 'MORSEL_PRICE_REMOVED',
        'This server no longer takes a price in morsels. Morsels set the pace of use and are not a price: send the pacing amount per use instead.',
        400, { field: 'price_morsels', use_instead: 'toll_morsels', removed_in: MORSEL_PRICE_FIELDS_REMOVED_IN }));
      return;
    }
    const asWhole = (v: unknown): number | undefined => {
      const n = Number(v);
      return v !== undefined && v !== null && v !== '' && Number.isInteger(n) && n >= 0 ? n : undefined;
    };
    const priced = actionPricingFromRequest(config, { toll_morsels: asWhole(toll_morsels) });
    if ('code' in priced) { res.status(400).json(error(config.nodeId, priced.code, priced.message)); return; }

    // The two checks of POST /v1/actions: both routes make the same public action.
    const refused = await actionPublishRefusal(storage, config, gaii, priced.pricing);
    if (refused) { res.status(refused.status).json(error(config.nodeId, refused.code, refused.message)); return; }

    const id = randomUUID();
    const now = new Date().toISOString();
    // Public, or private with a request when the node asks the owner, as POST /v1/actions (action-ask.ts).
    const gate = { caller: callerOf(req, config.nodeId, storage), ...(req.auth!.app ? { app: req.auth!.app } : {}) };
    const made = await publishAction({ storage, config }, gate, {
      id,
      providerGaii: gaii,
      displayName: display_name,
      description,
      category: category || 'general',
      inputSchema: {},
      outputSchema: {},
      pricing: unit ? { ...priced.pricing, perUnit: { unit, morselsPer1000: 0 } } : priced.pricing,
      tags: [],
      webhookUrl: webhook_url,
      createdAt: now,
      updatedAt: now,
    });
    if (!made.ok) { res.status(made.status).json(error(config.nodeId, made.code, made.message)); return; }
    const { action, publishRequest, warnings } = made;

    res.status(publishRequest ? 202 : 201).json(success(config.nodeId, {
      id: action.id,
      display_name: action.displayName,
      description: action.description,
      category: action.category,
      pricing: presentActionPricing(action.pricing),
      visibility: action.visibility ?? 'public',
      created_at: action.createdAt,
      ...(publishRequest ? { publish_request: publishRequest } : {}),
      ...(warnings ? { warnings } : {}),
    }));
    emitChange('catalogue');
  });

  // DELETE /v1/catalogue/:actionId — unpublish a service (owner/agent auth)
  router.delete('/v1/catalogue/:actionId', requireAuth(), requireExternalPrincipal(), requireScope('work:publish'), async (req, res) => {
    // Same resolution as the publish above, so an owner deletes the action they published under
    // their GHII rather than missing it behind a bare name.
    const gaii = resolveIdentity(req.auth!, config.nodeId);
    const actionId = req.params.actionId as string;

    const deleted = await storage.deleteAction(actionId, gaii);
    if (!deleted) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Action not found or not owned by you: ${actionId}`));
      return;
    }

    res.json(success(config.nodeId, { deleted: actionId }));
    emitChange('catalogue');
  });

  // GET /v1/catalogue/:actionId — action detail (Tier 0, no auth)
  // The DCAT-AP feed of the public data packages (routes/catalogue-dcat.ts), before :actionId takes the path.
  mountCatalogueDcat(router, config, storage);

  router.get('/v1/catalogue/:actionId', async (req, res) => {
    // An id is unique per provider only: the caller's own private action comes before a public one with its id.
    const matches = (await actionsFor(req)).filter(a => a.id === req.params.actionId);
    const action = matches.find(a => a.visibility === 'private') ?? matches[0];
    if (!action) {
      res.status(404).json(error(config.nodeId, 'ACTION_NOT_FOUND', `Action not found: ${req.params.actionId}`));
      return;
    }

    res.json(success(config.nodeId, {
      '@context': DEFAULT_CONTEXT,
      id: action.id,
      display_name: action.displayName,
      description: action.description,
      provider_gaii: action.providerGaii,
      category: action.category,
      input_schema: action.inputSchema,
      output_schema: action.outputSchema,
      pricing: presentActionPricing(action.pricing),
      estimated_time_seconds: action.estimatedTimeSeconds,
      tags: action.tags,
      semantic: action.semantic,
      source_node: peerActionSource(action) ?? config.nodeId,
      created_at: action.createdAt,
    }));
  });

  return router;
}

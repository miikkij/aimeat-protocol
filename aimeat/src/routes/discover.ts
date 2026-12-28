/**
 * @file discover.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The unified "master directory" discovery route — one faceted surface over every
 *   content domain so agents/Secretary and humans can ask "what exists here that I can use?"
 *   `GET /v1/discover` returns ranked, paginated, normalized `DiscoveryEntry` items; `GET
 *   /v1/discover/facets` returns the catalog-of-catalogs counts (map mode — a cheap probe before
 *   pulling entries). Generic + reusable: the handler holds NO domain logic — it builds a
 *   `DiscoveryContext` and delegates to the source registry (design doc 2026-06-23, §3/§4).
 *   Phase 1: scope=own|public only (scope=shared lands in Phase 3).
 * @structure
 *   - discoverRouter(config, storage) — registers the memory/FTS source, mounts both routes
 *   - buildContext() — resolve caller + scope + filters from the request
 *   - GET /v1/discover · GET /v1/discover/facets
 * @usage app.use(discoverRouter(config, storage))
 * @version-history
 *   2026-12-28 — The content risk marks of an app's words are imported from services/content/app-words-risk.ts.
 *   2026-12-27 — An `app` entry of another account carries content_risk to an AI (services/app/listing-risk.ts).
 *   2026-12-24 — `uses`: only datasets whose licence gives every named use; an unknown word is a 400.
 *   2026-12-13 — GET /v1/discover asks the nodes where the person has a member account too, three
 *     seconds each, and answers what they found under `other_servers` (federation phase 3, V6).
 *   2026-11-13 — The discovery caller is built by services/discovery/internal/caller.ts, as aimeat_discover
 *     builds it; the answer is unchanged (structure programme 2026-11, unit 7).
 *   2026-11-01 — `dataset` is a type filter (a data package, plan doc-mvwxcas3dom3 D1.1); the type list is
 *     DISCOVERY_TYPES (services/discovery/types.ts); the context carries the caller as a package reader.
 *   2026-10-25 — scope=shared on GET /v1/discover and /v1/discover/facets asks organism:read of every
 *     principal but the owner in person, as every other workspace read door does: 403 SCOPE_DENIED
 *     names the word (secaudit2026oct22, discover-shared-scope-skips-organism-read).
 *   2026-10-21 — The organism caller asks isAnonymousPrincipal (secaudit 2026-10, anonymous-claim-not-signed).
 *   v0.7.0 — 2026-12-23 — scope=all: own, shared and public in one answer, best first; left_out names
 *     the shared part when the caller has no organism:read.
 *   v0.6.0 — 2026-10-20 — buildContext carries the caller for the organism read rule
 *     (organismCaller), so the own scope gives an agent no record of an organism that does not admit
 *     it (secaudit 2026-10, the v57 shape).
 *   v0.5.0 — 2026-10-20 — buildContext carries the principal kind (isApp, isEcosystem) into the
 *     discovery context, so the memory source can refuse the owner's records to an app grant without
 *     memory:read and to an ecosystem app (secaudit 2026-10).
 *   v0.4.1 — 2026-10-05 — The account holder in person is asked with isOwnerInPerson (utils/gaii.ts; secaudit 2026-10, C4).
 *   v0.4.0 — 2026-09-29 — The context carries the caller's classification reader (TARGET-082).
 *   v0.3.0 — 2026-08-31 — `tool` accepted as a type filter: an app's published tool is a thing to
 *     use, and this is the surface that answers what there is to use.
 *   v0.2.0 — 2026-08-30 — `designbook` accepted as a type filter (the facet named it, the filter dropped
 *     it, so the chip showed everything); +`organism` filter (records living in one organism).
 *   v0.1.0 — 2026-06-23 — Phase 1: /v1/discover + /facets over the memory/FTS source.
 */
import { Router, type RequestHandler } from 'express';
import type { AimeatConfig } from '../config.js';
import { requireScope } from '../auth/middleware.js';
import type { Storage } from '../storage/interface.js';
import { success, error } from '../middleware/envelope.js';
import { isAnonymousPrincipal } from '../auth/anonymous-principal.js';
import { readerFor } from '../services/classification/reader.js';
import { callerFromAuth } from '../services/caller-context.js';
import {
  buildDiscoveryRegistry,
  runDiscovery,
  computeFacets,
  leftOutOf,
  DISCOVERY_TYPES,
  discoveryCaller,
  type DiscoveryRequest,
  type DiscoveryFilters,
  type DiscoveryType,
} from '../services/discovery/index.js';
import { discoveredAppWords } from '../services/app/listing-risk.js';
import { appRowsForReader } from '../services/content/app-words-risk.js';
import { forwardingDeps } from '../services/federation-acts/forward.js';
import { discoverOnMemberNodes, type OtherServers } from '../services/federation-acts/discover.js';
import { readUses, unknownUsesText } from '../services/datapackage/reuse-terms.js';
import { heldScopes } from '../auth/effective-scopes.js';
import type { VerifiedToken } from '../auth/jwt.js';

const MAX_PER_PAGE = 100;

/**
 * What the nodes where the person has a member account found (services/federation-acts/discover.ts),
 * for a person of this node or their own agent; null for anybody else and for a call that a home
 * node forwarded here, which asks no further.
 */
async function otherServers(config: AimeatConfig, auth: VerifiedToken | undefined, storage: Storage, query: Record<string, unknown>, perPage: number): Promise<OtherServers | null> {
  if (!auth || isAnonymousPrincipal(auth) || auth.relay || auth.app_grant || auth.eco_app) return null;
  const who = callerFromAuth({ ...auth, scopes: auth.scopes ?? [] }, config.nodeId, storage);
  if (who.visitor || (who.kind !== 'owner' && who.kind !== 'agent')) return null;
  const fd = forwardingDeps(config.nodeId);
  if (!fd) return null;
  const pick = (k: string) => (typeof query[k] === 'string' ? query[k] : undefined);
  return discoverOnMemberNodes(fd, { principal: who.principal, ownerGhii: who.ownerGhii, scopes: heldScopes(auth) }, {
    q: pick('q'), type: pick('type'), tags: pick('tags'), segment: pick('segment'), scope: pick('scope'), uses: pick('uses'), limit: perPage,
  });
}
const VALID_TYPES = new Set<DiscoveryType>(DISCOVERY_TYPES);

/** Split a CSV query param into a trimmed, non-empty list. */
function csv(v: unknown): string[] {
  if (typeof v !== 'string') return [];
  return v.split(',').map(s => s.trim()).filter(Boolean);
}

function parseFilters(query: Record<string, unknown>): DiscoveryFilters {
  const types = csv(query.type).filter((t): t is DiscoveryType => VALID_TYPES.has(t as DiscoveryType));
  const limitRaw = typeof query.limit === 'string' ? parseInt(query.limit, 10) : NaN;
  return {
    q: typeof query.q === 'string' && query.q.trim() ? query.q.trim() : undefined,
    types: types.length ? types : undefined,
    segments: csv(query.segment).length ? csv(query.segment) : undefined,
    tags: csv(query.tags).length ? csv(query.tags) : undefined,
    owner: typeof query.owner === 'string' && query.owner.trim() ? query.owner.trim() : undefined,
    organism: typeof query.organism === 'string' && query.organism.trim() ? query.organism.trim() : undefined,
    uses: readUses(query.uses).uses,
    limit: Number.isFinite(limitRaw) && limitRaw > 0 ? limitRaw : undefined,
  };
}

/**
 * Build the discovery context from the request, or return an error response.
 * Default scope: authenticated → own; anonymous → public. scope=shared is Phase 3.
 */
function buildContext(
  req: { auth?: { sub: string; owner: string; roles: string[]; scopes?: string[]; anonymous?: boolean; federated?: boolean }; query: Record<string, unknown> },
  config: AimeatConfig,
  storage: Storage,
): { ctx: DiscoveryRequest } | { errCode: string; errMsg: string; status: number } {
  const requested = typeof req.query.scope === 'string' ? req.query.scope : undefined;
  const scope = requested ?? (req.auth ? 'own' : 'public');

  if (scope !== 'own' && scope !== 'public' && scope !== 'shared' && scope !== 'all') {
    return { errCode: 'INVALID_INPUT', errMsg: 'scope must be one of: own, public, shared, all', status: 400 };
  }
  // A misspelt use is refused: dropped in silence, the answer would hold content that does not allow it.
  const unknownUses = readUses(req.query.uses).unknown;
  if (unknownUses.length) return { errCode: 'INVALID_INPUT', errMsg: unknownUsesText(unknownUses), status: 400 };
  if (scope !== 'public' && !req.auth) {
    return { errCode: 'UNAUTHORIZED', errMsg: `scope=${scope} requires authentication`, status: 401 };
  }

  const filters = parseFilters(req.query);
  const who = req.auth ? callerFromAuth({ ...req.auth, scopes: req.auth.scopes ?? [] }, config.nodeId, storage) : null;
  const ctx: DiscoveryRequest = {
    // The account, identity, principal kind and the token's permissions, built where aimeat_discover
    // builds them (services/discovery/internal/caller.ts). The kind matters before a source narrows anybody
    // to "their own records": for an app grant that is the owner's whole personal memory, and an
    // ecosystem app is fenced to its granted data areas (secaudit 2026-10).
    caller: who
      ? discoveryCaller(who)
      : { ownerName: '', sub: '', gaii: '', isOwnerSession: false, isApp: false, isEcosystem: false, scopes: [] },
    // The organism read rule on the own scope asks this caller (secaudit 2026-10, the v57 shape).
    ...(who && req.auth && !isAnonymousPrincipal(req.auth) ? { organismCaller: who } : {}),
    // The data package audience rule asks the caller's roles and scopes (sources/dataset-source.ts).
    ...(req.auth ? { readerAuth: { ...req.auth, scopes: req.auth.scopes ?? [] } } : {}),
    scope,
    // The same word scope=shared is refused without (sharedScopeNeedsOrganismRead): with scope=all
    // the shared part is left out of the answer, which says so (left_out).
    withShared: who !== null && who.has('organism:read'),
    filters,
    nodeId: config.nodeId,
    reader: readerFor({ storage, config }, req.auth),
  };
  return { ctx };
}

/**
 * scope=shared returns organism workspace content, which every other door that returns it reads
 * only with the organism:read permission word (GET /v1/organisms/:id/workspace, /search,
 * /workspace/records, the MCP workspace tools). The owner in person passes as requireScope lets them;
 * an agent, an app grant, an ecosystem app and a visitor hold the word or are refused with the
 * standard SCOPE_DENIED answer that names it. The anonymous principal has no memberships and keeps
 * its empty answer (secaudit2026oct22, discover-shared-scope-skips-organism-read).
 */
const sharedScopeNeedsOrganismRead: RequestHandler = (req, res, next) => {
  if (req.query.scope !== 'shared' || !req.auth || isAnonymousPrincipal(req.auth)) { next(); return; }
  requireScope('organism:read')(req, res, next);
};

export function discoverRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();

  // Shared source registry (same list the MCP aimeat_discover tool uses). Adding a content type =
  // one register() in services/discovery/internal/setup.ts (design §7); this handler never changes.
  const registry = buildDiscoveryRegistry(storage, config);

  // GET /v1/discover — ranked, paginated, faceted entries (entry mode).
  router.get('/v1/discover', sharedScopeNeedsOrganismRead, async (req, res) => {
    const built = buildContext(req as never, config, storage);
    if ('errCode' in built) {
      res.status(built.status).json(error(config.nodeId, built.errCode, built.errMsg));
      return;
    }

    const pageRaw = parseInt((req.query.page as string) ?? '1', 10);
    const perPageRaw = parseInt((req.query.per_page as string) ?? '20', 10);
    const page = Number.isFinite(pageRaw) && pageRaw > 0 ? pageRaw : 1;
    const perPage = Math.min(Number.isFinite(perPageRaw) && perPageRaw > 0 ? perPageRaw : 20, MAX_PER_PAGE);

    const [entries, other] = await Promise.all([
      runDiscovery(registry, built.ctx),
      // The other nodes only for the first page: a later page is this node's own list going on.
      page === 1 ? otherServers(config, req.auth, storage, req.query as Record<string, unknown>, perPage) : Promise.resolve(null),
    ]);
    const start = (page - 1) * perPage;
    // An app's title and description are its owner's words: an AI gets their content risk marks.
    const reader = req.auth && !isAnonymousPrincipal(req.auth) ? callerFromAuth({ ...req.auth, scopes: req.auth.scopes ?? [] }, config.nodeId, storage) : null;
    const marked = await appRowsForReader({ storage, config }, reader, entries.slice(start, start + perPage), discoveredAppWords);

    res.json(success(config.nodeId, {
      ...marked.warning,
      entries: marked.rows,
      total: entries.length,
      page,
      per_page: perPage,
      scope: built.ctx.scope,
      ...leftOutOf(built.ctx),
      facets: computeFacets(entries),
      ...(other ? { other_servers: other } : {}),
    }, [
      { description: 'Get the catalog map (counts only)', method: 'GET', url: '/v1/discover/facets' },
    ]));
  });

  // GET /v1/discover/facets — map mode: catalog-of-catalogs counts, no entries.
  router.get('/v1/discover/facets', sharedScopeNeedsOrganismRead, async (req, res) => {
    const built = buildContext(req as never, config, storage);
    if ('errCode' in built) {
      res.status(built.status).json(error(config.nodeId, built.errCode, built.errMsg));
      return;
    }
    const entries = await runDiscovery(registry, built.ctx);
    res.json(success(config.nodeId, {
      scope: built.ctx.scope,
      ...leftOutOf(built.ctx),
      total: entries.length,
      ...computeFacets(entries),
    }, [
      { description: 'Fetch matching entries', method: 'GET', url: '/v1/discover' },
    ]));
  });

  return router;
}

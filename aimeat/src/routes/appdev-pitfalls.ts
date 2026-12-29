/**
 * @file appdev-pitfalls.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Serves the curated appdev-pitfall registry (data/appdev-pitfalls.ts) —
 *   platform-level "what bites app builders" knowledge for AI agents building apps ON AIMEAT.
 *   GET /v1/appdev/pitfalls returns a paginated index with facet counts;
 *   GET /v1/appdev/pitfalls/:id returns one full entry. Public read-only data (CORS *).
 *   Scope note: this surface covers app development on the platform only, never node development.
 * @structure appdevPitfallsRouter(config, storage) → Router
 * @usage app.use(appdevPitfallsRouter(config, storage)) from the routes loader.
 * @version-history
 *   2026-12-29 — POST /learned takes way_out and PATCH /learned/:category/:slug sets it (400 for a wrong
 *     shape); GET /index takes enforced=1 and answers the held-back entries under enforced and covered.
 *   2026-12-26 — PATCH /learned/:category/:slug hands setPitfallFlags the caller's reader and view: it
 *     answers 403 SCOPE_DENIED when an agent changes who may read an entry it reads as absent, and 400
 *     when an entry about one app is to be shared, as the report does. POST /learned answers the same
 *     403, and DELETE takes the caller's view (security review portion 84).
 *   2026-11-21 — POST /learned takes evidence, seen_version, tags, supersedes, confirm_new, kind and
 *     retired_by (services/appdev/kb-report.ts), answers 409 SIMILAR_ENTRY with the close matches, and
 *     returns warnings, notes and the platform-defect wish text. PATCH takes retired_by and severity
 *     (critical from a node operator only). GET /index takes `areas`.
 *   2026-10-20 — SECURITY: GET /index and GET /learned read the owner-scope learned entries through
 *     the caller's view (readsAsOwner): an agent without memory:read-as-owner listed its owner's and
 *     its siblings' private entries here (secaudit 2026-10, the v56 shape).
 *   v1.5.0 — 2026-10-06 — GET /index: the merged index (own, curated and shared, by scope) that the
 *     node's MCP list tool answers with, through services/appdev-kb.ts pitfallIndex(), so the
 *     connector's tool reaches the curated registry too (secaudit 2026-10 follow-up, Part B).
 *   2026-10-05 — The pitfall report's caller is the request's CallerContext (middleware/caller.ts; secaudit 2026-10, C9).
 *   v1.4.0 — 2026-09-29 — TARGET-082 V4: GET /learned hands queryLearnedPitfalls() the caller's
 *     classification reader (readerFor), so an entry the caller may not see is left out.
 *   v1.3.0 — 2026-09-13 — POST /learned reports (upserts) an entry through reportLearnedPitfall(),
 *     the node MCP tool's own function, so the connector doors stop writing raw memory. PATCH
 *     /learned/:category/:slug takes `verified: true`, stamping the entry with now and this node's
 *     software version. Curated entries carry verifiedAt/verifiedVersion.
 *   v1.2.0 — 2026-09-03 — GET /learned pages, filters (status, severity, category, model, area,
 *     shared, q text search), sorts and returns facets + the community count, through the same
 *     step the MCP list tool uses (AppDev page, poster face). It served every entry with its full
 *     body before, 112 rows and about 150 kB on the production node.
 *   v1.1.0 — 2026-07-19 — learned-entry management for the profile UI: GET /learned (full
 *     bodies, own + optional shared), PATCH /learned/:category/:slug (share/status flags),
 *     DELETE /learned/:category/:slug — registered before /:id (route-ordering).
 *   v1.0.0 — 2026-07-19 — initial: paginated index (+applies_to/severity filters, facets) + by-id.
 */
import { Router } from 'express';
import type { Request } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { success, error } from '../middleware/envelope.js';
import { requireAuth, requireScope } from '../auth/middleware.js';
import { denyScope403 } from '../auth/deny.js';
import { resolveIdentity } from '../utils/gaii.js';
import { callerOf } from '../middleware/caller.js';
import {
  getAppdevPitfalls, getAppdevPitfallFacets,
} from '../data/appdev-pitfalls.js';
import {
  queryLearnedPitfalls, setPitfallFlags, deletePitfallEntry, pitfallIndex,
} from '../services/appdev/kb.js';
import { reportLearnedPitfall, readWayOut } from '../services/appdev/kb-report.js';
import { getSoftwareVersion } from '../utils/version.js';
import { readerFor } from '../services/classification/reader.js';
import { readsAsOwner, READ_AS_OWNER_SCOPE } from '../services/owner-scope/scope-read.js';

const MAX_LIMIT = 100;
const DEFAULT_LIMIT = 25;

export function appdevPitfallsRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();

  /** Who reads the owner-scope learned entries: everything for the owner in person, an app grant or
   *  an agent holding memory:read-as-owner, the visible part for any other (secaudit 2026-10). */
  const ownerScopeViewOf = (req: Request) => {
    const caller = callerOf(req, config.nodeId, storage);
    return { principal: caller.principal, readsAll: readsAsOwner(caller) };
  };

  // ── LEARNED entries (the profile UI's management surface) — MUST be registered before
  // the parameterized /v1/appdev/pitfalls/:id route or "learned" would match as an id. ──

  // GET /v1/appdev/pitfalls/index[?scope=own|platform|all&status=&category=&model=&applies_to=
  //   &limit=&offset=] — the merged index an agent reads before it builds: own learned entries, the
  // curated registry and other owners' shared entries, without bodies. services/appdev/kb.ts
  // pitfallIndex(), the same answer aimeat_appdev_pitfall_list gives on the node's MCP.
  router.get('/v1/appdev/pitfalls/index', requireAuth(), requireScope('memory:read'), async (req, res) => {
    const str = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);
    const num = (v: unknown) => { const n = Number.parseInt(String(v ?? ''), 10); return Number.isFinite(n) ? n : undefined; };
    const scope = str(req.query.scope, 10);
    const status = str(req.query.status, 10);
    if ((scope && !['own', 'platform', 'all'].includes(scope)) || (status && !['active', 'outdated', 'all'].includes(status))) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'scope is own, platform or all; status is active, outdated or all'));
      return;
    }
    const index = await pitfallIndex(storage, config, readerFor({ storage, config }, req.auth), {
      scope: scope as 'own' | 'platform' | 'all' | undefined,
      status: status as 'active' | 'outdated' | 'all' | undefined,
      category: str(req.query.category, 40),
      model: str(req.query.model, 64),
      applies_to: str(req.query.applies_to, 20),
      areas: str(req.query.areas, 200)?.split(',').map(a => a.trim()).filter(Boolean).slice(0, 12),
      enforced: req.query.enforced === '1' || req.query.enforced === 'true',
      limit: num(req.query.limit),
      offset: num(req.query.offset),
    }, ownerScopeViewOf(req));
    res.json(success(config.nodeId, index));
  });

  // GET /v1/appdev/pitfalls/learned[?include_shared=1&status=&severity=&category=&model=
  //   &applies_to=&shared=&q=&sort=&limit=&offset=] — one page of the caller's own learned
  // entries (full bodies, any visibility) + optionally other owners' public-shared entries, with
  // the facet counts around it. The step is the one the MCP list tool uses (appdev-kb.ts).
  router.get('/v1/appdev/pitfalls/learned', requireAuth(), requireScope('memory:read'), async (req, res) => {
    const reader = readerFor({ storage, config }, req.auth);
    const str = (v: unknown, max = 200) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);
    const bool = (v: unknown) => (v === '1' || v === 'true' ? true : v === '0' || v === 'false' ? false : undefined);
    const num = (v: unknown) => { const n = Number.parseInt(String(v ?? ''), 10); return Number.isFinite(n) ? n : undefined; };
    const status = str(req.query.status);
    const sort = str(req.query.sort);
    const page = await queryLearnedPitfalls(storage, config, reader, {
      includeShared: bool(req.query.include_shared) === true,
      // This door defaults to every status: it served the whole scope before it could page, and
      // the page asks for status=active itself when it wants outdated hidden.
      status: status === 'active' || status === 'outdated' ? status : 'all',
      severity: str(req.query.severity),
      category: str(req.query.category),
      model: str(req.query.model),
      applies_to: str(req.query.applies_to),
      shared: bool(req.query.shared),
      q: str(req.query.q),
      sort: sort === 'severity' ? 'severity' : 'updated',
      limit: num(req.query.limit),
      offset: num(req.query.offset),
    }, ownerScopeViewOf(req));
    res.json(success(config.nodeId, page));
  });

  // POST /v1/appdev/pitfalls/learned — report (upsert) one learned pitfall. The same function the
  // node's MCP tool runs, and the door both connector surfaces now call: they used to write
  // POST /v1/memory themselves, which skipped the manifest and could fork a second copy of an entry
  // another of the owner's identities already held.
  router.post('/v1/appdev/pitfalls/learned', requireAuth(), requireScope('memory:write'), async (req, res) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const str = (v: unknown, max: number) => typeof v === 'string' && v.length <= max ? v : undefined;
    const model = str(b.model, 64)?.trim();
    const category = str(b.category, 40);
    const title = str(b.title, 160);
    const symptom = str(b.symptom, 10_000);
    const resolution = str(b.resolution, 40_000);
    if (!model || !category || !title || title.length < 3 || !symptom || symptom.length < 5 || !resolution || resolution.length < 5) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'model, category, title (3-160), symptom (5-10000) and resolution (5-40000) are required'));
      return;
    }
    const severity = b.severity === 'info' || b.severity === 'warn' || b.severity === 'critical' ? b.severity : undefined;
    const status = b.status === 'active' || b.status === 'outdated' ? b.status : undefined;
    const appliesTo = Array.isArray(b.applies_to)
      ? (b.applies_to as unknown[]).filter((a): a is string => typeof a === 'string' && a.length <= 20).slice(0, 8)
      : undefined;
    const tags = Array.isArray(b.tags)
      ? (b.tags as unknown[]).filter((a): a is string => typeof a === 'string' && a.length <= 40).slice(0, 8)
      : undefined;
    // A field sent with the wrong type is refused, not dropped: a caller that asked for confirm_new and
    // had it ignored would be refused over a match it believed it had answered.
    const limits: Array<[string, number]> = [['evidence', 2000], ['seen_version', 40], ['supersedes', 300], ['retired_by', 200]];
    const badText = limits.find(([f, max]) => b[f] !== undefined && str(b[f], max) === undefined);
    if (badText || (b.confirm_new !== undefined && typeof b.confirm_new !== 'boolean')
      || (b.kind !== undefined && b.kind !== 'pitfall' && b.kind !== 'platform-defect')) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', badText
        ? `${badText[0]} is a string of at most ${badText[1]} characters`
        : 'confirm_new is a boolean; kind is pitfall or platform-defect'));
      return;
    }
    // The request's caller (middleware/caller.ts, secaudit 2026-10, C9).
    const caller = callerOf(req, config.nodeId, storage);
    const r = await reportLearnedPitfall(storage, config, caller.principalView, {
      model, category, title, symptom, resolution,
      slug: str(b.slug, 64), applies_to: appliesTo, severity, status,
      app_ref: str(b.app_ref, 200),
      share: typeof b.share === 'boolean' ? b.share : undefined,
      evidence: str(b.evidence, 2000),
      seen_version: str(b.seen_version, 40),
      tags,
      supersedes: str(b.supersedes, 300),
      confirm_new: b.confirm_new === true,
      kind: b.kind === 'platform-defect' ? 'platform-defect' : undefined,
      retired_by: str(b.retired_by, 200),
      // Checked by the service (kb-quality.ts readWayOut): a wrong shape is answered 400 with what each kind takes.
      way_out: b.way_out,
    }, getSoftwareVersion(), {
      reader: readerFor({ storage, config }, req.auth),
      view: ownerScopeViewOf(req),
      curator: await caller.operator(),
    });
    if (!r.ok) {
      if (r.scopeNeeded === READ_AS_OWNER_SCOPE) denyScope403(req, res, [READ_AS_OWNER_SCOPE], r.message);
      else res.status(r.status).json(error(config.nodeId, r.code, r.message, undefined, r.details));
      return;
    }
    const answer: Record<string, unknown> = { ...r };
    delete answer.ok;
    res.status(r.updated ? 200 : 201).json(success(config.nodeId, { ...answer, shared: r.visibility === 'public' }));
  });

  // PATCH /v1/appdev/pitfalls/learned/:category/:slug — toggle share (visibility) / status.
  router.patch('/v1/appdev/pitfalls/learned/:category/:slug', requireAuth(), requireScope('memory:write'), async (req, res) => {
    const share =typeof req.body?.share === 'boolean' ? req.body.share as boolean : undefined;
    const status = req.body?.status === 'active' || req.body?.status === 'outdated'
      ? req.body.status as 'active' | 'outdated' : undefined;
    // `verified: true` records that somebody checked the entry against this node again, on the
    // version the node is running now. The version is the node's own, never the caller's word.
    const verified = req.body?.verified === true ? { version: getSoftwareVersion() } : undefined;
    const rawRetired = req.body?.retired_by;
    const retiredBy = typeof rawRetired === 'string' && rawRetired.trim() && rawRetired.length <= 200 ? rawRetired.trim() : undefined;
    const rawSeverity = req.body?.severity;
    const severityValue = rawSeverity === 'info' || rawSeverity === 'warn' || rawSeverity === 'critical' ? rawSeverity : undefined;
    if ((rawRetired !== undefined && !retiredBy) || (rawSeverity !== undefined && !severityValue)) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'retired_by is a string of at most 200 characters; severity is info, warn or critical'));
      return;
    }
    // The way out, as the report takes it: the review round puts a wish id on a pending entry here.
    const wayOut = readWayOut(req.body?.way_out);
    if (!wayOut.ok) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', wayOut.message));
      return;
    }
    if (share === undefined && status === undefined && verified === undefined && !retiredBy && !severityValue && !wayOut.value) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'Provide share (boolean), status (active|outdated), retired_by, severity, way_out and/or verified (true)'));
      return;
    }
    // critical is a curator's word: a node operator raises a learned entry to it; anyone else's
    // critical is kept as requested_severity (services/appdev/kb.ts setPitfallFlags).
    const caller = callerOf(req, config.nodeId, storage);
    const severity = severityValue
      ? { value: severityValue, curator: severityValue === 'critical' && await caller.operator() ? caller.principal : null }
      : undefined;
    const r = await setPitfallFlags(storage, config, readerFor({ storage, config }, req.auth), ownerScopeViewOf(req),
      req.params.category as string, req.params.slug as string, { share, status, verified, retired_by: retiredBy, severity, way_out: wayOut.value },
      share === true && await caller.operator());
    if (!r.ok) {
      // The refusal is the service's: a permission the owner grants is asked for by its name.
      if (r.scopeNeeded === READ_AS_OWNER_SCOPE) denyScope403(req, res, [READ_AS_OWNER_SCOPE], r.message);
      else res.status(r.status).json(error(config.nodeId, r.code, r.message));
      return;
    }
    res.json(success(config.nodeId, { pitfall: r.entry }));
  });

  // DELETE /v1/appdev/pitfalls/learned/:category/:slug — remove the entry + manifest ref.
  router.delete('/v1/appdev/pitfalls/learned/:category/:slug', requireAuth(), requireScope('memory:write'), async (req, res) => {
    const identity = resolveIdentity(req.auth!, config.nodeId);
    const ok = await deletePitfallEntry(storage, config, identity, req.params.category as string, req.params.slug as string, ownerScopeViewOf(req));
    if (!ok) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No such learned pitfall in your scope'));
      return;
    }
    res.json(success(config.nodeId, { deleted: true }));
  });

  // GET /v1/appdev/pitfalls[?applies_to=ext&severity=critical&limit=25&offset=0&include_outdated=1]
  router.get('/v1/appdev/pitfalls', (req, res) => {
    res.set('Access-Control-Allow-Origin', '*');
    const appliesTo = typeof req.query.applies_to === 'string' ? req.query.applies_to : undefined;
    const severity = typeof req.query.severity === 'string' ? req.query.severity : undefined;
    const includeOutdated = req.query.include_outdated === '1' || req.query.include_outdated === 'true';
    const limitRaw = Number.parseInt(String(req.query.limit ?? ''), 10);
    const offsetRaw = Number.parseInt(String(req.query.offset ?? ''), 10);
    const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(limitRaw, 1), MAX_LIMIT) : DEFAULT_LIMIT;
    const offset = Number.isFinite(offsetRaw) && offsetRaw > 0 ? offsetRaw : 0;

    let entries = getAppdevPitfalls({ includeOutdated });
    if (appliesTo) entries = entries.filter(p => (p.appliesTo as string[]).includes(appliesTo));
    if (severity) entries = entries.filter(p => p.severity === severity);

    // Severity first (critical → warn → info), stable within a class.
    const rank = { critical: 0, warn: 1, info: 2 } as const;
    entries = [...entries].sort((a, b) => rank[a.severity] - rank[b.severity]);

    const page = entries.slice(offset, offset + limit);
    res.json(success(config.nodeId, {
      pitfalls: page,
      total: entries.length,
      offset,
      limit,
      facets: getAppdevPitfallFacets(entries),
    }, [{ description: 'One full entry', method: 'GET', url: '/v1/appdev/pitfalls/{id}' }]));
  });

  // GET /v1/appdev/pitfalls/:id — one full entry.
  router.get('/v1/appdev/pitfalls/:id', (req, res) => {
    res.set('Access-Control-Allow-Origin', '*');
    const id = req.params.id as string;
    const entry = getAppdevPitfalls({ includeOutdated: true }).find(p => p.id === id);
    if (!entry) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `No appdev pitfall "${id}"`));
      return;
    }
    res.json(success(config.nodeId, { pitfall: entry }));
  });

  return router;
}

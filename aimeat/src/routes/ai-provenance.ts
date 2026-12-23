/**
 * @file src/routes/ai-provenance.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The AI-provenance HTTP surface (TARGET-058, EU AI Act Article 50). Four routes: the
 *   published JSON Schema, resolve-by-id, the PUBLIC hash-keyed detection lookup, and declare.
 *
 *   THE DETECTION ENDPOINT IS PUBLIC FROM DAY ONE. `GET /v1/provenance/by-hash/:sha256` answers
 *   WITHOUT a session for content that is itself public, and it is rate-limited. That is deliberate
 *   and it is the one design decision here that would be genuinely expensive to reverse: the Code of
 *   Practice's Section 1 expects a "public access point that routes detection queries to their
 *   system", and building this as an admin API and opening it later is the corner the whole design
 *   exists to stay out of. It is keyed by CONTENT HASH, not by a database id, so a regulator,
 *   researcher or fact-checker can ask about bytes they already hold without us having handed them
 *   an identifier first.
 *
 *   NO EXISTENCE DISCLOSURE. `GET /v1/provenance/:id` returns an IDENTICAL 404 for "no such record"
 *   and "that record is not yours" — the same discipline services/agent/face.ts uses. A caller must
 *   not be able to probe which ids exist.
 *
 *   A DECLARATION IS NOT AN OBSERVATION. `POST /v1/provenance` writes `stampedBy: 'principal'` and
 *   `observed: false`, always. The service derives that from stampedBy rather than accepting it as a
 *   parameter, so no caller can claim this node witnessed a generation it did not.
 *
 *   AND A DECLARATION CANNOT PUBLISH ITSELF. There is no `visibility` parameter, because a
 *   caller-settable one is a way to publish a statement about content nobody may read. A record
 *   becomes anonymously resolvable exactly when something public points at it — attach it to a
 *   public memory key (`attachToMemoryKey`) and it resolves; make that key private and it returns to
 *   the identical 404. One visibility model, the platform's own, running in one direction.
 * @structure
 *   - GET  /v1/schemas/ai-provenance/v1.json — the published JSON Schema (raw, not enveloped)
 *   - GET  /v1/provenance/:id                — resolve; public record → anyone, else owner-only
 *   - GET  /v1/provenance/by-hash/:sha256    — PUBLIC detection lookup, rate-limited
 *   - POST /v1/provenance                    — declare, scope-gated, own namespace only
 * @usage
 *   import { aiProvenanceRouter } from './routes/ai-provenance.js';
 *   app.use(aiProvenanceRouter(config, storage));
 * @version-history
 *   2026-12-23 — Security review portion 38. An app or an agent sees the account's private records only when
 *     its session may read content or state provenance (F-01b277922b). An attach asks memory:write and the
 *     key rules of an ordinary write, is held to the stored content, and stores its record only once it has
 *     landed (F-b4d869dc8a). The by-hash answer says `total` and `truncated`, and generatedAt may not be
 *     later than now (F-74c14f4119).
 *   2026-12-16 — The limit of POST /v1/provenance and /v1/provenance/embed is named ('provenance.declare'),
 *     so aimeat_provenance_embed counts in it over MCP (security review portion 17, F-d0224e6276).
 *   2026-11-04 — No plain setMemory for a storage without setMemoryIfVersion: it is required on
 *     Storage (codebase analysis 2026-11-03, item D-e).
 *   2026-10-31 — POST /v1/provenance takes `rulesFollowed`, the generation rules the declarer followed.
 *   2026-10-27 — Every string field has a length limit from models/input-limits.ts (wish wish-sy-tteiden-validointi-pituusrajat-ja-roskan-torjunta-palveli).
 *   2026-10-25 — POST /v1/provenance/embed answers 503 BUSY with Retry-After when every archive slot is in use (secaudit2026oct22, provenance-embed archive bound).
 *   2026-10-21 — callerOwner asks isAnonymousPrincipal: the token POST /v1/auth/anonymous mints carries
 *     no anonymous claim and was given the anonymous account's owner scope (secaudit 2026-10,
 *     anonymous-claim-not-signed).
 *   v1.6.1 — 2026-10-19 — POST /v1/provenance attaches the record id on the attached record's version
 *     (setMemoryIfVersion) and reads again on a conflict (wish-ei-atomisen-kirjoituksen-107-avointa-kohtaa-korjataan-raha-j).
 *   v1.6.0 — 2026-10-18 — POST /v1/provenance/embed: the provenance written into an exported PNG, JPEG,
 *     PDF or CBZ, stored as a marked copy (services/provenance-embed/; Comicland v3 A-8).
 *   v1.5.0 — 2026-10-08 — The disclosure each read serves is decided for the record's content as it is
 *     now (servedDisclosure): `GET /v1/provenance/:id`, the by-hash lookup and the readable page no
 *     longer show the block minted for a surface the content has since left. A declaration may state
 *     `mediaKind`, `mediaType` and `resemblesReal`. A share-opened record counts as public there too.
 *   v1.4.0 — 2026-10-08 — A record an open workspace share serves to anyone resolves anonymously on
 *     GET /v1/provenance/:id and is found by GET /v1/provenance/by-hash
 *     (routes/organisms/share-provenance.ts): the share serves a record whose stored visibility stays
 *     private, so the SQL rule answered 404 for content anyone could read (aiprov E1).
 *   v1.3.0 — 2026-08-02 — GET /v1/provenance/:id is content-negotiated. A visible AI label's
 *     "how this was made" link lands here, so a PERSON arrives — and the route answered
 *     application/json to everyone, leaving the correction procedure it offers stranded in
 *     `next_actions`. A browser now gets services/ai-provenance-page.ts; everything else is
 *     unchanged. The identical-404 rule is carried over: the HTML variant takes no argument
 *     about the record, so it has nothing to differ on.
 *   v1.2.0 — 2026-08-01 — TARGET-058 Phase 3. A declaration that attaches to a memory key
 *     pre-renders its disclosure block against THAT key's visibility instead of the private default,
 *     so a record attached to a public key stops claiming no label is owed.
 *   v1.1.0 — 2026-08-01 — TARGET-058 Phase 2. Visibility is derived from the linked content instead
 *     of being stored on the record and settable by the declarer.
 *   v1.0.0 — 2026-08-01 — TARGET-058 Phase 1.
 */
import { Router } from 'express';
import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { INPUT_LIMITS } from '../models/input-limits.js';
import type { AimeatConfig } from '../config.js';
import type { Storage, AiProvenanceRecordRow } from '../storage/interface.js';
import { requireAuth, requireScope } from '../auth/middleware.js';
import { rateLimit } from '../middleware/rate-limit.js';
import { success, error } from '../middleware/envelope.js';
import { isAnonymousPrincipal } from '../auth/anonymous-principal.js';
import { resolveIdentity, ownerGhiiOf } from '../utils/gaii.js';
import {
  AI_PROVENANCE_LEVELS, AI_PROVENANCE_METHODS, AI_HUMAN_INVOLVEMENT, AI_UPSTREAM_MARKS,
  AiProvenanceSourceSchema, CONTENT_HASH_PATTERN, aiProvenanceJsonSchema, AI_PROVENANCE_SCHEMA_PATH,
  AI_MEDIA_KINDS, AI_RESEMBLES_REAL, MEDIA_TYPE_PATTERN,
} from '../models/ai-provenance-schemas.js';
import { mintProvenance, projectForDetail, storeHeldProvenance, PROVENANCE_WRITE_SCOPE } from '../services/ai/provenance.js';
import { attachKeyRefusal, attachRecordToKey, type AttachRefusal } from '../services/ai/provenance-attach.js';
import { callerOf } from '../middleware/caller.js';
import type { CallerContext } from '../services/caller-context.js';
import { servedDisclosure } from '../services/ai/provenance-marks.js';
import { publiclyResolvableWithShares, findShareOpenedProvenanceByHash } from '../services/share/provenance.js';
import { prefersHtmlPage } from '../services/markdown-negotiation.js';
import { provenancePage, provenanceNotFoundPage } from '../services/ai/provenance-page.js';
import { detectLocale } from '../i18n.js';
import { embedProvenance, EmbedError } from '../services/provenance-embed/index.js';
import type { SurfaceContext } from '../services/ai/disclosure.js';

/** How many records one by-hash answer lists. */
const HASH_PAGE = 20;

/** How far a declarer's clock may be ahead of the node's before `generatedAt` reads as a time that has not come. */
const CLOCK_MARGIN_MS = 5 * 60_000;

/**
 * What a principal may DECLARE about content it produced elsewhere. Note what is absent: `spec`,
 * `generatedAt` defaults, `attestation` and `disclosure` are the service's to fill, and there is no
 * way to spell `observed` or `stampedBy` — a declarer cannot dress a claim up as an observation.
 */
const DeclareProvenanceSchema = z.object({
  level: z.enum(AI_PROVENANCE_LEVELS),
  humanInvolvement: z.enum(AI_HUMAN_INVOLVEMENT),
  method: z.enum(AI_PROVENANCE_METHODS).optional(),
  /** What kind of thing it is. Decides the label's words, and whether the deep-fake rule applies. */
  mediaKind: z.enum(AI_MEDIA_KINDS).optional(),
  mediaType: z.string().trim().toLowerCase().regex(MEDIA_TYPE_PATTERN, 'mediaType must be an IANA media type such as audio/mpeg').max(INPUT_LIMITS.id).optional(),
  /** Does it resemble a real person, place or event? Only the declarer can say. */
  resemblesReal: z.enum(AI_RESEMBLES_REAL).optional(),
  /** The generation rules the declarer followed for an image or a video (services/ai/gen-rules.ts). */
  rulesFollowed: z.array(z.string().trim().min(1).max(INPUT_LIMITS.id)).max(20).optional(),
  /** The exact bytes, hashed server-side. Prefer this over `contentHash` when you hold them. */
  content: z.string().max(2_000_000).optional(),
  /** A pre-computed `sha256:<64 lower-case hex>`, when the declarer holds bytes we should not see. */
  contentHash: z.string().trim().regex(CONTENT_HASH_PATTERN, 'contentHash must be `sha256:<64 lower-case hex>`').max(INPUT_LIMITS.id).optional(),
  generatedAt: z.string().trim().max(40).optional(),
  generator: z.object({
    model: z.string().trim().min(1).max(400).optional(),
    provider: z.string().trim().min(1).max(400).optional(),
    pipeline: z.string().trim().min(1).max(400).optional(),
    upstreamMarks: z.enum(AI_UPSTREAM_MARKS).optional(),
  }).optional(),
  sources: z.array(AiProvenanceSourceSchema).max(100).optional(),
  derivedFrom: z.array(z.string().trim().min(1).max(400)).max(100).optional(),
  notes: z.string().trim().max(1_000).optional(),
  /**
   * Attach the record to one of the caller's OWN memory keys. The key is resolved inside the
   * caller's own namespace — there is no way to name someone else's — which is what makes "a
   * principal may only declare provenance for content in its own namespace" true by construction
   * rather than by a check that could be forgotten.
   */
  attachToMemoryKey: z.string().trim().min(1).max(500).optional(),
});

/**
 * Send a provenance HTML page under the tightest policy the page can actually run under.
 *
 * DEPTH, NOT THE FIX. The fix for a hostile `sources[].url` is the scheme allowlist in
 * ai-provenance-page.ts safeHref(); this is the layer that holds if something else on this page
 * ever becomes an href and somebody forgets. `script-src` inherits `'none'` from `default-src`,
 * which also neutralises a `javascript:` URI outright.
 *
 * The list is short because the page's needs are, and they were checked rather than guessed: it
 * loads no images, no fonts, no scripts and no external stylesheet — one inline `<style>` is the
 * whole of it. `frame-ancestors 'none'` because a compliance statement should not be reframable by
 * the app it is a statement about.
 */
function sendProvenanceHtml(res: Response, html: string): void {
  res.setHeader('Content-Security-Policy',
    "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.type('html').send(html);
}

export function aiProvenanceRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();

  // Both read endpoints are unauthenticated, so they are keyed by IP, not by GAII: anonymous mode
  // injects ONE shared identity for every visitor, which would collapse a GAII-keyed limiter into a
  // single global bucket and let one caller exhaust it for everyone.
  //
  // They get SEPARATE bucket stores on purpose. A detection sweep over many hashes and a reader
  // resolving individual record ids are different budgets, and sharing one store means a burst of
  // detection queries silently stops labels resolving on ordinary pages — which is the failure that
  // matters most, since a label that cannot resolve reads as "no provenance".
  const hashLookupRateLimit = rateLimit({ windowMs: 60_000, max: 60, keyBy: 'ip' });
  const resolveRateLimit = rateLimit({ windowMs: 60_000, max: 120, keyBy: 'ip' });
  // Named, so aimeat_provenance_embed counts in the same store (mcp/area-rate-limit.ts ROUTE_LIMIT_OF_TOOL).
  const declareRateLimit = rateLimit(config.rateLimits.memory, undefined, 'provenance.declare');

  /** The signed-in caller, or undefined for a visitor without a session. */
  function signedIn(req: Request): CallerContext | undefined {
    // optionalAuth() injects a shared anonymous identity, so `req.auth` is truthy even for an
    // anonymous caller — checking `!req.auth` here would hand every visitor the same owner scope.
    if (!req.auth || req.auth.anonymous || isAnonymousPrincipal(req.auth)) return undefined;
    return callerOf(req, config.nodeId, storage);
  }

  /**
   * The account whose private records this caller sees, beside the public ones. Never trusts a
   * client-supplied id. A record says which model wrote what, for whom and from which sources, so it is
   * content of the account: the person sees it in person, and an app or an agent of theirs when its
   * session may read their content (`memory:read`) or states provenance for them (`provenance:write`).
   * Any other token is answered as a visitor is.
   */
  function callerOwner(caller: CallerContext | undefined): string | undefined {
    if (!caller) return undefined;
    return caller.inPerson || caller.has('memory:read') || caller.has(PROVENANCE_WRITE_SCOPE) ? ownerGhiiOf(caller.principal) : undefined;
  }

  /** An agent's own record: it made the statement itself, so it may read it back whatever it holds. */
  const isOwnStatement = (caller: CallerContext | undefined, row: AiProvenanceRecordRow): boolean =>
    !!caller && !caller.roles.includes('app') && row.principal === caller.principal;

  /**
   * Serve a record, projected to what this surface is allowed to show, with its disclosure decided
   * for its content as it is now: `public` when anything public points at the record. The stored
   * block is what was decided at mint; a record whose item went public later owes the label now.
   */
  function serve(row: AiProvenanceRecordRow, isOwner: boolean, isPublic: boolean) {
    const decided = {
      ...row.record,
      disclosure: servedDisclosure(row.record, { visibility: isPublic ? 'public' : 'private' }, config.aiLabelPublic),
    };
    // AIMEAT_AI_PROVENANCE_DETAIL governs what a PUBLIC surface serves and nothing else: the owner
    // always sees the whole record, and the stored record is never reduced.
    const record = isOwner ? decided : projectForDetail(decided, config.aiProvenanceDetail);
    return {
      id: row.id,
      content_hash: row.contentHash,
      generated_at: row.generatedAt,
      // The document keeps ONE spelling on every carrier it travels on — camelCase — while the
      // fields around it are route DTO fields and stay snake_case. Different kinds of thing.
      provenance: record,
    };
  }

  // ── GET /v1/schemas/ai-provenance/v1.json ──
  // Served RAW (not in the AIMEAT envelope) and versioned, because the consumers are external JSON
  // Schema validators that expect a schema document at the URL, not a schema wrapped in a protocol.
  router.get(AI_PROVENANCE_SCHEMA_PATH, (_req: Request, res: Response) => {
    res.type('application/schema+json');
    // Immutable by promise: a v2 gets its own URL rather than mutating under a pinned consumer.
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.json(aiProvenanceJsonSchema(config.baseUrl));
  });

  // ── GET /v1/provenance/by-hash/:sha256 ──
  // PUBLIC and UNAUTHENTICATED for public content. See the file header for why this is not an
  // admin API. An authenticated caller additionally sees their own private records; the widening is
  // done in SQL, so a third party's private row never enters the process.
  router.get('/v1/provenance/by-hash/:sha256', hashLookupRateLimit, async (req: Request, res: Response) => {
    const raw = String(req.params.sha256 ?? '').trim().toLowerCase();
    const hash = raw.startsWith('sha256:') ? raw : `sha256:${raw}`;
    if (!CONTENT_HASH_PATTERN.test(hash)) {
      return res.status(400).json(error(config.nodeId, 'INVALID_HASH',
        'Expected a SHA-256 digest as 64 lower-case hex characters, with or without the `sha256:` prefix.'));
    }

    const owner = callerOwner(signedIn(req));
    const found = await storage.findAiProvenanceByHash(hash, { limit: HASH_PAGE, ...(owner ? { ownerGhii: owner } : {}) });
    // The records an open workspace share or a served page hands to anyone, which the SQL rule cannot
    // see (services/share/provenance.ts, aiprov E1). Up to the same page size, listed once. They are
    // looked up on a full page too, so the answer says how much there is.
    const shared = await findShareOpenedProvenanceByHash(storage, config, hash, new Set(found.items.map(r => r.id)), HASH_PAGE);
    const rows = [...found.items, ...shared.items].slice(0, HASH_PAGE);
    const total = found.total + shared.items.length;
    // An anonymous caller only ever receives public rows; an owner's own may be private. The answer
    // is also the surface each disclosure is decided against, and a share counts as public.
    const pub = owner ? await publiclyResolvableWithShares(storage, config, rows.map((r) => r.id)) : undefined;
    res.json(success(config.nodeId, {
      content_hash: hash,
      // An empty list is a real, useful answer here: "this node has no statement about these bytes".
      // It is NOT "a human wrote it" — absence is unstated, and the caller must read it that way.
      count: rows.length,
      // How many this lookup found, and whether this page leaves some out: a page that is full of one
      // party's statements must not read as the whole answer.
      total,
      truncated: total > rows.length || shared.more,
      records: rows.map((r) => serve(r, !!owner && r.ownerGhii === owner, pub ? pub.has(r.id) : true)),
    }, [
      { description: 'The record schema', method: 'GET', url: AI_PROVENANCE_SCHEMA_PATH },
    ]));
  });

  // ── GET /v1/provenance/:id ──
  router.get('/v1/provenance/:id', resolveRateLimit, async (req: Request, res: Response) => {
    const row = await storage.getAiProvenance(String(req.params.id ?? ''));
    const caller = signedIn(req);
    const isOwner = !!row && (row.ownerGhii === callerOwner(caller) || isOwnStatement(caller, row));

    // VISIBILITY FOLLOWS THE CONTENT. Not a flag on the record — a live question about whether
    // anything public points at it. Publishing the content makes this resolve; unpublishing takes
    // it straight back to the 404 below, with nothing to remember to do.
    // Asked for the owner too: the answer is also the surface the disclosure is decided against. An
    // open workspace share counts: it serves the content to anyone (aiprov E1).
    const linkedPublic = !!row && (await publiclyResolvableWithShares(storage, config, [row.id])).has(row.id);
    const isPublic = linkedPublic && !isOwner;

    // A person may be reading this: the visible label's "details" link lands here. Negotiated the
    // same way /v1/ai-transparency does — only a client that ranks text/html ABOVE application/json
    // gets the page, which is what a browser does and what curl, fetch() and agents do not.
    const asPage = prefersHtmlPage(req);
    res.vary('Accept');

    // ONE 404 for all of "no such record", "not yours" and "its content is not public". Different
    // answers here would turn this endpoint into an oracle for which ids exist on this node — and
    // the HTML branch has to be equally uninformative or it reopens what this closed. Same status,
    // same single code path, no variant that says more.
    if (!row || (!isPublic && !isOwner)) {
      if (asPage) {
        sendProvenanceHtml(res.status(404), provenanceNotFoundPage({
          baseUrl: config.baseUrl, locale: detectLocale(req.headers['accept-language']),
        }));
        return;
      }
      return res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No such provenance record.'));
    }

    // `serve(row, isOwner)` FIRST, then render: the page shows exactly what the JSON would have
    // served this caller. Rendering from the raw row would widen the owner projection in the one
    // format nobody diffs.
    if (asPage) {
      // `.provenance` off the SAME projection the JSON branch sends — not `row.record`. One
      // expression decides what this caller may see, in both formats.
      sendProvenanceHtml(res, provenancePage(serve(row, isOwner, linkedPublic).provenance, {
        baseUrl: config.baseUrl,
        locale: detectLocale(req.headers['accept-language']),
        recordUrl: `${config.baseUrl.replace(/\/+$/, '')}/v1/provenance/${row.id}`,
      }));
      return;
    }
    // The correction procedure, offered where a person actually arrives: a visible label's "details"
    // link lands here, so this is the one page where somebody who thinks a label is wrong or missing
    // already has the identifier in front of them (Code of Practice Section 2, Commitment 2).
    res.json(success(config.nodeId, serve(row, isOwner, linkedPublic), [
      {
        description: 'Report this as mislabelled or undisclosed AI content',
        method: 'POST',
        url: '/v1/flags',
      },
      { description: 'How this node marks AI content', method: 'GET', url: '/v1/ai-transparency' },
    ]));
  });

  // ── POST /v1/provenance/embed ──
  // Write the provenance INTO an exported file in the caller's storage (PNG, JPEG, PDF, CBZ) and store
  // the marked copy beside it (services/provenance-embed/; Comicland v3 A-8). The file carries the
  // IPTC digital source type and the records' addresses wherever it goes.
  router.post('/v1/provenance/embed',
    requireAuth(), requireScope('storage:write'), declareRateLimit,
    async (req: Request, res: Response) => {
      const body = (req.body ?? {}) as { storage_key?: unknown; provenance_ids?: unknown; output_key?: unknown; composite?: unknown };
      if (typeof body.storage_key !== 'string' || !body.storage_key || !Array.isArray(body.provenance_ids)) {
        return res.status(400).json(error(config.nodeId, 'INVALID_BODY', 'Name the file (storage_key) and the provenance records it was made from (provenance_ids).'));
      }
      try {
        const r = await embedProvenance({ storage, config }, {
          principal: resolveIdentity(req.auth!, config.nodeId), storageKey: body.storage_key,
          provenanceIds: body.provenance_ids.filter((x): x is string => typeof x === 'string'),
          ...(typeof body.output_key === 'string' && body.output_key ? { outputKey: body.output_key } : {}),
          ...(typeof body.composite === 'boolean' ? { composite: body.composite } : {}),
          caller: callerOf(req, config.nodeId, storage), ...(req.auth!.app ? { app: req.auth!.app } : {}),
        });
        return res.json(success(config.nodeId, {
          ...(r.publishRequest ? { publish_request: r.publishRequest } : {}),
          ...(r.aiProvenanceId ? { ai_provenance_id: r.aiProvenanceId } : {}),
          storage_key: r.storageKey, mime_type: r.mime, size: r.size, format: r.format, visibility: r.visibility,
          digital_source_type: r.digitalSourceType, records: r.records, ...(r.pages !== undefined ? { pages: r.pages } : {}),
        }, [{ description: 'Download the marked file', method: 'GET', url: `/v1/storage/${r.storageKey.split('/').map(encodeURIComponent).join('/')}` }]));
      } catch (e) {
        if (e instanceof EmbedError) {
          if (e.status === 503) res.setHeader('Retry-After', '30');
          return res.status(e.status).json(error(config.nodeId, e.code, e.message));
        }
        throw e;
      }
    });

  // ── POST /v1/provenance ──
  // Declare provenance for content produced elsewhere. Scope-gated (owner sessions bypass scopes,
  // as everywhere), rate-limited, and confined to the caller's own namespace by construction.
  // Attaching the record to a memory key changes that memory record, so it asks the word an ordinary
  // write of the key asks, through the same middleware and with the same one-press address.
  const attachNeedsWrite = requireScope('memory:write');
  router.post('/v1/provenance',
    requireAuth(), requireScope('provenance:write'), declareRateLimit,
    (req: Request, res: Response, next: NextFunction) => {
      if ((req.body as { attachToMemoryKey?: unknown } | undefined)?.attachToMemoryKey) attachNeedsWrite(req, res, next);
      else next();
    },
    async (req: Request, res: Response) => {
      const parsed = DeclareProvenanceSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json(error(config.nodeId, 'INVALID_BODY', 'Invalid provenance declaration.', 400, {
          violations: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
        }));
      }
      const input = parsed.data;
      if (!input.content && !input.contentHash) {
        return res.status(400).json(error(config.nodeId, 'INVALID_BODY',
          'Supply `content` (hashed here) or a pre-computed `contentHash`. A record about no particular bytes cannot be looked up later.'));
      }
      if (input.generatedAt && Number.isNaN(Date.parse(input.generatedAt))) {
        return res.status(400).json(error(config.nodeId, 'INVALID_BODY', 'generatedAt must be an ISO 8601 date-time.'));
      }
      if (input.generatedAt && Date.parse(input.generatedAt) > Date.now() + CLOCK_MARGIN_MS) {
        return res.status(400).json(error(config.nodeId, 'INVALID_BODY', 'generatedAt is later than now. Say when the content was made, or leave the field out.'));
      }

      // The acting principal (GAII/GEAI/GHII) is what we attribute to; the OWNER is what we
      // authorize against. Both come from the resolved identity — never from the request body.
      const caller = callerOf(req, config.nodeId, storage);
      const principal = caller.principal;
      const ownerGhii = ownerGhiiOf(principal);
      const refuse = (r: AttachRefusal) => res.status(r.status).json(error(config.nodeId, r.code, r.message, r.status, r.details as Record<string, unknown> | undefined));

      // Attaching is confined to the caller's own namespace because the key is looked up IN that
      // namespace. There is no request shape that names another owner's record.
      let attachTo: string | undefined;
      // The surface the disclosure block is pre-rendered against. When the caller is attaching the
      // record to something, we KNOW where it is about to be served — so use that item's visibility
      // instead of the private default. Without this a declared record always claimed "no label
      // owed", including for a record attached to a public key, which made the pre-rendered block a
      // statement about a surface the content was never on.
      let surface: SurfaceContext = { visibility: 'private', humanAudience: true };
      if (input.attachToMemoryKey) {
        const existing = await storage.getMemory(principal, input.attachToMemoryKey);
        if (!existing) {
          return res.status(404).json(error(config.nodeId, 'NOT_FOUND',
            `No memory record "${input.attachToMemoryKey}" in your namespace.`));
        }
        const refused = await attachKeyRefusal({ storage, config }, caller, existing);
        if (refused) return refuse(refused);
        attachTo = input.attachToMemoryKey;
        surface = { visibility: existing.visibility, humanAudience: true };
      }

      const held: AiProvenanceRecordRow[] = [];
      const row = await mintProvenance(storage, {
        stampedBy: 'principal',
        ownerGhii,
        principal,
        level: input.level,
        humanInvolvement: input.humanInvolvement,
        method: input.method,
        mediaKind: input.mediaKind,
        mediaType: input.mediaType,
        resemblesReal: input.resemblesReal,
        ...(input.rulesFollowed?.length ? { rulesFollowed: input.rulesFollowed } : {}),
        content: input.content,
        contentHash: input.contentHash,
        generatedAt: input.generatedAt,
        generator: input.generator,
        sources: input.sources,
        derivedFrom: input.derivedFrom,
        notes: input.notes,
        surface,
        labelPolicy: config.aiLabelPublic,
        nodeId: config.nodeId,
        baseUrl: config.baseUrl,
      }, held);

      // The record is held until the attach has landed: the store is append-only, so one minted for
      // an attach that is refused could not be taken back (services/ai/provenance-attach.ts).
      if (attachTo) {
        const refused = await attachRecordToKey(storage, caller, attachTo, row, input.content);
        if (refused) return refuse(refused);
      }
      await storeHeldProvenance(storage, held);

      res.status(201).json(success(config.nodeId, serve(row, true, surface.visibility === 'public'), [
        { description: 'Resolve this record', method: 'GET', url: `/v1/provenance/${row.id}` },
        ...(row.contentHash
          ? [{ description: 'Look it up by content hash', method: 'GET', url: `/v1/provenance/by-hash/${row.contentHash.replace('sha256:', '')}` }]
          : []),
      ]));
    });

  return router;
}

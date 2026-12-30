/**
 * @file src/routes/apps/app-space.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The REST routes of an app's own space (services/app-space/), under
 *   /v1/apps/{appId}/space, where appId is the app's stable id (`app_<uuidv7>`). Thin: each route asks
 *   the service, which asks the one access decision (services/app-space/access.ts), and renders its
 *   answer. Mounted BEFORE the apps routers, so `/v1/apps/:owner/:filename` never takes `app_…/space`.
 *
 *   NO SCOPE WORD ON THE ROUTE, ON PURPOSE. The decision reads who the caller is: the app's own token
 *   writes for a person who builds the app, by that person's build level and with no word; an agent
 *   needs app:write; a public part reads with no credential at all. A word on the route would refuse
 *   the first and the last (security/route-scope-exemptions.json names each route).
 *
 *   A signed-out request is the anonymous caller: it reads the parts the app's data map declares
 *   public, and nothing else. A file is served with `nosniff` and a sandbox policy, so a page stored in
 *   an app space never runs on this node's origin.
 * @structure appSpaceRouter(config, storage)
 * @usage app.use(appSpaceRouter(config, storage)); // before the apps routers
 * @version-history
 *   v1.5.2 — 2026-12-30 — PUT and DELETE .../space/files/* ask the sign-in again when the body has arrived.
 *   v1.5.1 — 2026-12-22 — A file is sent as cacheable by anyone only when locateSpaceFile says every
 *     reader gets it: never one of an app the operator hid (security review portion 30).
 *   v1.5.0 — 2026-12-15 — GET .../space/files/* with `?details=true` answers the file's details as JSON,
 *     and the text of a small text file (spaceFileDetails, the answer of aimeat_app_space_read), so the
 *     CLI dispatch reads a file as the node MCP tool does.
 *   v1.4.0 — 2026-12-14 — GET .../space/files/* is served through serveStoredFile: byte ranges, HEAD
 *     without the bytes, ETag and Last-Modified, a large file in an object store by a signed address.
 *     It read the whole file and answered 200 to a Range, so Safari played no audio from an app space.
 *   v1.3.0 — 2026-12-09 — The adopt routes: GET, POST /v1/apps/:appId/space/adopt and POST .../adopt/release
 *     (services/app-space/adopt.ts; app space phase 5).
 *   v1.2.0 — 2026-12-08 — GET /v1/apps/:appId/space/overview: the space part by part (app space phase 4).
 *   v1.1.1 — 2026-12-08 — Every writing route takes requireAuth() at the door (check:open-writes); the
 *     service still decides who of the signed-in callers writes. Reads stay open for public parts.
 *   v1.1.0 — 2026-12-08 — The row spaces: GET, POST and DELETE under /v1/apps/{appId}/space/rows/{space}
 *     (services/app-space/rows.ts). A refusal carries the service's details (a schema refusal's rows).
 *   v1.0.0 — 2026-12-08 — Initial (wish-sovelluksen-oma-tila-muisti-tiedostot-ja-rivit-ilman-laajenn).
 */
import { Router, raw, type Request, type Response, type RequestHandler } from 'express';
import { z } from 'zod';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { success, error } from '../../middleware/envelope.js';
import { requireAuth, askSignInAgain } from '../../auth/middleware.js';
import { accountReadOnlyGuard } from '../../middleware/account-read-only-guard.js';
import { callerFromAuth, type CallerContext } from '../../services/caller-context.js';
import { isAnonymousPrincipal } from '../../auth/anonymous-principal.js';
import { validateBody } from '../../models/schemas.js';
import { INPUT_LIMITS } from '../../models/input-limits.js';
import { listSpaceKeys, readSpaceKey, writeSpaceKey, deleteSpaceKey } from '../../services/app-space/memory.js';
import { listSpaceFiles, locateSpaceFile, spaceFileDetails, uploadSpaceFile, spaceUploadUrl, deleteSpaceFile } from '../../services/app-space/files.js';
import { spaceUsageView } from '../../services/app-space/usage.js';
import { spaceOverview } from '../../services/app-space/overview.js';
import { promoteSpace } from '../../services/app-space/promote.js';
import { adoptPlan, adoptCopy, adoptRelease } from '../../services/app-space/adopt.js';
import { appendSpaceRows, listSpaceRows, deleteSpaceRow } from '../../services/app-space/rows.js';
import { serveStoredFile } from '../../utils/http-range.js';
import { directReadUrl } from '../upload-storage.js';
import { extractKey } from '../storage-files-request.js';
import { isAppId } from '../../utils/app-id.js';

type Refusal = { ok: false; status: number; code: string; message: string; details?: Record<string, unknown> };

/** Content of an app space is data, never a page of this origin. */
const SPACE_FILE_CSP = "default-src 'none'; sandbox";

const Side = z.enum(['live', 'draft']).optional();
const KeyWriteSchema = z.object({
  value: z.unknown(),
  expected_version: z.number().int().min(0).optional(),
  side: Side,
}).strict();
const TextFileSchema = z.object({
  path: z.string().max(300),
  content: z.string().max(1024),
  mime_type: z.string().max(INPUT_LIMITS.id).optional(),
  side: Side,
}).strict();
const UploadUrlSchema = z.object({
  path: z.string().max(300),
  mime_type: z.string().max(INPUT_LIMITS.id).optional(),
  side: Side,
}).strict();
const RowsAppendSchema = z.object({
  rows: z.array(z.object({
    row_id: z.string().max(200).optional(),
    occurred_at: z.string().max(40).optional(),
    body: z.record(z.string(), z.unknown()),
  }).strict()).min(1).max(100),
  side: Side,
}).strict();
const PromoteSchema = z.object({
  prefix: z.string().max(200).optional(),
  folder: z.string().max(300).optional(),
  only: z.enum(['keys', 'files']).optional(),
}).strict().optional();
const AdoptSchema = z.object({
  sources: z.array(z.string().max(1000)).max(50).optional(),
}).strict().optional();

export function appSpaceRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  const deps = { storage, config };

  // Only an app id reaches these routes; `/v1/apps/<owner>/space/...` of an app named "space" goes on
  // to the apps routers as before.
  router.use('/v1/apps/:appId/space', (req, _res, next) => (isAppId(req.params.appId) ? next() : next('router')));

  /** The caller of the request; a request without a real credential is the anonymous reader. */
  const callerFor = (req: Request): CallerContext => {
    const auth = req.auth && !isAnonymousPrincipal(req.auth) ? req.auth : null;
    return callerFromAuth(auth ?? { sub: 'anonymous', owner: 'anonymous', roles: [], scopes: [], anonymous: true }, config.nodeId, storage);
  };
  const askOf = (req: Request) => {
    const body = Buffer.isBuffer(req.body) ? undefined : req.body as { side?: unknown } | undefined;
    const side = req.query.side ?? body?.side;
    return {
      caller: callerFor(req),
      appClaim: req.auth?.app ?? null,
      draftClaim: req.auth?.app_space === 'draft',
      appId: req.params.appId as string,
      ...(side === 'draft' || side === 'live' ? { side: side as 'draft' | 'live' } : {}),
    };
  };
  const refuse = (res: Response, r: Refusal) => res.status(r.status).json(error(config.nodeId, r.code, r.message, r.status, r.details));
  const num = (v: unknown) => (typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : undefined);
  const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
  const pathOf = (req: Request) => extractKey({ key: req.params.path as string | string[] });
  const without = <T extends { ok: true }>(o: T) => { const { ok: _ok, ...rest } = o; void _ok; return rest; };
  // The file's bytes as the body of a PUT; JSON is parsed by the node's JSON parser before this route
  // (server.ts) and is stored as the value serialized again. On the DELETE too, so both writing verbs
  // of one path name the same guards; a DELETE has no body to parse.
  const fileBody: RequestHandler = (req, res, next) =>
    raw({ type: (r) => !/application\/json/i.test(r.headers['content-type'] || ''), limit: config.storageMaxFileSizeMb * 1024 * 1024 })(req, res, next);

  router.get('/v1/apps/:appId/space/keys', async (req, res) => {
    const out = await listSpaceKeys(deps, { ...askOf(req), prefix: str(req.query.prefix), limit: num(req.query.limit), cursor: str(req.query.cursor) });
    if (!out.ok) return refuse(res, out);
    res.json(success(config.nodeId, without(out)));
  });

  router.get('/v1/apps/:appId/space/keys/:key', async (req, res) => {
    const out = await readSpaceKey(deps, { ...askOf(req), key: req.params.key as string });
    if (!out.ok) return refuse(res, out);
    res.json(success(config.nodeId, without(out)));
  });

  router.put('/v1/apps/:appId/space/keys/:key', requireAuth(), validateBody(KeyWriteSchema, config.nodeId), async (req, res) => {
    const body = (req as Request & { validated: z.infer<typeof KeyWriteSchema> }).validated;
    const out = await writeSpaceKey(deps, {
      ...askOf(req), key: req.params.key as string, value: body.value,
      ...(body.expected_version !== undefined ? { expectedVersion: body.expected_version } : {}),
    });
    if (!out.ok) return refuse(res, out);
    res.json(success(config.nodeId, without(out)));
  });

  router.delete('/v1/apps/:appId/space/keys/:key', requireAuth(), async (req, res) => {
    const out = await deleteSpaceKey(deps, { ...askOf(req), key: req.params.key as string });
    if (!out.ok) return refuse(res, out);
    res.json(success(config.nodeId, { ...without(out), deleted: true }));
  });

  router.get('/v1/apps/:appId/space/files', async (req, res) => {
    const out = await listSpaceFiles(deps, { ...askOf(req), folder: str(req.query.folder), limit: num(req.query.limit), cursor: str(req.query.cursor) });
    if (!out.ok) return refuse(res, out);
    res.json(success(config.nodeId, without(out)));
  });

  // A small text file sent as JSON, for a client that sends only JSON (the CLI dispatch, an AI's tool).
  router.post('/v1/apps/:appId/space/files', requireAuth(), validateBody(TextFileSchema, config.nodeId), async (req, res) => {
    const body = (req as Request & { validated: z.infer<typeof TextFileSchema> }).validated;
    const out = await uploadSpaceFile(deps, {
      ...askOf(req), path: body.path, data: Buffer.from(body.content, 'utf8'), mimeType: body.mime_type ?? 'text/plain',
    });
    if (!out.ok) return refuse(res, out);
    res.status(201).json(success(config.nodeId, without(out)));
  });

  router.post('/v1/apps/:appId/space/upload-url', requireAuth(), validateBody(UploadUrlSchema, config.nodeId), async (req, res) => {
    const body = (req as Request & { validated: z.infer<typeof UploadUrlSchema> }).validated;
    const out = await spaceUploadUrl(deps, { ...askOf(req), path: body.path, mimeType: body.mime_type });
    if (!out.ok) return refuse(res, out);
    res.json(success(config.nodeId, without(out)));
  });

  // Served like /v1/pub (utils/http-range.ts): a range is read as a range, HEAD reads no bytes, and
  // ETag and Last-Modified revalidate. Safari plays no audio or video from an address without ranges,
  // and no browser seeks in one.
  router.get('/v1/apps/:appId/space/files/{*path}', async (req, res) => {
    // `?details=true`: the file's details as JSON, and the text of a small text file, as
    // aimeat_app_space_read answers them (spaceFileDetails); the CLI dispatch reads this.
    if (req.query.details === 'true') {
      const details = await spaceFileDetails(deps, { ...askOf(req), path: pathOf(req) });
      if (!details.ok) return refuse(res, details);
      res.setHeader('Cache-Control', 'private, no-store');
      return res.json(success(config.nodeId, details.details));
    }
    const out = await locateSpaceFile(deps, { ...askOf(req), path: pathOf(req) });
    if (!out.ok) return refuse(res, out);
    const { shared } = out;
    // A public part is the same for everyone and may be cached and read from another origin; any other is not.
    res.setHeader('Cache-Control', shared ? 'public, max-age=300' : 'private, no-store');
    res.setHeader('Cross-Origin-Resource-Policy', shared ? 'cross-origin' : 'same-site');
    // A ranged reader on the app's own origin reads these from a cross-origin response.
    res.setHeader('Access-Control-Expose-Headers', 'Content-Range, Accept-Ranges, Content-Length, ETag, Last-Modified');
    const served = await serveStoredFile(res, { ...out.file, contentSecurityPolicy: SPACE_FILE_CSP }, req.headers.range, {
      range: (start, length) => storage.readStorageFileRange(out.owner, out.key, start, length),
      all: async () => (await storage.getStorageFile(out.owner, out.key))?.data ?? null,
      direct: () => directReadUrl(storage, out.owner, out.key),
    }, { headOnly: req.method === 'HEAD', conditionals: req.headers });
    if (!served && !res.headersSent) {
      refuse(res, { ok: false, status: 404, code: 'NOT_FOUND', message: `This app space holds no file "${pathOf(req)}" on its ${out.side} side.` });
    }
  });

  // The sign-in is asked again when the body has arrived: the decision below reads what the caller holds now.
  router.put('/v1/apps/:appId/space/files/{*path}', requireAuth(), fileBody, askSignInAgain(), accountReadOnlyGuard(config.nodeId, () => storage), async (req, res) => {
    const json = /application\/json/i.test(req.headers['content-type'] || '');
    const data = Buffer.isBuffer(req.body) ? req.body
      : json && req.body !== undefined ? Buffer.from(JSON.stringify(req.body), 'utf8') : Buffer.alloc(0);
    if (data.length === 0) return refuse(res, { ok: false, status: 400, code: 'INVALID_INPUT', message: 'Send the file\'s bytes as the request body, with its Content-Type.' });
    const out = await uploadSpaceFile(deps, {
      ...askOf(req), path: pathOf(req), data, mimeType: str(req.headers['content-type']) ?? 'application/octet-stream',
    });
    if (!out.ok) return refuse(res, out);
    res.status(201).json(success(config.nodeId, without(out)));
  });

  // A delete reads a body too, so it asks again as the upload does.
  router.delete('/v1/apps/:appId/space/files/{*path}', requireAuth(), fileBody, askSignInAgain(), accountReadOnlyGuard(config.nodeId, () => storage), async (req, res) => {
    const out = await deleteSpaceFile(deps, { ...askOf(req), path: pathOf(req) });
    if (!out.ok) return refuse(res, out);
    res.json(success(config.nodeId, { ...without(out), deleted: true }));
  });

  router.get('/v1/apps/:appId/space/usage', async (req, res) => {
    const out = await spaceUsageView(deps, askOf(req));
    if (!out.ok) return refuse(res, out);
    res.json(success(config.nodeId, without(out)));
  });

  // What the space holds part by part, for App Catalog's Application data and the operator's dialog
  // (services/app-space/overview.ts): the same readers as the usage.
  router.get('/v1/apps/:appId/space/overview', async (req, res) => {
    const out = await spaceOverview(deps, { ...askOf(req), side: req.query.side === 'draft' ? 'draft' : 'live' });
    if (!out.ok) return refuse(res, out);
    res.json(success(config.nodeId, without(out)));
  });

  router.post('/v1/apps/:appId/space/promote', requireAuth(), validateBody(PromoteSchema, config.nodeId), async (req, res) => {
    const body = (req as Request & { validated: z.infer<typeof PromoteSchema> }).validated ?? {};
    const out = await promoteSpace(deps, { ...askOf(req), prefix: body.prefix, folder: body.folder, ...(body.only ? { only: body.only } : {}) });
    if (!out.ok) return refuse(res, out);
    res.json(success(config.nodeId, without(out)));
  });

  // ── Adopt: an app's content moved into its space from personal storage (services/app-space/adopt.ts) ──

  router.get('/v1/apps/:appId/space/adopt', requireAuth(), async (req, res) => {
    const out = await adoptPlan(deps, { caller: callerFor(req), appId: req.params.appId as string });
    if (!out.ok) return refuse(res, out);
    res.json(success(config.nodeId, without(out)));
  });

  router.post('/v1/apps/:appId/space/adopt', requireAuth(), validateBody(AdoptSchema, config.nodeId), async (req, res) => {
    const body = (req as Request & { validated: z.infer<typeof AdoptSchema> }).validated ?? {};
    const out = await adoptCopy(deps, { caller: callerFor(req), appId: req.params.appId as string, ...(body.sources ? { sources: body.sources } : {}) });
    if (!out.ok) return refuse(res, out);
    res.json(success(config.nodeId, without(out)));
  });

  router.post('/v1/apps/:appId/space/adopt/release', requireAuth(), validateBody(AdoptSchema, config.nodeId), async (req, res) => {
    const body = (req as Request & { validated: z.infer<typeof AdoptSchema> }).validated ?? {};
    const out = await adoptRelease(deps, { caller: callerFor(req), appId: req.params.appId as string, ...(body.sources ? { sources: body.sources } : {}) });
    if (!out.ok) return refuse(res, out);
    res.json(success(config.nodeId, without(out)));
  });

  // ── Row spaces: what the app's users append in their own name (services/app-space/rows.ts) ──

  router.get('/v1/apps/:appId/space/rows/:space', async (req, res) => {
    let where: Record<string, unknown> | undefined;
    if (typeof req.query.where === 'string' && req.query.where) {
      try {
        const parsed = JSON.parse(req.query.where) as unknown;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
        where = parsed as Record<string, unknown>;
      } catch (err) {
        return refuse(res, { ok: false, status: 400, code: 'INVALID_INPUT', message: `where must be a JSON object of field and value, such as {"level":"3"} (${String(err)}).` });
      }
    }
    const order = str(req.query.order);
    const out = await listSpaceRows(deps, {
      ...askOf(req), space: req.params.space as string, where,
      mine: req.query.mine === 'true', since: str(req.query.since), until: str(req.query.until), changedSince: str(req.query.changed_since),
      ...(order === 'asc' || order === 'desc' || order === 'rank-desc' || order === 'rank-asc' ? { order } : {}),
      limit: num(req.query.limit), cursor: str(req.query.cursor),
    });
    if (!out.ok) return refuse(res, out);
    res.json(success(config.nodeId, without(out)));
  });

  router.post('/v1/apps/:appId/space/rows/:space', requireAuth(), validateBody(RowsAppendSchema, config.nodeId), async (req, res) => {
    const body = (req as Request & { validated: z.infer<typeof RowsAppendSchema> }).validated;
    const out = await appendSpaceRows(deps, {
      ...askOf(req), space: req.params.space as string,
      rows: body.rows.map(r => ({ rowId: r.row_id, occurredAt: r.occurred_at, body: r.body })),
    });
    if (!out.ok) return refuse(res, out);
    res.status(201).json(success(config.nodeId, without(out)));
  });

  router.delete('/v1/apps/:appId/space/rows/:space/:rowId', requireAuth(), async (req, res) => {
    const out = await deleteSpaceRow(deps, { ...askOf(req), space: req.params.space as string, rowId: req.params.rowId as string });
    if (!out.ok) return refuse(res, out);
    res.json(success(config.nodeId, without(out)));
  });

  return router;
}

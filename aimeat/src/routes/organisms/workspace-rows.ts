/**
 * @file src/routes/organisms/workspace-rows.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The REST surface for workspace ROW spaces: append, the paged read, one row, the two
 *   retention deletes, the stats a workspace index shows instead of rows, and a row's kept
 *   revisions with their restore.
 *
 *   THESE HANDLERS DECIDE NOTHING. Every access check, quota gate and retention sweep lives in
 *   services/workspace-rows/row-service.ts, which the MCP tools and the CLI dispatch call too. That
 *   is not tidiness: the same defect has already been fixed three separate times inside one MCP
 *   tool because a rule lived in one door and not the other.
 *
 *   THE SPACE IS IN THE PATH AND THE WORKSPACE IS IN `?ws=`, matching every other workspace route
 *   on this router rather than inventing a second address shape for the same thing.
 *
 *   REGISTRATION ORDER IS LOAD-BEARING: `/rows/:space/stats` is declared before `/rows/:space/:rowId`,
 *   or Express hands "stats" to the row lookup as an id and the endpoint answers 404 forever.
 * @structure registerOrganismWorkspaceRowRoutes(router, config, storage)
 * @usage registerOrganismWorkspaceRowRoutes(router, config, storage) in routes/organisms.ts
 * @version-history
 *   2026-12-29 — The two row deletes pass the caller's reader, for the owner's notice of an unread delete.
 *   2026-12-25 — The append takes expected_updated_at on a row and answers updated_at for each (409 VERSION_CONFLICT).
 *   2026-12-15 — The append and restore limits are named (workspace.rows-append, workspace.row-restore),
 *     so aimeat_workspace_rows_append and _rows_restore count in them too (coherence C4, security review M16).
 *   2026-12-10 — The rate limit reads its setting (rate_limits.workspace_writes; config/usage-limits.ts), so the operator can change it; the default is unchanged.
 *   2026-11-07 — A refusal carries the service's `details`: an append or a restore refused by the
 *     space's JSON Schema answers 422 SCHEMA_VALIDATION_FAILED with the violations of each row
 *     (services/workspace-rows/row-schema.ts; developer ruling 2026-11-07).
 *   v1.5.0 — 2026-10-22 — GET .../rows/:space/:rowId/revisions and POST .../revisions/:revisionId/restore,
 *     on the row delete's two words, and `revisions_kept` in the append answer: a replacement by
 *     another writer family keeps the old content (secaudit 2026-10, v80; developer ruling 2026-10-22).
 *   v1.4.0 — 2026-10-13 — The row caller carries the session's scopes, which the fenced-space rule
 *     reads through the access rule (services/place/fenced-space.ts, ruled 2026-10-13).
 *   v1.3.0 — 2026-10-02 — The two DELETE routes need memory:purge beside organism:write: a removed
 *     row has no version history to come back from (Jouni, 2026-10-02).
 *   v1.2.0 — 2026-09-29 — Reading rows passes the caller's classification reader (TARGET-082).
 *   v1.1.0 — 2026-08-29 — The app path: `organism:rows` accepted beside organism:write/read, and
 *     the caller carries the grant's `app` claim for the space's `apps` list to match.
 *   v1.0.0 — 2026-08-26 — Initial.
 */
import type { Router, Request, Response } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { success, error } from '../../middleware/envelope.js';
// requireScope stays on the two DELETE routes: an app never removes rows, whatever the space says.
import { requireAuth, requireScope, requireAnyScope } from '../../auth/middleware.js';
import { rateLimit } from '../../middleware/rate-limit.js';
import { usageLimitOptions } from '../../config/usage-limits.js';
import { resolveIdentity } from '../../utils/gaii.js';
import { readerFor } from '../../services/classification/reader.js';
import {
  appendRows, readRows, readRow, deleteRow, deleteRowsBefore, spaceStats,
  listRowRevisions, restoreRowRevision,
  WorkspaceRowError,
  type RowCaller,
} from '../../services/workspace-rows/row-service.js';

export function registerOrganismWorkspaceRowRoutes(
  router: Router, config: AimeatConfig, storage: Storage,
): void {
  const deps = { storage, config };

  /** The session, in the two forms the service needs: one for the gate, one for what gets stored. */
  const callerOf = (req: Request): RowCaller => ({
    principal: req.auth?.sub ?? '',
    identity: resolveIdentity(req.auth!, config.nodeId),
    owner: (req.auth?.owner as string) ?? '',
    roles: req.auth?.roles ?? [],
    // The session's scopes, which the fenced-space rule reads through the access rule.
    scopes: req.auth?.scopes ?? [],
    // The app's own id on a role-'app' token, which the space's `apps` list is matched against.
    app: typeof req.auth?.app === 'string' ? req.auth.app : undefined,
  });

  /** The workspace id. Required: a row space belongs to one workspace, never to the organism at large. */
  const wsOf = (req: Request): string => {
    const ws = req.query.ws;
    return typeof ws === 'string' ? ws.trim() : '';
  };

  /**
   * One place that turns a service refusal into a response, so every door answers a given failure
   * with the same code and the same sentence.
   */
  const fail = (res: Response, err: unknown): void => {
    if (err instanceof WorkspaceRowError) {
      // `details` is set on a schema refusal: the violations of each failing row (row-schema.ts).
      res.status(err.statusCode).json(error(config.nodeId, err.code, err.message, err.statusCode, err.details));
      return;
    }
    throw err;
  };

  const needWs = (res: Response, ws: string): boolean => {
    if (ws) return true;
    res.status(400).json(error(config.nodeId, 'WS_REQUIRED', 'Name the workspace with ?ws=<workspace id>.'));
    return false;
  };

  /** Append one or many rows. */
  // `organism:rows` is the app-grantable half of the door: it lets a role-'app' session reach the
  // row service, which then admits it only to a space whose `apps` list names the app
  // (services/workspace-rows/row-service.ts, authorizeApp).
  router.post('/v1/organisms/:id/workspace/rows/:space',
    requireAuth(), requireAnyScope('organism:write', 'organism:rows'),
    rateLimit(usageLimitOptions(config, 'workspaceWrites'), undefined, 'workspace.rows-append'),
    async (req: Request, res: Response) => {
      const ws = wsOf(req);
      if (!needWs(res, ws)) return;
      try {
        const body = req.body ?? {};
        // One row or many, the same shape either way — the caller repeats only what differs. A bare
        // `body` is the single-row form, so appending one thing is not a nested array.
        const rows = Array.isArray(body.rows)
          ? body.rows
          : (body.body ? [body] : []);
        const result = await appendRows(deps, callerOf(req), {
          organismId: req.params.id as string,
          wsId: ws,
          space: req.params.space as string,
          rows: rows.map((r: Record<string, unknown>) => ({
            rowId: r.rowId ?? r.row_id,
            occurredAt: r.occurredAt ?? r.occurred_at,
            body: r.body,
            expectedUpdatedAt: r.expectedUpdatedAt !== undefined ? r.expectedUpdatedAt : r.expected_updated_at,
          })),
        });
        res.json(success(config.nodeId, {
          written: result.written, row_ids: result.rowIds, pruned: result.pruned,
          // The rows whose earlier content, written by another writer family, the node kept.
          revisions_kept: result.revisionsKept,
          // The version each row now has, to name in the next expected_updated_at.
          updated_at: result.updatedAt,
        }, [{
          description: 'Read them back', method: 'GET',
          url: `/v1/organisms/${req.params.id}/workspace/rows/${req.params.space}?ws=${ws}`,
        }]));
      } catch (err) { fail(res, err); }
    });

  /** What the space holds, without reading a row. Declared BEFORE /:rowId — see the header. */
  router.get('/v1/organisms/:id/workspace/rows/:space/stats',
    requireAuth(), requireAnyScope('organism:read', 'organism:rows'),
    async (req: Request, res: Response) => {
      const ws = wsOf(req);
      if (!needWs(res, ws)) return;
      try {
        const stats = await spaceStats(
          deps, callerOf(req), req.params.id as string, ws, req.params.space as string,
        );
        res.json(success(config.nodeId, { stats }));
      } catch (err) { fail(res, err); }
    });

  /** One page of rows. */
  router.get('/v1/organisms/:id/workspace/rows/:space',
    requireAuth(), requireAnyScope('organism:read', 'organism:rows'),
    async (req: Request, res: Response) => {
      const ws = wsOf(req);
      if (!needWs(res, ws)) return;
      try {
        const q = req.query as Record<string, unknown>;
        // Anything that is not a reserved parameter is a filter on a declared field. An undeclared
        // one is refused by the service and named in the refusal, rather than silently ignored.
        const reserved = new Set(['ws', 'since', 'until', 'changed_since', 'limit', 'cursor', 'order']);
        const where: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(q)) if (!reserved.has(k)) where[k] = v;

        const page = await readRows(deps, callerOf(req), {
          organismId: req.params.id as string,
          wsId: ws,
          space: req.params.space as string,
          where,
          ...(typeof q.since === 'string' ? { since: q.since } : {}),
          ...(typeof q.until === 'string' ? { until: q.until } : {}),
          ...(typeof q.changed_since === 'string' ? { changedSince: q.changed_since } : {}),
          ...(q.limit ? { limit: Number(q.limit) } : {}),
          ...(typeof q.cursor === 'string' ? { cursor: q.cursor } : {}),
          ...(q.order === 'asc' ? { order: 'asc' as const } : {}),
          reader: readerFor(deps, req.auth),
        });

        const next = page.cursor
          ? [{
            description: 'Next page', method: 'GET',
            url: `/v1/organisms/${req.params.id}/workspace/rows/${req.params.space}?ws=${ws}&cursor=${encodeURIComponent(page.cursor)}`,
          }]
          : [];
        res.json(success(config.nodeId, {
          space: page.space, namespace: page.namespace,
          rows: page.rows, cursor: page.cursor, indexed: page.indexed,
        }, next));
      } catch (err) { fail(res, err); }
    });

  /** One row by the id the caller named it with. */
  router.get('/v1/organisms/:id/workspace/rows/:space/:rowId',
    requireAuth(), requireAnyScope('organism:read', 'organism:rows'),
    async (req: Request, res: Response) => {
      const ws = wsOf(req);
      if (!needWs(res, ws)) return;
      try {
        const row = await readRow(
          deps, callerOf(req), req.params.id as string, ws,
          req.params.space as string, req.params.rowId as string,
          readerFor(deps, req.auth),
        );
        res.json(success(config.nodeId, { row }));
      } catch (err) { fail(res, err); }
    });

  /** Retention by age: everything that LANDED here before the cutoff. */
  router.delete('/v1/organisms/:id/workspace/rows/:space',
    requireAuth(), requireScope('organism:write', 'memory:purge'),
    async (req: Request, res: Response) => {
      const ws = wsOf(req);
      if (!needWs(res, ws)) return;
      const before = typeof req.query.before === 'string' ? req.query.before : '';
      if (!before) {
        // No cutoff means no delete. A bare DELETE on a collection that emptied it would be one
        // typo away from destroying a space, and nothing here needs that shape.
        res.status(400).json(error(config.nodeId, 'BEFORE_REQUIRED',
          'Name the cutoff with ?before=<ISO timestamp>. It matches when a row was STORED here, not when the event happened.'));
        return;
      }
      try {
        const removed = await deleteRowsBefore(
          deps, callerOf(req), req.params.id as string, ws, req.params.space as string, before,
          readerFor(deps, req.auth),
        );
        res.json(success(config.nodeId, { removed }));
      } catch (err) { fail(res, err); }
    });

  /** One row. */
  router.delete('/v1/organisms/:id/workspace/rows/:space/:rowId',
    requireAuth(), requireScope('organism:write', 'memory:purge'),
    async (req: Request, res: Response) => {
      const ws = wsOf(req);
      if (!needWs(res, ws)) return;
      try {
        await deleteRow(
          deps, callerOf(req), req.params.id as string, ws,
          req.params.space as string, req.params.rowId as string, readerFor(deps, req.auth),
        );
        res.json(success(config.nodeId, { deleted: true }));
      } catch (err) { fail(res, err); }
    });

  // ── A row's kept revisions: the earlier contents a writer of another family replaced
  //    (services/workspace-rows/row-revisions.ts). The same two words as the row delete: whoever may
  //    remove a row may see and put back what it held. An app never does either. ──

  /** One row's kept revisions, newest replacement first. */
  router.get('/v1/organisms/:id/workspace/rows/:space/:rowId/revisions',
    requireAuth(), requireScope('organism:write', 'memory:purge'),
    async (req: Request, res: Response) => {
      const ws = wsOf(req);
      if (!needWs(res, ws)) return;
      try {
        const out = await listRowRevisions(
          deps, callerOf(req), req.params.id as string, ws,
          req.params.space as string, req.params.rowId as string, readerFor(deps, req.auth),
        );
        res.json(success(config.nodeId, { space: out.space, row_id: out.rowId, revisions: out.revisions }));
      } catch (err) { fail(res, err); }
    });

  /** Put one kept revision back as the row's content; the content it replaces is kept in turn. */
  router.post('/v1/organisms/:id/workspace/rows/:space/:rowId/revisions/:revisionId/restore',
    requireAuth(), requireScope('organism:write', 'memory:purge'),
    rateLimit(usageLimitOptions(config, 'workspaceWrites', { factor: 0.5 }), undefined, 'workspace.row-restore'),
    async (req: Request, res: Response) => {
      const ws = wsOf(req);
      if (!needWs(res, ws)) return;
      try {
        const out = await restoreRowRevision(
          deps, callerOf(req), req.params.id as string, ws, req.params.space as string,
          req.params.rowId as string, req.params.revisionId as string, readerFor(deps, req.auth),
        );
        res.json(success(config.nodeId, {
          row_id: out.rowId, restored: out.restored, revision_kept: out.revisionKept,
        }, [{
          description: 'Read the row', method: 'GET',
          url: `/v1/organisms/${req.params.id}/workspace/rows/${req.params.space}/${encodeURIComponent(out.rowId)}?ws=${ws}`,
        }]));
      } catch (err) { fail(res, err); }
    });
}

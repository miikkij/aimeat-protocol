/**
 * @file src/routes/organisms/workspace-follow.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The REST routes of a person's follows of workspace documents and records:
 *     GET    /v1/workspace-follows   what they follow, newest first, in pages
 *     POST   /v1/workspace-follows   follow one
 *     DELETE /v1/workspace-follows   stop following one, named in the query
 *
 *   THESE HANDLERS DECIDE NOTHING. Who may follow what, and what a list shows of a document the caller
 *   may not read, is services/workspace-follow/follow.ts, which the MCP tools call too.
 *
 *   All three ask organism:read, the same word reading the document asks: a follow changes only the
 *   caller's own list and what their own bell tells them.
 * @structure registerWorkspaceFollowRoutes(router, config, storage)
 * @usage registerWorkspaceFollowRoutes(router, config, storage) in routes/organisms.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (following a workspace document on the server).
 */
import type { Router, Request, Response } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { success, error } from '../../middleware/envelope.js';
import { requireAuth, requireScope } from '../../auth/middleware.js';
import { validateBody } from '../../models/schemas.js';
import { WorkspaceFollowBody } from '../../models/write-body-schemas.js';
import { rateLimit } from '../../middleware/rate-limit.js';
import { usageLimitOptions } from '../../config/usage-limits.js';
import { callerOf } from '../../middleware/caller.js';
import { readerFor } from '../../services/classification/reader.js';
import { followDocument, listFollows, stopFollowing, type FollowTarget } from '../../services/workspace-follow/follow.js';

/** The document a body or a query names, once WorkspaceFollowBody has taken it. */
const targetOf = (at: { organism_id: string; ws: string; space: string; instance_id: string }): FollowTarget => ({
  organismId: at.organism_id.trim(), ws: at.ws.trim(), space: at.space.trim(), instanceId: at.instance_id.trim(),
});

export function registerWorkspaceFollowRoutes(router: Router, config: AimeatConfig, storage: Storage): void {
  const deps = { storage, config };
  const limited = rateLimit(usageLimitOptions(config, 'workspaceWrites'), undefined, 'workspace.follow');

  const refuse = (res: Response, r: { status: number; code: string; message: string }): void => {
    res.status(r.status).json(error(config.nodeId, r.code, r.message, r.status));
  };

  router.get('/v1/workspace-follows', requireAuth(), requireScope('organism:read'), async (req: Request, res: Response) => {
    const q = (name: string): string | undefined => {
      const v = req.query[name];
      return typeof v === 'string' && v.trim() ? v.trim() : undefined;
    };
    const limit = q('limit') === undefined ? undefined : Number(q('limit'));
    if (limit !== undefined && !Number.isInteger(limit)) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', '`limit` is a whole number.'));
      return;
    }
    const r = await listFollows(deps, callerOf(req, config.nodeId, storage), readerFor(deps, req.auth),
      { organismId: q('organism_id'), ws: q('ws'), limit, cursor: q('cursor') });
    if (!r.ok) { refuse(res, r); return; }
    res.json(success(config.nodeId, r.data));
  });

  router.post('/v1/workspace-follows', requireAuth(), requireScope('organism:read'), limited, validateBody(WorkspaceFollowBody, config.nodeId), async (req: Request, res: Response) => {
    const r = await followDocument(deps, callerOf(req, config.nodeId, storage), readerFor(deps, req.auth), targetOf(req.body));
    if (!r.ok) { refuse(res, r); return; }
    res.status(r.data.already ? 200 : 201).json(success(config.nodeId, r.data, [
      { description: 'What you follow', method: 'GET', url: '/v1/workspace-follows' },
    ]));
  });

  router.delete('/v1/workspace-follows', requireAuth(), requireScope('organism:read'), limited, async (req: Request, res: Response) => {
    const named = WorkspaceFollowBody.safeParse(req.query);
    if (!named.success) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'Name the document with organism_id, ws, space and instance_id, each once.'));
      return;
    }
    const r = await stopFollowing(deps, callerOf(req, config.nodeId, storage), targetOf(named.data));
    if (!r.ok) { refuse(res, r); return; }
    res.json(success(config.nodeId, r.data));
  });
}

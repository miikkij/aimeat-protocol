/**
 * @file src/routes/connections/waiting.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The posts that wait on a person's connected accounts: the list, the file of one, and the
 *   answer (TARGET-057). A thin layer: who may read and answer, what the post is now and what an answer
 *   does are decided in services/connections/waiting-posts.ts and waiting-send.ts, which the MCP tool and
 *   the CLI call too.
 *
 *   The list and a refusal work while connections are switched off on the node: a person can always see
 *   what waits and say no to it. Only sending needs the switch.
 * @structure connectionsWaitingRouter(config, storage):
 *   GET  /v1/connections/waiting           -- the posts that wait, whole, in pages
 *   GET  /v1/connections/waiting/:id       -- one of them, as it is now
 *   GET  /v1/connections/waiting/:id/file  -- the file of one
 *   POST /v1/connections/waiting/:id       -- { decision: 'approve' | 'refuse', fingerprint }
 * @usage app.use(connectionsWaitingRouter(config, storage)); // before connectionsRouter
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review, decisions of portions 53 and 54).
 */
import { Router } from 'express';
import type { Request, Response } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { success, error } from '../../middleware/envelope.js';
import { requireAuth, requireScope } from '../../auth/middleware.js';
import { callerOf } from '../../middleware/caller.js';
import { validateBody } from '../../models/schemas.js';
import { WaitingPostAnswerSchema } from '../../models/connection-body-schemas.js';
import { setStoredFileHeaders } from '../../utils/file-download-headers.js';
import { listWaitingPosts, readWaitingPost, waitingPostFile, type Refusal } from '../../services/connections/waiting-posts.js';
import { answerFields, answerWaitingPost, type PostAnswer } from '../../services/connections/waiting-send.js';

export function connectionsWaitingRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  const deps = { storage, config };
  const refuse = (res: Response, r: Refusal): void => {
    res.status(r.status).json(error(config.nodeId, r.code, r.reason, undefined, r.details));
  };

  router.get('/v1/connections/waiting', requireAuth(), requireScope('connections:write'), async (req: Request, res: Response) => {
    const asked = Number(req.query.limit);
    const out = await listWaitingPosts(deps, callerOf(req, config.nodeId, storage), {
      ...(Number.isInteger(asked) && asked > 0 ? { limit: asked } : {}),
      ...(typeof req.query.cursor === 'string' ? { cursor: req.query.cursor } : {}),
    });
    if (!out.ok) return refuse(res, out);
    res.json(success(config.nodeId, out.data, [
      { description: 'Send or refuse one', method: 'POST', url: '/v1/connections/waiting/{id}' },
    ]));
  });

  router.get('/v1/connections/waiting/:id', requireAuth(), requireScope('connections:write'), async (req: Request, res: Response) => {
    const out = await readWaitingPost(deps, callerOf(req, config.nodeId, storage), req.params.id as string);
    if (!out.ok) return refuse(res, out);
    res.json(success(config.nodeId, out.data));
  });

  router.get('/v1/connections/waiting/:id/file', requireAuth(), requireScope('connections:write'), async (req: Request, res: Response) => {
    const out = await waitingPostFile(deps, callerOf(req, config.nodeId, storage), req.params.id as string);
    if (!out.ok) return refuse(res, out);
    setStoredFileHeaders(res, { mimeType: out.mimeType, key: out.name, data: out.bytes });
    res.setHeader('Cache-Control', 'private, no-store');
    res.send(out.bytes);
  });

  router.post('/v1/connections/waiting/:id', requireAuth(), requireScope('connections:write'),
    validateBody(WaitingPostAnswerSchema, config.nodeId), async (req: Request, res: Response) => {
      const { decision, fingerprint } = req.body as PostAnswer;
      const out = await answerWaitingPost(deps, callerOf(req, config.nodeId, storage), req.params.id as string, { decision, fingerprint });
      if (!out.ok) return refuse(res, out);
      res.json(success(config.nodeId, answerFields(out)));
    });

  return router;
}

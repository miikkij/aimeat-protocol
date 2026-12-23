/**
 * @file src/routes/matters/matters.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Shared matters over REST: one thing two people of this node settle together, each
 *   through their own AI or on the page. Every handler calls services/matters/, the functions the MCP
 *   tool aimeat_matter calls.
 *
 *   - GET  /v1/matters           — my matters, those that wait for me first
 *   - POST /v1/matters           — start one with another person; with `work`, hand work over to them
 *   - GET  /v1/matters/:id       — one matter whole
 *   - POST /v1/matters/:id/act   — join, add, answer, withdraw, propose, send, agree, return, task_done, note, leave
 *
 *   Anything acting for a person needs matters:write, and matters:agree to agree or to send work in
 *   their name (the service asks it); a person in person needs neither.
 * @usage app.use(mattersRouter(config, storage));
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { Router, type Response } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth, requireScope } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import { callerOf } from '../../middleware/caller.js';
import { validateBody } from '../../models/schemas.js';
import { MatterActBody, MatterStartBody } from '../../models/matter-schemas.js';
import { MATTERS_WRITE_SCOPE } from '../../utils/scope-coverage.js';
import { actOnMatter, startAndRead } from '../../services/matters/act.js';
import { listMatters, readMatter } from '../../services/matters/view.js';
import { answering } from '../../services/matters/types.js';

export function mattersRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  const deps = { storage, config };
  const gate = [requireAuth(), requireScope(MATTERS_WRITE_SCOPE)];
  const send = async <T>(res: Response, run: () => Promise<T>, status = 200): Promise<void> => {
    const r = await answering(run);
    if (!r.ok) { res.status(r.status).json(error(config.nodeId, r.code, r.message)); return; }
    res.status(status).json(success(config.nodeId, r.data));
  };
  const earlier = (raw: unknown): number | undefined => (typeof raw === 'string' && /^\d{1,6}$/.test(raw) ? Number(raw) : undefined);

  router.get('/v1/matters', ...gate, async (req, res) => {
    await send(res, () => listMatters(deps, callerOf(req, config.nodeId, storage), { include_closed: req.query.include_closed === 'true' }));
  });

  router.post('/v1/matters', ...gate, validateBody(MatterStartBody, config.nodeId), async (req, res) => {
    await send(res, () => startAndRead(deps, callerOf(req, config.nodeId, storage), req.body), 201);
  });

  router.get('/v1/matters/:id', ...gate, async (req, res) => {
    await send(res, () => readMatter(deps, callerOf(req, config.nodeId, storage), req.params.id as string, { before: earlier(req.query.before) }));
  });

  router.post('/v1/matters/:id/act', ...gate, validateBody(MatterActBody, config.nodeId), async (req, res) => {
    const { action, ...body } = req.body as { action: string } & Record<string, unknown>;
    await send(res, () => actOnMatter(deps, callerOf(req, config.nodeId, storage), req.params.id as string, action, body));
  });

  return router;
}

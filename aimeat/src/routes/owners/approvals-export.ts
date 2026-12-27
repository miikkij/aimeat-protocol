/**
 * @file src/routes/owners/approvals-export.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The approvals export over REST: one export that shows where a person approved or
 *   declined an agent's act, for one of three reaches, each with its own address and its own rule.
 *   - GET    /v1/owners/:name/approvals-export            what a page reads: the current export, the earlier ones, the limits (memory:read)
 *   - POST   /v1/owners/:name/approvals-export            queue the account's own export (memory:write)
 *   - GET    /v1/owners/:name/approvals-export/current    its state; the download link to a person only (memory:read)
 *   - DELETE /v1/owners/:name/approvals-export/current    cancel it, or remove a finished one's file (memory:write)
 *   - GET    /v1/organisms/:id/approvals-export           the same read for an organism, with how its decision log is kept (organism:read)
 *   - POST   /v1/organisms/:id/approvals-export           an organism's export, for its owner or an admin (organism:write)
 *   - GET    /v1/organisms/:id/approvals-export/current   (organism:read)
 *   - DELETE /v1/organisms/:id/approvals-export/current   (organism:write)
 *   - GET    /v1/admin/compliance/approvals-export          the same read for the operator, with the organisms to narrow to (compliance:read)
 *   - POST   /v1/admin/compliance/approvals-export          the whole node's, or one organism's with organism_id, for the operator (compliance:write)
 *   - GET    /v1/admin/compliance/approvals-export/current  (compliance:read)
 *   - DELETE /v1/admin/compliance/approvals-export/current  (compliance:write)
 *   The file is downloaded through the data export's signed link, GET /v1/exports/download/:token
 *   (routes/owners/exports.ts). The rules and the work are in services/owner-export/approvals-export-ops.ts,
 *   which the MCP tools aimeat_trail_list and aimeat_compliance_report call too.
 *
 *   The first eight are registered on the owners router and the last four on the admin compliance
 *   router, beside the routes of the same family.
 * @structure registerApprovalsExportRoutes(router, config, storage) · registerNodeApprovalsExportRoutes(router, config, storage)
 * @usage registerApprovalsExportRoutes(router, config, storage);
 * @version-history
 *   v1.1.0 — 2026-12-05 — GET on each reach's own address: the one read a page makes. organism_id on the operator's start.
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12, feature 19: the approvals export).
 */
import type { Router, Request, Response } from 'express';
import { z } from 'zod';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth, requireScope, requireOperatorPrincipal } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import { callerOf } from '../../middleware/caller.js';
import { validateBody } from '../../models/schemas.js';
import { COMPLIANCE_READ_SCOPE, COMPLIANCE_WRITE_SCOPE } from '../../utils/scope-coverage.js';
import {
  approvalsExportOverview, approvalsExportStatus, cancelApprovalsExport, startApprovalsExport, type ApprovalsTarget,
} from '../../services/owner-export/approvals-export-ops.js';

const StartBody = z.object({
  from: z.string().max(40).optional(),
  to: z.string().max(40).optional(),
  max_rows: z.number().int().min(1).optional(),
  lang: z.enum(['en', 'fi', 'es']).optional(),
  /** The whole node's export only: narrow it to this organism. */
  organism_id: z.string().max(80).optional(),
});

type Out = Awaited<ReturnType<typeof startApprovalsExport>>;

function sender(config: AimeatConfig) {
  return (res: Response, out: Out): void => {
    if (out.ok) res.status(out.status ?? 200).json(success(config.nodeId, out.data));
    else res.status(out.status).json(error(config.nodeId, out.code, out.message));
  };
}

/** The account's own and an organism's approvals export. */
export function registerApprovalsExportRoutes(router: Router, config: AimeatConfig, storage: Storage): void {
  const deps = { storage, config };
  const send = sender(config);
  const own = (req: Request): ApprovalsTarget => ({ reach: 'own', owner: String(req.params.name ?? '') });
  const organism = (req: Request): ApprovalsTarget => ({ reach: 'organism', organism: String(req.params.id ?? '') });

  router.post('/v1/owners/:name/approvals-export', requireAuth(), requireScope('memory:write'), validateBody(StartBody, config.nodeId), async (req, res) => {
    send(res, await startApprovalsExport(deps, callerOf(req, config.nodeId, storage), own(req), req.body));
  });
  router.get('/v1/owners/:name/approvals-export', requireAuth(), requireScope('memory:read'), async (req, res) => {
    send(res, await approvalsExportOverview(deps, callerOf(req, config.nodeId, storage), own(req)));
  });
  router.get('/v1/owners/:name/approvals-export/current', requireAuth(), requireScope('memory:read'), async (req, res) => {
    send(res, await approvalsExportStatus(deps, callerOf(req, config.nodeId, storage), own(req)));
  });
  router.delete('/v1/owners/:name/approvals-export/current', requireAuth(), requireScope('memory:write'), async (req, res) => {
    send(res, await cancelApprovalsExport(deps, callerOf(req, config.nodeId, storage), own(req)));
  });

  router.post('/v1/organisms/:id/approvals-export', requireAuth(), requireScope('organism:write'), validateBody(StartBody, config.nodeId), async (req, res) => {
    send(res, await startApprovalsExport(deps, callerOf(req, config.nodeId, storage), organism(req), req.body));
  });
  router.get('/v1/organisms/:id/approvals-export', requireAuth(), requireScope('organism:read'), async (req, res) => {
    send(res, await approvalsExportOverview(deps, callerOf(req, config.nodeId, storage), organism(req)));
  });
  router.get('/v1/organisms/:id/approvals-export/current', requireAuth(), requireScope('organism:read'), async (req, res) => {
    send(res, await approvalsExportStatus(deps, callerOf(req, config.nodeId, storage), organism(req)));
  });
  router.delete('/v1/organisms/:id/approvals-export/current', requireAuth(), requireScope('organism:write'), async (req, res) => {
    send(res, await cancelApprovalsExport(deps, callerOf(req, config.nodeId, storage), organism(req)));
  });
}

/** The whole node's approvals export, for the operator. */
export function registerNodeApprovalsExportRoutes(router: Router, config: AimeatConfig, storage: Storage): void {
  const deps = { storage, config };
  const send = sender(config);
  const canRead = [requireAuth(), requireOperatorPrincipal(storage, COMPLIANCE_READ_SCOPE)] as const;
  const canWrite = [requireAuth(), requireOperatorPrincipal(storage, COMPLIANCE_WRITE_SCOPE)] as const;
  const node: ApprovalsTarget = { reach: 'node' };

  router.post('/v1/admin/compliance/approvals-export', ...canWrite, validateBody(StartBody, config.nodeId), async (req, res) => {
    send(res, await startApprovalsExport(deps, callerOf(req, config.nodeId, storage), node, req.body));
  });
  router.get('/v1/admin/compliance/approvals-export', ...canRead, async (req, res) => {
    send(res, await approvalsExportOverview(deps, callerOf(req, config.nodeId, storage), node));
  });
  router.get('/v1/admin/compliance/approvals-export/current', ...canRead, async (req, res) => {
    send(res, await approvalsExportStatus(deps, callerOf(req, config.nodeId, storage), node));
  });
  router.delete('/v1/admin/compliance/approvals-export/current', ...canWrite, async (req, res) => {
    send(res, await cancelApprovalsExport(deps, callerOf(req, config.nodeId, storage), node));
  });
}

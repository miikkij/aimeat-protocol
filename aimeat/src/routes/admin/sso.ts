/**
 * @file src/routes/admin/sso.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Operator management of SSO connections (BR-04) plus the one public piece, the SP
 *   metadata document an IdP fetches. Management works with `sso.enabled` OFF on purpose — a node
 *   is configured first and switched on second; only the public doors gate on the flag. The work
 *   happens in services/sso/connections.ts, shared with the operator MCP tools, so this file is
 *   the HTTP shape only: operator gate, params, envelope.
 * @structure adminSsoRouter(config, storage): operator CRUD under /v1/admin/sso/connections,
 *   POST …/:id/scim-token, POST …/:id/idp-metadata, and the public GET /v1/sso/:id/metadata.
 * @usage app.use(adminSsoRouter(config, storage));
 * @version-history
 *   v1.5.0 — 2026-12-15 — POST takes `restore` (409 RESTORE_REQUIRED without it for an id an earlier
 *     connection left accounts under); POST and PUT name who acts, so binding an organism the operator
 *     does not hold tells its owners; PUT lets the operator's agent change the MCP half live, as a
 *     person does (the developer's decisions of 2026-12-15).
 *   v1.4.0 — 2026-12-05 — PUT passes the caller's credential: the MCP half of a connection changes only by a person signed in themselves while mcp.enterprise_managed_auth is on.
 *   v1.3.0 — 2026-10-05 — The operator routes ask requireOperator (askOperator with operator:admin), so the operator's agent holding operator:admin passes as on MCP (secaudit 2026-10, C2).
 *   v1.2.0 — 2026-09-12 — The list also carries the two node-wide switches and what they mean for
 *     each connection. A complete connection on a node with sso.enabled off reaches nobody, and no
 *     surface could say so. → services/sso-overview.ts
 *   v1.1.0 — 2026-08-24 — Thin over services/sso-connections.ts (pure logic move) when the MCP
 *     tools became the second caller.
 *   v1.0.0 — 2026-08-23 — Initial (BR-04 phase 1).
 */
import { Router } from 'express';
import type { Request, Response } from 'express';
import { resolveIdentity } from '../../utils/gaii.js';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth, requireOperator } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import { spMetadataXml } from '../../services/sso/saml-sp.js';
import {
  createSsoConnection, updateSsoConnectionAdmin, deleteSsoConnectionAdmin, mintScimToken, setIdpMetadata,
} from '../../services/sso/connections.js';
import { type SsoAdminRefusal } from '../../services/sso-record/detach.js';
import { buildSsoOverview, buildSsoConnectionRow } from '../../services/sso/overview.js';

export function adminSsoRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  const operator = [requireAuth(), requireOperator(storage)] as const;
  const sendRefusal = (res: Response, r: SsoAdminRefusal) =>
    res.status(r.status).json(error(config.nodeId, r.code, r.message));

  // GET /v1/admin/sso/connections — the operator's list, AND the two switches that decide whether
  // any of it does anything.
  //
  // The `node` and `summary` blocks are additive, and they are here rather than on a page-shaped
  // route of their own because the question they answer is the same question this list was always
  // being asked: can anybody sign in. A connection can be complete and nobody can, because
  // sso.enabled is off and both public doors answer 503. → services/sso/overview.ts
  router.get('/v1/admin/sso/connections', ...operator, async (_req, res) => {
    res.json(success(config.nodeId, await buildSsoOverview(config, storage)));
  });

  /** Who acts: the account, and the principal (the operator, or the operator's agent) a notice names. */
  const binderOf = (req: Request) => ({ owner: req.auth!.owner, principal: resolveIdentity(req.auth!, config.nodeId) });

  // POST /v1/admin/sso/connections — create. `restore: true` takes back what an earlier connection
  // under the same id left; without it such an id is refused with RESTORE_REQUIRED.
  router.post('/v1/admin/sso/connections', ...operator, async (req, res) => {
    const r = await createSsoConnection(config, storage, req.body ?? {}, req.auth!.owner, binderOf(req));
    if (!r.ok) { sendRefusal(res, r); return; }
    res.status(201).json(success(config.nodeId, { connection: r.connection }));
  });

  // GET /v1/admin/sso/connections/:id — the same derived fields the list carries, for one company.
  //
  // It used to return the raw view, so a surface showing ONE connection had no `state`, no
  // `can_sign_in` and no `steps_done`, and the detail view read "0 of 6" beside a list saying 4 of
  // 6. Two reads of the same thing answer the same thing now.
  router.get('/v1/admin/sso/connections/:id', ...operator, async (req, res) => {
    const row = await buildSsoConnectionRow(config, storage, req.params.id as string);
    if (!row) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Connection not found')); return; }
    res.json(success(config.nodeId, { connection: row }));
  });

  // PUT /v1/admin/sso/connections/:id — the mutable half; never the id, never SAML directly.
  router.put('/v1/admin/sso/connections/:id', ...operator, async (req, res) => {
    const r = await updateSsoConnectionAdmin(config, storage, req.params.id as string, req.body ?? {}, binderOf(req));
    if (!r.ok) { sendRefusal(res, r); return; }
    res.json(success(config.nodeId, { connection: r.connection }));
  });

  // DELETE /v1/admin/sso/connections/:id — removes the door, not the people.
  router.delete('/v1/admin/sso/connections/:id', ...operator, async (req, res) => {
    const r = await deleteSsoConnectionAdmin(config, storage, req.params.id as string);
    if (!r.ok) { sendRefusal(res, r); return; }
    res.json(success(config.nodeId, { deleted: true }));
  });

  // POST /v1/admin/sso/connections/:id/scim-token — mint the SCIM bearer, shown once.
  router.post('/v1/admin/sso/connections/:id/scim-token', ...operator, async (req, res) => {
    const r = await mintScimToken(config, storage, req.params.id as string);
    if (!r.ok) { sendRefusal(res, r); return; }
    res.status(201).json(success(config.nodeId, { scim_token: r.scim_token, note: r.note }));
  });

  // POST /v1/admin/sso/connections/:id/idp-metadata — URL (safeFetch) or pasted XML.
  router.post('/v1/admin/sso/connections/:id/idp-metadata', ...operator, async (req, res) => {
    const r = await setIdpMetadata(config, storage, req.params.id as string, req.body ?? {});
    if (!r.ok) { sendRefusal(res, r); return; }
    res.json(success(config.nodeId, { connection: r.connection }));
  });

  // GET /v1/sso/:id/metadata — PUBLIC: the SP metadata document, which is also this SP's entityID.
  // The IdP fetches it, so no auth; gated on sso.enabled like every public SSO door.
  router.get('/v1/sso/:id/metadata', async (req, res) => {
    if (!config.ssoEnabled) {
      res.status(503).json(error(config.nodeId, 'FEATURE_DISABLED', 'Organisation sign-in is not enabled on this node'));
      return;
    }
    const c = await storage.getSsoConnection(req.params.id as string);
    if (!c) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Connection not found')); return; }
    res.type('application/xml').send(spMetadataXml(config, c));
  });

  return router;
}

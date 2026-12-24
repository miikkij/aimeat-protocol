/**
 * @file src/routes/compliance-docs.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The compliance documents over REST (plan doc-mvlftkh9zmc9): the records of processing,
 *   the processors, the data subject requests, the breaches, the impact assessments and the framework
 *   answers, of the node, of an organism and of an app. Each route names the caller and the scope and
 *   hands both to services/compliance/docs-ops.ts, which the MCP tools call too, so who may do what
 *   and what a valid document is are decided once.
 *
 *   THE WORDS. compliance:read to read and compliance:write to write, which no wildcard carries. An
 *   owner session passes requireScope as everywhere, and the service then asks the scope's own rule
 *   (the operator for the node, an organism's members and managers, an app's owner).
 * @structure complianceDocsRouter(config, storage)
 *   - GET  /v1/compliance/catalog           the data domains, the frameworks and the label packs
 *   - GET  /v1/compliance/docs/:kind        one document of a scope (scope=all: every place, operator)
 *   - PUT  /v1/compliance/docs/:kind        replace it (dry_run=true previews)
 *   - PATCH /v1/compliance/docs/:kind/:id   change the fields of one entry
 *   - GET  /v1/compliance/draft             the node's draft of a scope's registers
 *   - GET  /v1/compliance/gaps              what a scope's documents leave open
 *   - GET  /v1/compliance/lia/draft         whether an app (or with scope=node the node) needs a balancing test, and its draft
 *   - GET  /v1/compliance/lia/:id/document  one balancing test as a PDF, an Excel workbook or Markdown
 * @usage app.use(complianceDocsRouter(config, storage));   // server-bootstrap/routes-loader.ts
 * @version-history
 *   v1.3.1 — 2026-12-24 — A refused write answers its details: the document's present version after
 *     409 VERSION_CONFLICT (security review portion 52, F-48c9ec2d49).
 *   v1.3.0 — 2026-12-17 — The balancing test's draft and file take scope=node: a test of one of the
 *     node's own registers (services/compliance/lia-ops.ts). Any other scope is an app, as before.
 *   v1.2.1 — 2026-12-06 — The document download is named through attachmentDisposition, so its Finnish
 *     letters arrive whole (they were replaced by underscores).
 *   v1.2.0 — 2026-11-13 — An app's balancing test: its draft, its file, and its owner's approval as
 *     the PATCH of kind lias (200 approved in person, 202 the owner is asked).
 *   v1.0.0 — 2026-10-23 — Initial (plan doc-mvlftkh9zmc9, C1–C7.1).
 *   v1.1.0 — 2026-10-24 — scope=all on the read, PATCH of one entry (C7.7).
 */
import { Router, type Request, type Response } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { requireAuth, requireScope } from '../auth/middleware.js';
import { success, error } from '../middleware/envelope.js';
import { attachmentDisposition } from '../utils/file-download-headers.js';
import { COMPLIANCE_READ_SCOPE, COMPLIANCE_WRITE_SCOPE } from '../utils/scope-coverage.js';
import type { OperatorCaller } from '../services/operator/principal.js';
import { callerOf } from '../middleware/caller.js';
import {
  ComplianceDocError, catalogOp, draftOp, gapsOp, patchItemOp, readDocOp, writeDocOp,
} from '../services/compliance/docs-ops.js';
import { readAllPlacesOp } from '../services/compliance/docs-places.js';
import { liaApproveOp, liaDocumentOp, liaDraftOp, liaLang } from '../services/compliance/lia-ops.js';

export function complianceDocsRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  const deps = { storage, config };

  /** The caller as the services ask it: { sub, owner, roles, scopes, federated }, built once per request. */
  const operatorCallerOf = (req: Request): OperatorCaller => callerOf(req, config.nodeId, storage).auth;
  const fail = (res: Response, err: unknown): void => {
    if (!(err instanceof ComplianceDocError)) throw err;
    res.status(err.status).json(error(config.nodeId, err.code, err.message, err.status, err.details));
  };

  router.get('/v1/compliance/catalog', requireAuth(), requireScope(COMPLIANCE_READ_SCOPE), async (_req, res) => {
    res.json(success(config.nodeId, await catalogOp(deps)));
  });

  router.get('/v1/compliance/docs/:kind', requireAuth(), requireScope(COMPLIANCE_READ_SCOPE), async (req, res) => {
    try {
      const kind = req.params.kind as string;
      // scope=all: every place that keeps this kind, for the operator (compliance-docs-places.ts).
      const out = req.query.scope === 'all'
        ? await readAllPlacesOp(deps, operatorCallerOf(req), kind)
        : await readDocOp(deps, operatorCallerOf(req), kind, {
          scope: req.query.scope, organism_id: req.query.organism_id, app: req.query.app, app_owner: req.query.app_owner,
        });
      res.json(success(config.nodeId, out, [
        { description: 'Replace it (send every entry you keep)', method: 'PUT', url: `/v1/compliance/docs/${req.params.kind as string}` },
        { description: 'What it leaves open', method: 'GET', url: '/v1/compliance/gaps' },
      ]));
    } catch (err) { fail(res, err); }
  });

  router.put('/v1/compliance/docs/:kind', requireAuth(), requireScope(COMPLIANCE_WRITE_SCOPE), async (req, res) => {
    try {
      // The body is the document itself, which aimeat_compliance_register_write carries as `value`.
      const out = await writeDocOp(deps, operatorCallerOf(req), req.params.kind as string, {
        scope: req.query.scope, organism_id: req.query.organism_id, app: req.query.app, app_owner: req.query.app_owner,
      }, req.body ?? {}, { dryRun: req.query.dry_run === 'true' });
      res.json(success(config.nodeId, out));
    } catch (err) { fail(res, err); }
  });

  router.patch('/v1/compliance/docs/:kind/:id', requireAuth(), requireScope(COMPLIANCE_WRITE_SCOPE), async (req, res) => {
    try {
      // The body is { set: { field: value } }, which aimeat_compliance_register_write carries as `set`.
      const body = (req.body ?? {}) as { set?: unknown };
      const where = { scope: req.query.scope, organism_id: req.query.organism_id, app: req.query.app, app_owner: req.query.app_owner };
      // A balancing test changes in place only by its approval or the owner's choice to keep the
      // approval (lia-ops.ts). An approval is stored at once (200), except an agent's or an app's on a
      // test whose owner keeps the approval: that files the owner's question and answers 202.
      if (req.params.kind === 'lias') {
        const out = await liaApproveOp(deps, callerOf(req, config.nodeId, storage), where, req.params.id, body.set, {
          dryRun: req.query.dry_run === 'true', app: req.auth?.app,
        });
        res.status(out.approval_request ? 202 : 200).json(success(config.nodeId, out));
        return;
      }
      const out = await patchItemOp(deps, operatorCallerOf(req), req.params.kind as string, where, req.params.id, body.set, { dryRun: req.query.dry_run === 'true' });
      res.json(success(config.nodeId, out));
    } catch (err) { fail(res, err); }
  });

  // A balancing test belongs to an app, or with scope=node to one of the node's own registers (lia-ops.ts);
  // any other scope, or none, is an app as before.
  const liaWhere = (req: Request) => ({ scope: req.query.scope === 'node' ? 'node' : 'app', app: req.query.app, app_owner: req.query.app_owner });

  // Whether an app (or the node) needs a balancing test (legitimate interests), and the draft of each one.
  router.get('/v1/compliance/lia/draft', requireAuth(), requireScope(COMPLIANCE_READ_SCOPE), async (req, res) => {
    try {
      const where = liaWhere(req);
      const out = await liaDraftOp(deps, operatorCallerOf(req), where, liaLang(req.query.lang));
      res.json(success(config.nodeId, out, [
        { description: 'Save the tests, once the person has answered', method: 'PUT', url: `/v1/compliance/docs/lias?scope=${where.scope}` },
        { description: 'What it leaves open', method: 'GET', url: `/v1/compliance/gaps?scope=${where.scope}` },
      ]));
    } catch (err) { fail(res, err); }
  });

  // One balancing test as a file: a PDF (default), an Excel workbook or Markdown.
  router.get('/v1/compliance/lia/:id/document', requireAuth(), requireScope(COMPLIANCE_READ_SCOPE), async (req, res) => {
    try {
      const doc = await liaDocumentOp(deps, operatorCallerOf(req), liaWhere(req),
        req.params.id as string, req.query.format, req.query.lang);
      res.setHeader('Content-Type', doc.contentType);
      res.setHeader('Content-Disposition', attachmentDisposition(doc.filename));
      res.setHeader('Cache-Control', 'no-store');
      res.send(doc.body);
    } catch (err) { fail(res, err); }
  });

  router.get('/v1/compliance/draft', requireAuth(), requireScope(COMPLIANCE_READ_SCOPE), async (req, res) => {
    try {
      const out = await draftOp(deps, operatorCallerOf(req), {
        scope: req.query.scope, organism_id: req.query.organism_id, app: req.query.app, app_owner: req.query.app_owner,
      });
      res.json(success(config.nodeId, out, [
        { description: 'Save it, once you have looked at it', method: 'PUT', url: '/v1/compliance/docs/registers' },
      ]));
    } catch (err) { fail(res, err); }
  });

  router.get('/v1/compliance/gaps', requireAuth(), requireScope(COMPLIANCE_READ_SCOPE), async (req, res) => {
    try {
      const out = await gapsOp(deps, operatorCallerOf(req), {
        scope: req.query.scope, organism_id: req.query.organism_id, app: req.query.app, app_owner: req.query.app_owner,
      });
      res.json(success(config.nodeId, out));
    } catch (err) { fail(res, err); }
  });

  return router;
}

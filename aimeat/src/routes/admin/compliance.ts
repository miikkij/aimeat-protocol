/**
 * @file src/routes/admin/compliance.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's compliance surface: the node-wide report, the use-case register
 *   behind it, and the risk-classification question set that turns one into the other.
 *
 *   THE GATE IS THE ACCOUNT, NOT THE TOKEN'S ROLE LIST. `requireRole('operator')` reads the roles on
 *   the token, which admits an operator PAT and refuses a scope-limited agent JWT — while the
 *   `aimeat_admin_*` tools resolve the operator one level up, at the account. Three answers on one
 *   node. Since these routes have MCP siblings, the two doors would have inherited that
 *   disagreement, which is invariant 15 exactly. So both ask requireOperatorPrincipal(): the
 *   operator in person passes, the operator's agent passes when the operator ticked the word, and
 *   nobody else passes on either surface.
 *
 *   READING IS AUDITED. The report assembles every account's AI activity into one document. An
 *   operator is entitled to that and it is still a disclosure, so the read writes its own usage row
 *   BEFORE the response goes out — the same order and the same reason as
 *   GET /v1/admin/usage/calls. An auditing tool that is itself unaudited is the one blind spot a
 *   compliance surface cannot afford.
 *
 *   THE ROUTES HOLD NO LOGIC. Validation, classification and the roll-up live in
 *   services/compliance-record/register.ts and services/compliance-report/report.ts, which the MCP tools call too.
 *   A second implementation behind the tool surface is how the same defect came to be fixed three
 *   times inside one MCP tool.
 * @structure
 *   - adminComplianceRouter(config, storage)
 *   - GET  /v1/admin/compliance/report          — the roll-up  (compliance:read)
 *   - GET  /v1/admin/compliance/reports         — what is kept, or one in full (compliance:read)
 *   - POST /v1/admin/compliance/snapshot        — keep this moment (compliance:write)
 *   - GET  /v1/admin/compliance/draft           — the node's own first draft (compliance:read)
 *   - GET  /v1/admin/compliance/usecases        — the register (compliance:read)
 *   - PUT  /v1/admin/compliance/usecases        — replace it   (compliance:write)
 *   - GET  /v1/admin/compliance/questionnaire   — the question set (compliance:read)
 *   - PUT  /v1/admin/compliance/questionnaire   — replace it   (compliance:write)
 * @usage
 *   import { adminComplianceRouter } from './routes/admin/compliance.js';
 *   app.use(adminComplianceRouter(config, storage));
 * @version-history
 *   v1.7.0 — 2026-12-25 — The list of kept reports says when each one is deleted, and `retention` says how
 *     long they are kept (services/compliance/stored-reports.ts; security review, item 52.3; Jouni, 2026-12-24).
 *   v1.6.0 — 2026-12-24 — Security review portion 52: the reads of the register and the question set answer
 *     `record_version` from the read of the record itself, and a whole write takes it (409 VERSION_CONFLICT; F-83690b617c). The rows of the operator's trail are
 *     written by services/compliance-report/operator-reads.ts, which the MCP tools call too.
 *   v1.5.2 — 2026-12-23 — The audit rows name the principal that read or stored the report, and reading a
 *     kept report or the draft writes one too (security review portion 45, F-516c2a45f5).
 *   v1.5.1 — 2026-12-16 — The register's writes record the principal (an agent's GAII when an agent writes)
 *     as updatedBy, as the MCP tool does; they recorded the owner's identity.
 *   v1.5.0 — 2026-12-16 — PATCH /v1/admin/compliance/usecases/:id: one use case changed, added from the node's
 *     draft, or removed (services/compliance/usecase-patch.ts), as aimeat_compliance_register_write does.
 *   v1.4.1 — 2026-12-07 — The register's dry run shows each use case's `apps` as the write stores them
 *     (withStoredAppNames; wish-app-name-without-html-close-it-for-good-every-input-a-covera).
 *   v1.4.0 — 2026-12-05 — GET /v1/admin/compliance/report carries `ai_act`, the node's AI Act status,
 *     and answers it alone with ?section=ai_act (services/compliance/ai-act-status.ts).
 *   v1.3.0 — 2026-12-05 — Mounts the whole node's approvals export, POST /v1/admin/compliance/approvals-export
 *     with GET and DELETE …/current (routes/owners/approvals-export.ts).
 *   v1.2.1 — 2026-11-26 — GET report passes one provenance population reader to the report and its
 *     detail list.
 *   v1.2.0 — 2026-10-28 — GET questionnaire also answers `built_in`, the questions still as shipped,
 *     which a page shows in the reader's language.
 *   v1.1.2 — 2026-10-16 — The unlabelled detail counts what an open workspace share serves to anyone as public.
 *   v1.1.1 — 2026-10-08 — The unlabelled detail is decided under the node's label posture.
 *   v1.1.0 — 2026-08-23 — A report can be kept on demand, and the index says which of the kept ones
 *     came from the schedule. The schedule used to be the only thing that could keep one.
 *   v1.0.0 — 2026-08-23 — BR-02, ring 1 (node-wide).
 */
import { Router } from 'express';
import type { Request, Response } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth, requireOperatorPrincipal } from '../../auth/middleware.js';
import { registerNodeApprovalsExportRoutes } from '../owners/approvals-export.js';
import { COMPLIANCE_READ_SCOPE, COMPLIANCE_WRITE_SCOPE } from '../../utils/scope-coverage.js';
import { success, error } from '../../middleware/envelope.js';
import { validateBody } from '../../models/schemas.js';
import { resolveIdentity, ownerGhiiOf } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { complianceUnlabelledDetail, MONTH_RE } from '../../services/compliance-report/report.js';
import { keepSnapshot, readKeptReport, readNodeReport, readRegisterDraft } from '../../services/compliance-report/operator-reads.js';
import { provenancePopulations } from '../../services/transparency/transparency-report.js';
import {
  QuestionnaireSchema, UseCasesSchema, effectiveQuestionnaireVersioned, readUseCasesVersioned,
  storedReportKind,
  type ComplianceQuestionnaire, type ComplianceUseCase,
} from '../../services/compliance-record/register.js';
import { storedReportsView } from '../../services/compliance/stored-reports.js';
import { UseCasePatchBodySchema, UseCasePatchError, patchUseCase } from '../../services/compliance/usecase-patch.js';
import { replaceQuestionnaire, replaceUseCases } from '../../services/compliance/usecase-write.js';
import { actsForSomeone } from '../../services/operator/principal.js';
import { callerOf } from '../../middleware/caller.js';
import { builtInQuestionIds } from '../../data/compliance-questionnaire.js';

export function adminComplianceRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  const canRead = [requireAuth(), requireOperatorPrincipal(storage, COMPLIANCE_READ_SCOPE)] as const;
  const canWrite = [requireAuth(), requireOperatorPrincipal(storage, COMPLIANCE_WRITE_SCOPE)] as const;
  const operatorOf = (req: Request) => ownerGhiiOf(resolveIdentity(req.auth!, config.nodeId));
  // Who wrote a register entry: the principal itself (an agent's GAII when an agent writes), as the
  // MCP tool records it, so the register names the same writer whichever surface was used.
  const writerOf = (req: Request) => resolveIdentity(req.auth!, config.nodeId);
  const senderOf = (req: Request) => ({ by: writerOf(req), forSomeone: actsForSomeone(callerOf(req, config.nodeId, storage).auth) });
  // A write of the register or the question set: its refusal goes out with the service's status and code.
  const stored = async <T>(res: Response, write: () => Promise<T>): Promise<T | null> => {
    try {
      return await write();
    } catch (err) {
      if (!(err instanceof UseCasePatchError)) throw err;
      res.status(err.status).json(error(config.nodeId, err.code, err.message, err.status, err.details));
      return null;
    }
  };
  // Every read that returns the node-wide report, a kept copy or the draft, and the snapshot, writes its
  // line in the operator's trail with the principal that asked: compliance-report/operator-reads.ts.
  const deps = { storage, config };

  // ── GET /v1/admin/compliance/report ───────────────────────────────────────────────────────
  router.get('/v1/admin/compliance/report', ...canRead, async (req: Request, res: Response) => {
    const month = typeof req.query.month === 'string' ? req.query.month : undefined;
    if (month && !MONTH_RE.test(month)) {
      res.status(400).json(error(config.nodeId, 'VALIDATION_ERROR',
        'The month has to look like 2026-08. Leave it out to get a rolling window instead.'));
      return;
    }
    const sinceDays = Number.parseInt(String(req.query.since_days ?? ''), 10);
    // One reader for the report and the detail list below: with the same window (thirty days, the
    // page's own) the facet query and the share scan run once.
    const populations = provenancePopulations(storage, config);
    const report = await readNodeReport(deps, writerOf(req), {
      month,
      sinceDays: Number.isFinite(sinceDays) ? sinceDays : undefined,
      populations,
    });

    // One section alone, for a caller that asked only for the AI Act status (aimeat_compliance_report { section }).
    if (req.query.section === 'ai_act') {
      res.json(success(config.nodeId, { scope: report.scope, ai_act: report.ai_act }));
      return;
    }
    const detail = await complianceUnlabelledDetail(storage, 30, 50, config.aiLabelPublic, config, populations);
    res.json(success(config.nodeId, { ...report, unlabelled_detail: detail }, [
      { description: 'The register this report compares against', method: 'GET', url: '/v1/admin/compliance/usecases' },
      { description: 'The node\'s public transparency statement', method: 'GET', url: '/v1/ai-transparency' },
    ]));
  });

  // ── GET /v1/admin/compliance/reports — what is kept, and one of them in full ──────────────
  // `month` is still accepted alongside `id`: the notification the monthly job sends links with it,
  // and those links live in people's inboxes for as long as the notification does.
  router.get('/v1/admin/compliance/reports', ...canRead, async (req: Request, res: Response) => {
    const raw = typeof req.query.id === 'string' ? req.query.id
      : typeof req.query.month === 'string' ? req.query.month : undefined;
    if (raw) {
      if (!storedReportKind(raw)) {
        res.status(400).json(error(config.nodeId, 'VALIDATION_ERROR',
          'A stored report is named either 2026-08 for a month or 2026-08-23-1930 for a saved moment.'));
        return;
      }
      const stored = await readKeptReport(deps, writerOf(req), raw);
      if (!stored) {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND',
          `Nothing is stored under ${raw}. The monthly job runs on the first of the following month, `
          + 'and you can keep the report as it stands now with POST /v1/admin/compliance/snapshot.'));
        return;
      }
      res.json(success(config.nodeId, { id: raw, kind: storedReportKind(raw), report: stored }));
      return;
    }
    res.json(success(config.nodeId, await storedReportsView(storage, config), [
      { description: 'Keep the report as it stands now', method: 'POST', url: '/v1/admin/compliance/snapshot' },
      { description: 'Run the monthly job now', method: 'POST', url: '/v1/admin/scheduler/jobs/core:compliance-report-monthly/trigger' },
    ]));
  });

  // ── POST /v1/admin/compliance/snapshot — keep this moment ─────────────────────────────────
  // Behind the WRITE word: it puts a node-wide document into the store, and a credential that may
  // only read the report has no business adding to what the node keeps.
  router.post('/v1/admin/compliance/snapshot', ...canWrite, async (req: Request, res: Response) => {
    const sinceDays = Number.parseInt(String(req.body?.since_days ?? req.query.since_days ?? ''), 10);
    const saved = await keepSnapshot(deps, writerOf(req), {
      sinceDays: Number.isFinite(sinceDays) ? sinceDays : undefined,
    });

    res.status(201).json(success(config.nodeId, saved, [
      { description: 'Read it back', method: 'GET', url: `/v1/admin/compliance/reports?id=${saved.id}` },
    ]));
  });

  // ── GET /v1/admin/compliance/draft — the node's own first draft of the register ───────────
  // Composed from what actually ran and stored nowhere. The point is that an operator opening this
  // for the first time is handed a filled-in register to review rather than an empty form and a
  // list of models to retype.
  router.get('/v1/admin/compliance/draft', ...canRead, async (req: Request, res: Response) => {
    const sinceDays = Number.parseInt(String(req.query.since_days ?? ''), 10);
    const draft = await readRegisterDraft(deps, writerOf(req), {
      sinceDays: Number.isFinite(sinceDays) ? sinceDays : undefined,
    });
    res.json(success(config.nodeId, draft, [
      { description: 'Save it, once you have looked at it', method: 'PUT', url: '/v1/admin/compliance/usecases' },
    ]));
  });

  // ── The use-case register ─────────────────────────────────────────────────────────────────
  router.get('/v1/admin/compliance/usecases', ...canRead, async (_req: Request, res: Response) => {
    const { usecases, version } = await readUseCasesVersioned(storage, config.nodeId);
    res.json(success(config.nodeId, { usecases, total: usecases.length, record_version: version }));
  });

  router.put('/v1/admin/compliance/usecases', ...canWrite,
    validateBody(UseCasesSchema, config.nodeId),
    async (req: Request, res: Response) => {
      const operator = operatorOf(req);
      const dryRun = req.query.dry_run === 'true';
      const saved = await stored(res, () => replaceUseCases({ storage, config }, req.body as { usecases: ComplianceUseCase[]; record_version?: number }, senderOf(req), { dryRun }));
      if (!saved) return;
      const unknown = { ...(saved.unknown_answers ? { unknown_answers: saved.unknown_answers, unknown_note: saved.unknown_note } : {}) };
      // The preview answers AFTER validateBody, so what it shows is what would actually land. A
      // preview that skipped the checks would show a document the real write then refuses.
      if (dryRun) {
        const unmarked = (req.body.usecases as Array<{ id: string; answers?: Record<string, unknown>; answerSources?: Record<string, string> }>)
          .flatMap(uc => Object.keys(uc.answers ?? {}).filter(q => !(uc.answerSources ?? {})[q]).map(q => `${uc.id}:${q}`));
        res.json(success(config.nodeId, {
          would_store: saved.usecases, total: saved.usecases.length, stored: false, record_version: saved.record_version,
          ...(unmarked.length ? { answers_with_no_recorded_source: unmarked } : {}), ...unknown,
        }));
        return;
      }
      logger.info('admin-compliance: register replaced', { operator, count: saved.usecases.length });
      res.json(success(config.nodeId, { usecases: saved.usecases, total: saved.usecases.length, record_version: saved.record_version, ...unknown }, [
        { description: 'See what the report makes of it', method: 'GET', url: '/v1/admin/compliance/report' },
      ]));
    });

  // One use case changed, added from the node's draft or as a new one with { set: { add: true, … } },
  // or removed with { set: { remove: true } } (services/compliance/usecase-patch.ts), so a caller need not send the whole register for one answer.
  router.patch('/v1/admin/compliance/usecases/:id', ...canWrite,
    validateBody(UseCasePatchBodySchema, config.nodeId),
    async (req: Request, res: Response) => {
      const out = await stored(res, () => patchUseCase(storage, config, {
        id: req.params.id as string, set: (req.body as { set: unknown }).set,
        ...senderOf(req), dryRun: req.query.dry_run === 'true',
      }));
      if (!out) return;
      if (out.stored) logger.info('admin-compliance: one use case changed', { operator: operatorOf(req), id: req.params.id, removed: !!out.removed, added: !!out.added, fromDraft: !!out.added_from_draft });
      res.json(success(config.nodeId, out, [
        { description: 'See what the report makes of it', method: 'GET', url: '/v1/admin/compliance/report' },
      ]));
    });

  // ── The question set ──────────────────────────────────────────────────────────────────────
  router.get('/v1/admin/compliance/questionnaire', ...canRead, async (_req: Request, res: Response) => {
    // The version is beside the set, not inside it: the stored record stays what the operator wrote.
    const { questionnaire, version } = await effectiveQuestionnaireVersioned(storage, config.nodeId);
    res.json(success(config.nodeId, { questionnaire, built_in: builtInQuestionIds(questionnaire), record_version: version }));
  });

  router.put('/v1/admin/compliance/questionnaire', ...canWrite,
    validateBody(QuestionnaireSchema, config.nodeId),
    async (req: Request, res: Response) => {
      const saved = await stored(res, () => replaceQuestionnaire({ storage, config }, req.body as ComplianceQuestionnaire & { record_version?: number }));
      if (!saved) return;
      logger.info('admin-compliance: question set replaced', {
        operator: operatorOf(req), version: saved.questionnaire.version, questions: saved.questionnaire.questions.length,
      });
      // Changing the set re-classifies every use case, which is the point and is also a surprise if
      // nobody says so. The hint sends the reader straight at the consequence.
      res.json(success(config.nodeId, { questionnaire: saved.questionnaire, record_version: saved.record_version }, [
        { description: 'Every use case is re-classified against this — see the result', method: 'GET', url: '/v1/admin/compliance/report' },
      ]));
    });

  // The whole node's approvals export: /v1/admin/compliance/approvals-export (routes/owners/approvals-export.ts).
  registerNodeApprovalsExportRoutes(router, config, storage);

  return router;
}

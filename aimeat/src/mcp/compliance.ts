/**
 * @file src/mcp/compliance.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node MCP surface for the operator's compliance report and the register behind it.
 *
 *   IT ASKS THE SAME QUESTION THE HTTP DOOR ASKS, of the same function. The decision lives in
 *   services/compliance/access.ts and both doors call it: the route through
 *   requireOperatorPrincipal(), this through complianceDenial(). A tool surface and an HTTP door
 *   that gate differently is invariant 15, and it has already happened once here with
 *   organism:write.
 *
 *   IT CALLS THE SERVICES, NOT STORAGE. buildComplianceReport, the zod schemas and the register
 *   read/write are the same functions the route calls, so validation, classification and the shape
 *   of a stored record exist once. A tool that reached storage directly would be a second
 *   implementation, which is how the same defect came to be fixed three separate times inside one
 *   MCP tool.
 *
 *   A WRITE REPLACES. Said in the tool description, and worth saying twice: `part` names a whole
 *   document, and what the caller sends is what remains. An agent that read, appended and wrote back
 *   is doing the right thing; an agent that writes one entry has deleted the rest.
 * @structure
 *   - registerComplianceTools(mcp, storage, config, getAgentGaii)
 * @usage
 *   import { registerComplianceTools } from './compliance.js';
 *   registerComplianceTools(mcp, storage, config, getAgentGaii);
 * @version-history
 *   2026-12-29 — aimeat_compliance_snapshot: mail_set and mail_test ask compliance:read beside
 *     compliance:write, and mail_remove answers the list only to a session that may read it, as the REST
 *     routes do (security review portion 90, C-1).
 *   2026-12-25 — Every refusal starts with the code the REST route gives. A missing permission answers
 *     SCOPE_DENIED with the agent's page and is noted for the owner, as in the other tool groups.
 *   2026-12-25 — The snapshot tool's list says when each kept report is deleted, the answer the REST list
 *     gives (services/compliance/stored-reports.ts; security review, item 52.3; Jouni, 2026-12-24).
 *   2026-12-24 — Security review portion 52: the register and the question set are read with
 *     `record_version` from the read of the record itself, and a whole write takes it (VERSION_CONFLICT; services/compliance/usecase-write.ts,
 *     F-83690b617c). The node-wide report, the draft and a kept or read snapshot leave a line in the
 *     operator's trail, as the REST endpoints do (services/compliance-report/operator-reads.ts).
 *   2026-12-23 — aimeat_compliance_snapshot keeps the report's mailing list too: mail_list, mail_set,
 *     mail_remove and mail_test (services/compliance-report/report-mail.ts).
 *   2026-12-16 — aimeat_compliance_register_write part "usecases" takes item_id with set: one use case
 *     changed, added from the node's draft, or removed with { remove: true } (services/compliance/usecase-patch.ts).
 *   2026-12-07 — The register's dry run shows each use case's `apps` as the write stores them
 *     (withStoredAppNames; wish-app-name-without-html-close-it-for-good-every-input-a-covera).
 *   2026-12-05 — aimeat_compliance_report with scope "node" and section "ai_act" answers the node's
 *     AI Act status alone (the report's `ai_act`, services/compliance/ai-act-status.ts).
 *   2026-12-05 — The approvals export's start takes organism_id: the whole node's export narrowed to one organism.
 *   2026-12-05 — aimeat_compliance_report with `approvals_export` starts, reads or cancels the whole
 *     node's approvals export (services/owner-export/approvals-export-ops.ts).
 *   2026-11-13 — The read's part "lia_draft" (whether an app needs a balancing test, with the draft),
 *     and the write's item_id with set on part "lias": this session asks the owner to approve the test
 *     (services/compliance/lia-ops.ts). The group takes the session's caller for that question.
 *   2026-10-24 — The read takes scope "all" (every place that keeps a kind, operator only), and the
 *     write takes item_id with set to change one entry in place (plan doc-mvlftkh9zmc9, C7.7).
 *   2026-10-23 — The register tools also read and replace the documents of plan doc-mvlftkh9zmc9
 *     (registers, processors, requests, breaches, dpias, frameworks) of the node, an organism or an
 *     app, and read the catalog, a scope's draft and its gaps, through services/compliance-docs-ops.ts,
 *     which the REST routes call too. The AI Act parts keep the operator gate.
 *   2026-10-20 — Imports the MCP SDK v2 packages (@modelcontextprotocol/server, /node, /client) in place of @modelcontextprotocol/sdk, through the official codemod (SDK v2 migration step 4b).
 *   2026-10-20 — Tools register with mcp.registerTool(name, { description, inputSchema, annotations }, handler), the form the MCP SDK v2 keeps (plan doc-mvguy322f9se, step 3). No behaviour change.
 *   2026-10-15 — aimeat_compliance_report with scope "mine" asks wallet:read, as the REST route does;
 *     it asked nothing (feature-list audit 159).
 *   2026-10-05 — The input schemas are the catalog's: zodShapeFor(name) (secaudit 2026-10, M3).
 *   v1.0.0 — 2026-08-23 — BR-02, ring 1 (node-wide).
 */
import { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { ownerGhiiOf } from '../utils/gaii.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { COMPLIANCE_READ_SCOPE, COMPLIANCE_WRITE_SCOPE, scopeIsCovered } from '../utils/scope-coverage.js';

/** The word the owner's slice asks of an agent, the one GET /v1/compliance/report/mine asks. */
const OWN_ACTIVITY_SCOPE = 'wallet:read';
import { complianceDenial } from '../services/compliance/access.js';
import { buildComplianceReport, MONTH_RE } from '../services/compliance-report/report.js';
import { keepSnapshot, readKeptReport, readNodeReport, readRegisterDraft } from '../services/compliance-report/operator-reads.js';
import {
  QuestionnaireSchema, UseCasesSchema, effectiveQuestionnaireVersioned, readUseCasesVersioned,
  storedReportKind,
} from '../services/compliance-record/register.js';
import { storedReportsView } from '../services/compliance/stored-reports.js';
import { REPORT_MAIL_WORDS, reportMailView, setReportMailRecipient, takeOffReportMail, testReportMail } from '../services/compliance-report/report-mail.js';
import { UseCasePatchError, patchUseCase } from '../services/compliance/usecase-patch.js';
import { replaceQuestionnaire, replaceUseCases } from '../services/compliance/usecase-write.js';
import { actsForSomeone } from '../services/operator/principal.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import { toolError } from './tool-error.js';
import { scopeDeniedText } from './scope-denied-answer.js';
import {
  ComplianceDocError, catalogOp, draftOp, gapsOp, patchItemOp, readDocOp, writeDocOp,
} from '../services/compliance/docs-ops.js';
import { readAllPlacesOp } from '../services/compliance/docs-places.js';
import { liaApproveOp, liaDraftOp, liaLang } from '../services/compliance/lia-ops.js';
import type { CallerContext } from '../services/caller-context.js';
import { approvalsExportStatus, cancelApprovalsExport, startApprovalsExport, type ApprovalsTarget } from '../services/owner-export/approvals-export-ops.js';

/** The parts that are the operator's AI Act register; every other part is a scoped document. */
const OPERATOR_PARTS = new Set(['draft', 'usecases', 'questionnaire']);

const text =(value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }] });

export function registerComplianceTools(
  mcp: McpServer, storage: Storage, config: AimeatConfig, getAgentGaii: () => string,
  // The two emitters every register function in this directory takes. Unused here — nothing on this
  // surface changes a resource an MCP client subscribes to — but the position is kept so the shape
  // matches its siblings, which is what lets scripts/audit-mcp-schemas.ts call them all in one loop.
  _emitResourceUpdated?: (agentGaii: string, uri: string) => void,
  _emitResourceListChanged?: (agentGaii: string) => void,
  /** This session's granted scopes. Checked at CALL time as well as at registration — see gate(). */
  sessionScopes: string[] = [],
  /** The session's caller (services/caller-context.ts): who asks the owner to approve a balancing test. */
  caller?: () => CallerContext,
): void {
  const agentGaii = getAgentGaii();

  /**
   * The access decision, asked of the service both doors ask. Nothing is decided in this file.
   *
   * WHY IT IS ASKED AT CALL TIME AND NOT ONLY AT REGISTRATION. mcp/index.ts filters the tool surface
   * by scope, which would normally be enough — except that filter has a warn-only mode
   * (config.mcpEnforceScopes=false) which registers every tool anyway and only logs what it would
   * have hidden. On a node in that mode, registration is not a gate at all. The read word hands over
   * every account's AI activity in one document, so it is checked where it is used rather than only
   * where the tool is offered.
   */
  const gate = async (tool: string, scope: string) => {
    const denied = await complianceDenial(storage, { gaii: agentGaii, scopes: sessionScopes }, scope);
    if (!denied) return null;
    return denied.code === 'SCOPE_DENIED' ? missingWord(tool, scope) : toolError(denied.code, denied.message);
  };
  /** The answer every tool gives for a missing permission: SCOPE_DENIED with the agent's page; it is noted for the owner. */
  const missingWord = (tool: string, word: string) =>
    ({ content: [{ type: 'text' as const, text: scopeDeniedText(tool, [word], { baseUrl: config.baseUrl, agentGaii }) }], isError: true });
  const docDeps = { storage, config };
  const docCaller = { sub: agentGaii, scopes: sessionScopes };
  // A write of the register or the question set: its refusal goes out with the service's code.
  const registerWrite = async (write: () => Promise<Record<string, unknown>>) => {
    try {
      return text(await write());
    } catch (err) {
      if (err instanceof UseCasePatchError) return toolError(err.code, err.message);
      throw err;
    }
  };

  mcp.registerTool(
    'aimeat_compliance_report',
    {
        description: descriptionFor('aimeat_compliance_report'),
        inputSchema: zodShapeFor('aimeat_compliance_report'),
        annotations: annotationsFor('aimeat_compliance_report'),
    },
    async ({ scope, since_days, month, section, approvals_export, from, to, max_rows, lang, organism_id }) => {
      // The whole node's approvals export: the operations REST calls, which ask the operator
      // question and the compliance word themselves (services/owner-export/approvals-export-ops.ts).
      if (approvals_export) {
        if (!caller) return toolError('NOT_AVAILABLE', 'This session cannot ask for the approvals export.');
        const node: ApprovalsTarget = { reach: 'node' };
        const out = approvals_export === 'start'
          ? await startApprovalsExport(docDeps, caller(), node, {
            ...(from !== undefined ? { from } : {}), ...(to !== undefined ? { to } : {}),
            ...(max_rows !== undefined ? { max_rows } : {}), ...(lang !== undefined ? { lang } : {}),
            ...(organism_id !== undefined ? { organism_id } : {}),
          })
          : approvals_export === 'cancel' ? await cancelApprovalsExport(docDeps, caller(), node) : await approvalsExportStatus(docDeps, caller(), node);
        return out.ok ? text(out.data) : toolError(out.code, out.message);
      }
      if (month && !MONTH_RE.test(month)) {
        return toolError('VALIDATION_ERROR', 'The month has to look like 2026-08. Leave it out to get a rolling window instead.');
      }
      // "mine" is the default on purpose: least privilege, and it is the answer almost every caller
      // wants. The whole installation is the deliberate ask, and it is the one that is gated.
      if (scope === 'node') {
        const denied = await gate('aimeat_compliance_report', COMPLIANCE_READ_SCOPE);
        if (denied) return denied;
        const report = await readNodeReport(docDeps, agentGaii, { sinceDays: since_days, month });
        // One section alone: the AI Act status (services/compliance/ai-act-status.ts).
        return text(section === 'ai_act' ? { scope: report.scope, ai_act: report.ai_act } : report);
      }
      if (section === 'ai_act') {
        return toolError('INVALID_INPUT', 'The AI Act status of the whole installation is in scope "node". For one company of your owner, call aimeat_company_list with ai_act set to the company id.');
      }
      // The owner's slice asks the word GET /v1/compliance/report/mine asks (OWN_ACTIVITY_SCOPE in
      // routes/compliance.ts): an agent session reads its owner's AI activity only on wallet:read.
      // This tool asked nothing (feature-list audit 159).
      if (!scopeIsCovered(sessionScopes, OWN_ACTIVITY_SCOPE)) {
        return missingWord('aimeat_compliance_report', OWN_ACTIVITY_SCOPE);
      }
      const ownerGhii = ownerGhiiOf(agentGaii);
      return text(await buildComplianceReport(storage, config, { ownerGhii, sinceDays: since_days, month }));
    },
  );

  mcp.registerTool(
    'aimeat_compliance_register_read',
    {
        description: descriptionFor('aimeat_compliance_register_read'),
        inputSchema: zodShapeFor('aimeat_compliance_register_read'),
        annotations: annotationsFor('aimeat_compliance_register_read'),
    },
    async ({ part, since_days, scope, organism_id, app, app_owner, lang }) => {
      // The documents of plan doc-mvlftkh9zmc9: the scope's own rule decides (compliance-docs-ops.ts).
      if (!OPERATOR_PARTS.has(part)) {
        const where = { scope, organism_id, app, app_owner };
        try {
          if (part === 'catalog') return text(await catalogOp(docDeps));
          if (part === 'registers_draft') return text(await draftOp(docDeps, docCaller, where));
          if (part === 'gaps') return text(await gapsOp(docDeps, docCaller, where));
          if (part === 'lia_draft') return text(await liaDraftOp(docDeps, docCaller, where, liaLang(lang)));
          if (scope === 'all') return text(await readAllPlacesOp(docDeps, docCaller, part));
          return text(await readDocOp(docDeps, docCaller, part, where));
        } catch (err) {
          if (err instanceof ComplianceDocError) return toolError(err.code, err.message);
          throw err;
        }
      }
      const denied = await gate('aimeat_compliance_register_read', COMPLIANCE_READ_SCOPE);
      if (denied) return denied;
      if (part === 'draft') {
        return text(await readRegisterDraft(docDeps, agentGaii, { sinceDays: since_days }));
      }
      if (part === 'questionnaire') {
        const { questionnaire, version } = await effectiveQuestionnaireVersioned(storage, config.nodeId);
        return text({ questionnaire, record_version: version });
      }
      const { usecases, version } = await readUseCasesVersioned(storage, config.nodeId);
      return text({ usecases, total: usecases.length, record_version: version });
    },
  );

  mcp.registerTool(
    'aimeat_compliance_register_write',
    {
        description: descriptionFor('aimeat_compliance_register_write'),
        inputSchema: zodShapeFor('aimeat_compliance_register_write'),
        annotations: annotationsFor('aimeat_compliance_register_write'),
    },
    async ({ part, value, item_id, set, dry_run, scope, organism_id, app, app_owner }) => {
      if (!OPERATOR_PARTS.has(part)) {
        try {
          const where = { scope, organism_id, app, app_owner };
          // item_id + set changes one entry; value replaces the whole document.
          if (part === 'lias' && (item_id !== undefined || set !== undefined)) {
            // A balancing test's approval (lia-ops.ts). This session is an agent: it approves at once,
            // named as an agent, unless the owner keeps the approval, when the owner's question is filed.
            if (!caller) return toolError('NOT_AVAILABLE', 'This session cannot ask the owner to approve a balancing test.');
            return text(await liaApproveOp(docDeps, caller(), where, item_id, set, { dryRun: !!dry_run }));
          }
          if (item_id !== undefined || set !== undefined) {
            return text(await patchItemOp(docDeps, docCaller, part, where, item_id, set, { dryRun: !!dry_run }));
          }
          if (value === undefined) return toolError('INVALID_INPUT', 'Send value (the whole document), or item_id with set (one entry\'s fields).');
          return text(await writeDocOp(docDeps, docCaller, part, where, value, { dryRun: !!dry_run }));
        } catch (err) {
          if (err instanceof ComplianceDocError) return toolError(err.code, err.message);
          throw err;
        }
      }
      const denied = await gate('aimeat_compliance_register_write', COMPLIANCE_WRITE_SCOPE);
      if (denied) return denied;

      // One use case changed, added or removed (services/compliance/usecase-patch.ts),
      // the same function PATCH /v1/admin/compliance/usecases/:id calls.
      if (part === 'usecases' && (item_id !== undefined || set !== undefined)) {
        return registerWrite(async () => ({ ...await patchUseCase(storage, config, { id: item_id, set, by: agentGaii, dryRun: !!dry_run }) }));
      }
      if (part === 'questionnaire' && (item_id !== undefined || set !== undefined)) {
        return toolError('INVALID_INPUT', 'The question set is written whole: send value. item_id with set changes one use case (part "usecases").');
      }

      if (part === 'questionnaire') {
        const parsed = QuestionnaireSchema.safeParse(value);
        if (!parsed.success) {
          return toolError('VALIDATION_ERROR', 'That question set was not stored: '
            + parsed.error.issues.map(i => `${i.path.join('.')} — ${i.message}`).join('; '));
        }
        // The dry run answers AFTER validation, so what it shows is what would actually land rather
        // than what was asked for. A preview that skipped the checks would show a document the real
        // write would then refuse, which is worse than no preview.
        return registerWrite(async () => {
          const saved = await replaceQuestionnaire(docDeps, parsed.data, { dryRun: !!dry_run });
          if (dry_run) {
            return {
              would_store: saved.questionnaire, stored: false, record_version: saved.record_version,
              note: 'Nothing was written. Show this to the person, and call again without dry_run to store it.',
            };
          }
          return {
            questionnaire: saved.questionnaire, record_version: saved.record_version,
            note: 'Every use case is re-classified against this now. One whose answers no longer cover '
              + 'every question is unclassified and will appear in the report gap list.',
          };
        });
      }

      const parsed = UseCasesSchema.safeParse(value);
      if (!parsed.success) {
        return toolError('VALIDATION_ERROR', 'That register was not stored: '
          + parsed.error.issues.map(i => `${i.path.join('.')} — ${i.message}`).join('; '));
      }
      return registerWrite(async () => {
        const saved = await replaceUseCases(docDeps, parsed.data, { by: agentGaii, forSomeone: actsForSomeone(docCaller) }, { dryRun: !!dry_run });
        const unknown = { ...(saved.unknown_answers ? { unknown_answers: saved.unknown_answers, unknown_note: saved.unknown_note } : {}) };
        if (!dry_run) return { usecases: saved.usecases, total: saved.usecases.length, record_version: saved.record_version, ...unknown };
        const unmarked = parsed.data.usecases.flatMap(uc =>
          Object.keys(uc.answers ?? {}).filter(q => !(uc.answerSources ?? {})[q]).map(q => `${uc.id}:${q}`));
        return {
          would_store: saved.usecases, total: saved.usecases.length, stored: false, record_version: saved.record_version,
          // Naming them here rather than refusing: an unmarked answer is readable as unknown, and a
          // preview is the right moment to notice it instead of the audit.
          ...(unmarked.length ? { answers_with_no_recorded_source: unmarked } : {}), ...unknown,
          note: 'Nothing was written. Show this to the person, and call again without dry_run to store it.',
        };
      });
    },
  );

  mcp.registerTool(
    'aimeat_compliance_snapshot',
    {
        description: descriptionFor('aimeat_compliance_snapshot'),
        inputSchema: zodShapeFor('aimeat_compliance_snapshot'),
        annotations: annotationsFor('aimeat_compliance_snapshot'),
    },
    async ({ action, id, since_days, email, every, full, lang }) => {
      // Saving adds a node-wide document to what the installation keeps, so it asks for the write word;
      // reading asks for the read one. The mailing list's acts ask what the REST routes ask of each.
      const words = action === 'mail_list' ? REPORT_MAIL_WORDS.list : action === 'mail_set' ? REPORT_MAIL_WORDS.set
        : action === 'mail_test' ? REPORT_MAIL_WORDS.test : action === 'mail_remove' ? REPORT_MAIL_WORDS.remove
          : [action === 'save' ? COMPLIANCE_WRITE_SCOPE : COMPLIANCE_READ_SCOPE];
      for (const word of words) {
        const denied = await gate('aimeat_compliance_snapshot', word);
        if (denied) return denied;
      }

      // The report by email: the functions the REST routes call (services/compliance-report/report-mail.ts).
      if (action === 'mail_list') return text(await reportMailView({ storage, config }));
      if (action === 'mail_set' || action === 'mail_remove' || action === 'mail_test') {
        if (!email) return toolError('INVALID_INPUT', `Say which address: action="${action}" needs email.`);
        const ctx = { storage, config };
        const by = { operatorGhii: ownerGhiiOf(agentGaii), principal: agentGaii };
        const r = action === 'mail_set' ? await setReportMailRecipient(ctx, by, { email, every, full, lang })
          : action === 'mail_remove' ? await takeOffReportMail(ctx, by, email,
            !await complianceDenial(storage, { gaii: agentGaii, scopes: sessionScopes }, COMPLIANCE_READ_SCOPE))
            : await testReportMail(ctx, by, email);
        return r.ok ? text(r.data) : toolError(r.code, r.message);
      }

      if (action === 'save') {
        return text(await keepSnapshot(docDeps, agentGaii, { sinceDays: since_days }));
      }
      if (action === 'read') {
        if (!id || !storedReportKind(id)) {
          return toolError('VALIDATION_ERROR', 'Say which stored report to read: 2026-08 for a month, or 2026-08-23-1930 for a saved moment. '
            + 'action="list" shows what exists.');
        }
        const stored = await readKeptReport(docDeps, agentGaii, id);
        if (!stored) return toolError('NOT_FOUND', `Nothing is stored under ${id}. action="list" shows what exists.`);
        return text({ id, kind: storedReportKind(id), report: stored });
      }
      return text(await storedReportsView(storage, config));
    },
  );
}

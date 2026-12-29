/**
 * @file src/tool-dispatch/index.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Shared REST tool dispatch for node invoke, connector MCP and CLI.
 * @version-history
 *   2026-12-29 -- intakeCliTools: aimeat_intake_form_define over POST /v1/intake/forms.
 *   2026-12-26 -- routingAgentName(): the agent a body `agent_name` names, for `POST /local/call/:tool`
 *     and `aimeat connect call`, which picked the agent elsewhere and ignored the field (secaudit
 *     2026-12 p75, F-445ad4b39d).
 *   2026-12-26 -- extensionPermissionTools: aimeat_extension_permissions (tool-call-defs-extension-permissions.ts).
 *   2026-12-24 -- reuseCliTools: aimeat_reuse (tool-call-defs-reuse.ts).
 *   2026-12-24 -- aiPermissionCliTools: aimeat_ai_permission (tool-call-defs-ai-permission.ts).
 *   2026-12-24 -- teamToolsCliTools: aimeat_team_tools (tool-call-defs-team-tools.ts).
 *   2026-12-24 -- teamHandoverCliTools: aimeat_team_handover (tool-call-defs-team-handover.ts).
 *   2026-12-24 -- teamUnitCliTools: aimeat_team_unit (tool-call-defs-team-unit.ts).
 *   2026-12-24 -- teamWorkCliTools: aimeat_team_proposal and aimeat_team_start_message (tool-call-defs-team-work.ts).
 *   2026-12-23 -- learnedRuleCliTools: aimeat_learned_rule (tool-call-defs-learned-rules.ts).
 *   2026-12-23 -- matterCliTools: aimeat_matter (tool-call-defs-matters.ts).
 *   2026-12-23 -- workDisputeCliTools: aimeat_work_dispute, the parties' side of a dispute about work.
 *   2026-12-17 -- usageWatchCliTools: the usage watch tools (tool-call-defs-usage-watch.ts).
 *   2026-12-16 -- The value check names each issue's code as the node's validation does (nul_byte,
 *     too_long, …; models/validation-issues.ts), in `issues` and in the message.
 *   2026-12-15 -- organismDeleteCliTools: aimeat_organism_delete and aimeat_workspace_delete.
 *   2026-12-15 -- withDeclaredInputOnly checks the values of the given fields against zodShapeFor(name), the
 *     schema the node MCP registers, and refuses INVALID_INPUT with each field and reason; it checked names only.
 *   v1.41.0 -- 2026-12-13 -- withMemberNodeForwarding: a forwarded tool that names `node` goes to POST
 *     /v1/federation/forward (federation phase 3).
 *   2026-12-20 -- appMscRolesCliTools: an app's roles in Central services (one tool).
 *   v1.40.0 -- 2026-12-08 -- appOrganismCliTools: an organism's app (one tool).
 *   v1.39.0 -- 2026-12-08 -- appTransferCliTools: moving an app, the erasure plan (two tools).
 *   v1.38.0 -- 2026-12-08 -- appSpaceCliTools: an app's own space (seven tools).
 *   v1.37.0 -- 2026-12-05 -- organismGroupCliTools: aimeat_organism_groups, _group_save and _group_delete.
 *   v1.36.0 -- 2026-12-04 -- cultivarCliTools: the Cultivar part registry (seven tools).
 *   v1.35.0 -- 2026-12-01 -- appDomainCliTools: an app on its own domain (seven tools).
 *   2026-12-16 -- publicationCliTools: aimeat_publication and aimeat_publication_follow (federation phase E).
 *   2026-12-16 -- ownNodeCliTools: aimeat_own_node (federation phase C.1).
 *   2026-12-14 -- networkAgreementCliTools: aimeat_network_agreement (federation phase 4, 4.4).
 *   2026-12-24 -- accountDeleteCliTools: aimeat_account_delete.
 *   2026-12-14 -- accountMoveCliTools: aimeat_account_move (federation phase 4).
 *   v1.34.0 -- 2026-11-26 -- ownerExportCliTools: aimeat_account_export.
 *   v1.33.0 -- 2026-11-26 -- evalCliTools: aimeat_eval_set, _get and _run.
 *   v1.32.0 -- 2026-11-19 -- calibratorCliTools: aimeat_calibrator.
 *   v1.31.0 -- 2026-11-19 -- livingCliTools: aimeat_living_author.
 *   v1.30.0 -- 2026-11-19 -- siteTemplateCliTools: aimeat_site_template.
 *   v1.29.0 -- 2026-11-19 -- broadcastSummaryCliTools: aimeat_dm_broadcast_summary.
 *   v1.28.0 -- 2026-11-19 -- organismApprovalCliTools: aimeat_organism_approval_request and aimeat_organism_approvals.
 *   v1.27.0 -- 2026-11-19 -- moderationCliTools: the flag and appeal review tools.
 *   v1.26.0 -- 2026-11-19 -- ecosystemCliTools: aimeat_ecosystem_app_list and aimeat_ecosystem_app_revoke.
 *   v1.26.0 -- 2026-11-19 -- kycCliTools: aimeat_kyc_customer, aimeat_kyc_suspicion_mark and aimeat_kyc_settings.
 *   v1.x -- 2026-12-05 -- financeCliTools: aimeat_finance_invoice and aimeat_finance_report.
 *   v1.24.0 -- 2026-11-14 -- helpCliTools: aimeat_help_* (Ask someone who knows).
 *   v1.25.0 -- 2026-11-14 -- teamCliTools: aimeat_team_setup and aimeat_team_status.
 *   v1.23.0 -- 2026-11-14 -- secretShareCliTools: aimeat_secret_share_create, _list, _get, _deposit, _pickup and _revoke.
 *   v1.22.0 -- 2026-11-07 -- csmCliTools: aimeat_csm, the account's data descriptions (CSM).
 *   v1.22.0 -- 2026-11-07 -- receiverCliTools: aimeat_receiver and aimeat_admin_receivers.
 *   v1.21.0 -- 2026-11-02 -- connectionFileCliTools: aimeat_files_browse, _get, _write (SharePoint and OneDrive).
 *   v1.20.0 -- 2026-11-01 -- dataspaceCliTools: aimeat_dataspace (plan doc-mvwxcas3dom3, D8.3).
 *   v1.19.0 -- 2026-11-01 -- datapackageSellCliTools: aimeat_datapackage_sell (plan doc-mvwxcas3dom3, D5.1).
 *   v1.18.0 -- 2026-11-01 -- partyCliTools: aimeat_party (plan doc-mvwxcas3dom3, D2, D3.4).
 *   v1.18.0 -- 2026-11-01 -- buildWithYouCliTools: aimeat_build_request_submit, _status and aimeat_trail_list.
 *   v1.17.0 -- 2026-11-01 -- dataProductCliTools: aimeat_dataproduct (plan doc-mvwxcas3dom3, D9).
 *   v1.x -- 2026-12-19 -- eventTargetCliTools: the node's event targets and the operator alerts (five tools).
 *   v1.16.0 -- 2026-10-29 -- fileStoreCliTools: where stored files keep their bytes (eight tools).
 *   v1.15.0 -- 2026-10-25 -- internetOpeningCliTools: an app opened to the internet on a closed node (six tools).
 *   v1.15.0 -- 2026-10-26 -- dmReactionCliTools: aimeat_dm_react (a mark on one message).
 *   v1.14.0 -- 2026-10-21 -- dmGroupCliTools: the six aimeat_dm_group_* tools (group chat).
 *   v1.13.0 -- 2026-10-20 -- contentCliTools: aimeat_content_facts, _inspect, _scan, _classes and _settings
 *     (wish-sis-ll-n-purku-luokittelu-ja-owl).
 *   v1.12.0 -- 2026-10-20 -- extensionTools: the extension entries move out of tool-call-defs-apps.ts,
 *     plus aimeat_extension_unattended_reader (Jouni, 2026-10-20).
 *   v1.11.0 -- 2026-10-18 -- accountRightsCliTools: adult status, subscriptions, provenance embed (Comicland v3).
 *   v1.10.0 -- 2026-10-18 -- publishCliTools: aimeat_publish_requests (plan doc-mvcn6c7e4e5q, V4.3).
 *   v1.9.0 -- 2026-10-17 -- exposureCliTools: aimeat_exposure_report (plan doc-mvcn6c7e4e5q, V6.3).
 *   v1.10.1 -- 2026-10-25 -- goalCliTools: aimeat_goal_get, _set, _work and _answer (agent goals).
 *   v1.9.0 -- 2026-10-24 -- complianceAgreementCliTools: aimeat_compliance_agreement (plan doc-mvmr4i2wdk0p).
 *   v1.8.0 -- 2026-10-12 -- contactCliTools, companyCliTools, beneficiaryCliTools, exchangeRunCliTools,
 *     organismOwnerCliTools and notifyUsageCliTools: the 30 agent tools that had a handler on the
 *     connector MCP only, so /local/call refused them (wish: every MCP tool on aimeat connect serve).
 *   v1.7.0 -- 2026-10-09 -- docsignCliTools: aimeat_docsign_validate, _lookup, _request_create,
 *     _requests, _request_get, _sign and _cancel.
 *   v1.6.0 -- 2026-10-08 -- visibilityCliTools: aimeat_visibility_report and aimeat_visibility_settings_set.
 *   v1.5.0 -- 2026-09-29 -- storageCliTools: the storage tools moved out of tool-call-defs-core.ts.
 *   v1.4.0 -- 2026-09-29 -- classificationCliTools: aimeat_classification (TARGET-082 V5).
 *   v1.3.0 -- 2026-09-29 -- refineryCliTools: aimeat_refinery_classes, _run and _status.
 *   v1.2.0 -- 2026-09-28 -- aiModelCliTools: aimeat_ai_policy_set on the shell dispatch.
 *   v1.1.0 -- 2026-09-27 -- Integrate the published app-manage tool into the shared dispatch table.
 *   v1.0.0 -- 2026-09-27 -- Extracted unchanged from the CLI shell adapter.
 */
import { z } from 'zod';
import { getAimeatToolDefinition } from '../tool-catalog/definitions.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import { patchOf } from '../utils/zod-patch.js';
import { validationDetails } from '../models/validation-issues.js';
import { DEFAULT_LOCALE } from '../i18n.js';
import type { ConnectCliToolDefinition } from './tool-call-helpers.js';
import type { ApiResponse } from './api-client.js';

import { agentTools } from './tool-call-defs-agent.js';
import { coreTools } from './tool-call-defs-core.js';
import { storageCliTools } from './tool-call-defs-storage.js';
import { boardTools } from './tool-call-defs-boards.js';
import { skillTools } from './tool-call-defs-skills.js';
import { secretTools } from './tool-call-defs-secrets.js';
import { secretShareCliTools } from './tool-call-defs-secret-shares.js';
import { helpCliTools } from './tool-call-defs-help.js';
import { matterCliTools } from './tool-call-defs-matters.js';
import { learnedRuleCliTools } from './tool-call-defs-learned-rules.js';
import { organismTools } from './tool-call-defs-organism.js';
import { appTools } from './tool-call-defs-apps.js';
import { extensionTools } from './tool-call-defs-extensions.js';
import { commerceCliTools } from './tool-call-defs-commerce.js';
import { packageTools } from './tool-call-defs-packages.js';
import { workflowTools } from './tool-call-defs-workflows.js';
import { aiJobTools } from './tool-call-defs-ai-jobs.js';
import { decideTools } from './tool-call-defs-decide.js';
import { voiceTools } from './tool-call-defs-ai-voice.js';
import { aiModelCliTools } from './tool-call-defs-ai-models.js';
import { appDraftEditTools } from './tool-call-defs-app-draft-edit.js';
import { appManageCliTools } from './tool-call-defs-app-manage.js';
import { exchangeTools } from './tool-call-defs-exchange.js';
import { connectionCliTools } from './tool-call-defs-connections.js';
import { connectionFileCliTools } from './tool-call-defs-connection-files.js';
import { refineryCliTools } from './tool-call-defs-refinery.js';
import { contentCliTools } from './tool-call-defs-content.js';
import { classificationCliTools } from './tool-call-defs-classification.js';
import { mcpProxyCliTools } from './tool-call-defs-mcp-proxy.js';
import { adminCliTools } from './tool-call-defs-admin.js';
import { themeCliTools } from './tool-call-defs-themes.js';
import { visibilityCliTools } from './tool-call-defs-visibility.js';
import { docsignCliTools } from './tool-call-defs-docsign.js';
import { complianceAgreementCliTools } from './tool-call-defs-compliance-agreements.js';
import { goalCliTools } from './tool-call-defs-goals.js';
import { buildWithYouCliTools } from './tool-call-defs-build-with-you.js';
import { evalCliTools } from './tool-call-defs-evals.js';
import { cultivarCliTools } from './tool-call-defs-cultivar.js';
import { ownerExportCliTools } from './tool-call-defs-owner-export.js';
import { accountMoveCliTools } from './tool-call-defs-account-move.js';
import { accountDeleteCliTools } from './tool-call-defs-account-delete.js';
import { networkAgreementCliTools } from './tool-call-defs-network-agreement.js';
import { ownNodeCliTools } from './tool-call-defs-own-node.js';
import { publicationCliTools } from './tool-call-defs-publication.js';
import { contactCliTools } from './tool-call-defs-contacts.js';
import { companyCliTools } from './tool-call-defs-companies.js';
import { beneficiaryCliTools } from './tool-call-defs-beneficiaries.js';
import { exchangeRunCliTools } from './tool-call-defs-exchange-run.js';
import { organismOwnerCliTools } from './tool-call-defs-organism-owners.js';
import { teamCliTools } from './tool-call-defs-teams.js';
import { teamWorkCliTools } from './tool-call-defs-team-work.js';
import { teamUnitCliTools } from './tool-call-defs-team-unit.js';
import { teamHandoverCliTools } from './tool-call-defs-team-handover.js';
import { teamToolsCliTools } from './tool-call-defs-team-tools.js';
import { aiPermissionCliTools } from './tool-call-defs-ai-permission.js';
import { notifyUsageCliTools } from './tool-call-defs-notify-usage.js';
import { exposureCliTools } from './tool-call-defs-exposure.js';
import { privacyProofCliTools } from './tool-call-defs-privacy-proof.js';
import { internetOpeningCliTools } from './tool-call-defs-internet-opening.js';
import { intakeCliTools } from './tool-call-defs-intake.js';
import { appDomainCliTools } from './tool-call-defs-app-domains.js';
import { appSpaceCliTools } from './tool-call-defs-app-space.js';
import { appTransferCliTools } from './tool-call-defs-app-transfer.js';
import { appOrganismCliTools } from './tool-call-defs-app-organism.js';
import { appMscRolesCliTools } from './tool-call-defs-app-msc-roles.js';
import { fileStoreCliTools } from './tool-call-defs-file-store.js';
import { eventTargetCliTools } from './tool-call-defs-event-targets.js';
import { publishCliTools } from './tool-call-defs-publish.js';
import { aiStandingCliTools } from './tool-call-defs-ai-standing.js';
import { organismAppsCliTools } from './tool-call-defs-organism-apps.js';
import { accountRightsCliTools } from './tool-call-defs-account-rights.js';
import { dmGroupCliTools } from './tool-call-defs-dm-groups.js';
import { dmReactionCliTools } from './tool-call-defs-dm-reactions.js';
import { dataProductCliTools } from './tool-call-defs-dataproduct.js';
import { reuseCliTools } from './tool-call-defs-reuse.js';
import { extensionPermissionTools } from './tool-call-defs-extension-permissions.js';
import { partyCliTools } from './tool-call-defs-party.js';
import { receiverCliTools } from './tool-call-defs-receivers.js';
import { mandateCliTools } from './tool-call-defs-mandate.js';
import { datapackageSellCliTools } from './tool-call-defs-datapackage-sell.js';
import { dataspaceCliTools } from './tool-call-defs-dataspace.js';
import { csmCliTools } from './tool-call-defs-csm.js';
import { workDisputeCliTools } from './tool-call-defs-work-dispute.js';
import { ecosystemCliTools } from './tool-call-defs-ecosystem.js';
import { moderationCliTools } from './tool-call-defs-moderation.js';
import { usageWatchCliTools } from './tool-call-defs-usage-watch.js';
import { organismApprovalCliTools } from './tool-call-defs-organism-approvals.js';
import { organismGroupCliTools } from './tool-call-defs-organism-groups.js';
import { organismDeleteCliTools } from './tool-call-defs-organism-delete.js';
import { broadcastSummaryCliTools } from './tool-call-defs-broadcast-summary.js';
import { siteTemplateCliTools } from './tool-call-defs-site-template.js';
import { livingCliTools } from './tool-call-defs-living.js';
import { calibratorCliTools } from './tool-call-defs-calibrator.js';
import { kycCliTools } from './tool-call-defs-kyc.js';
import { financeCliTools } from './tool-call-defs-finance.js';
import { withProvenanceCarrying } from './ai-provenance-carry.js';
import { withMemberNodeForwarding } from './member-node-forward.js';

// The full tool catalog is assembled from sibling group modules, preserving declaration order.
//
// TARGET-058 Phase 11: every definition goes through withProvenanceCarrying(), which is where an
// `ai_provenance` block sent to a shell-callable tool is validated, recorded (or reported as not
// recorded), and echoed back. ONE wrapper rather than thirteen edited handlers — this dispatch table
// serves both `aimeat connect call` and `POST /local/call/:tool`, and a per-handler version would
// have left whichever one somebody forgot silently stripping the block, which is the bug being fixed.
export const CONNECT_CLI_TOOLS: ConnectCliToolDefinition[] = [
    ...agentTools,
    ...coreTools,
    ...storageCliTools,
    ...boardTools,
    ...skillTools,
    ...secretTools,
    ...secretShareCliTools,
    ...helpCliTools,
    ...matterCliTools,
    ...learnedRuleCliTools,
    ...organismTools,
    ...appTools,
    ...extensionTools,
    ...commerceCliTools,
    ...packageTools,
    ...workflowTools,
    ...aiJobTools,
    ...decideTools,
    ...voiceTools,
    ...aiModelCliTools,
    ...appDraftEditTools,
    ...appManageCliTools,
    ...exchangeTools,
    ...connectionCliTools,
    ...connectionFileCliTools,
    ...refineryCliTools,
    ...contentCliTools,
    ...classificationCliTools,
    ...mcpProxyCliTools,
    ...adminCliTools,
    ...themeCliTools,
    ...visibilityCliTools,
    ...docsignCliTools,
    ...complianceAgreementCliTools,
    ...goalCliTools,
    ...buildWithYouCliTools,
    ...evalCliTools,
    ...cultivarCliTools,
    ...ownerExportCliTools,
    ...accountMoveCliTools,
    ...accountDeleteCliTools,
    ...networkAgreementCliTools,
    ...ownNodeCliTools,
    ...publicationCliTools,
    ...contactCliTools,
    ...companyCliTools,
    ...beneficiaryCliTools,
    ...exchangeRunCliTools,
    ...organismOwnerCliTools,
    ...teamCliTools,
    ...teamWorkCliTools,
    ...teamUnitCliTools,
    ...teamHandoverCliTools,
    ...teamToolsCliTools,
    ...aiPermissionCliTools,
    ...notifyUsageCliTools,
    ...exposureCliTools,
    ...privacyProofCliTools,
    ...internetOpeningCliTools,
    ...intakeCliTools,
    ...appDomainCliTools,
    ...appSpaceCliTools,
    ...appTransferCliTools,
    ...appOrganismCliTools,
    ...appMscRolesCliTools,
    ...fileStoreCliTools,
    ...eventTargetCliTools,
    ...publishCliTools,
    ...aiStandingCliTools,
    ...organismAppsCliTools,
    ...accountRightsCliTools,
    ...dmGroupCliTools,
    ...dmReactionCliTools,
    ...dataProductCliTools,
    ...reuseCliTools,
    ...extensionPermissionTools,
    ...partyCliTools,
    ...receiverCliTools,
    ...mandateCliTools,
    ...datapackageSellCliTools,
    ...dataspaceCliTools,
    ...csmCliTools,
    ...workDisputeCliTools,
    ...ecosystemCliTools,
    ...moderationCliTools,
    ...usageWatchCliTools,
    ...organismApprovalCliTools,
    ...organismGroupCliTools,
    ...organismDeleteCliTools,
    ...broadcastSummaryCliTools,
    ...siteTemplateCliTools,
    ...livingCliTools,
    ...calibratorCliTools,
    ...kycCliTools,
    ...financeCliTools,
// A forwarded tool that names `node` goes to the home node's POST /v1/federation/forward
// (./member-node-forward.ts), after the declared-input check, which knows `node` from the catalog.
].map(withProvenanceCarrying).map(withMemberNodeForwarding).map(withDeclaredInputOnly);

/**
 * REFUSE A PARAMETER THIS TOOL DOES NOT DECLARE, instead of ignoring it.
 *
 * THE DEFECT THIS ENDS. A caller sent `deliverable_key` to aimeat_task_complete, got `ok: true`
 * back, and the pointer to its own output was gone: no error, no warning, no log line. The same
 * shape then repeated with `owner_scope` on the memory tools, and a crew's public mirror read only
 * its own namespace for weeks while every call it made succeeded. Silent loss is the whole problem;
 * a dropped parameter that ANSWERS is worse than one that refuses, because nobody investigates a
 * success.
 *
 * So the contract is enforced in one place, on the assembled table, exactly like
 * withProvenanceCarrying above — a per-handler version would have left whichever door somebody
 * forgot still swallowing the field, which is the bug, not the fix.
 *
 * A tool that declares NO input anywhere stays permissive: absence of a schema is not evidence that
 * a parameter is wrong, and guessing would refuse working calls.
 */
function withDeclaredInputOnly(tool: ConnectCliToolDefinition): ConnectCliToolDefinition {
    const declared = new Set<string>([
        ...Object.keys(tool.input ?? {}),
        ...Object.keys(getAimeatToolDefinition(tool.name)?.input ?? {}),
        // Handled by the wrapper above rather than by any handler.
        'ai_provenance', 'ai_provenance_id',
        // Chosen by the dispatcher, not forwarded as a field.
        'agent_name', 'response_format',
    ]);
    // Nothing to check against.
    if (declared.size <= 4) return tool;
    return {
        ...tool,
        handler: (ctx, input) => {
            const unknown = Object.keys(input ?? {}).filter(key => !declared.has(key));
            if (unknown.length) {
                const accepted = [...declared].filter(k => k !== 'ai_provenance' && k !== 'ai_provenance_id' && k !== 'response_format').sort();
                return Promise.resolve({ ok: false as const, error: {
                    code: 'UNKNOWN_PARAMETER',
                    message: `${tool.name} does not take ${unknown.map(u => `"${u}"`).join(', ')}. `
                        + `It takes: ${accepted.join(', ')}. `
                        + 'This is a refusal rather than a silent drop on purpose: a parameter that is ignored '
                        + 'while the call succeeds is how a caller loses data without ever being told.',
                    unknown_parameters: unknown,
                    accepted_parameters: accepted,
                } });
            }
            const invalid = catalogValueRefusal(tool.name, input ?? {});
            if (invalid) return Promise.resolve(invalid);
            return tool.handler(ctx, input);
        },
    };
}

/**
 * WHICH AGENT A BODY `agent_name` NAMES, for a caller that chooses the agent outside the input.
 *
 * The connector MCP documents `agent_name` as the agent that makes the call, and its tool wrapper
 * takes it out of the input to pick that agent (cli/connect/mcp/tools/dispatch-tools.ts). The two
 * other callers of this table pick the agent elsewhere: `POST /local/call/:tool` by `X-Aimeat-Agent`
 * or `?agent=`, `aimeat connect call` by `--agent`. withDeclaredInputOnly admits `agent_name` for
 * every tool, and the handlers ignore it, so a call that named a narrow agent in the body ran as the
 * primary agent with no error (secaudit 2026-12 p75, F-445ad4b39d). Those two callers ask this
 * function and use the answer to pick the agent, or refuse when it names another agent than their
 * own choice.
 *
 * Undefined when the input carries no `agent_name` string, and when the tool declares an
 * `agent_name` of its own (aimeat_offer_price_set: whose offer): then the field is the tool's input.
 */
export function routingAgentName(toolName: string, input: unknown): string | undefined {
    const tool = CONNECT_CLI_TOOLS.find(t => t.name === toolName);
    const ownsAgentName = 'agent_name' in (tool?.input ?? {}) || 'agent_name' in (getAimeatToolDefinition(toolName)?.input ?? {});
    if (ownsAgentName || !input || typeof input !== 'object' || Array.isArray(input)) return undefined;
    const named = (input as Record<string, unknown>).agent_name;
    return typeof named === 'string' && named.trim() ? named.trim() : undefined;
}

/**
 * CHECK THE VALUES OF THE GIVEN FIELDS AGAINST THE SCHEMA THE NODE MCP REGISTERS, not only the names.
 *
 * Both MCP surfaces register `zodShapeFor(name)`, so a value outside an enum, a number over its maximum
 * or a string of the wrong form is refused there before the tool runs. This dispatch checked names only,
 * so the same input ran here: `granularity: "weekly"` answered, `per_page: 150` was clamped by the route
 * (the developer's decision of 2026-12-15: the CLI refuses those values as MCP does). The check reads
 * the fields the caller gave: a field the catalog requires and the caller left out, and a CLI-only
 * spelling the catalog does not name (`body` for `content`), are the handler's to decide as before, so
 * no call that worked with valid values stops working. The handler gets the caller's input unchanged:
 * the parse decides only whether the call runs. A tool with no catalog entry runs as before.
 */
// process-local: a cache of the schemas built from the catalog; each process builds the same ones, nothing breaks.
const valueSchemas = new Map<string, z.ZodType | null>();

function catalogValueRefusal(name: string, input: Record<string, unknown>): ApiResponse | null {
    let schema = valueSchemas.get(name);
    if (schema === undefined) {
        schema = getAimeatToolDefinition(name) ? patchOf(z.object(zodShapeFor(name))) : null;
        valueSchemas.set(name, schema);
    }
    if (!schema) return null;
    const parsed = schema.safeParse(input);
    if (parsed.success) return null;
    // The codes the node's own validation names (models/validation-issues.ts: nul_byte, too_long, …), so
    // a client branches on the same code over the CLI as over the node MCP and REST.
    const issues = parsed.error.issues.map(issue => {
        const code = validationDetails([issue], input, DEFAULT_LOCALE)[0]?.code;
        return { field: issue.path.map(String).join('.') || '(input)', reason: issue.message, ...(code ? { code } : {}) };
    });
    // `issues` names each field, its reason and its code beside the message a person reads.
    const refusal = { ok: false as const, error: { code: 'INVALID_INPUT', message: `${name}: ${issues.map(i => `${i.field}: ${i.reason}${i.code ? ` (${i.code})` : ''}`).join('; ')}`, issues } };
    return refusal as ApiResponse;
}

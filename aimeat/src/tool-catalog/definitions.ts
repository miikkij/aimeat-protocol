/**
 * @file definitions.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Shared metadata catalog for AIMEAT tools. The catalog is transport-neutral:
 *   public MCP, local connector MCP, and shell CLI fallback can read the same names,
 *   descriptions, input metadata, and visibility flags while keeping their execution
 *   adapters separate.
 * @structure
 *   - AimeatToolDefinition -- transport-neutral tool contract metadata
 *   - CLI_FALLBACK_TOOL_DEFINITIONS -- first catalog slice used by `aimeat connect call`
 *   - getAimeatToolDefinition() -- lookup helper by tool name
 * @usage
 *   import { CLI_FALLBACK_TOOL_DEFINITIONS } from './definitions.js';
 * @version-history
 *   v1.x -- 2026-12-29 -- intakeFormTools: aimeat_intake_form_define (definitions/intake-forms.ts).
 *   v1.x -- 2026-12-29 -- accountRestoreTools: aimeat_admin_account_restore (definitions/account-restore.ts).
 *   v1.x -- 2026-12-29 -- hostedComputerTools: aimeat_admin_computers (definitions/hosted-computers.ts).
 *   v1.x -- 2026-12-27 -- accountStateTools: aimeat_admin_account_state, aimeat_admin_account_read_only (definitions/account-state.ts).
 *   v1.x -- 2026-12-27 -- accountLimitTools: aimeat_admin_account_limits, aimeat_admin_account_limits_set (definitions/account-limits.ts).
 *   v1.x -- 2026-12-27 -- moderation.ts: aimeat_admin_content, aimeat_admin_content_decide, aimeat_admin_moderator_set.
 *   v1.x -- 2026-12-26 -- extensionPermissionCatalogTools: aimeat_extension_permissions (definitions/extension-permissions.ts).
 *   v1.x -- 2026-12-24 -- reuseTools: aimeat_reuse (definitions/reuse.ts).
 *   v1.x -- 2026-12-24 -- aiPermissionTools: aimeat_ai_permission (definitions/ai-permission.ts).
 *   v1.x -- 2026-12-24 -- teamToolsTools: aimeat_team_tools (definitions/team-tools.ts).
 *   v1.x -- 2026-12-24 -- teamHandoverTools: aimeat_team_handover (definitions/team-handover.ts).
 *   v1.x -- 2026-12-24 -- teamUnitTools: aimeat_team_unit (definitions/team-unit.ts).
 *   v1.x -- 2026-12-24 -- teamWorkTools: aimeat_team_proposal and aimeat_team_start_message (definitions/team-work.ts).
 *   v1.x -- 2026-12-23 -- learnedRuleTools: aimeat_learned_rule (definitions/learned-rules.ts).
 *   v1.x -- 2026-12-23 -- matterTools: aimeat_matter (definitions/matters.ts).
 *   v1.x -- 2026-12-23 -- federationRequestTools: aimeat_admin_federation_request_decide (definitions/federation-requests.ts).
 *   v1.x -- 2026-12-23 -- workDisputeTools: aimeat_work_dispute (definitions/work-dispute.ts).
 *   v1.x -- 2026-12-17 -- usageWatchTools: aimeat_admin_usage_watch and aimeat_admin_usage_watch_decide (definitions/usage-watch.ts).
 *   v1.x -- 2026-12-15 -- organismDeleteTools: aimeat_organism_delete and aimeat_workspace_delete (definitions/organism-delete.ts).
 *   v1.x -- 2026-12-13 -- The tools a home node forwards to a member-account node take `node`
 *     (member-node.ts withMemberNodeField; federation phase 3).
 *   v1.x -- 2026-12-13 -- federationNetworkTools: aimeat_federation_network, the operator's networks of nodes
 *     (definitions/federation-network.ts).
 *   v1.x -- 2026-12-12 -- appFeedbackTools: the app feedback tools (definitions/app-feedback.ts).
 *   v1.x -- 2026-12-20 -- appMscRolesTools: an app's roles in Central services (definitions/app-msc-roles.ts).
 *   v1.x -- 2026-12-08 -- appOrganismTools: an organism's app (definitions/app-organism.ts).
 *   v1.x -- 2026-12-08 -- appTransferTools: moving an app to another owner, the erasure plan (definitions/app-transfer.ts).
 *   v1.x -- 2026-12-08 -- appSpaceTools: an app's own space (definitions/app-space.ts).
 *   v1.x -- 2026-12-05 -- organismGroupTools: an organism's groups (definitions/organism-groups.ts).
 *   v1.x -- 2026-12-05 -- definitions/finance.ts: aimeat_finance_invoice and aimeat_finance_report (bookkeeping from chat).
 *   v1.x -- 2026-12-04 -- cultivarTools: the Cultivar part registry (definitions/cultivar.ts).
 *   v1.x -- 2026-12-01 -- appDomainTools: an app on its own domain (definitions/app-domains.ts).
 *   v1.x -- 2026-12-16 -- publicationTools: aimeat_publication and aimeat_publication_follow (definitions/publication.ts, federation phase E).
 *   v1.x -- 2026-12-24 -- adminFederationTools (definitions/admin-federation.ts), out of discoveryWorkBoardsTools.
 *   v1.x -- 2026-12-16 -- ownNodeTools: aimeat_own_node (definitions/own-node.ts, federation phase C.1).
 *   v1.x -- 2026-12-14 -- networkAgreementTools: aimeat_network_agreement (definitions/network-agreement.ts).
 *   v1.x -- 2026-12-24 -- accountDeleteTools: aimeat_account_delete (definitions/account-delete.ts).
 *   v1.x -- 2026-12-14 -- accountMoveTools: aimeat_account_move (definitions/account-move.ts).
 *   v1.x -- 2026-11-26 -- ownerExportTools: aimeat_account_export (definitions/owner-export.ts).
 *   v1.x -- 2026-11-26 -- definitions/operator-services.ts: aimeat_admin_service_access.
 *   v1.x -- 2026-11-26 -- evalTools: aimeat_eval_set, _get and _run (definitions/evals.ts).
 *   v1.x -- 2026-11-19 -- CatalogTool is the union of the groups' entry types and CATALOG is typed by
 *     it: the inferred literal type of the whole list passed what a declaration file can hold (TS7056).
 *   v1.x -- 2026-11-19 -- definitions/calibrator.ts: aimeat_calibrator.
 *   v1.x -- 2026-11-19 -- definitions/living.ts: aimeat_living_author.
 *   v1.x -- 2026-11-19 -- definitions/site-template.ts: aimeat_site_template.
 *   v1.x -- 2026-11-19 -- definitions/broadcast-summary.ts: aimeat_dm_broadcast_summary.
 *   v1.x -- 2026-11-19 -- definitions/organism-approvals.ts: aimeat_organism_approval_request and
 *     aimeat_organism_approvals.
 *   v1.x -- 2026-11-19 -- definitions/moderation.ts: aimeat_admin_flags, aimeat_admin_flag_review,
 *     aimeat_flag_appeal, aimeat_appeals and aimeat_appeal_review.
 *   v1.x -- 2026-11-19 -- definitions/ecosystem-apps.ts: aimeat_ecosystem_app_list and _revoke.
 *   v1.x -- 2026-11-19 -- definitions/kyc.ts: aimeat_kyc_customer, aimeat_kyc_suspicion_mark and aimeat_kyc_settings.
 *   v1.x -- 2026-11-15 -- definitions/disputes.ts: aimeat_admin_disputes and aimeat_admin_dispute_rule.
 *   v1.x -- 2026-11-14 -- definitions/help.ts: aimeat_help_find, _ask, _inbox, _respond, _close,
 *     _profile_set, _report_data and _report_write (Ask someone who knows).
 *   v1.x -- 2026-11-14 -- definitions/teams.ts: aimeat_team_setup and aimeat_team_status.
 *   v1.x -- 2026-11-14 -- definitions/secret-shares.ts: aimeat_secret_share_create, _list, _get,
 *     _deposit, _pickup and _revoke.
 *   v1.x -- 2026-11-12 -- definitions/organism-join-requests.ts: aimeat_access_request,
 *     aimeat_organism_join_requests and aimeat_organism_join_request_review.
 *   v1.x -- 2026-11-11 -- definitions/organism-agents.ts: aimeat_organism_agent_attach and _detach.
 *   v1.x -- 2026-11-07 -- definitions/receivers.ts: aimeat_receiver and aimeat_admin_receivers.
 *   v1.x -- 2026-11-07 -- definitions/csm.ts: aimeat_csm, the account's data descriptions (CSM) in one tool.
 *   v1.x -- 2026-12-24 -- definitions/node-backup.ts: aimeat_admin_backup.
 *   v1.x -- 2026-11-05 -- definitions/key-reencrypt.ts: aimeat_admin_key_reencrypt (codebase analysis
 *     2026-11-03, decision 4a of 2026-11-05).
 *   v1.x -- 2026-11-02 -- definitions/connection-files.ts: aimeat_files_browse, _get and _write (SharePoint and OneDrive).
 *   v1.x -- 2026-11-01 -- definitions/build-with-you.ts: aimeat_build_request_submit, _status and aimeat_trail_list.
 *   v1.x -- 2026-11-01 -- definitions/dataspace.ts: aimeat_dataspace (plan doc-mvwxcas3dom3, D8.3).
 *   v1.x -- 2026-11-01 -- definitions/datapackage-sell.ts: aimeat_datapackage_sell (plan doc-mvwxcas3dom3, D5.1).
 *   v1.x -- 2026-11-01 -- definitions/party.ts: aimeat_party (plan doc-mvwxcas3dom3, D2, D3.4).
 *   v1.x -- 2026-11-01 -- definitions/dataproduct.ts: aimeat_dataproduct (plan doc-mvwxcas3dom3, D9).
 *   v1.x -- 2026-12-21 -- definitions/admin-app-errors.ts: aimeat_admin_app_errors, every app of the node with page errors.
 *   v1.x -- 2026-12-19 -- definitions/event-targets.ts: the node's event targets and the operator alerts (five tools).
 *   v1.x -- 2026-10-29 -- definitions/file-store.ts: where stored files keep their bytes (eight tools).
 *   v1.x -- 2026-10-29 -- definitions/operator-config.ts: the two operator propose-then-confirm tools, moved out of capabilities-groups-skills.ts, in the same place in the order.
 *   v1.x -- 2026-10-26 -- definitions/dm-reactions.ts: aimeat_dm_react (a mark on one message).
 *   v1.x -- 2026-10-25 -- definitions/internet-opening.ts: an app opened to the internet on a closed node (six tools).
 *   v1.x -- 2026-10-25 -- definitions/goals.ts: aimeat_goal_get, _set, _work and _answer (agent goals).
 *   v1.x -- 2026-10-24 -- definitions/compliance-agreements.ts: aimeat_compliance_agreement (plan doc-mvmr4i2wdk0p).
 *   v1.x -- 2026-10-20 -- definitions/content.ts: aimeat_content_facts, _inspect, _scan, _classes and _settings
 *     (wish-sis-ll-n-purku-luokittelu-ja-owl).
 *   v1.x -- 2026-10-21 -- definitions/secret-addresses.ts: aimeat_secret_host_set, aimeat_secret_approval_withdraw.
 *   v1.x -- 2026-10-18 -- definitions/publish-requests.ts: aimeat_publish_requests (plan doc-mvcn6c7e4e5q, V4.3).
 *   v1.x -- 2026-10-18 -- definitions/account-rights.ts: adult status, subscriptions, provenance embed (Comicland v3).
 *   v1.x -- 2026-10-21 -- definitions/dm-groups.ts: the six aimeat_dm_group_* tools (group chat).
 *   v1.x -- 2026-12-05 -- definitions/privacy-proof.ts: aimeat_privacy_proof (NextGen 2026-12 feature 2).
 *   v1.x -- 2026-10-17 -- definitions/exposure.ts: aimeat_exposure_report (plan doc-mvcn6c7e4e5q, V6.3).
 *   v1.x -- 2026-10-09 -- definitions/docsign.ts: aimeat_docsign_validate, _lookup, _request_create,
 *     _requests, _request_get, _sign and _cancel (document signing and signature validation).
 *   v1.x -- 2026-10-08 -- definitions/visibility.ts: aimeat_visibility_report and aimeat_visibility_settings_set.
 *   v1.x -- 2026-10-05 -- CatalogTool: the entries with their literal types, for zodShapeFor()
 *     (secaudit 2026-10, M3).
 *   v1.x -- 2026-09-29 -- definitions/classification.ts: aimeat_classification (TARGET-082 V2).
 *   v1.x -- 2026-09-29 -- definitions/refinery.ts: aimeat_refinery_classes, _run and _status (wish aimeat-refinery).
 *   v1.x -- 2026-09-28 -- definitions/install-sets.ts: aimeat_admin_install_set (install packages, phase 4).
 *   v1.x -- 2026-09-28 -- definitions/ai-models.ts: aimeat_ai_policy_set (System 2 plan, V2).
 *   v1.x -- 2026-09-27 -- definitions/app-manage.ts: aimeat_app_manage replaces the app-visitors and
 *     app-ui slices and six app tools of organisms-workspaces-apps.ts.
 *   2026-09-24 -- definitions/themes.ts: aimeat_theme_list, aimeat_theme_get and aimeat_theme_save.
 *   2026-09-23 -- definitions/ui-library.ts: aimeat_ui_component_list and aimeat_ui_component_get.
 *   v1.x -- 2026-08-28 -- definitions/crew.ts: the five aimeat_crew_* tools (read, validate, try,
 *     draft, publish a JSON crew definition on one of the caller's agents).
 *   v1.x -- 2026-07-13 -- aimeat_cortex_install description states the CREATE-ONLY contract:
 *     re-installing an existing name fails (PROCESSING_FAILED on the ZIP path); updates go through
 *     PUT /v1/cortex/{name} (idempotent redeploy) or delete + reinstall. Found in TARGET-032.
 *   v1.x -- 2026-07-02 -- aimeat_workspace_write / aimeat_memory_write / aimeat_organism_update
 *     descriptions teach the aimeat-memory LIVE data fence (embed a memory key in document markdown;
 *     current value renders fresh on every open) alongside the existing mermaid guidance.
 *   v1.0.0 -- 2026-05-28 -- Add initial shared catalog for connector CLI fallback
 *   v1.1.0 -- 2026-05-28 -- Add app, extension, and cortex lifecycle tools to CLI fallback catalog
 *   v1.2.0 -- 2026-05-28 -- Add core memory, work, wallet, board, storage, and admin CLI fallback tools
 *   v1.3.0 -- 2026-05-28 -- Allow unknown payload field metadata
 *   v1.4.0 -- 2026-05-28 -- Add remaining shared public/connector MCP tools except server-only admin mint
 *   v1.5.0 -- 2026-05-28 -- Add memory tags and owner-scope listing metadata
 *   v1.6.0 -- 2026-05-30 -- MCP audit Phase 1: add supportsResponseFormat + conciseFields metadata,
 *     add aimeat_admin_mint entry (catalog now complete vs all registered tools). Catalog is the
 *     canonical source of tool descriptions read by both MCP surfaces via shape.ts:descriptionFor().
 *   v1.7.0 -- 2026-05-30 -- MCP audit Phase 1 (F6): enrich terse tool descriptions to "new teammate" level.
 *   v1.8.0 -- 2026-05-30 -- F10 drift reconciliation: align catalog input metadata with reconciled
 *     server/connector schemas (organism, knowledge, groups, catalogue, apps, capabilities, boards,
 *     flags, memory, tasks, work, message, handbook, extensions, cortex, storage, instances).
 *   v1.9.0 -- 2026-07-11 -- aimeat_storage_upload description: embed images via the response embed_url /
 *     embed_markdown (owner-addressed /v1/pub), never a hand-written /v1/storage path.
 */

export type { ToolCallerType, ToolVisibility, ToolInputField, AimeatToolDefinition } from './definitions/types.js';

import type { AimeatToolDefinition } from './definitions/types.js';
import { agentMessagingTools } from './definitions/agent-messaging.js';
import { crewTools } from './definitions/crew.js';
import { companyTools } from './definitions/companies.js';
import { schedulesTasksMemoryTools } from './definitions/schedules-tasks-memory.js';
import { aiJobTools } from './definitions/ai-jobs.js';
import { decideTools } from './definitions/decide.js';
import { voiceTools } from './definitions/ai-voice.js';
import { aiModelTools } from './definitions/ai-models.js';
import { discoveryWorkBoardsTools } from './definitions/discovery-work-boards.js';
import { adminFederationTools } from './definitions/admin-federation.js';
import { adminAppErrorsTools } from './definitions/admin-app-errors.js';
import { federationRequestTools } from './definitions/federation-requests.js';
import { capabilitiesGroupsSkillsTools } from './definitions/capabilities-groups-skills.js';
import { operatorConfigTools } from './definitions/operator-config.js';
import { organismsWorkspacesAppsTools } from './definitions/organisms-workspaces-apps.js';
import { appManageTools } from './definitions/app-manage.js';
import { extensionsCortexTools } from './definitions/extensions-cortex.js';
import { packagesTools } from './definitions/packages.js';
import { commerceTools } from './definitions/commerce.js';
import { exchangeTools } from './definitions/exchange.js';
import { complianceTools } from './definitions/compliance.js';
import { installSetTools } from './definitions/install-sets.js';
import { dataMapTools } from './definitions/data-map.js';
import { appFeedbackTools } from './definitions/app-feedback.js';
import { classificationTools } from './definitions/classification.js';
import { surfaceLayoutTools } from './definitions/surface-layout.js';
import { designbookTools } from './definitions/designbook.js';
import { uiLibraryTools } from './definitions/ui-library.js';
import { themeTools } from './definitions/themes.js';
import { connectionTools } from './definitions/connections.js';
import { connectionFileTools } from './definitions/connection-files.js';
import { refineryTools } from './definitions/refinery.js';
import { contentTools } from './definitions/content.js';
import { mcpProxyTools } from './definitions/mcp-proxy.js';
import { visibilityTools } from './definitions/visibility.js';
import { docsignTools } from './definitions/docsign.js';
import { complianceAgreementTools } from './definitions/compliance-agreements.js';
import { goalTools } from './definitions/goals.js';
import { exposureTools } from './definitions/exposure.js';
import { privacyProofTools } from './definitions/privacy-proof.js';
import { internetOpeningTools } from './definitions/internet-opening.js';
import { intakeFormTools } from './definitions/intake-forms.js';
import { appDomainTools } from './definitions/app-domains.js';
import { appSpaceTools } from './definitions/app-space.js';
import { appTransferTools } from './definitions/app-transfer.js';
import { appOrganismTools } from './definitions/app-organism.js';
import { appMscRolesTools } from './definitions/app-msc-roles.js';
import { fileStoreTools } from './definitions/file-store.js';
import { eventTargetTools } from './definitions/event-targets.js';
import { dmGroupTools } from './definitions/dm-groups.js';
import { dmReactionTools } from './definitions/dm-reactions.js';
import { organismAgentTools } from './definitions/organism-agents.js';
import { teamTools } from './definitions/teams.js';
import { teamWorkTools } from './definitions/team-work.js';
import { teamUnitTools } from './definitions/team-unit.js';
import { teamHandoverTools } from './definitions/team-handover.js';
import { teamToolsTools } from './definitions/team-tools.js';
import { aiPermissionTools } from './definitions/ai-permission.js';
import { organismJoinRequestTools } from './definitions/organism-join-requests.js';
import { ecosystemAppTools } from './definitions/ecosystem-apps.js';
import { moderationTools } from './definitions/moderation.js';
import { accountLimitTools } from './definitions/account-limits.js';
import { accountStateTools } from './definitions/account-state.js';
import { hostedComputerTools } from './definitions/hosted-computers.js';
import { accountRestoreTools } from './definitions/account-restore.js';
import { usageWatchTools } from './definitions/usage-watch.js';
import { organismApprovalTools } from './definitions/organism-approvals.js';
import { organismGroupTools } from './definitions/organism-groups.js';
import { organismDeleteTools } from './definitions/organism-delete.js';
import { broadcastSummaryTools } from './definitions/broadcast-summary.js';
import { siteTemplateTools } from './definitions/site-template.js';
import { livingTools } from './definitions/living.js';
import { calibratorTools } from './definitions/calibrator.js';
import { publishRequestTools } from './definitions/publish-requests.js';
import { aiStandingTools } from './definitions/ai-standing.js';
import { organismAppsTools } from './definitions/organism-apps.js';
import { accountRightsTools } from './definitions/account-rights.js';
import { secretAddressTools } from './definitions/secret-addresses.js';
import { secretShareTools } from './definitions/secret-shares.js';
import { extensionPermissionCatalogTools } from './definitions/extension-permissions.js';
import { helpTools } from './definitions/help.js';
import { matterTools } from './definitions/matters.js';
import { learnedRuleTools } from './definitions/learned-rules.js';
import { dataProductTools } from './definitions/dataproduct.js';
import { reuseTools } from './definitions/reuse.js';
import { partyTools } from './definitions/party.js';
import { receiverTools } from './definitions/receivers.js';
import { mandateTools } from './definitions/mandate.js';
import { buildWithYouTools } from './definitions/build-with-you.js';
import { evalTools } from './definitions/evals.js';
import { cultivarTools } from './definitions/cultivar.js';
import { ownerExportTools } from './definitions/owner-export.js';
import { accountMoveTools } from './definitions/account-move.js';
import { accountDeleteTools } from './definitions/account-delete.js';
import { networkAgreementTools } from './definitions/network-agreement.js';
import { ownNodeTools } from './definitions/own-node.js';
import { publicationTools } from './definitions/publication.js';
import { dataspaceTools } from './definitions/dataspace.js';
import { datapackageSellTools } from './definitions/datapackage-sell.js';
import { keyReencryptTools } from './definitions/key-reencrypt.js';
import { nodeBackupTools } from './definitions/node-backup.js';
import { disputeTools } from './definitions/disputes.js';
import { workDisputeTools } from './definitions/work-dispute.js';
import { csmTools } from './definitions/csm.js';
import { kycTools } from './definitions/kyc.js';
import { financeTools } from './definitions/finance.js';
import { operatorServiceTools } from './definitions/operator-services.js';
import { federationNetworkTools } from './definitions/federation-network.js';
import { withMemberNodeField } from './member-node.js';

// Typed by CatalogTool below, a union that names each group: inferred, the whole array's literal
// type grew past what the compiler writes into a declaration file (TS7056, 2026-11-19).
const CATALOG: CatalogTool[] = [
    ...agentMessagingTools,
    ...crewTools,
    ...schedulesTasksMemoryTools,
    ...aiJobTools,
    ...decideTools,
    ...voiceTools,
    ...aiModelTools,
    ...discoveryWorkBoardsTools,
    ...adminFederationTools,
    ...adminAppErrorsTools,
    ...federationRequestTools,
    ...capabilitiesGroupsSkillsTools,
    ...operatorConfigTools,
    ...organismsWorkspacesAppsTools,
    ...appManageTools,
    // Extensions, the per-app IAM door and the cortex packs. They used to sit inside the slice
    // above and moved out when that file passed the line ceiling. One entry changes relative
    // position as a result — the operator-only aimeat_admin_mint, which used to come after them and
    // now comes before. The catalog is read as a set by every consumer that matters (the parity
    // audits compare names, the surfaces filter by visibility), so the order is a listing detail.
    ...extensionsCortexTools,
    ...packagesTools,
    ...commerceTools,
    ...companyTools,
    ...exchangeTools,
    ...complianceTools,
    ...installSetTools,
    ...dataMapTools,
    ...appFeedbackTools,
    ...classificationTools,
    ...surfaceLayoutTools,
    ...designbookTools,
    ...uiLibraryTools,
    ...themeTools,
    ...connectionTools,
    ...connectionFileTools,
    ...refineryTools,
    ...contentTools,
    ...mcpProxyTools,
    ...visibilityTools,
    ...docsignTools,
    ...complianceAgreementTools,
    ...goalTools,
    ...exposureTools,
    ...privacyProofTools,
    ...internetOpeningTools,
    ...intakeFormTools,
    ...appDomainTools,
    ...appSpaceTools,
    ...appTransferTools,
    ...appOrganismTools,
    ...appMscRolesTools,
    ...fileStoreTools,
    ...eventTargetTools,
    ...dmGroupTools,
    ...dmReactionTools,
    ...organismAgentTools,
    ...teamTools,
    ...teamWorkTools,
    ...teamUnitTools,
    ...teamHandoverTools,
    ...teamToolsTools,
    ...aiPermissionTools,
    ...organismJoinRequestTools,
    ...organismApprovalTools,
    ...organismGroupTools,
    ...organismDeleteTools,
    ...publishRequestTools,
    ...aiStandingTools,
    ...organismAppsTools,
    ...accountRightsTools,
    ...secretAddressTools,
    ...secretShareTools,
    ...extensionPermissionCatalogTools,
    ...helpTools,
    ...matterTools,
    ...learnedRuleTools,
    ...dataProductTools,
    ...reuseTools,
    ...partyTools,
    ...receiverTools,
    ...mandateTools,
    ...buildWithYouTools,
    ...evalTools,
    ...cultivarTools,
    ...ownerExportTools,
    ...accountMoveTools,
    ...accountDeleteTools,
    ...networkAgreementTools,
    ...ownNodeTools,
    ...publicationTools,
    ...datapackageSellTools,
    ...dataspaceTools,
    ...keyReencryptTools,
    ...nodeBackupTools,
    ...disputeTools,
    ...workDisputeTools,
    ...csmTools,
    ...ecosystemAppTools,
    ...moderationTools,
    ...accountLimitTools,
    ...accountStateTools,
    ...hostedComputerTools,
    ...accountRestoreTools,
    ...usageWatchTools,
    ...broadcastSummaryTools,
    ...siteTemplateTools,
    ...livingTools,
    ...calibratorTools,
    ...kycTools,
    ...operatorServiceTools,
    ...financeTools,
    ...federationNetworkTools,
];

// A tool the home node forwards to a member-account node takes `node` (member-node.ts), added here
// so every surface reads one schema.
export const CLI_FALLBACK_TOOL_DEFINITIONS: AimeatToolDefinition[] = CATALOG.map(withMemberNodeField);

/**
 * Every catalog entry with its literal type, for a group file declared `as const satisfies`: what
 * zodShapeFor() (zod-shape.ts) reads to type a tool's handler arguments from its catalog entry.
 */
export type CatalogTool =
    | (typeof agentMessagingTools)[number] | (typeof crewTools)[number] | (typeof schedulesTasksMemoryTools)[number]
    | (typeof aiJobTools)[number] | (typeof decideTools)[number] | (typeof voiceTools)[number]
    | (typeof aiModelTools)[number] | (typeof discoveryWorkBoardsTools)[number] | (typeof adminFederationTools)[number] | (typeof adminAppErrorsTools)[number] | (typeof federationRequestTools)[number] | (typeof capabilitiesGroupsSkillsTools)[number]
    | (typeof operatorConfigTools)[number] | (typeof organismsWorkspacesAppsTools)[number] | (typeof appManageTools)[number]
    | (typeof extensionsCortexTools)[number] | (typeof packagesTools)[number] | (typeof commerceTools)[number]
    | (typeof companyTools)[number] | (typeof exchangeTools)[number] | (typeof complianceTools)[number]
    | (typeof installSetTools)[number] | (typeof dataMapTools)[number] | (typeof appFeedbackTools)[number] | (typeof classificationTools)[number]
    | (typeof surfaceLayoutTools)[number] | (typeof designbookTools)[number] | (typeof uiLibraryTools)[number]
    | (typeof themeTools)[number] | (typeof connectionTools)[number] | (typeof connectionFileTools)[number]
    | (typeof refineryTools)[number] | (typeof contentTools)[number] | (typeof mcpProxyTools)[number]
    | (typeof visibilityTools)[number] | (typeof docsignTools)[number] | (typeof complianceAgreementTools)[number]
    | (typeof goalTools)[number] | (typeof exposureTools)[number] | (typeof internetOpeningTools)[number]
    | (typeof intakeFormTools)[number] | (typeof privacyProofTools)[number]
    | (typeof appDomainTools)[number] | (typeof appSpaceTools)[number] | (typeof appTransferTools)[number] | (typeof appOrganismTools)[number] | (typeof appMscRolesTools)[number]
    | (typeof fileStoreTools)[number] | (typeof eventTargetTools)[number] | (typeof dmGroupTools)[number] | (typeof dmReactionTools)[number]
    | (typeof organismAgentTools)[number] | (typeof teamTools)[number] | (typeof teamWorkTools)[number] | (typeof teamUnitTools)[number] | (typeof teamHandoverTools)[number] | (typeof teamToolsTools)[number] | (typeof aiPermissionTools)[number] | (typeof organismJoinRequestTools)[number]
    | (typeof organismApprovalTools)[number] | (typeof organismGroupTools)[number] | (typeof organismDeleteTools)[number] | (typeof publishRequestTools)[number] | (typeof accountRightsTools)[number]
    | (typeof aiStandingTools)[number] | (typeof organismAppsTools)[number] | (typeof extensionPermissionCatalogTools)[number]
    | (typeof secretAddressTools)[number] | (typeof secretShareTools)[number] | (typeof helpTools)[number] | (typeof matterTools)[number] | (typeof learnedRuleTools)[number]
    | (typeof dataProductTools)[number] | (typeof reuseTools)[number] | (typeof partyTools)[number] | (typeof receiverTools)[number] | (typeof mandateTools)[number]
    | (typeof buildWithYouTools)[number] | (typeof evalTools)[number] | (typeof ownerExportTools)[number] | (typeof accountMoveTools)[number] | (typeof accountDeleteTools)[number] | (typeof networkAgreementTools)[number] | (typeof ownNodeTools)[number] | (typeof publicationTools)[number] | (typeof datapackageSellTools)[number] | (typeof dataspaceTools)[number]
    | (typeof keyReencryptTools)[number] | (typeof nodeBackupTools)[number] | (typeof disputeTools)[number] | (typeof workDisputeTools)[number] | (typeof csmTools)[number]
    | (typeof ecosystemAppTools)[number] | (typeof moderationTools)[number] | (typeof accountLimitTools)[number] | (typeof accountStateTools)[number] | (typeof hostedComputerTools)[number] | (typeof accountRestoreTools)[number] | (typeof usageWatchTools)[number] | (typeof broadcastSummaryTools)[number]
    | (typeof siteTemplateTools)[number] | (typeof livingTools)[number] | (typeof calibratorTools)[number]
    | (typeof kycTools)[number] | (typeof operatorServiceTools)[number] | (typeof cultivarTools)[number]
    | (typeof financeTools)[number] | (typeof federationNetworkTools)[number];

const definitionByName = new Map(CLI_FALLBACK_TOOL_DEFINITIONS.map(definition => [definition.name, definition]));

export function getAimeatToolDefinition(name: string): AimeatToolDefinition | undefined {
    return definitionByName.get(name);
}

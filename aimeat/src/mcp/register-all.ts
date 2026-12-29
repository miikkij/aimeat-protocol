/**
 * @file src/mcp/register-all.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Every tool group the node's MCP server registers, in one call.
 *
 *   WHY IT IS ITS OWN FILE. This list lived inline in index.ts, and the schema audit
 *   (scripts/audit-mcp-schemas.ts) kept a SECOND copy of it by hand so it could register against a
 *   fake server and read the input shapes back. The two drifted, the way two copies of a list
 *   always do: by 2026-09-03 index.ts called 52 groups and the audit loaded 26. The audit did not
 *   go quiet about it — it printed twenty-seven families as "not server-registered" and ended with
 *   "v2 surfaces HAVE ISSUES" while exiting green, because those were tracked as known. That is the
 *   worse failure: the instrument had a blind spot AND a plausible reason for the noise it made, so
 *   a real parameter drift in any of those families would have printed as one more line in a list
 *   nobody could read.
 *
 *   One list, called by both. The audit cannot fall behind the server any more, because there is
 *   nothing for it to fall behind.
 *
 *   The deps object rather than ten positional arguments: the emitters are passed IN rather than
 *   imported, which keeps this file free of a cycle back to index.ts and lets the audit hand in
 *   no-ops.
 * @structure ServerToolDeps · registerAllServerTools(mcp, deps)
 * @usage
 *   registerAllServerTools(mcp, { storage, config, agentGaii: () => gaii, ... });
 * @version-history
 *   2026-12-29 — registerIntakeFormTools: aimeat_intake_form_define, a public intake form (mcp/intake-forms.ts).
 *   2026-12-29 — registerAccountRestoreTool: one account's content from a backup (mcp/account-restore.ts; consumer accounts phase 7).
 *   2026-12-29 — registerHostedComputerTools: the computers the operator runs for the accounts (mcp/hosted-computers.ts; consumer accounts phase 9).
 *   2026-12-27 — registerAccountStateTools: the state of one account (mcp/account-state.ts; consumer accounts phase 7).
 *   2026-12-27 — registerAccountLimitTools: the limits of one account (mcp/account-limits.ts; consumer accounts phase 6).
 *   2026-12-26 — registerPackageInstallRequestTools takes the peers (coherence review of portion 73, C2).
 *   2026-12-26 — registerExtensionPermissionTools (aimeat_extension_permissions, mcp/extension-permissions.ts).
 *   2026-12-25 — registerConnectionWaitingTools (aimeat_connection_waiting; security review, decisions of
 *     portions 53 and 54).
 *   2026-12-25 — registerConnectionTools gets the caller, so a stored attachment names who writes it
 *     (security review portion 54).
 *   2026-12-25 — registerSecretTools gets the caller (security review, items E2.1 and E2.2).
 *   2026-12-24 — registerAiPermissionTool (aimeat_ai_permission, mcp/ai-permission.ts).
 *   2026-12-24 — registerTeamToolsTool (aimeat_team_tools, mcp/team-tools.ts).
 *   2026-12-24 — registerTeamHandoverTool (aimeat_team_handover, mcp/team-handover.ts).
 *   2026-12-24 — registerTeamUnitTool (aimeat_team_unit, mcp/team-unit.ts).
 *   2026-12-24 — registerTeamWorkTools (aimeat_team_proposal and aimeat_team_start_message, mcp/team-work.ts).
 *   2026-12-22 — registerAiProviderTools gets the caller, so an app reads no name of the owner's agents
 *     (security review portion 31).
 *   2026-12-23 — registerLearnedRuleTool (aimeat_learned_rule: a correction as a rule for every AI, mcp/learned-rules.ts).
 *   2026-12-23 — registerMatterTool (aimeat_matter: one thing two people settle together, mcp/matters.ts).
 *   2026-12-23 — registerWorkDisputeTool (aimeat_work_dispute, mcp/work-dispute.ts).
 *   2026-12-22 — registerAppTemplateProposalTools takes the session's caller, for the room in a full bin.
 *   2026-12-17 — registerInvokeTool gets the caller's account name, so a tool run with aimeat_invoke reads the caller's own things.
 *   2026-12-16 — registerAgentV2MessagingTools gets credentialIssuedAt, so a delivery target set over
 *     MCP records the request token's issue time (security review portion 19).
 *   2026-12-16 — registerExchangeRunTools takes the session's caller, whose roles go with a metered app-tool call.
 *   2026-12-15 — registerOrganismDeleteTools: deleting an organism or a workspace (two tools, mcp/organism-delete.ts).
 *   2026-12-12 — registerAppFeedbackTools: the app feedback tools (mcp/app-feedback.ts).
 *   2026-12-20 — registerAppMscRolesTools: an app's roles in Central services (one tool, mcp/app-msc-roles.ts).
 *   2026-12-08 — registerAppOrganismTools: an organism's app (one tool, mcp/app-organism.ts).
 *   2026-12-08 — registerAppTransferTools: moving an app, the erasure plan (two tools, mcp/app-transfer.ts).
 *   2026-12-08 — registerAppSpaceTools: an app's own space (seven tools, mcp/app-space.ts).
 *   2026-12-05 — registerOrganismGroupTools: an organism's groups (three tools, mcp/organism-groups.ts).
 *   2026-12-04 — registerCultivarTools: the Cultivar part registry (seven tools, mcp/cultivar.ts).
 *   2026-12-01 — registerAppDomainTools: an app on its own domain (seven tools, mcp/app-domains.ts).
 *   2026-12-16 — registerPublicationTools: aimeat_publication and aimeat_publication_follow (mcp/publication.ts, federation phase E).
 *   2026-12-16 — registerOwnNodeTools: aimeat_own_node (mcp/own-node.ts, federation phase C.1).
 *   2026-12-14 — registerNetworkAgreementTools: aimeat_network_agreement (mcp/network-agreement.ts, federation phase 4, 4.4).
 *   2026-12-24 — registerAccountDeleteTools: aimeat_account_delete (mcp/account-delete.ts).
 *   2026-12-14 — registerAccountMoveTools: aimeat_account_move (mcp/account-move.ts, federation phase 4).
 *   2026-11-26 — registerOwnerExportTools: aimeat_account_export (mcp/owner-export.ts).
 *   2026-11-26 — registerEvalTools: aimeat_eval_set, _get and _run (mcp/evals.ts).
 *   2026-11-19 — registerCalibratorTools (aimeat_calibrator: the Prompt Calibrator, mcp/calibrator.ts).
 *   2026-11-19 — registerLivingTools (aimeat_living_author: a living document template, mcp/living.ts).
 *   2026-11-19 — registerSiteTemplateTools (aimeat_site_template: the front page per language, mcp/site-template.ts).
 *   2026-11-19 — registerOrganismApprovalTools (an organism's approval requests, mcp/organism-approvals.ts).
 *   2026-11-19 — registerModerationReviewTools (the moderation review: flags and appeals, mcp/flags.ts).
 *   2026-11-19 — registerEcosystemAppTools (aimeat_ecosystem_app_list and _revoke, mcp/ecosystem-apps.ts).
 *   2026-12-05 — registerFinanceTools (aimeat_finance_invoice and aimeat_finance_report: bookkeeping from chat, mcp/finance.ts;
 *     aimeat_finance_voucher since 2026-12-23).
 *   2026-11-19 — registerKycTools (aimeat_kyc_customer, _suspicion_mark, _settings: customer due diligence, mcp/kyc.ts).
 *   2026-11-28 — registerAppManageTool receives the app a role-'app' bearer names, so a rollback through an app's grant names that app (secaudit2026nov26).
 *   2026-11-14 — registerHelpTools (aimeat_help_*: Ask someone who knows, mcp/help.ts).
 *   2026-11-14 — registerSecretShareTools (aimeat_secret_share_*: secret shares and requests, mcp/secret-shares.ts).
 *   2026-11-13 — registerAgentOnboardingTools, registerAgentCapabilityTools and registerAgentMessageTools receive the session's caller
 *     (structure programme 2026-11, unit 2b).
 *   2026-11-07 — registerCsmTool (aimeat_csm: the account's data descriptions, mcp/csm.ts).
 *   2026-11-02 — registerConnectionFileTools (aimeat_files_browse, aimeat_files_get, aimeat_files_write).
 *   2026-10-31 — registerAiGenRulesTools (aimeat_ai_gen_rules, aimeat_ai_gen_rules_set).
 *   2026-10-27 — registerAppsTools receives the app a role-'app' bearer names, so a publish through an app's grant names that app (secaudit2026oct26).
 *   2026-10-25 — registerSecretHostAskTools: aimeat_secret_host_ask (secaudit2026oct22).
 *   2026-12-19 — registerEventTargetTools: the node's event targets and the operator alerts (five tools).
 *   2026-10-29 — registerFileStoreTools: where stored files keep their bytes, the node's store and a person's own (eight tools).
 *   2026-10-25 — registerInternetOpeningTools: an app opened to the internet on a closed node (six tools).
 *   2026-10-22 — registerDecideTools takes the session's caller, so a decision run reads and shows only what the session may read (secaudit 2026-10, v83, v84).
 *   2026-10-21 — registerAiImageTool takes the session's caller, for the publish gate on a public picture.
 *   2026-10-21 — ServerToolDeps.stateless reaches the chat surface's finder, which answers a
 *     2026-07-28 request without promising a list change it cannot keep.
 *   2026-10-21 — registerContentTools (aimeat_content_facts, _inspect, _correct, _scan, _classes,
 *     _settings; wish-sis-ll-n-purku-luokittelu-ja-owl).
 *   2026-10-20 — Imports the MCP SDK v2 packages (@modelcontextprotocol/server, /node, /client) in place of @modelcontextprotocol/sdk, through the official codemod (SDK v2 migration step 4b).
 *   2026-10-18 — registerSkillsTools and registerCortexTools receive the session's caller: the publish
 *     gate asks about it (plan doc-mvcn6c7e4e5q, V4).
 *   2026-10-18 — registerCompanyTools and registerPortfolioTools receive the session caller, for the publish gate (V4).
 *   2026-10-18 — registerPublishRequestTools: aimeat_publish_requests (plan doc-mvcn6c7e4e5q, V4.3).
 *   2026-11-02 — registerHomeFeedTools: aimeat_home_feed (what the person's home lists as having happened).
 *   2026-10-31 — registerOverviewTools: aimeat_overview (the account's overview).
 *   2026-10-18 — registerAccountRightsTools: aimeat_adult_status, aimeat_subscription_list,
 *     aimeat_subscription_cancel, aimeat_provenance_embed (Comicland v3 A-3, A-5, A-8).
 *   2026-11-01 — registerBuildWithYouTools: aimeat_build_request_submit, _status and aimeat_trail_list ("Rakennamme kanssasi").
 *   2026-10-25 — registerGoalTools: aimeat_goal_get, _set, _work and _answer (agent goals, session cc-jouni-goals).
 *   2026-10-24 — registerComplianceAgreementTools: aimeat_compliance_agreement (plan doc-mvmr4i2wdk0p).
 *   2026-10-26 — registerDmReactionTools: aimeat_dm_react (a mark on one message).
 *   2026-10-21 — registerDmGroupTools: the six aimeat_dm_group_* tools (group chat).
 *   2026-10-17 — registerExposureTools: aimeat_exposure_report (plan doc-mvcn6c7e4e5q, V6.3).
 *   2026-10-16 — registerExtensionsTools receives getToken: aimeat_extension_invoke gives an action's
 *     ctx.buy the session's bearer, as POST /v1/ext/:extName/:actionId does (QA audit D2-05).
 *   2026-10-16 — registerAppsTools receives the session caller, for aimeat_app_get's visibility rule (QA audit W15).
 *   2026-10-09 — registerDocsignTools: aimeat_docsign_validate, _lookup, _request_create, _requests,
 *     _request_get, _sign and _cancel.
 *   2026-10-08 — registerAgentMessageTools receives the session's scopes: declaring how a message was
 *     made needs provenance:write there too (aiprov D5).
 *   2026-10-08 — registerVisibilityTools: aimeat_visibility_report and aimeat_visibility_settings_set.
 *   2026-10-05 — The caller is the session's CallerContext (services/caller-context.ts) instead of an object built here (secaudit 2026-10, C9). The tool groups that built a caller of their own receive `caller` as their last argument; it is built per call, because the session's scopes are the current request's.
 *   v1.20.3 — 2026-10-05 — registerCompanyTools receives the session's scopes: declaring how a company
 *     description was made needs provenance:write there too.
 *   v1.20.2 — 2026-10-05 — registerAppManageTool no longer receives getToken: the member, plan,
 *     audit-keeping, builder and spec actions moved to services the routes call; aimeat_app_manage
 *     calls the service in place of the route over loopback HTTP (secaudit 2026-10, M6).
 *   v1.20.1 — 2026-10-05 — registerContactTools receives the session's scopes in place of its bearer:
 *     the contact tools call the services, not the routes over loopback (secaudit 2026-10, M6).
 *   v1.20.0 — 2026-10-05 — registerOrganismsTools and registerDmMessageTools receive the session's scopes: the roster check and the node-wide broadcast ask isOperatorCaller, so the operator's agent holding operator:admin passes as on REST (secaudit 2026-10, C2).
 *   v1.19.0 — 2026-10-02 — aimeat_tools_find on the `chat` surface (mcp/tool-loader.ts).
 *   v1.18.0 — 2026-10-02 — registerWorkspaceTools receives the session's scopes: removing rows needs
 *     organism:write beside memory:purge, as the REST route asks.
 *   v1.17.0 — 2026-10-02 — registerAgentTaskTools receives the session's scopes, which decide whether
 *     the session may ask a task to start on its own.
 *   v1.16.0 — 2026-10-01 — registerAppManageTool receives getToken: its member actions call the
 *     member routes over loopback with the session's own bearer.
 *   v1.15.0 — 2026-09-29 — registerAiJobTools receives the session's scopes, recorded on a started job
 *     so the job reads its inputs as the agent (TARGET-082 V4).
 *   v1.14.0 — 2026-09-29 — registerRefineryTools (aimeat_refinery_classes, _run, _status).
 *   v1.13.0 — 2026-09-28 — registerAdminInstallSetTools (aimeat_admin_install_set).
 *   v1.12.0 — 2026-09-28 — registerAiCapabilityTools (aimeat_ai_capabilities, aimeat_ai_models,
 *     aimeat_ai_transcribe, aimeat_ai_embed).
 *   v1.11.0 — 2026-09-28 — registerAiProviderTools (aimeat_ai_providers, aimeat_ai_provider_test,
 *     aimeat_ai_routing_set).
 *   v1.10.0 — 2026-09-28 — registerAiPolicyTools (aimeat_ai_policy_set).
 *   v1.9.0 — 2026-09-27 — registerAppManageTool (aimeat_app_manage, with the session's scopes) replaces
 *     the screenshot, marks, visitors, legal and ui registrations.
 *   v1.8.0 — 2026-09-25 — registerPackageInstallRequestTools: an agent of the owner lists, approves
 *     or declines package install requests from a chat, with the session's scopes.
 *   v1.7.0 — 2026-09-24 — The boards, skills, cortex, page-layout and theme groups receive the
 *     session's scopes: each asks the operator question of the agent (security audit A8-1).
 *   v1.6.0 — 2026-09-24 — registerContactTools receives the session's bearer: the email lookup asks
 *     the REST door with it, so the door's owner gate and limiter decide (security audit A5-2).
 *   v1.5.0 — 2026-09-24 — registerSeoTools receives the session's scopes: its operator tools, like the
 *     MCP proxy's registry pair, ask the operator:admin word at call time (security audit A8-1).
 *   v1.4.3 — 2026-09-24 — The MCP proxy, capability and app-tool groups take the session's scopes, which
 *     their remote-tool calls hand to the chokepoint instead of it assuming mcp:use.
 *   v1.4.2 — 2026-09-24 — registerPackageTools gets the session's scopes: a memory component answers
 *     for the words the memory door asks.
 *   v1.4.1 — 2026-09-24 — registerWorkflowTools gets the session's scopes: a step answers for the word
 *     its own door asks.
 *   v1.4.0 — 2026-09-24 — registerThemeTools: the node's themes, read and made from a chat.
 *   v1.3.0 — 2026-09-23 — registerUiLibraryTools: the component catalogue of the node's own interface.
 *   v1.2.0 — 2026-09-13 — registerDmOrganizeTools: archiving and the list rules on the chat path.
 *   v1.1.0 — 2026-09-06 — registerSecretTools: the owner's secrets vault on the chat path.
 *   v1.0.0 — 2026-09-03 — Extracted from index.ts so the schema audit registers what the server
 *     registers instead of a hand-kept copy that had drifted to half.
 */
import type { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { PeerInfo } from '../services/federation.js';
import { registerCoreTools } from './core.js';
import { registerComplianceTools } from './compliance.js';
import { registerDataMapTools } from './data-map.js';
import { registerAppFeedbackTools } from './app-feedback.js';
import { registerClassificationTools } from './classification.js';
import { registerBoardsTools } from './boards.js';
import { registerOrganismsTools } from './organisms.js';
import { registerWorkspaceTools } from './workspaces.js';
import { registerKnowledgeTools } from './knowledge.js';
import { registerAppdevPitfallTools } from './appdev-pitfalls.js';
import { registerAppdevResearchTools } from './appdev-research.js';
import { registerAppTemplateProposalTools } from './app-template-proposals.js';
import { registerAppdevProofTools } from './appdev-proofs.js';
import { registerSkillsTools } from './skills.js';
import { registerOperatorConfigTools } from './operator-config.js';
import { registerExtensionsTools } from './extensions.js';
import { registerCatalogueTools } from './catalogue.js';
import { registerMemoryExtendedTools } from './memory-extended.js';
import { registerWalletExtendedTools } from './wallet-extended.js';
import { registerConsentTools } from './consent.js';
import { registerCommerceTools } from './commerce.js';
import { registerExchangeTools } from './exchange.js';
import { registerExchangeRunTools } from './exchange-run.js';
import { registerChatInstancesTools } from './chat-instances.js';
import { registerFlagsTools, registerModerationReviewTools } from './flags.js';
import { registerAccountLimitTools } from './account-limits.js';
import { registerAccountStateTools } from './account-state.js';
import { registerHostedComputerTools } from './hosted-computers.js';
import { registerAccountRestoreTool } from './account-restore.js';
import { registerPromptsTools } from './prompts.js';
import { registerCapabilitiesTools } from './capabilities.js';
import { registerCortexTools } from './cortex.js';
import { registerSeoTools } from './seo.js';
import { registerVisibilityTools } from './visibility.js';
import { registerExposureTools } from './exposure.js';
import { registerPrivacyProofTools } from './privacy-proof.js';
import { registerInternetOpeningTools } from './internet-opening.js';
import { registerIntakeFormTools } from './intake-forms.js';
import { registerAppDomainTools } from './app-domains.js';
import { registerAppSpaceTools } from './app-space.js';
import { registerAppTransferTools } from './app-transfer.js';
import { registerAppOrganismTools } from './app-organism.js';
import { registerAppMscRolesTools } from './app-msc-roles.js';
import { registerFileStoreTools } from './file-store.js';
import { registerEventTargetTools } from './event-targets.js';
import { registerDmGroupTools } from './dm-groups.js';
import { registerDmReactionTools } from './dm-reactions.js';
import { registerPublishRequestTools } from './publish-requests.js';
import { registerAiStandingTools } from './ai-standing.js';
import { registerOrganismAppsTools } from './organism-apps.js';
import { registerSecretHostAskTools } from './secret-host-ask.js';
import { registerExtensionPermissionTools } from './extension-permissions.js';
import { registerAccountRightsTools } from './account-rights.js';
import { registerOverviewTools } from './overview.js';
import { registerHomeFeedTools } from './home-feed.js';
import { registerAppManageTool } from './app-manage.js';
import { registerAppsTools } from './apps.js';
import { registerAppDraftEditTools } from './apps-draft-edit.js';
import { registerAiImageTool } from './ai-image.js';
import { registerSharingGroupTools } from './sharing-groups.js';
import { registerAgentTaskTools } from './agent-tasks.js';
import { registerAgentScheduleTools } from './agent-schedules.js';
import { registerWorkflowTools } from './workflows.js';
import { registerAiJobTools } from './ai-jobs.js';
import { registerDecideTools } from './decide.js';
import { registerAiVoiceTools } from './ai-voice.js';
import { registerAiPolicyTools } from './ai-policy.js';
import { registerAiGenRulesTools } from './ai-gen-rules.js';
import { registerAiProviderTools } from './ai-providers.js';
import { registerAiCapabilityTools } from './ai-capabilities.js';
import { registerAgentCapabilityTools } from './agent-capabilities.js';
import { registerAgentMessageTools } from './agent-messages.js';
import { registerAgentV2MessagingTools } from './agent-v2-messaging.js';
import { registerAgentV2TaskTools } from './agent-v2-tasks.js';
import { registerDmMessageTools } from './dm-messages.js';
import { registerDmOrganizeTools } from './dm-organize.js';
import { registerNotifyTools } from './notify.js';
import { registerContactTools } from './contacts.js';
import { registerCompanyTools } from './companies.js';
import { registerPackageTools } from './packages.js';
import { registerPackageInstallRequestTools } from './package-install-requests.js';
import { registerAdminInstallSetTools } from './admin-install-sets.js';
import { registerPortfolioTools } from './portfolio.js';
import { registerSurfaceLayoutTools } from './surface-layout.js';
import { registerDesignbookTools } from './designbook.js';
import { registerUiLibraryTools } from './ui-library.js';
import { registerThemeTools } from './themes.js';
import { registerAgentOnboardingTools } from './agent-onboarding.js';
import { registerAgentTelemetryTools } from './agent-telemetry.js';
import { registerAgentManagementTools } from './agent-management.js';
import { registerInvokeTool } from './invoke.js';
import { registerToolLoader } from './tool-loader.js';
import { registerAgentCrewTools } from './agent-crew.js';
import { registerConnectionTools } from './connections.js';
import { registerConnectionFileTools } from './connection-files.js';
import { registerConnectionWaitingTools } from './connections-waiting.js';
import { registerRefineryTools } from './refinery.js';
import { registerContentTools } from './content.js';
import { registerDocsignTools } from './docsign.js';
import { registerComplianceAgreementTools } from './compliance-agreements.js';
import { registerKycTools } from './kyc.js';
import { registerFinanceTools } from './finance.js';
import { registerGoalTools } from './goals.js';
import { registerBuildWithYouTools } from './build-with-you.js';
import { registerEvalTools } from './evals.js';
import { registerCultivarTools } from './cultivar.js';
import { registerOwnerExportTools } from './owner-export.js';
import { registerAccountMoveTools } from './account-move.js';
import { registerAccountDeleteTools } from './account-delete.js';
import { registerNetworkAgreementTools } from './network-agreement.js';
import { registerOwnNodeTools } from './own-node.js';
import { registerPublicationTools } from './publication.js';
import { registerMcpProxyTools } from './mcp-proxy.js';
import { registerAccessTools } from './access.js';
import { registerEcosystemAppTools } from './ecosystem-apps.js';
import { registerOrganismApprovalTools } from './organism-approvals.js';
import { registerOrganismGroupTools } from './organism-groups.js';
import { registerOrganismDeleteTools } from './organism-delete.js';
import { registerSiteTemplateTools } from './site-template.js';
import { registerLivingTools } from './living.js';
import { registerCalibratorTools } from './calibrator.js';
import { registerSecretTools } from './secrets.js';
import { registerSecretShareTools } from './secret-shares.js';
import { registerHelpTools } from './help.js';
import { registerMatterTool } from './matters.js';
import { registerLearnedRuleTool } from './learned-rules.js';
import { registerTeamWorkTools } from './team-work.js';
import { registerTeamUnitTool } from './team-unit.js';
import { registerTeamHandoverTool } from './team-handover.js';
import { registerTeamToolsTool } from './team-tools.js';
import { registerAiPermissionTool } from './ai-permission.js';
import { registerCsmTool } from './csm.js';
import { registerWorkDisputeTool } from './work-dispute.js';
import type { SurfaceRole } from '../tool-catalog/surfaces.js';
import { agentSessionCaller, type CallerContext } from '../services/caller-context.js';
import { publishingAppOfVerifiedToken } from '../services/app/published-by-app.js';

/** What every tool group needs. The two emitters are passed in so this file has no cycle home. */
export interface ServerToolDeps {
    storage: Storage;
    config: AimeatConfig;
    /** The connected agent, read late: a session resolves it after the handshake. */
    agentGaii: () => string;
    /** The owner behind that agent, '' when the road does not know one. */
    owner: () => string;
    /** The scopes this session was granted — the gate that decides which of these actually land. */
    scopes: string[];
    peers: Map<string, PeerInfo>;
    /** The session's live bearer, for the tools that re-present it to the node's own routes. */
    getToken: () => string | undefined;
    /** This request's token issue time (mcp/request-authority.ts issuedAt), which a delivery target records. */
    credentialIssuedAt?: () => { iat?: number; iatMs?: number };
    emitResourceUpdated: (agentGaii: string, uri: string) => void;
    emitResourceListChanged: (agentGaii: string) => void;
    /** The v2 surface this session is on, 'all' on /v1/mcp. The handbook tool answers by it. */
    role?: SurfaceRole | 'all';
    /** A 2026-07-28 request: the server lives for one request, so nothing a tool switches on lasts. */
    stateless?: boolean;
}

/**
 * Register every tool group on `mcp`.
 *
 * The caller decides what is actually offered: index.ts patches `mcp.tool`/`mcp.registerTool` with
 * the scope-and-surface gate BEFORE calling this, so a group registering a tool the agent may not
 * have is filtered at the door rather than here. That is why the order below carries no meaning
 * beyond readability, and why a new group is one line.
 */
export function registerAllServerTools(mcp: McpServer, deps: ServerToolDeps): void {
    const { storage, config, agentGaii, owner, scopes, peers, getToken } = deps;
    const { emitResourceUpdated, emitResourceListChanged } = deps;
    // The session's caller, defined once (secaudit 2026-10, C9): the agent, its owner's account, the
    // session's scopes, and the answers on them. Read late, because the handshake names the agent.
    // Built on every call and never kept for the session: `scopes` reads the CURRENT request's
    // scopes (mcp/request-authority.ts), which a token refresh can narrow, and operator() keeps its
    // answer for the life of the object, so a session-long object would keep the first request's
    // scopes and the first operator answer after either changed.
    const caller = (): CallerContext => agentSessionCaller(agentGaii(), owner(), scopes, config.nodeId, storage);

    registerCoreTools(mcp, storage, config, agentGaii, emitResourceUpdated, emitResourceListChanged, scopes, peers, caller);
    registerBoardsTools(mcp, storage, config, agentGaii, emitResourceUpdated, emitResourceListChanged, scopes, caller);
    registerOrganismsTools(mcp, storage, config, agentGaii, emitResourceUpdated, emitResourceListChanged, scopes, caller);
    registerOrganismApprovalTools(mcp, storage, config, caller);
    registerOrganismGroupTools(mcp, storage, config, caller);
    registerOrganismDeleteTools(mcp, storage, config, caller);
    registerWorkspaceTools(mcp, storage, config, agentGaii, emitResourceUpdated, emitResourceListChanged, scopes, caller);
    registerConnectionTools(mcp, storage, config, agentGaii, scopes, caller);
    registerConnectionFileTools(mcp, storage, config, agentGaii, scopes, caller);
    registerConnectionWaitingTools(mcp, storage, config, caller);
    registerRefineryTools(mcp, storage, config, agentGaii, scopes, caller);
    registerContentTools(mcp, storage, config, caller);
    registerDocsignTools(mcp, storage, config, caller);
    registerComplianceAgreementTools(mcp, storage, config, caller);
    registerKycTools(mcp, storage, config, caller);
    registerFinanceTools(mcp, storage, config, caller);
    registerGoalTools(mcp, storage, config, caller);
    registerBuildWithYouTools(mcp, storage, config, caller);
    registerEvalTools(mcp, storage, config, caller);
    registerCultivarTools(mcp, storage, config, caller);
    registerOwnerExportTools(mcp, storage, config, caller);
    registerAccountMoveTools(mcp, storage, config, peers, caller);
    registerAccountDeleteTools(mcp, storage, config, caller);
    registerNetworkAgreementTools(mcp, storage, config, peers, caller);
    registerOwnNodeTools(mcp, storage, config, peers, caller);
    registerPublicationTools(mcp, storage, config, caller);
    registerMcpProxyTools(mcp, storage, config, agentGaii, scopes);
    registerKnowledgeTools(mcp, storage, config, agentGaii, emitResourceUpdated, emitResourceListChanged, scopes, caller);
    registerAppdevPitfallTools(mcp, storage, config, agentGaii, emitResourceUpdated, scopes, caller);
    registerAppdevResearchTools(mcp, storage, config, agentGaii, caller);
    registerAppTemplateProposalTools(mcp, storage, config, agentGaii, caller);
    registerAppdevProofTools(mcp, storage, config, agentGaii, scopes, caller);
    registerSkillsTools(mcp, storage, config, agentGaii, emitResourceUpdated, emitResourceListChanged, scopes, caller);
    registerOperatorConfigTools(mcp, storage, config, agentGaii, emitResourceUpdated, emitResourceListChanged, scopes, caller);
    registerComplianceTools(mcp, storage, config, agentGaii, emitResourceUpdated, emitResourceListChanged, scopes, caller);
    registerDataMapTools(mcp, storage, config, agentGaii, () => scopes, caller);
    registerAppFeedbackTools(mcp, storage, config, caller);
    registerClassificationTools(mcp, storage, config, agentGaii, scopes, caller);
    registerExtensionsTools(mcp, storage, config, agentGaii, emitResourceUpdated, emitResourceListChanged, scopes, caller, getToken);
    registerCatalogueTools(mcp, storage, config, agentGaii, emitResourceUpdated, emitResourceListChanged);
    registerMemoryExtendedTools(mcp, storage, config, agentGaii, emitResourceUpdated, emitResourceListChanged, caller);
    registerWalletExtendedTools(mcp, storage, config, agentGaii, emitResourceUpdated, emitResourceListChanged);
    registerConsentTools(mcp, storage, config, agentGaii, emitResourceUpdated, emitResourceListChanged, scopes, caller);
    registerAccessTools(mcp, storage, config, agentGaii);
    registerEcosystemAppTools(mcp, storage, config, caller);
    registerSecretTools(mcp, storage, config, agentGaii, caller);
    registerSecretShareTools(mcp, storage, config, caller);
    registerHelpTools(mcp, storage, config, caller);
    registerMatterTool(mcp, storage, config, caller);
    registerLearnedRuleTool(mcp, storage, config, caller);
    registerTeamWorkTools(mcp, storage, config, caller);
    registerTeamUnitTool(mcp, storage, config, caller);
    registerTeamHandoverTool(mcp, storage, config, caller);
    registerTeamToolsTool(mcp, storage, config, caller);
    registerAiPermissionTool(mcp, storage, config, caller);
    registerCommerceTools(mcp, storage, config, agentGaii, emitResourceUpdated, emitResourceListChanged, scopes, caller);
    registerExchangeTools(mcp, storage, config, agentGaii);
    registerExchangeRunTools(mcp, storage, config, agentGaii, getToken, scopes, caller);
    registerChatInstancesTools(mcp, storage, config, agentGaii, emitResourceUpdated, emitResourceListChanged, caller);
    registerFlagsTools(mcp, storage, config, agentGaii, emitResourceUpdated, emitResourceListChanged);
    registerModerationReviewTools(mcp, storage, config, caller);
    registerAccountLimitTools(mcp, storage, config, caller);
    registerAccountStateTools(mcp, storage, config, caller);
    registerHostedComputerTools(mcp, storage, config, caller);
    registerAccountRestoreTool(mcp, storage, config, caller);
    registerSiteTemplateTools(mcp, storage, config, caller);
    registerLivingTools(mcp, storage, config, caller);
    registerCalibratorTools(mcp, storage, config, caller);
    registerPromptsTools(mcp, storage, config, agentGaii, emitResourceUpdated, emitResourceListChanged, deps.role ?? 'all', caller);
    registerCapabilitiesTools(mcp, storage, config, agentGaii, emitResourceUpdated, emitResourceListChanged, getToken, scopes, caller);
    // The second primitive, beside aimeat_discover: run what you found. Needs the session's
    // raw bearer, because the call is dispatched as the caller through the node's own routes.
    registerInvokeTool(mcp, config, getToken, agentGaii, () => caller().owner);
    // The chat surface's way to the tools it registers switched off (mcp/tool-loader.ts). Only there:
    // on every other surface everything registered is already on.
    if (deps.role === 'chat') registerToolLoader(mcp, { stateless: deps.stateless === true });
    registerCortexTools(mcp, storage, config, agentGaii, emitResourceUpdated, emitResourceListChanged, scopes, caller);
    registerAppsTools(mcp, storage, config, agentGaii, emitResourceUpdated, emitResourceListChanged, caller,
        () => publishingAppOfVerifiedToken(getToken()));
    registerAppDraftEditTools(mcp, storage, config, agentGaii);
    registerSeoTools(mcp, storage, config, agentGaii, scopes);
    registerVisibilityTools(mcp, storage, config, caller);
    registerExposureTools(mcp, storage, config, caller);
    registerPrivacyProofTools(mcp, storage, config, caller);
    registerInternetOpeningTools(mcp, storage, config, caller);
    registerIntakeFormTools(mcp, storage, config, caller);
    registerAppDomainTools(mcp, storage, config, caller);
    registerAppSpaceTools(mcp, storage, config, caller);
    registerAppTransferTools(mcp, storage, config, caller);
    registerAppOrganismTools(mcp, storage, config, caller);
    registerAppMscRolesTools(mcp, storage, config, caller);
    registerFileStoreTools(mcp, storage, config, caller);
    registerEventTargetTools(mcp, storage, config, caller);
    registerPublishRequestTools(mcp, storage, config, caller);
    registerAiStandingTools(mcp, storage, config, caller);
    registerOrganismAppsTools(mcp, storage, config, caller);
    registerSecretHostAskTools(mcp, storage, config, caller);
    registerExtensionPermissionTools(mcp, storage, config, caller);
    registerAccountRightsTools(mcp, storage, config, caller);
    registerOverviewTools(mcp, storage, config, caller);
    registerHomeFeedTools(mcp, storage, config, caller);
    // One tool for the settings and reads of an app, each action checked against its own permission word.
    registerAppManageTool(mcp, storage, config, agentGaii, scopes, caller, () => publishingAppOfVerifiedToken(getToken()));
    registerCsmTool(mcp, config, storage, caller);
    registerWorkDisputeTool(mcp, config, storage, caller);
    registerAiImageTool(mcp, storage, config, agentGaii, caller);
    registerSharingGroupTools(mcp, storage, config, agentGaii, emitResourceUpdated, emitResourceListChanged, scopes, caller);
    registerAgentTaskTools(mcp, storage, config, agentGaii, emitResourceUpdated, emitResourceListChanged, scopes, caller);
    registerAgentScheduleTools(mcp, storage, config, agentGaii, emitResourceUpdated, emitResourceListChanged, scopes, caller);
    registerWorkflowTools(mcp, storage, config, agentGaii, scopes, caller);
    registerAiJobTools(mcp, storage, config, agentGaii, scopes, caller);
    registerDecideTools(mcp, storage, config, agentGaii, caller);
    registerAiVoiceTools(mcp, storage, config, agentGaii);
    registerAiPolicyTools(mcp, storage, config, agentGaii);
    registerAiGenRulesTools(mcp, storage, config, agentGaii);
    registerAiProviderTools(mcp, storage, config, agentGaii, caller);
    registerAiCapabilityTools(mcp, storage, config, agentGaii);
    registerAgentCapabilityTools(mcp, storage, config, agentGaii, emitResourceUpdated, emitResourceListChanged, caller);
    registerAgentMessageTools(mcp, storage, config, agentGaii, emitResourceUpdated, emitResourceListChanged, scopes, caller);
    // The v2 turn, beside the dashboard thread above it and the federated DM below. A session
    // here authenticates against an agent record, so the ops see the session caller with the agent role.
    registerAgentV2MessagingTools(mcp, storage, config, agentGaii, owner, caller, deps.credentialIssuedAt);
    // The v2 task handle, beside the dashboard work item registered above. Both stay.
    registerAgentV2TaskTools(mcp, storage, config, agentGaii, owner, caller);
    registerDmMessageTools(mcp, storage, config, agentGaii, peers, scopes, caller);
    registerDmGroupTools(mcp, storage, config, peers, caller);
    registerDmReactionTools(mcp, storage, config, peers, caller);
    registerDmOrganizeTools(mcp, storage, config, agentGaii);
    registerNotifyTools(mcp, storage, config, agentGaii, caller);
    registerContactTools(mcp, storage, config, agentGaii, scopes, caller);
    registerCompanyTools(mcp, storage, config, agentGaii, scopes, caller);
    // peers: pulling a package from another node reads that node's address and key from the peer
    // record, never from the caller's arguments.
    registerPackageTools(mcp, storage, config, agentGaii, peers, scopes, caller);
    // The requests an install that lacked the words became, answered from a chat.
    registerPackageInstallRequestTools(mcp, storage, config, agentGaii, scopes, caller, peers);
    // The operator sets up this node from an install set: owner, packages, organisms, users, agents.
    registerAdminInstallSetTools(mcp, storage, config, peers, agentGaii, scopes);
    registerPortfolioTools(mcp, storage, config, agentGaii, caller);
    registerSurfaceLayoutTools(mcp, storage, config, agentGaii, scopes, caller);
    registerDesignbookTools(mcp, storage, config, agentGaii, caller);
    registerUiLibraryTools(mcp, storage, config);
    registerThemeTools(mcp, storage, config, agentGaii, scopes, caller);
    registerAgentTelemetryTools(mcp, storage, config, agentGaii, emitResourceUpdated, emitResourceListChanged, caller);
    registerAgentOnboardingTools(mcp, storage, config, agentGaii, emitResourceUpdated, emitResourceListChanged, caller);
    registerAgentManagementTools(mcp, storage, config, agentGaii, emitResourceUpdated, emitResourceListChanged, scopes, caller);
    registerAgentCrewTools(mcp, storage, config, agentGaii, scopes);
}

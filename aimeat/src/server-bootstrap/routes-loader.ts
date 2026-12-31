/**
 * @file src/server-bootstrap/routes-loader.ts
 * @description Central route mounting for the AIMEAT server: imports every domain router and wires
 *   them (with shared middleware and injected services — federation, directory, tunnels, realtime,
 *   scheduler, workflow engine) onto the Express app during bootstrap.
 *
 * @structure
 *   - router imports: pulls in all src/routes/* routers
 *   - mountRoutes(): async entrypoint that registers routers + middleware in the correct order
 *
 * @version-history
 *   2026-12-29 — releasesRouter: the version other installed AIMEATs ask for.
 *   2026-12-27 — The addresses of a switched feature are listed in switched-routes.ts.
 *   2026-12-26 — A switched feature is mounted with flagged.mountSwitch(), which reads the switch on every
 *     request (flagged-mount.ts; security review portion U8).
 *   2026-12-25 — knownGates (middleware/known-gates.ts) on the addresses that name an organism or an
 *     agent, before the routers (consumer accounts phase 1, row 7).
 *   2026-12-26 — extensionPermissionsRouter: what extensions may use of a person's data.
 *   2026-12-26 — The mirror guard runs before every router (security review portion 77, F-11690c49f8).
 *   2026-12-23 — siteRouter takes no config provenance (services/config/apply.ts finds it; security review portion 50, C2).
 *   2026-12-23 — adminComplianceMailRouter (routes/admin/compliance-mail.ts): the compliance report by email.
 *   2026-12-24 — The help, shared matter, learned rule and handover routers moved to
 *     routes-loader-people.ts in their order (a pure move, max-file-lines).
 *   2026-12-23 — learnedRulesRouter: learned rules (routes/learned-rules/learned-rules.ts).
 *   2026-12-23 — mattersRouter: shared matters (routes/matters/matters.ts).
 *   2026-12-20 — The four routers addressed by an app's stable id (space, transfer, organism and the new
 *     msc-roles) moved to routes-loader-app-id.ts in their order (a pure move, max-file-lines).
 *   2026-12-17 — adminUsageWatchRouter: the usage watch's operator endpoints (wish-k-yt-n-valvonta-demonodella-hy-kk-v-n-ja-haitallisen-k-yt-n-).
 *   2026-12-14 — The app.use('/v1/memory', workspaceAccessMiddleware) mount is removed: a path mount
 *     carries no `:key`, so it called next() on every request. The memory routes that take an
 *     organism key run the check on their own route (routes/memory/key.ts, patch.ts) (R12).
 *   2026-12-14 — identityRouter (routes/identity/index.ts) mounts personIdentityRouter and personMoveRouter (a home move; federation phase 4).
 *   2026-12-14 — personIdentityRouter (routes/identity/person-identity.ts): a person's persistent identifier and its log (federation phase 4).
 *   2026-12-13 — agentHelloTestRouter (routes/agents/hello-test.ts): the capability test of the introduction and the capability map.
 *   2026-12-13 — agentIdentitiesRouter (routes/agents/identities.ts): an agent's identities in other systems, beside the capabilities routes.
 *   2026-12-12 — commerceWebhooksRouter takes the peers: a refunded place purchase is revoked at the repository.
 *   2026-12-11 — packageCatalogueRouter takes the peers: the catalogue names the nodes that sell a package on sale.
 *   2026-12-08 — appOrganismRouter (routes/apps/organism.ts): an organism's app, beside the transfer routes.
 *   2026-12-08 — appTransferRouter (routes/apps/transfer.ts): moving an app to another owner, beside the app space.
 *   2026-12-08 — appSpaceRouter (routes/apps/app-space.ts): an app's own space, before the /v1/apps/:owner/:filename routers.
 *   2026-12-06 — financeQuotesRouter, docsignLinkRouter and companyVerificationRouter are imported from
 *     their domain folders (routes/finance/, routes/docsign/, routes/company/).
 *   2026-12-05 — handoverRouter (routes/handover/handover.ts): a leaving person's handover to a team.
 *   2026-12-04 — packageDistributionRouter (/v1/package-distribution/groups…) mounts with packages.
 *   2026-12-03 — packageCatalogueRouter (GET /v1/packages/catalogue, GET /v1/package-catalogue) mounts with packages, before packagesRouter.
 *   2026-12-02 — appComplianceRouter (routes/apps/compliance.ts): what the law still asks of an owner's apps.
 *   2026-12-02 — shellRouter (routes/shell/shell.ts): GET /v1/shell, the shell's reads in one answer.
 *   2026-12-01 — appDomainsRouter (routes/apps/app-domains.ts): an app on its own domain, the operators' list and the certificate task.
 *   2026-12-04 — cultivarRouter (routes/cultivar/cultivar.ts): the registry of parts harvested from settled apps.
 *   2026-12-01 — appProductsRouter (routes/apps/products.ts): the products an app sells once, their purchase without an account and the sale check.
 *   2026-11-27 — appMembershipRouter (routes/apps/membership.ts): an app membership's price and its purchase without an account.
 *   2026-11-26 — operatorServicesRouter (routes/agents/operator-services.ts): the operator services setting's routes.
 *   2026-11-26 — evalsRouter (routes/evals/evals.ts): stored eval sets for crews, skills and library packs.
 *   2026-11-21 — The eight routers behind a feature flag (calibrator, portfolio, extensions, cortex,
 *     packages with instances, templates, connector tunnel, personal nodes) mount through
 *     flaggedMounts(): switched off, their paths answer 503 FEATURE_DISABLED naming the setting,
 *     not 404 (retires docs/pitfalls.md §79). The site sync route keeps its 404 (test/api-full.ts).
 *   2026-12-03 — did.json lists the node's ML-DSA-65 key as `#key-pq-1` beside the Ed25519 key.
 *   2026-11-20 — appRefPathMiddleware before the routers: an app named without `.html` in a
 *     `/v1/apps/<owner>/<name>` path reaches the app's routes.
 *   2026-11-20 — valueRouter mounted: GET /v1/organisms/:id/value, the organism's value report.
 *   2026-11-19 — The SiteService built here is registered as the node's one (registerNodeSiteService),
 *     which the MCP tool aimeat_site_template uses.
 *   2026-11-19 — /.well-known/did.json is registered at mount time and waits for the node key; it
 *     was registered after the key loaded, behind the 404 fallthrough, and answered 404 everywhere.
 *   2026-11-19 — securityTxtRouter mounted: /.well-known/security.txt (RFC 9116).
 *   2026-11-19 — kycRouter: customer due diligence (services/kyc/).
 *   2026-11-14 — helpRouter and helpAdminRouter mounted (Ask someone who knows).
 *   2026-11-14 — teamsRouter mounted beside the organisms (team setup and status).
 *   2026-11-14 — secretSharesRouter mounted beside the vault (secret shares and requests).
 *   2026-11-04 — createEmailService gets storage, so mail retries go through the stored outbox (codebase analysis 2026-11-03, HA 1.5).
 *   2026-11-01 — buildWithYouRouter (routes/build-with-you.ts): "Rakennamme kanssasi", the place's trail and the operator's relay.
 *   2026-11-01 — The data package and OData mounts moved to routes-loader-data.ts, which mounts the data product routes beside them (plan doc-mvwxcas3dom3, D9).
 *   2026-10-29 — fileStoreRouter (routes/file-store.ts): where stored files keep their bytes, the node's and a person's own.
 *   2026-10-25 — internetOpeningRouter (routes/internet-opening.ts): one app opened to the internet on a closed node.
 *   2026-10-25 — goalsRouter: agent goals (session cc-jouni-goals).
 *   2026-10-24 — complianceAgreementsRouter: data processing agreements, their signing and notices (plan doc-mvmr4i2wdk0p).
 *   2026-10-23 — complianceDocsRouter: the records of processing and the documents beside them (plan doc-mvlftkh9zmc9).
 *   2026-10-18 — registerAudienceSettle(): a label that rises lowers content over its audience cap
 *     (plan doc-mvdipuyqraas, L3.4).
 *   2026-10-18 — The money rails' registration moved to server-bootstrap/commerce-rails.ts (pure
 *     extraction, past 800 lines), with the hosted card page handler and the `subscription` kind.
 *   2026-10-17 — exposureRouter (routes/exposure.ts): GET /v1/exposure/mine and GET /v1/admin/exposure.
 *   2026-10-16 — pageHostRouter (routes/page-host.ts), the page frame of HTML pages, ahead of the subdomain router.
 *   2026-10-15 — The extended-features guard is requireExtendedFeatures (middleware/extended-features-gate.ts),
 *     which answers with the shared error() envelope (feature-list audit #186).
 *   v1.22.1 — 2026-10-13 — test.money registers whenever AIMEAT_TEST_MONEY_HANDLER is on, on any node
 *     (ruling decision-testiraha-toimii-julkisella-nodella-kun-operaattori-kytkee-s).
 *   v1.22.0 — 2026-10-02 — The `package` sellable kind (services/packages/sale/package-sale-checkout.ts).
 *   v1.21.1 — 2026-09-30 — robotsHeader() moved to server.ts, ahead of the static files.
 *   v1.21.0 — 2026-09-29 — Mounts refineryRouter (/v1/refinery/classes, /v1/refinery/runs). The
 *     connections, refinery and mcp-servers mounts moved to routes-loader-outbound.ts in their order (a pure move, max-file-lines).
 *   v1.20.0 — 2026-09-28 — Mounts aiProvidersRouter (/v1/ai/providers, /v1/ai/routing), System 2 plan V3.
 *     The four System 2 AI mounts moved to routes-loader-ai.ts in their order (a pure move, max-file-lines).
 *   v1.19.0 — 2026-09-28 — Mounts aiPolicyRouter (/v1/ai/policy, /v1/ai/recommended), System 2 plan V2.
 *   v1.18.0 — 2026-09-23 — Mounts uiComponentsRouter (/v1/ui/components, public, read-only; storage since 09-24).
 *   v1.17.1 — 2026-09-16 — stripePaymentHandler(config): the handler opens the sealed Stripe key.
 *   v1.17.0 — 2026-09-16 — Mounts mcpServersRouter (/v1/mcp-servers: the remote MCP servers this
 *     node connects OUT to). To make room, pure extraction of the node robots.txt handler to
 *     robots-mount.ts — the file was at 800 of 800, where no router could be added at all. Same
 *     handler, same call site, still after the subdomain router.
 *   v1.16.0 — 2026-09-13 — Mounts messagesOrganizeRouter: the owner's archive, rules and sections for
 *     the Messages list (GET/PUT /v1/messages/organize, POST /v1/messages/organize/archive).
 *   v1.15.0 — 2026-09-12 — Mounts the realtime router whether or not realtime is enabled, so the
 *     refusal at the top of its ten routes is what a caller gets (503 FEATURE_DISABLED) instead of
 *     a 404 from the fallthrough. The manager returned to the WebSocket upgrade handler is still
 *     null when the feature is off, so a disabled node opens no socket. The decision moved to
 *     realtime-mount.ts by pure extraction: it no longer fits under the 800-line ceiling here.
 *   v1.14.0 — 2026-09-12 — Mounts statsMiddleware, written 2026-07 and never wired to anything.
 *   v1.13.0 — 2026-09-08 — Mounts the admin CORS router (GET /v1/admin/cors/overview).
 *   v1.12.0 — 2026-09-06 — Mounts the secrets router (/v1/secrets: the owner's credential vault).
 *   v1.11.0 — 2026-09-03 — Mounts the dependencies router (GET /v1/dependencies).
 *   v1.10.0 — 2026-08-27 — Mount connectInstallRouter (GET /v1/connect/mcp.json — the downloadable
 *     MCP config file, so a client can be attached without walking its settings menu). To make room
 *     for it: pure extraction of the process-level buffers and listeners to process-buffers.ts.
 *     None of it mounted a route, and the file was at 799 of 800 lines, where no router could be
 *     added at all. Same calls, same order, still ahead of route mounting.
 *   v1.9.0 — 2026-08-22 — Pure extraction of the background-job startup to background-jobs.ts.
 *     None of it mounted a route, and the file had reached the 800-line ceiling where the next
 *     router could not be added at all. Also mounts settingsProactiveRouter.
 *   v1.8.0 — 2026-08-16 — backfillExtensionJobOwnerScope() runs before scheduler.start(), so a job
 *     stored before its owner scope was stamped is repaired before the @activate wave reads it.
 *   v1.7.0 — 2026-07-28 — Drop the enterprise-edition seam (single edition): the Stripe and invoice
 *     money handlers register here as core rails instead of arriving from a loaded ee/ module
 *   v1.6.0 — 2026-07-21 — Mount unfurlRouter (GET /v1/unfurl(/image) — link-preview cards)
 *   v1.5.0 — 2026-07-19 — Mount appdevPitfallsRouter (/v1/appdev/pitfalls, AppDev KB Phase 1)
 *   v1.4.0 — 2026-07-14 — Mount agentSkillsDiscoveryRouter (/.well-known/agent-skills, RFC v0.2.0)
 *   v1.3.0 — 2026-07-14 — Register the app-tool sellable resolver (TARGET-034 phase A)
 *   v1.2.0 — 2026-07-13 — Commerce core (TARGET-033): payment-handler registry + commerceRouter mount
 *   v1.1.0 — 2026-07-13 — Mount discoveryLinkHeaders() before bootstrapRouter (RFC 8288 agent discovery)
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 */
import express from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage, MaintenanceState } from '../storage/interface.js';
import type { ConfigProvenance } from '../services/config/provenance.js';
import type { ConsulConfigService } from '../services/config/consul-config.js';
import type { PeerInfo } from '../services/federation.js';
import type { ServiceSummary } from '../utils/service-summary.js';
import type { DirectoryService } from '../services/catalogue/directory.js';
import type { TunnelManager } from '../services/personal-node/personal-tunnel.js';
import type { RealtimeManager } from '../services/realtime/manager.js';
import type { MailboxNotificationService } from '../services/personal-node/mailbox-notification.js';
import type { Scheduler } from '../services/scheduler.js';
import type { WorkflowEngine } from '../services/workflow/engine.js';
import { requireAuth, requireOperator } from '../auth/middleware.js';
import { success, error } from '../middleware/envelope.js';
import { requireExtendedFeatures } from '../middleware/extended-features-gate.js';
import { logger } from '../utils/logger.js';
import { getWebBotAuthState, signOutboundRequest, resetWebBotAuth } from '../services/request/web-bot-auth.js';
import { setOutboundRequestSigner } from '../utils/url-validator.js';
import { registerCommerceRails } from './commerce-rails.js';
import { commerceRouter } from '../routes/commerce.js';
import { commerceUcpRouter } from '../routes/commerce-ucp.js';
import { commerceAcpRouter } from '../routes/commerce-acp.js';
import { commerceBeneficiariesRouter } from '../routes/commerce-beneficiaries.js';
import { commerceWebhooksRouter } from '../routes/commerce-webhooks.js';
import { financeRouter } from '../routes/finance.js';
import { financeQuotesRouter } from '../routes/finance/finance-quotes.js';
import { docsignLinkRouter } from '../routes/docsign/docsign-link.js';
import { financeLedgerRouter } from '../routes/finance-ledger.js';
import { outboundRouter } from '../routes/outbound.js';
import { signalsRouter } from '../routes/signals.js';
import { companiesRouter } from '../routes/companies.js';
import { companyVerificationRouter } from '../routes/company/company-verification.js';

// Routes
import { bootstrapRouter } from '../routes/bootstrap.js';
import { agentDocsRouter } from '../routes/agent-docs.js';
import { glossaryRouter } from '../routes/glossary.js';
import { nsRouter } from '../routes/ns.js';
import { markdownMirrorsRouter } from '../routes/markdown-mirrors.js';
import { agentConventionsRouter } from '../routes/agent-conventions.js';
import { securityTxtRouter } from '../routes/well-known/security-txt.js';
import { nodeRobotsTxt } from './static-files.js';
import { mountNodeRobots } from './robots-mount.js';
import { wellknownRouter, discoveryLinkHeaders } from '../routes/wellknown.js';
import { agentSkillsDiscoveryRouter } from '../routes/agent-skills-discovery.js';
import { authRouter } from '../routes/auth.js';
import { accessTokensRouter } from '../routes/access-tokens.js';
import { appGrantsRouter } from '../routes/app-grants.js';
import { appGrantsManageRouter } from '../routes/app-grants-manage.js';
import { ownersRouter } from '../routes/owners.js';
import { agentsRouter } from '../routes/agents.js';
import { operatorServicesRouter } from '../routes/agents/operator-services.js';
import { agentsV2Router } from '../routes/agents-v2.js';
import { a2aRouter } from '../routes/a2a.js';
import { aguiRouter } from '../routes/agui.js';
import { invokeRouter } from '../routes/invoke.js';
import { ecosystemAppsRouter } from '../routes/ecosystem-apps.js';
import { ecosystemEventsRouter } from '../routes/ecosystem-events.js';
import { schemaRouter } from '../routes/schemas.js';
import { consentRouter } from '../routes/consent.js';
import { permissionsRouter } from '../routes/permissions.js';
import { extensionPermissionsRouter } from '../routes/extensions/person-permissions.js';
import { memoryRouter } from '../routes/memory.js';
import { memoryHandsRouter } from '../routes/memory-hands.js';
import { dataMapRouter } from '../routes/data-map.js';
import { exposureRouter } from '../routes/exposure.js';
import { internetOpeningRouter } from '../routes/internet-opening.js';
import { appDomainsRouter } from '../routes/apps/app-domains.js';
import { mountAppIdRouters } from './routes-loader-app-id.js';
import { appComplianceRouter } from '../routes/apps/compliance.js';
import { fileStoreRouter } from '../routes/file-store.js';
import { classificationRouter } from '../routes/classification.js';
import { librarianRouter } from '../routes/librarian.js';
import { discoverRouter } from '../routes/discover.js';
import { livingRouter } from '../routes/living.js';
import { actionsRouter } from '../routes/actions.js';
import { catalogueRouter } from '../routes/catalogue.js';
import { workRouter } from '../routes/work.js';
import { walletRouter } from '../routes/wallet.js';
import { usageRouter } from '../routes/usage.js';
import { usageReportsRouter } from '../routes/usage-reports.js';
import { accountEventsRouter } from '../routes/account-events.js';
import { boardsRouter } from '../routes/boards.js';
import { promptsRouter } from '../routes/prompts.js';
import { adminRouter } from '../routes/admin.js';
import { adminSsoRouter } from '../routes/admin/sso.js';
import { scimRouter } from '../routes/scim.js';
import { federationRouter } from '../routes/federation.js';
import { organismsRouter } from '../routes/organisms.js';
import { teamsRouter } from '../routes/organisms/teams.js';
import { valueRouter } from '../routes/organisms/value.js';
import { notificationsRouter } from '../routes/notifications.js';
import { shellRouter } from '../routes/shell/shell.js';
import { adminSecurityRouter } from '../routes/admin/security.js';
import { adminUsageWatchRouter } from '../routes/admin/usage-watch.js';
import { adminCorsRouter } from '../routes/admin/cors.js';
import { sharingGroupsRouter } from '../routes/sharing-groups.js';
import { mountOutboundRouters } from './routes-loader-outbound.js';
import { specRouter } from '../routes/spec.js';
import { disputesRouter } from '../routes/disputes.js';
import { storageFilesRouter } from '../routes/storage-files.js';
import { mountDataRouters } from './routes-loader-data.js';
import { validateRouter } from '../routes/validate.js';
import { unfurlRouter } from '../routes/unfurl.js';
import { mcpRouter } from '../mcp/index.js';
import { portalRouter } from '../routes/portal.js';
import { releasesRouter } from '../routes/node/releases.js';
import { publicStatsRouter } from '../routes/public-stats.js';
import { publicEventsRouter } from '../routes/public-events.js';
import { portfolioRouter } from '../routes/portfolio.js';
import { homeRouter } from '../routes/home.js';
import { registrationInvitesRouter } from '../routes/registration-invites.js';
import { portalApiRouter } from '../routes/portal-api.js';
import { csmRouter } from '../routes/csm.js';
import { msmRouter } from '../routes/msm.js';
import { ghiiRouter } from '../routes/ghii.js';
import { chatInstancesRouter } from '../routes/chat-instances.js';
import { totpRouter } from '../routes/totp.js';
import { identityRouter } from '../routes/identity/index.js';
import { passkeysRouter } from '../routes/passkeys.js';
import { secretsRouter } from '../routes/secrets.js';
import { secretSharesRouter } from '../routes/vault/secret-shares.js';
import { mountPeopleRouters } from './routes-loader-people.js';
import { libsRouter } from '../routes/libs.js';
import { appTemplatesRouter } from '../routes/app-templates.js';
import { appUiRouter } from '../routes/app-ui.js';
import { designbookRouter } from '../routes/designbook.js';
import { uiComponentsRouter } from '../routes/ui-components.js';
import { appdevPitfallsRouter } from '../routes/appdev-pitfalls.js';
import { appdevOverviewRouter } from '../routes/appdev-overview.js';
import { dependenciesRouter } from '../routes/dependencies.js';
import { libraryPacksRouter } from '../routes/library-packs.js';
import { appsRouter } from '../routes/apps.js';
import { appMembersRouter } from '../routes/app-members.js';
import { appMembershipRouter } from '../routes/apps/membership.js';
import { appProductsRouter } from '../routes/apps/products.js';
import { appStoreRouter } from '../routes/app-store.js';
import { mountModerationRouters } from './routes-loader-moderation.js';
import { personalRouter } from '../routes/personal.js';
import { pushRouter } from '../routes/push.js';
import { verificationRouter } from '../routes/verification.js';
import { oauthLoginRouter } from '../routes/oauth-login.js';
import { samlLoginRouter } from '../routes/saml-login.js';
import { buildOidcProviders } from '../services/sign-in/oidc-providers.js';
import { knowledgeRouter } from '../routes/knowledge.js';
import { siteRouter } from '../routes/site.js';
import { mountRealtime } from './realtime-mount.js';
import { flaggedMounts } from './flagged-mount.js';
import { SWITCHED_ROUTES } from './switched-routes.js';
import { sseRouter } from '../routes/sse.js';
import { presenceRouter } from '../routes/presence.js';
import { adminFeaturesRouter } from '../routes/admin/features.js';
import { setupRouter } from '../routes/setup.js';
import { extensionsRouter } from '../routes/extensions.js';
import { cortexRouter } from '../routes/cortex.js';
import { packagesRouter } from '../routes/packages.js';
import { packageCatalogueRouter } from '../routes/packages/catalogue.js';
import { packageDistributionRouter } from '../routes/packages/distribution.js';
import { instancesRouter } from '../routes/instances.js';
import { templatesRouter } from '../routes/templates.js';
import { adminSchedulerRouter } from '../routes/admin/scheduler.js';
import { adminComplianceRouter } from '../routes/admin/compliance.js';
import { adminComplianceMailRouter } from '../routes/admin/compliance-mail.js';
import { complianceRouter } from '../routes/compliance.js';
import { complianceDocsRouter } from '../routes/compliance-docs.js';
import { kycRouter } from '../routes/kyc/routes.js';
import { complianceAgreementsRouter } from '../routes/compliance-agreements.js';
import { goalsRouter } from '../routes/goals.js';
import { buildWithYouRouter } from '../routes/build-with-you.js';
import { evalsRouter } from '../routes/evals/evals.js';
import { cultivarRouter } from '../routes/cultivar/cultivar.js';
import { capabilitiesRouter } from '../routes/capabilities.js';
import { adminCapabilitiesRouter } from '../routes/admin/capabilities.js';
import { adminExtensionsRouter } from '../routes/admin/extensions.js';
import { adminPromptsRouter } from '../routes/admin/prompts.js';
import { statsRouter } from '../routes/stats.js';
import { calibratorRouter } from '../routes/calibrator.js';
import { mountAiRouters } from './routes-loader-ai.js';
import { aiJobsRouter } from '../routes/ai-jobs.js';
import { decideRouter } from '../routes/ai-decide.js';
import { decideRulesRouter } from '../routes/ai-decide-rules.js';
import { agentAiKeysRouter } from '../routes/agent-ai-keys.js';
import type { AiJobService } from '../services/ai-jobs/index.js';
import { chatRouter } from '../routes/chat.js';
import { llmProxyRouter } from '../routes/llm-proxy.js';
import { aiProvenanceRouter } from '../routes/ai-provenance.js';
import { aiTransparencyRouter } from '../routes/ai-transparency.js';
import { uploadRouter } from '../routes/upload.js';
import { agentTasksRouter } from '../routes/agent-tasks.js';
import { schedulesRouter } from '../routes/schedules.js';
import { workflowsRouter } from '../routes/workflows.js';
import { workflowTemplatesRouter } from '../routes/workflow-templates.js';
import { contactsTemplatesRouter } from '../routes/contacts-templates.js';
import { mailTemplatesRouter } from '../routes/mail-templates.js';
import { agentIntegrationRouter } from '../routes/agent-integration.js';
import { agentDirectivesRouter } from '../routes/agent-directives.js';
import { adminAgentTasksRouter } from '../routes/admin/agent-tasks.js';
import { adminStorageStatsRouter } from '../routes/admin/storage-stats.js';
import { adminUsageRouter } from '../routes/admin/usage.js';
import { adminAgentIntegrationRouter } from '../routes/admin/agent-integration.js';
import { adminSharingGroupsRouter } from '../routes/admin/sharing-groups.js';
import { adminOrganismsRouter } from '../routes/admin/organisms.js';
import { agentCapabilitiesRouter } from '../routes/agent-capabilities.js';
import { agentIdentitiesRouter } from '../routes/agents/identities.js';
import { agentHelloTestRouter } from '../routes/agents/hello-test.js';
import { agentActivityRouter } from '../routes/agent-activity.js';
import { agentMessagesRouter } from '../routes/agent-messages.js';
import { messagesRouter } from '../routes/messages.js';
import { messagesOrganizeRouter } from '../routes/messages-organize.js';
import { contactsRouter } from '../routes/contacts.js';
import { openItemsRouter } from '../routes/open-items.js';
import { settingsProactiveRouter } from '../routes/settings-proactive.js';
import { attestationsRouter } from '../routes/attestations.js';
import { trackedResponsesRouter } from '../routes/tracked-responses.js';
import { agentWebhookRouter } from '../routes/agent-webhook.js';
import { agentCrewRouter } from '../routes/agent-crew.js';
import { agentTelemetryRouter } from '../routes/agent-telemetry.js';
import { ledgerRouter } from '../routes/ledger.js';
import { appsCostRouter } from '../routes/apps-cost.js';
import { appsVisitorsRouter } from '../routes/apps-visitors.js';
import { exchangeRouter } from '../routes/exchange.js';
import { exchangeMarketRouter } from '../routes/exchange-market.js';
import { agentSkillBundleRouter } from '../routes/agent-skill-bundle.js';
import { skillsRouter } from '../routes/skills.js';
import { webmcpRouter } from '../routes/webmcp.js';
import { agentOnboardingRouter } from '../routes/agent-onboarding.js';
import { connectTunnelRouter } from '../routes/connect-tunnel.js';
import { connectInstallRouter } from '../routes/connect-install.js';
import { subdomainServeRouter } from '../routes/subdomains.js';
import { pageHostRouter } from '../routes/page-host.js';
import { subdomainAdminRouter } from '../routes/subdomain-admin.js';
import { appsBackupRouter } from '../routes/apps-backup.js';

// Services needed during route mounting
import { createPushService } from '../services/notifications/push.js';
import { setNotifyPushService } from '../services/notify.js';
import { registerAudienceSettle } from '../services/classification-run/audience-settle.js';
import { createEudiwService } from '../services/credentials/eudiw.js';
import { createSdJwtVerifier } from '../services/credentials/sd-jwt.js';
import { createOidcClient, type OidcClient } from '../services/sign-in/oidc-client.js';
import { createDidDocumentService } from '../services/credentials/did-document.js';
import { deriveNodeMlDsaKey } from '../auth/node-pq-key.js';
import { createVcIssuerService } from '../services/credentials/vc-issuer.js';
import { createMyDataReceiptService } from '../services/consent-audit/mydata-receipt.js';
import { createEmailService } from '../services/email.js';
import { SiteService, registerNodeSiteService } from '../services/site/site.js';
import { startSiteSyncJob, triggerSiteSync } from '../services/site/site-sync.js';
import { featureOff } from '../services/feature-switch/switch.js';
import { createGenesisPeeringService } from '../services/genesis/peering.js';
import { startBackgroundJobs } from './background-jobs.js';
import { initProcessBuffers } from './process-buffers.js';
import { createMetricsRegistry } from '../services/telemetry/prometheus.js';
import { metricsMiddleware } from '../middleware/metrics.js';
import { statsMiddleware } from '../middleware/stats.js';
import { appRefPathMiddleware } from '../middleware/app-ref-path.js';
import { knownGates } from '../middleware/known-gates.js';

export interface MountRoutesOptions {
  rejectForRelay: express.RequestHandler;
  mirrorReadOnly: express.RequestHandler;
  maintenanceState: {
    get: () => MaintenanceState;
    set: (state: MaintenanceState) => void;
  };
  provenance: ConfigProvenance;
  consulService: ConsulConfigService | null;
  directoryService: DirectoryService;
  peers: Map<string, PeerInfo>;
  networkDirectory?: Map<string, ServiceSummary>;
  tunnelManager: TunnelManager | null;
  mailboxNotificationService: MailboxNotificationService | null;
  scheduler: Scheduler;
  workflowEngine: WorkflowEngine;
  aiJobService: AiJobService;
  invalidateHasOwnersCache: () => void;
}

export interface MountRoutesResult {
  realtimeManager: RealtimeManager | null;
}

/**
 * Mount all 40+ route handlers on the Express app.
 */
export async function mountRoutes(
  app: express.Express,
  config: AimeatConfig,
  storage: Storage,
  opts: MountRoutesOptions,
): Promise<MountRoutesResult> {
  const {
    rejectForRelay, mirrorReadOnly, maintenanceState,
    provenance, consulService, directoryService,
    peers, networkDirectory, tunnelManager, mailboxNotificationService,
    scheduler, workflowEngine, aiJobService, invalidateHasOwnersCache,
  } = opts;

  // The webhook dispatcher, the stats collector, the refusal log, the write buffers and the
  // cache-invalidation listener. None of it mounts a route, which is why it lives in a sibling; it
  // stays AHEAD of route mounting because the refusal log has to exist before anything can refuse.
  const { webhookDispatcher, stats } = await initProcessBuffers(config, storage);
  // A router behind a feature flag goes through this, so a switched-off feature answers 503 with
  // its setting's name instead of 404 (flagged-mount.ts).
  const flagged = flaggedMounts(app, config);

  // Prometheus metrics registry (opt-in)
  // The per-request middleware mounts HERE, before any route, or the
  // aimeat_http_requests_total counter and the duration histogram never increment.
  // Restored 2026-08-17 after a merge dropped it the same day it first shipped;
  // e2e-metrics fails within a minute whenever this line is missing.
  const metricsRegistry = config.metricsEnabled
    ? createMetricsRegistry(config)
    : undefined;
  if (metricsRegistry) app.use(metricsMiddleware(metricsRegistry));
  // The same request, counted for the Statistics page. Beside the Prometheus one on purpose, and
  // not opt-in: see the header of src/middleware/stats.ts for what this line being absent cost.
  app.use(statsMiddleware(stats));
  // `/v1/apps/<owner>/<name>` without `.html` reaches the app's routes (middleware/app-ref-path.ts).
  app.use(appRefPathMiddleware(storage));
  // A private organism or a hidden agent answers a stranger as a missing one, before every router.
  app.use(knownGates(config, storage));

  // Before the first router that writes: a mirror refuses writes, apart from what middleware-guards.ts lists.
  app.use(mirrorReadOnly);
  // Presigned upload endpoint (raw body — no JSON parsing needed)
  app.use(uploadRouter(config, storage));

  // Mount routes
  // SiteService is created early so the bootstrap GET / handler can serve a
  // custom portal template (set via the admin Template Editor) instead of
  // always redirecting human visitors to the SPA. Reused by siteRouter below.
  // Registered as the node's one instance, so the MCP tool aimeat_site_template stores through the
  // same cache GET / serves from (services/site/site.ts nodeSiteService).
  const siteService = new SiteService(config, storage);
  registerNodeSiteService(siteService);
  // RFC 8288 discovery Link headers (api-catalog + service-desc) on every GET/HEAD —
  // must precede bootstrapRouter so the root response carries them too.
  app.use(discoveryLinkHeaders());
  // The X-Robots-Tag middleware is mounted in server.ts, ahead of the static files (2026-09-30).
  app.use(setupRouter(config, storage, invalidateHasOwnersCache));
  // The page frame (routes/page-host.ts); it answers only on the page host.
  app.use(pageHostRouter(config, storage));
  // Subdomain root serving MUST come before bootstrapRouter — its GET / handles
  // mapped `<sub>.<apex>` requests; apex requests fall through untouched.
  app.use(subdomainServeRouter(config, storage));
  // The node's robots.txt. In robots-mount.ts because this file is at the line ceiling; it is
  // still called HERE, after the subdomain router, which is the whole reason it is where it is.
  mountNodeRobots(app, config, nodeRobotsTxt);
  app.use(bootstrapRouter(config, storage, tunnelManager ?? undefined, siteService));
  app.use(agentDocsRouter(config));  // /sitemap.md + /AGENTS.md (apex only)
  app.use(glossaryRouter(config));   // /v1/glossary.{json,md} + JSON-LD
  app.use(nsRouter(config));         // /v1/ns{,.md} — the core ontology at the namespace we cite
  app.use(markdownMirrorsRouter(config));  // <page>.md mirrors (apex only)
  app.use(agentConventionsRouter(config));  // /openapi.json, /skill.md, /agents.txt, webmcp + x402 discovery
  app.use(securityTxtRouter(config));       // /.well-known/security.txt, when the operator set a contact
  app.use(statsRouter(config, storage, stats, metricsRegistry));
  app.use(wellknownRouter(config, storage));
  app.use(agentSkillsDiscoveryRouter(config, storage));  // /.well-known/agent-skills (RFC v0.2.0)

  // IndexNow key verification file (serves /{key}.txt for Bing/Yandex)
  if (config.indexNowKey) {
    app.get(`/${config.indexNowKey}.txt`, (_req, res) => {
      res.type('text/plain').send(config.indexNowKey);
    });
  }

  app.use(authRouter(config, storage));
  app.use(accessTokensRouter(config, storage));
  app.use(secretsRouter(config, storage));     // the owner's write-only credential vault (/v1/secrets)
  app.use(secretSharesRouter(config, storage)); // secret shares and requests (/v1/secret-shares, /v1/vault/device-keys)
  mountPeopleRouters(app, config, storage);    // help, shared matters, learned rules, handover (routes-loader-people.ts)
  app.use(appGrantsRouter(config, storage));   // H-2: explicit scoped app grants (OAuth-like)
  app.use(appGrantsManageRouter(config, storage));   // the owner's list / narrow / cap / revoke of those grants
  app.use(sseRouter(config, storage));
  app.use(presenceRouter(config, storage));

  // Relay nodes skip agent-hosting routes entirely
  app.use('/v1/owners', rejectForRelay);
  app.use('/v1/agents', rejectForRelay);
  app.use('/v1/memory', rejectForRelay);
  app.use('/v1/work', rejectForRelay);
  app.use('/v1/wallet', rejectForRelay);
  app.use('/v1/boards', rejectForRelay);
  app.use('/v1/disputes', rejectForRelay);
  app.use('/v1/storage', rejectForRelay);

  app.use(ownersRouter(config, storage));
  // The `/v1/agents/me` rewrite used to be duplicated here, inline, and this copy was the one that
  // fired for the bare `/v1/agents/me` that ACP asks for. It sliced a BARE NAME out of the
  // credential, which is not a key anything is stored under, so that path answered 404 for every
  // agent that ever asked. One implementation now, in middleware/agent-me-alias.ts, mounted in
  // server.ts, and it rewrites to the identity rather than to a name assembled from one.

  // Commerce core (TARGET-033): one registry of payment handlers and one of sellable resolvers,
  // advertised at /.well-known/ucp. Every rail is core — morsels on this node's ledger, cards on
  // the SELLER's own Stripe account, invoices settled offline, stablecoin via x402. The resets keep
  // embedded test servers from double-registering.
  // Web Bot Auth (RFC 9421): reset the per-boot key state (embedded test servers), then arm the
  // outbound signer on safeFetch when the operator opted in. The key DIRECTORY at
  // /.well-known/http-message-signatures-directory is served regardless (wellknown.ts).
  resetWebBotAuth();
  setOutboundRequestSigner(config.webBotAuthSign
    ? async (url) => {
        const state = await getWebBotAuthState(storage, config);
        return state ? signOutboundRequest(state, url) : null;
      }
    : null);

  // The money rails and the sellable kinds the checkout knows (server-bootstrap/commerce-rails.ts).
  await registerCommerceRails(config, peers);
  app.use(commerceRouter(config, storage));
  app.use(commerceUcpRouter(config, storage));
  app.use(commerceAcpRouter(config, storage));
  app.use(commerceBeneficiariesRouter(config, storage));  // the second rake: revenue shared with third parties
  app.use(commerceWebhooksRouter(config, storage, peers)); // Stripe webhooks → accounting vouchers (per-seller secret); a refunded place purchase is revoked through the peers
  app.use(financeRouter(config, storage));                // Finance: invoices (Finvoice 3.0) — company-in-a-box phase 1
  app.use(financeQuotesRouter(config, storage));          // Finance: sales quotes and payment reminders (/v1/finance/quotes, /v1/finance/reminders)
  app.use(docsignLinkRouter(config, storage));            // Accepting a signing request through a mailed one-time link (/v1/docsign/link/:id/*)
  app.use(financeLedgerRouter(config, storage));          // Finance: vouchers, VAT registry/report, fiscal years, exports
  app.use(outboundRouter(config, storage));               // Outbound door: contact registry, policied send, public unsubscribe
  app.use(signalsRouter(config, storage));                // Signals: hit collection (tracking image + JSON hit), owner reports
  app.use(companiesRouter(config, storage));              // Company registry — {slug}.co.<apex> addresses
  app.use(companyVerificationRouter(config, storage));    // A company's register checks, signatories and statement
  app.use(operatorServicesRouter(config, storage));       // Operator services: an agent for every account by an operator setting

  // Agent tasks, directives, capabilities, and integration BEFORE agentsRouter to avoid /v1/agents/:name param conflicts
  //
  // Agent v2 goes FIRST in this block, not merely before agentsRouter. Its paths are literal
  // (/v1/agents/v2/...), and every `:name` pattern in the block below matches them with
  // name = 'v2' — /v1/agents/v2/messages was answered by agentMessagesRouter as "agent 'v2' not
  // found" until this moved. Its own two `:gaii` paths (card, jwks.json) claim segments nothing
  // else in this block uses.
  app.use(agentsV2Router(config, storage));
  // The A2A door (Agent v2 V6a). Its own path prefix, so it collides with nothing, and it stores
  // nothing of its own: every method projects the V4 turns and the V5 tasks.
  app.use(a2aRouter(config, storage));
  // The AG-UI door (Agent v2 V6d): a browser watching the same work, as an event stream.
  app.use(aguiRouter(config, storage));
  app.use(agentTasksRouter(config, storage, webhookDispatcher));
  app.use(schedulesRouter(config, storage, scheduler));
  app.use(workflowsRouter(config, storage, scheduler, workflowEngine));
  app.use(workflowTemplatesRouter(config, storage));
  app.use(contactsTemplatesRouter(config, storage));
  app.use(mailTemplatesRouter(config, storage));
  app.use(agentDirectivesRouter(config, storage, webhookDispatcher));
  app.use(agentCapabilitiesRouter(config, storage));
  app.use(agentIdentitiesRouter(config, storage));
  app.use(agentHelloTestRouter(config, storage));
  app.use(agentActivityRouter(config, storage));
  app.use(agentMessagesRouter(config, storage, webhookDispatcher));
  app.use(messagesRouter(config, storage, peers), messagesOrganizeRouter(config, storage));   // + the owner's archive and list rules
  app.use(contactsRouter(config, storage));       // Contacts (address book) — generic identity picker source
  app.use(openItemsRouter(config, storage));      // Open items — what the owner is going to do here
  app.use(settingsProactiveRouter(config, storage));  // Whether this account's AIs offer what else is here
  app.use(attestationsRouter(config, storage));   // Attestations (TINKI) and document signing (/v1/docsign, mounted inside)
  app.use(trackedResponsesRouter(config, storage, peers));   // Memory Contracts — Tracked Responses
  app.use(agentWebhookRouter(config, storage));
  app.use(agentCrewRouter(config, storage));     // Crew tab — a JSON crew definition, validated by the agent's own runtime
  app.use(agentTelemetryRouter(config, storage));
  app.use(ledgerRouter(config, storage));         // LEDGER (TARGET-016) — agent LLM usage/cost read API
  mountAppIdRouters(app, config, storage);       // /v1/apps/{appId}/... space, transfer, organism, msc-roles (routes-loader-app-id.ts)
  app.use(appsCostRouter(config, storage));       // EXCHANGE G3 (TARGET-045) — per-app cost & contracts
  app.use(appsVisitorsRouter(config, storage));   // Who opened my app, when and from where (App Catalog Visitors section)
  app.use(exchangeRouter(config, storage));       // EXCHANGE (TARGET-045) — contract acceptance / entitlement mint
  app.use(exchangeMarketRouter(config, storage));  // EXCHANGE (TARGET-045 Phase C) — marketplace: offerings/needs/bids
  app.use(agentSkillBundleRouter(config, storage));
  app.use(skillsRouter(config, storage));  // Skills registry (dedicated system, Phase 2a)
  app.use(webmcpRouter(config, storage));  // WebMCP bridge (TARGET-034 phase C) — before appsRouter (shares /v1/apps/:owner/:filename/*)
  app.use(agentOnboardingRouter(config, storage, webhookDispatcher));
  app.use(agentIntegrationRouter(config, storage));
  // The two primitives (Agent v2 V2): the node's own capability catalogue and the one door that
  // runs anything in it. Beside the 297 tools, never instead of them.
  app.use(invokeRouter(config, storage));
  app.use(agentsRouter(config, storage));
  app.use(ecosystemAppsRouter(config, storage, scheduler));
  app.use(ecosystemEventsRouter(config, storage));
  const notifyDirectoryChange = () => directoryService.notifyChange();
  app.use(consentRouter(config, storage, stats, notifyDirectoryChange));  // Phase 0.3
  app.use(permissionsRouter(config, storage));  // Phase 0.3 — permission listing API
  app.use(extensionPermissionsRouter(config, storage));
  app.use(schemaRouter(config, storage));  // MUST be before memoryRouter (Phase 0.1)
  // Who has had their hands on a key. MUST be before memoryRouter: that router serves
  // /v1/memory/:namespace/:key for public reads, which matches /v1/memory/<key>/hands and answers
  // "Public memory not found" for it. Two segments, two meanings, and the first one mounted wins.
  app.use(memoryHandsRouter(config, storage));
  app.use(dataMapRouter(config, storage));
  app.use(exposureRouter(config, storage));   // what of a person someone outside can read (V6.3)
  app.use(internetOpeningRouter(config, storage)); // one app opened to the internet on a closed node
  app.use(appDomainsRouter(config, storage)); // an app on its own domain
  app.use(appComplianceRouter(config, storage)); // what the law still asks of an owner's apps
  app.use(classificationRouter(config, storage)); // TARGET-082: content classification and its policy
  app.use(memoryRouter(config, storage, stats, notifyDirectoryChange, peers));
  app.use(librarianRouter(config, storage));  // Tier-1 fan-across full-text retrieval
  app.use(discoverRouter(config, storage));   // Master directory — unified cross-domain discovery
  app.use(livingRouter(config, storage));     // Living Documents — AI template author
  flagged.mount({ on: () => config.calibratorEnabled, setting: () => 'AIMEAT_CALIBRATOR_ENABLED', feature: 'the prompt calibrator',
    paths: ['/v1/calibrator'] }, () => calibratorRouter(config, storage));
  mountAiRouters(app, config, storage);          // openrouter, ai, ai-policy, ai-providers (routes-loader-ai.ts)
  // The same key and the same budget, with a handle instead of a held request: a model call that
  // may take half an hour cannot be an HTTP request anybody waits on.
  app.use(aiJobsRouter(config, storage, aiJobService));
  // The decision provider (TARGET-080): the same money, a different model kind. Beside the text
  // routes, never inside them, and every byte it sends is scrubbed first.
  // Decision rules first: `/v1/ai/decisions/stats` must be matched before `/v1/ai/decisions/:id`.
  app.use(decideRulesRouter(config, storage));
  app.use(decideRouter(config, storage));
  app.use(agentAiKeysRouter(config, storage));  // A key per agent, its daily cap and its gate switch
  app.use(chatRouter(config, storage));         // The person's own chat with their built-in agent
  app.use(llmProxyRouter(config, storage));   // The OpenAI-shaped door the chat agent's model calls come through
  // AI provenance (TARGET-058). The by-hash detection lookup is PUBLIC + unauthenticated by
  // design — it is the Code of Practice's detection access point, not an admin API.
  app.use(aiProvenanceRouter(config, storage));
  // The node's own AI transparency statement — what it marks, how, in which posture, and who runs
  // it. Linked from llms.txt, AGENTS.md and the bootstrap document so an agent finds it first.
  app.use(aiTransparencyRouter(config, storage));
  app.use(csmRouter(config, storage));       // Phase 0.2 — CSM management
  app.use(msmRouter(config, storage));        // MSM — Machine Service Manifest
  app.use(actionsRouter(config, storage));
  app.use(catalogueRouter(config, storage, directoryService));
  app.use(workRouter(config, storage, peers, mailboxNotificationService));
  app.use(walletRouter(config, storage));
  app.use(usageRouter(config, storage));
  // The owner's own usage REPORTS, off the precomputed serving layer. A different meaning of
  // "usage" from usageRouter above (which is quota), hence a separate router.
  app.use(usageReportsRouter(config, storage));
  // The account's own record of what happened: the two reads, and the door an app writes through.
  app.use(accountEventsRouter(config, storage));
  app.use(knowledgeRouter(config, storage));

  // Extended features guard — returns 503 when extended features are disabled
  const requireExtended = requireExtendedFeatures(config);

  app.use('/v1/boards', requireExtended);
  app.use('/v1/federation', (req, res, next) => {
    // Allow unauthenticated introduce endpoints (federation join flow)
    if (req.path.startsWith('/peer/introduce')) return next();
    // Allow public directory and heartbeat/ping
    if (req.path === '/directory' || req.path === '/ping' || req.path === '/heartbeat' || req.path === '/service-summary') return next();
    // Allow signed peer-to-peer presence pushes (verified by node signature in the handler)
    if (req.path === '/presence' && req.method === 'POST') return next();
    // Allow public read of the network policy (peers fetch + verify it)
    if (req.path === '/network-policy' && req.method === 'GET') return next();
    // Allow public read of the federation book + node-card (peers mirror/fetch these)
    if ((req.path === '/book' || req.path === '/node-card') && req.method === 'GET') return next();
    // Allow federated auth verification (called by remote nodes)
    if (req.path === '/auth/verify' && req.method === 'POST') return next();
    return requireExtended(req, res, next);
  });
  app.use('/v1/storage', requireExtended);
  app.use('/v1/validate', requireExtended);

  app.use(boardsRouter(config, storage));
  app.use(promptsRouter(config, storage));
  app.use(adminRouter(config, storage, maintenanceState, provenance, consulService, peers));
  // BR-04: SSO connection management (operator) + the public SP metadata document.
  app.use(adminSsoRouter(config, storage));
  // BR-04: the SCIM provisioning door — its own credential family (requireScimConnection).
  app.use(scimRouter(config, storage));
  app.use(organismsRouter(config, storage));
  app.use(teamsRouter(config, storage));
  // The organism's value report (routes/organisms/value.ts); the person's and the node's ride the usage reports.
  app.use(valueRouter(config, storage));
  app.use(notificationsRouter(config, storage));
  // The shell's reads in one answer; each part is the answer its own route registered (routes/shell/shell.ts).
  app.use(shellRouter(config, storage));
  app.use(adminSecurityRouter(config, storage));
  app.use(adminUsageWatchRouter(config, storage));
  app.use(adminCorsRouter(config, storage));
  app.use(sharingGroupsRouter(config, storage));
  mountOutboundRouters(app, config, storage);    // connections, refinery, mcp-servers (routes-loader-outbound.ts)
  app.use(federationRouter(config, storage, peers, networkDirectory));
  app.use(disputesRouter(config, storage));
  mountModerationRouters(app, config, storage);  // reports, a moderator's decisions, appeals (routes-loader-moderation.ts)
  app.use(storageFilesRouter(config, storage), fileStoreRouter(config, storage));
  mountDataRouters(app, config, storage);        // data packages, data products, OData (routes-loader-data.ts)
  app.use(validateRouter(config));
  app.use(unfurlRouter(config));                        // GET /v1/unfurl(/image) — link previews
  app.use(mcpRouter(config, storage, peers));
  app.use(siteRouter(config, storage, siteService, peers));   // Portal settings; bootstrap owns GET /

  // Site LB sync — manual trigger endpoint + background job. Not a flagged mount: off, the route
  // answers 404, and test/api-full.ts asserts exactly that, so it keeps its bare `if`.
  if (config.siteLbEnabled && config.siteLbOriginUrl) {
    app.post('/v1/admin/site/sync', requireAuth(), requireOperator(storage), async (_req, res, next) => {
      try {
        const result = await triggerSiteSync(config, storage, siteService, peers);
        if (!result) { next(); return; } // turned off since the start: 404, as above
        res.json(success(config.nodeId, { synced: true, template_updated: result.templateUpdated, memory_keys_synced: result.memoryKeysSynced, member_pages: result.memberPages ?? null }));
      } catch (err) {
        res.status(502).json(error(config.nodeId, 'SYNC_FAILED', err instanceof Error ? err.message : 'Sync failed'));
      }
    });
    startSiteSyncJob(config, storage, siteService, peers);
  }
  flagged.mountSwitch('portfolio', SWITCHED_ROUTES.portfolio, () => portfolioRouter(config, storage));

  // The KOTI (home) routes — the remake's onboarding path. Additive: mounted beside the profile
  // routes, which are untouched, and a person moves between the two with a switch.
  app.use(homeRouter(config, storage));
  // The agent door: an AI asks us to email someone a link that ends in an account. Open by design
  // (no auth — the caller has no identity yet), fenced by a per-IP limit here and a per-address
  // limit in the service.
  app.use(registrationInvitesRouter(config, storage));

  app.use(portalRouter(config, storage));
  app.use(releasesRouter(config, storage));
  app.use(portalApiRouter(config, storage));
  app.use(publicStatsRouter(config, storage));
  app.use(publicEventsRouter(config, storage));
  // Phase 1.1 — Email service for verification and magic links
  const emailService = createEmailService(config, storage);

  // Push notification service — Phase 3.1
  const pushService = createPushService(config, storage);
  setNotifyPushService(pushService);   // bell notifications (services/notify.ts) mirror to web push
  // A label that rises lowers content now over its audience cap, and tells the owner (plan doc-mvdipuyqraas, L3.4).
  registerAudienceSettle(storage, config);
  app.use(pushRouter(config, storage, pushService));

  // EUDIW / VC / MyData services — Phase 3.3
  const sdJwtVerifier = createSdJwtVerifier();
  const eudiwService = createEudiwService(config, storage, sdJwtVerifier);
  const vcIssuerService = createVcIssuerService(config);
  const mydataReceiptService = createMyDataReceiptService(config);

  // FTN OIDC client — Phase 3.3
  let oidcClient: OidcClient | null = null;
  if (config.ftnEnabled && config.ftnProviderUrl && config.ftnClientId) {
    oidcClient = createOidcClient({
      provider: 'FTN',
      issuerUrl: config.ftnProviderUrl,
      clientId: config.ftnClientId,
      clientSecret: config.ftnClientSecret,
      redirectUri: `${config.baseUrl}/v1/ghii/verify/ftn/callback`,
      scopes: ['openid', 'profile', config.nationalEidPidClaim],
    });
    oidcClient.initialize().catch(err =>
      logger.warn('FTN OIDC discovery failed, FTN endpoints will return 503', { error: String(err) }));
  }

  app.use(verificationRouter(config, storage, eudiwService, vcIssuerService, mydataReceiptService, oidcClient));

  // Social login OIDC providers (Google + Casdoor + Entra ID) — generic, per-provider config-gated.
  // buildOidcProviders creates + lazily discovers each configured client (503 until ready).
  app.use(oauthLoginRouter(config, storage, buildOidcProviders(config)));
  // BR-04: SAML organisation sign-in — same three-door shape, per SSO connection.
  app.use(samlLoginRouter(config, storage));

  // DID Document + VC signing key — Phase 3.3
  // The node key loads async. The route is registered NOW, in its place before the 404 fallthrough,
  // and waits for the key: registered inside the .then() it landed after the fallthrough and every
  // node answered 404 (feature audit 2026-11-19). No key: the request falls through as before.
  const didDocReady = storage.getNodeKey().then(async (nodeKeyPair) => {
    if (!nodeKeyPair) return null;
    vcIssuerService.setNodeKeyPair(nodeKeyPair);
    const publicJwk = await vcIssuerService.getPublicJwk();
    return createDidDocumentService(vcIssuerService.getIssuerDid(), publicJwk, deriveNodeMlDsaKey(nodeKeyPair.privateKey).publicJwk);
  }).catch((err) => { logger.warn('DID Document setup failed', { error: String(err) }); return null; });
  app.get('/.well-known/did.json', async (_req, res, next) => {
    const didDocService = await didDocReady;
    if (!didDocService) { next(); return; }
    res.json(didDocService.getDocument());
  });

  // Genesis peering service — Phase 3.4
  const genesisPeeringService = createGenesisPeeringService(config, storage);

  // Admin features — Phase 1-3 dashboard endpoints
  app.use(adminFeaturesRouter(config, storage, {
    emailService,
    directoryService,
    pushService,
    genesisPeeringService,
  }));

  app.use(totpRouter(config, storage));   // Phase 0.5 — MUST be before ghiiRouter (TOTP routes use /v1/ghii/totp/*)
  app.use(passkeysRouter(config, storage));  // same reason: /v1/ghii/passkeys/* and /v1/ghii/login/passkey/*
  app.use(ghiiRouter(config, storage, emailService, notifyDirectoryChange, peers));
  app.use(identityRouter(config, storage, peers));  // a person's identifier and a home move (federation phase 4)
  app.use(chatInstancesRouter(config, storage));
  app.use(libsRouter(config, storage));
  app.use(appTemplatesRouter(config, storage));
  app.use(appUiRouter(config, storage));
  app.use(designbookRouter(config, storage));
  app.use(uiComponentsRouter(config, storage));
  app.use(appdevPitfallsRouter(config, storage));
  app.use(appdevOverviewRouter(config, storage));
  app.use(dependenciesRouter(config, storage));
  app.use(libraryPacksRouter(config, storage));
  // Backup routes BEFORE appsRouter so /v1/apps/backup/* never collides with
  // the parameterized /v1/apps/:owner/:filename routes.
  app.use(appsBackupRouter(config, storage));
  // Member roster BEFORE appsRouter for the same reason as backup: these are more specific paths
  // under /v1/apps/:owner/:filename/ and must not be swallowed by the parameterized app routes.
  app.use(appMembersRouter(config, storage));
  // What a membership costs and how to buy it, with or without an account (routes/apps/membership.ts).
  app.use(appMembershipRouter(config, storage));
  // What an app sells once, and a purchase of it without an account (routes/apps/products.ts).
  app.use(appProductsRouter(config, storage));
  app.use(appsRouter(config, storage, peers));
  app.use(appStoreRouter(config, storage));
  // Node Extensions (Sandboxed). The ones the node ships answer while the switch is off.
  flagged.mountSwitch('extensions', SWITCHED_ROUTES.extensions, () => extensionsRouter(config, storage, scheduler, emailService));
  if (!featureOff(config, 'extensions')) logger.info('Extension system enabled');

  // Cortex Extensions (Manifest-based). An installed library is served while the switch is off.
  flagged.mountSwitch('cortex', SWITCHED_ROUTES.cortex, () => cortexRouter(config, storage));
  if (!featureOff(config, 'cortex')) logger.info('Cortex extension system enabled');

  // Packages, Instances & Templates. peers: the import route checks a signature on an uploaded ZIP
  // against the key of the node that signed it, when that node is a peer this one knows.
  flagged.mountSwitch('packages', SWITCHED_ROUTES.packages,
  // The catalogue first: packagesRouter's /v1/packages/:groupId would take "catalogue" for a group id.
  () => [packageCatalogueRouter(config, storage, peers), packageDistributionRouter(config, storage, peers), packagesRouter(config, storage, peers), instancesRouter(config, storage, scheduler, peers)]);
  flagged.mount({ on: () => config.packagesEnabled && config.templatesEnabled,
    setting: () => (config.packagesEnabled ? 'AIMEAT_TEMPLATES_ENABLED' : 'AIMEAT_PACKAGES_ENABLED'), feature: 'package templates',
    paths: ['/v1/templates'] }, () => templatesRouter(config, storage));

  // Capability Layer
  app.use(capabilitiesRouter(config, storage));
  app.use(adminCapabilitiesRouter(config, storage));

  // Scheduler admin routes
  app.use(adminSchedulerRouter(config, storage, scheduler));

  // The operator's compliance surface: the node-wide report, the use-case register and the risk
  // question set. Gated on the ACCOUNT being an operator plus an exact scope word, so the HTTP door
  // and the MCP tools answer the same question rather than two different ones.
  app.use(adminComplianceRouter(config, storage));
  // The same report by email: the operator's addresses, a test mail, and the reader's stop link.
  app.use(adminComplianceMailRouter(config, storage));

  // An account's own slice of the same picture, scoped by resolveIdentity() and by nothing else.
  app.use(complianceRouter(config, storage));

  // The records of processing and the documents beside them, of the node, an organism and an app
  // (plan doc-mvlftkh9zmc9). The scope's own rule decides who reads and writes (compliance-docs-access.ts).
  app.use(complianceDocsRouter(config, storage));

  // Customer due diligence (EU AMLR 2024/1624): an obliged organism's customer cards, suspicions and
  // goAML drafts, a person's verification history, the identify link (services/kyc/).
  app.use(kycRouter(config, storage));

  // Data processing agreements (GDPR art. 28, plan doc-mvmr4i2wdk0p): the operator's agreements with
  // its customers, their signing in four ways and the notices each step sends.
  app.use(complianceAgreementsRouter(config, storage));
  app.use(goalsRouter(config, storage)); // agent goals: open work, the next work, a person's steps
  app.use(buildWithYouRouter(config, storage)); // the place's one build request, its trail, the operator's relay
  app.use(evalsRouter(config, storage)); // stored eval sets for crews, skills and library packs (services/evals/)
  app.use(cultivarRouter(config, storage)); // parts harvested from settled apps: cards, versions, promises (services/cultivar/)

  // Bundled extensions admin routes
  app.use(adminExtensionsRouter(config, storage, scheduler));

  // System prompts admin routes
  app.use(adminPromptsRouter(config, storage));
  app.use(subdomainAdminRouter(config, storage));

  // Agent tasks + sharing groups admin routes (Phase 1 Agent Dashboard)
  app.use(adminAgentTasksRouter(config, storage));
  app.use(adminStorageStatsRouter(config, storage));
  app.use(adminUsageRouter(config, storage));
  app.use(adminAgentIntegrationRouter(config, storage));
  app.use(adminSharingGroupsRouter(config, storage));
  app.use(adminOrganismsRouter(config, storage));

  // The node's own recurring work: scheduler, workflow watchdog, sync, tracked responses.
  startBackgroundJobs({
    config, storage, peers, scheduler, workflowEngine, aiJobService,
    webhookDispatcher, pushService, emailService,
  });

  app.use(specRouter(config));

  // The MCP config file a client can be handed instead of a settings menu. Public and secretless:
  // this node authenticates MCP over OAuth, so the file is the endpoint URL and a name.
  app.use(connectInstallRouter(config));

  // Connector forward tunnel — operator-only stats route (WS upgrade is in index.ts)
  flagged.mountSwitch('connectTunnel', SWITCHED_ROUTES.connectTunnel, () => connectTunnelRouter(config, storage));

  // Personal node management routes
  flagged.mountSwitch('personalNodes', SWITCHED_ROUTES.personalNodes, () => personalRouter(config, storage, tunnelManager, mailboxNotificationService));

  // A switched-off feature's paths answer 503 FEATURE_DISABLED, registered after every other router
  // so that only what would have been a 404 under those paths changes (flagged-mount.ts).
  flagged.finish();

  // Realtime P2P rooms — Phase 0. The router is mounted either way and the manager comes back null
  // when the feature is off; realtime-mount.ts says why both halves are like that.
  return { realtimeManager: mountRealtime(app, config, storage, peers) };
}

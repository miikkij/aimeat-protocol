/**
 * @file src/server-bootstrap/once-only-keep-steps.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The once-per-node boot steps that keep what already worked working when a scope word
 *   starts to be asked: an app's extension schedule made before the kind asked ext:invoke, the agents
 *   and ecosystem apps carried onto the 2026-10-06 tool words and the 4.0.0 REST gate words, and the
 *   published apps that keep storage:read and ext:invoke. Moved out of service-init.ts, which had
 *   reached the 800-line limit.
 *
 *   ORDER. The scope steps run one after another, never side by side, because each rewrites a
 *   principal's whole scope list or an app's allowance record, and two writers side by side would
 *   write over each other. `scopeStepsBegan` is taken before the first of them, so the third step
 *   hands its words only to principals that existed before this start.
 *
 *   BEFORE THE NODE SERVES. runOnceOnlyKeepSteps resolves when every step has finished, and
 *   initializeServices awaits it, so the node takes no request until the kept apps and schedules
 *   hold their words. Until 2026-10-21 the scope chain ran in the background, and on the first start
 *   a kept app could meet the refusal its keep step exists to prevent. A step that throws is logged
 *   and the node starts anyway; the step writes no record, so the next start tries it again.
 *
 *   CLOSING STEPS. A step that takes away a read or a right somebody should not have goes through
 *   closing.run (closing-step.ts): when it is not done, it is tried again while the node serves and the
 *   operator sees it on the Security page.
 * @structure runOnceOnlyKeepSteps(storage, config)
 * @usage await runOnceOnlyKeepSteps(storage, config);   // server-bootstrap/service-init.ts
 * @version-history
 *   2027-01-02 -- finishErasuresAfterRestore, on every start: the accounts erased after a restored backup was made
 *     are erased again (services/owner/erasure-after-restore.ts).
 *   2027-01-02 -- storePacingApartOnce, in the background once the node listens: the pacing amounts of stored
 *     listings and contracts leave their price fields (services/exchange/pacing-form-once.ts; Core PACE-05).
 *   2026-12-30 -- removeRightsOfGoneAppsOnce, after moveAppPartiesToTablesOnce: the rights that older deletes left on
 *     apps that are gone (services/app/gone-app-rights-once.ts; security review portion 98).
 *   2026-12-28 -- repairExtensionCallerScopesOnce, after the scope chain: the words keepExtensionCallersOnce gave
 *     to apps and sign-ins without ext:invoke (services/scope-keep/caller-scope-repair.ts; security review portion 86).
 *   2026-12-27 -- reportOpenExternalsOnce, last: the outsider accounts open past their last day
 *     (services/account/external-open-once.ts; security review portion 72, item 8).
 *   2026-12-27 -- closeLayoutsOfClosedAppsOnce, after the data maps: the page layout records of closed apps,
 *     stored public before (services/app-ui/close-layouts-once.ts; security review U4, decision 8).
 *   2026-12-26 -- markDecisionRowsOnce: from when the approval gate's decision rows have their own key
 *     (services/workspace/operations/decision-archive.ts; security review portion 72, F-b74534863d).
 *   2026-12-26 -- keepPlaceNameReadersOnce, after keepBoardReadersOnce: the callers from before the notebook AI
 *     calls asked organism:read (services/notebook/place-names-scope.ts; security review U4-4).
 *   2026-12-26 -- closeLayoutRecordsOnce, last: the node's page layouts, and the texts of blocks that left the
 *     front page, are no longer public memory records (services/surface-layout/close-records-once.ts; security review U9).
 *   2026-12-26 -- The two steps of the 4.0.0 gate words get scopeStepsBegan, as the third one does (security
 *     review portion 66, F-72d073e6fb).
 *   2026-12-26 -- closeVersionsOfNarrowedSkillsOnce, last: the older versions of a skill that was made
 *     private take its level (services/skill/versions-close-once.ts; security review portion 62).
 *   2026-12-25 -- keepExtensionCallersOnce, last in the scope chain: the callers of an extension that reads
 *     files or publishes data packages keep doing it (services/scope-keep/caller-scope-keep.ts).
 *   2026-12-26 -- the eleven steps that close something run through closing-step.ts (security review portion 77,
 *     F-5b6f8e418d). Their order is unchanged.
 *   2026-12-25 -- moveLocksToAccountsOnce, after moveCsmLockHoldersOnce: a schema lock an ordinary account
 *     set governs that account's own records (services/schema-lock/move-to-accounts.ts).
 *   2026-12-25 -- clearAppsOfErasedAccountsOnce, in the background once the node listens: what removed
 *     ecosystem apps left in accounts erased earlier goes (security review, decisions of portions 53 and 54).
 *   2026-12-25 -- closeMapsOfClosedAppsOnce, last: the data map records of closed apps, stored public before
 *     2026-12-24, become private (services/data-map/close-maps-once.ts).
 *   2026-12-24 -- keepAppAiScheduleRecordsOnce and keepAiRecordsForAppsOnce: the ai schedules of apps and the
 *     published apps from before an AI call asked memory:read for the record it names (services/ai/use-reach.ts).
 *   2026-12-24 -- dropTemplatePolicyOnce, last: the AI rules the project template wrote leave the places
 *     where nobody has saved rules of their own (services/workspace/operations/template-policy-drop.ts).
 *   2026-12-24 -- tellSignatoriesShownOnce, near the end: the owners of companies the register confirms are told
 *     that their signatories can be looked up by the business id (services/company-verification/signatory-lookup.ts).
 *   2026-12-23 -- moveRowLabelsBeforeServing: the start waits for the process that moves the row labels
 *     and records an incident when they did not move (security review portion 51, F-fe85d26e6d).
 *   2026-12-23 -- bindDecisionModelKeysOnce, after bindStoredAiKeysOnce: the stored keys of the node's configured
 *     decision model get its host (services/decide/bind-stored-keys-once.ts; security review portion 42).
 *   2026-12-23 -- removeOrphanInstructionHolds, near the end, on every start: the held instructions of deleted
 *     schedules leave the node's namespace (services/schedule/forget.ts; security review portion 40, C7).
 *   2026-12-23 -- keepWorkflowRecordsForAppsOnce, last in the scope chain: the published apps whose workflows
 *     delete earlier output or read a list or a condition keep doing it (services/app/workflow-keep-migration.ts).
 *   2026-12-23 -- keepProvenanceForAppsOnce, in the scope chain: the published apps that state how
 *     their content was made keep doing it (services/app/provenance-keep-migration.ts).
 *   2026-12-23 -- syncStandingAccounts, after the operator services: the "Allow always" words the node no
 *     longer lets stand leave the agents (services/ai-standing/node-switch.ts).
 *   2026-12-22 -- keepAiScheduleWordsOnce and keepAiDataForAppsOnce: the ai schedules and the published apps
 *     from before an AI call asked the permission of the content it names (services/ai/use-reach.ts).
 *   2026-12-22 -- clearRemovedAgentGrantsOnce, after the AI keys: what agents removed earlier had been
 *     given by name is cleared (services/agent/clear-removed-agent-grants-once.ts).
 *   2026-12-22 -- bindStoredAiKeysOnce, after the publish requests: every AI key stored before a key
 *     carried its hosts gets the ones its provider has now (services/decide/bind-stored-keys-once.ts).
 *   2026-12-22 -- moveAllowancesOnce, near the end: the AI allowances move out of the accounts' own memory into
 *     their service namespaces (F-26de5f11ee; services/ai/allowance.ts). movePublishRequestsOnce does the
 *     same for the publish requests (services/publish-requests/records.ts).
 *   2026-12-22 -- moveRowLabelsOnce: the labels of workspace rows move to the address of their row.
 *   2026-12-22 -- keepBoardReadersOnce: the apps, agents and ecosystem apps from before the board reads
 *     asked social:read keep reading (security review portion 32, F-6e6b042596).
 *   2026-12-22 -- clearErasedGroupMembersOnce, after the erased lock holders: an account erased before
 *     that day leaves the group threads that still name it (security review portion 32, F-6630317ae2).
 *   2026-12-23 -- settleCommerceOfOlderErasuresOnce: the revenue splits and share bookings older account
 *     erasures left under a freed name (commerce/commerce-erasure.ts; security review portion 43).
 *   2026-12-23 -- rekeyIdentityHashesOnce, after the credential records: the plain hashes of identity codes
 *     and credentials are stored keyed (services/account/identity-proof.ts; security review portion 44).
 *   2026-12-22 -- freezeInterfaceVersionsOnce: the interface versions that contracts name are kept where only
 *     the node writes (services/app-record/frozen-interfaces.ts; security review portion 36).
 *   2026-12-18 -- keepExtensionFilesWriteOnce: the apps published and the ecosystem apps approved before
 *     ctx.files.write asked them storage:write keep storing files through an extension (F-c93e56827c).
 *   2026-12-17 -- keepUnattendedActsForOnce: a schedule, a workflow or a data product saved before
 *     unattended extension runs read as the agent that started them keeps the owner's reach (coherence
 *     review C2).
 *   2026-12-14 -- recordCatalogueAddressesOnce, right after the data package pointer state step: every
 *     package published before 2026-12-14 gets its catalogue address and tables on its audience record,
 *     so the catalogue listing reads none from a manifest (decision 5 of 2026-12-14).
 *   2026-12-13 -- narrowRestrictedAudiencesOnce and stampOrganismConsentsOnce, after the knowledge entry
 *     values step: a package restricted before 2026-12-13 gets its owner as its audience (decision 10),
 *     and every older organism consent records whether its giver gave it as a member (decision 9).
 *   2026-12-13 -- clearRemovedPrincipalsV2Once, after the leftover schedules: the Agent v2 rows of agents and
 *     ecosystem apps deleted earlier are cleared on positive evidence (services/agent/v2-orphan-rows.ts).
 *   2026-12-08 -- moveRunsToTable, after the app parties move, on every start: the workflow runs held as
 *     memory keys move to the run table on evidence, and what stays is named once on the Security page.
 *   2026-12-06 -- reportLostWorkspacesOnce runs in the background once the node listens
 *     (server-bootstrap/after-listen.ts): it reads every workspace's rows and held the boot.
 *   2026-12-05 -- reportLostWorkspacesOnce, after the leftover schedules: the workspaces older account
 *     erasures left without a manifest are named on the Security page, nothing changed.
 *   2026-12-05 -- retagPackageSkillsOnce, after startDistribution: the skills a package install published
 *     on PostgreSQL before the install record kept its chosen id take the stored id, on positive evidence
 *     (services/packages/install/package-skill-tags.ts).
 *   2026-12-04 -- startDistribution, after the grant key step: every package grant moves into a
 *     one-member AIMEAT group, and every grant is written again from the groups
 *     (services/packages/distribution/distribution-migration.ts). Runs at every start; idempotent.
 *   2026-11-28 -- eraseRetiredPlaytestMembers, last: the throwaway accounts the removed playtest left
 *     behind are erased and its list removed (services/owner/retired-playtest-members.ts). Idempotent.
 *   2026-11-28 -- moveManifestEntryValuesOnce, after the knowledge link step: the inline entry values on stored
 *     knowledge manifests go into the entry records and off the lines (secaudit2026nov26 F4;
 *     services/knowledge-record/manifest-entry-values.ts).
 *   2026-11-28 -- bindPackageGrantKeysOnce, after the write-role hold: the package grants from before grants
 *     recorded the node's key are bound on positive evidence, the rest named on the Security page
 *     (secaudit2026nov26; services/packages/sale/package-grant-key-migration.ts).
 *   2026-12-08 -- assignAppIdsOnce, after the stray agent faces: every app gets its stable id, and the live
 *     grants to apps that no longer exist are revoked (services/app-space/id-migration.ts).
 *   2026-11-26 -- reportStrayAgentFacesOnce, after the anonymous-records step: the copies of an app's agent
 *     face in the memory of accounts that do not own the app are named on the Security page, nothing
 *     changed (owner ruling 2026-11-26; services/app/stray-agent-faces.ts).
 *   2026-11-26 -- sweepOperatorServices, last: an operator service switched off or narrowed while the node
 *     was down takes its agents with it at start (services/operator-services/sweep.ts). Idempotent.
 *   2026-11-21 -- holdMemberWrittenSpacesOnce, after the accountant grant step: the workspace spaces whose
 *     writeRole members already wrote past keep working until the operator decides (ruling 2026-11-21).
 *   2026-11-15 -- moveAppPartiesToTablesOnce, after moveCsmLockHoldersOnce: the people registered to apps
 *     and their collections move from memory records to the AppParty and AppPartyData tables.
 *   2026-11-08 -- moveCsmLockHoldersOnce, after moveErasedLockHoldersOnce: a lock under csm. another account
 *     holds goes to the CSM's registering account or an erasure pseudonym, its content unchanged
 *     (secaudit2026nov08b round 15, D1).
 *   2026-11-08 -- moveErasedLockHoldersOnce, after the leftover schedules step: the schema locks of accounts
 *     erased before round 14 take the erasure pseudonym, the undecidable ones named on the Security page
 *     (secaudit2026nov08 round 14b).
 *   2026-11-05 -- givePlaceDefaultToEveryAgent, last: on a store place every agent that has not had the place's
 *     default gets it, once per agent (codebase analysis 2026-11-03, decision 8b of 2026-11-05).
 *   2026-11-01 -- moveEcosystemSubscriptionsByOwnerOnce, after the welcome page step: the node-wide ecosystem
 *     subscription record moves to one record per owner (secaudit2026oct31w2 round 12).
 *   2026-11-01 -- recordPointerStateOnce, right after the data package audience step: the sale terms and
 *     the withdrawal mark of every existing package pointer are copied onto the service's records (WP9e).
 *   2026-11-01 -- markExistingPortfolioPagesOnce, after the data package step: every welcome page that
 *     exists at the update is recorded as allowed to read its owner's memory (secaudit2026oct31w2 round 11).
 *   2026-10-31 -- recordDatapackageAudiencesOnce, after the ai schedule step: every existing data package
 *     gets the service-owned record of its audience (secaudit2026oct31w2 round 10).
 *   2026-10-29 -- askUncertainAccountantGrantsOnce, last: an older accountant grant whose holder the
 *     estimate cannot place is asked of the client with one press (secaudit2026oct26 round 8c).
 *   2026-10-29 -- markPlatformFeeWritersOnce, after the capability step: the platform-fee records another writer wrote are left
 *     out of the dashboard's money fees, the undecided ones named on the Security page (secaudit2026oct26 round 8c).
 *   2026-10-28 -- keepOperatorOwnAddressesOnce, after the entries step: a redirect and an operator's own
 *     app are kept as they are without a question (Jouni, 2026-10-28).
 *   2026-10-27 -- addSubdomainIncidentEntriesOnce, after the subdomain step: an open subdomain incident
 *     recorded before entries gets one per undecided address (Jouni, 2026-10-27).
 *   2026-10-27 -- settleUnknownCapabilityVisibilityOnce in its place: an unknown word is set to private and
 *     the owner is told, in place of the Security page question (developer decision 2026-10-27).
 *   2026-10-26 -- reportUnknownCapabilityVisibilityOnce, last: the capabilities stored with a visibility word
 *     the node does not know are named on the Security page, nothing changed (secaudit2026oct22; developer
 *     decision 2026-10-26; services/capability-visibility-words.ts).
 *   2026-10-25 -- reportErasureLeftoverSchedulesOnce, last: the schedules older account erasures left are
 *     named on the Security page, nothing changed (secaudit2026oct22; developer decision 2026-10-25;
 *     services/incident/erasure-leftover-schedules.ts).
 *   2026-10-25 -- reportAnonymousPrincipalRecordsOnce, last: what the shared anonymous agent wrote outside
 *     its namespace is named on the Security page, nothing changed (secaudit2026oct22; developer ruling
 *     2026-10-25; services/incident/anonymous-principal-records.ts).
 *   2026-10-27 -- reindexCredentialSearchTextOnce, after the share reindex: the stored credential records
 *     get a search text without their value (secaudit2026oct26; services/credentials/credential-search-reindex.ts).
 *   2026-10-25 -- reindexShareSearchTextOnce, last: the stored workspace share records get a search text
 *     without the password hash (secaudit2026oct22; services/share-search-reindex.ts).
 *   v1.2.6 -- 2026-10-25 -- classifySubdomainSiteOriginsOnce, last: the subdomain rows from before
 *     `origin` are classified on evidence, the rest named on the Security page (secaudit2026oct22;
 *     services/subdomain-site-origin-keep.ts).
 *   v1.2.5 -- 2026-10-24 -- disableMalformedExtensionRefsOnce, last: a stored extension capability whose
 *     ref names no extension action gets the operator's disable switch with a note, nothing deleted
 *     (secaudit2026oct22; services/capability-extension-ref.ts).
 *   v1.2.4 -- 2026-10-22 -- keepTaskContentForAppGrantsOnce, after the scope chain: an app grant made
 *     before a task's title and reason in the event record asked task:read keeps reading them while it
 *     holds what it held (secaudit 2026-10 wave 3, v89; services/account-event-task-keep.ts).
 *   v1.2.3 -- 2026-10-22 -- keepAiScheduleReadsOnce: an ai schedule an agent made before a fire read for
 *     its maker keeps reading as before until its input changes (secaudit 2026-10 wave 3, r49;
 *     services/schedule-ai-read.ts).
 *   v1.2.2 — 2026-10-22 — keepExtensionPublishOnce: an extension an agent or an app installed before
 *     its unattended runs asked the publish gate keeps publishing as before until its code changes
 *     (secaudit 2026-10, v68 and v69; services/extension-publish-keep.ts).
 *   v1.2.1 — 2026-10-22 — placeKnowledgeLinkOwnersOnce: the knowledge link rows written before link rows
 *     carried their owner keep showing (secaudit 2026-10, v78; services/knowledge-link-owner-keep.ts).
 *   v1.2.0 — 2026-10-22 — keepAppToolInvokeOnce, after the scope chain: the agents and ecosystem apps
 *     that called app tools over HTTP before the route asked exchange:write keep calling them
 *     (secaudit 2026-10, v72; services/app-tool-invoke-keep.ts).
 *   v1.1.0 — 2026-10-21 — keepExtensionFirstUseOnce: the extensions installed before the first-use
 *     rules keep their first use (Jouni, 2026-10-21; services/extension-first-use-keep.ts).
 *   v1.0.0 — 2026-10-21 — Moved unchanged out of service-init.ts (max-file-lines), then the scope
 *     chain is awaited as keepAppExtensionSchedulesOnce already was (secaudit 2026-10, capability-loss
 *     review: P2 and P3 must hold before the first request).
 */
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { logger } from '../utils/logger.js';
import { moveRowLabelsBeforeServing } from '../services/classification/row-address-move.js';
import { migrateToolScopeWordsOnce } from '../services/scope/tool-scope-words-migration.js';
import { migrateRestScopeGatesOnce, migrateAgentReadGrantOnce } from '../services/scope/rest-scope-gates-migration.js';
import { migrateRestScopeKeepWorkingOnce } from '../services/app/rest-scope-keep-working-migration.js';
import { keepStorageReadForAppsOnce } from '../services/app/storage-read-keep-migration.js';
import { keepOnDoneForAppsOnce } from '../services/app/on-done-keep-migration.js';
import { keepDatapackageReadForAppsOnce } from '../services/app/datapackage-read-keep-migration.js';
import { keepAppExtensionSchedulesOnce } from '../services/schedule/extension-keep.js';
import { keepAiScheduleReadsOnce, keepAiScheduleWordsOnce, keepAppAiScheduleRecordsOnce } from '../services/schedule/ai-read.js';
import { removeOrphanInstructionHolds } from '../services/schedule/forget.js';
import { keepAiDataForAppsOnce } from '../services/app/ai-data-keep-migration.js';
import { keepAiRecordsForAppsOnce } from '../services/app/ai-record-keep-migration.js';
import { keepProvenanceForAppsOnce } from '../services/app/provenance-keep-migration.js';
import { keepWorkflowRecordsForAppsOnce } from '../services/app/workflow-keep-migration.js';
import { EXTENSION_CALLER_KEEP_KEY, keepExtensionCallersOnce } from '../services/scope-keep/caller-scope-keep.js';
import { CALLER_SCOPE_REPAIR_KEY, repairExtensionCallerScopesOnce } from '../services/scope-keep/caller-scope-repair.js';
import { onceOnlyStepState } from '../services/once-only-step.js';
import { keepExtensionFirstUseOnce } from '../services/extension/first-use-keep.js';
import { keepExtensionPublishOnce } from '../services/extension-access/publish-keep.js';
import { keepUnattendedActsForOnce } from '../services/extension/acts-for-keep.js';
import { keepExtensionFilesWriteOnce } from '../services/extension/files-write-keep.js';
import { keepAppToolInvokeOnce } from '../services/app/tool-invoke-keep.js';
import { placeKnowledgeLinkOwnersOnce } from '../services/knowledge/link-owner-keep.js';
import { MANIFEST_ENTRY_VALUES_STEP_KEY, moveManifestEntryValuesOnce } from '../services/knowledge-record/manifest-entry-values.js';
import { RESTRICT_AUDIENCE_STEP_KEY, narrowRestrictedAudiencesOnce } from '../services/knowledge/restrict-audience-keep.js';
import { stampOrganismConsentsOnce } from '../services/consent/organism-member-stamp.js';
import { recordDatapackageAudiencesOnce } from '../services/datapackage-record/audience-record.js';
import { recordPointerStateOnce } from '../services/datapackage-record/sale-terms-record.js';
import { recordCatalogueAddressesOnce } from '../services/datapackage/catalogue-address-keep.js';
import { markExistingPortfolioPagesOnce } from '../services/portfolio/read-hold-keep.js';
import { moveEcosystemSubscriptionsByOwnerOnce } from '../services/ecosystem/subscriptions-by-owner.js';
import { keepTaskContentForAppGrantsOnce } from '../services/account/event-task-keep.js';
import { disableMalformedExtensionRefsOnce } from '../services/capabilities/extension-ref.js';import { classifySubdomainSiteOriginsOnce, addSubdomainIncidentEntriesOnce, keepOperatorOwnAddressesOnce } from '../services/subdomain/site-origin-keep.js';
import { SHARE_SEARCH_REINDEX_KEY, reindexShareSearchTextOnce } from '../services/share/search-reindex.js';
import { CREDENTIAL_SEARCH_REINDEX_KEY, reindexCredentialSearchTextOnce } from '../services/credentials/credential-search-reindex.js';
import { rekeyIdentityHashesOnce } from '../services/account/identity-proof.js';
import { reportAnonymousPrincipalRecordsOnce } from '../services/incident/anonymous-principal-records.js';
import { reportStrayAgentFacesOnce } from '../services/app/stray-agent-faces.js';
import { assignAppIdsOnce } from '../services/app-space/id-migration.js';
import { reportErasureLeftoverSchedulesOnce } from '../services/incident/erasure-leftover-schedules.js';
import { reportLostWorkspacesOnce } from '../services/workspace/operations/lost-workspaces.js';
import { ERASED_LOCK_HOLDERS_KEY, moveErasedLockHoldersOnce } from '../services/csm/erased-lock-holders.js';
import { moveCsmLockHoldersOnce } from '../services/csm/csm-lock-holders.js';
import { moveLocksToAccountsOnce } from '../services/schema-lock/move-to-accounts.js';
import { ERASED_GROUP_MEMBERS_KEY, clearErasedGroupMembersOnce } from '../services/conversation/erased-members.js';
import { moveAppPartiesToTablesOnce } from '../services/app-parties/move-to-tables.js';
import { GONE_APP_RIGHTS_KEY, removeRightsOfGoneAppsOnce } from '../services/app/gone-app-rights-once.js';
import { moveRunsToTable } from '../services/workflow/run-table-move.js';
import { settleUnknownCapabilityVisibilityOnce } from '../services/capabilities/visibility-words.js';
import { markPlatformFeeWritersOnce } from '../commerce/platform-fee-writers.js';
import { OLDER_ERASURES_KEY, settleCommerceOfOlderErasuresOnce } from '../commerce/commerce-erasure.js';
import { askUncertainAccountantGrantsOnce } from '../services/finance/accountant-grant-ask.js';
import { givePlaceDefaultToEveryAgent } from '../services/agent/place-agent-scopes.js';
import { sweepOperatorServices } from '../services/operator-services/sweep.js';
import { syncStandingAccounts } from '../services/ai-standing/node-switch.js';
import { finishErasuresAfterRestore } from '../services/owner/erasure-after-restore.js';
import { eraseRetiredPlaytestMembers } from '../services/owner/retired-playtest-members.js';
import { holdMemberWrittenSpacesOnce } from '../services/workspace/operations/write-role-hold.js';
import { bindPackageGrantKeysOnce } from '../services/packages/sale/package-grant-key-migration.js';
import { startDistribution } from '../services/packages/distribution/distribution-migration.js';
import { retagPackageSkillsOnce } from '../services/packages/install/package-skill-tags.js';
import { keepBoardReadersOnce } from '../services/boards-read/read-scope.js';
import { keepPlaceNameReadersOnce } from '../services/notebook/place-names-scope.js';
import { clearAppsOfErasedAccountsOnce } from '../services/ecosystem/erased-account-apps-once.js';
import { storePacingApartOnce } from '../services/exchange/pacing-form-once.js';
import { queueAfterListen } from './after-listen.js';
import { closingSteps } from './closing-step.js';
import { freezeInterfaceVersionsOnce } from '../services/app-record/frozen-interfaces.js';
import { V2_ORPHAN_ROWS_KEY, clearRemovedPrincipalsV2Once } from '../services/agent/v2-orphan-rows.js';
import { moveAllowancesOnce } from '../services/ai/allowance.js';
import { movePublishRequestsOnce } from '../services/publish-requests/records.js';
import { bindDecisionModelKeysOnce, bindStoredAiKeysOnce } from '../services/decide/bind-stored-keys-once.js';
import { REMOVED_AGENT_GRANTS_KEY, clearRemovedAgentGrantsOnce } from '../services/agent/clear-removed-agent-grants-once.js';
import { dropTemplatePolicyOnce } from '../services/workspace/operations/template-policy-drop.js';
import { CLOSED_APP_LAYOUTS_KEY, closeLayoutsOfClosedAppsOnce } from '../services/app-ui/close-layouts-once.js';
import { CLOSED_APP_MAPS_KEY, closeMapsOfClosedAppsOnce } from '../services/data-map/close-maps-once.js';
import { CLOSED_SKILL_VERSIONS_KEY, closeVersionsOfNarrowedSkillsOnce } from '../services/skill/versions-close-once.js';
import { markDecisionRowsOnce } from '../services/workspace/operations/decision-archive.js';
import { CLOSED_LAYOUT_RECORDS_KEY, closeLayoutRecordsOnce } from '../services/surface-layout/close-records-once.js';
import { reportOpenExternalsOnce } from '../services/account/external-open-once.js';
import { tellSignatoriesShownOnce } from '../services/company-verification/signatory-lookup.js';

/** Run the once-only keep steps. Never throws: a failed step is logged and tried at the next start. */
export async function runOnceOnlyKeepSteps(storage: Storage, config: AimeatConfig): Promise<void> {
  const closing = closingSteps(storage, config);
  // An app's extension schedule made before the kind asked ext:invoke keeps firing (services/schedule/extension-keep.ts).
  // Awaited, so the list exists before scheduler.start() (background-jobs.ts, after this function); a failure logs and boots on.
  await keepAppExtensionSchedulesOnce(storage, config)
    .catch(err => logger.error('Failed to keep the older app extension schedules; the next boot tries again', { error: String(err) }));
  // An agent's ai schedule made before a fire read for its maker keeps reading as before until its
  // input changes (services/schedule/ai-read.ts). Awaited, so the list exists before scheduler.start().
  await keepAiScheduleReadsOnce(storage, config)
    .catch(err => logger.error('Failed to keep the reads of the older agent ai schedules; the next boot tries again', { error: String(err) }));
  // An app's or an agent's ai or function schedule made before a fire asked the permission for the record
  // its answer replaces keeps working as before until its input changes (the same file). Awaited too.
  await keepAiScheduleWordsOnce(storage, config)
    .catch(err => logger.error('Failed to keep the reach of the older app and agent ai schedules; the next boot tries again', { error: String(err) }));
  // An app's ai schedule made before a fire asked memory:read for the records it names (the same file). Awaited too.
  await keepAppAiScheduleRecordsOnce(storage, config)
    .catch(err => logger.error('Failed to keep the reads of the older app ai schedules; the next boot tries again', { error: String(err) }));
  // Every data package that has a version gets the service-owned record of its audience, as its pointer
  // and descriptor files have it at the update, so it keeps its readers (services/datapackage/
  // audience-record.ts). Awaited, so no read meets a package without its record.
  await recordDatapackageAudiencesOnce(storage, config)
    .catch(err => logger.error('Failed to record the audience of the existing data packages; the next boot tries again', { error: String(err) }));
  // The sale terms and the withdrawal mark each package pointer carries go onto the service's records
  // (services/datapackage-record/sale-terms-record.ts), so a package on sale stays listed and a withdrawn one
  // stays withdrawn when the reads stop taking the pointer's word. Waits for the audience records above.
  await recordPointerStateOnce(storage, config)
    .catch(err => logger.error('Failed to record the sale terms and withdrawals of the existing data packages; the next boot tries again', { error: String(err) }));
  // The catalogue address and tables of every package published before 2026-12-14 go onto its audience
  // record, so the catalogue listing reads no address from a manifest a memory write can change
  // (services/datapackage/catalogue-address-keep.ts). Waits for the audience records above; awaited, so
  // no listing meets an older package without its address.
  await recordCatalogueAddressesOnce(storage, config)
    .catch(err => logger.error('Failed to record the catalogue address of the older data packages; the next boot tries again', { error: String(err) }));
  // Every welcome page that exists at the update is recorded as allowed to read its owner's memory, so
  // a page with no record is afterwards one written since (services/portfolio/read-hold-keep.ts).
  // Awaited, so no read meets a missing record first; until it has run, a missing record is adopted.
  await markExistingPortfolioPagesOnce(storage, config)
    .catch(err => logger.error('Failed to record the existing welcome pages; the next boot tries again', { error: String(err) }));
  // The ecosystem app event subscriptions of the one node-wide record go to one record per owner, so a
  // memory write reads only its owner's list (services/ecosystem/subscriptions-by-owner.ts). Awaited, so
  // the subscriptions made before the update deliver from the first write.
  await moveEcosystemSubscriptionsByOwnerOnce(storage, config)
    .catch(err => logger.error('Failed to move the ecosystem subscriptions to their owners; the next boot tries again', { error: String(err) }));
  // The knowledge link rows written before link rows carried their owner get the namespace that holds
  // their source package (services/knowledge/link-owner-keep.ts). Awaited, so a package's links show
  // from the first request.
  await placeKnowledgeLinkOwnersOnce(storage, config)
    .catch(err => logger.error('Failed to place the older knowledge link rows; the next boot tries again', { error: String(err) }));
  // The inline entry values an import before 2026-11-28 left on a stored knowledge manifest's lines go
  // into the entry records and off the lines (services/knowledge-record/manifest-entry-values.ts). Awaited, so
  // no read of a manifest meets a private entry's content first.
  await closing.run({ key: MANIFEST_ENTRY_VALUES_STEP_KEY, what: 'move the inline entry values off the stored knowledge manifests', run: () => moveManifestEntryValuesOnce(storage, config) });
  // A package an operator restricted before 2026-12-13 gets the audience a restrict gives now, its
  // owner (services/knowledge/restrict-audience-keep.ts). Awaited, so no member reads it first.
  await closing.run({ key: RESTRICT_AUDIENCE_STEP_KEY, what: 'narrow the audience of the packages restricted before 2026-12-13', run: () => narrowRestrictedAudiencesOnce(storage, config) });
  // Every consent to an organism given before 2026-12-13 records whether its giver gave it as a member,
  // so it ends with that membership (services/consent/organism-member-stamp.ts). Awaited, so no read
  // meets an unstamped consent of a member.
  await stampOrganismConsentsOnce(storage, config)
    .catch(err => logger.error('Failed to stamp the organism consents given before 2026-12-13; the next boot tries again', { error: String(err) }));
  // Every extension installed before the first-use rules of secaudit 2026-10 keeps the first use it
  // had (services/extension/first-use-keep.ts). Awaited, so no call meets the new rule first.
  await keepExtensionFirstUseOnce(storage, config)
    .catch(err => logger.error('Failed to keep the first use of the older extensions; the next boot tries again', { error: String(err) }));
  // An extension an agent or an app installed before its unattended runs asked the publish gate keeps
  // publishing as before until its code changes (services/extension-access/publish-keep.ts). Awaited, so no
  // scheduled run meets the new rule first.
  await keepExtensionPublishOnce(storage, config)
    .catch(err => logger.error('Failed to keep the publishing of the older agent-installed extensions; the next boot tries again', { error: String(err) }));
  // A schedule, a workflow or a data product saved before its unattended extension runs read as the
  // agent that started them keeps the owner's reach (services/extension/acts-for-keep.ts; coherence review C2). Awaited, so no
  // scheduled run meets the new rule first.
  await keepUnattendedActsForOnce(storage, config)
    .catch(err => logger.error('Failed to record when unattended runs began to read as the agent that started them; the next boot tries again', { error: String(err) }));
  // The MCP tool scope words of 2026-10-06 (services/scope/tool-scope-words-migration.ts), once per node:
  // an agent approved before them keeps its workspace read tools and its send-as-owner tool.
  // Taken before the chain starts, so the third step below hands its words only to principals that
  // existed before this start, never to one made while the steps still run.
  const scopeStepsBegan = new Date().toISOString();
  // Awaited, so the kept apps hold storage:read and ext:invoke before the first request (P2, P3).
  await migrateToolScopeWordsOnce(storage, config.nodeId)
    .catch(err => logger.error('Failed to move existing agents onto the 2026-10-06 tool scopes; the next boot tries again', { error: String(err) }))
    // The REST scope gates of 4.0.0 (services/scope/rest-scope-gates-migration.ts), once per node: the one new
    // word goes to every agent and approved ecosystem app that could reach its routes. Chained after
    // the line above because both rewrite an agent's whole scope list.
    .then(() => migrateRestScopeGatesOnce(storage, config.nodeId, { existedBefore: scopeStepsBegan }))
    // agent:read, the word of the owner's agent list from 4.0.0: the second step, once, under its own record.
    .then(() => migrateAgentReadGrantOnce(storage, config.nodeId, { existedBefore: scopeStepsBegan }))
    // The third step, on the first start as 4.0.x only: every word the 4.0.0 gates check goes to the
    // agents and ecosystem apps that existed before, so what worked on 3.x keeps working (ruling
    // decision-4-0-x-olemassa-olevat-agentit-saavat-rest-porttien-uudet-san).
    .then(() => migrateRestScopeKeepWorkingOnce(storage, config, { existedBefore: scopeStepsBegan }))
    // storage:read for published apps that read data packages, before the /v1/pub step (app-datapackage-read-keep-migration.ts).
    .then(() => keepDatapackageReadForAppsOnce(storage, config, { existedBefore: scopeStepsBegan }))
    // storage:read for the published apps that read /v1/pub, on a node that ran the third step before
    // S3-03 gated that route (services/app/storage-read-keep-migration.ts).
    .then(() => keepStorageReadForAppsOnce(storage, config, { existedBefore: scopeStepsBegan }))
    // ext:invoke for the published apps whose AI jobs bind on_done (services/app/on-done-keep-migration.ts).
    .then(() => keepOnDoneForAppsOnce(storage, config, { existedBefore: scopeStepsBegan }))
    // The data permissions for the published apps whose AI calls name stored content (services/app/ai-data-keep-migration.ts).
    .then(() => keepAiDataForAppsOnce(storage, config, { existedBefore: scopeStepsBegan }))
    // memory:read for the published apps whose AI calls name memory records (services/app/ai-record-keep-migration.ts).
    .then(() => keepAiRecordsForAppsOnce(storage, config, { existedBefore: scopeStepsBegan }))
    // provenance:write for the published apps that state how their content was made (services/app/provenance-keep-migration.ts).
    .then(() => keepProvenanceForAppsOnce(storage, config, { existedBefore: scopeStepsBegan }))
    // memory:read and memory:delete for the published apps whose workflows read or delete records (services/app/workflow-keep-migration.ts).
    .then(() => keepWorkflowRecordsForAppsOnce(storage, config, { existedBefore: scopeStepsBegan }))
    // storage:read, storage:write and memory:write for the apps, agents, ecosystem apps and access tokens
    // whose use goes through an extension that now asks them of its caller (services/scope-keep/caller-scope-keep.ts).
    .then(() => keepExtensionCallersOnce(storage, config, { existedBefore: scopeStepsBegan }))
    .catch(err => logger.error('Failed to give the scopes of the REST scope gates to existing principals; the next boot tries again', { error: String(err) }));
  // What the last step gave, on a node that ran it before 2026-12-28, to apps and sign-ins that hold no
  // ext:invoke is taken back (services/scope-keep/caller-scope-repair.ts). Only a finished step has something
  // to repair, so an unfinished one is left to the next start and is not reported as an unfinished repair.
  const keepStep = await onceOnlyStepState(storage, `system@${config.nodeId}`, EXTENSION_CALLER_KEEP_KEY)
    .catch((err: unknown) => { logger.error('Failed to read whether the permissions of extension callers need a repair; the next boot tries again', { error: String(err) }); return null; });
  if (keepStep === 'done') {
    await closing.run({ key: CALLER_SCOPE_REPAIR_KEY, what: 'take back the permissions given to apps that could not call an extension', run: () => repairExtensionCallerScopesOnce(storage, config) });
  }
  // The agents and ecosystem apps that called app tools over HTTP before that route asked exchange:write
  // keep calling them (services/app/tool-invoke-keep.ts). After the chain, which it reads and does not
  // write; awaited, so no kept caller meets the refusal first.
  await keepAppToolInvokeOnce(storage, config, { existedBefore: scopeStepsBegan })
    .catch(err => logger.error('Failed to keep the earlier app-tool callers; the next boot tries again', { error: String(err) }));
  // The app grants that read task titles and decline reasons in the event record on memory:read before
  // that content asked task:read keep reading them (services/account/event-task-keep.ts). After the
  // chain, which can write words onto grants, so the kept list is the one the grants hold from now on;
  // awaited, so no kept app meets the new rule first.
  await keepTaskContentForAppGrantsOnce(storage, config, { existedBefore: scopeStepsBegan })
    .catch(err => logger.error('Failed to keep the task content reads of the earlier app grants; the next boot tries again', { error: String(err) }));
  // The apps published, and the ecosystem apps approved, before ctx.files.write asked them storage:write
  // keep storing files through an extension (services/extension/files-write-keep.ts; F-c93e56827c).
  // Awaited, so no kept app meets the new rule first.
  await keepExtensionFilesWriteOnce(storage, config, { existedBefore: scopeStepsBegan })
    .catch(err => logger.error('Failed to keep the extension file writes of the earlier apps; the next boot tries again', { error: String(err) }));
  // The apps, agents and ecosystem apps from before the board reads asked social:read keep reading the
  // boards that are not open to everyone (services/boards-read/read-scope.ts; F-6e6b042596). Awaited, so no
  // kept reader meets the new rule first.
  await keepBoardReadersOnce(storage, config, { existedBefore: scopeStepsBegan })
    .catch(err => logger.error('Failed to keep the board reads of the earlier apps and agents; the next boot tries again', { error: String(err) }));
  // The agents, app grants, ecosystem apps and access tokens from before the notebook AI calls asked
  // organism:read for the names of the person's organisms and workspaces keep getting them
  // (services/notebook/place-names-scope.ts). Awaited, so no kept caller meets the new rule first.
  await keepPlaceNameReadersOnce(storage, config, { existedBefore: scopeStepsBegan })
    .catch(err => logger.error('Failed to keep the place names of the earlier notebook AI callers; the next boot tries again', { error: String(err) }));
  // A stored extension capability whose ref names no extension action gets the operator's disable
  // switch with a note, and nothing is deleted (services/capabilities/extension-ref.ts). Awaited, so no
  // invoke meets such a ref first.
  await disableMalformedExtensionRefsOnce(storage, config)
    .catch(err => logger.error('Failed to switch off the extension capabilities whose ref names no action; the next boot tries again', { error: String(err) }));
  // The subdomain rows from before `origin` get the origin their evidence shows; the rest are named on
  // the Security page and served as before (services/subdomain/site-origin-keep.ts). Awaited, so the
  // apex answers by the classified origin from the first request.
  await classifySubdomainSiteOriginsOnce(storage, config)
    .catch(err => logger.error('Failed to classify the older subdomain addresses; the next boot tries again', { error: String(err) }));
  // An open subdomain incident recorded before incidents carried entries gets one per address still
  // undecided, so the operator decides each with one press. After the step above, whose new incident
  // has its entries already.
  await addSubdomainIncidentEntriesOnce(storage, config)
    .catch(err => logger.error('Failed to list the undecided subdomain addresses on their incident; the next boot tries again', { error: String(err) }));
  // The undecided addresses that need no decision, a redirect and an operator's own app, are kept as
  // they are, and an incident with nothing left to decide is resolved. After the step above, so the
  // entries it marks exist.
  await keepOperatorOwnAddressesOnce(storage, config)
    .catch(err => logger.error('Failed to keep the operators\' own subdomain addresses; the next boot tries again', { error: String(err) }));
  // The workspace share records stored before the search text left out the password hash are stored
  // again, so the index holds no word of it (services/share/search-reindex.ts). Awaited, so no search
  // meets the old index first.
  await closing.run({ key: SHARE_SEARCH_REINDEX_KEY, what: 'rebuild the search text of the workspace share records', run: () => reindexShareSearchTextOnce(storage, config) });
  // The same for the credential records, whose whole value was in the search text (services/credentials/credential-search-reindex.ts).
  await closing.run({ key: CREDENTIAL_SEARCH_REINDEX_KEY, what: 'rebuild the search text of the credential records', run: () => reindexCredentialSearchTextOnce(storage, config) });
  // The hash of a person's identity code or credential was a plain sha256; a national identity code is
  // guessed from one in seconds, so each is stored keyed now (services/account/identity-proof.ts).
  await rekeyIdentityHashesOnce(storage, config)
    .catch(err => logger.error('Failed to key the stored hashes of the identity checks; the next boot tries again', { error: String(err) }));
  // What the shared anonymous agent wrote outside its namespace before its token was refused there is
  // named on the Security page, one entry per record, nothing changed (services/incident/anonymous-principal-records.ts).
  await reportAnonymousPrincipalRecordsOnce(storage, config)
    .catch(err => logger.error('Failed to look for the records the shared anonymous agent wrote; the next boot tries again', { error: String(err) }));
  // The copies of an app's agent face that the aimeat-agentface library wrote into the memory of
  // accounts that do not own the app are named on the Security page, one entry per app, nothing
  // changed (services/app/stray-agent-faces.ts).
  await reportStrayAgentFacesOnce(storage, config)
    .catch(err => logger.error('Failed to look for the agent face copies in the memory of accounts that do not own the app; the next boot tries again', { error: String(err) }));
  // Every existing app gets its stable id, and the live grants to apps that no longer exist are
  // revoked, each logged (services/app-space/id-migration.ts). Awaited: the app space keys on the id.
  await assignAppIdsOnce(storage, config)
    .catch(err => logger.error('Failed to give the apps their stable ids; the next boot tries again', { error: String(err) }));
  // The schedules account erasures before 2026-10-25 left are named on the Security page, one entry
  // per schedule, nothing changed (services/incident/erasure-leftover-schedules.ts).
  await reportErasureLeftoverSchedulesOnce(storage, config)
    .catch(err => logger.error('Failed to look for the schedules older account erasures left; the next boot tries again', { error: String(err) }));
  // The workspaces account erasures before 2026-12-05 left without a manifest are named on the
  // Security page, one entry per workspace whose shape its records show, nothing changed
  // (services/workspace/operations/lost-workspaces.ts). Not awaited: the finder reads every workspace's rows,
  // and no request needs its answer, so it runs in the background once the node listens.
  queueAfterListen('lost workspaces', () => reportLostWorkspacesOnce(storage, config));
  // What removed ecosystem apps and their subscriptions left in accounts erased before 2026-12-25 goes,
  // only under a name no account holds (services/ecosystem/erased-account-apps-once.ts). Not awaited: it
  // reads every column an app is named in, and no request needs its answer.
  queueAfterListen('apps of erased accounts', () => clearAppsOfErasedAccountsOnce(storage, config));
  // The pacing amounts of listings and contracts stored before 2027-01-02 leave their price fields
  // (services/exchange/pacing-form-once.ts). Not awaited: the readers take either form.
  queueAfterListen('pacing amounts', () => storePacingApartOnce(storage, config));
  // Every pinned interface version of a sold app tool or data package is kept where only the node writes,
  // so a contract signed before the update is held to the version as it stands now
  // (services/app-record/frozen-interfaces.ts). Awaited, so no version is written again before its copy is made.
  await freezeInterfaceVersionsOnce(storage, config)
    .catch(err => logger.error('Failed to keep the pinned interface versions of sold tools; the next boot tries again', { error: String(err) }));
  // The Agent v2 tasks, turns and push targets of agents and ecosystem apps deleted before 2026-12-13
  // are cleared, only where no record of the principal exists (services/agent/v2-orphan-rows.ts).
  // Awaited, so no principal created under an old name meets the old rows first.
  await closing.run({ key: V2_ORPHAN_ROWS_KEY, what: 'clear the Agent v2 rows of deleted agents', run: () => clearRemovedPrincipalsV2Once(storage, config) });
  // The schema locks of accounts erased before 2026-11-08 take one erasure pseudonym per name; a lock
  // older than the account that holds its name now is named on the Security page, nothing changed
  // (services/csm/erased-lock-holders.ts). Awaited, so no request meets a later holder of the name as a lock's holder.
  await closing.run({ key: ERASED_LOCK_HOLDERS_KEY, what: 'move the schema locks of older account erasures', run: () => moveErasedLockHoldersOnce(storage, config) });
  // The group threads that name an account erased before 2026-12-22 lose the name, and a member whose
  // name was somebody else's when the thread was written in is named on the Security page
  // (services/conversation/erased-members.ts). Awaited, so no request meets a later holder of the name as a member.
  await closing.run({ key: ERASED_GROUP_MEMBERS_KEY, what: 'clear erased accounts from the group threads', run: () => clearErasedGroupMembersOnce(storage, config) });
  // The schema locks under csm. that an account other than the CSM's registering account holds since
  // before 2026-11-08 go to that account, or to an erasure pseudonym; no lock's content changes
  // (services/csm/csm-lock-holders.ts). After the step above, whose pseudonyms it leaves as they are.
  await moveCsmLockHoldersOnce(storage, config)
    .catch(err => logger.error('Failed to move the older schema locks under csm. to the CSMs\' registering accounts; the next boot tries again', { error: String(err) }));
  // The schema locks ordinary accounts set before 2026-12-25 govern their own accounts' records from now
  // on (services/schema-lock/move-to-accounts.ts). After the two steps above, which decide whose an
  // older lock is, and awaited, so no write meets another account's lock.
  await moveLocksToAccountsOnce(storage, config)
    .catch(err => logger.error('Failed to move the schema locks of ordinary accounts to their own records; the next boot tries again', { error: String(err) }));
  // The people registered to apps and what they keep move from memory records to their own tables
  // (services/app-parties/move-to-tables.ts). Awaited: the service reads only the tables, so a request
  // before the move would find nobody registered.
  await moveAppPartiesToTablesOnce(storage, config)
    .catch(err => logger.error('Failed to move the people registered to apps to their tables; the next boot tries again', { error: String(err) }));
  // The members, build rights, invitations, scope allowances, internet openings, grants and registered
  // people of apps that are gone are removed (services/app/gone-app-rights-once.ts). After the step above,
  // whose tables it clears too, and awaited, so nobody makes an app of the same name first.
  await closing.run({ key: GONE_APP_RIGHTS_KEY, what: 'remove the rights on apps that no longer exist', run: () => removeRightsOfGoneAppsOnce(storage, config) });
  // The workflow runs still held as memory keys move to the run table, on every start; what cannot move
  // on evidence stays and is named on the Security page once (services/workflow/run-table-move.ts).
  // Awaited, so this process's engine resumes (background-jobs.ts) only after the move. Another node
  // process on the same database may still save a run meanwhile: run-store.ts writes on the version it
  // read, so such a save lands on the moved row and never brings a binned key back.
  await moveRunsToTable(storage, config)
    .catch(err => logger.error('Failed to move the workflow runs to their table; the next boot tries again', { error: String(err) }));
  // The capabilities stored with a visibility word the node does not know are set to private, which
  // changes no reach, and each owner is told (services/capabilities/visibility-words.ts).
  await settleUnknownCapabilityVisibilityOnce(storage, config)
    .catch(err => logger.error('Failed to look for the capabilities with an unknown visibility word; the next boot tries again', { error: String(err) }));
  // The platform-fee records an account or an agent wrote into its own memory before the prefix was
  // service-owned are left out of the dashboard's money fees; the ones nothing decides are named on the
  // Security page (commerce/platform-fee-writers.ts). Nothing is deleted.
  await markPlatformFeeWritersOnce(storage, config)
    .catch(err => logger.error('Failed to look for the platform-fee records other writers wrote; the next boot tries again', { error: String(err) }));
  // The revenue splits and share bookings that account erasures from before 2026-12-23 left under a freed
  // name: settled on the node's list of erasures and the registration times (commerce/commerce-erasure.ts).
  // Awaited, so no sale divides a later holder's revenue by an earlier holder's split.
  await closing.run({ key: OLDER_ERASURES_KEY, what: 'settle the revenue splits of older account erasures', run: () => settleCommerceOfOlderErasuresOnce(storage, config) });
  // The accountant grants from before grant times were kept, whose holder the estimate cannot place,
  // are asked of the client with one press; each works as before until answered
  // (services/finance/accountant-grant-ask.ts).
  await askUncertainAccountantGrantsOnce(storage, config)
    .catch(err => logger.error('Failed to look for the older accountant grants to ask about; the next boot tries again', { error: String(err) }));
  // The memory spaces that declare writeRole "owner" or "admin" and that members who do not meet it
  // already wrote into keep working as before, each named on the Security page for the operator's
  // decision; every other space takes the rule at once (services/workspace/operations/write-role-hold.ts).
  // Awaited, so no member meets the refusal before the hold exists.
  await holdMemberWrittenSpacesOnce(storage, config)
    .catch(err => logger.error('Failed to look for the workspace spaces members already write into; the next boot tries again', { error: String(err) }));
  // The package grants written before grants recorded the node's key are bound to it on positive
  // evidence; the rest are not served and are named on the Security page
  // (services/packages/sale/package-grant-key-migration.ts). Awaited, so no pull meets a grant the
  // step has not looked at.
  await bindPackageGrantKeysOnce(storage, config)
    .catch(err => logger.error('Failed to bind the older package grants to their node keys; the next boot tries again', { error: String(err) }));
  // Every package grant not yet written from AIMEAT groups moves into a one-member group, with no
  // change in what any node is served, and every grant is written again from the groups
  // (services/packages/distribution/distribution-migration.ts). After the key step, so a grant moves
  // with the key it was bound to; awaited, so no pull meets a grant the step has not looked at.
  await startDistribution(storage, config)
    .catch(err => logger.error('Failed to move the package grants into AIMEAT groups; the next boot tries again', { error: String(err) }));
  // The skills a package install published on PostgreSQL before 2026-12-05 name an install id no record
  // has; each one listed by exactly one install of its package takes that install's id, so removing the
  // install removes it (services/packages/install/package-skill-tags.ts). Awaited, so no removal meets an old tag.
  await retagPackageSkillsOnce(storage, config)
    .catch(err => logger.error('Failed to put the install ids into the older package skills; the next boot tries again', { error: String(err) }));
  // On a store place (site.purchase_plan set) every agent that has not had the place's default gets it
  // now, once per agent, so a token mint only copies the record (services/agent/place-agent-scopes.ts; codebase
  // analysis 2026-11-03, decision 8b of 2026-11-05). Last, so no step above sees a list it widened;
  // awaited, so no agent's first token after the update meets a record without the words. Off a store
  // place it gives nothing, and the holder of a computer's connection is brought back to its two words.
  await givePlaceDefaultToEveryAgent(storage, config)
    .catch(err => logger.error('Failed to give the store place\'s default to the existing agents; the next boot tries again', { error: String(err) }));
  // An operator service the operator switched off, removed or narrowed while the node was down: its
  // agents lose their credentials and go, or are narrowed (services/operator-services/sweep.ts). A node
  // that never had an operator service reads one key prefix and finds nothing.
  await sweepOperatorServices({ storage, config })
    .catch(err => logger.error('Failed to sweep the operator services; the next boot tries again', { error: String(err) }));
  // A permission the node stopped letting owners give to every AI while it was down leaves the agents that
  // got it that way, and one it lets again goes back (services/ai-standing/node-switch.ts). Every start;
  // a node where nobody used "Allow always" reads one key and finds nothing.
  await syncStandingAccounts({ storage, config })
    .catch(err => logger.error('Failed to bring the agents in line with the "Allow always" settings; the next boot tries again', { error: String(err) }));
  // The allowance on the node's shared AI key moves from each account's own memory, where the account
  // holder could write it, into the account's service namespace, with the value it has
  // (services/ai/allowance.ts). Awaited, so no AI call is priced against a record that is being moved.
  await moveAllowancesOnce(storage, config)
    .catch(err => logger.error('Failed to move the AI allowances into the service records; the next boot tries again', { error: String(err) }));
  // The publish requests move the same way: the owner could write who answers a question and what is
  // approved into its record (services/publish-requests/records.ts). Requests that wait stay waiting.
  await movePublishRequestsOnce(storage, config)
    .catch(err => logger.error('Failed to move the publish requests into the service records; the next boot tries again', { error: String(err) }));
  // An AI key goes only to the hosts it was given for (services/ai/key-binding.ts). A key stored before
  // that rule names none, so it gets the ones its provider sends to now. Awaited, so no memory write
  // can change a provider's address before its key is bound.
  await bindStoredAiKeysOnce(storage, config)
    .catch(err => logger.error('Failed to bind the stored AI keys to their addresses; the next boot tries again', { error: String(err) }));
  await bindDecisionModelKeysOnce(storage, config)
    .catch(err => logger.error('Failed to bind the stored decision model keys to its address; the next boot tries again', { error: String(err) }));
  // What agents removed before 2026-12-22 had been given by name is cleared, only for a GAII no agent
  // has, and a removal that stopped halfway is finished (services/agent/clear-removed-agent-grants-once.ts).
  // After the erased members of the group threads, because a removed agent's place in a group goes to its
  // owner, and after the publish requests, whose waiting questions it closes; awaited, so no agent created under an
  // old name meets the old entries first.
  await closing.run({ key: REMOVED_AGENT_GRANTS_KEY, what: 'clear what removed agents had been given by name', run: () => clearRemovedAgentGrantsOnce(storage, config) });
  // A held schedule instruction whose schedule is gone is removed: a delete or an erasure before
  // 2026-12-23 left it under the node's own namespace (services/schedule/forget.ts). Every start; a node
  // where no instruction ever waited reads one key prefix and finds nothing.
  await removeOrphanInstructionHolds(storage, config.nodeId)
    .catch(err => logger.error('Failed to remove the held instructions of deleted schedules; the next boot tries again', { error: String(err) }));
  // The accounts that a restore brought back and that were erased after the backup was made are erased again
  // (services/owner/erasure-after-restore.ts). The restore reserved their names, so nothing opens with them.
  await finishErasuresAfterRestore(storage, config)
    .catch(err => logger.error('Failed to erase again the accounts that were erased after the restored backup; they open nothing, and the next boot tries again', { error: String(err) }));
  // The throwaway accounts the node's playtest made and a run that did not finish left behind are
  // erased, and the node's list of them removed (services/owner/retired-playtest-members.ts). The
  // playtest is gone, so no later run does it. A node that never ran one reads one key.
  await eraseRetiredPlaytestMembers(storage, config)
    .catch(err => logger.error('Failed to erase the accounts the retired playtest left; the next boot tries again', { error: String(err) }));
  // The owners of the companies whose confirmed signatories an obliged organisation can already look up by the
  // business id are told once, and told where to stop it (services/company-verification/signatory-lookup.ts).
  await tellSignatoriesShownOnce(storage, config)
    .catch(err => logger.error('Failed to tell the owners that their signatories can be looked up; the next boot tries again', { error: String(err) }));
  // The classification labels of workspace rows move from a key with the space's display name to the
  // row's own address (services/classification/row-address-move.ts). Awaited, because the reads look
  // only at the address: a labelled row must not be served before its label is there. It waits a short
  // time for another process that runs the move, and tells the operator when it did not finish.
  await moveRowLabelsBeforeServing(storage, config);
  // The AI rules the project template wrote, which nobody chose, leave the manifests that still hold
  // them unchanged (services/workspace/operations/template-policy-drop.ts): they made an agent's acts wait.
  await dropTemplatePolicyOnce(storage, config)
    .catch(err => logger.error('Failed to clear the AI rules of the project template; the next boot tries again', { error: String(err) }));
  // The data map of an app that is not open to anyone was stored as a public record before 2026-12-24
  // (services/data-map/close-maps-once.ts). Awaited, so no memory read meets such a record first.
  await closing.run({ key: CLOSED_APP_MAPS_KEY, what: 'make the data maps of closed apps private', run: () => closeMapsOfClosedAppsOnce(storage, config) });
  // The page layout of such an app was stored as a public record before 2026-12-27
  // (services/app-ui/close-layouts-once.ts). Awaited, for the same reason.
  await closing.run({ key: CLOSED_APP_LAYOUTS_KEY, what: 'make the page layouts of closed apps private', run: () => closeLayoutsOfClosedAppsOnce(storage, config) });
  // A skill that was made private before 2026-12-26 left the copies of its older versions open
  // (services/skill/versions-close-once.ts). Awaited, so no memory read meets such a copy first.
  await closing.run({ key: CLOSED_SKILL_VERSIONS_KEY, what: 'close the older versions of skills that were made private', run: () => closeVersionsOfNarrowedSkillsOnce(storage, config) });
  // From this time the approval gate's decision rows have a key only the node writes; the rows from before
  // keep their verdict in the approvals export (services/workspace/operations/decision-archive.ts).
  // Awaited, so no decision written while the node serves is taken for one from before.
  await markDecisionRowsOnce(storage, config)
    .catch(err => logger.error('Failed to record from when the approval gate writes its own decision keys; the next boot tries again', { error: String(err) }));
  // The page layouts were stored as public records before 2026-12-26, and the text of a block that left
  // the front page stayed public (services/surface-layout/close-records-once.ts). Awaited, so no memory
  // read meets such a record first.
  await closing.run({ key: CLOSED_LAYOUT_RECORDS_KEY, what: 'close the page layouts and the texts the front page does not show to the plain memory reads', run: () => closeLayoutRecordsOnce(storage, config) });
  // The outsider accounts that another party opened again after their last day, before 2026-12-26, are
  // named to the operator once; none is closed (services/account/external-open-once.ts). A node that
  // never had an outsider reads one key prefix.
  await reportOpenExternalsOnce(storage, config)
    .catch(err => logger.error('Failed to name the outsider accounts open past their last day; the next boot tries again', { error: String(err) }));
  await closing.settle();
}

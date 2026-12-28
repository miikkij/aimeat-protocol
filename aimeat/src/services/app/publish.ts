/**
 * @file src/services/app/publish.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description THE one act of publishing an app version. Three doors lead here — `POST /v1/apps`
 *   (inline base64), the presigned upload completion (`PUT /v1/upload/:token`, utype `app`), and
 *   `POST /v1/apps/:owner/:filename/publish-draft` — and after this file they differ only in how
 *   they OBTAIN the bytes and how they SHAPE their response. Everything between those two points
 *   happens exactly once, here.
 *
 *   WHY THIS FILE EXISTS. The three doors were written separately and drifted, repeatedly, in the
 *   direction nobody notices: whatever the newest door forgot. The presigned door — the one the
 *   guidance tells every agent to use for anything over ~1 KB — never wrote a change-log entry,
 *   never announced, never fired the public feed, never emitted `apps` to the live channel and
 *   never enforced the per-owner quota. The draft door never provisioned the app's subdomain and
 *   silently dropped `priceMorsels`, `licenseType` and the per-locale `descriptions`, because a
 *   draft manifest cannot express them and it published the draft manifest verbatim — so promoting
 *   a draft turned a paid app free. Provenance went missing at a forgotten door in Phase 4 and
 *   again in Phase 5. A shared function is the only fix that survives the next door.
 *
 *   THE CARRY-FORWARD RULE, IN ONE PLACE. `undefined` in `requested` means "the caller did not
 *   mention this", and every such field is taken from the live app. It never means "clear it".
 *   Clearing is explicit: `toll_morsels: 0`, `cortex: { agents: [] }`. That rule was written out
 *   three times with three different field lists, which is how an update came to rename five live
 *   apps to their own filenames in the public catalogue.
 *
 *   WHAT DELIBERATELY STAYS AT THE DOOR: the screenshot (only the inline body carries one), the
 *   draft-slot clear, the MCP resource notification, and each door's response document — those are
 *   published contracts, and unifying them would be an API break dressed up as a refactor.
 * @structure
 *   - PublishAppInput / PublishAppResult / PublishAppRefusal — the contract
 *   - publishApp(storage, config, input) — strip the node's serve marks → resolve version → quota →
 *     ARTIFACT CHECK → spec check → carry forward → lint → stamp → store → subdomain → change log →
 *     announce → feed
 * @usage
 *   const out = await publishApp(storage, config, {
 *     ownerName, ownerGhii, callerGaii, filename, data, mimeType: 'text/html',
 *     requested: { name, description, category, tags, icon },
 *     accessCode: { mode: 'carry' }, source: 'presigned',
 *   });
 *   if ('refusal' in out) return res.status(out.refusal.status).json(error(...));
 * @version-history
 *   2026-12-28 — An app a package update puts in the place of the one it deleted keeps what a republish keeps
 *     (`replaced`; security review portion 87).
 *   2026-12-28 — A new app whose data model is only read, on a page that saves, is refused with what to write; an app
 *     whose live version is one already is not (internal/data-model-owed.ts).
 *   2026-12-27 — A new app that keeps data declares its data model or says why it has none: the first publish
 *     marks the app, and every publish of it without one is refused, the first too (internal/data-model-owed.ts, owed-gate.ts).
 *   2026-12-27 — The app limit is asked of quota/install-quotas.ts, as a fork asks it (consumer accounts phase 6).
 *   2026-12-27 — A first version under the name of an app that was removed gives its tool list and listings
 *     back (internal/records-after-version.ts, with the step that closes the map and the layout). The
 *     similar apps in the answer carry the content risk marks of other accounts' words.
 *   2026-12-27 — A version that closes the app makes its page layout's record private too (security review U4, decision 8).
 *   2026-12-27 — The data map follows the stored hide only, not one that ends with a decision (consumer accounts phase 5).
 *   2026-12-26 — The data map of an app the operator hid stays private through a new version, and the app is read
 *     again after the store for it (security review portion 72, F-3785c13f85).
 *   2026-12-26 — The result carries `openTo`: who may open the app.
 *   2026-12-26 — A version of an app with obfuscation on is obfuscated from its publish on (protect-at-publish.ts).
 *   2026-12-26 — An app only its owner opens keeps its content reasons to its owner (shareable).
 *   2026-12-26 — The app's stable id is compared at the write too: a first publish from a draft that moved to
 *     another owner meanwhile answers 409 APP_CHANGED. The provenance record is stored with the version, so a
 *     refused publish leaves none, and a builder of another account is held like the owner (security review
 *     portion 60).
 *   2026-12-25 — A version is stored only while the owner's account stands (services/account/late-write.ts):
 *     one erased while the publish ran answers 410 ACCOUNT_GONE (security review portion 60).
 *   2026-12-25 — A first publish reads the name again at the write: an app that arrived under it meanwhile (a
 *     takeover, another publish) answers 409 APP_CHANGED (security review portion 60, F-f324b0eba6).
 *   2026-12-25 — A version that closes the app makes the owner's own data map private with it.
 *   2026-12-24 — An app's data model (services/app-model/data-model.ts) is read: one that does not parse is
 *     refused (APP_MODEL_INVALID), the answer says what the version changed in it, and the data map is
 *     made from it when nobody wrote one (wish-atelier-taso-2-tietomalli-ensin-komponentit-siihen-kytkettyn).
 *   2026-12-20 — After a publish, the versions past the operator's keep count or age limit are removed
 *     (services/app/version-retention.ts).
 *   2026-12-17 — The row read at the write is getAppForWrite, which on PostgreSQL holds the app's write
 *     lock to the commit, so a settings change, a delete or a transfer cannot commit between that read
 *     and the new version row and then miss the row (F-34f87f51fd, the PostgreSQL half).
 *   2026-12-17 — The new version keeps the operator's search block (it was dropped, so a republish or a
 *     rollback put a blocked app back in search; F-40d0b32454), and takes the carried columns and the
 *     owner's manifest settings from the row read again inside the transaction, so an operator hide or
 *     an owner's code, listing, audience or settings change made while the publish ran is kept
 *     (services/app/publish-carry.ts; F-34f87f51fd, remark 9). An update whose app left the owner
 *     meanwhile stores nothing, 409 APP_CHANGED (coherence C4).
 *   2026-12-17 — A published page with a password field or hidden code is signalled to the usage
 *     watch (services/usage-watch/app-signal.ts; kind 7).
 *   2026-12-17 — The exposure of a first publish is publish-gate.ts firstStoreExposure, which the fork and
 *     a backup restore share; a republish whose explicit `access_code` removes the code asks the label's
 *     cap and the publish gate as the settings route does (gateRepublishExposure; secaudit 2026-12,
 *     portion 24, F-373b133daf).
 *   2026-12-17 — The owed gate refuses a builder of another account only for what a builder can write
 *     (owed-gate.ts splitOwed); the data map, the bound skill and the description for AIs are told to
 *     the owner in one notice after the version is stored, and named in next_steps.owner_owes
 *     (decision a of security review portion 23). The owner's own publish is refused as before.
 *   2026-12-16 — The register meta is read with metaMatchAfterName (utils/html-tag-scan.ts), not a
 *     pattern that ran `[^>]*` twice per tag (secaudit 2026-12, portion 23). Same answer.
 *   2026-12-16 — The result carries `listing` (listed, community, unlisted) beside `parked`, so every
 *     publish answer can say where the app is listed without the older two-state flag.
 *   2026-12-12 — After the version is stored, feedback marked fixed for the next version learns it,
 *     and the people who gave it are told (services/app/feedback-ops.ts stampPendingFixes).
 *   2026-12-12 — The AI functions the app names in its meta: the answer says which run for its users through it (function-use.ts).
 *   2026-12-08 — A warning when the page carries its pictures or game data inline (inline-data.ts).
 *   2026-12-04 — next_steps is told the version this publish made and the source it replaced, so it
 *     can say where the app's Cultivar parts stand and what the version removed (cultivar/copies.ts).
 *   2026-12-03 — A new HTML app whose name is not a valid subdomain label is refused, 400
 *     APP_NAME_INVALID with a suggested name (services/app/new-app-name.ts); not a package install.
 *   2026-11-26 — The owed gate reads the design spec's open acceptance criteria, and next_steps counts
 *     them (acceptance-criteria.ts).
 *   2026-11-26 — Source `rollback` (services/app/rollback-ops.ts) is not held to the owed-documents gate;
 *     every byte check still holds.
 *   2026-11-24 — An update of an app that lacks its design spec, its data map (when it keeps data), its
 *     bound skill and agent face (not on proto or a presentation) or the update's roadmap line is
 *     refused, APP_OWES_ITEMS, under apps.owed_on_publish = refuse (owed-gate.ts).
 *   2026-11-22 — The app's `aimeat-tour` block is parsed into `manifest.tour` (services/app/tour.ts), a
 *     broken one refused with APP_TOUR_INVALID; a new version keeps the owner's `tourInviteOff`.
 *   2026-11-21 — A publish that names no display version takes the page's <meta name="aimeat-app-version">;
 *     with neither, a label carried over changed bytes is a warning in artifactWarnings (services/app/internal/version-label.ts).
 *   2026-11-21 — artifactWarnings also carries the grid-track mobile hint as a finding with its curated pitfall.
 *   2026-11-20 — Whether the file is an HTML app (the subdomain and the announcement) is isHtmlAppFile.
 *   2026-11-20 — The app name and the data-map id come from services/app-record/app-ref.ts (appDisplayName /
 *     appDataMapId) instead of a regex of this file's own; no change in behaviour.
 *   2026-11-11 — A publish that states no cortex.agents reads the page's aimeat-crews block, the one a
 *     package install reads; a block that cannot be used, a block that differs from the request, and
 *     a definition that names tools and asks for no permissions are named in the publish hints
 *     (services/app-bundled-crews.ts decideBundledCrews).
 *   2026-11-06 — A new version keeps the owner's `about`, the text about the app (TARGET-093).
 *   2026-12-25 — The tools an app's data model offers go into its tool manifest (services/app-model-tools/store.ts).
 *   2026-11-06 — A publish announces the app to IndexNow only when it has a description of its own
 *     (appSeoListable, TARGET-089 Y2).
 *   2026-10-31 — A new version keeps the owner's `screenshotPublic` (secaudit2026oct31w2 round 10, W2-12).
 *   2026-10-27 — A version published through an app's grant also names that app (`publishedByApp`), and the owner hears of it when the app is another author's (services/app-published-by-app.ts; secaudit2026oct26).
 *   2026-10-25 — Every version's manifest names who published it (`publishedBy`), so the owner's own app asks the owner before a version another account published gets a permission the owner's grant lacks (services/app/own-app-consent.ts; secaudit2026oct22).
 *   2026-10-25 — The aimeat-intake declaration is read from the bytes (services/app-intake-forms.ts): a form the publisher does not manage refuses the publish, a form the code calls undeclared is a warning, and the forms go on the manifest. A new version of an app open to the internet is handed to services/internet-opening/. The input types (RequestedManifest, PublishAppInput, PublishAppRefusal) moved unchanged to app-publish-types.ts (line limit) and are re-exported.
 *   2026-10-22 — The delegated-settings check moved unchanged to app-publish-delegate.ts (line limit), which also refuses a developer of another account without the full right who adds the ?format=md declaration or changes which extension action it names (secaudit 2026-10, r54).
 *   2026-10-19 — A display version the caller states is refused when it breaks the one rule (services/app-display-version.ts); a carried one is not re-judged (wish-the-app-draft-tools-can-set-the-display-version).
 *   2026-10-18 — The data-map stamp is checked against the scopes the version declares, so an app asking for organism:invite whose map does not say it invites people is stamped with DATAMAP_INVITES_UNSTATED (wish-datakarttaan-ja-agentin-kuvaukseen-tieto-kutsuista-ja-tilien).
 *   2026-10-18 — A first publish's default exposure is narrowed to the app's label's audience cap
 *     before the publish gate (capFirstPublishExposure; plan doc-mvdipuyqraas, L3.5).
 *   2026-10-18 — A published app's name and description meet the detection rules written for apps (plan doc-mvdipuyqraas, L1.6).
 *   2026-10-18 — The board post and the public feed announce a version only when the app is really public (listed, open to anyone, no access code); the board post moved to services/app-announce.ts (Jouni's ruling, plan doc-mvcn6c7e4e5q).
 *   2026-10-18 — `publishGate`: a first publish the node's defaults make public, by a caller the owner is asked about, is stored unlisted and files a request to list it (`publishAsked`; services/app-publish-gate.ts, plan doc-mvcn6c7e4e5q V4). provenanceModelFindings moved to app-ai-model-hints.ts.
 *   2026-10-18 — The live channel hears which app got which version (emitAppVersion), so an open page of it reloads.
 *   2026-10-18 — sanitizeDescriptions moved to app-publish-helpers.ts unchanged (line limit).
 *   2026-10-17 — The exposure of a version (listing, forking, code, who may open it) comes from publishExposure: carried from the live version, or the node's new-app defaults on a first publish (V2.4).
 *   2026-10-11 — requested.priceMorsels is tollMorsels, the app's pacing amount, carried forward the same way.
 *   2026-10-10 — nextSteps is told how the data map and the design spec stand (app-publish-next-steps.ts).
 *   2026-10-08 — The board announcement post carries a provenance record of its own text (aiprov D13).
 *   2026-10-08 — The app's provenance record states `mediaKind: code` and the app's MIME type.
 *   2026-10-02 — The design spec's stamp is copied onto the new manifest, and `designSpecHint` says
 *     when a shared app has no spec or this version moved past the one it was written against
 *     (services/app-design-spec.ts). A hint, never a refusal.
 *   2026-10-02 — `<meta name="aimeat-format-md">` is read into `manifest.formatMd`, refused with
 *     APP_FORMAT_MD_INVALID when it names an extension the owner did not install or an action it lacks.
 *   2026-10-02 — The app's `aimeat-workspace` declaration is parsed into `manifest.workspaces`, each
 *     manifest and schema checked as provisioning takes it; one that cannot be used is refused, 422
 *     APP_WORKSPACE_INVALID (services/app-workspaces.ts).
 *   2026-09-28 — The app's `aimeat-config` declaration is parsed into `manifest.configSchema`, and one
 *     that cannot be used is refused, 422 APP_CONFIG_SCHEMA_INVALID (services/app-config.ts).
 *   2026-09-28 — An app a managed package install owns is refused a new version (409
 *     MANAGED_BY_PACKAGE, services/managed-install/package-managed.ts) unless the package itself registers it.
 *   2026-09-28 — A declared model the catalogue does not know is a hint (app-ai-model-hints.ts; System 2 plan, V5).
 *   2026-09-26 — A provenance declaration the caller may not make (no provenance:write) is refused
 *     above the dry-run return, 403 SCOPE_DENIED with the held scopes (bbfbeca149de): the mint threw
 *     it below the return, so a dry run answered "would pass" to a publish that then refused.
 *   2026-09-26 — A declared ai_provenance that names no model earns the `provenance-without-model`
 *     hint: a GPT-6 build of material-lab published a record that read only "Served by openai".
 *   2026-09-24 — A new app's missing description is refused above the dry-run return
 *     (bbfbeca149de), so a dry run answers what the real publish answers.
 *   2026-09-19 — A build that left the Atelier track is named in the publish hints
 *     (services/app-track-drift.ts): the Atelier token carried with a Classic app, or a NEW app on
 *     Classic. Warnings, never a refusal.
 *   v1.10.0 — 2026-09-13 — A served copy is stored as its source (the developer's decision): the
 *     node's own serve marks are removed first (services/app-serve-marks-strip.ts), so the lints, the
 *     AI posture, the provenance hash, the stored bytes, the size and the dependency map all read
 *     the author's bytes, and the result names what was removed in `servedMarksRemoved`. Measured
 *     before the change on a served copy of an app that asks for ai:use and discloses nothing: the
 *     node's own visible label read as the app's disclosure and hid the gap.
 *   v1.9.1 — 2026-09-11 — The IndexNow notice goes through announceApp: each host under its own key,
 *     and the app stamped with when it was last told.
 *   v1.9.0 — 2026-09-05 — The declared register travels to the publish response beside the track,
 *     so an Atelier app is told which genre page it has to stand beside
 *     (wish-atelier-always-excellent, part 4).
 *   v1.8.0 — 2026-09-03 — A publish refreshes the dependency map from the published source.
 *   v1.7.0 — 2026-08-29 — `legal` (the app's own pages) carries forward on a republish.
 *   v1.6.0 — 2026-08-29 — `marks`, `authorship` and `authorshipLog` carry forward on a republish.
 *   v1.5.0 — 2026-08-27 — The build track (TARGET-074): `<meta name="aimeat-track">` in the app's
 *     head is parsed into `manifest.track` and carried forward on silent updates, so a later edit
 *     session loads the guide the app was built with instead of mixing Classic and Atelier.
 *   v1.4.0 — 2026-08-25 — The publish writes the map DOCUMENT as well as stamping the summary.
 *     The stamp names a key, and with nothing at that key every surface that opens a map said "no
 *     data map yet" about an app it had just stamped. Best-effort: a publish that already happened
 *     must not fail because a side record could not be stored.
 *   v1.3.0 — 2026-08-24 — The data map (TARGET-073): the node drafts where this app puts what
 *     from the permissions it asks for and the document its owner wrote, stamps the SUMMARY on the
 *     manifest beside `aiPosture`, and WARNS rather than refusing. Refusing would break the next
 *     publish of all 169 apps already on the node, and a map is a statement about storage rather
 *     than a property of the bytes.
 *   v1.2.0 — 2026-08-11 — Three additions, all on the shared path so no door can miss them: the
 *     ARTIFACT CHECK (services/app-artifact-lint.ts) refuses a publish whose inline script does not
 *     parse or whose asset URL this node answers 404 for — the first thing here that blocks, because
 *     both are proof the app cannot run rather than an opinion about it; the build-spec check
 *     (services/app-spec-gate.ts) reports whether the publisher carried the current spec token, and
 *     records an owner-declared skip on the change-log line; and `nextSteps` moved in from mcp/apps.ts
 *     so the agent-face and bound-skill reminder reaches every door instead of MCP-inline only.
 *   v1.1.0 — 2026-08-02 — The app's declared `public-interest` reaches the disclosure decision.
 *     It was parsed into the posture and then never passed, so every publish fell to the
 *     over-label default and recorded the statutory basis. Tri-state: `observed` (the author
 *     said nothing) stays unstated rather than becoming a `no`.
 *   v1.0.0 — 2026-08-01 — TARGET-058 Phase 8 step 0a. Extracted from routes/apps/publish.ts,
 *     routes/upload.ts and routes/apps/drafts.ts, which each held a partial copy of it.
 */
import { classifyContainerAfterWrite } from '../classification/classify-on-write.js';
import { appTarget } from '../classification/containers.js';
import { accountOf } from '../app-members/members.js';
import { effectiveDevLevel, mayAct, isSharedApp } from '../app-rights/dev-grant.js';
import { roadmapGate, addRoadmapEntry, roadmapStamp } from './roadmap.js';
import { stampPendingFixes } from './feedback-ops.js';
import { pruneAppVersions } from './version-retention.js';
import { readAppDesignSpec, designSpecStamp, designSpecHint } from './design-spec.js';
import { dataModelItem, owedMissing, owedRefusal, splitOwed, tellOwnerOwed, withOwnerOwes, type OwedItem } from './internal/owed-gate.js';
import { dataModelFindings, modelGap } from './internal/data-model-owed.js';
import { isAtelier2 } from '../app-record/atelier-version.js';
import { randomBytes } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage, AiProvenanceRecordRow, AppManifest, AppManifestCortex, AppListing } from '../../storage/interface.js';
import { appListingOf } from '../../storage/interface.js';
import { emitAppVersion } from '../event-bus.js';
import { isAnnounceable, postAppBoardAnnouncement, recordAppActivity } from './announce.js';
import { recordAccountEvent } from '../account/events.js';
import { accountsNow } from '../account/late-write.js';
import { appQuotaRefusal } from '../quota/install-quotas.js';
import { provenanceForWrite, provenanceDeclarationRefusal, storeHeldProvenance } from '../ai-provenance/provenance.js';
import { sanitizeDescriptions } from './internal/publish-helpers.js';
import { lintAppAiDisclosure, type AppAiLintResult } from './ai-posture.js';
import { functionUseHints } from './internal/function-use.js';
import { unknownModelHints, provenanceModelFindings } from './internal/ai-model-hints.js';
import { lintAppArtifact, loadsAtelierKit } from './artifact-lint.js';
import { type AppArtifactFinding } from '../app-record/artifact-finding.js';
import { stripServedMarks, type ServedMarkRemoval } from './serve-marks-strip.js';
import { parseAppModel } from '../app-model/data-model.js';
import { modelReport, type ModelReport } from './data-model-report.js';
import { mapFromModel, modelAppHandsOut, modelAppInvites, modelAppVisits, followsModel } from '../data-map/data-map-from-model.js';
import { evaluateSpecCheck, type AppSpecCheck } from './internal/spec-gate.js';
import { buildAtelierSpecToken } from '../builder/atelier-prompt.js';
import { trackDriftFindings } from './internal/track-drift.js';
import { oneLanguageFindings } from './internal/language-default.js';
import { gameFrameFindings } from './internal/game-frame.js';
import { inlineDataFindings } from './internal/inline-data.js';
import { genreForkFindings } from './internal/genre-fork.js';
import { handRolledFindings } from './hand-rolled.js';
import { levelFindings } from './internal/build-level.js';
import { recordBookParts } from './internal/book-parts.js';
import { otherAppNow } from './internal/other-app-now.js';
import { buildPublishNextSteps } from './internal/publish-next-steps.js';
import { appDisplayVersionRefusal } from './display-version.js';
import { pageDisplayVersion, versionLabelFindings } from './internal/version-label.js';
import { mapIsClosed, readAppDataMap, storeMapFromModel } from '../data-map/data-map-store.js';
import { recordsFollowVersion } from './internal/records-after-version.js';
import { publishModelTools } from '../app-model-tools/store.js';
import { forgetOwnerAppKeyPrefixes } from '../data-map-record/declared-key-prefixes.js';
import { stampFor } from '../data-map/data-map-check.js';
import { parseAppScopes } from '../subdomain/protected-resource.js';
import type { DataMap, DataMapStamp } from '../data-map-record/data-map-types.js';
import { gridTrackFindings, lintAppHtmlForMobile } from '../../utils/app-mobile-lint.js';
import { invalidateProtectionCache } from '../../utils/app-protect.js';
import { startAppObfuscation } from './internal/protect-at-publish.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import { metaMatchAfterName } from '../../utils/html-tag-scan.js';
import { ensureAppSubdomain } from '../subdomain/names.js';
import { appSeoListable } from './seo.js';
import { announceApp } from '../search-announce/indexnow.js';
import { logger } from '../../utils/logger.js';
import { refreshAppDependencies } from '../dependency-map.js';
import { managedChangeRefusal } from '../managed-install/package-managed.js';
import { parseAppConfigSchema } from './config.js';
import { parseAppTour } from './tour.js';
import { parseAppWorkspaces, checkAppWorkspaces } from './workspaces.js';
import { intakeDeclarationOf } from '../internet-opening/intake-forms.js';
import { decideBundledCrews } from './bundled-crews.js';
import { onAppVersionPublished } from '../internet-opening/opening-version.js';
import { parseFormatMdMeta, formatMdRefusal } from './format-md.js';
import { delegatedSettingsRefusal } from './internal/publish-delegate.js';
import { appAccessOf, type AppAccess } from '../app-record/access-facts.js';
import { publishExposure, type PublishExposure } from './publish-exposure.js';
import { carriedExposure, carriedOperatorState, carriedOwnerManifest } from './publish-carry.js';
import { firstStoreExposure, gateRepublishExposure, fileAppPublishAsk, type AppPublishAsked } from './publish-gate.js';
export type { RequestedManifest, PublishAppInput, PublishAppRefusal } from './internal/publish-types.js';
import type { PublishAppInput, PublishAppRefusal } from './internal/publish-types.js';
import { byAnotherAuthorsApp, tellOwnerAppPublishedByApp } from './published-by-app.js';
import { appDataMapId, appDisplayName, isHtmlAppFile } from '../app-record/app-ref.js';
import { newAppNameRefusal } from './new-app-name.js';
import { watchAppPublished } from '../usage-watch/app-signal.js';

export interface PublishAppResult {
  roadmapHint?: string;
  /** The design spec is missing on a shared app, or this version moved past it (app-design-spec.ts). */
  designSpecHint?: string;
  filename: string;
  versionNumber: number;
  isUpdate: boolean;
  manifest: AppManifest;
  size: number;
  mimeType: string;
  accessCode?: string;
  /** True for community and unlisted. Kept for REST's older clients; an answer to an AI gives `listing`. */
  parked: boolean;
  /** Where the app is listed: everywhere, to signed-in people of this node, or only in the owner's list. */
  listing: AppListing;
  /** Who may open the app (access.ts). */
  openTo: AppAccess;
  forkable: boolean;
  downloadUrl: string;
  /** Non-blocking phone-overflow hints (HTML only). */
  mobileHints: string[];
  /** The AI transparency check, or null for a non-HTML bundle. */
  aiLint: AppAiLintResult | null;
  /** Where this app puts what. Null for a non-HTML bundle. `missing` when nobody has written one. */
  dataMap: DataMapStamp | null;
  aiProvenanceId?: string;
  /** Did the publisher carry the current build spec? Warns; never refuses. */
  specCheck: AppSpecCheck;
  /** Non-blocking artifact findings (HTML only) — the blocking ones became a refusal. */
  artifactWarnings: AppArtifactFinding[];
  /**
   * The node's own serve marks this upload carried and the publish took out before storing
   * (services/app/serve-marks-strip.ts). Empty for a source upload. Doors render it with
   * servedMarksResponse().
   */
  servedMarksRemoved: ServedMarkRemoval[];
  /** What this version changed in the app's data model against the live one; null when it declares none. */
  dataModel: ModelReport | null;
  /** Agent face + bound skill, and what to do about each. Best-effort, so it can be undefined. */
  nextSteps?: Record<string, unknown>;
  /** The publish request the gate filed (or the warning that it could not be): the app is unlisted. */
  publishAsked?: AppPublishAsked;
}

/**
 * Publish or update one app version.
 *
 * The order below is load-bearing in two places. The quota is checked before anything is written,
 * so a refusal leaves no half-published state. The provenance stamp is taken over the bytes **as
 * stored** and before `createApp`, so the hash in the record identifies exactly the bytes a
 * detection query will be asked about — the serve-time marks are added on the way out and cannot
 * change the answer. "As stored" means after the serve marks an uploaded served copy carried were
 * taken back out, which is the first thing this function does.
 */
/** What a dry run answers when nothing refused it: this publish would have gone through. */
export interface PublishAppWouldPass { dryRun: true }

export async function publishApp(
  storage: Storage, config: AimeatConfig, input: PublishAppInput & { dryRun: true },
): Promise<PublishAppWouldPass | PublishAppRefusal>;
export async function publishApp(
  storage: Storage, config: AimeatConfig, input: PublishAppInput,
): Promise<PublishAppResult | PublishAppRefusal>;
export async function publishApp(
  storage: Storage, config: AimeatConfig, input: PublishAppInput & { dryRun?: boolean },
): Promise<PublishAppResult | PublishAppRefusal | PublishAppWouldPass> {
  const { ownerName, ownerGhii, callerGaii, filename, mimeType, requested } = input;
  const accounts = input.accounts ?? await accountsNow(storage, ownerGhii);
  // The provenance record belongs to the account behind the caller, which can be a builder's.
  const writer = await accountsNow(storage, null, [ownerGhiiOf(callerGaii)]);
  // Which app has the name now: compared at the write, because a draft with no version has nothing else to tell it by.
  const appIdAtStart = (await storage.getAppIdentityByApp(ownerGhii, filename))?.appId ?? null;

  // A SERVED COPY IS STORED AS ITS SOURCE (the developer's decision, 2026-09-13). The node's own
  // serve marks are taken out here, before anything reads the bytes, so the artifact check, the AI
  // posture, the provenance hash, the stored row, the size and the dependency map all see what the
  // owner wrote rather than what the node added on the way out. It never refuses: the removals are
  // named in the result, and every serve adds the current marks again. HTML only, since the marks
  // only ever go into HTML.
  const isHtml = /html/i.test(mimeType);
  const { data, removed: servedMarksRemoved } = isHtml
    ? stripServedMarks(input.data)
    : { data: input.data, removed: [] };

  const delegate = accountOf(callerGaii) !== accountOf(ownerName)
    ? await effectiveDevLevel(storage, { owner: ownerName, filename, principal: callerGaii }) : null;
  const delegated = accountOf(callerGaii) !== accountOf(ownerName);
  if (delegated && (!delegate || !mayAct(delegate.level, 'publish'))) {
    return { refusal: { status: 403, code: 'FORBIDDEN', message: 'You do not hold a right to publish this app.' } };
  }
  const shared = await isSharedApp(storage, ownerName, filename);
  const road = roadmapGate({ line: input.roadmap, shared });
  if (!road.ok) return { refusal: { status: 400, code: 'ROADMAP_REQUIRED', message: road.message } };
  // The design spec's stamp as it stands before this version: copied onto the new manifest below,
  // and compared with the new version number for the hint the response carries.
  const specRecord = await readAppDesignSpec(storage, `${ownerName}/${filename}`);
  const designSpec = designSpecStamp(specRecord);

  const existingVersion = await storage.getLatestVersionNumber(ownerGhii, filename);
  const isUpdate = existingVersion > 0;
  const newVersion = existingVersion + 1;

  // A NEW app's name is its address and cannot change later, so it must be a valid subdomain label
  // as it is (services/app/new-app-name.ts). A published app keeps its name, and a package install
  // keeps the names its author shipped.
  const badName = !isUpdate && input.source !== 'package-install' ? newAppNameRefusal(filename) : null;
  if (badName) return badName;

  // The per-owner app quota, on EVERY door. The presigned door skipped it, which made the upload
  // route the recommended way past a limit the inline route enforced — the same shape of hole the
  // storage quota had before v1.10.0 of routes/upload.ts closed it there.
  if (!isUpdate && input.enforceQuota !== false) {
    const refusal = await appQuotaRefusal({ storage, config }, ownerGhii);
    if (refusal) return { refusal };
  }

  // THE ARTIFACT CHECK, before a single byte is written. Two findings are proof the app cannot work
  // — an inline script that does not parse, and an asset URL this node answers 404 for — and both
  // used to reach production unremarked: an app published on 2026-08-11 loaded /lib/aimeat-auth.js
  // (the path is /v1/libs/) and threw before drawing anything, while the publish response said
  // "published". Everything else the check notices is a warning further down. Refusing here rather
  // than after createApp is what keeps a rejected publish from leaving a half-written version.
  const html = isHtml ? data.toString('utf8') : '';
  const artifact = isHtml
    ? await lintAppArtifact(html, config)
    : { blocking: [], warnings: [] };
  if (artifact.blocking.length > 0) {
    return {
      refusal: {
        status: 422, code: 'APP_ARTIFACT_BROKEN',
        message: `This app cannot run as published: ${artifact.blocking.map(f => f.message).join(' ')}`,
        details: { findings: artifact.blocking },
      },
    };
  }

  // The config the app declares (services/app/config.ts). A declaration that does not parse is
  // refused here rather than stored: an install would otherwise fill values against a schema that
  // cannot check them, and a secret field would put an API key in front of every visitor.
  const configDecl = isHtml ? parseAppConfigSchema(html) : null;
  if (configDecl && 'error' in configDecl) {
    return { refusal: { status: 422, code: 'APP_CONFIG_SCHEMA_INVALID', message: `The app's config declaration cannot be used: ${configDecl.error}.` } };
  }
  // The guided tour the app declares (services/app/tour.ts), refused here when it does not parse:
  // the kit would draw no tour from it, and the owner would see a switch for a tour that is not there.
  const tourDecl = isHtml ? parseAppTour(html) : null;
  if (tourDecl && 'error' in tourDecl) {
    return { refusal: { status: 422, code: 'APP_TOUR_INVALID', message: `The app's guided tour (the aimeat-tour block) cannot be used: ${tourDecl.error}.` } };
  }
  // The data model the app declares (services/app-model/data-model.ts): its collections, the components
  // bound to them and the data map below are made from it, so one that does not parse is refused.
  const modelDecl = isHtml ? parseAppModel(html) : null;
  if (modelDecl && 'error' in modelDecl) {
    return { refusal: { status: 422, code: 'APP_MODEL_INVALID', message: `The app's data model (the aimeat-model block) cannot be used: ${modelDecl.error}.` } };
  }
  // The app's own answer to ?format=md (services/app/format-md.ts): an action of the owner's own
  // extension. Refused here, before anything is written, when it names an extension the owner did
  // not install or an action it lacks; otherwise every ?format=md would quietly fall back.
  const formatMdDecl = isHtml ? parseFormatMdMeta(html) : null;
  if (formatMdDecl && 'error' in formatMdDecl) {
    return { refusal: { status: 422, code: 'APP_FORMAT_MD_INVALID', message: `The app's aimeat-format-md declaration cannot be used: ${formatMdDecl.error}.` } };
  }
  if (formatMdDecl) {
    const why = await formatMdRefusal(storage, ownerName, formatMdDecl);
    if (why) return { refusal: { status: 422, code: 'APP_FORMAT_MD_INVALID', message: `The app's aimeat-format-md declaration cannot be used: ${why}.` } };
  }
  // The workspaces the app declares (services/app/workspaces.ts), checked as provisioning will take
  // them, so a set built from this app never fails at the customer's install.
  const workspaceDecl = isHtml ? parseAppWorkspaces(html) : null;
  if (workspaceDecl) {
    const why = 'error' in workspaceDecl ? workspaceDecl.error : await checkAppWorkspaces(storage, workspaceDecl.workspaces);
    if (why) return { refusal: { status: 422, code: 'APP_WORKSPACE_INVALID', message: `The app's workspace declaration cannot be used: ${why}.` } };
  }
  // The intake forms the app submits to (services/internet-opening/intake-forms.ts): each must be the publisher's
  // to manage, because an app opened to the internet on a closed node opens them with it.
  const intakeDecl = isHtml ? await intakeDeclarationOf(storage, ownerName, html) : null;
  if (intakeDecl && 'refusal' in intakeDecl) return { refusal: intakeDecl.refusal };

  // Did whoever is publishing read the build spec that is in force NOW? This one only ever warns
  // (services/app/internal/spec-gate.ts explains why), and an owner-declared skip is recorded on the change
  // log below rather than passing silently.
  const specCheck = evaluateSpecCheck(config, { specToken: input.specToken, specAck: input.specAck });

  const live = isUpdate ? await storage.getApp(ownerGhii, filename) : null;
  // The row this version keeps the settings of: the live one, or the one a package update deleted for it.
  const before = live ?? input.replaced ?? null;
  const prev = before?.manifest;
  // A call that names no display version takes the one the page's head names (aimeat-app-version);
  // with neither, a label carried over changed bytes is said in the warnings (services/app/internal/version-label.ts).
  const fromPage = isHtml && requested.version === undefined && input.source !== 'package-install'
    ? pageDisplayVersion(html) : undefined;
  const pageVersion = fromPage && 'value' in fromPage ? fromPage.value : undefined;
  const versionFindings = versionLabelFindings({
    isUpdate, stated: requested.version !== undefined, fromPage,
    carried: prev?.version, changed: !live || !Buffer.isBuffer(live.data) || !live.data.equals(data),
  });
  // A display version the caller states is judged; one carried from the live app, or a package's own, is not.
  const badVersion = input.source !== 'package-install' && requested.version !== prev?.version ? appDisplayVersionRefusal(requested.version) : null;
  if (badVersion) return { refusal: badVersion };
  // AN APP A MANAGED INSTALL OWNS changes only through its package (services/managed-install/package-managed.ts).
  // The package's own update registers through here with source `package-install`, which is the one
  // publish the lock lets through. Above the dry run, so a dry run answers what the publish would.
  if (isUpdate && input.source !== 'package-install') {
    const managed = await managedChangeRefusal(storage, ownerName, 'app', filename, 'code');
    if (managed) return { refusal: managed };
  }
  // What a developer of another account may not change (services/app/internal/publish-delegate.ts), the
  // ?format=md handler among it: the node runs that action in the owner's name for every reader.
  if (delegated) {
    const refused = delegatedSettingsRefusal({
      ownerName, level: delegate!.level, requested, prev, liveAccessCode: live?.accessCode, accessCode: input.accessCode, formatMd: formatMdDecl,
    });
    if (refused) return { refusal: refused };
  }

  // A description is REQUIRED for a NEW app so the catalogue and the landing wall always have one.
  // On an update, silence carries the existing one forward — a re-publish or a restore must never
  // blank it. Asked ABOVE the dry run: it sat below it, so a dry run answered "would pass" to a
  // publish that then refused (bbfbeca149de).
  const description = (requested.description ?? '').trim() || (prev?.description ?? '');
  if (!description) {
    return {
      refusal: {
        status: 400, code: 'INVALID_INPUT',
        message: 'A description is required when publishing a new app — write 1-2 sentences about what it does (your AI can write it for you).',
      },
    };
  }

  // A declaration of how the bytes were made is the caller's to make only with provenance:write.
  // provenanceForWrite below throws that refusal after the manifest is built, which is under the dry
  // run; asked here, without minting, a dry run answers it as the real publish does (bbfbeca149de).
  const provenanceRefused = await provenanceDeclarationRefusal(storage, {
    principal: callerGaii, declared: input.declaredProvenance, declaredId: input.declaredProvenanceId,
    enabled: config.aiProvenance,
  });
  if (provenanceRefused) {
    return {
      refusal: {
        status: 403, code: provenanceRefused.code, message: provenanceRefused.message,
        details: { held_scopes: provenanceRefused.heldScopes },
      },
    };
  }

  // What every app owes, from its second version on (owed-gate.ts): refused before anything is written.
  // A rollback is not held to it: it names what is owed in its own answer (rollback-ops.ts). A builder
  // of another account is not refused for what only the owner can write; the owner is told below.
  let ownerOwes: OwedItem[] = [];
  // The data model is in the page itself, so a new app that keeps data is refused for it from its first publish.
  const gap = isHtml && input.source !== 'package-install' ? await modelGap(storage, html) : null;
  if (!isUpdate && gap && config.appOwedOnPublish === 'refuse') return { refusal: owedRefusal([dataModelItem(gap)], `${ownerName}/${filename}`, true) };
  if (isUpdate && isHtml && input.source !== 'package-install' && input.source !== 'rollback' && config.appOwedOnPublish === 'refuse') {
    const missing = await owedMissing(storage, config, {
      ownerName, ownerGhii, filename, html, hasDataModel: !!modelDecl && !delegated, lacksDataModel: gap && prev?.dataModelOwed && !(gap.idle && live && (await modelGap(storage, Buffer.from(live.data).toString('utf8')))?.idle) ? gap : false, hasDesignSpec: !!designSpec, roadmapLine: 'line' in road ? road.line : null,
    });
    const owed = splitOwed(missing, delegated);
    if (owed.refuse.length) return { refusal: owedRefusal(owed.refuse, `${ownerName}/${filename}`) };
    ownerOwes = owed.ownerOnly;
  }

  // A DRY RUN STOPS HERE, and this line is only correct because of how the rest of the function is
  // ordered. Every refusal publishApp can make is ABOVE it — the publish right, the roadmap, the
  // per-owner quota, the artifact lint, the delegated-settings check, a new app's description and a
  // provenance declaration the caller may not make — and everything below builds the manifest, mints
  // provenance and writes. `pnpm check:route-scopes` will not tell you that; the `return { refusal`
  // sites will.
  //
  // WHO ASKS FOR ONE. services/packages/install/internal/package-migrate.ts, whose `replace` and `custom` actions delete the
  // owner's installed component before registering its replacement. Without a way to ask "would
  // this register?", a lint or quota refusal left the owner with neither copy. One implementation:
  // the answer comes from the same checks the real publish runs, not from a second reading of them.
  if (input.dryRun) return { dryRun: true as const };

  // ── The manifest: one carry-forward list, applied to every door ──
  const manifest: AppManifest = {
    name: requested.name ?? prev?.name ?? appDisplayName(filename),
    description,
    version: requested.version ?? pageVersion ?? prev?.version ?? `1.0.${newVersion - 1}`,
    category: requested.category ?? prev?.category ?? 'utility',
    tags: requested.tags ?? prev?.tags ?? [],
    authorDisplay: ownerName,
    usesCortex: requested.usesCortex ?? prev?.usesCortex ?? [],
    // Who published this version, never carried forward (services/app/own-app-consent.ts).
    publishedBy: callerGaii,
    // The app whose grant published it, beside the owner it acts for (services/app/published-by-app.ts).
    ...(input.publishingApp ? { publishedByApp: input.publishingApp } : {}),
  };
  const descriptions = sanitizeDescriptions(requested.descriptions) ?? prev?.descriptions;
  if (descriptions) manifest.descriptions = descriptions;
  // The build track (TARGET-074), read from the app's own head declaration — the same
  // bytes-on-demand pattern as `aimeat-scopes`, but persisted so an edit session months later
  // loads the guide this app was built with. Silence carries the previous answer forward; an app
  // that never declared either reads as classic, because every pre-track app is one.
  const declaredTrack = /<meta\s+name=["']aimeat-track["']\s+content=["'](classic|atelier)["']/i
    .exec(html.slice(0, 4096))?.[1] as 'classic' | 'atelier' | undefined;
  const track = declaredTrack ?? prev?.track;
  if (track) manifest.track = track;
  // The register the app committed to. The lint has already refused an Atelier app that names
  // none, so by here it is a genre id or a `custom:<name>`; the publish response uses it to name
  // the exact genre this app has to stand beside.
  const declaredRegister = metaMatchAfterName(html.slice(0, 4096), 'aimeat-register', /content\s*=\s*["']([^"']*)["']/i)
    ?.[1];
  const icon = requested.icon ?? prev?.icon;
  if (icon) manifest.icon = icon;
  // An explicit `cortexAgents` replaces the section (send `[]` to clear it). Without one, the page's
  // own aimeat-crews block is the declaration, the same block a package install reads; with neither,
  // the previous version's agents carry forward (services/app/bundled-crews.ts).
  const crews = decideBundledCrews({ requested: requested.cortexAgents, html: isHtml ? html : null });
  const cortex: AppManifestCortex | undefined = crews.agents !== undefined
    ? (crews.agents.length > 0 ? { agents: crews.agents } : undefined)
    : (prev?.cortex?.agents?.length ? prev.cortex : undefined);
  if (cortex) manifest.cortex = cortex;
  // The config declaration is read from these bytes and never carried forward.
  if (configDecl) manifest.configSchema = configDecl.schema as unknown as Record<string, unknown>;
  // So is the guided tour: a version that stops declaring it has none.
  if (tourDecl && 'tour' in tourDecl) manifest.tour = tourDecl.tour as unknown as NonNullable<AppManifest['tour']>;
  // So is the workspace declaration.
  if (workspaceDecl && 'workspaces' in workspaceDecl) manifest.workspaces = workspaceDecl.workspaces;
  // And the intake forms.
  if (intakeDecl?.forms.length) manifest.intake = intakeDecl.forms;
  // And the ?format=md handler: a version that stops declaring it stops having it.
  if (formatMdDecl) manifest.formatMd = formatMdDecl;
  // Pacing amount: `0` clears it explicitly, silence keeps it. An update that omits the field must
  // never silently drop it — which is what publishing a DRAFT used to do, because a draft manifest
  // cannot carry one and the draft door published it verbatim.
  const tollMorsels = requested.tollMorsels ?? prev?.tollMorsels;
  if (typeof tollMorsels === 'number' && tollMorsels > 0) manifest.tollMorsels = tollMorsels;
  const licenseType = requested.licenseType ?? prev?.licenseType;
  if (licenseType) manifest.licenseType = licenseType;
  // A fork stays a fork: the badge lives on the manifest and nothing in a re-publish restates it.
  if (prev?.forkedFrom) manifest.forkedFrom = prev.forkedFrom;
  // Search visibility survives a republish, and it has to. No publish route accepts this field —
  // it is set through PATCH, from the app's own details view — so a manifest rebuilt without it
  // would silently switch an app back out of search every time its author shipped a new version,
  // and they would find out weeks later from their traffic. The owner's chrome switches, the named
  // reviewer, the legal pages, protection, about and the screenshot and tour switches are the same
  // kind: settings no publish states (services/app/publish-carry.ts). Taken here from the row read
  // above, and again from the row read at the write below, so a setting changed meanwhile stays.
  carriedOwnerManifest(manifest, prev, requested.protection);
  // A new Atelier 2 app is held to the data model rule from here on; a package's app was made elsewhere.
  if (!isUpdate && isHtml && input.source !== 'package-install' && isAtelier2(html)) manifest.dataModelOwed = true;

  // What the app DECLARES survives a version whose author forgot the meta tag; what the node
  // OBSERVES is re-measured from the bytes being published, never carried. HTML only — there is
  // nothing to read in a binary. It WARNS and never blocks (decision D2): a publish that fails is a
  // publish that gets worked around, and the app then ships with less transparency, not more.
  const aiLint = isHtml ? lintAppAiDisclosure(data.toString('utf8'), prev?.aiPosture) : null;
  if (aiLint) manifest.aiPosture = aiLint.posture;
  // A declared model the catalogue does not know (app-ai-model-hints.ts; outside the posture check,
  // whose import graph must not reach the catalogue store).
  if (aiLint) aiLint.hints.push(...unknownModelHints(aiLint.posture.models));
  // The AI functions the app names (meta aimeat-functions): which run for its users through it (function-use.ts).
  if (aiLint) aiLint.hints.push(...await functionUseHints(storage, `${ownerName}/${filename}`, data.toString('utf8')));

  // WHERE THIS APP PUTS WHAT. The node READS the map somebody wrote and stamps its summary on the
  // manifest. It does NOT draft one: a map guessed from permission words produced the same confident
  // row on 114 apps, sitting exactly where the answer belonged and reading like one. An app with no
  // map is stamped as having none, which is the honest answer and the one that gets it written.
  //
  // Never refuses. A map is a statement about storage rather than a property of the bytes, and the
  // one blocking check on this path refuses things that are broken, not things that are unfinished.
  //
  // An app that declares its data model has stated the map already, in the builder's own words, so the
  // map is made from the model (data-map/data-map-from-model.ts) and stored once the version is. Not for
  // a builder of another account: only the owner and the owner's agents write the map (owed-gate.ts
  // OWNER_ONLY_ITEMS).
  let dataMap: DataMapStamp | null = null;
  let modelMap: DataMap | null = null;
  if (isHtml) {
    const at = new Date().toISOString();
    const appId = appDataMapId(filename);
    const existing = await readAppDataMap(storage, ownerGhii, appId);
    if (modelDecl && !delegated && followsModel(existing)) modelMap = mapFromModel(modelDecl.model, at, { invites: modelAppInvites(html, modelDecl.model, parseAppScopes(html)), visits: modelAppVisits(html, modelDecl.model), handsOut: modelAppHandsOut(html, modelDecl.model) });
    dataMap = stampFor(modelMap ?? existing, appId, at, parseAppScopes(html));
    manifest.dataMap = dataMap;
  }

  // The spec state of THIS publish, kept where the owner can still find it later. Deliberately not
  // carried forward: a clean publish clears it, so the field answers "how was this version put
  // here" rather than marking an app forever for one hurried afternoon.
  if (specCheck.status !== 'ok') {
    manifest.specCheck = { status: specCheck.status, at: new Date().toISOString() };
  }

  // Carry the moderation and exposure state forward, so an update never silently re-exposes a
  // parked app, opens forking, or escapes an operator hide by re-uploading.
  // A first publish the node's defaults make public waits for the owner when the gate asks (V4).
  // Before it, the defaults are narrowed to the app's label's audience cap (plan doc-mvdipuyqraas, L3.5).
  // A republish that removes the code asks the cap and the gate the settings route asks (F-373b133daf).
  const gated = before
    ? await gateRepublishExposure({ storage, config }, before, publishExposure(config, before, input.accessCode), input.publishGate, callerGaii)
    : await firstStoreExposure({ storage, config }, ownerGhii, filename, input.accessCode, input.publishGate);
  if ('refusal' in gated) return gated;
  // What this publish stores; replaced field by field from the row read at the write (publish-carry.ts).
  const exposure: PublishExposure = { ...gated.exposure };

  // The bytes changed → drop any cached obfuscated scripts.
  invalidateProtectionCache(ownerName, filename);

  // MINT-3 and the declaration path in one call. An app published by an agent or an ecosystem app
  // that declared nothing is stamped by the node — silence from a non-human principal must not read
  // as "a human wrote it" — while an owner publishing through their own token is never stamped. Per
  // version, because each publish is different content, and the record becomes anonymously
  // resolvable exactly while this app is actually public. The record is held here and stored with the
  // version: a publish refused at the write must not leave a statement about bytes nobody has.
  const provenance: AiProvenanceRecordRow[] = [];
  const aiProvenanceId = await provenanceForWrite(storage, {
    principal: callerGaii,
    content: data,
    // An app is code: its label says "AI wrote this app", not "this text".
    mediaKind: 'code',
    mediaType: mimeType,
    declaredId: input.declaredProvenanceId,
    declared: input.declaredProvenance,
    pipeline: 'app.publish',
    surface: {
      visibility: exposure.accessCode || exposure.parked || exposure.access ? 'private' : 'public',
      humanAudience: true,
      // THE APP'S OWN ANSWER, finally asked. `<meta name="aimeat-ai" content="… public-interest=yes">`
      // was parsed into the posture and then never reached the disclosure decision, so no publish on
      // this node had ever stated one — every record fell to the D4 default and claimed the statutory
      // basis regardless. Tri-state on purpose: `observed` means the author said nothing, which is
      // NOT the same as saying no, and mapping silence to 'no' would be the opposite overclaim.
      ...(aiLint?.posture.source === 'declared'
        ? { publicInterest: aiLint.posture.publicInterest ? 'yes' as const : 'no' as const }
        : {}),
    },
    labelPolicy: config.aiLabelPublic,
    nodeId: config.nodeId,
    baseUrl: config.baseUrl,
    enabled: config.aiProvenance,
    held: provenance,
  });

  // THE ROW AS IT IS AT THE WRITE. Everything above ran on `live`, read before the checks; a setting
  // or an operator act since then is on the live row and not on that copy. Read again here, the
  // columns and the owner's manifest settings a new version keeps come from this read
  // (publish-carry.ts), and an update whose app left this owner meanwhile (a transfer, a delete) stores
  // nothing: it would otherwise put a one-version app back under the former name (coherence C4). A first
  // publish asks the same: an app that took the name meanwhile is not overwritten (F-f324b0eba6).
  let changed = null as 'left' | 'arrived' | null;
  // The stored hide only, as the new row carries it (publish-carry.ts carriedOperatorState).
  let operatorHidden = !!before?.operatorHidden && !before.withheld;
  // The accounts are held first, before the app's write lock, and inside this transaction, so a
  // lost deadlock is not run a second time over the manifest it changed.
  await storage.transaction(() => accounts.write(() => writer.write(async () => {
    // Under the app's write lock until this transaction commits (storage getAppForWrite): a settings
    // change, a delete or a transfer either committed before this read or runs after the new version
    // row is in and reaches it.
    const latest = await storage.getAppForWrite(ownerGhii, filename);
    // The name's app is another one than the checks above read: it left this owner, or one arrived under a
    // name that was free (an app taken over, another first publish). This version is neither's.
    if (!live !== !latest) { changed = live ? 'left' : 'arrived'; return; }
    changed = await otherAppNow(storage, { ownerGhii, filename, appIdAtStart, firstFromDraft: !live && input.source === 'draft' });
    if (changed) return;
    if (live && latest) {
      operatorHidden = !!latest.operatorHidden && !latest.withheld;
      carriedOwnerManifest(manifest, latest.manifest, requested.protection);
      Object.assign(exposure, carriedExposure(gated.exposure, live, latest));
    }
    if (road.line) {
      const updatedRoadmap = await addRoadmapEntry(storage, {
        appId: `${ownerName}/${filename}`, state: 'done', what: road.line,
        by: accountOf(callerGaii), version: newVersion,
      });
      manifest.roadmap = roadmapStamp(updatedRoadmap);
    } else if (prev?.roadmap) manifest.roadmap = prev.roadmap;
    // The spec's stamp follows the record, not the previous manifest: a spec removed since the last
    // publish leaves no stamp behind.
    if (designSpec) manifest.designSpec = designSpec;
    await storage.createApp({
      ownerGaii: ownerGhii,
      ownerName,
      filename,
      versionNumber: newVersion,
      manifest,
      mimeType,
      size: data.length,
      data,
      ...exposure,
      ...carriedOperatorState(latest ?? before),
      createdAt: new Date().toISOString(),
      ...(aiProvenanceId ? { aiProvenanceId } : {}),
    });
    await storeHeldProvenance(storage, provenance);
  })));
  if (changed === 'arrived') {
    return { refusal: { status: 409, code: 'APP_CHANGED', message: `An app named ${filename} arrived among ${ownerName}'s apps while this version was being published, so nothing was stored. Read the app, then publish again as its next version or under another name.` } };
  }
  if (changed) {
    return { refusal: { status: 409, code: 'APP_CHANGED', message: `${filename} left ${ownerName}'s apps (moved to another owner or deleted) while this version was being published, so nothing was stored. Read the app again before publishing.` } };
  }

  if (modelMap) {
    const put = await storeMapFromModel({ storage, config }, { principal: callerGaii, targetGaii: ownerGhii, roles: [], scopes: ['app:write'] },
      appDataMapId(filename), modelMap, { keepPrivate: mapIsClosed({ ...exposure, operatorHidden }) })
      // The version is already stored, so a failure here is told and never ends the publish.
      .catch((err: unknown) => ({ stands: null, stored: false, code: String(err) }));
    if (put.stored) forgetOwnerAppKeyPrefixes(ownerGhii);
    else {
      // The stamp names the map that stands: the owner's own, written while this ran, or none.
      if (put.code) logger.warn('publishApp: the data map made from the model was not stored', { filename, owner: ownerName, code: put.code });
      dataMap = stampFor(put.stands, appDataMapId(filename), new Date().toISOString(), parseAppScopes(html));
      manifest.dataMap = dataMap;
      await storage.updateAppMeta(ownerGhii, filename, { dataMap });
    }
  }
  // A closed app's map and layout become private, and an app that comes back gets its tool list back.
  await recordsFollowVersion(storage, config, { ownerName, ownerGaii: ownerGhii, filename, ...exposure, operatorHidden }, { first: !isUpdate, ask: input.publishGate });

  // The app tools the model offers, as this version declares them. Best-effort, as the map above.
  const dataModel = isHtml ? modelReport(live && /html/i.test(live.mimeType) ? Buffer.from(live.data).toString('utf8') : null, html) : null;
  if (isHtml && !delegated) {
    await publishModelTools({ storage, config }, { principal: callerGaii, targetGaii: ownerGhii, roles: [], scopes: ['app:write'] }, { filename, html }, dataModel);
  }

  // The detection rules written for apps read its name and description (plan doc-mvdipuyqraas, L1.6).
  classifyContainerAfterWrite({ storage, config }, appTarget(ownerGhii, filename), String(manifest.name || filename), manifest.description);
  // The dependency map follows the bytes: what this version loads and calls, read from the source
  // just stored, replaces whatever the previous version had. Best-effort, the publish stands.
  await refreshAppDependencies(storage, { ownerName, filename, versionNumber: newVersion, mimeType, data, manifest })
    .catch(err => logger.warn('publishApp: dependency map not refreshed', { filename, owner: ownerName, error: String(err) }));
  // Feedback marked fixed for the next version learns this version, and the person who gave it is
  // told (services/app/feedback-ops.ts). Best-effort and silent: it never throws into the publish.
  await stampPendingFixes(storage, config, { ownerGaii: ownerGhii, ownerName, filename, versionNumber: newVersion, manifest });
  // The versions past apps.version_keep or apps.version_max_age_days go now, so the line never grows
  // past the limit between the daily runs (services/app/version-retention.ts). Best-effort.
  await pruneAppVersions(storage, config, { ownerGaii: ownerGhii, ownerName, filename })
    .catch(err => logger.warn('publishApp: old versions not removed; the daily run tries again', { filename, error: String(err) }));

  const downloadUrl = `/v1/apps/${encodeURIComponent(ownerName)}/${encodeURIComponent(filename)}`;
  const now = new Date().toISOString();

  // Provision the per-app subdomain NOW. Previously assigned on the first path-form open, so a new
  // app's vanity URL 404'd until someone hit the canonical URL — which reads as a broken app rather
  // than a missing mapping. Best-effort: a failed ensure never fails the publish.
  if (isHtmlAppFile(filename)) {
    try {
      await ensureAppSubdomain(storage, config, ownerName, filename);
    } catch (err) {
      logger.warn('publishApp: subdomain provisioning failed; the vanity URL will 404 until the canonical path is opened',
        { filename, owner: ownerName, error: String(err) });
    }
  }

  // Tell the search engines that participate in IndexNow, instead of waiting to be crawled. Only
  // when this app is actually search-visible, which for a newly published app it is not — the
  // switch is off until its owner turns it on. So in practice this fires on the republish of an
  // app somebody already chose to have found, which is exactly the case where the wait matters.
  // Best-effort and silent by contract: submitToIndexNow never throws.
  //
  // The three blocks gated on `announces` below say "something new is public here" to three
  // different audiences: search engines, the announcement board and the node's public feed. A
  // package install is not that event, and the owner's own change log and account event (which are
  // NOT gated) still record it, so nothing is lost from the record. The board and the feed also need
  // the app to be really public: listed, open to anyone and with no access code
  // (services/app/announce.ts). A settings change that makes it public announces it then.
  const published = input.source !== 'package-install' ? await storage.getApp(ownerGhii, filename) : null;
  const announces = isAnnounceable(published);
  // Listable: an app with no description of its own is not announced (TARGET-089 Y2).
  if (published && appSeoListable(published, config)) {
    const site = isHtmlAppFile(filename)
      ? (await storage.listSubdomainSites())
        .find(s => s.enabled && s.kind === 'app' && s.target === `${ownerName}/${filename}`)
      : undefined;
    await announceApp(config, storage, { ownerGaii: ownerGhii, ownerName, filename }, site?.subdomain);
  }

  await storage.addSiteChangeLog({
    id: `site-${Date.now()}-${randomBytes(4).toString('hex')}`,
    action: isUpdate ? 'app_update' : 'app_publish',
    // The spec-check state rides on the change-log line, which is the owner's own record of what
    // happened to their node. A skip the owner asked for is a decision, and a decision that leaves
    // no trace is indistinguishable from an omission six months later.
    summary: `${isUpdate ? 'Updated' : 'Published'} app "${filename}" v${newVersion}`
      + `${input.source === 'draft' ? ' from draft' : ''}`
      + `${input.source === 'package-install' ? ' from a package' : ''} (${(data.length / 1024).toFixed(1)} KB)`
      + (specCheck.status === 'ok' ? '' : ` [build spec: ${specCheck.status}]`),
    changedBy: callerGaii,
    changedAt: now,
  });

  // Board announcement — best-effort, never fails the publish (services/app/announce.ts).
  if (announces) {
    await postAppBoardAnnouncement(storage, config, {
      callerGaii, name: manifest.name || filename, description: manifest.description, tags: manifest.tags,
      version: newVersion, isUpdate, downloadUrl,
    });
  }

  emitAppVersion(ownerName, filename, newVersion);
  // The scripts of an app with obfuscation on are made now, beside the publish; the answer never waits.
  void startAppObfuscation(storage, ownerGhii, filename);
  // An app open to the internet on a closed node: the operators hear of the new version, and the
  // forms it opens follow the new declaration (services/internet-opening/). Never fails the publish.
  void onAppVersionPublished({ storage, config }, {
    ownerName, filename, version: newVersion, by: callerGaii, intake: manifest.intake ?? [],
  });
  if (announces) {
    recordAppActivity(storage, config, {
      actor: callerGaii,
      summary: `App ${manifest.name || filename} ${isUpdate ? 'updated' : 'published'} (v${newVersion})`,
      detail: manifest.description || '',
      link: `${downloadUrl}?mode=inline`,
    });
  }

  // The owner's own "what has happened". The public feed above tells the NODE; this tells the
  // person, and the two are different audiences with different privacy — a private app publishes
  // nothing publicly and still belongs in its owner's history.
  void recordAccountEvent(storage, {
    ownerGhii: `${ownerName}@${config.nodeId}`,
    kind: isUpdate ? 'app_updated' : 'app_published',
    actorGaii: callerGaii,
    subject: `${ownerName}/${filename}`,
    link: `${downloadUrl}?mode=inline`,
    data: { name: manifest.name || filename, version: String(newVersion) },
  }, config);
  // Another author's app published this through its grant: the owner hears of it (secaudit2026oct26).
  if (byAnotherAuthorsApp(input.publishingApp, ownerName)) {
    void tellOwnerAppPublishedByApp(storage, config, { ownerName, filename, version: newVersion, publisher: input.publishingApp });
  }
  // A builder's update that the owed gate let through: the owner hears what only they can write.
  if (ownerOwes.length) {
    void tellOwnerOwed(storage, config, { ownerName, filename, version: newVersion, publisher: callerGaii, items: ownerOwes });
  }

  // Activation (05-mittaus.md): a published app is one of the three ways an account first
  // produces something durable of its own. Write-once and fire-and-forget — measuring a publish
  // must never be able to fail it.
  void import('../onboarding/funnel.js')
    .then(m => m.recordActivation(storage, config, ownerName, 'app'))
    .catch(err => { logger.warn('publishApp: activation marker is best-effort', { error: String(err) }); });

  if (specCheck.status !== 'ok') {
    logger.info('publishApp: published without a current build-spec token', {
      filename, owner: ownerName, by: callerGaii, spec_check: specCheck.status,
    });
  }

  // The request the gate asked for, now that the unlisted version it names is stored.
  const publishAsked = gated.asked && await fileAppPublishAsk({ storage, config }, { ownerName, filename, versionNumber: newVersion }, gated.asked);

  // The two calls a builder is measured to forget once the app is live (app-book-parts.ts).
  const bookParts = isHtml
    ? await recordBookParts(storage, config, {
      ownerName, ownerGaii: ownerGhii, filename, html, provenance: { principal: callerGaii },
      // An app behind an access code, parked, or opened by its owner only keeps its reasons to its owner.
      version: newVersion, shareable: !exposure.parked && !exposure.accessCode && exposure.access !== 'owner',
    })
    : undefined;
  const steps = await buildPublishNextSteps(
    storage, config, ownerName, filename, data.length, track, declaredRegister, isHtml ? html : undefined,
    // The data map and the design spec, as this publish found them (HTML apps only: both describe an app).
    isHtml && dataMap ? {
      dataMapFromModel: !!modelMap, dataMapMissing: dataMap.missing, dataMapRowsWithoutWhy: dataMap.rowsWithoutWhy,
      designSpecVersion: designSpec?.version, newVersion, criteria: specRecord?.criteria,
    } : undefined,
    // The Cultivar parts this version holds, and what it removed from the one before (cultivar/copies.ts).
    // Who reads the answer decides the content risk marks of the similar apps it names.
    isHtml ? { versionNumber: newVersion, reader: { principal: callerGaii, ownerGhii: ownerGhiiOf(callerGaii), inPerson: callerGaii === ownerGhii && !input.publishingApp }, ...(live && /html/i.test(live.mimeType) ? { earlierHtml: Buffer.from(live.data).toString('utf8') } : {}) } : undefined);

  const specHint = designSpecHint({ stamp: designSpec, newVersion, shared });
  // A password field or hidden code in the page is a shape the usage watch looks at (kind 7).
  if (isHtml) watchAppPublished({ ownerGhii, callerGaii, ownerName, filename, html });

  return {
    ...('warning' in road ? { roadmapHint: road.warning } : {}),
    ...(specHint ? { designSpecHint: specHint } : {}),
    filename,
    versionNumber: newVersion,
    isUpdate,
    manifest,
    size: data.length,
    mimeType,
    accessCode: exposure.accessCode,
    parked: exposure.parked,
    listing: appListingOf({ parked: exposure.parked, community: exposure.community }),
    openTo: appAccessOf(exposure),
    forkable: exposure.forkable,
    downloadUrl,
    mobileHints: isHtml ? lintAppHtmlForMobile(data.toString('utf8')) : [],
    dataMap,
    aiLint,
    ...(aiProvenanceId ? { aiProvenanceId } : {}),
    specCheck,
    // A build that left the Atelier track is named here, beside the other hints, on every door
    // (services/app/internal/track-drift.ts). A warning: an owner may have asked for Classic.
    artifactWarnings: [...artifact.warnings, ...(isHtml ? trackDriftFindings({
      isUpdate, track, loadsAtelier: loadsAtelierKit(html),
      carriedAtelierToken: typeof input.specToken === 'string' && input.specToken.trim() === buildAtelierSpecToken(config),
    }) : []), ...(isHtml ? oneLanguageFindings({ isUpdate, html }) : []), ...(isHtml ? genreForkFindings(html) : []), ...(isHtml ? handRolledFindings(html) : []), ...(isHtml ? levelFindings(html) : []),
      // An app that keeps data with no data model (services/app/internal/data-model-owed.ts).
      ...dataModelFindings({ gap, owed: !!manifest.dataModelOwed }),
      // A game on the Phaser base whose play field is not the page (services/app/internal/game-frame.ts).
      ...(isHtml ? gameFrameFindings(html) : []),
      // Pictures, sounds or game data carried inside the page (services/app/internal/inline-data.ts).
      ...(isHtml ? inlineDataFindings(html) : []),
      // Only a record minted from THIS declaration; an attached record was written elsewhere.
      ...(aiProvenanceId && !input.declaredProvenanceId ? provenanceModelFindings(input.declaredProvenance) : []),
      // A form the code submits to and the aimeat-intake meta leaves out.
      ...(intakeDecl && 'warnings' in intakeDecl ? intakeDecl.warnings : []),
      // The agents the app bundles: a block that was not used, and tools with no permissions asked for.
      ...crews.findings,
      // The grid-track mobile hint, as a finding that names its curated pitfall (mobileHints keeps the string).
      ...(isHtml ? gridTrackFindings(html) : []),
      // A display version carried over changed bytes, or a page meta that names an unusable one.
      ...versionFindings],
    servedMarksRemoved,
    dataModel,
    // Every door returns this now. It used to exist only on the MCP inline branch, so the two
    // things an app most often lacks went unmentioned on the door most apps come through.
    nextSteps: withOwnerOwes(bookParts ? { ...(steps ?? {}), design_book_parts: bookParts } : steps, ownerOwes),
    ...(publishAsked ? { publishAsked } : {}),
  };
}

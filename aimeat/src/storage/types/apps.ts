/**
 * @file src/storage/types/apps.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description App, subdomain, CSM/MSM and system-prompt record types. Extracted from src/storage/interface.ts to satisfy max-file-lines.
 * @version-history
 *   2026-12-28 — AppListOptions.keptForMembers (security review portion 85, C-4).
 *   2026-12-27 — AppManifest gains `dataModelOwed`: the app was first published under the data model rule.
 *   2026-12-26 — ClosedApp moved to types/app-gates.ts, beside GatedApp (max-file-lines).
 *   2026-12-26 — SchemaRecord moved to types/schema-locks.ts (max-file-lines).
 *   2026-12-26 — `access` takes 'owner': only the app's owner opens it, and every listing leaves it out for
 *     everybody else (ownerOnlyLeftOut, AppListOptions.includeOwnerOnly). ClosedApp.
 *   2026-12-25 — AppManifest.forkedFrom.namesSince. In the manifest JSON, so no column on either backend.
 *   2026-12-25 — SchemaRecord.account: a lock an ordinary account set governs that account's records.
 *   2026-12-25 — manifestHasTag (security review portion 60, F-0bf231ced5). AppPurchaseRecord moved to
 *     types/app-purchases.ts (max-file-lines).
 *   2026-12-24 — AppPublish: one publish of one app, for the statistics of all of an owner's apps.
 *   2026-12-23 — AppMarks gains `analytics`: the owner takes their Clarity or Google Analytics off one
 *     app. In the manifest JSON, so no column on either backend.
 *   2026-12-21 — AppLegalDoc.statement and AccessibilityStatementFacts: the facts an accessibility
 *     statement the node wrote is made of. In the manifest JSON, so no column on either backend.
 *   2026-12-16 — AppListOptions.audience and appListedTo(): a public listing shows an app opened to
 *     signed-in people or to one organism only to readers that audience admits (decision 2026-12-17,
 *     decision-the-app-listing-follows-the-app-s-audience).
 *   2026-12-12 — AppMarks gains `feedback` ('off' | 'on' | 'hidden'): the app's feedback channel
 *     (services/app/feedback.ts). In the manifest JSON, so no column on either backend.
 *   2026-11-22 — AppManifest.tour (the app's guided tour, parsed at publish) and tourInviteOff (the
 *     owner switched its invitation off). In the manifest JSON, so no column on either backend.
 *   2026-11-07 — CsmRecord gains `visibility` (public | members | private | organism:<id>) and `version`;
 *     CsmVersionRecord is one replaced version of a CSM. Postgres 0127, SQLite schema-csm-versions.ts.
 *   2026-11-06 — AppManifest.about (AppAbout): the owner's longer text about the app, shown on the app
 *     page (TARGET-093). In the manifest JSON, so no column on either backend.
 *   2026-11-04 — AppVersionSummary: one version as the version list shows it, without the content
 *     (codebase analysis 2026-11-03, item A1). No column on either backend.
 *   2026-10-31 — AppManifest gains `screenshotPublic`: the owner shows the screenshot of an app that
 *     opens for fewer people to everyone (secaudit2026oct31w2 round 10, W2-12). Manifest JSON.
 *   v1.24.0 — 2026-10-27 — AppManifest gains `publishedByApp`, the app whose grant published the
 *     version (secaudit2026oct26, own-app-consent:app-grant-publisher-reads-as-owner). Manifest JSON.
 *   v1.23.0 — 2026-10-25 — AppManifest gains `publishedBy`, the principal that published the version
 *     (secaudit2026oct22, own-app-silent-ignores-publisher-and-owner-narrowing). Inside the manifest
 *     JSON, so no column on either backend.
 *   v1.22.0 — 2026-10-25 — SubdomainSiteRecord gains `heldSince`: the label of a removed app is held.
 *     Postgres 0117, SQLite safeAddColumn (secaudit2026oct22, app-label-recycled-after-delete).
 *   v1.21.0 — 2026-10-25 — SubdomainSiteRecord gains `origin` (SubdomainSiteOrigin): who chose the
 *     label, the operator or a publish. Postgres 0116, SQLite safeAddColumn (secaudit2026oct22).
 *   v1.20.0 — 2026-10-25 — AppManifest gains `intake`: the public forms a version submits to, read
 *     from the bytes at publish. It lives in the manifest JSON, no migration.
 *   v1.19.0 — 2026-10-18 — AppMarks gains `info` and `tucked`; a draft's manifest may carry
 *     `draftNotice` (AppDraftNotice), what the draft is changing. Both live in JSON, no migration.
 *   v1.18.0 — 2026-10-17 — AppRecord gains `access`: who may open the app (absent anyone,
 *     'signed-in', 'organism:<id>'), separate from the listing.
 *   v1.17.0 — 2026-10-12 — AppRecord gains `community` and AppListOptions `includeCommunity`: a
 *     parked app can be listed to the node's signed-in members only. AppListing names the three
 *     states (listed, community, unlisted) and appListingOf reads them from a record.
 *   v1.16.0 — 2026-10-11 — A morsel is pacing, never a price: AppManifest.priceMorsels is
 *     `tollMorsels`, and AppPurchaseRecord's priceMorsels / transactionFeeMorsels are `tollMorsels` /
 *     `operatorShareMorsels` (the SQL columns keep their names).
 *   v1.15.0 — 2026-10-02 — AppManifest gains `designSpec`: the design spec's stamp (services/app-design-spec.ts).
 *   v1.14.0 — 2026-10-02 — AppManifest gains `formatMd`: the owner's extension action that answers ?format=md.
 *   v1.13.0 — 2026-10-02 — AppManifest gains `workspaces`: the workspaces an app declares it needs.
 *   v1.12.0 — 2026-09-28 — AppManifest gains `configSchema`: the config an app declares it needs.
 *   v1.11.0 — 2026-09-28 — The package, template-listing and package-instance types moved unchanged
 *     to src/storage/types/packages.ts (max-file-lines).
 *   v1.10.0 — 2026-09-11 — AppSeo gains `announcedAt`: when IndexNow was last told about the app,
 *     server-stamped by services/search-announce/indexnow.ts and never taken from the owner's update door.
 *   v1.9.0 — 2026-08-29 — AppManifest gains `legal`: the app's own legal pages by kind (terms,
 *     privacy, imprint, refunds, accessibility, cookies, support), each markdown, HTML or a URL.
 *   v1.8.0 — 2026-08-29 — AppManifest gains `marks` (the badge and install-chip switches),
 *     `authorship` (a named person who reviewed the app and answers for it) and `authorshipLog`
 *     (every declaration and withdrawal, for the audit). PATCH-only, JSON on both providers.
 *   v1.7.0 — 2026-08-27 — AppManifest gains `track` (TARGET-074): which build track made this app
 *     (classic | atelier), parsed from the head meta at publish, carried forward, absent = classic.
 *   v1.6.0 — 2026-08-25 — AppVersionSize: a version's three numbers without its bytes, so the
 *     publish path can state how fast an app is growing without reading its whole history.
 *   v1.5.0 — 2026-08-24 — AppManifest gains `dataMap` (TARGET-073): the SUMMARY of where this app
 *     puts what. On the manifest for the same reason aiPosture is; the map itself is a public memory
 *     record at the address in `docKey`, because its rows carry a sentence each.
 *   v1.0.0 — 2026-07-13 — Extracted from src/storage/interface.ts (max-file-lines)
 *   v1.1.0 — 2026-07-16 — AppManifest gains `cortex.agents` (Agent-Bundled Apps Slice 1):
 *     declarative crew-defs an app ships, validated at publish (crew-def-schemas.ts).
 *   v1.3.0 — 2026-08-11 — AppManifest gains `specCheck`: the build-spec state of the last publish,
 *     stored only when it was not clean. Owner-only, on the manifest for the same reason aiPosture
 *     is — a JSON blob on both providers, so no migration and no second place to keep in sync.
 *   v1.2.0 — 2026-08-01 — AppManifest gains `aiPosture` (TARGET-058 Phase 5): the app's own AI
 *     transparency statement plus the publish check's finding. On the manifest, so it needs no
 *     storage migration and survives a fork.
 *   v1.4.0 — 2026-08-19 — AppSummaryRecord — an app as a LISTING sees it, without its bytes. The field is
 *     omitted rather than emptied so a caller needing content fails to compile.
 */
import type { SemanticAnnotation } from './common.js';
import type { AppAiPosture } from '../../services/app-record/ai-posture-types.js';
import type { DataMapStamp } from '../../services/data-map-record/data-map-types.js';

/**
 * The `cortex` section of an app manifest. `agents` carries the DECLARATIVE crew-defs
 * the app ships (crewaimeat crew_def shape) — validated against CrewDefSchema at
 * publish, stored as data, NEVER executed by the node. The owner's own fleet reads
 * them back via app_get (`manifest.cortex.agents`) on a deploy-app-agent task.
 * Stored loosely typed so the storage layer stays decoupled from the Zod model.
 */
export interface AppManifestCortex {
  agents?: Record<string, unknown>[];
}

/** The owner's switches on the node's served chrome. Absent = on. */
export interface AppMarks {
  /** The "back to the node · publish your own app" attribution badge. */
  badge?: boolean;
  /** The browser "Install this app" chip on the app's own origin. */
  install?: boolean;
  /** The "Use with your AI" mark, served when the app has public app tools or bound skills. */
  aiUse?: boolean;
  /** The app-info mark: the version, when it was last updated and what changed (utils/app-info-badge.ts). */
  info?: boolean;
  /**
   * The row's starting state for a visitor who has not chosen: true tucks the optional marks away
   * until the pointer comes near the corner. Absent = false, the marks are in view. The AI label and
   * the cookie mark are never tucked. A visitor's own choice wins and is kept per app in the browser.
   */
  tucked?: boolean;
  /**
   * The feedback channel (services/app/feedback.ts): 'off' takes no feedback, 'on' shows the feedback
   * mark on the served app, 'hidden' takes feedback through the feedback page, a direct link and the
   * agent tool without the mark. Absent = off (Jouni, 2026-12-12).
   */
  feedback?: 'off' | 'on' | 'hidden';
  /**
   * The error reporter (services/app-record/error-report-script.ts): false serves the app without it and
   * the node records no report for it. Absent = on, while the node's AIMEAT_APP_ERRORS is on.
   */
  errorReports?: boolean;
  /**
   * The owner's own analytics tags on this app (services/visibility/analytics-tags.ts): false serves the
   * app without Clarity and Google Analytics. Absent = on, while the owner has set a tag and the node's
   * AIMEAT_ANALYTICS_TAGS is on.
   */
  analytics?: boolean;
}

/**
 * What the app's draft is changing, in one sentence, with who wrote it and when. Kept on the DRAFT's
 * manifest only (services/app/news.ts): the owner and the people holding a development right see it
 * on the app page, a visitor never does (Jouni, 2026-10-18), and promoting the draft makes it the
 * version's roadmap line when the publisher gives none.
 */
export interface AppDraftNotice {
  text: string;
  /** The account that wrote it. */
  by: string;
  at: string;
}

/** A natural person's declaration that they reviewed this app and answer for it. */
export interface AppAuthorship {
  /** The person's name as they want it served. 1-120 characters. */
  name: string;
  /** The GHII of the account holder who declared it. Always an owner principal, never an agent. */
  declaredBy: string;
  /** ISO timestamp of the declaration. */
  declaredAt: string;
}

export interface AppAuthorshipLogEntry {
  at: string;
  by: string;
  action: 'declared' | 'cleared';
  /** The name declared, or the name that was cleared. */
  name: string;
}

/** How many authorship changes the manifest keeps. Older ones fall off the front. */
export const AUTHORSHIP_LOG_MAX = 50;

/**
 * The legal pages an app can publish about ITSELF, because the app and not the platform answers
 * for what it does: a shop needs its own terms, an app that handles personal data its own privacy
 * notice. Each kind is a page on the app's own origin (`/terms`, `/privacy`, …) and on the apex.
 * The set is what the law and the app stores ask for (services/app/legal.ts names the source of
 * each): terms of use, privacy notice, imprint (who is behind this, DSA Art. 30(7) and the
 * e-commerce directive), refunds and withdrawal (consumer rights), accessibility statement (EAA),
 * cookies (ePrivacy) and support (the contact the app stores require).
 */
export type AppLegalKind = 'terms' | 'privacy' | 'imprint' | 'refunds' | 'accessibility' | 'cookies' | 'support';
export const APP_LEGAL_KINDS: readonly AppLegalKind[] =
  ['terms', 'privacy', 'imprint', 'refunds', 'accessibility', 'cookies', 'support'];

/** One legal page: written here in markdown or HTML, or a link to where it already lives. */
export interface AppLegalDoc {
  format: 'markdown' | 'html' | 'url';
  /** The page text, the HTML document, or the absolute https URL. */
  content: string;
  updatedAt: string;
  /** GHII of the principal that set it. */
  updatedBy: string;
  /**
   * The AI-provenance record minted for this text at the time it was set (services/app/legal.ts,
   * through the same provenanceForWrite() every published app goes through). The served page
   * carries the record's marks and, when the law asks for it, the visible label. Absent on a page
   * set before 2026-08-29 or on a node with provenance switched off.
   */
  aiProvenanceId?: string;
  /**
   * The facts an accessibility statement was written from, when the node wrote it
   * (services/app/internal/accessibility-statement.ts): kind `accessibility` set with format `statement`.
   * The page itself is the markdown in `content`; these facts let a catalogue say how far the app
   * meets the standard and when that was checked without reading the page.
   */
  statement?: AccessibilityStatementFacts;
}

/** How far an app meets WCAG 2.2 level AA, as its owner states it. */
export type AccessibilityConformance = 'full' | 'partial' | 'none';

/** The facts behind an app's accessibility statement (EU Web Accessibility Directive model statement). */
export interface AccessibilityStatementFacts {
  conformance: AccessibilityConformance;
  /** The standard measured against; one value today. */
  standard: 'WCAG 2.2 AA';
  /** The day the app was last checked, YYYY-MM-DD. */
  checked: string;
  /** Who checked: the owner or their AI (`self`), or an independent assessor (`outside`). */
  method: 'self' | 'outside';
  /** What does not work for everyone, one plain sentence each, with the way around it where there is one. */
  limitations: string[];
  /** The language the statement is written in. */
  language: 'en' | 'fi' | 'es';
  /** Where a person reports a barrier: an email address or an https address. Absent: the app's support page or its owner. */
  contact?: string;
}

/**
 * The per-kind merge both providers apply on updateAppMeta: a document replaces that kind, null
 * removes it, an absent kind is left alone. Returns undefined when nothing is left, so a manifest
 * with no legal pages carries no empty object.
 */
export function mergeLegal(
  current: Partial<Record<AppLegalKind, AppLegalDoc>> | undefined,
  patch: Partial<Record<AppLegalKind, AppLegalDoc | null>>,
): Partial<Record<AppLegalKind, AppLegalDoc>> | undefined {
  const next: Partial<Record<AppLegalKind, AppLegalDoc>> = { ...current };
  for (const [kind, doc] of Object.entries(patch) as Array<[AppLegalKind, AppLegalDoc | null | undefined]>) {
    if (doc === undefined) continue;
    if (doc === null) delete next[kind];
    else next[kind] = doc;
  }
  return Object.keys(next).length ? next : undefined;
}

/** The owner's longer text about an app (AppManifest.about). */
export interface AppAbout {
  /** Markdown, at most APP_ABOUT_MAX_CHARS characters, rendered with every character escaped. */
  text: string;
  /** The language the text is written in, a BCP 47 tag such as `fi` or `en`. */
  lang: string;
}

export interface AppManifest {
  /** Summary of the roadmap committed with this app version. */
  roadmap?: { at: string; version: number; done: number; wanted: number };
  /** A draft's manifest only: what the draft is changing (AppDraftNotice). Never on a live version. */
  draftNotice?: AppDraftNotice;
  /**
   * The design spec's stamp (services/app/design-spec.ts): when it was last written, by whom, against
   * which app version, at which revision, and how big it is. Never the prose. Refreshed by every
   * write of the spec and copied forward by every publish.
   */
  designSpec?: { at: string; by: string; version: number; revision: number; bytes: number };
  /**
   * The owner's choice to show the app's screenshot to everyone while the app itself opens for fewer
   * people (signed-in, or one organism). Absent or false: the screenshot follows who may open the app
   * (routes/apps/open.ts screenshotGateRefused). Set through the app's settings, copied forward by
   * every publish. No effect on an app anyone may open.
   */
  screenshotPublic?: boolean;
  /**
   * The app's guided tour (services/app/tour.ts), parsed from its
   * `<script type="application/json" id="aimeat-tour">` block at every publish and never carried
   * forward: a version without the block has no tour. The Atelier kit draws it from the same block;
   * App Catalog shows the invitation switch only while this is present, and an AI reads the steps here.
   */
  tour?: { tours: Array<{ id: string; title?: string | Record<string, string>; version: number; steps: Array<Record<string, unknown>> }>; languages: string[] };
  /**
   * The owner switched the tour's one-time invitation off (settings `tour_invite: false`). Absent:
   * the invitation shows to a first-time visitor when the app has a tour. Copied forward by every
   * publish, and written into the served app's #aimeat-app-ref block as `tour_invite: false`.
   */
  tourInviteOff?: boolean;
  /**
   * The owner's longer text about the app, for people: what it does, for whom and how it is used
   * (markdown, written in `lang`). The app page opens with it under the name and the description, in
   * the server-written block a reader without JavaScript gets (utils/app-page-body.ts, TARGET-093).
   * Set through the app's settings (`about`, `about_lang`), copied forward by every publish.
   */
  about?: AppAbout;
  /**
   * Who published this version: the principal of the publish (a GHII, a GAII or an `eco:` app).
   * Public provenance. Absent on versions published before 2026-10-25. The owner's own app asks the
   * owner before a version another account published gets a permission the owner's grant lacks
   * (services/app/own-app-consent.ts).
   */
  publishedBy?: string;
  /**
   * The app (`<author>/<filename>`) whose grant published this version, beside `publishedBy`, which is
   * then the owner the grant acts for. Public provenance, never carried forward. When the granting
   * app's author is another account, the owner's own app asks the owner for the words this version
   * adds (services/app/own-app-consent.ts; secaudit2026oct26).
   */
  publishedByApp?: string;
  name: string;
  description: string;
  // Per-locale descriptions (BCP-47-ish keys, e.g. 'en', 'fi'), extensible to more languages.
  // The catalogue shows the entry matching the viewer's UI language, falling back to `description`.
  // `description` stays the canonical/default; this map is purely additive. Mirrors the
  // `SystemPromptRecord.locales` convention in this file.
  descriptions?: Record<string, string>;
  version: string;              // semver string (display-only)
  category: string;
  tags: string[];
  icon?: string;
  authorDisplay: string;
  usesCortex: string[];         // cortex extension names used
  cortex?: AppManifestCortex;   // agent-bundled apps: declarative crew-defs (see above)
  /**
   * The config the app declares it needs (services/app/config.ts), parsed from its
   * `<script type="application/json" id="aimeat-config">` block at every publish. The bytes are the
   * source, so it is never carried forward: a version without the block has no config.
   */
  configSchema?: Record<string, unknown>;
  /**
   * The workspaces the app declares it needs (services/app/workspaces.ts), parsed from its
   * `<script type="application/json" id="aimeat-workspace">` block at every publish, never carried
   * forward. The contract is what the set composer matches on.
   */
  workspaces?: Array<{ contract: string; name: string; manifest: Record<string, unknown>; schemas?: Record<string, Record<string, unknown>>; readme?: string }>;
  /**
   * The public intake forms this version submits to, read from its
   * `<meta name="aimeat-intake" content="org/ws/formId ...">` at every publish and never carried
   * forward (services/internet-opening/intake-forms.ts). An app opened to the internet on a closed node opens
   * these forms with it (services/internet-opening/).
   */
  intake?: Array<{ org: string; ws: string; formId: string }>;
  /**
   * The app's PACING amount: the morsels taking the app once moves (POST /v1/app-store/purchase),
   * 0 or absent = unpaced. A morsel is pacing, never a price, and an app has no money price yet. A
   * manifest stored before 2026-10-11 under the old key `priceMorsels` is read as this field by both
   * storage providers (storage/app-manifest-pacing.ts); responses mirror it as the deprecated
   * `priceMorsels` until 4.0.0 (services/app-record/pacing.ts).
   */
  tollMorsels?: number;
  licenseType?: 'single' | 'lifetime';
  // Provenance: when this app was created by forking another app, this records the
  // source it derived from (cross-owner). Set by the fork endpoint, never accepted
  // from the publish payload. Mirrors the Foundry packaging `forkedFrom` convention.
  forkedFrom?: {
    owner: string;              // source app's bare owner name
    filename: string;           // source filename
    version: number;            // source version that was forked
    node?: string;              // source node id (reserved for cross-node forks)
    /** An owner's copy of their own app: the date the source's plain extension and cortex names are
     *  judged by (services/component-address/app-name-context.ts), so the copy calls what the source calls. */
    namesSince?: string | null;
  };
  /**
   * What the app says about the AI inside it (TARGET-058): which modalities it generates, whether it
   * shows the user a label, and whether it publishes on matters of public interest — plus the
   * publish check's finding when the app requests `ai:use` and says nothing at all.
   *
   * On the MANIFEST deliberately: it is already a JSON blob on both storage providers, so this needs
   * no migration, no second place to keep in sync, and it travels with every mechanism that already
   * copies a manifest — an update, a FORK (a fork of a generative app is still a generative app), a
   * backup, a purchase snapshot. Optional everywhere: an app that declares nothing is `undefined`,
   * never a validation failure, because one bad manifest field silently delists every offering an
   * app has. See services/app/ai-posture.ts.
   */
  aiPosture?: AppAiPosture;
  /**
   * The app's own answer to `?format=md`: an action of the owner's own extension that returns the
   * markdown (services/app/format-md.ts). Read from `<meta name="aimeat-format-md">` on every
   * publish and never carried forward; a fork drops it, because the extension stays its owner's.
   */
  formatMd?: { extension: string; action: string };
  /**
   * Which build track made this app (TARGET-074): `atelier` when the app declared
   * `<meta name="aimeat-track" content="atelier">` in its head, `classic` when it declared that,
   * and absent when it declared nothing — which reads as classic, because every app that existed
   * before the tracks did is a classic app. Parsed from the published bytes at publish time and
   * carried forward on updates that stop declaring it, so an edit session months later loads the
   * guide this app was actually built with instead of mixing the two vocabularies.
   *
   * On the MANIFEST for the same reasons `aiPosture` is: a JSON blob on both providers, no
   * migration, and it travels with update, fork, backup and purchase snapshot — a fork of an
   * Atelier app is still an Atelier app.
   */
  track?: 'classic' | 'atelier';
  /**
   * The owner's switches on the two pieces of chrome the node adds to a served app: the "publish
   * your own app" badge and the browser-install chip. Absent means ON for both, which is what
   * every app served before the switches existed got. On the manifest for the reasons `seo` is:
   * PATCH-only, JSON on both providers, carried forward by every publish.
   */
  marks?: AppMarks;
  /**
   * The natural person who has reviewed this app and answers for it. Declared by the account
   * holder in person (never by an agent), served as `<meta name="author">` and
   * `<meta name="aimeat-reviewed-by">` in the app's head, and it is what lifts the VISIBLE
   * AI-generated content label: a person examined the substance and can reject it, which is the
   * Art. 50(4) exemption. The machine-readable provenance stays exactly as it was — synthesis may
   * have happened, and the record says so. Absent means nobody has declared.
   */
  authorship?: AppAuthorship;
  /**
   * Every declaration and withdrawal of `authorship`, newest last, so the label's history is
   * auditable: who put a name on this app, which name, and when it came off. Owner-only in the
   * listing; capped at AUTHORSHIP_LOG_MAX entries.
   */
  authorshipLog?: AppAuthorshipLogEntry[];
  /**
   * The app's own legal pages, by kind (AppLegalKind). Content lives here so it travels with the
   * app through update, fork, backup and restore; the public listing strips the content and
   * carries only which kinds exist, their format and when they changed.
   */
  legal?: Partial<Record<AppLegalKind, AppLegalDoc>>;
  /**
   * The SUMMARY of this app's data map — what it stores, in how many rows, on how weak a basis, and
   * how much of it nobody has explained. Here for the same reason `aiPosture` is: a JSON blob on both
   * providers, so no migration and no second place to keep in sync, and it rides along with every
   * mechanism that already copies a manifest.
   *
   * The summary only. The map itself is a memory record at `apps.{appId}.datamap` (see
   * services/data-map/data-map-store.ts), because the rows carry a sentence each — why this data is
   * HERE and not somewhere else — and prose belongs in a record rather than on a manifest that every
   * listing loads. `stamp.docKey` is the address, so nothing has to guess it.
   *
   * `gap` inside it is OWNER-ONLY, like `aiPosture.gap`: `publicDataMap()` strips it.
   */
  dataMap?: DataMapStamp;
  /**
   * Present only when the LAST publish did not carry the build spec that was in force at the time
   * (services/app/internal/spec-gate.ts). A clean publish stores nothing and clears whatever was here, so
   * this reads as "the state right now" rather than an accusation an app can never shed.
   *
   * OWNER-ONLY, like `aiPosture.gap`: the catalogue strips it for anybody else. It exists so a skip
   * the owner authorised is still visible to them a month later, which the publish response — read
   * once, by an agent — cannot be. Never accepted from a publish payload.
   */
  specCheck?: { status: 'stale' | 'missing' | 'skipped'; at: string };
  /**
   * The app's first publish was made by a node that asks a new app for its data model, or for the
   * reason it has none (services/app/internal/data-model-owed.ts). Set at the first publish, copied
   * forward by every later one, and absent on every app from before the rule, which is therefore
   * never refused for it. Owner-only, and never accepted from a publish payload.
   */
  dataModelOwed?: boolean;
  // Opt-in copy-protection applied to the app's inline (runnable) HTML at serve time.
  // All flags default OFF. HONEST LIMITS: client HTML a browser runs can always be
  // copied by anyone who can view it — these only raise the cost of casual theft
  // (obfuscate), deter rehosting (domainLock), remove the one-click source download
  // (noRawDownload), and make a leaked copy traceable (watermark). Real protection is
  // keeping value in a server-side extension. See docs/app-developer-ai-guide.md.
  protection?: AppProtection;
  /**
   * Whether this app should be findable in a search engine, and what it should say about itself
   * when it is. Absent means NOT search-visible — the default is off, deliberately: a published
   * app is public and shareable by link from the moment it exists, and search visibility is a
   * separate, later decision its owner makes on purpose. Reach is not a side effect of pressing
   * publish.
   *
   * On the MANIFEST for the same reasons `aiPosture` and `dataMap` are: it is already a JSON blob
   * on both storage providers, so no migration and no second place to keep in sync, and it travels
   * with update, fork, backup and purchase snapshot. The OPERATOR's block is not here — it lives on
   * the record beside `operatorHidden`, because the owner must not be able to lift it by
   * republishing.
   *
   * The four description fields are all optional. Left empty, the serve-time metadata is derived
   * from what the app already declares: `manifest.name`, `manifest.description`, `manifest.tags`,
   * and the app's own screenshot. An owner who wants search visibility should not be made to write
   * a second copy of what they have already written.
   */
  seo?: AppSeo;
}

/** One app's search-visibility decision, and what it says about itself when the answer is yes. */
export interface AppSeo {
  /** The OWNER's switch. Absent or false means the app is not search-visible. */
  index?: boolean;
  /** When the owner asked, in `review` mode. Set alongside `index` on their request. */
  requestedAt?: string;
  /**
   * The operator who approved, in `review` mode, and when. NEVER writable through the owner's own
   * update door — otherwise an owner approves themselves and the review mode means nothing.
   */
  approvedBy?: string;
  approvedAt?: string;
  /** Overrides the derived `<title>` and `og:title`. Empty uses `manifest.name`. */
  title?: string;
  /** Overrides the derived meta description. Empty uses `manifest.description`. */
  description?: string;
  /** Overrides the derived keywords. Empty uses `manifest.tags`. */
  keywords?: string[];
  /** Overrides the social image. Empty uses the app's own screenshot when it has one. */
  image?: string;
  /** Overrides the derived `<html lang>`. Empty reads the app's own `aimeat-locales` meta. */
  lang?: string;
  /**
   * When the search engines were last told about this app through IndexNow (services/search-announce/indexnow.ts).
   * Server-stamped after an accepted notice; never taken from the owner's update door.
   */
  announcedAt?: string;
}

export interface AppProtection {
  obfuscate?: boolean;      // obfuscate the app's inline <script> blocks at serve time
  domainLock?: boolean;     // only run on this node's app origin (guard script)
  watermark?: boolean;      // embed an invisible, operator-decodable per-serve fingerprint
  noRawDownload?: boolean;  // block the raw attachment download — inline (runnable) only
}

export interface AppRecord {
  ownerGaii: string;
  ownerName: string;
  filename: string;
  versionNumber: number;        // auto-incremented per filename+owner
  manifest: AppManifest;
  mimeType: string;
  size: number;
  data: Buffer;
  accessCode?: string;
  createdAt: string;
  // Parked apps are hidden from the public catalogue/gallery/search but stay fully
  // usable by their owner (and the owner's agents). A property of the app
  // (owner+filename), mirrored onto every version row. Default false = published.
  parked?: boolean;
  // Community listing: when true on a PARKED app, the app is listed to every signed-in member of
  // this node (the catalogue's community list) while every public surface keeps treating it as
  // parked. Meaningless without `parked`; the pair is written together by setAppListing, so
  // listed = !parked, community = parked && community, unlisted = parked && !community.
  // A property of the app (owner+filename), mirrored onto every version row. Default false.
  community?: boolean;
  /**
   * Who may OPEN the app, which is separate from where it is listed. Absent means anyone.
   * Otherwise 'signed-in' (any account of this node), 'organism:<organismId>' (the members of
   * one organism) or 'owner' (the app's owner only). Stored as given; the service validates it. A property of the app
   * (owner+filename), written to every version row by setAppAccess.
   */
  access?: string;
  // Fork permission: when true, ANY authenticated user may fork this app into their
  // own catalogue via POST /v1/apps/:owner/:filename/fork. When false (default), only
  // the owner and the owner's own agents (same owner component) — and operators — may
  // fork it. A property of the app (owner+filename), mirrored onto every version row.
  // Governs the sanctioned Fork feature + provenance; it does NOT prevent manual
  // copying of a viewable app's client HTML (see docs/app-developer-ai-guide.md).
  // Default false.
  forkable?: boolean;
  // Operator moderation: when true, the app is removed from EVERY public surface
  // (catalogue/gallery/search/discovery) AND from public download — only the owner
  // (who sees a "moderated by operator: hidden" badge) and operators can still see
  // it. Unlike `parked`, the OWNER cannot lift this; only an operator can. A
  // property of the app (owner+filename), mirrored onto every version row. The
  // audit fields record who hid it, when, and why. Default false = visible.
  operatorHidden?: boolean;
  operatorHiddenBy?: string;   // operator owner name who hid it
  operatorHiddenAt?: string;   // ISO timestamp
  operatorHideReason?: string; // optional operator-supplied reason (shown to owner)
  /**
   * `operatorHidden` is read, not stored: the owner's account is closed, or a moderator decided against
   * the app (storage/withheld-state.ts). A write that copies the row's hide leaves this one out.
   */
  withheld?: true;
  /**
   * Operator moderation of SEARCH VISIBILITY specifically, and a narrower instrument than
   * `operatorHidden`: the app stays fully usable, listed and shareable, and only stops being
   * findable through a search engine. That is the proportionate answer to someone using an app
   * origin to farm keywords on the operator's domain — taking the app away from its users would
   * not be.
   *
   * On the RECORD rather than in `manifest.seo`, for the same reason `operatorHidden` is on the
   * record: the owner writes the manifest, and a block the owner can lift by republishing is not a
   * block. Only an operator can set or clear it. Default false = the owner's own switch decides.
   */
  operatorSeoBlocked?: boolean;
  operatorSeoBlockedBy?: string;   // operator owner name who blocked it
  operatorSeoBlockedAt?: string;   // ISO timestamp
  operatorSeoBlockReason?: string; // optional operator-supplied reason (shown to owner)
  /**
   * The ATTACHED half of AI provenance (TARGET-058): the id of an `AiProvenanceRecordRow` describing
   * how this app's BYTES were produced. Absent means UNSTATED — never "a human wrote it".
   *
   * Per VERSION, not per app: each published version is its own content, so each carries its own
   * statement. It is also the link that makes the record publicly resolvable — a provenance record
   * is readable by anyone exactly while some public item points at it, and a parked, hidden or
   * access-coded app is not one.
   */
  aiProvenanceId?: string;
}

/**
 * One app as a LISTING sees it: everything except the bytes.
 *
 * `listApps` returned the full record until 2026-08-19, so serving the catalogue meant reading the
 * `data` column of every version row of every app before deduplicating, filtering or paginating —
 * a fixed 3.5 s on the production node whether the caller asked for 1 app or 200.
 *
 * The field is OMITTED rather than filled with an empty Buffer on purpose: a caller that actually
 * needs an app's bytes gets a compile error pointing it at `getApp()`, instead of a zero-length
 * file at runtime.
 */
export type AppSummaryRecord = Omit<AppRecord, 'data'>;

/**
 * Where an app is listed, as one word: `listed` (everywhere, the default), `community` (only in
 * the catalogue listing for signed-in members of this node, nowhere public) or `unlisted` (only
 * its owner sees it in a list). A link opens the app in all three; the access code is the gate
 * for opening. Stored as the `parked` + `community` pair.
 */
export type AppListing = 'listed' | 'community' | 'unlisted';

/** The listing word for a stored app. */
export function appListingOf(app: { parked?: boolean; community?: boolean }): AppListing {
  if (!app.parked) return 'listed';
  return app.community ? 'community' : 'unlisted';
}

/**
 * One published version WEIGHED rather than read: the three columns a size trend needs.
 *
 * `listAppVersions` returns whole records, so asking "how fast is this app growing" through it
 * reads every version's payload — on the app that prompted this (369 versions at ~3 MB each) that
 * is a gigabyte of bytes to answer a question about three numbers. The publish path runs this on
 * every publish, so it has to cost a column scan and nothing more.
 */
export interface AppVersionSize {
  versionNumber: number;
  size: number;
  createdAt: string;
}

/**
 * One published version as the version list shows it: the size line plus the manifest's own
 * version string and the version's provenance record, never the content. GET
 * /v1/apps/:owner/:filename/versions answers anybody, and reading 503 versions with their bytes
 * for it is the read that stalled aimeat.io on 2026-10-23 (codebase analysis 2026-11-03, item A1).
 */
export interface AppVersionSummary extends AppVersionSize {
  /** `manifest.version` of that version; undefined when the manifest carries none. */
  version: string | undefined;
  aiProvenanceId: string | undefined;
}

/** One publish of one app: which app, which version, when. Version 1 is the app's first publish. */
export interface AppPublish {
  filename: string;
  versionNumber: number;
  createdAt: string;
}

/**
 * A single, unpublished DRAFT of an app — the staging slot. At most one draft
 * exists per (ownerGaii, filename); saving again overwrites it. The live app
 * (its published versions) is untouched while a draft exists. Publishing the
 * draft promotes it to a new AppRecord version and clears the draft. A draft is
 * OWNER-ONLY: it is never listed, never public, and is served for preview only
 * against a short-lived signed draft-preview token on the isolated app origin.
 */
export interface AppDraftRecord {
  ownerGaii: string;
  ownerName: string;
  filename: string;
  manifest: AppManifest;
  mimeType: string;
  size: number;
  data: Buffer;
  updatedAt: string;
}

export interface AppListOptions {
  ownerGaii?: string;
  category?: string;
  q?: string;
  tag?: string;
  sort?: 'newest' | 'popular';
  limit?: number;
  offset?: number;
  /** Only apps with no pacing amount (`tollMorsels` absent or 0): the ones opened without taking them first. */
  freeOnly?: boolean;
  // When set, parked AND operator-hidden apps are excluded UNLESS they belong to
  // this GHII, so an owner sees their own parked / operator-hidden apps in listings
  // (the latter carrying operator_hidden=true so the client can badge it) while
  // everyone else does not. Decided purely from who is authenticated — no client
  // flag. Omitted = anonymous/public view: exclude every parked / hidden app.
  viewerGhii?: string;
  // The signed-in member listing: when true together with viewerGhii, parked apps marked
  // `community` are included as well. Only the catalogue listing for a signed-in member sets it
  // (GET /v1/apps and aimeat_app_list); every other caller, and every public surface, leaves it
  // off, so a community app stays out of the sitemap, search, stats and federation by default.
  includeCommunity?: boolean;
  // Operator-only listing: when true, return EVERY app regardless of parked or
  // operator-hidden state (the admin moderation view). Bypasses both filters.
  adminView?: boolean;
  /** List the apps only their owner opens too (an operator's catalogue). Without it, `ownerGaii` or
   *  `adminView`, a listing leaves them out, except the `viewerGhii`'s own (ownerOnlyLeftOut). */
  includeOwnerOnly?: boolean;
  /** Only apps whose `access` is exactly this, e.g. `organism:<id>` for the apps opened to one
   *  organism (services/app/organism-wall.ts). setAppAccess writes it on every version row, so the
   *  filter is applied before the latest version is picked. */
  access?: string;
  /** With `access` `organism:<id>`, and only for a reader who is an active member of it: list the apps that
   *  nothing but their owner's closed account hides too (withheld-state.ts appKeptFor). */
  keptForMembers?: boolean;
  /**
   * Who reads a public listing, for the apps whose own `access` names an audience
   * (services/app/catalogue-page.ts listingAudienceOf). When set, an app opened to signed-in people is
   * listed only when `signedIn` is true, and an app opened to one organism only when that organism's
   * id is in `organismIds`; the apps of `ownerGhii` are always listed. Left out, `access` filters
   * nothing, as for every internal scan. Applied with the parked and hidden rules, so an explicit
   * `ownerGaii` and `adminView` skip it.
   */
  audience?: AppListAudience;
}

/** The reader of a public app listing, as AppListOptions.audience takes it. */
export interface AppListAudience {
  signedIn: boolean;
  organismIds: readonly string[];
  ownerGhii?: string;
}

/**
 * True when a listing leaves this app out because only its owner opens it, also a scan that names no
 * reader (the sitemap, the node's totals). The SQLite listing's SQL twin is in apps-listing.ts.
 */
export function ownerOnlyLeftOut(app: { access?: string | null; ownerGaii: string }, opts: Pick<AppListOptions, 'viewerGhii' | 'includeOwnerOnly'> | undefined): boolean {
  return app.access === 'owner' && !opts?.includeOwnerOnly && !(opts?.viewerGhii && app.ownerGaii === opts.viewerGhii);
}

/** True when an app with this `access` is listed to `audience` (both providers' listings ask it). An app
 *  only its owner opens is ownerOnlyLeftOut's question, asked before this one. */
export function appListedTo(app: { access?: string | null; ownerGaii: string }, audience: AppListAudience | undefined): boolean {
  if (!audience) return true;
  if (audience.ownerGhii && app.ownerGaii === audience.ownerGhii) return true;
  const access = app.access ?? '';
  if (access === 'signed-in') return audience.signedIn;
  if (access.startsWith('organism:')) return audience.organismIds.includes(access.slice('organism:'.length));
  return true;
}

/**
 * True when an app's manifest lists `tag`. A stored manifest may have no tags list (a restored backup
 * wrote it as it came), and such an app has no tag. The SQLite listing's SQL twin is in apps-listing.ts.
 */
export function manifestHasTag(manifest: { tags?: unknown }, tag: string): boolean {
  return Array.isArray(manifest.tags) && manifest.tags.includes(tag);
}

// Subdomain → published-app / redirect mapping (operator-managed).
// kind 'app': target is "owner/filename.html" of a published app.
// kind 'redirect': target is an absolute http(s) URL.
export interface SubdomainSiteRecord {
  subdomain: string;            // primary key, lowercase
  kind: 'app' | 'redirect';
  target: string;
  enabled: boolean;
  createdBy: string;            // GHII of the operator who created the mapping
  createdAt: string;            // ISO timestamp
  updatedAt: string;            // ISO timestamp
  /**
   * Who chose this label. 'operator': the operator routes (or the operator's decision on a row), and
   * the app is served on the apex namespace `<label>.<apex>` too. 'publisher': the label a publish or
   * an open assigned to the app (routes/subdomains.ts ensureAppSubdomain), served only on the app
   * origin `<label>.<appHost>`. Null or absent: a row written before the column existed that the
   * start step could not classify (services/subdomain/site-origin-keep.ts), served as before.
   */
  origin?: SubdomainSiteOrigin | null;
  /**
   * When the app this label served went away (ISO time), so the label is held for that app's owner
   * and no other owner's code is served at the origin its visitors' browser storage belongs to
   * (services/subdomain/held-app-labels.ts). On a redirect: when the app it leads to went away, so the operators
   * were told and it leads to nothing (services/subdomain/internal/app-redirects.ts). Null or absent: the app is
   * there, or the row was not swept yet.
   */
  heldSince?: string | null;
}

/** Who chose a subdomain label (SubdomainSiteRecord.origin). */
export type SubdomainSiteOrigin = 'operator' | 'publisher';

// Fork lineage event — one immutable row per fork, the source of truth for fork
// statistics + the cross-owner lineage graph. Append-only (mirrors app_purchases).
// The child app may later be parked or deleted; this row survives so lineage keeps
// its edges even when a descendant no longer exists.
export interface AppForkRecord {
  id: string;                     // "fork_..."
  sourceOwnerGaii: string;        // canonical GHII of the source app owner
  sourceOwnerName: string;        // bare owner name of the source
  sourceFilename: string;
  sourceVersion: number;          // source version that was forked
  childOwnerGaii: string;         // canonical GHII of the new (forked) app owner
  childOwnerName: string;         // bare owner name of the fork
  childFilename: string;
  forkedByGaii: string;           // the GAII/GHII that performed the fork (audit)
  forkedAt: string;               // ISO timestamp
}

export interface CsmRecord {
  name: string;                  // unique service name (e.g. "hobby-directory")
  definition: Record<string, unknown>;  // Full CsmDefinition as JSON
  jsonSchemaKey: string;         // schema locking key: "csm.{name}"
  serviceType: string;           // directory | marketplace | forum | etc.
  registeredBy: string;          // owner name who registered this CSM
  registeredAt: string;          // ISO timestamp
  updatedAt: string;             // ISO timestamp
  semantic?: SemanticAnnotation;  // Phase 0.7 — JSON-LD-compatible semantic annotation from CSM service.semantic
  federate?: boolean;            // Phase 3.4 — auto-distribute to federation peers
  /**
   * Who may read the CSM on GET /v1/csm: 'public' (anyone), 'members' (any account of this node),
   * 'organism:<id>' (that organism's members) or 'private' (the registering account and its agents
   * and apps). A row stored before 2026-11-07 has none and reads as 'public'.
   */
  visibility?: string;
  /** The definition's version: 1 at create, one up on every PUT /v1/csm/{name}. Absent reads as 1. */
  version?: number;
}

/** One replaced version of a CSM, kept when PUT /v1/csm/{name} writes the next one. */
export interface CsmVersionRecord {
  name: string;
  version: number;
  definition: Record<string, unknown>;
  /** The JSON Schema this version compiled to, as its schema lock held it. */
  jsonSchema: Record<string, unknown>;
  /** The account that registered the CSM. */
  registeredBy: string;
  /** When this version came into force (the CSM's updatedAt while it was current). */
  createdAt: string;
}

// MSM — Machine Service Manifest (external API integrations)
export interface MsmRecord {
  name: string;                    // unique service name
  definition: Record<string, unknown>;  // Full MsmDefinition as JSON
  category: string;                // data | utility | image | communication | analytics | analysis
  authType: string;                // bearer | query_param | oauth2 | api_key | none
  actionsCount: number;            // number of actions defined
  registeredBy: string;            // owner name
  registeredAt: string;            // ISO timestamp
  updatedAt: string;               // ISO timestamp
  federate?: boolean;              // share across federation
}

// Node Portal (Site)
export interface SiteChangeLogEntry {
  id: string;
  action: 'template_upload' | 'template_delete' | 'import' | 'cache_invalidate' | 'app_publish' | 'app_update' | 'app_delete' | 'memory_set' | 'memory_delete' | 'layout_set' | 'layout_delete' | 'layout_restore';
  summary: string;
  changedBy: string;
  changedAt: string;
}

// ── System Prompts ──────────────────────────────────────────────────

export interface SystemPromptRecord {
  id: string;
  group: string;
  name: string;
  description: string;
  content: string;
  locales?: Record<string, string>;
  active: boolean;
  variables: string[];
  usedIn: string[];
  version: number;
  updatedAt: string;
  updatedBy: string;
}

export interface SystemPromptVersionRecord {
  promptId: string;
  version: number;
  content: string;
  locales?: Record<string, string>;
  changedBy: string;
  changedAt: string;
  changeNote?: string;
}

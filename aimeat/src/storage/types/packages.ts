/**
 * @file src/storage/types/packages.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Package, template-listing and package-instance record types. Moved unchanged out of
 *   src/storage/types/apps.ts, which had passed the 800-line limit; re-exported from
 *   src/storage/interface.ts like every other types file.
 * @version-history
 *   2026-12-26 — PackageRecord.archivedFrom and TemplateListingRecord.proposedEdit (migration 0200; security
 *     review portion 63, decisions U4-2 and U4-5).
 *   2026-12-26 — PackageFilter.withoutContent: a list reads no component content (security review
 *     portion 63, F-a0f1331112).
 *   2026-12-21 — UpstreamRef.via: how a pull trusted its source (security review portion 29,
 *     F-e0c6806dad). The upstream is a JSON column on both providers, so nothing migrates.
 *   v1.5.0 — 2026-12-05 — PackageInstanceRecord.setInstall and dependencyInstances (migration 0145).
 *   v1.4.0 — 2026-10-17 — PackageRecord.visibility takes 'members' and 'organism:<id>' (plan
 *     doc-mvcn6c7e4e5q, V3.7). The column is TEXT on both providers, so nothing migrates.
 *   v1.3.0 — 2026-10-11 — Comment only: an app's `priceMorsels` is its pacing amount, not a price.
 *   v1.2.0 — 2026-10-02 — PackageRecord status gains `withdrawn` (package sale design, phase 5: T6).
 *   v1.2.0 — 2026-12-12 — PackageComponentType gains `function`: an AI function made in the installer's account (AI functions phase 5).
 *   v1.1.0 — 2026-09-30 — PackageComponentType gains `skill`: a package carries the skills bound to its
 *     apps (wish-a-package-carries-the-skills-bound-to-its-apps).
 *   v1.0.0 — 2026-09-28 — Pure extraction from src/storage/types/apps.ts (max-file-lines), in the
 *     change that gave PackageInstanceRecord `mode` and `forkedAt`.
 */

// ── Packages & Templates ────────────────────────────────────────────

/** Shared type alias for all AIMEAT component types that can be included in a package. */
/**
 * `skill`: an app's operating guide, a SKILL.md pack bound to one app component of the same package
 * (services/packages/install/package-skill-component.ts). The installer publishes it in their own skill registry,
 * bound to their installed copy of that app.
 */
export type PackageComponentType = 'csm' | 'extension' | 'cortex' | 'app' | 'msm' | 'memory' | 'translation' | 'skill' | 'function';

/**
 * What an `app` component carries besides its bytes, so an installed app is not a nameless blob.
 *
 * ONLY THE FIELDS AN APP NEEDS TO LOOK LIKE ITSELF. Everything else on `AppManifest` is deliberately
 * absent, and the absences are the design rather than an oversight: `seo` (an operator's search
 * approval must not ride into another owner's copy), `marks`/`authorship`/`legal` (the named human
 * who answers for the app — carrying them puts one person's name and legal statements on another
 * person's copy), `aiPosture`/`track`/`specCheck` (re-derived from the bytes at publish),
 * `protection`/`priceMorsels`/`licenseType`/`forkedFrom`/`aiProvenanceId` (the source owner's own
 * commercial decisions and the provenance of the version published THERE; `priceMorsels` is the 3.x
 * name of the app's pacing amount, never a price, and the installer sets its own).
 *
 * THE DATA MAP IS THE ONE THAT TRAVELS AS A DOCUMENT RATHER THAN A STAMP. `AppManifest.dataMap` is
 * a summary whose `docKey` addresses `apps.<id>.datamap`, and the installed copy's id is not the
 * author's, so the stamp would point at a record that does not exist on this node — which is why it
 * was left out entirely, and why every packaged app installed as having no map at all. `datamap`
 * here is the MAP, the paragraph about what the app is for and the row-by-row account of where its
 * data goes; the installer writes it under the name this node gave the app and stamps the manifest
 * from what it wrote. The promise the app makes about its data is the author's to make, and it is
 * the first thing an AI opening an unknown app reads.
 */
export interface PackageAppMeta {
  name?: string;
  description?: string;
  descriptions?: Record<string, string>;
  version?: string;                // the display semver, not the identity
  category?: string;
  tags?: string[];
  icon?: string;
  usesCortex?: string[];
  /**
   * The app's data map, spec `aimeat.datamap/2` (services/data-map/data-map-types.ts).
   *
   * Typed loosely HERE and nowhere else: a storage type may not import a service's, and a package is
   * somebody else's file besides. The installer validates the spec and every field before a byte is
   * written, and a map of an unknown spec is dropped rather than coerced.
   */
  datamap?: Record<string, unknown>;
}

/** A single component within a package version. */
export interface PackageComponent {
  id: string;                      // "csm-signage", "app-kiosk", "cortex-signage"
  type: PackageComponentType;
  label: string;                   // human-readable "Kiosk Display App"
  content: string;                 // raw content (YAML, JS, HTML, JSON)
  contentHash: string;             // SHA-256 of content (for change detection)
  dependencies: string[];          // references to other component IDs ["csm-signage"]
  /**
   * Per-component metadata that travels with the bytes. `meta.app` is a PackageAppMeta.
   *
   * WHY A FIELD AND NOT MORE HTML. Until this existed `content` was the only thing the ZIP round
   * trip carried, so a packaged app arrived named "Installed from package" with no icon and no
   * category. The alternative — encoding it in the HTML — is what bundled crews had to do, and it
   * means the installer must parse an app's source to render a listing row.
   *
   * Optional on purpose: a package written before this field, or by another node, has none, and
   * every reader falls back to what it did before.
   */
  meta?: Record<string, unknown>;
}

/**
 * Where a package came from, when it was pulled off another node.
 *
 * WHY THE PUBLISHED INSTANT AND NOT THE VERSION. `v{YYYY}-{MM}-{DD}-{HHmm}` happens to sort
 * lexicographically for versions this node generated, but it is a local convention: a peer on other
 * code, a package imported from a ZIP with an arbitrary version string, and the same-minute `-2`
 * suffix all break it, and nothing validates the string on import. `version` is therefore kept for
 * EQUALITY and display only, and `publishedAt` — taken from inside the signature — is what decides
 * whether a later pull is newer.
 *
 * `publicKey` is pinned on the first pull, so a later pull from the same source signed by a
 * different key is a refusal rather than a silent downgrade. `verifiedAt` is null for a package
 * whose signature could not be checked against a key this node knows, which the manual import road
 * allows and the federation road does not.
 */
export interface UpstreamRef {
  node: string;
  url: string;
  groupId: string;
  version: string;
  publishedAt: string;
  authorGhii: string;
  publicKey: string;
  verifiedAt: string | null;
  /**
   * How the source was trusted at the pull: a federation peer, the package repository the settings
   * name, or a key an operator accepted at an address (`tofu`). A refresh of a copy pulled from a
   * peer is refused once that node is no longer an active peer (package-pull.ts). Absent on a copy
   * pulled before 2026-12-21 and on a ZIP import; the next refresh while the node is still a peer
   * records `peer`. Travels in the JSON column, so nothing migrates.
   */
  via?: 'peer' | 'repository' | 'tofu';
}

/**
 * One record per package version. All versions of the same package share a packageGroupId.
 * Version format: v{YYYY}-{MM}-{DD}-{HHmm} — e.g. v2026-03-15-1701
 */
export interface PackageRecord {
  id: string;                      // UUID — unique per version
  packageGroupId: string;          // "{name}::{author}" — groups all versions
  name: string;                    // "digital-signage" (unique per author)
  author: string;                  // owner name or "operator"
  authorGhii: string;             // creator's GHII

  version: string;                 // "v2026-03-15-1701" (date-time sortable)
  changelog: string;               // what changed from previous version

  description: string;             // short description
  category: string;                // "signage" | "marketplace" | "iot" | "social" | "productivity" | "communication" | "other"
  tags: string[];                  // free-form tags for search
  /** 'members' = every account of this node; 'organism:<id>' = that organism's active members
   *  (services/audience.ts; services/packages/compose/package-read.ts packageVisibleTo). */
  visibility: 'private' | 'members' | 'public' | `organism:${string}`;
  /**
   * `beta`: released on a repository's beta channel only (services/packages/sale/package-entitlements.ts).
   * `withdrawn`: taken back by its author or an operator, with a reason; never served again
   * (services/packages/compose/package-withdrawals.ts).
   */
  status: 'draft' | 'published' | 'beta' | 'archived' | 'withdrawn';
  /**
   * The status an archived version had when it was archived: an archived draft or withdrawn version keeps
   * the readers it had (package-read.ts). Absent on one archived before 2026-12-26.
   */
  archivedFrom?: PackageRecord['status'];

  components: PackageComponent[];  // all components in this version
  manifest: string;                // full package YAML manifest (human-readable)

  /** Set when this version was pulled from another node. Absent on a package made here. */
  upstream?: UpstreamRef;

  createdAt: string;               // ISO 8601
  updatedAt: string;               // ISO 8601 — updated when metadata changes
}

export interface PackageFilter {
  author?: string;
  category?: string;
  status?: string;
  visibility?: string;
  search?: string;
  /**
   * One row per package group: among the rows the other filters keep, the one with the highest
   * version (the version getLatestPublished and an install take), and `total` counts groups. Without
   * it every version is a row of its own and `limit` counts versions.
   */
  latestPerGroup?: boolean;
  /** For a public list: no version that was archived from a status in this list. */
  notArchivedFrom?: ReadonlyArray<PackageRecord['status']>;
  /** For a list: the rows without their components' content (storage/package-list-projection.ts). */
  withoutContent?: boolean;
  limit?: number;
  offset?: number;
}

/** Social/discovery layer. One record per package group (not per version). */
export interface TemplateListingRecord {
  id: string;                      // UUID
  packageGroupId: string;          // links to PackageRecord group
  packageName: string;             // denormalized for queries
  packageAuthor: string;           // denormalized

  publishedBy: string;             // who created the listing
  publishedByGhii: string;        // publisher's GHII

  title: string;                   // display name
  description: string;             // longer markdown description
  screenshots: string[];           // base64 data URIs or relative URLs
  category: string;                // gallery category
  tags: string[];                  // gallery tags

  featured: boolean;               // operator-promoted
  installCount: number;            // incremented on each install
  rating: number;                  // average 0.0–5.0 (denormalized)
  reviewCount: number;             // denormalized count

  status: 'listed' | 'unlisted' | 'moderated' | 'pending_review' | 'rejected' | 'suspended';
  createdAt: string;
  updatedAt: string;

  // Moderation fields
  rejectionReason?: string;
  reviewedBy?: string;
  reviewedAt?: string;
  reviewComment?: string;
  proposedAt?: string;
  proposedBy?: string;
  /**
   * The publisher's edit of an approved listing, beside the approved text until an operator decides
   * (services/packages/catalogue/gallery-edit.ts). For the publisher and an operator only; null clears it.
   */
  proposedEdit?: {
    state: 'waiting' | 'rejected';
    changes: Partial<Pick<TemplateListingRecord, 'title' | 'description' | 'screenshots' | 'category' | 'tags'>>;
    proposedAt: string;
    /** Why an operator rejected it, and when. */
    reason?: string;
    reviewedAt?: string;
  } | null;
}

export interface TemplateReview {
  id: string;                      // UUID
  listingId: string;               // FK to TemplateListingRecord.id
  authorGhii: string;             // reviewer's GHII
  authorName: string;              // display name
  rating: number;                  // 1–5
  comment: string;                 // review text
  createdAt: string;
}

export interface TemplateDiscussion {
  id: string;                      // UUID
  listingId: string;               // FK to TemplateListingRecord.id
  authorGhii: string;
  authorName: string;
  message: string;                 // discussion message
  parentId?: string;               // for threading (reply to another message)
  createdAt: string;
}

export interface TemplateFilter {
  category?: string;
  tags?: string[];
  featured?: boolean;
  status?: string;
  sort?: 'rating' | 'installs' | 'newest';
  search?: string;
  limit?: number;
  offset?: number;
}

/** Tracks an installed copy of a package. */
export interface PackageInstanceRecord {
  id: string;                      // UUID
  packageGroupId: string;          // which package group
  packageVersion: string;          // which version was installed
  packageRecordId: string;         // direct reference to the PackageRecord.id

  owner: string;                   // who installed it
  ownerGhii: string;              // installer's GHII

  label: string;                   // user's name for this instance

  installedComponents: InstalledComponent[];

  status: 'installed' | 'paused' | 'removed';
  /**
   * How the owner may change what this install registered.
   *
   * `managed`: the code and layout of every component come from the package. A local edit is refused
   * (services/packages/install/package-managed.ts) and an update replaces every component. The owner still changes the
   * settings: an app's name, description, access code, parking, search visibility and legal texts.
   * `editable`: the owner may edit anything, and an update keeps what they edited.
   *
   * Absent reads as `editable`: every instance installed before the field existed was one, and
   * nothing already installed changes behaviour.
   */
  mode?: 'managed' | 'editable';
  /**
   * When the owner forked a managed install: it became `editable` in place, kept every address and
   * every record, and stopped receiving updates from its package. Absent when never forked.
   */
  forkedAt?: string;
  /**
   * Whether the daily package check (services/packages/peer/package-upstream-refresh.ts) updates this install by
   * itself when its source has a newer version (true), or tells the owner an update is ready (false).
   * Configurable (Jouni, 2026-09-28): an install sets it; managed installs default to true.
   */
  autoUpdate?: boolean;
  /**
   * The key of the set install this package was installed by (services/install/bundle-owner.ts), or
   * absent for a package installed on its own. The packages of one set install use the copy of a
   * named package that the same set install made (package-dependencies.ts).
   */
  setInstall?: string;
  /**
   * `{ <declared group id>: <instance id> }`: the installed copy of each package this one names in
   * expects.packages that its apps call. Absent when it names none, and on an install made before
   * this field, whose next update decides it once.
   */
  dependencyInstances?: Record<string, string>;
  installedAt: string;
  updatedAt: string;
}

export interface InstalledComponent {
  componentId: string;             // original ID from package "app-kiosk"
  type: PackageComponentType;
  registeredAs: string;            // actual name in system "signage-user1-app-kiosk"
  originalHash: string;            // SHA-256 at install time (for customization detection)
  customized: boolean;             // true if current hash differs from originalHash
  customizedAt?: string;           // when first customization was detected
  /**
   * The SHORT name a cortex or extension component was registered under, as the app components of
   * this instance address it in their rewritten source.
   *
   * WHY IT IS KEPT. An app component's source is rewritten at install time so `/v1/cortex/<name>/`
   * points at THIS instance's copy (component-registrar.ts). A later update re-registers the app
   * from the package's original bytes, and without this map the rewrite cannot be repeated: the
   * updated app would keep the package author's cortex name and 404 its own library. Recovered by
   * re-parsing the package manifest for instances installed before this field existed.
   */
  originalShortName?: string;
}

export interface InstanceFilter {
  owner?: string;
  ownerGhii?: string;
  packageGroupId?: string;
  status?: string;
  limit?: number;
  offset?: number;
}

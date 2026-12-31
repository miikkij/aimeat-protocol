/**
 * @file types.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Core types for the unified cross-domain "master directory" discovery system.
 *   Defines the normalized `DiscoveryEntry` shape every domain maps into, the `DiscoverySource`
 *   adapter interface (the extension seam — adding a content type = registering one adapter), the
 *   per-call `DiscoveryContext`, query `DiscoveryFilters`, and the canonical type/visibility/gating
 *   enums. Pure types + enums only — no runtime logic, no storage access.
 * @structure
 *   - DiscoveryType / CanonicalVisibility / GatingKind — the controlled vocabularies
 *   - DiscoveryEntry — the one shape callers see
 *   - DiscoveryFilters / DiscoveryContext — query inputs
 *   - RawHit / DiscoverySource — the adapter contract (§7 of the design doc)
 * @usage
 *   import type { DiscoverySource, DiscoveryEntry } from '../discovery/types.js';
 * @version-history
 *   2026-12-24 — DiscoveryDataset.terms and the `uses` filter (content reuse).
 *   2026-12-23 — DiscoveryEntry.held (security review portion 41).
 *   v0.9.0 — 2026-12-23 — +'agent' (sources/agents-source.ts); DiscoverySource.textOf, what a row is
 *     matched on; `score` is the answer to the query on one scale for every source (run.ts).
 *   v0.8.1 — 2026-11-01 — DiscoveryDataset.freshness (plan doc-mvwxcas3dom3, D6.1).
 *   v0.8.0 — 2026-11-01 — +'dataset' (a data package, plan doc-mvwxcas3dom3 D1.1) with the entry's
 *     `dataset` block, DiscoveryContext.readerAuth for the package audience rule, and DISCOVERY_TYPES,
 *     the one list routes/discover.ts and mcp/core.ts now read instead of their hand copies.
 *   v0.7.0 — 2026-10-20 — DiscoveryContext.organismCaller: the session asking, for the organism read
 *     rule on the own scope (organismReadableRecords). Without it the memory source keeps no organism
 *     record for anyone but the owner in person and an app grant (secaudit 2026-10, the v57 shape).
 *   v0.6.0 — 2026-10-20 — DiscoveryContext.caller carries the principal kind (isApp, isEcosystem):
 *     a source cannot otherwise tell an app grant, whose identity is the owner's GHII, from an agent
 *     with a namespace of its own (secaudit 2026-10).
 *   v0.5.0 — 2026-09-29 — DiscoveryContext carries the caller's classification reader (TARGET-082).
 *   v0.4.0 — 2026-08-31 — +'tool' (an app's published tool, apps.{appId}.tools). Until now the one
 *     directory that answers "what exists here that I can use?" had no word for the callable thing,
 *     while the manifest itself was already reaching the directory as an untyped 'memory' record.
 *     Four lists carry this vocabulary and all four have to learn the word: this union, VALID_TYPES
 *     in routes/discover.ts, VALID_DISCOVER_TYPES in mcp/core.ts, and the openapi description.
 *   v0.3.0 — 2026-08-30 — +`place` on an entry (the organism and workspace a record lives in, by name),
 *     +`places` facet, +`organism` filter. For the Discover page in the poster face, whose rows say
 *     where a thing is and whose cover lists the places.
 *   v0.2.0 — 2026-08-28 — +'designbook' (TARGET-074 phase 5). NOTE: mcp/core.ts holds a hand-copied
 *     duplicate of this union (VALID_DISCOVER_TYPES) — a new word lands in both or the type never
 *     reaches the MCP door.
 *   v0.1.0 — 2026-06-23 — Phase 0: initial contract (design doc 2026-06-23-master-directory-discovery).
 */
import type { ContentReader } from '../classification/reader.js';
import type { OrganismListCaller } from '../place/namespace-access.js';
import type { PurposeText } from '../text-match/purpose-match.js';
import type { ReuseTerms, ReuseUse } from '../datapackage/reuse-terms.js';

/** The taxonomy an LLM filters on. Extend here + add an llms.txt word when a new kind ships (§7.3). */
export type DiscoveryType =
  | 'capability'
  | 'workflow'
  | 'knowledge'
  | 'decision'
  | 'research'
  | 'material'
  | 'company'
  | 'offering'
  | 'document'
  | 'organism'
  | 'app'
  | 'tool'
  | 'template'
  | 'skill'
  | 'designbook'
  | 'dataset'
  | 'agent'
  | 'memory';

/** Every word of DiscoveryType: the REST type filter and the MCP tool read this one list. */
export const DISCOVERY_TYPES: readonly DiscoveryType[] = [
  'capability', 'workflow', 'knowledge', 'decision', 'research', 'material',
  'company', 'offering', 'document', 'organism', 'app', 'tool', 'template', 'skill', 'designbook', 'dataset', 'agent', 'memory',
];

/** What a `dataset` entry carries beside the common fields: enough to decide and to read it. */
export interface DiscoveryDataset {
  /** `pkg:{owner}/{name}`. */
  packageId: string;
  /** Who reads it: public, members, organism:<id> or private. */
  audience: string;
  /** Rows across every resource of the newest version. */
  rowCount: number;
  resources: Array<{ name: string; rowCount: number; fields: number }>;
  /** When the newest version was published. */
  lastPublishedAt: string;
  /** The newest run that failed, when it did: the package stays on the version above. */
  lastError?: { at: string; message: string };
  /** Fresh, late, stale or unscheduled against the producer's promise (services/datapackage-record/freshness.ts). */
  freshness?: { state: string; reason: string; reason_code: string; due_at: string | null; last_success_at: string | null; limited_by?: string };
  links: { api: string; descriptor: string; odata: string; odps: string; schemaOrg: string; landing?: string };
  /** The licence and what it allows, in five plain uses (services/datapackage/reuse-terms.ts). */
  terms: ReuseTerms;
}

/** Canonical visibility ladder; every domain's native enum collapses into this (design §5). */
export type CanonicalVisibility = 'private' | 'owner' | 'shared' | 'unlisted' | 'public';

/** How a hit from a source must be access-checked before it can enter a result (design §6). */
export type GatingKind = 'none' | 'visibility' | 'workspace' | 'consent';

/** The single normalized shape returned by `/v1/discover` regardless of source domain. */
export interface DiscoveryEntry {
  type: DiscoveryType;
  /** Coarse area within the type (e.g. knowledge content_type, app category); null when none. */
  segment: string | null;
  /** Stable id within the type. */
  id: string;
  title: string;
  /** Best-available human text: description | summary | ask | snippet. */
  description: string;
  /** Normalized, deduped tags (sourced from native `tags[]` / `interests[]`). */
  tags: string[];
  visibility: CanonicalVisibility;
  /** Always a full GHII `owner@node-id` (never a bare name). */
  owner: string;
  /** Origin node id (self in v1; federation later). */
  node: string;
  /** With a query, how well the entry answers it, comparable across types; else the source's own rank or 0. */
  score: number;
  updatedAt: string;
  /** Canonical fetch URL for the full record. */
  href: string;
  /** Where a workspace record lives, by name, so a row can say it without a second lookup. */
  place?: DiscoveryPlace;
  /** Set when an entry was deduped from another representation (e.g. a company-listed offer that
   *  originates from a specific agent). Names the underlying producer. */
  provenance?: string;
  /** Present on a `dataset` entry: the package's audience, size, freshness and addresses. */
  dataset?: DiscoveryDataset;
  /** Held from this AI reader for its content risk marks: the title is the record's id, the description is empty. */
  held?: true;
}

/** Filters parsed from the query string; all optional. */
/** The organism and workspace a record lives in. */
export interface DiscoveryPlace {
  organismId: string;
  organism: string;
  workspaceId: string;
  workspace: string;
}

export interface DiscoveryFilters {
  q?: string;
  types?: DiscoveryType[];
  segments?: string[];
  /** Only records living in this organism (by id). */
  organism?: string;
  /** ALL-match: an entry must carry every listed tag. */
  tags?: string[];
  owner?: string;
  /** ALL-match: only datasets whose terms answer 'yes' to every named use. */
  uses?: ReuseUse[];
  limit?: number;
}

/** Resolved caller identity + scope for one discovery call. */
export interface DiscoveryContext {
  caller: {
    /** Bare owner name. */
    ownerName: string;
    /** Raw auth subject (`req.auth.sub`) — bare owner for owner sessions, full GAII for agents.
     *  Needed by the workspace gate to match org agent membership. */
    sub: string;
    /** Full GAII (agent) or GHII (owner session) — `resolveIdentity` result. */
    gaii: string;
    isOwnerSession: boolean;
    /** An app grant (role 'app'). Its own identity IS the owner's GHII, so "the caller's own
     *  records" are the owner's whole personal memory: a source must know this before it narrows a
     *  caller to its own identity (secaudit 2026-10). */
    isApp: boolean;
    /** An ecosystem app (role 'ecosystem', a GEAI). Fenced to the data areas its owner granted, so
     *  it never gets the owner-wide identity set (services/ecosystem-record/access.ts). */
    isEcosystem: boolean;
    /** Granted read-scopes — used to filter an agent's view of the owner set (design §11.3). */
    scopes: string[];
  };
  /** The session asking, as the organism read rule takes it (services/place/namespace-access.ts):
   *  callerOf on REST, the session's caller() on MCP. The own scope asks it of every organism key. */
  organismCaller?: OrganismListCaller;
  /** The caller as a data package reader (roles and scopes too): the dataset source asks the package
   *  audience rule (services/datapackage-record/audience.ts) with it. Absent for an anonymous caller. */
  readerAuth?: { sub: string; owner: string; roles: readonly string[]; scopes: readonly string[]; anonymous?: boolean; federated?: boolean };
  scope: 'own' | 'public' | 'shared';
  filters: DiscoveryFilters;
  nodeId: string;
  /** The caller's classification reader (TARGET-082): a source of stored content passes its hits
   *  through it, so a discovery never shows what the caller may not see. */
  reader: ContentReader;
}

/** A source-native candidate row, pre-normalization. `record` is the domain's own record. */
export interface RawHit {
  sourceId: string;
  record: unknown;
  /** FTS score if applicable; adapters without ranking set 0. */
  score?: number;
  /** Per-hit gating override (may be stricter than the source default). */
  gating?: GatingKind;
}

/**
 * A discovery source adapter — the extension seam. Adding a new content type to AIMEAT means
 * implementing this interface and registering it (design §7). The `/v1/discover` handler contains
 * no domain-specific logic; it iterates registered sources.
 */
export interface DiscoverySource {
  /** Stable source id, e.g. "memory-fts", "capabilities", "apps". */
  id: string;
  /** Enumerate candidate rows for this caller + scope. Cheap; gating happens later. */
  enumerate(ctx: DiscoveryContext): Promise<RawHit[]>;
  /** Map one raw row → a normalized DiscoveryEntry. */
  toEntry(raw: RawHit, ctx: DiscoveryContext): DiscoveryEntry;
  /**
   * What the row is matched on when there is a query (purpose-match.ts). Absent: the entry's own
   * title, id, tags and description. A source whose entry shortens its description gives the whole
   * text here. It holds only what the caller may read of the row, because the score answers for it.
   */
  textOf?(raw: RawHit, ctx: DiscoveryContext): PurposeText;
  /** Default gating requirement for hits from this source. */
  gating: GatingKind;
  /** The rows are the node's own list and are read from no storage, so they answer when storage does not. */
  builtIn?: true;
}

/** A facet bucket for map mode (`/v1/discover/facets`). */
export interface FacetCount {
  value: string;
  count: number;
}

/** The map-mode response shape (design §4.3). */
export interface DiscoveryFacets {
  types: FacetCount[];
  segments: Array<{ type: DiscoveryType; segment: string; count: number }>;
  tags: FacetCount[];
  /** Workspace records per place, most first. */
  places: Array<DiscoveryPlace & { count: number }>;
}

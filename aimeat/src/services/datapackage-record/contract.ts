/**
 * @file src/services/datapackage-record/contract.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description THE AIMEAT Data Package contract: what a package is, where it lives, and what its
 *   version is called. Everything else in this directory implements it, and the three bindings
 *   (ctx.datapackage, the browser library, the MCP tools) are doors onto that one implementation.
 *
 *   WHY ONE IMPLEMENTATION AND NOT THREE. A package's identity is a content hash. Two pieces of code
 *   that compute it differently produce two identities for the same bytes, and every consumer pinned
 *   to a hash breaks silently. This node has already paid for that shape once — an app and its
 *   extension hashed the same spreadsheet inputs differently, so every value the app computed looked
 *   stale to the server forever (see EXT_HASH_REFERENCE_JS in services/extension/runtime.ts). So the
 *   hash, the schema inference, the validation and the CSV serialisation live HERE, on the server,
 *   and a browser app reaches them over `/v1/datapackages` rather than reimplementing them.
 *
 *   THE FORMAT is Frictionless Data Package: `datapackage.json` with a Table Schema per tabular
 *   resource, extended under one `aimeat` root key. Nothing is stored twice — the ODPS descriptor,
 *   the OData metadata and an XLSX header row are all projections of the Table Schema, so they
 *   cannot drift from it.
 *
 *   THE ADDRESS is `datapkg/{name}/{contentHash}/datapackage.json`, with `resources[].path` a
 *   sibling relative path (`data/rows.csv`) exactly as Frictionless expects, so `frictionless-py`,
 *   R and the JS client resolve it with no AIMEAT knowledge at all. The hash IS in the path, which
 *   is what makes a published version immutable for free: the same address can never answer with
 *   different bytes. A separate, MUTABLE `datapkg/{name}/latest.json` is the pointer for a consumer
 *   who follows the newest version rather than pinning one.
 *
 *   IT IS ALWAYS THE OWNER'S NAMESPACE. Not the agent's, not `scheduler@node`, not `ext/{name}/`.
 *   A package produced from the app, on a clock, by a workflow step or by an agent has to land at
 *   ONE permanent URL, or "the producer is interchangeable" is not true.
 * @structure DataPackageInput/Descriptor/TableSchema/Field types · packageKeyRoot · descriptorKey ·
 *   resourceKey · latestKey · publicUrl · contentHashOf · buildDescriptor
 * @usage
 *   import { buildDescriptor, contentHashOf, descriptorKey } from './contract.js';
 * @version-history
 *   2026-12-24 — The pointer names the producer that has a schedule of its own (`producer`).
 *   2026-12-24 — The pointer keeps the producer's schedule with its time zone (`schedule`, ./producer-zone.ts).
 *   2026-12-23 — `content` (what the rows are, the time column, collected history) and a table's `period`.
 *   v1.8.0 -- 2026-12-22 -- emitPackageChange: a change of a package is told on its own live domain too,
 *     which an app with datapackage:read:<name> hears. The name rule moved to utils/package-read-scope.ts.
 *   v1.7.1 -- 2026-12-15 -- PublishInput.confirmPersonalPublic says that from an app, an extension or an
 *     unattended run it files a publish request (F-13af3a5d43). A comment only.
 *   v1.7.0 -- 2026-11-01 -- AimeatBlock.attribution and AimeatBlock.i18n (title, description and
 *     attribution per language), both inside the content hash; `licenses[]` carries the deed as `path`
 *     and the name as `title` (./licences.ts; WP10e A2, A3).
 *   v1.6.0 -- 2026-11-01 -- LatestPointer.exchange: the package's EXCHANGE sale terms, the source its
 *     listing is projected from, kept on every later pointer (services/exchange-datapackage.ts; plan D5.1).
 *   v1.5.0 -- 2026-11-01 -- DATAPACKAGES_DOMAIN, the live change a publish and a withdrawal emit to the
 *     owner's streams (plan doc-mvwxcas3dom3, D6).
 *   v1.4.0 -- 2026-11-01 -- A producer of kind 'dataproduct'; a source names its kind, address and
 *     licence; AimeatBlock.sourcesFetchedAt (outside the content hash) says when each source of a data
 *     product build was read (plan doc-mvwxcas3dom3, D9).
 *   v1.3.0 -- 2026-11-01 -- PublishInput.confirmPersonalPublic and LatestPointer.personalPublicConfirmed:
 *     a public package from personal data waits for the owner's confirmation (./personal-guard.ts; plan
 *     doc-mvwxcas3dom3, D1.7).
 *   v1.2.0 -- 2026-11-01 -- LatestPointer.status and withdrawnAt: a withdrawn package (./withdraw.ts;
 *     plan doc-mvwxcas3dom3, D0.3).
 *   v1.1.0 -- 2026-10-17 -- PublishInput.visibility and LatestPointer.visibility: public (default),
 *     members, organism:<id> or private (plan doc-mvcn6c7e4e5q, V3.8; ./audience.ts). Not in the
 *     content hash: who reads a version is not what it contains.
 *   v1.0.0 -- 2026-08-15 -- Initial (TARGET-063 vaihe 1, A4/B1/B2).
 */
import { createHash } from 'node:crypto';
import { stableStringify } from '../../utils/stable-json.js';
import { PACKAGE_NAME_RE } from '../../utils/package-read-scope.js';
import { emitChange, packageDomain } from '../event-bus.js';

/** The Frictionless field types this node reads and writes. Deliberately small: a type nobody can
 *  serialise deterministically is a type that produces two different files from one table. */
export type FieldType = 'string' | 'integer' | 'number' | 'boolean' | 'date' | 'datetime' | 'any';

export interface SchemaField {
    name: string;
    type: FieldType;
    /** Present when inference saw no value at all for the field — the publisher should look. */
    description?: string;
}

export interface TableSchema {
    fields: SchemaField[];
    /** Field names that must be present and non-empty on every row. */
    primaryKey?: string[];
}

/** One tabular resource as a producer hands it over: rows plus either a schema or a request to infer. */
export interface ResourceInput {
    name: string;
    rows: Array<Record<string, unknown>>;
    /** 'infer' proposes types from the rows; a TableSchema declares them. See INFERENCE IS A PROPOSAL. */
    schema: 'infer' | TableSchema;
    title?: string;
    description?: string;
}

/** What the rows of a package are: the latest state, values over time, or one event per row. */
export const CONTENT_KINDS = ['current', 'time_series', 'events'] as const;
export type ContentKind = typeof CONTENT_KINDS[number];

/** What a producer states about its rows (./content.ts checks it against the tables). */
export interface PackageContent {
    kind: ContentKind;
    /** The date or datetime column a search by period reads. Required for time_series and events. */
    timeColumn?: string;
    /** Present when a data product collects its own history: one state per day (dataproduct/internal/history.ts). */
    history?: { keepMonths: number; since: string };
}

/** The days the rows of one table cover: the first, the last, and how many different days have a row. */
export interface ResourcePeriod { from: string; to: string; days: number }

/** The words of a package in one language. Every field is optional: a reader falls back to the base field. */
export interface PackageWords { title?: string; description?: string; attribution?: string }
/** The words of a package per language, keyed by an ISO 639-1 code (fi, en, es ...). */
export type PackageI18n = Record<string, PackageWords>;

/** The AIMEAT extension block — one root key, so a Frictionless reader that knows nothing about this
 *  node still parses the descriptor and simply carries an object it does not interpret. */
export interface AimeatBlock {
    packageId: string;
    contentHash: string;
    /** REQUIRED. What changed against the previous version and why. A version nobody explained is a
     *  version a consumer cannot decide about. */
    changes: string;
    producer: { kind: 'workflow' | 'extension' | 'agent' | 'app' | 'manual' | 'dataproduct'; ref?: string; schedule?: string };
    producedBy: { gaii: string; run?: string; at: string };
    /** Whether the Table Schemas were declared by the producer or proposed by inference. A consumer
     *  reading `inferred` knows the types are a guess nobody has confirmed yet. */
    schemaSource: 'declared' | 'inferred' | 'mixed';
    parameters?: Record<string, unknown>;
    /** Where the data came from. A data product build names each source's `kind` (records, app,
     *  memory, extension, file, datapackage), its `address` and `license` when known; the fetch times
     *  are in `sourcesFetchedAt`, outside the hash, so the same rows keep one address. */
    sources?: Array<{ url?: string; title?: string; retrievedAt?: string; role?: string; kind?: string; address?: string; license?: string; id?: string }>;
    /** When each source of a data product build was read, by source id. Outside the content hash. */
    sourcesFetchedAt?: Record<string, string>;
    lineage?: string[];
    transformations?: Array<{ by: string; what: string }>;
    legalBasis?: string;
    consentStatus?: string;
    retention?: string;
    license?: string;
    supersedes?: string;
    retentionPolicy?: { keep: number; unit: 'versions' | 'months' };
    /** Who to credit and how, in the maker's words (CC BY asks for it). Inside the content hash. */
    attribution?: string;
    /** The title, description and attribution per language (ISO 639-1), beside the base fields that
     *  every reader falls back to. Inside the content hash; absent on every version before 2026-11-02. */
    i18n?: PackageI18n;
    /** What the rows are and which column says when. Inside the content hash; absent on every version before 2026-12-23. */
    content?: PackageContent;
    /**
     * The addressable `aimeat.provenance/v1` record for THIS version, when one was minted — an agent
     * publishing is model-touched output and TARGET-058 says that gets declared rather than inferred.
     *
     * Deliberately OUTSIDE the content hash (see contentHashOf's allowlist). A provenance id is a
     * freshly minted UUID, so putting it in the identity would make two identical runs produce two
     * versions and destroy the determinism the whole format leans on. It is a fact ABOUT the version.
     */
    aiProvenanceId?: string;
}

export interface DescriptorResource {
    name: string;
    path: string;
    profile: 'tabular-data-resource';
    format: 'csv';
    mediatype: 'text/csv';
    encoding: 'utf-8';
    schema: TableSchema;
    /** Rows in the resource, so a consumer can size a fetch before making it. */
    rowCount: number;
    bytes: number;
    /** sha256 of the canonical bytes of THIS resource. */
    hash: string;
    /** The days the rows cover, counted from the time column. Absent when the table has none or no dated row. */
    period?: ResourcePeriod;
    title?: string;
    description?: string;
}

export interface Descriptor {
    name: string;
    profile: 'tabular-data-package';
    resources: DescriptorResource[];
    title?: string;
    description?: string;
    /** Frictionless `keywords`. Inside the content hash; absent on every version before 2026-11-01. */
    keywords?: string[];
    /** Frictionless `licenses`: the id as `name`, the deed as `path` and its English name as `title`
     *  when ./licences.ts knows the id (versions from 2026-11-02 on; earlier ones carry `name` only). */
    licenses?: Array<{ name: string; path?: string; title?: string }>;
    created: string;
    aimeat: AimeatBlock;
}

/** What a producer hands to `publish`, on every road. */
export interface PublishInput {
    name: string;
    changes: string;
    resources: ResourceInput[];
    title?: string;
    description?: string;
    keywords?: string[];
    producer?: Partial<AimeatBlock['producer']>;
    parameters?: Record<string, unknown>;
    provenance?: Pick<AimeatBlock, 'sources' | 'lineage' | 'transformations' | 'legalBasis' | 'consentStatus' | 'retention' | 'license' | 'supersedes' | 'sourcesFetchedAt' | 'attribution' | 'i18n'>;
    retentionPolicy?: AimeatBlock['retentionPolicy'];
    /** What the rows are, `{ kind, time_column? }` as a caller sends it. publishPackage checks it (./content.ts);
     *  `history` is taken from a data product build only. */
    content?: PackageContent | { kind: string; time_column?: string };
    /** What the caller said about how this was made (TARGET-058). Threaded to provenanceForWrite. */
    declaredProvenance?: unknown;
    /** An existing provenance record the caller asks to attach instead of minting a new one. */
    declaredProvenanceId?: string;
    /** Who reads it: 'public' (default), 'members', 'organism:<id>' or 'private' (./audience.ts). */
    visibility?: string;
    /** The owner confirms a public package whose producer's data map marks its data personal
     *  (./personal-guard.ts). Not in the content hash. From an app, an extension or an unattended run
     *  it files a publish request instead of confirming. */
    confirmPersonalPublic?: boolean;
}

/** A package name is an address segment, so it is constrained like one (utils/package-read-scope.ts). */
export { PACKAGE_NAME_RE };
/** A resource name becomes a file name under data/. */
export const RESOURCE_NAME_RE = /^[a-z0-9][a-z0-9-]{0,62}[a-z0-9]$/;

export function validateName(name: string): string | null {
    if (!PACKAGE_NAME_RE.test(name)) {
        return `package name "${name}" must be lowercase letters, digits and dashes, 2-64 characters`;
    }
    return null;
}

/** `datapkg/{name}` — everything about one package lives under this. */
export const packageKeyRoot = (name: string): string => `datapkg/${name}`;
/** The IMMUTABLE address of one version's descriptor. */
export const descriptorKey = (name: string, contentHash: string): string =>
    `${packageKeyRoot(name)}/${bare(contentHash)}/datapackage.json`;
/** The IMMUTABLE address of one version's resource bytes. Matches `resources[].path` relative to
 *  the descriptor, which is what makes a plain Frictionless client resolve it unaided. */
export const resourceKey = (name: string, contentHash: string, resource: string): string =>
    `${packageKeyRoot(name)}/${bare(contentHash)}/${resourcePath(resource)}`;
/** The relative path recorded IN the descriptor. */
export const resourcePath = (resource: string): string => `data/${resource}.csv`;
/** The MUTABLE pointer for a consumer following the newest version. */
export const latestKey = (name: string): string => `${packageKeyRoot(name)}/latest.json`;

/**
 * The change domain a publish (a new version, or a run whose bytes were already there) and a
 * withdrawal emit on the SSE stream, to the owner's streams only (services/event-bus.ts). A page that
 * shows the owner's packages, their freshness or their versions re-reads on it instead of polling.
 */
export const DATAPACKAGES_DOMAIN = 'datapackages';

/** Tell the owner's streams that this package changed: the shared domain, and the package's own (event-bus.ts packageDomain). */
export function emitPackageChange(ownerGhii: string, name: string): void {
    emitChange(DATAPACKAGES_DOMAIN, ownerGhii);
    emitChange(packageDomain(name), ownerGhii);
}

/** `sha256:abc…` → `abc…`. Every key uses the bare digest; every field carries the prefix. */
export function bare(hash: string): string {
    return hash.replace(/^sha256:/, '');
}

/** The public, permanent, auth-free URL of a stored key under an owner. */
export function publicUrl(baseUrl: string, ownerGhii: string, key: string): string {
    const path = key.split('/').map(encodeURIComponent).join('/');
    return `${baseUrl.replace(/\/+$/, '')}/v1/pub/${encodeURIComponent(ownerGhii)}/${path}`;
}

/** `pkg:{owner}/{name}` — the package's stable identity, independent of any one version. */
export const packageId = (ownerName: string, name: string): string => `pkg:${ownerName}/${name}`;

/**
 * THE VERSION IS THE CONTENT HASH, and this is the one function that decides it.
 *
 * Computed over the descriptor serialised with object keys sorted (utils/stable-json.ts), so a round
 * trip through Postgres `jsonb` — which normalises key order — cannot change a package's identity.
 * Each resource's own bytes are already summarised by `resources[].hash`, so hashing the descriptor
 * covers both the schema and the data: change one value in one row and the resource hash moves,
 * which moves this one.
 *
 * WHAT IS DELIBERATELY OUTSIDE IT, and why each one:
 *
 * - `created` and `producedBy.at`. Two identical runs of a deterministic producer must agree, or
 *   "same input, same output" is a claim the node itself breaks every time a clock fires.
 *
 * - THE WHOLE PRODUCER BLOCK — `producer` and `producedBy`. This one was learned the hard way: with
 *   it inside, the same rows published by a schedule and by a workflow step hashed differently, so
 *   they landed at two addresses and "the producer is interchangeable" was false. The E2E that
 *   asserts a second producer reaches the SAME version is what caught it. WHO made a version is a
 *   fact ABOUT the version, not part of what the version IS — the same table is the same table
 *   whether a clock, a workflow, an agent or a person produced it.
 *
 *   The consequence is deliberate and is what makes the address immutable: a later identical run
 *   finds the descriptor already stored, answers `unchanged`, and does NOT rewrite it. So the
 *   producer recorded at an address is whoever produced it FIRST, and one address can never hold
 *   two different byte sequences.
 *
 * - `supersedes`, for exactly the same reason one step further on. It names the version this one
 *   REPLACED, which is a fact about where this version sits in a history rather than about what it
 *   contains. With it inside the identity, republishing the same rows a second time would hash
 *   differently purely because a previous version now existed, and the same table would land at two
 *   addresses — the defect the producer block already taught us, wearing a different hat.
 *
 * What IS inside: the data, every Table Schema, the change description (a version is partly its
 * explanation), the provenance block, and `schemaSource` — because "declared" and "inferred" are a
 * real difference to whoever reads the types.
 */
export function contentHashOf(descriptor: Omit<Descriptor, 'aimeat'> & { aimeat: Omit<AimeatBlock, 'contentHash'> }): string {
    // Rebuilt by naming what IS in the identity, rather than by removing what is not: a field added
    // to AimeatBlock later must be considered on purpose, and an allowlist forces that. A denylist
    // would quietly pull the next field in and move every existing version's hash.
    const a = descriptor.aimeat;
    const canonical = {
        name: descriptor.name,
        profile: descriptor.profile,
        resources: descriptor.resources,
        title: descriptor.title,
        description: descriptor.description,
        // Absent before 2026-11-01, and an absent key is not serialised, so no earlier hash moves.
        keywords: descriptor.keywords,
        licenses: descriptor.licenses,
        aimeat: {
            packageId: a.packageId,
            changes: a.changes,
            schemaSource: a.schemaSource,
            parameters: a.parameters,
            sources: a.sources,
            lineage: a.lineage,
            transformations: a.transformations,
            legalBasis: a.legalBasis,
            consentStatus: a.consentStatus,
            retention: a.retention,
            license: a.license,
            retentionPolicy: a.retentionPolicy,
            // Absent before 2026-11-02, so no earlier hash moves: the words a package carries per
            // language and who to credit are part of what the version says.
            attribution: a.attribution,
            i18n: a.i18n,
            // Absent before 2026-12-23, so no earlier hash moves.
            content: a.content,
        },
    };
    return 'sha256:' + createHash('sha256').update(stableStringify(canonical)).digest('hex');
}

/** sha256 of one resource's canonical bytes. */
export function bytesHash(data: Buffer): string {
    return 'sha256:' + createHash('sha256').update(data).digest('hex');
}

/** What `latest.json` holds — small on purpose, so following the newest version is one cheap GET. */
export interface LatestPointer {
    packageId: string;
    name: string;
    contentHash: string;
    descriptorUrl: string;
    updatedAt: string;
    /** The last run that FAILED, if the newest attempt did. The package stays on the version below,
     *  and this is how a consumer learns the difference between "unchanged" and "broken". */
    lastError?: { at: string; message: string };
    /** The producer of the newest run, when it is one that can have a schedule: a workflow, an extension
     *  action or a data product. The freshness read asks it for the schedule it has now
     *  (./producer-zone.ts). Absent on a pointer written before 2026-12-24. */
    producer?: { kind: AimeatBlock['producer']['kind']; ref?: string };
    /** The schedule that producer had at the newest run: its cron and the zone the cron is read in.
     *  Absent when it ran on none. */
    schedule?: { cron: string; timezone?: string };
    /** Who reads the package (./audience.ts). Absent on a pointer written before 2026-10-17: public. */
    visibility?: string;
    /** 'withdrawn' once the owner withdrew the package (./withdraw.ts); every read then refuses. A new
     *  publish writes a pointer without it, which restores the package. */
    status?: 'withdrawn';
    /** When the package was withdrawn. Present exactly when `status` is 'withdrawn'. */
    withdrawnAt?: string;
    /** The confirmation that this package goes public although its producer's data map marks its data
     *  personal (./personal-guard.ts): when, and the principal whose request carried it. Kept on every
     *  later pointer, so the producer's next public versions are not asked again. */
    personalPublicConfirmed?: { at: string; by: string };
    /** The package's EXCHANGE sale terms (services/exchange/datapackage.ts), the source its listing is
     *  projected from. Kept on every later pointer, as the confirmation above is. */
    exchange?: DatapackageExchangeTerms;
}

/**
 * How a data package is sold on EXCHANGE (plan doc-mvwxcas3dom3, D5.1, D5.2). A morsel is pacing,
 * never a price: `pricesMoney` is the price (6-decimal micro-units), and `tollMorsels` (or the 3.x
 * shaped `price.morsels`) is the pacing each read carries for an account consumer.
 */
export interface DatapackageExchangeTerms {
    /** The sale switch: true lists the package, false delists it. */
    exchange: boolean;
    /** A month of reads (`per_month`), or each read (`per_read`: one OData, row or CSV request). */
    model: 'per_month' | 'per_read';
    pricesMoney: Array<{ amount: number; currency: string }>;
    tollMorsels?: number | null;
    price?: { morsels?: number };
    /** How a buyer may use the data. Required, as for every other kind of offering. */
    usageTerms: { derivatives?: boolean; resale?: boolean; attribution?: boolean; publish?: boolean; commercial?: boolean; ai_training?: boolean; note?: string };
    /** A `per_month` contract's reads per minute. Default 60. */
    readsPerMinute?: number;
    /** The provider's own statement that the offering delivers data. A package does unless it says otherwise. */
    deliversData?: boolean;
    title?: string;
    description?: string;
    tags?: string[];
    /** ODPS authoring fields and the provenance attestation, as an offering carries them. */
    odps?: Record<string, unknown> | null;
    provenance?: Record<string, unknown> | null;
    updatedAt: string;
    updatedBy: string;
}

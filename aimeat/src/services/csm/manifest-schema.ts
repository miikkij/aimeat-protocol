/**
 * @file manifest-schema.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The generic "manifest-format" JSON Schema and its idempotent startup seed.
 *   An organism becomes a governed workspace (project, research-study, campaign, anything)
 *   by storing a manifest at `organism.{id}.meta.manifest`. The manifest is a self-describing
 *   index + flow: it declares the OPEN, schema-defined object vocabulary (`objectTypes`), the
 *   entry hints, the flow DAG, sharing and policy. This module registers ONE wildcard schema
 *   (`organism.*.meta.manifest`) so every manifest write — for any `kind`, any language — is
 *   validated against the same format. The object *shapes* are separate per-organism schemas
 *   (authored as CSMs); this validates only the orchestration envelope.
 * @structure
 *   - MANIFEST_FORMAT_SCHEMA — the JSON Schema (schema_mode: open, so the format can evolve)
 *   - ORGANISM_MANIFEST_SCHEMA — the same without the workspace envelope's required list, for the organism's own manifest
 *   - MANIFEST_SCHEMA_KEY — the wildcard keyPattern it is registered under
 *   - seedManifestSchema() — idempotent registration, called once at node startup
 * @usage
 *   import { seedManifestSchema } from './manifest-schema.js';
 *   await seedManifestSchema(storage, `system@${config.nodeId}`);
 * @version-history
 *   v1.0.0 -- 2026-06-07 -- Phase 3: validate the manifest envelope for every organism workspace.
 *   v1.1.0 -- 2026-06-08 -- Also seed the workspace-scoped pattern organism.*.w.*.meta.manifest
 *     (one organism holds many workspaces); the single-segment `*` matcher needs the explicit w.*.
 *   v1.2.0 -- 2026-06-10 -- backing enum narrowed to memory|tasks. 'storage'/'knowledge' were dead
 *     weight: no write/read/UI path existed for them, but the enum invited agents to pick them ("a
 *     document space sounds like knowledge") and the space silently vanished from every surface.
 *     Files/knowledge attach via workspace Sources or embedded document images instead.
 *   v1.3.0 -- 2026-06-10 -- Version-aware seed: the schema carries a `$comment: aimeat-seed-vN`
 *     marker, and seedManifestSchema() UPGRADES a stale system-seeded record in place at startup
 *     (so old connectors' raw manifest writes hit the new enum on existing nodes too, no manual
 *     migration). An operator-customized schema (lockedBy ≠ the system identity) is left alone —
 *     the same guarantee as before.
 *   v1.4.0 -- 2026-06-16 -- objectType gains an optional `contract` string (a provisioning agent
 *     stamps it; the workspace UI groups all spaces sharing a contract into one unit). Open schema,
 *     so it was always accepted — listed for clarity. Seed version bumped 2→3 so the stored system
 *     schema upgrades in place.
 *   v1.5.0 -- 2026-06-23 -- Measurability convention (domain-agnostic): optional top-level
 *     `objectives[]` (why + measurable KPIs: kind/unit/target/source, where source is a string recipe
 *     or a `{from:'records',...}` aggregation over the organism's own records) and an optional
 *     objectType `servesObjective` linking a space to the objective it feeds. Schema stays `open` so
 *     absent objectives stay valid, but the defined subschema enforces the kind/op enums when present.
 *     Seed version bumped 3→4 so the stored system schema upgrades in place. Design:
 *     docs/internal/2026-06-23-organism-measurability-design.md.
 *   v1.9.1 -- 2026-10-13 -- Comment only, the schema text and the seed version are unchanged: the
 *     comment on objectTypes[].extensions said "Row spaces only" and now says what the field means
 *     on a memory-backed space too, where it closes the space to an agent's direct write
 *     (services/place/fenced-space.ts).
 *   v1.9.0 -- 2026-10-08 -- objectTypes[].extensions (row spaces): the installed extensions the
 *     organism opens the space to, by name. Seed version 7. See row-service.ts authorizeExtension.
 *   v1.7.0 -- 2026-08-29 -- objectTypes[].apps (row spaces): the apps the organism opens the space
 *     to, as owner/filename. Seed version 6. See row-service.ts authorizeApp for the two-hand rule.
 *   v1.6.0 -- 2026-08-26 -- backing gains 'rows': a space whose instances live in a real table
 *     rather than as workspace memory keys, for what a GROUP accumulates. It exists because an
 *     `organism.*` memory key counts against the MEMBER who wrote it, so a shared workspace's rows
 *     eat one person's 1000-key / 10 MB budget; a versioned record multiplies that by 20; and the
 *     workspace index materialises every value and truncates at 5000 rows with no signal. Two
 *     row-only fields come with it: `indexOn` (up to three fields promoted to indexed columns —
 *     without them a row space would be unqueryable, which is v1.2.0's lesson one enum over) and
 *     `retention` (maxRows and maxDays, where age counts from when the row LANDED). Seed version
 *     bumped 4→5 so the stored system schema upgrades in place.
 *   v1.8.0 -- 2026-09-14 -- The upgrade adopts a record written under ANY `system@` identity, not
 *     only the node's current name. A node id may legitimately change (orgnode.example was first
 *     booted on the default `aimeat-local-001-dev` and renamed on 2026-08-24), and `lockedBy` keeps
 *     the name it was seeded with, so the equality check read the node's own earlier self as a
 *     stranger and skipped the upgrade at every boot afterwards. That node sat at seed v4 for three
 *     weeks and refused every `backing: 'rows'` manifest while running code that supports rows. The
 *     record is re-stamped with the current identity as it is upgraded.
 *   v1.8.1 -- 2026-11-21 -- isSystemSeeded answers through isNodeSeedLock (utils/node-seed-lock.ts); same answer.
 *   v1.10.0 -- 2026-12-15 -- The organism's own manifest (organism.*.meta.manifest) is held to
 *     ORGANISM_MANIFEST_SCHEMA: the same fields, without the workspace envelope's required list, so a
 *     creator or admin writes the organism's objectives through the memory write path without an
 *     invented objectType. The workspace pattern is unchanged. Seed version 8, so a node upgrades the
 *     stored system record in place; a KPI source's `equals` may be a list of conditions (kpi-rollup.ts).
 */
import type { Storage } from '../../storage/interface.js';
import { isNodeSeedLock } from '../../utils/node-seed-lock.js';

/** Wildcard keyPattern (prefix mode) — matches `organism.{anyId}.meta.manifest` for every organism. */
export const MANIFEST_SCHEMA_KEY = 'organism.*.meta.manifest';
/** Same envelope for workspace-scoped manifests `organism.{anyId}.w.{anyWs}.meta.manifest`
 *  (one organism holds many workspaces). The single-segment `*` matcher needs the explicit `w.*`. */
export const MANIFEST_WS_SCHEMA_KEY = 'organism.*.w.*.meta.manifest';

/**
 * The manifest envelope schema. Kept `open` (additionalProperties allowed) so the format can
 * evolve and a custom generator can add fields — but the required core + the bounded enums
 * (`status`, `objectTypes[].backing|writeRole|cardinality`) are always enforced, so a malformed
 * manifest write returns 422 through the existing `validateMemoryWrite` path.
 *
 * NOTE: stage `type`s and object `name`s are intentionally NOT enumerated here — the vocabulary
 * is open and declared per-manifest in `objectTypes`. A Finnish `kind:'tutkimus'` manifest using
 * `tavoite`/`hypoteesi` validates identically to an English `kind:'project'` one.
 */
/** Bump when the seeded schema changes in a way existing nodes must pick up (e.g. the backing
 *  enum). seedManifestSchema() upgrades any system-seeded record carrying an older version. */
export const MANIFEST_SEED_VERSION = 8;

export const MANIFEST_FORMAT_SCHEMA: Record<string, unknown> = {
  // Standard JSON Schema annotation (safe under ajv strict mode) doubling as the seed-version
  // marker — seededVersionOf() parses it to decide whether a stored record needs the upgrade.
  $comment: `aimeat-seed-v${MANIFEST_SEED_VERSION}`,
  type: 'object',
  required: ['manifestVersion', 'id', 'name', 'kind', 'status', 'objectTypes'],
  properties: {
    manifestVersion: { type: 'string' },
    id: { type: 'string' },
    name: { type: 'string' },
    kind: { type: 'string' },
    summary: { type: 'string' },
    language: { type: 'string' },
    status: { enum: ['active', 'paused', 'done', 'archived'] },
    createdAt: { type: 'string' },
    updatedAt: { type: 'string' },
    entry: {
      type: 'object',
      properties: {
        readme: { type: 'string' },
        loadHint: { type: 'string' },
        primaryGoal: { type: 'string' },
      },
    },
    objectTypes: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        required: ['name', 'schemaRef', 'namespace', 'backing', 'writeRole'],
        properties: {
          name: { type: 'string' },
          description: { type: 'string' },
          schemaRef: { type: 'string' },
          namespace: { type: 'string' },
          cardinality: { enum: ['one', 'many'] },
          backing: { enum: ['memory', 'tasks', 'rows'] },  // 'memory' = records/documents as workspace memory keys (default); 'tasks' = pointer to the task system; 'rows' = many rows in a table, for what a group accumulates. Files/knowledge attach via Sources or document images — never as a backed space.
          writeRole: { enum: ['owner', 'admin', 'member'] },
          mode: { enum: ['records', 'document'] },  // 'records' (schema-locked form, default) | 'document' (free-form markdown pages)
          // Row spaces only. Up to three fields of the row promoted to real, indexed columns, which
          // is what makes a row space filterable and orderable at all: a value left inside the JSON
          // body cannot be ordered by in SQL. Naming a fourth is a refusal, not a silent drop —
          // three is the budget, and a space that needs more is asking for a different shape.
          indexOn: { type: 'array', items: { type: 'string' }, maxItems: 3 },
          // Row spaces only. Both optional and independent: maxRows caps the size, maxDays caps the
          // age. Age counts from when the row LANDED here, never from when the event happened, so a
          // five-year-old message ingested today is not swept on arrival.
          retention: {
            type: 'object',
            properties: {
              maxRows: { type: 'number' },
              maxDays: { type: 'number' },
            },
          },
          // Row spaces only. The APPS this space is open to, as `owner/filename`. An app running in
          // a person's browser holds an app grant, not a membership, and the organism's data is not
          // the person's to open with a click: the organism names the app here, the person approves
          // the `organism:rows` scope at sign-in, and only both together let the app append and read
          // this one space (services/workspace-rows/row-service.ts, authorizeApp). Decided
          // 2026-08-29 for the legal-pages demo's audit trail.
          apps: { type: 'array', items: { type: 'string', pattern: '^[^/]+/[^/]+$' }, maxItems: 20 },
          // The installed EXTENSIONS this space names, as `installer/name`. The field means two
          // different things by backing, and both are enforced.
          // On a ROW space it OPENS the space to the extension: a scheduled ingest has nobody present
          // to borrow a membership from, so the organism names the extension here, its manifest
          // declares workspace.rows, and its installer must be an active member (row-service.ts,
          // authorizeExtension). Decided 2026-10-08 for the aimeat-soc alert queue.
          // On a MEMORY space (records or documents) it CLOSES the space to every caller that is not
          // a person, except through one of the named extensions: an agent, an ecosystem app or a
          // visitor writes, publishes, reopens, deletes or archives a record there only by calling
          // an action of a named extension, which acts as that caller and still needs the caller's
          // membership, grant and scopes. The account holder in person and a hosted app's grant write
          // directly as before. A list whose entries are all invalid closes the space to every
          // extension; an absent field or an empty list names nothing (services/place/fenced-space.ts).
          // Ruled 2026-10-13, after an agent wrote records into an app's spaces past the app's tool.
          // The installer is in the name because an extension name is free again after an uninstall.
          extensions: { type: 'array', items: { type: 'string', pattern: '^[^/]+/[a-z0-9][a-z0-9-]{1,126}[a-z0-9]$' }, maxItems: 20 },
          append: { type: 'boolean' },
          versioned: { type: 'boolean' },  // draft → publish → .version.N + .latest history (default true)
          maxVersions: { type: 'number' },  // per-space history retention window (overrides AIMEAT_WS_MAX_VERSIONS; 0 = keep all; create_only spaces never pruned)
          contract: { type: 'string' },  // optional contract id a provisioning agent stamps; the workspace UI groups all spaces sharing a contract into one unit
          servesObjective: { type: 'string' },  // optional: id of an objectives[] entry this space feeds (measurability convention)
        },
      },
    },
    // Measurability convention (all optional; domain-agnostic — units are the domain's: € of timber,
    // viable plots, confirmed hypotheses, closed deals). The subschema enforces the kind/op enums when
    // present, while the open envelope keeps a manifest with no objectives valid. See
    // docs/internal/2026-06-23-organism-measurability-design.md.
    objectives: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'statement'],
        properties: {
          id: { type: 'string' },                 // stable slug, referenced by objectType.servesObjective
          statement: { type: 'string' },          // what this is for
          why: { type: 'string' },                // why it matters now
          status: { enum: ['active', 'met', 'abandoned'] },
          kpis: {
            type: 'array',
            items: {
              type: 'object',
              required: ['name'],
              properties: {
                name: { type: 'string' },
                kind: { enum: ['value', 'cost', 'roi', 'outcome', 'quality'] },
                unit: { type: 'string' },          // the domain's unit (EUR, count, minutes, %, …)
                target: {
                  type: 'object',
                  properties: {
                    op: { enum: ['<', '<=', '>', '>=', '==', 'between'] },
                    value: { type: 'number' },
                    values: { type: 'array', items: { type: 'number' } },  // for op: 'between'
                  },
                },
                // string recipe (human/agent-readable, NOT auto-evaluated in v1) OR an aggregation object
                // { from:'records', space, agg:'sum'|'count'|'avg'|'min'|'max', field, equals? } over the
                // organism's own published records; `equals` is one { field, value } or a list of them that
                // must all hold (kpi-rollup.ts). (Agent-ops sources telemetry/wallet/quota are a fenced
                // appendix — see the design doc §5 — and not enabled in this build.)
                source: { type: ['string', 'object'] },
                of: { type: 'object' },            // for kind:'roi' — { value:'<kpiName>', cost:'<kpiName>' }
                current: { type: 'number' },       // last-known value (cache, not history)
                measuredAt: { type: 'string' },
                measuredBy: { type: 'string' },
              },
            },
          },
        },
      },
    },
    flow: { type: 'object' },
    sharing: { type: 'object' },
    policy: { type: 'object' },
  },
};

/**
 * The organism's OWN manifest (`organism.{id}.meta.manifest`): the record a creator or admin writes
 * for the direction of the whole organism (`objectives`) and its AI rules (`policy`, which
 * services/place/agent-policy-set.ts writes there). It is not a workspace's manifest, so the
 * envelope a workspace needs (id, name, kind, status and at least one objectType) is not required
 * here: a manifest of objectives alone is valid. Every field it does carry is held to the same
 * subschema as a workspace manifest's, objectTypes included (the legacy organism-level workspace
 * read still takes them from this record). The workspace pattern keeps MANIFEST_FORMAT_SCHEMA.
 */
export const ORGANISM_MANIFEST_SCHEMA: Record<string, unknown> =
  Object.fromEntries(Object.entries(MANIFEST_FORMAT_SCHEMA).filter(([k]) => k !== 'required'));

/** The schema each seeded keyPattern is held to. */
const SEEDED_SCHEMAS: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
  [MANIFEST_SCHEMA_KEY, ORGANISM_MANIFEST_SCHEMA],
  [MANIFEST_WS_SCHEMA_KEY, MANIFEST_FORMAT_SCHEMA],
];

/** Seed version of a stored schema record: parsed from the `$comment: aimeat-seed-vN` marker.
 *  Records seeded before versioning existed (no marker) count as v1. */
export function seededVersionOf(schemaJson: Record<string, unknown> | undefined | null): number {
  const c = schemaJson?.$comment;
  const m = typeof c === 'string' ? /^aimeat-seed-v(\d+)$/.exec(c) : null;
  return m ? parseInt(m[1], 10) : 1;
}

/**
 * Was this record written by a node's own boot seeder, whatever that node was CALLED at the time?
 *
 * The distinction matters because `lockedBy` answers two different questions and only one of them
 * is stable. `PUT /v1/memory/:key/schema` stamps the caller's GHII (`alice@node-id`), and nothing
 * but a seeder writes a `system@` lock — so the prefix, not the whole string, is what separates
 * "the node seeded this" from "a person customized this". A node id is allowed to change, and when
 * it does the old name stays in every record the node wrote under it. The test itself is
 * isNodeSeedLock (utils/node-seed-lock.ts), the one home of the prefix.
 */
export function isSystemSeeded(lockedBy: string | undefined | null): boolean {
  return isNodeSeedLock(lockedBy);
}

/**
 * Register the manifest-format schema at startup — and UPGRADE it in place when this build ships
 * a newer seed version (so e.g. the backing-enum narrowing reaches existing nodes' DBs without a
 * manual migration). An operator-customized record (a GHII lock) is left alone, the same guarantee
 * the create-only seed gave; a record this node seeded under an OLDER node id is its own and is
 * upgraded, then re-stamped with the current identity. Mirrors `seedProfileSchemas` (a global
 * `*`-wildcard prefix schema resolved by `findApplicableSchema`'s wildcard pass).
 *
 * @returns the number of records written (newly seeded + upgraded).
 */
export async function seedManifestSchema(storage: Storage, lockedBy: string): Promise<number> {
  const now = new Date().toISOString();
  let seeded = 0;
  for (const [keyPattern, schemaJson] of SEEDED_SCHEMAS) {
    const existing = await storage.getSchema(keyPattern, 'prefix');
    if (existing) {
      if (!isSystemSeeded(existing.lockedBy)) continue;                         // operator-customized — hands off
      if (seededVersionOf(existing.schemaJson) >= MANIFEST_SEED_VERSION) continue;  // already current
      await storage.setSchema({ ...existing, schemaJson, schemaMode: 'open', lockedBy, updatedAt: now });
      seeded++;
      continue;
    }
    await storage.setSchema({
      keyPattern,
      applyTo: 'prefix',
      schemaJson,
      schemaMode: 'open',
      lockedBy,
      setAt: now,
      updatedAt: now,
    });
    seeded++;
  }
  return seeded;
}

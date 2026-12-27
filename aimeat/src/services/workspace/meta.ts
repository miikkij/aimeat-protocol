/**
 * @file src/services/workspace/meta.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Update a workspace's definition IN PLACE — its name, readme, and/or its whole
 *   structure (the manifest: objectTypes/spaces, policy/gate, settings) plus record schemas — without
 *   changing its id or orphaning references. Editing structure is just editing the manifest, so the
 *   ONE update path covers add/remove space, gate, settings and schema locks (no per-operation tools).
 *   The name is kept in sync across the manifest and the organism's workspace registry. The records
 *   stay owned by the workspace creator; only the creator (or an org admin) may update them. Shared by
 *   the `aimeat_workspace_update` MCP tool and PUT /v1/organisms/:id/workspace.
 * @structure updateWorkspaceMeta(storage, config, opts); WorkspaceMetaError; the reader every surface
 *   shares for a workspace's meta records: workspaceMetaReader / readWorkspaceMetaRecord /
 *   readWorkspaceManifest over workspaceRegistrations + pickWorkspaceMetaCopy; unionObjectTypes (the
 *   additive space union) and writeWorkspaceMetaRecord (the one meta write); the workspace's rule for
 *   its members' changes: MemberChangeRule / normalizeMemberChangeRule / readMemberChangeRule
 * @version-history
 *   v1.0.0 — 2026-06-09 — Initial: in-place name + readme update.
 *   v1.1.0 — 2026-06-09 — Manifest + schemas: one update path for structure (spaces/gate/settings).
 *   v1.2.0 — 2026-06-09 — Additive `addObjectTypes`: the server UNIONS new spaces into the manifest
 *     (skip-if-exists), filling sensible objectType defaults, so an agent provisions its contract's
 *     spaces deterministically without sending (and risking) the whole manifest. Returns {added, skipped}.
 *   v1.3.0 — 2026-06-10 — Backing gate + shared read predicate. normalizeObjectTypes() rejects
 *     backing:'storage'/'knowledge' loudly (they were accepted silently while every read surface
 *     skipped the space — published content became invisible) and infers mode:'document' from a
 *     kind:'document' objectType (old clients used `kind`; the open envelope swallowed it and the
 *     space fell into records mode). isMemoryBackedSpace() is THE predicate every read path shares.
 *   v1.4.0 — 2026-07-02 — Workspace app bindings: optional `apps` (FULL replace, [] clears) pins
 *     published apps ({owner, filename}) to the workspace. Stored as its OWN meta record
 *     (`…meta.apps`, like the readme) so a manifest full-replace can never clobber the bindings.
 *   v1.5.0 — 2026-07-10 — Add listOrganismWorkspaceEntries(): THE shared cross-member aggregation of
 *     the per-creator workspace registry (dedupe by id). Organism export read only the exporter's own
 *     registry record and produced empty bundles for promoted admins / transferred creators.
 *   v1.6.0 — 2026-07-25 — Add backfillManifestEnvelope(): the shared "fill the envelope the model omits"
 *     helper (manifestVersion/id/name/kind/status). Every create path (server MCP, connector MCP, REST
 *     provision) used to backfill only id+status, so a manifest built from the tool's own documented
 *     example — which never showed manifestVersion — was rejected on the first call and agents had to
 *     iterate. A create with just objectTypes now validates first try.
 *   v1.7.0 — 2026-08-26 — backing:'rows' joins the supported set, with isRowBackedSpace() as its
 *     shared predicate and normalizeObjectTypes() refusing the three ways a row space can be
 *     declared wrong (indexOn/retention on a memory space, more than three indexed fields, and
 *     versioned:true). readWorkspaceManifest() is lifted here from the MCP tool's local copy so
 *     every surface resolves a space through one read.
 *   v1.8.0 — 2026-09-03 — readWorkspaceSchemas(): the locked schemas, keyed by namespace, in the
 *     shape `schemas` takes back. An agent could REPLACE a workspace's schemas over MCP but had no
 *     way to READ them: the tool's own advice was to fetch GET /v1/memory/{key}/schema first, which
 *     an MCP-only client cannot do, so the safe round-trip was impossible and an update dropped
 *     whatever the previous schema said. Both read surfaces now return them.
 *   v1.9.0 — 2026-09-14 — The additive path fills the defaults of the backing it is adding. They
 *     were the memory ones for every space, so `add_spaces` with `backing:'rows'` failed on the
 *     `versioned: true` it had just stamped itself, and a row space that got through carried
 *     `mode: 'records'` — a memory space's storage mode, on a space that stores neither records nor
 *     documents. Reported 2026-09-14 from a node building an eCOA diary on row spaces.
 *   v1.10.0 — 2026-09-24 — readWorkspaceManifest reads the workspace creator's copy, whatever order
 *     the store returns the copies in (secaudit 2026-09, A6-9). It took the first row, with no owner
 *     filter, and a row space takes its writeRole and its app allowlist from that manifest.
 *     findWorkspaceRegistration() and pickWorkspaceMetaCopy() are the shared halves: the first says
 *     who created a workspace, the second which copy counts, and updateWorkspaceMeta writes the copy
 *     the read takes. It takes the node id to tell this node's identities from a visitor's.
 *   v1.11.0 — 2026-09-24 — workspaceMetaReader() / readWorkspaceMetaRecord(): the one reader for every
 *     workspace meta record (manifest, share, readme, apps, intake), so the readers that decide who
 *     reads a workspace, what it shares and how a space publishes take the copy that counts too.
 *     workspaceRegistrations() reads the registry once for a whole organism, archived copies
 *     included; updateWorkspaceMeta writes the readme and apps copies the readers take.
 *   v1.12.0 — 2026-09-25 — The workspace's rule for its plain members' changes, `member_changes`
 *     ('direct' | 'suggest', default 'suggest'), as its own meta record (`…meta.rules`) that a manifest
 *     replace cannot clobber; updateWorkspaceMeta sets it, creator or admin only, and
 *     readMemberChangeRule reads the copy that counts. unionObjectTypes() and writeWorkspaceMetaRecord()
 *     are the additive space union and the meta write, moved out unchanged so the member change doors
 *     (services/workspace-member-changes.ts) add a space the way this path does. NOT_CREATOR names
 *     those doors.
 *   v1.12.1 — 2026-09-26 — bareOwnerOf takes the account name from localAccountName (utils/gaii.ts), which keeps an identity of another node whole, so it never names the local namesake (secaudit 2026-09, F-1).
 *   v1.13.0 — 2026-10-13 — updateWorkspaceMeta takes the session (`caller`) and compares the manifest
 *     before and after with fenceChangeRefusal (services/place/fenced-space.ts) before it writes anything:
 *     a change to the list of extensions of a space an app closed to agents, the removal of that
 *     object type, or a change of its namespace or backing is accepted from the account holder in
 *     person or from a session that covers `organism:direct`, and answers ACCESS_DENIED (403) to
 *     anyone else (ruled by the developer on 2026-10-13). The workspace creator's own agent could
 *     replace the manifest and so remove the list that kept the agent out. The read half (the
 *     registry lookup, the choice between copies, the one reader) moved to a file of its own (now ../place/meta-read.ts), a pure move, so that this module can
 *     import the rule without an import cycle.
 *   2026-11-08 — normalizeObjectTypes refuses a new space over a part the node keeps for itself (meta
 *     itself, meta.share, meta.intake, meta.fingerprint and the other node meta records, access.*,
 *     skills.*), naming the part and a namespace to use; meta.goals, meta.plans and meta.decisions stay
 *     free. A full replace keeps a space the stored manifest already declares (secaudit2026nov08 round 14).
 *   v1.14.0 — 2026-11-08 — backfillManifestEnvelope fills each space's defaults too (schemaRef,
 *     backing, writeRole, cardinality, versioned, mode), the ones add_spaces already filled, through
 *     one helper (withSpaceDefaults): aimeat_workspace_create said an objectTypes-only manifest is
 *     accepted and refused one for a missing schemaRef.
 *   v1.15.0 — 2026-11-21 — updateWorkspaceMeta takes expectedVersion: a manifest at another version
 *     refuses with VERSION_CONFLICT (409) before any write, and the manifest write lands on that
 *     version only (setMemoryIfVersion). The answer carries manifest_version
 *     (wish-suunta-n-kyviin-organismin-manifestin-tavoitteet-ja-tasot-yl).
 *   v1.16.0 — 2026-12-03 — updateWorkspaceMeta takes agentPolicy ({ level, always_ask, rules }) into the
 *     manifest's policy, and an agent's change of structure or of the AI rules meets the agent policy
 *     before any write: one that loosens the rules always waits for a person
 *     (services/place/agent-policy-set.ts).
 *   v1.17.0 — 2026-12-08 — The workspace's rule for its workflows' agents, `workflow_agent_model` ('required' |
 *     'optional', default 'optional'), a field of `…meta.rules`: updateWorkspaceMeta sets it (creator or admin
 *     only, as member_changes), readWorkflowAgentModelRule reads it (workflow pipelines plan, landing L2).
 *   v1.18.0 — 2026-12-12 — The agent policy is asked about the manifest as it would be written: with a new
 *     name, and for add_spaces the union, not the stored manifest; an add_spaces that adds nothing is not
 *     held (wish-hyv-ksynt-pyynt-n-ytt-muutoksen-ja-kelpaa-vain-siihen).
 *   v1.18.1 — 2026-12-13 — updateWorkspaceMeta reads each meta record by its own key. One 200-row scan
 *     of the meta records was filled by the comments, so a workspace with many comments lost its
 *     manifest before the fence check, the version lock and the agent-policy hold (F-6a64ebb897).
 *   v1.18.2 — 2026-12-13 — listOrganismWorkspaceEntries lists from the registry copy that counts,
 *     archived copies included, and updateWorkspaceMeta asks the registration's creator, with its
 *     fallback to the registry copy's owner (coherence review 2026-12-13, C2 and C4).
 *   v1.18.3 — 2026-12-13 — writeWorkspaceMetaRecord makes a first write on version 0 only while the
 *     record is still missing (createMemoryIfAbsent): two first section indexes at once lost one.
 *   v1.18.4 — 2026-12-13 — A rename changes only its own entry of the organism's workspace registry, on
 *     the registry's version (updateRecord): written whole from the copy read at the start, it dropped
 *     a workspace registered meanwhile (coherence review 2026-12-13, C5).
 *   v1.18.5 — 2026-12-24 — updateWorkspaceMeta asks the agent policy about changed `schemas` too: where
 *     the rule on structure changes is on, a call with `schemas` alone was written without the approval.
 *   v1.18.7 — 2026-12-26 — updateWorkspaceMeta answers QUOTA_EXCEEDED where its schema locks go over the
 *     organism's room, before anything is written (security review portion 72, F-7e4aeccbbb).
 *   v1.18.6 — 2026-12-26 — updateWorkspaceMeta locks schemas through storeSpaceLocks: the holder is the one
 *     the workspace has when the locks are written. The manifest, the readme, the app list, the rules and
 *     the registry entry are written the same way (holder-write.ts), so a change beside the erasure of the
 *     creator goes into the organism's records. The rules are written on their stored version: two
 *     changes at once, one of each rule, lost one (security review portion 59).
 */
import type { Storage, MemoryRecord } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { validateMemoryWrite } from '../schema-validator.js';
import {
  isRowBackedSpace, findWorkspaceRegistration, pickWorkspaceMetaCopy, readWorkspaceMetaRecord, workspaceRegistrations,
  type WorkspaceManifest, type WorkspaceRegistryEntry,
} from '../place/meta-read.js';
import { fenceChangeRefusal, type FenceCaller } from '../place/fenced-space.js';
import { parseAgentPolicyInput, applyAgentPolicyInput, agentPolicyChangeHold } from '../place/agent-policy-set.js';
import { valueDigest } from '../place/manifest-change.js';
import { isNodeReservedPart } from '../place/record-key.js';
import { writeAsHolder } from './holder-write.js';
import { storeSpaceLocks } from './internal/space-locks.js';
import { updateMemoryRecord, updateRecord, UNCHANGED } from '../record-cas.js';

// The read half (who registered a workspace, which copy of a meta record counts, the one reader)
// is ../place/meta-read.ts; its users import it from there.

export class WorkspaceMetaError extends Error {
  constructor(
    public code: 'WS_NOT_FOUND' | 'NOT_CREATOR' | 'NOTHING_TO_UPDATE' | 'INVALID_MANIFEST' | 'INVALID_APPS' | 'INVALID_RULE'
      // A change to the extensions of a space an app closed to agents, from a caller that may not
      // make it (services/place/fenced-space.ts fenceChangeRefusal). The HTTP status is 403.
      | 'ACCESS_DENIED'
      // The manifest is at another version than the caller's expected_version. The HTTP status is 409.
      | 'VERSION_CONFLICT'
      // An agent's change of structure or of the AI rules that waits for a person
      // (services/place/agent-policy.ts). The HTTP status is 403, and `details` names the approval.
      | 'AGENT_APPROVAL_REQUIRED' | 'AGENT_APPROVAL_DECLINED'
      // The structure locks would go over a limit of the node (services/place/lock-room.ts). The HTTP
      // status is 413, and `details` names the setting.
      | 'QUOTA_EXCEEDED',
    message: string,
    /** Set with ACCESS_DENIED: the spaces the refused change touches. */
    public details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'WorkspaceMetaError';
  }
}

/**
 * How a workspace takes a change from a plain member (neither its creator nor an organism admin):
 * adding a space, or changing the sections of a document space. 'direct' writes it at once into the
 * workspace's own records with the member's name on it; 'suggest' files it as a suggestion that the
 * creator or an admin approves or declines. The default is 'suggest': nothing a member does changes
 * someone else's structure until its owner has chosen that it may.
 */
export type MemberChangeRule = 'direct' | 'suggest';
export const DEFAULT_MEMBER_CHANGE_RULE: MemberChangeRule = 'suggest';

/** The rule a value names, or null when it names none. */
export function normalizeMemberChangeRule(v: unknown): MemberChangeRule | null {
  return v === 'direct' || v === 'suggest' ? v : null;
}

/** The rule in force on one workspace: the copy of `…meta.rules` that counts, else the default. */
export async function readMemberChangeRule(
  storage: Storage, orgId: string, wsId: string, nodeId: string,
): Promise<MemberChangeRule> {
  const rec = await readWorkspaceMetaRecord(storage, orgId, wsId, 'meta.rules', nodeId);
  return normalizeMemberChangeRule((rec?.value as { member_changes?: unknown } | null)?.member_changes) ?? DEFAULT_MEMBER_CHANGE_RULE;
}

/**
 * Whether an agent that completes a step of this workspace's workflows must say which model it ran
 * on. 'required': a completion without `model` fails the step (AGENT_MODEL_REQUIRED). 'optional', the
 * default: the run log records the model when the agent reports it and says "not reported" when not.
 */
export type WorkflowAgentModelRule = 'required' | 'optional';
export const DEFAULT_WORKFLOW_AGENT_MODEL_RULE: WorkflowAgentModelRule = 'optional';

/** The rule a value names, or null when it names none. */
export function normalizeWorkflowAgentModelRule(v: unknown): WorkflowAgentModelRule | null {
  return v === 'required' || v === 'optional' ? v : null;
}

/** The rule in force on one workspace: the copy of `…meta.rules` that counts, else the default. */
export async function readWorkflowAgentModelRule(
  storage: Storage, orgId: string, wsId: string, nodeId: string,
): Promise<WorkflowAgentModelRule> {
  const rec = await readWorkspaceMetaRecord(storage, orgId, wsId, 'meta.rules', nodeId);
  return normalizeWorkflowAgentModelRule((rec?.value as { workflow_agent_model?: unknown } | null)?.workflow_agent_model) ?? DEFAULT_WORKFLOW_AGENT_MODEL_RULE;
}

/** Backings the workspace tooling actually implements. 'memory' spaces hold records/documents as
 *  workspace memory keys; 'tasks' is a declarative POINTER to the task system (no workspace records);
 *  'rows' spaces hold many rows in a table, for what a GROUP accumulates rather than what one person
 *  authored. 'storage'/'knowledge' are intentionally NOT here: files and knowledge packages attach to
 *  a workspace via Sources or embedded document images, never as a backed space. */
export const SUPPORTED_BACKINGS = new Set(['memory', 'tasks', 'rows']);

/** How many fields a row space may promote to indexed columns. Three is the whole budget. */
export const MAX_INDEX_ON = 3;

// isMemoryBackedSpace, isRowBackedSpace and WorkspaceManifest live in ../place/meta-read.ts, with
// the readers that share them.

/**
 * Read a workspace's manifest from the member who created it.
 *
 * The prefix read rather than a single-owner get is the point: the registry is per creator, so a
 * member who did not create the workspace must still be able to resolve its spaces. Every surface
 * that resolves a space shares this, because two copies is two chances for one door to see a space
 * the other does not.
 *
 * WHICH COPY. A memory key is unique per owner, not per node, so the manifest can be stored under
 * more than one identity. This took the first row the store returned, and a row space takes its
 * writeRole and its app allowlist from here, so the copy that sorted first decided who may write
 * the space; on Postgres, rows that share a key come back in no defined order. pickWorkspaceMetaCopy
 * says which copy counts. `nodeId` is this node's, so a copy under another node's identity counts
 * for nothing.
 */
export async function readWorkspaceManifest(
  storage: Storage, organismId: string, wsId: string, nodeId: string,
): Promise<WorkspaceManifest | null> {
  const rec = await readWorkspaceMetaRecord(storage, organismId, wsId, 'meta.manifest', nodeId);
  return rec ? (rec.value as WorkspaceManifest) : null;
}

/**
 * The JSON Schemas locked on a workspace's record spaces, keyed by NAMESPACE.
 *
 * The shape is deliberately the one `updateWorkspaceMeta`'s `schemas` option takes, so a caller can
 * read, edit one entry and send the map straight back. That symmetry is the whole point: `schemas`
 * REPLACES rather than merges, and until this existed the only way to see the current schema was
 * `GET /v1/memory/{key}/schema`, which an MCP-only agent cannot call. A tool that can overwrite what
 * it cannot read is a tool that quietly drops whatever the old schema said.
 *
 * Locks live in the schema store (keyPattern `organism.{id}.w.{ws}.{namespace}`, applyTo 'prefix'),
 * not in the manifest, which is why this is a second read rather than a field on the manifest.
 */
export async function readWorkspaceSchemas(
  storage: Storage, organismId: string, wsId?: string,
): Promise<Record<string, Record<string, unknown>>> {
  const root = wsId ? `organism.${organismId}.w.${wsId}.` : `organism.${organismId}.`;
  const out: Record<string, Record<string, unknown>> = {};
  for (const lock of await storage.listSchemas(root)) {
    const namespace = lock.keyPattern.slice(root.length);
    // A lock on the root itself carries no namespace, and a workspace-scoped read must not surface
    // another workspace's locks — `organism.{id}.` is a prefix of `organism.{id}.w.{other}.` too.
    if (!namespace || (!wsId && namespace.startsWith('w.'))) continue;
    out[namespace] = lock.schemaJson;
  }
  return out;
}

/** Gate + normalize a manifest's objectTypes before any manifest write (create, full replace,
 *  additive). Rejects unsupported backings with an instructive error instead of accepting a space
 *  no read path will ever show, and infers mode:'document' when an objectType declares
 *  kind:'document' without a mode. Returns a new array; throws WorkspaceMetaError. */
export function normalizeObjectTypes(
  objectTypes: Array<Record<string, unknown>>,
  /** Namespaces the manifest already declares: a space over a reserved part that was stored before the
   *  rule keeps its place in a full replace (it lists only its own records, workspace-record-key.ts). */
  declaredBefore?: ReadonlySet<string>,
): Array<Record<string, unknown>> {
  return objectTypes.map(ot => {
    const name = String(ot?.name ?? '?');
    const ns = ot?.namespace;
    if (typeof ns === 'string' && isNodeReservedPart(ns) && !declaredBefore?.has(ns)) {
      throw new WorkspaceMetaError('INVALID_MANIFEST',
        `objectType "${name}": the namespace "${ns}" is a part of the workspace the node keeps for itself (its manifest, readme, share, access requests, intake forms, comments, fingerprints and skills), so a space there would hold none of your records. Choose another namespace, such as "shared.${ns.split('.').pop() || name}".`);
    }
    const backing = ot?.backing;
    if (typeof backing === 'string' && backing && !SUPPORTED_BACKINGS.has(backing)) {
      throw new WorkspaceMetaError('INVALID_MANIFEST',
        `objectType "${name}": backing '${backing}' is not supported. A space holding records or documents is backing:'memory'; a space accumulating many rows a group adds to is backing:'rows'; the task system is referenced with backing:'tasks'. Files and knowledge packages attach via workspace Sources or embedded document images, not as a backed space.`);
    }

    // indexOn and retention are row-space vocabulary. Accepting them on a memory space would
    // advertise filtering and a retention promise that nothing implements — the same "a space no
    // read path serves" mistake that removed 'storage' and 'knowledge' from the backing enum.
    const isRows = isRowBackedSpace(ot);
    if (!isRows && (ot.indexOn !== undefined || ot.retention !== undefined)) {
      throw new WorkspaceMetaError('INVALID_MANIFEST',
        `objectType "${name}": indexOn and retention belong to a row space. Set backing:'rows' if this space accumulates rows, or drop them — on a memory space they would promise filtering and a retention window that nothing enforces.`);
    }
    if (isRows && ot.indexOn !== undefined) {
      const cols = ot.indexOn;
      if (!Array.isArray(cols) || cols.some(c => typeof c !== 'string' || !c.trim())) {
        throw new WorkspaceMetaError('INVALID_MANIFEST',
          `objectType "${name}": indexOn is the list of field names to promote to indexed columns, so every entry must be a non-empty field name.`);
      }
      if (cols.length > MAX_INDEX_ON) {
        // A refusal rather than a silent truncation: dropping the fourth would leave a caller
        // filtering on a field that is quietly never indexed, and finding out by watching it be slow.
        throw new WorkspaceMetaError('INVALID_MANIFEST',
          `objectType "${name}": a row space may promote at most ${MAX_INDEX_ON} fields to columns, and this one names ${cols.length}. Pick the three a reader actually filters by; the rest stay readable inside the row.`);
      }
      if (new Set(cols.map(c => String(c))).size !== cols.length) {
        throw new WorkspaceMetaError('INVALID_MANIFEST',
          `objectType "${name}": indexOn names the same field twice, which spends one of only ${MAX_INDEX_ON} columns on nothing.`);
      }
    }
    // A row space is never versioned: history is what 20 full copies per row would be, and that
    // multiplier is one of the four reasons this backing exists.
    if (isRows && ot.versioned === true) {
      throw new WorkspaceMetaError('INVALID_MANIFEST',
        `objectType "${name}": a row space keeps no version history. Twenty copies of every row is the cost this backing exists to avoid; a row that must not change belongs in a memory space.`);
    }

    if (!ot.mode && ot.kind === 'document') return { ...ot, mode: 'document' };
    return ot;
  });
}

/**
 * One space with the defaults of the backing it is added with; a value the caller gave always wins.
 * A row space is never versioned and has no `mode`; a memory space is a records space unless it is a
 * document. Shared by add_spaces (unionObjectTypes) and a create's manifest (backfillManifestEnvelope).
 */
function withSpaceDefaults(raw: Record<string, unknown>): Record<string, unknown> {
  const isRows = (raw.backing ?? 'memory') === 'rows';
  const defaults: Record<string, unknown> = isRows
    ? { backing: 'rows', writeRole: 'member', cardinality: 'many', versioned: false }
    : { mode: raw.kind === 'document' ? 'document' : 'records', backing: 'memory', writeRole: 'member', cardinality: 'many', versioned: true };
  return { ...defaults, ...raw, schemaRef: raw.schemaRef || `schema:${String(raw.name)}@1` };
}

/** Backfill the manifest envelope fields a model routinely omits — manifestVersion, id, name, kind,
 *  status — so a create/replace that supplies only `objectTypes` validates on the FIRST call instead
 *  of bouncing off the meta-schema's required-field check (organism.*.meta.manifest requires all five).
 *  The same defaults-are-filled contract that `addObjectTypes` already offers per space. An
 *  agent-supplied value ALWAYS wins; `id` is forced to the organism id. `fallbackName` is the create
 *  tool's separate workspace-name param, used when the manifest itself omits a name. */
export function backfillManifestEnvelope(
  man: Record<string, unknown>,
  opts: { orgId: string; fallbackName?: string },
): Record<string, unknown> {
  const nonEmpty = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
  // Each space gets the same defaults add_spaces fills (spaceDefaults), so the objectTypes-only
  // manifest the create tool describes is accepted: a real build on aimeat.io (2026-11-08) sent
  // { name, namespace, mode } as told and was refused for a missing schemaRef.
  const objectTypes = Array.isArray(man.objectTypes)
    ? (man.objectTypes as unknown[]).map(o => (o && typeof o === 'object' && (o as Record<string, unknown>).name
      ? withSpaceDefaults(o as Record<string, unknown>) : o))
    : man.objectTypes;
  return {
    ...man,
    ...(objectTypes !== undefined ? { objectTypes } : {}),
    manifestVersion: nonEmpty(man.manifestVersion) ?? '1.0',
    id: opts.orgId,
    name: nonEmpty(man.name) ?? nonEmpty(opts.fallbackName) ?? 'Workspace',
    kind: nonEmpty(man.kind) ?? 'project',
    status: nonEmpty(man.status) ?? 'active',
  };
}

/** List every workspace of an organism, aggregated across ALL members' registry records. Each
 *  workspace is registered under its CREATOR's own GHII copy of `organism.{id}.meta.workspaces`,
 *  so any consumer that reads only one identity's record sees only the workspaces that member
 *  created (this exact bug produced empty workspace lists and empty organism exports). One entry per
 *  workspace, from the registry copy that counts (workspaceRegistrations, archived copies included),
 *  with `createdBy` the creator that copy names: the first copy in store order named a demoted admin
 *  the creator, and an archived organism listed no workspaces here while GET …/workspaces listed them
 *  (coherence review 2026-12-13, C2). */
export async function listOrganismWorkspaceEntries(storage: Storage, orgId: string): Promise<WorkspaceRegistryEntry[]> {
  return [...(await workspaceRegistrations(storage, orgId)).values()].map(r => ({ ...r.entry, createdBy: r.creator }));
}

// The registry lookup, the choice between copies and the one reader (workspaceRegistrations,
// findWorkspaceRegistration, pickWorkspaceMetaCopy, workspaceMetaReader, readWorkspaceMetaRecord)
// live in ../place/meta-read.ts.

/**
 * Write one workspace meta record over `prev`, the copy the readers take, keeping its owner, its
 * visibility and its tags. The one meta write: updateWorkspaceMeta and the member change doors both
 * land here, so a change goes into the workspace's own record and never beside it.
 */
export async function writeWorkspaceMetaRecord(
  storage: Storage, key: string, ownerGaii: string, value: unknown, prev: MemoryRecord | null,
  /** Write only if the stored record is still at this version (the caller's expected_version). */
  ifVersion?: number,
): Promise<void> {
  const now = new Date().toISOString();
  const record: MemoryRecord = {
    key, ownerGaii, value,
    visibility: prev?.visibility ?? 'private', tags: prev?.tags ?? [], ttlHours: prev?.ttlHours ?? null,
    version: (prev?.version ?? 0) + 1, createdAt: prev?.createdAt ?? now, updatedAt: now,
  } as MemoryRecord;
  if (ifVersion === undefined) { await storage.setMemory(record); return; }
  // No stored copy yet and the caller read none (version 0): the first write is made only while the
  // record is still missing, so two first writes at once cannot both land and lose one (change-prover,
  // security review portion 5); the loser gets the conflict and reads again.
  if (!prev && ifVersion === 0) {
    if (await storage.createMemoryIfAbsent(record)) return;
    // The other first write made it at version 1.
    throw manifestVersionConflict(0, 1);
  }
  // Somebody wrote it between the read and this write: refused, as the check before any write is.
  if (!prev || !(await storage.setMemoryIfVersion(record, ifVersion))) {
    throw manifestVersionConflict(ifVersion, prev?.version ?? 0);
  }
}

function manifestVersionConflict(expected: number, current: number): WorkspaceMetaError {
  return new WorkspaceMetaError('VERSION_CONFLICT',
    `The workspace manifest is at version ${current}, not ${expected}: someone changed it after you read it. Read it again, apply your change to that version and send its version as expected_version.`,
    { currentVersion: current, expectedVersion: expected });
}

/**
 * The additive union: `addObjectTypes` joined to a manifest's objectTypes, skipping any whose name OR
 * namespace already exists (idempotent), never touching an existing space, and filling the defaults
 * of the backing each one is added with. `stamp` is merged into every space this adds, which is where
 * the member change doors record who added it and when. Throws WorkspaceMetaError on an entry
 * without a name and a namespace, or one normalizeObjectTypes refuses.
 */
export function unionObjectTypes(
  current: Record<string, unknown>,
  addObjectTypes: Array<Record<string, unknown>>,
  stamp?: Record<string, unknown>,
): { objectTypes: Array<Record<string, unknown>>; added: string[]; skipped: string[] } {
  const added: string[] = [];
  const skipped: string[] = [];
  const existing = ((current.objectTypes as Array<Record<string, unknown>> | undefined) ?? []).slice();
  const haveName = new Set(existing.map(o => o.name));
  const haveNs = new Set(existing.map(o => o.namespace));
  for (const raw of addObjectTypes) {
    if (!raw || typeof raw !== 'object' || !raw.name || !raw.namespace) throw new WorkspaceMetaError('INVALID_MANIFEST', 'Each add_spaces entry needs a name and a namespace.');
    if (haveName.has(raw.name) || haveNs.has(raw.namespace)) { skipped.push(String(raw.name)); continue; }
    // The defaults belong to the KIND of space being added, and they were the memory ones for
    // everybody until 2026-09-14. A row space arrived carrying `versioned: true`, which its own
    // rule refuses, so add_spaces rejected every row space whose caller had not thought to pass
    // `versioned: false` — a refusal naming a field the caller never set. And `mode` is how a
    // MEMORY space stores what it holds (a schema-locked record or a markdown page); a row space
    // has neither, so stamping `mode: 'records'` on it tells every reader whose test is the mode
    // that this is a records space.
    const ot: Record<string, unknown> = normalizeObjectTypes([withSpaceDefaults(raw)])[0];
    existing.push(stamp ? { ...ot, ...stamp } : ot); haveName.add(raw.name); haveNs.add(raw.namespace); added.push(String(raw.name));
  }
  return { objectTypes: existing, added, skipped };
}

export interface UpdateWorkspaceOpts {
  orgId: string;
  ws: string;
  callerOwner: string;
  isAdmin: boolean;
  /**
   * The session that asks: its identity, its roles and its scope words, as the token carries them.
   * Required, so no code path reaches the manifest write without it: a change to the list of
   * extensions of a space an app closed to agents is accepted only from the account holder in
   * person or from a session that covers `organism:direct` (services/place/fenced-space.ts).
   */
  caller: FenceCaller;
  name?: string;
  readme?: string;
  /** Full replacement manifest (objectTypes + policy/gate + settings). Add/remove a space by
   *  including/excluding its objectType. Validated against the manifest meta-schema. */
  manifest?: Record<string, unknown>;
  /** ADDITIVE: objectTypes to UNION into the existing manifest (skip any whose name/namespace already
   *  exists). The server fills sensible defaults (mode/backing/writeRole/cardinality/versioned/schemaRef),
   *  so a caller can pass just { name, namespace, mode } and provision deterministically — never sending
   *  (or risking) the whole manifest. Cannot remove/rename — use `manifest` for that. */
  addObjectTypes?: Array<Record<string, unknown>>;
  /** Map of namespace → JSON Schema, locked (strict) for that space's records. */
  schemas?: Record<string, Record<string, unknown>>;
  /** App bindings pinned to this workspace (FULL replace; [] clears). Each entry references a
   *  published app by { owner, filename } (+ optional label). Binding is presentation/launch-context
   *  only — access to workspace DATA stays enforced per call by the workspace gates. */
  apps?: Array<Record<string, unknown>>;
  /** The workspace's rule for its plain members' changes ('direct' | 'suggest'), stored as `…meta.rules`. */
  memberChanges?: unknown;
  /** Whether an agent completing a workspace workflow's step must report its model ('required' | 'optional'), stored in `…meta.rules`. */
  workflowAgentModel?: unknown;
  /**
   * The workspace's agent policy, `{ level, always_ask, rules }` (services/place/agent-policy-set.ts):
   * written into the manifest's `policy`, on top of a full `manifest` when one is sent too.
   */
  agentPolicy?: unknown;
  /**
   * The manifest version the caller read (aimeat_workspace_read, GET …/workspace). When given, a
   * manifest at any other version refuses the whole update with VERSION_CONFLICT before anything is
   * written, and the manifest write itself lands only on that version. Without it the update
   * replaces what is there, as it always did.
   */
  expectedVersion?: number;
}

export async function updateWorkspaceMeta(
  storage: Storage,
  config: AimeatConfig,
  opts: UpdateWorkspaceOpts,
): Promise<{ updated: string[]; creator: string; name?: string; manifest_version: number; added?: string[]; skipped?: string[]; member_changes?: MemberChangeRule; workflow_agent_model?: WorkflowAgentModelRule }> {
  const { orgId, ws, callerOwner, isAdmin } = opts;
  const name = typeof opts.name === 'string' ? opts.name.trim() : undefined;
  const readme = typeof opts.readme === 'string' ? opts.readme : undefined;
  const sentManifest = (opts.manifest && typeof opts.manifest === 'object' && !Array.isArray(opts.manifest)) ? opts.manifest : undefined;
  const policyParsed = opts.agentPolicy === undefined ? undefined : parseAgentPolicyInput(opts.agentPolicy);
  if (policyParsed && !policyParsed.ok) throw new WorkspaceMetaError('INVALID_MANIFEST', policyParsed.message);
  const policyInput = policyParsed?.ok ? policyParsed.input : undefined;
  // A full manifest sent with an agent_policy takes the policy on top of it.
  const manifest = sentManifest && policyInput ? applyAgentPolicyInput(sentManifest, policyInput) : sentManifest;
  const addObjectTypes = (Array.isArray(opts.addObjectTypes) && opts.addObjectTypes.length) ? opts.addObjectTypes : undefined;
  const schemas = (opts.schemas && typeof opts.schemas === 'object') ? opts.schemas : undefined;
  const apps = Array.isArray(opts.apps) ? opts.apps : undefined;
  const memberChanges = opts.memberChanges === undefined ? undefined : normalizeMemberChangeRule(opts.memberChanges);
  if (opts.memberChanges !== undefined && !memberChanges) throw new WorkspaceMetaError('INVALID_RULE', "member_changes is 'direct' (members change the workspace at once) or 'suggest' (members suggest, and the creator or an admin approves).");
  const agentModel = opts.workflowAgentModel === undefined ? undefined : normalizeWorkflowAgentModelRule(opts.workflowAgentModel);
  if (opts.workflowAgentModel !== undefined && !agentModel) throw new WorkspaceMetaError('INVALID_RULE', "workflow_agent_model is 'required' (an agent completing a workflow step must report its model, or the step fails) or 'optional' (the run log records it when reported).");
  if (!name && readme === undefined && !manifest && !addObjectTypes && !schemas && apps === undefined && !memberChanges && !agentModel && !policyInput) throw new WorkspaceMetaError('NOTHING_TO_UPDATE', 'Provide a new name, readme, manifest, add_spaces, schemas, apps, member_changes, workflow_agent_model and/or agent_policy.');

  const root = `organism.${orgId}.w.${ws}`;
  // The workspace's registry entry lives in its creator's registry record — find it across members.
  const regKey = `organism.${orgId}.meta.workspaces`;
  const registration = await findWorkspaceRegistration(storage, orgId, ws);
  if (!registration) throw new WorkspaceMetaError('WS_NOT_FOUND', 'Workspace not found');
  const entry = registration.entry;
  // The creator the registration names (`createdBy`, else the registry copy's owner), as every other
  // workspace rule reads it (coherence review 2026-12-13, C4).
  if (registration.creator !== callerOwner && !isAdmin) {
    throw new WorkspaceMetaError('NOT_CREATOR', 'Only the workspace creator (or an org admin) can update it. A member adds a space with aimeat_workspace_space_add and changes the sections of a document space with aimeat_workspace_sections_set; the workspace\'s own rule decides whether that takes effect at once or waits for an admin to approve it.');
  }

  // The copies the readers read (workspaceMetaReader), so an edit lands where every reader looks.
  // One read per meta record, by its own key: one 200-row scan of `<ws>.meta.` was filled by the
  // comments (`meta.comments.*` sorts before `meta.manifest`), and the update then found no manifest
  // and skipped the fence check, the version lock and the agent-policy hold (F-6a64ebb897).
  const roles = new Map<string, string | null>();
  const copiesOf = async (rel: string): Promise<MemoryRecord[]> =>
    (await storage.listAllMemory({ prefix: `${root}.${rel}`, limit: 100 })).items.filter(r => r.key === `${root}.${rel}`);
  const pickMeta = async (rel: string) => pickWorkspaceMetaCopy(storage, orgId,
    await copiesOf(rel), config.nodeId, registration, roles);
  const manRec = await pickMeta('meta.manifest');
  const readmeRec = await pickMeta('meta.readme');
  const appsRec = await pickMeta('meta.apps');

  // The version lock is asked before anything is written (the schema locks below included), so a
  // refused update changes nothing.
  const expectedVersion = typeof opts.expectedVersion === 'number' && Number.isInteger(opts.expectedVersion) ? opts.expectedVersion : undefined;
  if (opts.expectedVersion !== undefined && expectedVersion === undefined) throw new WorkspaceMetaError('INVALID_MANIFEST', 'expected_version is the integer version of the manifest you read.');
  if (expectedVersion !== undefined && (manRec?.version ?? 0) !== expectedVersion) throw manifestVersionConflict(expectedVersion, manRec?.version ?? 0);

  // THE LIST OF A FENCED SPACE IS PROTECTED (services/place/fenced-space.ts, ruled by the developer on
  // 2026-10-13). A full replacement that changes the `extensions` of a memory-backed space that
  // names some, removes that object type, or moves its namespace or backing is accepted from the
  // account holder in person or from a session that covers `organism:direct`, and from nobody
  // else: the workspace creator's own agent replaced the manifest here, and with it the list that
  // kept the agent out of the space. Asked BEFORE the schema locks below, so a refused change
  // writes nothing. A manifest that is not an object with objectTypes is compared as it came: it
  // declares no object type, which removes every fence.
  if (manifest) {
    const changed = fenceChangeRefusal(manRec?.value, manifest, opts.caller);
    if (changed) throw new WorkspaceMetaError('ACCESS_DENIED', changed.message, changed.details);
  }

  // THE AGENT POLICY (services/place/agent-policy.ts), before any write: an agent's change of the
  // structure or of the AI rules waits where the policy says so, and one that loosens the rules
  // always waits for a person. A person in person, an app's extension and a name or readme change
  // alone are not held.
  const policyOnly = policyInput && !manifest ? applyAgentPolicyInput(manRec?.value, policyInput) : undefined;
  // The manifest as this call would write it, which the approval is bound to and describes: a full
  // replacement with its new name, the union of add_spaces, or the AI rules alone. It was the stored
  // manifest for add_spaces until 2026-12-12, so the approval named nothing that the call added.
  // A full replacement is normalized as the write below normalizes it, so the description compares
  // spaces with their defaults filled on both sides.
  const stored = (manRec?.value && typeof manRec.value === 'object' && !Array.isArray(manRec.value)) ? manRec.value as Record<string, unknown> : null;
  const unionAfter = !manifest && addObjectTypes && stored && Array.isArray(stored.objectTypes)
    ? unionObjectTypes(stored, addObjectTypes) : null;
  const replacement = manifest && Array.isArray((manifest as { objectTypes?: unknown }).objectTypes)
    ? {
      ...manifest, id: orgId, status: (manifest.status as string) || 'active',
      objectTypes: normalizeObjectTypes(manifest.objectTypes as Array<Record<string, unknown>>, new Set(((stored?.objectTypes as Array<{ namespace?: unknown }> | undefined) ?? [])
        .flatMap(o => (typeof o?.namespace === 'string' ? [o.namespace] : [])))),
    }
    : manifest;
  const heldAfter = replacement ? (name ? { ...replacement, name } : replacement)
    : unionAfter?.added.length ? { ...stored, objectTypes: unionAfter.objectTypes, ...(name ? { name } : {}) }
    : policyOnly ? (name ? { ...policyOnly, name } : policyOnly)
    : undefined;
  // The schemas that differ from the locked ones: a space's fields are its structure too, so a call
  // with `schemas` alone meets the same rule. The same schema sent again changes nothing.
  const locked = schemas ? await readWorkspaceSchemas(storage, orgId, ws) : {};
  const newSchemas = Object.fromEntries(Object.entries(schemas ?? {})
    .filter(([ns, s]) => s && typeof s === 'object' && valueDigest(s) !== valueDigest(locked[ns])));
  const schemasChange = Object.keys(newSchemas).length > 0;
  if (heldAfter || schemasChange) {
    const held = await agentPolicyChangeHold({ storage, config },
      { principal: opts.caller.principal, roles: opts.caller.roles ?? [], ...(opts.caller.extension ? { extension: opts.caller.extension } : {}) },
      { orgId, wsId: ws }, manRec?.value, heldAfter ?? manRec?.value, `${root}.meta.manifest`, schemasChange ? newSchemas : undefined);
    if (held) throw new WorkspaceMetaError(held.code as 'AGENT_APPROVAL_REQUIRED', held.message, held.details);
  }

  const now = new Date().toISOString();
  const updated: string[] = [];
  const added: string[] = [];
  const skipped: string[] = [];
  // Every record is written under the identity that holds it at that moment (holder-write.ts): the
  // organism takes the records over when the creator's account is erased while this runs.
  const asHolder = async <T>(rel: string, store: (holder: string, current: MemoryRecord | null) => Promise<T>): Promise<T> => {
    let current: MemoryRecord | null = null;
    const out = await writeAsHolder(storage, { orgId, ws }, async (reg) => {
      current = await pickWorkspaceMetaCopy(storage, orgId, await copiesOf(rel), config.nodeId, reg);
      return current?.ownerGaii ?? reg.record.ownerGaii;
    }, (holder) => store(holder, current));
    if (!out) throw new WorkspaceMetaError('WS_NOT_FOUND', 'Workspace not found');
    return out.value;
  };
  // `valueOf` gives the new value from the copy it builds on: the one read above, or the one the organism
  // took over, where the erased identity is already replaced.
  const write = (rel: string, read: MemoryRecord | null, valueOf: (base: MemoryRecord | null) => unknown, ifVersion?: number): Promise<number> =>
    asHolder(rel, async (holder, current) => {
      const base = holder === (read?.ownerGaii ?? registration.record.ownerGaii) ? read : current;
      // An erasure replaces the erased identity in the record, which raises its version and keeps its
      // updatedAt: that copy is still the one the caller read. An edit sets updatedAt, and is refused.
      const sameEdit = !!read && !!base && new Date(base.updatedAt).getTime() === new Date(read.updatedAt).getTime();
      await writeWorkspaceMetaRecord(storage, `${root}.${rel}`, holder, valueOf(base), base, ifVersion !== undefined && sameEdit ? base.version : ifVersion);
      return (base?.version ?? 0) + 1;
    });
  // The manifest write, on the caller's version when one was given.
  let manifestVersion: number | undefined;
  const writeManifest = async (valueOf: (base: MemoryRecord | null) => unknown) => {
    manifestVersion = await write('meta.manifest', manRec, valueOf, expectedVersion);
  };
  // The registry is the organism's list of workspaces, so only this entry's name changes, on the
  // registry's version: written from the copy read at the start, a workspace created or imported under
  // the same holder meanwhile lost its entry, and with it its creator (coherence review 2026-12-13, C5).
  const syncRegistryName = async (newName: string) => {
    const out = await writeAsHolder(storage, { orgId, ws }, (reg) => reg.record.ownerGaii, (holder) => updateRecord(storage, holder, regKey,
      (v) => ({ workspaces: (((v as { workspaces?: Array<Record<string, unknown>> } | undefined)?.workspaces) ?? []) }),
      (reg) => (reg.workspaces.some(w => w.id === ws) ? { workspaces: reg.workspaces.map(w => (w.id === ws ? { ...w, name: newName } : w)) } : UNCHANGED),
      { tag: 'workspaces', tags: (prev) => prev?.tags ?? [], visibility: (prev) => prev?.visibility ?? 'private' }));
    if (!out) throw new WorkspaceMetaError('WS_NOT_FOUND', 'Workspace not found');
    updated.push('registry');
  };

  // 1. Lock record schemas first (so a new space's manifest references an existing lock).
  if (schemas) {
    // Held by whoever holds the workspace when the locks are written: the creator's account can be erased
    // meanwhile, and the organism holds the workspace then.
    const toLock = Object.fromEntries(Object.entries(schemas).filter(([, schema]) => schema && typeof schema === 'object'));
    const out = await storeSpaceLocks({ storage, config }, { orgId, ws }, toLock, reg => reg.record.ownerGaii);
    if (!out.stored) {
      throw out.full ? new WorkspaceMetaError(out.full.code, out.full.message, { ...out.full.details })
        : new WorkspaceMetaError('WS_NOT_FOUND', 'Workspace not found');
    }
    updated.push('schemas');
  }

  // 2. Manifest = the structure. A full replace covers add/remove space, policy/gate and settings.
  if (manifest) {
    if (!Array.isArray((manifest as { objectTypes?: unknown }).objectTypes)) throw new WorkspaceMetaError('INVALID_MANIFEST', 'manifest must have an objectTypes array.');
    const declaredBefore = new Set(((manRec?.value as { objectTypes?: Array<{ namespace?: unknown }> } | null)?.objectTypes ?? [])
      .flatMap(o => (typeof o?.namespace === 'string' ? [o.namespace] : [])));
    const normalizedTypes = normalizeObjectTypes(manifest.objectTypes as Array<Record<string, unknown>>, declaredBefore);
    const manifestValue: Record<string, unknown> = { ...manifest, objectTypes: normalizedTypes, id: orgId, status: (manifest.status as string) || 'active' };
    if (name) manifestValue.name = name;
    const valid = await validateMemoryWrite(`${root}.meta.manifest`, manifestValue, storage);
    if (!valid.valid) throw new WorkspaceMetaError('INVALID_MANIFEST', 'Manifest rejected by schema: ' + JSON.stringify(valid.errors));
    await writeManifest(() => manifestValue);
    updated.push('manifest');
    const newName = typeof manifestValue.name === 'string' ? manifestValue.name : entry.name;
    if (newName) await syncRegistryName(newName);
  } else if (addObjectTypes) {
    // ADDITIVE: union the new objectTypes into the existing manifest. Skip any whose name OR namespace
    // already exists (idempotent). Never touches existing spaces, can't remove/rename — the safe,
    // deterministic path for an agent to provision its contract's spaces. Defaults are filled so a
    // caller can pass just { name, namespace, mode (+ a schema) }.
    const current = (manRec?.value && typeof manRec.value === 'object' && !Array.isArray(manRec.value)) ? { ...(manRec.value as Record<string, unknown>) } : null;
    if (!current || !Array.isArray(current.objectTypes)) throw new WorkspaceMetaError('WS_NOT_FOUND', 'Workspace has no manifest to extend.');
    const union = unionObjectTypes(current, addObjectTypes);
    added.push(...union.added); skipped.push(...union.skipped);
    if (added.length) {
      const extended = (on: Record<string, unknown>): Record<string, unknown> => ({
        ...on, objectTypes: unionObjectTypes(on, addObjectTypes).objectTypes, id: orgId, status: (on.status as string) || 'active', ...(name ? { name } : {}),
      });
      const manifestValue = extended(current);
      // The same comparison as the full replacement above. The union joins object types and
      // changes none, so this refuses nothing today; it holds if the union ever does more.
      const changed = fenceChangeRefusal(current, manifestValue, opts.caller);
      if (changed) throw new WorkspaceMetaError('ACCESS_DENIED', changed.message, changed.details);
      const valid = await validateMemoryWrite(`${root}.meta.manifest`, manifestValue, storage);
      if (!valid.valid) throw new WorkspaceMetaError('INVALID_MANIFEST', 'Manifest rejected by schema: ' + JSON.stringify(valid.errors));
      await writeManifest((base) => (base === manRec ? manifestValue : extended((base?.value as Record<string, unknown> | undefined) ?? current)));
      updated.push('manifest');
      if (name) await syncRegistryName(name);
    } else if (name) {
      await syncRegistryName(name);
    }
  } else if (policyOnly) {
    // The agent policy alone (with a new name, if one came): the manifest's `policy` changes and the
    // structure stays as it is.
    if (!manRec) throw new WorkspaceMetaError('WS_NOT_FOUND', 'Workspace has no manifest to set the AI rules on.');
    await writeManifest((base) => ({ ...applyAgentPolicyInput(base?.value, policyInput!), ...(name ? { name } : {}) }));
    updated.push('manifest', 'agent_policy');
    if (name) await syncRegistryName(name);
  } else if (name) {
    // Name-only: patch the manifest's name + the registry, leaving structure untouched.
    if (manRec && manRec.value && typeof manRec.value === 'object') { await writeManifest((base) => ({ ...(base?.value as object), name })); updated.push('manifest'); }
    await syncRegistryName(name);
  }

  // 3. Readme.
  if (readme !== undefined) { await write('meta.readme', readmeRec, () => readme); updated.push('readme'); }

  // 4. App bindings (full replace; [] clears). Own meta record so a manifest replace never clobbers
  // the pinned-apps list; ownership stays with the creator like the manifest/readme records.
  if (apps !== undefined) {
    if (apps.length > 50) throw new WorkspaceMetaError('INVALID_APPS', 'Too many app bindings (max 50).');
    const cleaned = apps.map(a => {
      const owner = typeof a?.owner === 'string' ? a.owner.trim() : '';
      const filename = typeof a?.filename === 'string' ? a.filename.trim() : '';
      if (!owner || !filename) throw new WorkspaceMetaError('INVALID_APPS', 'Each apps entry needs an owner and a filename (a published app reference).');
      const cleanedEntry: Record<string, unknown> = { owner, filename };
      if (typeof a.label === 'string' && a.label.trim()) cleanedEntry.label = a.label.trim();
      return cleanedEntry;
    });
    await write('meta.apps', appsRec, () => ({ apps: cleaned }));
    updated.push('apps');
  }

  // 5. The rule for the members' changes. Its own record, like the readme and the apps, so a manifest
  // replace never resets it; written into the copy the readers take, with who set it and when.
  // The rule for the workspace workflows' agents (workflow_agent_model) is a field of the same record.
  if (memberChanges || agentModel) {
    // On the version stored, so two changes at once, one of each rule, both stay.
    await asHolder('meta.rules', (holder) => updateMemoryRecord(storage, holder, `${root}.meta.rules`, (rec) => ({
      value: {
        ...((rec?.value && typeof rec.value === 'object' && !Array.isArray(rec.value)) ? rec.value as Record<string, unknown> : {}),
        ...(memberChanges ? { member_changes: memberChanges } : {}), ...(agentModel ? { workflow_agent_model: agentModel } : {}),
        updatedBy: callerOwner, updatedAt: now,
      },
    })));
    updated.push('rules');
  }

  return {
    updated, creator: registration.creator, name,
    // The version the next expected_version names: the new one when the manifest was written, the
    // one read otherwise.
    manifest_version: manifestVersion ?? manRec?.version ?? 0,
    ...(addObjectTypes ? { added, skipped } : {}), ...(memberChanges ? { member_changes: memberChanges } : {}),
    ...(agentModel ? { workflow_agent_model: agentModel } : {}),
  };
}

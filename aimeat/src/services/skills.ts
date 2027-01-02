/**
 * @file skills.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The skills registry — a dedicated system (NOT knowledge packages) that stores
 *   SKILL.md packs as memory records under scoped namespaces and resolves them for consumers.
 *   Core principle: skill (content) ≠ registry (scope) ≠ attachment (consumer).
 *
 *   Scopes (2a: node + user; 2c: workspace; app-binding reserved):
 *     - node      : `skills.{name}.*` under `system@{nodeId}` — operator-managed, node-wide library
 *     - user      : `skills.{name}.*` under the owner's GHII — personal registry; public = federated
 *     - workspace : `organism.{org}.w.{ws}.skills.{name}.*` — member-GHII-owned (organism content
 *       invariant), membership-gated via canReadWorkspace, freshest-wins across member copies;
 *       rides workspace export/import/templates automatically (export scans the ws key prefix)
 *   Storage layout per skill:
 *     - `skills.{name}.manifest`      — SkillManifestValue (frontmatter + file index, NO bodies)
 *     - `skills.{name}.files.{path}`  — one record per file (SKILL.md body, scripts/, references/, assets/)
 *   Progressive disclosure is structural: listings read manifests only; bodies load on resolve.
 *
 *   SkillRef — attachments store references, never copies:
 *     `node:{name}` | `user:{owner}/{name}`   (future: `ws:{org}/{ws}/{name}`, `@{version}` pins,
 *     federated `skill:{name}#{owner}@{node}`)
 *   Agent links live at `agents.{agentName}.skills` (owner-GHII-owned array of link entries).
 *   resolveSkillRef() is the single access-control + materialization choke point — every consumer
 *   (REST, MCP, crewaimeat connector, Claude-as-operator) goes through it.
 * @structure
 *   - SkillRef / parseSkillRef / formatSkillRef
 *   - SkillManifestValue / SkillSummary / ResolvedSkill / SkillAccessor
 *   - publishSkill / deleteSkill / listSkills / listSkillLibrary
 *   - resolveSkillRef — access-checked manifest+files materialization
 *   - agent links: skill-agent-links.ts (getAgentSkillLinks / linkSkillToAgent / unlinkSkillFromAgent / resolveAgentSkills)
 * @usage
 *   import { publishSkill, resolveSkillRef, listSkillLibrary } from '../services/skills.js';
 * @version-history
 *   2027-01-02 — listSkillLibrary takes the owner's agents from its caller (`linkAgents`) and lists no agent of the node.
 *   2027-01-02 — resolveSkillRef: a skill of the node's library that the reader may not read answers NOT_FOUND, as a
 *     missing one does (Core 2027-01 AUTHZ-16).
 *   2026-12-30 — Every stored manifest is read through readSkillManifest (skill/types.ts). A record that is no manifest
 *     is no skill to a list, a resolve or a level change, and a publish writes a whole one in its place
 *     (security review portion 98, V4-6).
 *   2026-12-29 — deleteSkill tells the owner when an agent deletes a skill it may not read (skill/reader.ts).
 *   2026-12-27 — What the skill store holds beside the memory counts the account's own quota (consumer accounts phase 6).
 *   2026-12-27 — A publish asks the holder's memory quota for what it adds and is refused with
 *     QUOTA_EXCEEDED past it (skill/room.ts); the node's own skills are not asked (security review
 *     portion 72, item 10).
 *   2026-12-26 — The versions the node keeps are outside the memory quota, and SKILL_STORE_BYTES counts
 *     them beside the memory, so the bound is the same (Jouni, 2026-12-26; security review portion 81).
 *   2026-12-26 — Security review portion 62. A change of who may read a skill reaches its version
 *     snapshots, on setSkillVisibility and on publishSkill, and a pinned version opens only to a reader
 *     its own level admits too (skill/version-levels.ts; F-07a9bb4b80, F-d4572fb810). setSkillVisibility
 *     takes the publish it was approved for (`expect`, F-775070a122). A publish with keepFiles reads the
 *     kept files again on every attempt and does not write them, so it no longer puts an older file back
 *     over a publish made at the same moment (F-977e832c7c). The memory one account's skills may fill is
 *     bounded (SKILL_STORE_BYTES, F-c4f4a32816).
 *   2026-12-25 — resolveSkillRef: a person's skill that is not shared with the reader answers NOT_FOUND,
 *     as a missing one does (consumer accounts phase 1, row 7).
 *   2026-12-03 — No cross-owner read is windowed any more. listSkillsByBinding, listSkills (workspace)
 *     and the library's workspace group read the skill manifests alone by key shape (the binding
 *     compared in SQL) instead of the first 2000 rows under `skills.` or `organism.<id>.w.`, which cut
 *     every skill whose key sorted after them: an app's bound skill went missing and its update was
 *     refused for a missing bound skill. deleteSkill (workspace) reads every copy's address, and the
 *     version lists read meta rows, not the snapshots.
 *   2026-11-21 — publishSkill answers `ownerScopeIssues` for a skill bound to an app: each paragraph
 *     that writes the app's keys with aimeat_memory_write and no owner_scope (skill/owner-scope-check.ts).
 *   2026-11-21 — publishSkill answers `toolFieldIssues` for a skill bound to an app: each field its
 *     written calls send that the app's tool manifest refuses (skill/tool-fields.ts).
 *   2026-11-20 — A binding `app:owner/name` is stored and listed with the app's file name
 *     (services/app-record/app-ref.ts); a binding written without `.html` was never listed.
 *   2026-11-14 — A node skill whose `metadata.requires_config` switch is off reads as FEATURE_OFF.
 *   2026-11-04 — No plain setMemory for a storage without setMemoryIfVersion or createMemoryIfAbsent:
 *     both are required on Storage (codebase analysis 2026-11-03, item D-e).
 *   v1.14.0 -- 2026-10-26 -- Agent Skills standard (wish-agent-skills-standardin-t-ysi-tuki-skill-rekisteriss):
 *     publishSkill stores a file that is not UTF-8 text as base64 with `encoding` on its index entry
 *     (skill-files.ts), refuses a NEW skill whose SKILL.md breaks a blocking rule of the standard
 *     (NOT_STANDARD) and names the issues on the answer otherwise, and keeps the files the publish does
 *     not name when asked (`keepFiles`). resolveSkillRef reads SKILL.md alone (`bodyOnly`) or one file
 *     (`path`, FILE_NOT_FOUND when the skill holds none of that name), the standard's progressive
 *     disclosure levels 2 and 3.
 *   v1.13.1 -- 2026-10-26 -- The agent attachment section moved to skill-agent-links.ts (pure
 *     extraction, max-file-lines); its importers import it from there.
 *   v1.13.0 -- 2026-10-22 -- deleteSkill settles a user skill's waiting publish requests `outdated`
 *     (secaudit 2026-10, apply-skill.ts:applySkillPublish:semver-restarts-on-delete-recreate).
 *   v1.12.0 -- 2026-10-20 -- The workspace readers (listSkills, listSkillLibraryPlain,
 *     resolveSkillRef) leave out a copy whose OWNER may not write that workspace's content
 *     (writtenByWsWriters in skill-records.ts), before freshest-wins. Defence in depth for secaudit
 *     2026-10: a package install wrote `organism.<id>.w.<ws>.skills.*` with a raw setMemory under
 *     the installer's identity, so an owner who is not a member of the organism planted a skill
 *     that the members' agents then loaded as instructions. The install is refused at its own check
 *     now (package-memory-component.ts), and a copy that reaches storage by any other path is no
 *     longer served. The cost is one access check per distinct copy OWNER per workspace, not per
 *     record, so a list of twenty skills from two publishers pays two.
 *   v1.11.0 -- 2026-10-20 -- A WORKSPACE SKILL IS WORKSPACE CONTENT, so publishSkill and deleteSkill
 *     ask the workspace WRITE rule (checkOrganismNamespaceAccess in write mode on the skill's
 *     manifest key) after the membership gate. Both authorized the write with mayReadWs /
 *     canReadWorkspace, which is the READ decision, so a `viewer` grant passed it: another member's
 *     agents load a workspace skill as their operating instructions, freshest-wins across owners let
 *     a viewer's copy replace the creator's, and the delete removed every member's copies (secaudit
 *     2026-10, defect 2). DECIDED with it: the delete no longer removes other owners' copies for
 *     everyone who may write. The workspace's registered creator and an organism manager remove
 *     every copy, which is what the workspace meta rule already says about who administers the
 *     workspace; a contributor removes their own copies and gets NOT_FOUND when they hold none. The
 *     session the rules decide on travels on SkillAccessor.caller (skill-types.ts), which the REST
 *     route and the MCP tool already build; a code path that hands none over is read as a scoped
 *     principal, the stricter of the two.
 *   v1.10.0 -- 2026-10-18 -- publishSkill and setSkillVisibility write the manifest on the version they
 *     read (setMemoryIfVersion / createMemoryIfAbsent) and make the write again on a fresh read when
 *     another writer came between, so two publishes at the same moment get two versions and two
 *     snapshots, and a visibility change beside a publish keeps both (atomic-write round).
 *   v1.9.0 -- 2026-10-17 -- A user skill may be read by `organism:<id>`, the active members of one
 *     organism (plan doc-mvcn6c7e4e5q, V3.9): publishSkill and setSkillVisibility take it, refused
 *     before any write unless the caller is in that organism; the read gate is mayReadSkill
 *     (skill-audience.ts), which asks services/audience.ts. The shapes and SkillAccessError moved to
 *     skill-types.ts (max-file-lines) and are re-exported here.
 *   v1.8.0 -- 2026-10-09 -- A user skill binds only to its publisher's own app (assertSkillBinding, skill-refs.ts); listSkillsByBinding leaves out a user skill whose owner does not own the bound app.
 *   v1.7.0 -- 2026-10-08 -- publishSkill records how SKILL.md was made (skill-provenance.ts) and sets
 *     the record on the SKILL.md file and the manifest; the summary names it (aiprov E12).
 *     listAcrossOwners and freshestByKey moved to skill-records.ts (max-file-lines).
 *   v1.6.0 -- 2026-10-02 -- `fromPackage` may carry the package's `author` and `originNode`.
 *   v1.5.0 -- 2026-09-30 -- `fromPackage` on the manifest and the summary: the package install that
 *     published a user skill (package-skill-component.ts). A republish without it keeps the tag.
 *   v1.4.0 -- 2026-09-29 -- TARGET-082 V4: every user and workspace record a list or a resolve returns
 *     (manifests, file bodies, version snapshots) passes the accessor's ContentReader through
 *     showSkillRecords (skill-reader.ts). A manifest the reader may not see reads as not found; a
 *     hidden file is left out of fileContents. Node skills are the node's own library and pass.
 *   v1.3.1 -- 2026-09-26 -- listSkillsByBinding takes a skill owner's account name from localAccountName (utils/gaii.ts), which keeps an identity of another node whole, so it never names the local namesake (secaudit 2026-09, F-1).
 *   v1.3.0 -- 2026-09-03 -- What the Skills page needed the registry to say (design canvas "AIMEAT
 *     Taidot-sivu"): setSkillVisibility() changes who may read a skill without a republish (no
 *     version bump, no snapshot); resolve carries `versions`, the retained snapshots a pin can
 *     name; the library carries `linkedBy` (the owner's agents holding the ref) on request and
 *     `builtin` on node skills the seeder stamped; frontmatter metadata.superseded_by is validated
 *     and mirrored to manifest.supersededBy, so a retired skill is a fact and not a sentence.
 *   v1.2.0 -- 2026-07-06 -- @{semver} ref pins (immutable per-version snapshots, newest 10 kept)
 *     + 2d app bindings (frontmatter metadata.binding -> manifest.binding, listSkillsByBinding).
 *   v1.1.0 -- 2026-07-06 -- Phase 2c: workspace scope (ws:{org}/{ws}/{name} refs, membership gate,
 *     member-GHII ownership + freshest-wins collapse, library workspace group via memberships).
 *   v1.0.0 -- 2026-07-05 -- Initial: Phase 2a registry core (node + user scopes, SkillRef resolver).
 */
import type { AimeatConfig } from '../config.js';
import type { Storage, MemoryRecord } from '../storage/interface.js';
import { validateSkillFiles, SKILL_NAME_RE } from './skill/md.js';
import { canReadWorkspace } from './place/access.js';
import { assertWsSkillWrite, mayActOnEveryWsSkillCopy, wsWriteCaller } from './skill/workspace-gate.js';
import { localAccountName } from '../utils/gaii.js';
import { showSkillRecords, unreadSkillRecords } from './skill/reader.js';
import { listAcrossOwners, listMetaAcrossOwners, manifestsAcrossOwners, freshestByKey, writtenByWsWriters } from './skill/records.js';
import { objectValue } from '../utils/stored-value.js';
import { CAS_ATTEMPTS, updateMemoryRecord } from './record-cas.js';
import { skillProvenanceId, type SkillPublishProvenance } from './skill/provenance.js';
import { settleRequestsForRemovedTarget } from './publish-requests/store.js';
import { mayReadSkill, publisherMayName, skillVisibilityOf, storedSkillVisibility, type SkillVisibility } from './skill/audience.js';
import { getAgentSkillLinks } from './skill/agent-link-records.js';
import { storedSkillFile, type SkillFileEntry } from './skill/files.js';
import { memoryQuotaBytes, takeSkillRoom } from './skill/room.js';
import type { RoomWriter } from './quota/room.js';
import { checkMemoryQuotaAlarmFromTotals } from './quota/alarm.js';
import { mayReadVersion, retainedVersions, settleSkillLevels, versionsFor, versionTags } from './skill/version-levels.js';

// The addresses (ref grammar, scope owner, key conventions) live in skill-refs.ts since 2026-09-03.
import {
  parseSkillRef, formatSkillRef, scopeOwnerGhii,
  manifestKey, filePrefix, fileKey, VERSION_SNAPSHOTS_KEPT, versionPrefix, versionKey,
  wsVersionPrefix, wsVersionKey, assertSkillBinding, bindingOwner, wsManifestKey, wsFilePrefix, wsFileKey,
  MANIFEST_KEY_RE, WS_MANIFEST_KEY_RE, type SkillScope, type SkillRef,
} from './skill/refs.js';
export { parseSkillRef, formatSkillRef, scopeOwnerGhii, readNodeSkillBody, type SkillScope, type SkillRef } from './skill/refs.js';

// The stored and returned shapes and SkillAccessError live in skill-types.ts (max-file-lines).
import { resolveBindingRef } from './app-record/app-ref.js';
import { skillToolFieldIssues } from './skill/tool-fields.js';
import { skillOwnerScopeIssues } from './skill/owner-scope-check.js';
import {
  readSkillManifest, readSkillManifests, skillFeatureOff, type SkillVersionSnapshot, type SkillPackageTag, type SkillManifestValue, type SkillSummary,
  type SkillVersionEntry, type ResolvedSkill, type SkillAccessor,
} from './skill/types.js';
import { SkillAccessError, SkillValidationError } from './skill-record/errors.js';
export { SkillAccessError } from './skill-record/errors.js';
export type { SkillPackageTag, SkillManifestValue, SkillSummary, ResolvedSkill, SkillAccessor } from './skill/types.js';

/**
 * What one account's memory may hold beside its memory quota before a publish is refused. A skill's files
 * are in the quota (skill/room.ts), but the versions the node keeps never count in it
 * (storage/memory-totals.ts SKILL_VERSION_KEYS): they make one skill eleven copies of itself. This bound
 * counts both the memory and the versions, and only stops an account from filling the node's disk.
 */
export const SKILL_STORE_BYTES = 1024 * 1024 * 1024;

/** Refuse a publish that would take the account past SKILL_STORE_BYTES, before its first write. */
async function assertSkillRoom(storage: Storage, config: AimeatConfig, holder: string, files: Iterable<string | Buffer>): Promise<void> {
  let adds = 0;
  for (const f of files) adds += 2 * (typeof f === 'string' ? Buffer.byteLength(f, 'utf8') : f.length);   // the file and its version copy
  const limit = SKILL_STORE_BYTES + await memoryQuotaBytes({ storage, config }, holder);
  const bytes = (await storage.getMemoryTotals(holder)).bytes + await storage.skillVersionBytes(holder);
  if (bytes + adds > limit) {
    throw new SkillValidationError('STORE_FULL',
      `This account's skills and memory hold ${Math.round(bytes / 1048576)} MB, and at most ${Math.round(limit / 1048576)} MB fit. Nothing was published. Delete skills that are not used, then publish again.`);
  }
}

// ── Internals ──

/** The summary of a manifest record, its value already read (readSkillManifest) or just written. */
function toSummary(record: MemoryRecord, scope: SkillScope, owner: string | null, org?: string, ws?: string): SkillSummary {
  const v = record.value as SkillManifestValue;
  const summary: SkillSummary = {
    ref: formatSkillRef({ scope, owner: owner ?? undefined, org, ws, name: v.name }),
    scope,
    owner,
    name: v.name,
    description: v.description,
    version: v.version,
    visibility: skillVisibilityOf(record) as SkillSummary['visibility'],
    files: v.files ?? [],
    updatedAt: v.updatedAt ?? record.updatedAt,
  };
  if (org) { summary.org = org; summary.ws = ws; }
  if (v.license) summary.license = v.license;
  if (v.compatibility) summary.compatibility = v.compatibility;
  if (v.metadata) summary.metadata = v.metadata;
  if (v.binding) summary.binding = v.binding;
  if (v.supersededBy) summary.supersededBy = v.supersededBy;
  if (v.fromPackage) summary.fromPackage = v.fromPackage;
  if (record.aiProvenanceId) summary.aiProvenanceId = record.aiProvenanceId;
  return summary;
}

/** One account's manifest record with its value as read; null when there is none or it is no manifest. */
async function storedManifest(storage: Storage, ownerGaii: string, key: string): Promise<MemoryRecord | null> {
  const record = await storage.getMemory(ownerGaii, key);
  return record ? readSkillManifests([record])[0] ?? null : null;
}

/** Fill sub/gaii defaults so owner-only accessors work with the workspace gate. */
function fullAccessor(config: AimeatConfig, accessor: SkillAccessor): Required<Pick<SkillAccessor, 'sub' | 'gaii'>> & SkillAccessor {
  const owner = accessor.ownerName ?? '';
  return {
    ...accessor,
    sub: accessor.sub ?? owner,
    gaii: accessor.gaii ?? `${owner}@${config.nodeId}`,
  };
}

/** Workspace read gate (membership + manifest read) for an accessor. */
async function mayReadWs(
  storage: Storage, config: AimeatConfig, org: string, ws: string, accessor: SkillAccessor,
): Promise<boolean> {
  if (!accessor.ownerName) return false;
  const organism = await storage.getOrganism(org);
  if (!organism) return false;
  const a = fullAccessor(config, accessor);
  return canReadWorkspace(storage, config, organism, a.sub, a.ownerName ?? undefined, a.gaii, ws);
}

// The WRITE rule for a workspace skill is services/skill/workspace-gate.ts: reading a workspace is
// not writing it, and a workspace skill is workspace content (secaudit 2026-10, defect 2).

// The visibility gate shared by resolve and list is mayReadSkill (skill-audience.ts), with the
// organisation level; it was mayRead here until 2026-10-17.

// ── Publish / delete ──

export interface PublishSkillOpts {
  scope: SkillScope;
  /** Bare owner name — required for user + workspace scope (the publishing member). */
  owner?: string;
  /** GAII/GHII performing the publish (recorded on the manifest). */
  publisher: string;
  /** Relative path -> content. Must contain SKILL.md; layout validated against the contract. */
  files: Map<string, string | Buffer>;
  /** Registry visibility. Defaults: node -> 'members', user -> 'owner', workspace -> 'workspace'.
   *  `organism:<id>` is a user skill's only, and the publisher must be in that organism. */
  visibility?: SkillVisibility;
  /** When the files came from a wrapping directory (ZIP), its name — the frontmatter name must match. */
  expectedName?: string;
  /** Workspace scope only: target organism + workspace, and the accessor for the membership gate. */
  organismId?: string;
  workspaceId?: string;
  accessor?: SkillAccessor;
  /** User scope: the package install publishing this skill. Absent keeps the tag the skill had. */
  fromPackage?: SkillPackageTag;
  /** Who writes SKILL.md and what they declared (skill-provenance.ts). Absent records nothing. */
  provenance?: SkillPublishProvenance;
  /** Keep every file the skill already holds that `files` does not name, instead of removing it:
   *  an editor that changes SKILL.md alone republishes without dropping references/ or assets/. */
  keepFiles?: boolean;
  /**
   * What a rule of the Agent Skills standard that SKILL.md breaks does (skill-md.ts issues). Default
   * 'enforce-new': a skill new to its registry is refused with NOT_STANDARD for a blocking issue, and a
   * skill already there publishes with the issues named in `standardIssues`. 'warn' never refuses: a
   * package install carries a skill its author published under the older rules.
   */
  standard?: 'enforce-new' | 'warn';
  /** The session that publishes, for what may leave the bin to make room (services/quota/room.ts mayEndBinned). */
  writer?: RoomWriter;
}

/** Publish a skill, or a new version of one. The room it took in the holder's quota is given back at the end. */
export async function publishSkill(storage: Storage, config: AimeatConfig, opts: PublishSkillOpts): Promise<SkillSummary> {
  const room: { release?: () => Promise<void> } = {};
  try { return await publishHolding(storage, config, opts, room); } finally { await room.release?.(); }
}

async function publishHolding(
  storage: Storage, config: AimeatConfig, opts: PublishSkillOpts, room: { release?: () => Promise<void> },
): Promise<SkillSummary> {
  if (opts.scope !== 'node' && !opts.owner) {
    throw new SkillValidationError('BAD_FIELD', 'A user/workspace-scope publish requires the owner name');
  }
  const { parsed } = validateSkillFiles(opts.files, opts.expectedName);
  const name = parsed.frontmatter.name;
  const now = new Date().toISOString();

  // 2d: an app binding travels in the frontmatter (metadata.binding) so it survives
  // export/clone; validated here (shape, and a user skill names its publisher's own app)
  // and copied to the manifest top level for filtering.
  const binding = parsed.frontmatter.metadata?.binding;
  assertSkillBinding(binding, opts.scope, opts.owner);
  // `app:alice/notes` names `app:alice/notes.html` (services/app-record/app-ref.ts): the manifest keeps the
  // app's file name, the form every reader builds the binding in.
  const storedBinding = typeof binding === 'string' ? await resolveBindingRef(storage, binding) : undefined;

  // A retired skill names its successor the same way: in its own frontmatter, so the fact travels
  // with the file. A ref or a bare name; nothing else, since a reader will paste it into a load.
  const supersededBy = parsed.frontmatter.metadata?.superseded_by;
  if (supersededBy !== undefined && (typeof supersededBy !== 'string' || !(parseSkillRef(supersededBy) || SKILL_NAME_RE.test(supersededBy)))) {
    throw new SkillValidationError('BAD_FIELD',
      'metadata.superseded_by must be a skill ref (node:{name}, user:{owner}/{name}, ws:{org}/{ws}/{name}) or a bare skill name');
  }

  const isWs = opts.scope === 'workspace';
  let org = '', ws = '';
  if (isWs) {
    if (!opts.organismId || !opts.workspaceId) {
      throw new SkillValidationError('BAD_FIELD', 'A workspace-scope publish requires organismId and workspaceId');
    }
    org = opts.organismId; ws = opts.workspaceId;
    const accessor = opts.accessor ?? { ownerName: opts.owner ?? null };
    const gate = await mayReadWs(storage, config, org, ws, accessor);
    if (!gate) throw new SkillAccessError('FORBIDDEN', `Not a member of workspace ${org}/${ws}`);
    // mayReadWs is the READ decision, which a viewer grant passes. Writing the skill asks the
    // workspace WRITE rule as well, before the first record is written.
    await assertWsSkillWrite(storage, config, org, ws, name, accessor);
  }
  // An organisation level names an organism the publisher is in; refused before the first write.
  await assertSkillVisibility(storage, opts.scope, opts.visibility, opts.accessor ?? { ownerName: opts.owner ?? null, sub: opts.publisher });

  // Workspace records are keyed under the workspace prefix but OWNED by the publishing
  // member's GHII; multi-member republish forks collapse on read via freshest-wins.
  const ownerGaii = scopeOwnerGhii(config, isWs ? 'user' : opts.scope, opts.owner);
  const mKey = isWs ? wsManifestKey(org, ws, name) : manifestKey(name);
  const fKey = (path: string) => isWs ? wsFileKey(org, ws, name, path) : fileKey(name, path);

  // The skill as the registry holds it now: the caller's own copy, or a workspace's freshest copy
  // among those its writers made, as a reader of the workspace sees it.
  const asRead = async (): Promise<MemoryRecord | null | undefined> => isWs
    ? freshestByKey(await writtenByWsWriters({ storage, config }, org, ws, readSkillManifests(await listAcrossOwners(storage, mKey)))).get(mKey)
    : storedManifest(storage, ownerGaii, mKey);
  const prior = await asRead();
  // The Agent Skills standard's stricter rules refuse a NEW skill, before anything is written; a
  // skill already in the registry was published under the older rules and keeps working.
  const blocking = parsed.issues.filter(i => i.blocking);
  if (blocking.length > 0 && !prior && opts.standard !== 'warn') {
    throw new SkillValidationError('NOT_STANDARD',
      `The skill does not follow the Agent Skills standard (agentskills.io/specification): ${blocking.map(i => i.message).join(' ')}`);
  }
  const files = opts.files;
  // The node's own skills are the operator's and have no quota; a person's count in theirs (skill/room.ts).
  if (opts.scope !== 'node') {
    await assertSkillRoom(storage, config, ownerGaii, files.values());
    room.release = await takeSkillRoom({ storage, config }, ownerGaii, {
      files, prior, mKey, fKey, fPrefix: isWs ? wsFilePrefix(org, ws, name) : filePrefix(name), keepFiles: opts.keepFiles === true,
    }, opts.writer ?? null);
  }

  const workspaceRef = isWs ? `${org}/${ws}` : undefined;
  // How SKILL.md was made, decided before the first write so a refused declaration stores nothing.
  // Once per visibility, so a write made again below does not record it twice.
  const provenanceIds = new Map<string, Promise<string | undefined>>();
  const provenanceFor = (visibility: MemoryRecord['visibility']) => {
    if (!provenanceIds.has(visibility)) provenanceIds.set(visibility, skillProvenanceId(storage, config, opts.provenance, String(files.get('SKILL.md') ?? ''), visibility));
    return provenanceIds.get(visibility)!;
  };

  // The manifest is written on the version of the own record read at the start of the write. When
  // another publish or a visibility change wrote it meanwhile, the whole write is made again on a
  // fresh read, so two publishes at the same moment get two versions and two snapshots.
  const writeOnce = async () => {
    // For versioning look at the freshest existing manifest across owners (workspace) or own (node/user).
    const own = await storage.getMemory(ownerGaii, mKey);
    let existing = own;
    if (isWs) {
      const all = readSkillManifests(await listAcrossOwners(storage, mKey));
      const freshest = freshestByKey(all).get(mKey);
      if (freshest && (!existing || !readSkillManifest(existing) || String(freshest.updatedAt) > String(existing.updatedAt))) existing = freshest;
    }
    const existingValue = existing ? readSkillManifest(existing) : null;
    const version = existingValue?.version ? bumpPatch(existingValue.version) : '1.0.0';
    const chosen = opts.visibility ?? (existing ? skillVisibilityOf(existing) as SkillVisibility : undefined) ?? (opts.scope === 'node' ? 'members' : 'owner');
    const stored = storedSkillVisibility(chosen);
    const visibility: MemoryRecord['visibility'] = isWs ? 'workspace' : stored.record;
    const aiProvenanceId = await provenanceFor(visibility);

    // Write file records (mirroring the manifest's visibility), then remove stale ones (own copies).
    // A file that is not UTF-8 text is stored as base64 and its index entry says so (skill-files.ts).
    const fileIndex: SkillFileEntry[] = [];
    const fileTexts: Record<string, string> = {};
    // keepFiles: the files the skill holds that this publish does not name stay as they are. They are
    // taken from the skill as it is at this attempt, and a file of the publisher's own copy is not
    // written, so a publish that changed it meanwhile keeps its change.
    const kept: Array<{ entry: SkillFileEntry; record: MemoryRecord }> = [];
    const source = opts.keepFiles ? await asRead() : null;
    for (const entry of (source?.value as SkillManifestValue | undefined)?.files ?? []) {
      const record = files.has(entry.path) ? null : await storage.getMemory(source!.ownerGaii, fKey(entry.path));
      if (record) kept.push({ entry, record });
    }
    for (const [path, content] of files) {
      const { value: text, size, encoding } = storedSkillFile(content);
      fileTexts[path] = text;
      fileIndex.push({ path, size, ...(encoding ? { encoding } : {}) });
      const prior = await storage.getMemory(ownerGaii, fKey(path));
      await storage.setMemory({
        key: fKey(path),
        ownerGaii,
        value: text,
        visibility,
        ...(workspaceRef ? { workspaceRef } : {}),
        tags: ['skill-file'],
        ttlHours: null,
        version: (prior?.version ?? 0) + 1,
        createdAt: prior?.createdAt ?? now,
        updatedAt: now,
        ...(path === 'SKILL.md' && aiProvenanceId ? { aiProvenanceId } : {}),
      });
    }
    for (const { entry, record } of kept) {
      fileTexts[entry.path] = String(record.value);
      fileIndex.push(entry);
      // Another member's copy of a workspace skill becomes the publisher's own.
      if (record.ownerGaii !== ownerGaii) {
        await updateMemoryRecord(storage, ownerGaii, record.key, () => ({ value: record.value, visibility, tags: ['skill-file'], ttlHours: null, ...(workspaceRef ? { workspaceRef } : {}) }));
      }
    }
    const indexed = new Set(fileIndex.map(f => f.path));
    const stale = (existingValue?.files ?? []).filter(f => !indexed.has(f.path));
    for (const f of stale) {
      await storage.deleteMemory(ownerGaii, fKey(f.path));
    }

    const manifest: SkillManifestValue = {
      type: 'skill',
      name,
      description: parsed.frontmatter.description,
      version,
      files: fileIndex,
      publishedBy: opts.publisher,
      createdAt: existingValue?.createdAt ?? now,
      updatedAt: now,
    };
    if (parsed.frontmatter.license) manifest.license = parsed.frontmatter.license;
    if (parsed.frontmatter.compatibility) manifest.compatibility = parsed.frontmatter.compatibility;
    if (parsed.frontmatter.metadata) manifest.metadata = parsed.frontmatter.metadata;
    if (storedBinding !== undefined) manifest.binding = storedBinding;
    if (typeof supersededBy === 'string') manifest.supersededBy = supersededBy;
    // The owner editing a package's skill keeps it the package's: the update sees the edit, the uninstall removes it.
    const fromPackage = opts.fromPackage ?? (opts.scope === 'user' ? existingValue?.fromPackage : undefined);
    if (fromPackage) manifest.fromPackage = fromPackage;
    if (!isWs && stored.audience) manifest.audience = stored.audience;

    const next: MemoryRecord = {
      key: mKey,
      ownerGaii,
      value: manifest,
      visibility,
      ...(workspaceRef ? { workspaceRef } : {}),
      tags: ['skill', `scope:${opts.scope}`],
      ttlHours: null,
      version: (own?.version ?? 0) + 1,
      createdAt: own?.createdAt ?? now,
      updatedAt: now,
      ...(aiProvenanceId ? { aiProvenanceId } : {}),
    };
    const record = own
      ? await storage.setMemoryIfVersion(next, own.version)
      : await storage.createMemoryIfAbsent(next);
    return record ? { record, manifest, version, visibility, fileTexts, replaced: own } : null;
  };
  let written: Awaited<ReturnType<typeof writeOnce>> = null;
  for (let attempt = 0; attempt < CAS_ATTEMPTS && !written; attempt++) written = await writeOnce();
  if (!written) throw new Error(`skill ${name} changed under every one of ${CAS_ATTEMPTS} attempts; try again`);
  const { record, manifest, version, visibility, fileTexts, replaced } = written;
  if (opts.scope !== 'node') void checkMemoryQuotaAlarmFromTotals(config, storage, [ownerGaii]);

  // Version snapshot for `@{semver}` pins: an immutable {manifest, files} copy per publish,
  // pruned to the newest VERSION_SNAPSHOTS_KEPT (own copies only).
  const vKey = isWs ? wsVersionKey(org, ws, name, version) : versionKey(name, version);
  const snapshot: SkillVersionSnapshot = { manifest, files: fileTexts };
  await storage.setMemory({
    key: vKey,
    ownerGaii,
    value: snapshot,
    visibility,
    ...(workspaceRef ? { workspaceRef } : {}),
    tags: isWs ? ['skill-version'] : versionTags(skillVisibilityOf(record)),
    ttlHours: null,
    version: 1,
    createdAt: now,
    updatedAt: now,
  });
  const vPrefix = isWs ? wsVersionPrefix(org, ws, name) : versionPrefix(name);
  const snapshots = await storage.listMemory(ownerGaii, { prefix: vPrefix });
  if (snapshots.length > VERSION_SNAPSHOTS_KEPT) {
    const bySemver = (k: string) => k.slice(vPrefix.length).split('.').map(Number);
    const sorted = snapshots.sort((a, b) => {
      const [a1, a2, a3] = bySemver(a.key); const [b1, b2, b3] = bySemver(b.key);
      return (a1 - b1) || (a2 - b2) || (a3 - b3);
    });
    for (const old of sorted.slice(0, sorted.length - VERSION_SNAPSHOTS_KEPT)) {
      await storage.deleteMemory(ownerGaii, old.key);
    }
  }

  const summary = toSummary(record, opts.scope, opts.scope === 'user' ? opts.owner! : null, isWs ? org : undefined, isWs ? ws : undefined);
  if (!isWs) {
    // The kept files and the older versions follow a level this publish changed, and a level change made
    // meanwhile reaches the copy written above. The version this one replaced was read at the level the skill had.
    const was = replaced ? { version: readSkillManifest(replaced)?.version ?? '', level: skillVisibilityOf(replaced) } : undefined;
    const versions = await settleSkillLevels(storage, ownerGaii, name, was);
    if (was && was.level !== summary.visibility) summary.versions = versions;
  }
  if (parsed.issues.length > 0) summary.standardIssues = parsed.issues.map(({ code, field, message }) => ({ code, field, message }));
  // A skill bound to an app: the calls it writes, held to the app's tool manifest (skill/tool-fields.ts).
  const toolFieldIssues = await skillToolFieldIssues(storage, config, storedBinding, fileTexts, ownerGaii);
  if (toolFieldIssues.length > 0) summary.toolFieldIssues = toolFieldIssues;
  // ...and the app's keys it writes with aimeat_memory_write, held to owner_scope (skill/owner-scope-check.ts).
  const ownerScopeIssues = await skillOwnerScopeIssues(storage, config, storedBinding, fileTexts);
  if (ownerScopeIssues.length > 0) summary.ownerScopeIssues = ownerScopeIssues;
  return summary;
}

function bumpPatch(version: string): string {
  const m = version.match(/^(\d+)\.(\d+)\.(\d+)$/);
  if (!m) return '1.0.0';
  return `${m[1]}.${m[2]}.${Number(m[3]) + 1}`;
}

export interface DeleteSkillOpts {
  /** Bare owner name — user scope. */
  owner?: string;
  /** Workspace scope target. */
  org?: string;
  ws?: string;
  /** Who asks: the membership gate of a workspace skill, and the owner's notice when an agent deletes a
   *  skill it may not read (skill/reader.ts unreadSkillRecords). The node's own deletes give none. */
  accessor?: SkillAccessor;
}

/** Delete a skill (manifest + all file records). Caller enforces node/user authorization;
 *  workspace scope is membership- and write-gated here. The workspace's creator and an organism
 *  manager remove EVERY member's copies; a contributor removes their own. */
export async function deleteSkill(
  storage: Storage, config: AimeatConfig, scope: SkillScope, name: string, opts: DeleteSkillOpts = {},
): Promise<boolean> {
  if (scope === 'workspace') {
    if (!opts.org || !opts.ws) return false;
    const accessor = opts.accessor ?? { ownerName: opts.owner ?? null };
    const gate = await mayReadWs(storage, config, opts.org, opts.ws, accessor);
    if (!gate) throw new SkillAccessError('FORBIDDEN', `Not a member of workspace ${opts.org}/${opts.ws}`);
    // As on publish: reading the workspace is not writing it.
    await assertWsSkillWrite(storage, config, opts.org, opts.ws, name, accessor);
    const everyCopy = await mayActOnEveryWsSkillCopy(storage, config, opts.org, opts.ws, accessor);
    const mine = wsWriteCaller(config, accessor).owner;
    // Every copy's address, without the values: the manifest, each file and each version snapshot.
    const records = [
      ...await storage.listMemoryKeysByPrefix(wsManifestKey(opts.org, opts.ws, name)),
      ...await storage.listMemoryKeysByPrefix(wsFilePrefix(opts.org, opts.ws, name)),
      ...await storage.listMemoryKeysByPrefix(wsVersionPrefix(opts.org, opts.ws, name)),
    ].filter(r => everyCopy || localAccountName(r.ownerGaii) === mine);
    if (records.length === 0) return false;
    const unread = await unreadSkillRecords({ storage, config }, opts.accessor, wsManifestKey(opts.org, opts.ws, name), records);
    const removed: typeof records = [];
    for (const r of records) if (await storage.deleteMemory(r.ownerGaii, r.key)) removed.push(r);
    await unread.tell(removed);
    return true;
  }
  const ownerGaii = scopeOwnerGhii(config, scope, opts.owner);
  const existing = await storage.getMemory(ownerGaii, manifestKey(name));
  if (!existing) return false;
  const files = await storage.listMemory(ownerGaii, { prefix: filePrefix(name) });
  const snapshots = await storage.listMemory(ownerGaii, { prefix: versionPrefix(name) });
  // The manifest goes last, so a delete that stops half way still finds the skill the next time.
  const records = [...files, ...snapshots, existing];
  const unread = await unreadSkillRecords({ storage, config }, scope === 'user' ? opts.accessor : undefined, manifestKey(name), records);
  const removed: typeof records = [];
  for (const r of records) if (await storage.deleteMemory(ownerGaii, r.key)) removed.push(r);
  await unread.tell(removed);
  // A request waiting to make it public names content that is gone; one created again starts at 1.0.0.
  if (scope === 'user' && opts.owner) await settleRequestsForRemovedTarget({ storage, config }, ownerGaii, 'skill', { owner: opts.owner, name }, `the skill ${name}`);
  return true;
}

// ── List / resolve ──

/** List one scope's skills (manifests only — never loads bodies). Applies the read gate. */
export async function listSkills(
  storage: Storage, config: AimeatConfig, scope: SkillScope, accessor: SkillAccessor, owner?: string,
  wsTarget?: { org: string; ws: string },
): Promise<SkillSummary[]> {
  if (scope === 'workspace') {
    if (!wsTarget) return [];
    const gate = await mayReadWs(storage, config, wsTarget.org, wsTarget.ws, accessor);
    if (!gate) return [];
    const prefix = `organism.${wsTarget.org}.w.${wsTarget.ws}.skills.`;
    // A copy whose owner may not write this workspace's content is not one of its skills.
    const records = await writtenByWsWriters({ storage, config }, wsTarget.org, wsTarget.ws,
      await manifestsAcrossOwners(storage, prefix, WS_MANIFEST_KEY_RE));
    // The check runs after freshest-wins, so a hidden newest copy never lets an older one through.
    return (await showSkillRecords({ storage, config }, accessor, [...freshestByKey(records).values()]))
      .map(r => toSummary(r, 'workspace', null, wsTarget.org, wsTarget.ws));
  }
  const skillOwner = scope === 'user' ? (owner ?? accessor.ownerName ?? undefined) : undefined;
  if (scope === 'user' && !skillOwner) return [];
  const ownerGaii = scopeOwnerGhii(config, scope, skillOwner);
  const manifests = readSkillManifests((await storage.listMemory(ownerGaii, { prefix: 'skills.', tags: ['skill'] })).filter(r => MANIFEST_KEY_RE.test(r.key)));
  const readable = await Promise.all(manifests.map(r => mayReadSkill(storage, r, scope, skillOwner ?? null, accessor)));
  const summaries = (await showSkillRecords({ storage, config }, accessor, manifests.filter((_, i) => readable[i])))
    .map(r => toSummary(r, scope, skillOwner ?? null));
  if (scope === 'node' && summaries.length > 0) {
    // The seeder leaves a stamp beside every skill it wrote; a stamped skill came with the build.
    const stamps = await storage.listMemory(ownerGaii, { prefix: 'skills.', tags: ['skill-seed'] });
    const seeded = new Set(stamps.map(s => s.key.replace(/^skills\.([a-z0-9-]+)\.seeded-from-repo$/, '$1')));
    for (const s of summaries) if (seeded.has(s.name)) s.builtin = true;
  }
  return summaries;
}

/**
 * 2d: skills bound to one app (`app:{owner}/{filename}`), across node + user scopes and
 * all publishers — gated per record by the normal scope read rules. Used by the app-detail
 * surface (GET /v1/apps/:owner/:filename/skills) and aimeat_skill_list?binding=.
 */
export async function listSkillsByBinding(
  storage: Storage, config: AimeatConfig, asked: string, accessor: SkillAccessor,
): Promise<SkillSummary[]> {
  // `app:alice/notes` reads the skills bound to `app:alice/notes.html` (services/app-record/app-ref.ts).
  const binding = await resolveBindingRef(storage, asked);
  const systemGhii = scopeOwnerGhii(config, 'node');
  // The manifests that carry this binding, every owner's, compared in SQL: no file or version row
  // and no other app's skill is loaded.
  const records = await manifestsAcrossOwners(storage, 'skills.', MANIFEST_KEY_RE, { binding });
  const ownerOf = (r: MemoryRecord) => (r.ownerGaii === systemGhii ? null : localAccountName(r.ownerGaii));
  // A user skill counts only when its owner owns the app; one bound to another account's app
  // before publish refused it (2026-10-09) stays in its owner's registry and is not listed here.
  const own = records.filter(r => r.ownerGaii === systemGhii || ownerOf(r) === bindingOwner(binding));
  const readable = await Promise.all(own.map(r => mayReadSkill(storage, r, r.ownerGaii === systemGhii ? 'node' : 'user', ownerOf(r), accessor)));
  const gated = own.filter((_, i) => readable[i]);
  return (await showSkillRecords({ storage, config }, accessor, gated))
    .map(r => toSummary(r, r.ownerGaii === systemGhii ? 'node' : 'user', ownerOf(r)));
}

/**
 * The skill library — everything this accessor can load right now, grouped by scope:
 * the node-wide library, the owner's personal registry, and the skills of every
 * organism workspace the accessor's owner is an active member of. This is how an
 * agent knows which scopes it is working with and what is available to load.
 * `linkAgents`, the accessor's own agents, adds to each skill which of them hold a ref to it.
 */
export async function listSkillLibrary(
  storage: Storage, config: AimeatConfig, accessor: SkillAccessor,
  opts: { linkAgents?: ReadonlyArray<{ name: string }> } = {},
): Promise<{ node: SkillSummary[]; user: SkillSummary[]; workspace: SkillSummary[] }> {
  const library = await listSkillLibraryPlain(storage, config, accessor);
  if (opts.linkAgents && accessor.ownerName) {
    // Which of the owner's agents hold a ref to each skill. One keyed read per agent; a pinned
    // ref (`…@1.0.2`) counts for the skill it pins and keeps its pin in the answer.
    const byRef = new Map<string, SkillSummary>();
    for (const s of [...library.node, ...library.user, ...library.workspace]) byRef.set(s.ref, s);
    for (const agent of opts.linkAgents) {
      const links = await getAgentSkillLinks(storage, config, accessor.ownerName, agent.name);
      for (const link of links) {
        const skill = byRef.get(link.ref.replace(/@\d+\.\d+\.\d+$/, ''));
        if (!skill) continue;
        (skill.linkedBy ??= []).push({ agent: agent.name, ref: link.ref });
      }
    }
  }
  return library;
}

async function listSkillLibraryPlain(
  storage: Storage, config: AimeatConfig, accessor: SkillAccessor,
): Promise<{ node: SkillSummary[]; user: SkillSummary[]; workspace: SkillSummary[] }> {
  const node = await listSkills(storage, config, 'node', accessor);
  const user = accessor.ownerName
    ? await listSkills(storage, config, 'user', accessor, accessor.ownerName)
    : [];
  const workspace: SkillSummary[] = [];
  if (accessor.ownerName) {
    const memberships = (await storage.listMembershipsByGhii(accessor.ownerName)).filter(m => m.status === 'active');
    for (const m of memberships) {
      // One read per organism of its workspaces' skill manifests alone; they carry org+ws in their key.
      const records = await manifestsAcrossOwners(storage, `organism.${m.organismId}.w.`, WS_MANIFEST_KEY_RE, { infix: '.skills.' });
      const byWs = new Map<string, MemoryRecord[]>();
      for (const r of records) {
        const km = r.key.match(WS_MANIFEST_KEY_RE)!;
        const wsId = km[2];
        (byWs.get(wsId) ?? byWs.set(wsId, []).get(wsId)!).push(r);
      }
      for (const [wsId, wsRecords] of byWs) {
        const gate = await mayReadWs(storage, config, m.organismId, wsId, accessor);
        if (!gate) continue;
        // A copy whose owner may not write this workspace's content is not one of its skills.
        const written = await writtenByWsWriters({ storage, config }, m.organismId, wsId, wsRecords);
        for (const r of await showSkillRecords({ storage, config }, accessor, [...freshestByKey(written).values()])) {
          workspace.push(toSummary(r, 'workspace', null, m.organismId, wsId));
        }
      }
    }
  }
  return { node, user, workspace };
}

/**
 * Which files a resolve reads, the Agent Skills standard's three levels: none (`manifestOnly`, the
 * name, description and file index), SKILL.md alone (`bodyOnly`, the instructions), or one file
 * (`path`, a resource loaded when the instructions call for it). Without any of them, every file.
 * A `path` the skill does not hold is FILE_NOT_FOUND, so a caller trying refs in turn stops there.
 */
export interface ResolveSkillOpts { manifestOnly?: boolean; bodyOnly?: boolean; path?: string }

function filesToRead(files: SkillFileEntry[], opts: ResolveSkillOpts, refStr: string): SkillFileEntry[] {
  if (opts.manifestOnly) return [];
  if (opts.path !== undefined) {
    const one = files.find(f => f.path === opts.path);
    if (!one) throw new SkillAccessError('FILE_NOT_FOUND', `The skill ${refStr} has no file "${opts.path}"; the files of its manifest are the paths it holds.`);
    return [one];
  }
  return opts.bodyOnly ? files.filter(f => f.path === 'SKILL.md') : files;
}

/**
 * THE choke point: resolve a SkillRef to its manifest plus the file bodies `opts` asks for
 * (filesToRead), enforcing scope access rules. Throws SkillAccessError (BAD_REF / NOT_FOUND /
 * FILE_NOT_FOUND / FORBIDDEN).
 */
export async function resolveSkillRef(
  storage: Storage, config: AimeatConfig, refStr: string, accessor: SkillAccessor,
  opts: ResolveSkillOpts = {},
): Promise<ResolvedSkill> {
  const ref = parseSkillRef(refStr);
  if (!ref) throw new SkillAccessError('BAD_REF', `Not a valid skill ref: ${refStr} (expected node:{name}, user:{owner}/{name}, or ws:{org}/{ws}/{name})`);

  if (ref.scope === 'workspace') {
    const { org, ws, name } = ref as Required<Pick<SkillRef, 'org' | 'ws' | 'name'>> & SkillRef;
    if (!await mayReadWs(storage, config, org!, ws!, accessor)) {
      throw new SkillAccessError('FORBIDDEN', `Not allowed to read skill: ${refStr}`);
    }
    // A copy whose owner may not write this workspace's content is not one of its skills.
    const copies = await writtenByWsWriters({ storage, config }, org!, ws!,
      readSkillManifests(await listAcrossOwners(storage, wsManifestKey(org!, ws!, name))));
    const freshest = freshestByKey(copies).get(wsManifestKey(org!, ws!, name));
    const [record] = freshest ? await showSkillRecords({ storage, config }, accessor, [freshest]) : [];
    if (!record) throw new SkillAccessError('NOT_FOUND', `Skill not found: ${refStr}`);
    if (ref.version && ref.version !== (record.value as SkillManifestValue).version) {
      return resolvePinned(storage, config, accessor, record, wsVersionKey(org!, ws!, name, ref.version), ref, opts);
    }
    const summary = toSummary(record, 'workspace', null, org, ws);
    // Read the file records published alongside THIS manifest copy (same owner).
    const fileContents = await readFileBodies(storage, config, accessor,
      record.ownerGaii, filesToRead(summary.files, opts, refStr).map(f => [f.path, wsFileKey(org!, ws!, name, f.path)]));
    const versions = wsVersions(await writtenByWsWriters({ storage, config }, org!, ws!,
      await listMetaAcrossOwners(storage, wsVersionPrefix(org!, ws!, name))), wsVersionPrefix(org!, ws!, name));
    return { ...summary, fileContents, versions };
  }

  const skillOwner = ref.scope === 'user' ? ref.owner! : null;
  const ownerGaii = scopeOwnerGhii(config, ref.scope, ref.owner);
  const stored = await storedManifest(storage, ownerGaii, manifestKey(ref.name));
  // One sentence for a missing skill and for one this reader may not read, so it tells neither apart. A
  // caller with no account reads that signing in may help, which is true of every name they can ask.
  const missing = () => new SkillAccessError('NOT_FOUND', `Skill not found: ${refStr}`
    + (accessor.ownerName ? '' : '. You are not signed in, and some skills open only to signed-in people and their agents.'));
  if (!stored) throw missing();
  if (!(await mayReadSkill(storage, stored, ref.scope, skillOwner, accessor))) {
    // A skill that is not shared with this reader reads as a missing one: the owner and their agents
    // always pass the check above, so nobody with a relation to it stands here. A skill of the node's
    // library answers the same way (Core 2027-01 AUTHZ-16).
    throw missing();
  }
  // A manifest this reader may not see reads as absent, as a missing one does.
  const [record] = await showSkillRecords({ storage, config }, accessor, [stored]);
  if (!record) throw missing();
  if (ref.version && ref.version !== (record.value as SkillManifestValue).version) {
    return resolvePinned(storage, config, accessor, record, versionKey(ref.name, ref.version), ref, opts);
  }

  const summary = toSummary(record, ref.scope, skillOwner);
  if (ref.scope === 'node' && skillFeatureOff(config, summary.metadata)) {
    throw new SkillAccessError('FEATURE_OFF', `The feature this skill teaches is switched off on this node by its operator: ${refStr}`);
  }
  if (ref.version) summary.ref = formatSkillRef(ref);
  const fileContents = await readFileBodies(storage, config, accessor,
    ownerGaii, filesToRead(summary.files, opts, refStr).map(f => [f.path, fileKey(ref.name, f.path)]));
  const versions = await versionsFor(storage, ownerGaii, record, ref.scope, skillOwner, accessor);
  return { ...summary, fileContents, versions };
}

/** The file bodies of one manifest copy, path -> text, each record through the accessor's reader. */
async function readFileBodies(
  storage: Storage, config: AimeatConfig, accessor: SkillAccessor, ownerGaii: string, files: Array<[string, string]>,
): Promise<Record<string, string>> {
  const pathOf = new Map(files.map(([path, key]) => [key, path]));
  const found = (await Promise.all(files.map(([, key]) => storage.getMemory(ownerGaii, key)))).filter((r): r is MemoryRecord => !!r);
  const out: Record<string, string> = {};
  for (const r of await showSkillRecords({ storage, config }, accessor, found)) out[pathOf.get(r.key)!] = String(r.value);
  return out;
}

/** A workspace skill's retained versions, oldest first. Whoever reads the workspace reads them all. */
const wsVersions = (records: Array<{ key: string; createdAt: string }>, prefix: string): SkillVersionEntry[] =>
  retainedVersions(records, prefix).map(({ version, publishedAt }) => ({ version, publishedAt }));

/** Resolve a version pin from its retained snapshot. The live manifest record has already
 *  passed the scope's access gate; the snapshot lives under the same owner. A node or user skill's
 *  older version has a level of its own as well (skill/version-levels.ts), and both must admit. */
async function resolvePinned(
  storage: Storage, config: AimeatConfig, accessor: SkillAccessor, liveManifest: MemoryRecord, snapshotKey: string, ref: SkillRef,
  opts: ResolveSkillOpts,
): Promise<ResolvedSkill> {
  const stored = await storage.getMemory(liveManifest.ownerGaii, snapshotKey);
  const [snap] = stored ? await showSkillRecords({ storage, config }, accessor, [stored]) : [];
  // The copy's manifest is read under the live record's key: a snapshot without one is no version.
  const kept = objectValue(snap?.value);
  const manifest = kept ? readSkillManifest({ ...liveManifest, value: kept.manifest }) : null;
  if (!snap || !kept || !manifest) {
    throw new SkillAccessError('NOT_FOUND',
      `Version ${ref.version} of ${formatSkillRef({ ...ref, version: undefined })} is not retained (the registry keeps the newest ${VERSION_SNAPSHOTS_KEPT} snapshots)`);
  }
  const skillOwner = ref.scope === 'user' ? ref.owner! : null;
  if (ref.scope !== 'workspace' && !(await mayReadVersion(storage, snap, ref.scope, skillOwner, accessor))) {
    throw new SkillAccessError('FORBIDDEN',
      `Version ${ref.version} of ${formatSkillRef({ ...ref, version: undefined })} was published while fewer people could read the skill, so it stays with its owner. The current version is ${(liveManifest.value as SkillManifestValue).version}.`);
  }
  const files = objectValue(kept.files) ?? {};
  const summary = toSummary(
    { ...liveManifest, value: { ...manifest, audience: (liveManifest.value as SkillManifestValue).audience } },
    ref.scope, skillOwner, ref.org, ref.ws,
  );
  summary.ref = formatSkillRef(ref);
  const prefix = snapshotKey.slice(0, snapshotKey.length - ref.version!.length);
  const versions = ref.scope === 'workspace'
    ? wsVersions(await storage.listMemoryMeta(liveManifest.ownerGaii, { prefix }), prefix)
    : await versionsFor(storage, liveManifest.ownerGaii, liveManifest, ref.scope, skillOwner, accessor);
  const fileContents: Record<string, string> = {};
  for (const f of filesToRead(summary.files, opts, summary.ref)) { const text = files[f.path]; if (typeof text === 'string') fileContents[f.path] = text; }
  return { ...summary, fileContents, versions };
}

/**
 * Change a skill's visibility without a republish: the manifest and its file records take the
 * new visibility, the registry version stays, no snapshot is written. The older versions follow
 * (skill/version-levels.ts), and the answer's `versions` say who reads each of them now. Node and user scopes only;
 * a workspace skill is always workspace-visible. The caller decides who may (own user skill;
 * node scope for operators). `organism:<id>` is refused here, before any write, unless the caller
 * (`accessor`, else the owner) is in that organism. `expect` binds the change to the publish the
 * caller checked: when another one stands, nothing is changed and CHANGED is thrown.
 */
export async function setSkillVisibility(
  storage: Storage, config: AimeatConfig, scope: 'node' | 'user', name: string,
  visibility: SkillVisibility, owner?: string, accessor?: SkillAccessor,
  expect?: { version: string; updatedAt: string },
): Promise<SkillSummary | null> {
  await assertSkillVisibility(storage, scope, visibility, accessor ?? { ownerName: owner ?? null });
  const ownerGaii = scopeOwnerGhii(config, scope, owner);
  const stored = storedSkillVisibility(visibility);
  // Written on the manifest's version: when a publish wrote it meanwhile, it is set again on a fresh
  // read, so neither the new version nor the visibility is lost. The files and the versions follow the
  // manifest that stands, never the other way round: a change that is refused halfway opens no file.
  for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
    const manifest = await storage.getMemory(ownerGaii, manifestKey(name));
    if (!manifest) return null;
    const at = readSkillManifest(manifest);
    if (!at) return null;   // the record is no skill, and what it holds stays as it is
    if (expect && (at.version !== expect.version || at.updatedAt !== expect.updatedAt)) {
      throw new SkillAccessError('CHANGED', `The skill ${name} was published again meanwhile`);
    }
    const now = new Date().toISOString();
    const value: SkillManifestValue = { ...(manifest.value as SkillManifestValue) };
    if (stored.audience) value.audience = stored.audience; else delete value.audience;
    const next = { ...manifest, key: manifestKey(name), value, visibility: stored.record, version: manifest.version + 1, updatedAt: now };
    const record = await storage.setMemoryIfVersion(next, manifest.version);
    if (record) {
      const versions = await settleSkillLevels(storage, ownerGaii, name);
      return { ...toSummary(readSkillManifests([record])[0]!, scope, scope === 'user' ? (owner ?? null) : null), versions };
    }
  }
  throw new Error(`skill ${name} changed under every one of ${CAS_ATTEMPTS} attempts; try again`);
}

/** Refuse the organisation level outside a user skill, or naming an organism the caller is not in. */
async function assertSkillVisibility(
  storage: Storage, scope: SkillScope, v: SkillVisibility | undefined, accessor: SkillAccessor,
): Promise<void> {
  if (!v || v === 'owner' || v === 'members' || v === 'public') return;
  if (scope !== 'user') throw new SkillAccessError('BAD_VISIBILITY', 'Only a skill in your own registry can be shared with an organisation.');
  if (!(await publisherMayName(storage, v, accessor))) {
    throw new SkillAccessError('NOT_ORGANISM_MEMBER', 'You can share a skill only with an organisation you are an active member of. Join it first, or choose another visibility.');
  }
}

// Agent attachment (getAgentSkillLinks, linkSkillToAgent, unlinkSkillFromAgent, resolveAgentSkills)
// lives in skill-agent-links.ts since 2026-10-26 (max-file-lines).

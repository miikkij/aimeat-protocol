/**
 * @file src/services/skill/types.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The skills registry's stored and returned shapes, and the one reader of a stored
 *   manifest. Moved out of services/skills.ts (max-file-lines), which re-exports every one of the
 *   shapes, so its importers are unchanged.
 *
 *   WHY A READER. A manifest is an ordinary memory record (`skills.<name>.manifest`, and
 *   `organism.<org>.w.<ws>.skills.<name>.manifest` in a workspace), so a client can write one without
 *   publishSkill. The registry lists read the manifests of every member of an organism, and the start
 *   steps those of every account, so a field of another type in one record stopped the answer for all.
 *   Each known field is taken in its own type and size. A required one that does not fit reads as empty,
 *   an optional one as absent, and a field this version does not know is kept. The name is the key's:
 *   the files and the versions of a skill are stored under it. A read never writes the record.
 * @structure SkillVersionSnapshot · SkillPackageTag · SkillManifestValue · readSkillManifest(record) ·
 *   readSkillManifests(records) · SkillSummary · ResolvedSkill · SkillAccessor · skillFeatureOff
 * @usage import { type SkillSummary } from '../skills.js';   // through the re-export
 *   const m = readSkillManifest(record); if (!m) continue;   // the record is no skill
 * @version-history
 *   2026-12-30 — readSkillManifest(), readSkillManifests(): a stored manifest is read field by field
 *     (security review portion 98, V4-6).
 *   2026-12-27 — SkillAccessError moved to skill-record/errors.ts (folder boundaries).
 *   2026-12-26 — A skill's versions carry the level each is read at, and the answer of a level change
 *     names them (version-levels.ts; security review portion 62).
 *   2026-11-21 — SkillSummary.ownerScopeIssues: where a bound skill writes the app's keys without
 *     owner_scope (owner-scope-check.ts).
 *   2026-11-21 — SkillSummary.toolFieldIssues: the fields a bound skill's calls write that the app's
 *     tools refuse (tool-fields.ts).
 *   v1.3.0 — 2026-11-14 — skillFeatureOff(): a skill names the switch of the feature it teaches; FEATURE_OFF.
 *   v1.2.0 — 2026-10-26 — A file index entry may say `encoding: "base64"` (skill-files.ts);
 *     SkillSummary.standardIssues on a publish that breaks a rule of the Agent Skills standard; the
 *     FILE_NOT_FOUND access code for a `path` the skill does not hold.
 *   v1.1.0 — 2026-10-20 — SkillAccessor.caller: the session (CallerContext) the workspace WRITE rule
 *     for a workspace skill decides on (secaudit 2026-10, defect 2).
 *   v1.0.0 — 2026-10-17 — Extracted from skills.ts (pure extraction), with the organisation level's
 *     additions of the same change: SkillManifestValue.audience, SkillAccessor.auth, the
 *     BAD_VISIBILITY and NOT_ORGANISM_MEMBER codes (plan doc-mvcn6c7e4e5q, V3.9).
 */
import type { MemoryRecord } from '../../storage/interface.js';
import { INPUT_LIMITS } from '../../models/input-limits.js';
import { deeperThan } from '../../utils/json-depth.js';
import { cutText, dateValue, listValue, objectValue, textValue, wholeValue } from '../../utils/stored-value.js';
import type { ContentReader } from '../classification/reader.js';
import type { SkillScope } from './refs.js';
import type { SkillVisibility } from './audience.js';
import type { AudienceAuth } from '../audience.js';
import type { CallerContext } from '../caller-context.js';
import type { SkillFileEntry } from './files.js';
import type { SkillStandardIssue } from './md.js';
import type { SkillToolFieldIssue } from './tool-fields.js';
import type { SkillOwnerScopeIssue } from './owner-scope-check.js';

/** One retained version of a skill. `visibility` is the level it is read at now (version-levels.ts). */
export interface SkillVersionEntry { version: string; publishedAt: string; visibility?: string }

export interface SkillVersionSnapshot {
  manifest: SkillManifestValue;
  files: Record<string, string>;
}

/** Which package install published a skill: the package group and the installed copy. */
/**
 * The package install that published a skill. `author` and `originNode` say who wrote the package and
 * which node it came from (package sale design, T5): the skill is instructions the owner's AI follows,
 * and its reader is told whose. Absent on a skill a package installed before 2026-10-02.
 */
export interface SkillPackageTag { groupId: string; instanceId: string; author?: string; originNode?: string }


// ── Stored shapes ──

export interface SkillManifestValue {
  type: 'skill';
  name: string;
  description: string;
  /** Registry semver — starts 1.0.0, patch-bumped on every republish. */
  version: string;
  license?: string;
  compatibility?: string;
  metadata?: Record<string, unknown>;
  /** 2d: the app this skill teaches, `app:{owner}/{filename}` — copied up from
   *  frontmatter metadata.binding for cheap filtering. */
  binding?: string;
  /** The skill that replaces this one — copied up from frontmatter metadata.superseded_by
   *  (a ref such as `user:alice/new-name`, or a bare name in the same registry), so the
   *  registry knows a skill is retired instead of the reader having to spot it in prose. */
  supersededBy?: string;
  /** Installed by a package (package-skill-component.ts); kept across the owner's own republish. */
  fromPackage?: SkillPackageTag;
  /** `organism:<id>` when a user skill is read by one organism's members; its records then sit at 'owner' (skill-audience.ts). */
  audience?: string;
  /** File index (paths, sizes, and `encoding: "base64"` for a file that is not text) — bodies live
   *  in the per-file records, never here. */
  files: SkillFileEntry[];
  /** GAII/GHII that performed the (last) publish. */
  publishedBy: string;
  createdAt: string;
  updatedAt: string;
}

/** The name in a manifest key of either scope. */
const NAME_IN_KEY_RE = /(?:^|\.)skills\.([a-z0-9-]+)\.manifest$/;
/** More entries than a record of the largest size holds: the list is read whole, whatever its length. */
const FILES_MAX = 50_000;

function fileEntry(raw: unknown): SkillFileEntry | undefined {
  const f = objectValue(raw);
  const path = textValue(f?.path, INPUT_LIMITS.key);
  return path === undefined ? undefined : { path, size: wholeValue(f?.size) ?? 0, ...(f?.encoding === 'base64' ? { encoding: 'base64' as const } : {}) };
}

function packageTag(raw: unknown): SkillPackageTag | undefined {
  const t = objectValue(raw);
  const groupId = textValue(t?.groupId, INPUT_LIMITS.id * 2);
  const instanceId = textValue(t?.instanceId, INPUT_LIMITS.id);
  if (!groupId || !instanceId) return undefined;
  const author = textValue(t?.author, INPUT_LIMITS.id);
  const originNode = textValue(t?.originNode, INPUT_LIMITS.id);
  return { groupId, instanceId, ...(author ? { author } : {}), ...(originNode ? { originNode } : {}) };
}

/** What a stored record says as a skill manifest, or null when its value is no object. */
export function readSkillManifest(record: Pick<MemoryRecord, 'key' | 'value' | 'createdAt' | 'updatedAt'>): SkillManifestValue | null {
  const v = objectValue(record.value);
  if (!v) return null;
  const metadata = objectValue(v.metadata);
  const out: Record<string, unknown> = {
    ...v,
    type: 'skill',
    name: NAME_IN_KEY_RE.exec(record.key)?.[1] ?? textValue(v.name, INPUT_LIMITS.name) ?? '',
    description: cutText(v.description, INPUT_LIMITS.description) ?? '',
    version: textValue(v.version, INPUT_LIMITS.name) ?? '',
    license: cutText(v.license, INPUT_LIMITS.line),
    compatibility: cutText(v.compatibility, INPUT_LIMITS.line),
    metadata: metadata && !deeperThan(metadata) ? metadata : undefined,
    binding: textValue(v.binding, INPUT_LIMITS.key),
    supersededBy: textValue(v.supersededBy, INPUT_LIMITS.key),
    fromPackage: packageTag(v.fromPackage),
    audience: textValue(v.audience, INPUT_LIMITS.id),
    files: listValue(v.files, FILES_MAX, fileEntry) ?? [],
    publishedBy: textValue(v.publishedBy, INPUT_LIMITS.id) ?? '',
    createdAt: dateValue(v.createdAt) ?? record.createdAt,
    updatedAt: dateValue(v.updatedAt) ?? record.updatedAt,
  };
  for (const [field, value] of Object.entries(out)) if (value === undefined) delete out[field];
  return out as unknown as SkillManifestValue;
}

/** The manifests among `records`, each with its value as read. A record whose value is no manifest is left out. */
export function readSkillManifests(records: readonly MemoryRecord[]): MemoryRecord[] {
  return records.flatMap(r => {
    const value = readSkillManifest(r);
    return value ? [{ ...r, value }] : [];
  });
}

export interface SkillSummary {
  ref: string;
  scope: SkillScope;
  /** Bare owner name for user scope; null for node/workspace scope. */
  owner: string | null;
  /** Organism + workspace ids — workspace scope only. */
  org?: string;
  ws?: string;
  name: string;
  description: string;
  version: string;
  license?: string;
  compatibility?: string;
  metadata?: Record<string, unknown>;
  /** 2d: app binding, when the skill teaches a specific app. */
  binding?: string;
  /** The skill that replaces this one, when it is retired (frontmatter metadata.superseded_by). */
  supersededBy?: string;
  /** The package install that published this skill; only such a skill is replaced or removed by it. */
  fromPackage?: SkillPackageTag;
  /** Node scope: shipped with this build and kept in step by the seeder (a stamp record exists). */
  builtin?: boolean;
  /** Library view with links: the accessor's own agents that link this skill, with the ref they
   *  hold (a pinned ref keeps its `@version`). */
  linkedBy?: Array<{ agent: string; ref: string }>;
  visibility: MemoryRecord['visibility'] | SkillVisibility;
  files: SkillFileEntry[];
  updatedAt: string;
  /** The provenance record of SKILL.md, from the manifest row; absent is UNSTATED (skill-provenance.ts). */
  aiProvenanceId?: string;
  /** Publish answers only: the Agent Skills standard's rules this SKILL.md breaks (skill-md.ts).
   *  A skill new to the registry is refused for a blocking one, so here they are warnings. */
  standardIssues?: Array<Omit<SkillStandardIssue, 'blocking'>>;
  /** Publish answers only: the fields a skill bound to an app writes in its calls that the app's tool
   *  manifest does not accept (tool-fields.ts). Advice; the publish stands. */
  toolFieldIssues?: SkillToolFieldIssue[];
  /** Publish answers only: where a skill bound to an app tells the AI to write the app's keys with
   *  aimeat_memory_write and no owner_scope (owner-scope-check.ts). Advice; the publish stands. */
  ownerScopeIssues?: SkillOwnerScopeIssue[];
  /** The retained version snapshots, oldest first. In a list: absent. In the answer of a change of who
   *  may read the skill: every version with the level it is read at now, so the owner sees which older
   *  versions came back with it (version-levels.ts). */
  versions?: SkillVersionEntry[];
}

export interface ResolvedSkill extends SkillSummary {
  /** path -> the stored string: the text, or base64 for a file whose `files` entry says so
   *  (skill-files.ts). Holds the files resolve was asked for: all of them, SKILL.md alone
   *  (`bodyOnly`), one `path`, or none (`manifestOnly`). */
  fileContents: Record<string, string>;
  /** The retained versions this reader may pin, oldest first; a `@version` pin resolves any of these.
   *  `visibility` is who reads that version now; a workspace skill's versions carry none. */
  versions: SkillVersionEntry[];
}

/** Who is asking — null accessor = anonymous/unauthenticated. */
export interface SkillAccessor {
  /** Bare owner name of the caller (owner sessions and agent sessions both resolve to this). */
  ownerName: string | null;
  isOperator?: boolean;
  /** Raw auth subject (bare owner / full GAII) — used by the workspace membership gate.
   *  Derived from ownerName when absent. */
  sub?: string;
  /** Full GHII/GAII — used by the workspace read gate. Derived from ownerName when absent. */
  gaii?: string;
  /** The caller's classification reader; made from ownerName/gaii when absent (skill-reader.ts). */
  reader?: ContentReader;
  /** The session's auth for the organisation level (audienceAllows); made from ownerName/sub when absent. */
  auth?: AudienceAuth | null;
  /**
   * The session itself (services/caller-context.ts), which the workspace WRITE rule decides on: the
   * principal, the owner, the roles and the scopes in one object the route and the MCP tool already
   * build. A code path that hands over none is read as a scoped principal, the stricter of the two.
   */
  caller?: CallerContext;
}

/**
 * A built-in skill that teaches a feature the operator can switch off names the switch in its
 * frontmatter (`metadata.requires_config: helpEnabled`). True when that switch is off on this node:
 * the handbook leaves the skill out and a read of it is refused with FEATURE_OFF, so an AI is not
 * taught a feature that answers every call with a refusal.
 */
export function skillFeatureOff(config: object, metadata: Record<string, unknown> | undefined): boolean {
  const key = metadata?.requires_config;
  if (typeof key !== 'string' || !key) return false;
  return (config as Record<string, unknown>)[key] === false;
}


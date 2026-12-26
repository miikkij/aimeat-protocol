/**
 * @file src/services/skill/types.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The skills registry's stored and returned shapes, and its access error. Moved out of
 *   services/skills.ts (max-file-lines), which re-exports every one of them, so its importers are
 *   unchanged.
 * @structure SkillVersionSnapshot · SkillPackageTag · SkillManifestValue · SkillSummary · ResolvedSkill ·
 *   SkillAccessor · SkillAccessError
 * @usage import { type SkillSummary, SkillAccessError } from '../skills.js';   // through the re-export
 * @version-history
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

export class SkillAccessError extends Error {
  constructor(public readonly code: 'CHANGED' | 'NOT_FOUND' | 'FILE_NOT_FOUND' | 'FORBIDDEN' | 'BAD_REF' | 'BAD_VISIBILITY' | 'NOT_ORGANISM_MEMBER' | 'FEATURE_OFF', message: string) {
    super(message);
    this.name = 'SkillAccessError';
  }
}

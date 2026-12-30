/**
 * @file src/services/skill/version-levels.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who may read an older version of a node or user skill, and the one place where the
 *   records of a skill take the level the owner set.
 *
 *   Every publish keeps a full copy of the skill's files (`skills.<name>.versions.<semver>`). A copy
 *   has two levels:
 *     - its OWN level: the widest level it was ever the current version at. It is written as the tag
 *       `skill-level:<level>`; a copy from before the tag has the level of its record. A copy that was
 *       current for two organisms, one after the other, has a tag for each, because neither contains the
 *       other.
 *     - the level of its record, which the plain memory read obeys: the narrower of its own level and
 *       the level the skill has now.
 *   So a skill made private takes every version with it, a skill made public again gives back the
 *   versions that had been public, and a version published while the skill was private stays with the
 *   owner until the owner publishes it. `organism:<id>` and `members` follow the same rule: an older
 *   version opens to a reader whom both its own level and the skill's level admit.
 *
 *   A workspace skill has one level, `workspace`, so nothing here is asked for it.
 * @structure versionTags · versionShownLevel · settleSkillLevels · versionsComingBack · versionsFor · mayReadVersion · retainedVersions
 * @usage
 *   const versions = await settleSkillLevels(storage, ownerGhii, name);   // after a publish or a level change
 *   if (!(await mayReadVersion(storage, snapshot, scope, owner, accessor))) → refuse
 * @version-history
 *   2026-12-30 — A manifest, a version copy or a tag of another type gives no level and stops nothing
 *     (security review portion 98, V4-5).
 *   v1.0.0 — 2026-12-26 — security review portion 62 (F-07a9bb4b80, F-d4572fb810). retainedVersions moved
 *     here from skills.ts.
 */
import type { Storage, MemoryRecord } from '../../storage/interface.js';
import { CAS_ATTEMPTS, UNCHANGED, updateMemoryRecord } from '../record-cas.js';
import {
  mayReadSkill, parseSkillVisibility, skillVisibilityOf, storedSkillVisibility, type SkillAudienceAccessor, type SkillVisibility,
} from './audience.js';
import { filePrefix, manifestKey, versionPrefix } from './refs.js';
import { readSkillManifest, type SkillManifestValue, type SkillVersionEntry } from './types.js';
import { objectValue } from '../../utils/stored-value.js';

const LEVEL_TAG = 'skill-level:';
/** A stored tag can be any JSON value: these are records an account may write itself. */
const isLevelTag = (tag: unknown): tag is string => typeof tag === 'string' && tag.startsWith(LEVEL_TAG);
const VERSION_RE = /^\d+\.\d+\.\d+$/;
const RANK: Record<string, number> = { owner: 0, members: 2, public: 3 };
/** How wide a level is. Two organism levels are equal, and neither contains the other. */
const rank = (level: string): number => RANK[level] ?? (level.startsWith('organism:') ? 1 : 0);

type VersionRow = Pick<MemoryRecord, 'key' | 'visibility' | 'tags' | 'createdAt'> & { value?: unknown };

/** A copy's own level: one level, or several organisms of which each has read it. */
type OwnLevel = readonly SkillVisibility[];
/** The organisms one copy keeps; past it the one that read it longest ago is dropped. */
const MAX_ORGANISMS = 20;

/** The tags of a version copy whose own level is `level`. */
export const versionTags = (level: string | OwnLevel): string[] => ['skill-version', ...[level].flat().map(l => `${LEVEL_TAG}${l}`)];

/**
 * The version's own level. A copy written before the tag has the level it was published at on its
 * record; the organism of an `organism:<id>` publish is on the manifest inside the copy.
 */
function ownLevel(row: Pick<MemoryRecord, 'visibility' | 'tags'> & { value?: unknown }): OwnLevel {
  const tagged = (row.tags ?? []).filter(isLevelTag).map(t => parseSkillVisibility(t.slice(LEVEL_TAG.length))).filter(l => l !== null && l !== undefined);
  if (tagged.length) return tagged;
  const manifest = objectValue(row.value)?.manifest;
  return [parseSkillVisibility(skillVisibilityOf({ value: manifest, visibility: row.visibility })) ?? 'owner'];
}

/** A row without its value says everything, except the organism of an untagged copy: that one is read. */
async function levelOfRow(storage: Storage, ownerGaii: string, row: VersionRow): Promise<OwnLevel> {
  const untagged = !row.tags?.some(isLevelTag);
  return ownLevel(untagged && row.visibility === 'owner' ? await storage.getMemory(ownerGaii, row.key) ?? row : row);
}

/** The level a version is read at while the skill is at `live`: the narrower of the two. Of several organisms, the newest is named. */
function versionShownLevel(own: OwnLevel, live: string): SkillVisibility {
  const level = own.find(l => l === live) ?? own[own.length - 1]!;
  if (rank(level) === rank(live) && level !== live) return 'owner';   // two organisms: only the owner is sure to be in both
  return parseSkillVisibility(rank(level) <= rank(live) ? level : live) ?? 'owner';
}

/** The retained copies under a version prefix, oldest first. */
export function retainedVersions<R extends { key: string; createdAt: string }>(rows: R[], prefix: string): Array<SkillVersionEntry & { row: R }> {
  const semver = (v: string) => v.split('.').map(Number);
  return rows
    .filter(r => r.key.startsWith(prefix) && VERSION_RE.test(r.key.slice(prefix.length)))
    .map(r => ({ version: r.key.slice(prefix.length), publishedAt: String(r.createdAt), row: r }))
    .sort((a, b) => { const [a1, a2, a3] = semver(a.version); const [b1, b2, b3] = semver(b.version); return (a1 - b1) || (a2 - b2) || (a3 - b3); });
}

/**
 * Bring the record of every file and every version to the skill's level now, and answer the versions with
 * the level each is read at. Called after the last write of a publish and of a level change: the manifest is read again at
 * the end, and the round is made again when it changed meanwhile, so the later of two writers at the
 * same moment leaves the records at the level that stands. Only the level is written, on the record as it
 * is, so a file another publish changes meanwhile keeps its new text.
 *
 * `wasCurrent` is the version a publish replaced, with the level the skill had then: people read it at
 * that level, so it is the copy's own level also when no earlier write recorded it.
 */
export async function settleSkillLevels(
  storage: Storage, ownerGaii: string, name: string, wasCurrent?: { version: string; level: string },
): Promise<SkillVersionEntry[]> {
  const prefix = versionPrefix(name);
  for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
    const manifest = await storage.getMemory(ownerGaii, manifestKey(name));
    if (!manifest) return [];
    const live = skillVisibilityOf(manifest);
    // A record that is no manifest names no version, and its files and copies still get its level.
    const current = readSkillManifest(manifest)?.version;
    const level = storedSkillVisibility(parseSkillVisibility(live) ?? 'owner').record;
    for (const file of await storage.listMemoryMeta(ownerGaii, { prefix: filePrefix(name) })) {
      if (file.visibility === level) continue;
      await updateMemoryRecord(storage, ownerGaii, file.key, rec => (rec && rec.visibility !== level ? { visibility: level } : UNCHANGED));
    }
    /** The copy's own level, widened to a level it was the current version at. */
    const widened = (version: string, own: OwnLevel): OwnLevel => {
      let levels = own;
      for (const raw of [version === wasCurrent?.version ? wasCurrent.level : null, version === current ? live : null]) {
        const at = parseSkillVisibility(raw);
        if (!at || levels.includes(at) || rank(at) < rank(levels[0]!)) continue;
        levels = rank(at) > rank(levels[0]!) ? [at] : [...levels, at].slice(-MAX_ORGANISMS);
      }
      return levels;
    };
    const out: SkillVersionEntry[] = [];
    for (const { version, publishedAt, row } of retainedVersions(await storage.listMemoryMeta(ownerGaii, { prefix }), prefix)) {
      const before = await levelOfRow(storage, ownerGaii, row);
      const own = widened(version, before);
      const visibility = storedSkillVisibility(versionShownLevel(own, live)).record;
      if (own !== before || row.visibility !== visibility) {
        await updateMemoryRecord(storage, ownerGaii, row.key, rec => {
          if (!rec) return UNCHANGED;   // pruned or deleted meanwhile
          const now = widened(version, ownLevel(rec));
          return { visibility: storedSkillVisibility(versionShownLevel(now, live)).record, tags: versionTags(now) };
        });
      }
      out.push({ version, publishedAt, visibility: versionShownLevel(own, live) });
    }
    if ((await storage.getMemory(ownerGaii, manifestKey(name)))?.version === manifest.version) return out;
  }
  throw new Error(`skill ${name} changed under every one of ${CAS_ATTEMPTS} attempts; try again`);
}

/** The older versions a change to `level` opens again, because they had been read at it before. */
export async function versionsComingBack(storage: Storage, ownerGaii: string, name: string, level: string): Promise<string[]> {
  const manifest = await storage.getMemory(ownerGaii, manifestKey(name));
  const prefix = versionPrefix(name);
  const out: string[] = [];
  for (const { version, row } of manifest ? retainedVersions(await storage.listMemoryMeta(ownerGaii, { prefix }), prefix) : []) {
    if (version === readSkillManifest(manifest!)?.version) continue;
    if ((await levelOfRow(storage, ownerGaii, row)).some(l => l === level)) out.push(version);
  }
  return out;
}

/** May this reader open the version `row`? The skill's own gate has answered already (mayReadSkill). */
export async function mayReadVersion(
  storage: Storage, row: Pick<MemoryRecord, 'visibility' | 'tags'> & { value?: unknown }, scope: 'node' | 'user', skillOwner: string | null, accessor: SkillAudienceAccessor,
): Promise<boolean> {
  for (const level of ownLevel(row)) {
    const { record, audience } = storedSkillVisibility(level);
    if (await mayReadSkill(storage, { visibility: record, value: audience ? { audience } : null }, scope, skillOwner, accessor)) return true;
  }
  return false;
}

/** The versions of one skill that this reader may pin, oldest first, each with the level it is read at. */
export async function versionsFor(
  storage: Storage, ownerGaii: string, live: Pick<MemoryRecord, 'value' | 'visibility'>,
  scope: 'node' | 'user', skillOwner: string | null, accessor: SkillAudienceAccessor,
): Promise<SkillVersionEntry[]> {
  const { name, version: current } = live.value as SkillManifestValue;
  const level = skillVisibilityOf(live);
  const prefix = versionPrefix(name);
  const out: SkillVersionEntry[] = [];
  for (const { version, publishedAt, row } of retainedVersions(await storage.listMemoryMeta(ownerGaii, { prefix }), prefix)) {
    // The current version is what the skill's own gate just let this reader open.
    const own = version === current ? [parseSkillVisibility(level) ?? 'owner' as const] : await levelOfRow(storage, ownerGaii, row);
    if (version === current || await mayReadVersion(storage, { visibility: row.visibility, tags: versionTags(own) }, scope, skillOwner, accessor)) {
      out.push({ version, publishedAt, visibility: versionShownLevel(own, level) });
    }
  }
  return out;
}

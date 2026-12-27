/**
 * @file src/services/knowledge-record/audience.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who reads a knowledge package and each of its entries, in the words services/audience.ts
 *   decides (plan doc-mvcn6c7e4e5q, V3.6).
 *
 *   A package has one audience, `sharing.audience` on its manifest:
 *     owner           the author's account only (the default)
 *     members         any account of this node
 *     organism:<id>   the active members of one organism
 *     public          anyone, and the public catalogue. `sharing.catalog_listed: true` means public,
 *                     as it always has, so a manifest written before this field reads the same.
 *   An entry takes the same two levels in between beside its own private, owner, group and public.
 *
 *   The memory record under the manifest or the entry carries the memory tier nearest to the audience:
 *   'public', 'members', or 'owner' for an organism audience (memory has no organism tier, so the
 *   generic memory reads keep it to the author, and the knowledge routes admit the organism through
 *   audienceAllows). Only a 'public' record reaches the catalogue, which reads public records only.
 * @structure KNOWLEDGE_PACKAGE_LEVELS · KNOWLEDGE_ENTRY_LEVELS · packageAudienceOf · manifestRecordVisibility
 *   · entryRecordVisibility · authorIsActiveMember · knowledgeAudienceAllows
 * @usage
 *   if (!(await knowledgeAudienceAllows(storage, packageAudienceOf(manifest), req.auth, ownerName))) → 404
 * @version-history
 *   2026-12-27 — The levels members and public admit the owner alone while the author's account is closed
 *     (consumer accounts phase 5).
 *   v1.1.0 — 2026-11-28 — An organism audience admits a reader only while the package's author is an
 *     active member of that organism (authorIsActiveMember), asked at read time (secaudit2026nov26 F5).
 *   v1.0.0 — 2026-10-17 — Initial (plan doc-mvcn6c7e4e5q, V3.6).
 */
import type { Storage, MemoryRecord } from '../../storage/interface.js';
import { parseAudience, audienceAllows, type AudienceAuth, type AudienceLevel } from '../audience.js';
import { ownerWithheld } from '../../storage/withheld.js';

/** The audiences a package takes, as audience.ts names them; the package spells 'private' as 'owner'. */
export const KNOWLEDGE_PACKAGE_LEVELS: readonly AudienceLevel[] = ['private', 'members', 'organism', 'public'];
/** The two levels an entry takes through audience.ts; its other values keep their memory meaning. */
export const KNOWLEDGE_ENTRY_LEVELS: readonly AudienceLevel[] = ['members', 'organism'];
/** The package's word for a level audience.ts calls 'private'. */
export const KNOWLEDGE_PACKAGE_SPELLING: Record<string, string> = { owner: 'private' };

interface SharingShape { sharing?: { catalog_listed?: unknown; audience?: unknown } }

/** The package's audience: 'public' when listed, else 'members' or 'organism:<id>' when set, else 'owner'. */
export function packageAudienceOf(manifest: unknown): string {
  const sharing = (manifest as SharingShape | null)?.sharing;
  if (sharing?.catalog_listed === true) return 'public';
  const a = parseAudience(sharing?.audience);
  if (a && (a.level === 'members' || a.level === 'organism')) return sharing!.audience as string;
  return 'owner';
}

/** The memory tier the manifest record is stored at. */
export function manifestRecordVisibility(manifest: unknown): MemoryRecord['visibility'] {
  const audience = packageAudienceOf(manifest);
  return audience === 'public' ? 'public' : audience === 'members' ? 'members' : 'owner';
}

/** The memory tier an entry record is stored at: its own value, and 'owner' for an organism audience. */
export function entryRecordVisibility(visibility: string): MemoryRecord['visibility'] {
  return visibility.startsWith('organism:') ? 'owner' : visibility as MemoryRecord['visibility'];
}

/**
 * Is the author's account an active member of the organism now? `ownerName` is the account name of
 * the namespace that holds the package (localAccountName of the owner's GHII or of an agent's GAII).
 */
export async function authorIsActiveMember(storage: Storage, organismId: string, ownerName: string): Promise<boolean> {
  if (!ownerName) return false;
  const m = await storage.getMembership(organismId, ownerName);
  return !!m && m.status === 'active';
}

/**
 * Does a package or entry audience admit this caller? 'public' admits anyone; 'members' asks
 * audienceAllows; 'organism:<id>' asks audienceAllows AND whether the author's account (`ownerName`)
 * is an active member of that organism now; 'owner' and anything else admit the author's account only.
 * A manifest stored before 2026-11-28 could name an organism its writer was never in, and its members
 * found the package in their library under the organism's name (secaudit2026nov26 F5). Asked at read
 * time, the rule covers stored and new manifests alike, and a package of a member who left stops
 * showing to the organism.
 */
export async function knowledgeAudienceAllows(
  storage: Storage, audience: string, auth: AudienceAuth | null | undefined, ownerName: string,
): Promise<boolean> {
  const parsed = parseAudience(KNOWLEDGE_PACKAGE_SPELLING[audience] ?? audience);
  if (parsed?.level === 'organism' && !(await authorIsActiveMember(storage, parsed.organismId!, ownerName))) return false;
  // What a closed account showed to every account or to anybody is its owner's alone while it is closed.
  const everybody = parsed?.level === 'members' || parsed?.level === 'public';
  if (parsed && parsed.level !== 'private' && !(everybody && ownerWithheld(ownerName))) return audienceAllows(storage, parsed, auth);
  return audienceAllows(storage, { level: 'private' }, auth, { ownerName });
}

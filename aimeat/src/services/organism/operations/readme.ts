/**
 * @file src/services/organism/operations/readme.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Read/write the organism-level free-form README — a markdown description (mermaid
 *   allowed) that explains what the organism is about, shown at the top of the organism home. Stored
 *   as a single creator-owned memory key `organism.{id}.meta.readme`, parallel to the per-workspace
 *   readme (`organism.{id}.w.{ws}.meta.readme`). The short `OrganismRecord.description` stays the
 *   tagline; this README is the long-form body. The backend stays protocol-only: this is just a
 *   typed accessor over the generic memory API, shared by the REST routes and the MCP update tool.
 * @structure showOrganismReadme(storage, reader, orgId); getOrganismReadme(storage, orgId);
 *   setOrganismReadme(storage, config, orgId, readme, creatorGhii)
 * @usage import { showOrganismReadme, setOrganismReadme } from './readme.js';
 * @version-history
 *   v1.2.0 — 2026-12-11 — The README is the copy readOrganismMetaCopy takes, not the first copy the
 *     store returned. An edit goes to that copy, or to the organism's own namespace when only people
 *     who no longer run the organism hold one, and the copies that do not count are removed
 *     (secaudit unitreview 2026-12-10, F-d00271e76b).
 *   v1.1.0 — 2026-09-29 — TARGET-082 V4: showOrganismReadme, the README as a caller may see it (the
 *     record passes the caller's ContentReader; one it may not see reads as ''). getOrganismReadme
 *     stays for the node's own echo after an update.
 *   v1.0.0 — 2026-06-22 — Initial: organism README accessor (display + edit + MCP fill).
 */
import type { Storage, MemoryRecord } from '../../../storage/interface.js';
import type { AimeatConfig } from '../../../config.js';
import { memoryTarget } from '../../classification/labels.js';
import type { ContentReader } from '../../classification/reader.js';
import { readOrganismMetaCopy, collapseKeyTo } from '../../place/record-helpers.js';
import { organismNamespace } from '../../place/own-namespace.js';

/** The memory key holding an organism's README. */
export function organismReadmeKey(orgId: string): string {
  return `organism.${orgId}.meta.readme`;
}

/**
 * The README copy that counts. Memory is keyed by (holder, key), so the key can be stored under
 * several identities, and the copy is the one readOrganismMetaCopy takes: the newest of a current
 * creator or admin, else the organism's own. It was the first copy the store returned, which could be
 * held by someone demoted and then removed, who then read every later edit from their own memory
 * (secaudit unitreview 2026-12-10, F-d00271e76b).
 */
async function findReadmeRecord(storage: Storage, orgId: string): Promise<MemoryRecord | null> {
  return readOrganismMetaCopy(storage, orgId, 'meta.readme');
}

/**
 * The README to show: the copy that counts, or, when only people who no longer run the organism hold
 * one, the newest of those, so a README written before its writer was demoted still shows until the
 * next edit puts it under the organism (setOrganismReadme).
 */
async function shownReadmeRecord(storage: Storage, orgId: string): Promise<MemoryRecord | null> {
  const counting = await findReadmeRecord(storage, orgId);
  if (counting) return counting;
  const key = organismReadmeKey(orgId);
  const copies = (await storage.listAllMemory({ prefix: key, limit: 20 })).items.filter(r => r.key === key);
  return copies.sort((a, b) => (String(a.updatedAt) > String(b.updatedAt) ? -1 : 1))[0] ?? null;
}

/**
 * Read an organism's README markdown as stored, or '' if none has been written. For the node's own
 * use; what goes to a caller reads through showOrganismReadme.
 */
export async function getOrganismReadme(storage: Storage, orgId: string): Promise<string> {
  const rec = await shownReadmeRecord(storage, orgId);
  return rec && typeof rec.value === 'string' ? rec.value : '';
}

/** The README markdown this reader may see, or '' when there is none or it may not see it. */
export async function showOrganismReadme(storage: Storage, reader: ContentReader, orgId: string): Promise<string> {
  const rec = await shownReadmeRecord(storage, orgId);
  const [shown] = rec ? await reader.show([rec], r => memoryTarget(r.ownerGaii, r.key)) : [];
  return shown && typeof shown.value === 'string' ? shown.value : '';
}

/**
 * Write/update an organism's README. An update goes to the copy that counts (findReadmeRecord), so it
 * does not fork into a duplicate under a second identity. With no copy that counts, the first README
 * is written under the organism's creator (`creatorGhii`, the bare owner name, normalized to a full
 * GHII), and a README whose only copies are held by people who are no longer creators or admins is
 * written under the organism's own namespace. The copies that do not count are then removed: they are
 * the organism's record in the memory of someone who no longer runs it.
 */
export async function setOrganismReadme(
  storage: Storage,
  config: AimeatConfig,
  orgId: string,
  readme: string,
  creatorGhii: string,
): Promise<void> {
  const key = organismReadmeKey(orgId);
  const prev = await findReadmeRecord(storage, orgId);
  const now = new Date().toISOString();
  const stale = prev ? [] : (await storage.listAllMemory({ prefix: key, limit: 20 })).items.filter(r => r.key === key);
  const ownerGaii = prev?.ownerGaii
    ?? (stale.length ? organismNamespace(orgId) : (creatorGhii.includes('@') ? creatorGhii : `${creatorGhii}@${config.nodeId}`));
  await storage.setMemory({
    key,
    ownerGaii,
    value: readme,
    visibility: prev?.visibility ?? 'private',
    tags: prev?.tags ?? [],
    ttlHours: prev?.ttlHours ?? null,
    version: (prev?.version ?? 0) + 1,
    createdAt: prev?.createdAt ?? now,
    updatedAt: now,
  });
  await collapseKeyTo(storage, key, ownerGaii);
}

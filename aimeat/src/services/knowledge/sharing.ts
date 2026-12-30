/**
 * @file src/services/knowledge/sharing.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who reads a knowledge package and each of its entries: the two writes behind PATCH
 *   /v1/knowledge/:id/sharing and PATCH /v1/knowledge/:id/entries/:entryKey/visibility, moved out of
 *   routes/knowledge/sharing.ts so an approved publish request makes a package or an entry public
 *   through the same code (services/publish-decisions/internal/apply-knowledge.ts; plan doc-mvcn6c7e4e5q, V4).
 *
 *   The callers validate first (services/publishing/audience-write.ts); these functions write. The manifest is
 *   the record the knowledge views read, and its memory tier follows the package's audience
 *   (services/knowledge-record/audience.ts); an entry's own record follows the entry's visibility.
 * @structure KnowledgeManifestRow · KnowledgeSharingChange · KnowledgeWriteBinding · setKnowledgeSharing ·
 *   setKnowledgeEntryVisibility · findKnowledgeEntry · knowledgeEntryKey
 * @usage
 *   const { manifest } = await setKnowledgeSharing({ storage, config }, found, packageId, { audience: 'public' });
 * @version-history
 *   2026-12-30 — findKnowledgeEntry passes over a line without a text key (security review portion 98, V1-14).
 *   2026-12-29 — A manifest stored with sharing.morsel_price is written back under the new name on every
 *     change, so its owner can close an entry (node 5.0.0).
 *   2026-12-23 — The manifest's own record id is marked as the node's (declaredProvenanceIdFromNode; security review portion 38).
 *   v1.2.0 — 2026-12-14 — `bound` (KnowledgeWriteBinding): an approved publish request writes the
 *     manifest on the version it read and an entry's record on the version it checked; a write that
 *     landed since answers VERSION_CONFLICT and the entry's record is not made public. The entry's
 *     record was set to the level on whatever version stood, so an entry rewritten after the
 *     approval's check was published (security review 2026-12-14). The routes pass no binding.
 *   v1.1.0 — 2026-11-28 — The manifest is written through writeMemoryRecord (services/memory/write.ts)
 *     by the caller the route names, or by the owner in person for an approved request: the record keeps
 *     its flag count and its provenance, and an archived package or a quota refuses the change, which
 *     both functions return (secaudit2026nov26).
 *   v1.0.0 — 2026-10-18 — Extracted from routes/knowledge/sharing.ts (plan doc-mvcn6c7e4e5q, V4).
 *   v1.0.1 — 2026-10-19 — setKnowledgeEntryVisibility sets the entry record's visibility on the
 *     record's version (record-cas.ts updateMemoryRecord) (check:atomic-writes).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, KnowledgeManifest, MemoryRecord } from '../../storage/interface.js';
import { emitChange } from '../event-bus.js';
import { recordPublicActivity } from '../activity/public-activity.js';
import { manifestWithTollName } from '../morsel/toll-morsels-names.js';
import { manifestRecordVisibility, entryRecordVisibility } from '../knowledge-record/audience.js';
import { manifestLines } from '../knowledge-record/manifest-read.js';
import { logger } from '../../utils/logger.js';
import { updateMemoryRecord, UNCHANGED } from '../record-cas.js';
import { writeMemoryRecord, type MemoryWriteCaller } from '../memory/write.js';
import { ownerGhiiOf } from '../../utils/gaii.js';

interface Deps {
  storage: Storage;
  config: AimeatConfig;
  /**
   * Who writes the manifest. A route passes its caller; an approved publish request leaves it out, and
   * the writer is then the owner in person of the namespace, who approved the request.
   */
  writer?: Omit<MemoryWriteCaller, 'targetGaii'>;
}

/** A package's manifest record and the namespace it is stored in. */
export interface KnowledgeManifestRow { record: MemoryRecord; ownerGaii: string }

/** Why the manifest was not written: the shared memory writer's refusal (an archived package, a quota). */
export interface KnowledgeManifestRefusal { status: number; code: string; message: string }

export interface KnowledgeSharingChange {
  /** owner, members, organism:<id> or public; checked by the caller. */
  audience?: string;
  catalog_listed?: unknown;
  allow_clone?: unknown;
}

/** The manifest value of a record, as an object this module may change. */
/** The stored manifest, with its pacing amount under the name a write takes (manifestWithTollName). */
function manifestOf(record: MemoryRecord): KnowledgeManifest {
  return manifestWithTollName(typeof record.value === 'string'
    ? JSON.parse(record.value as string) as KnowledgeManifest
    : { ...(record.value as KnowledgeManifest) });
}

/**
 * Write the manifest back through the shared memory writer (services/memory/write.ts). It was
 * storage.setMemory, which reset the record's flag count, dropped its provenance and passed the
 * archive guard and the memory ceilings (secaudit2026nov26). The record of how the package was made
 * stays on it, as addKnowledgePackageEntry keeps it (package-entry.ts).
 */
async function writeManifest(
  deps: Deps, row: KnowledgeManifestRow, packageId: string, manifest: KnowledgeManifest, onVersion?: boolean,
): Promise<KnowledgeManifestRefusal | null> {
  const writer = deps.writer ?? { principal: ownerGhiiOf(row.ownerGaii), scopes: [], roles: ['owner'] };
  const out = await writeMemoryRecord({ storage: deps.storage, config: deps.config }, { ...writer, targetGaii: row.ownerGaii }, {
    key: `packages/${packageId}/manifest`,
    value: manifest,
    visibility: manifestRecordVisibility(manifest),
    tags: row.record.tags || ['knowledge-package'],
    ttlHours: row.record.ttlHours ?? null,
    ...(row.record.aiProvenanceId ? { declaredProvenanceId: row.record.aiProvenanceId, declaredProvenanceIdFromNode: true } : {}),
    // On the version the row was read at: a write that landed since refuses this one (VERSION_CONFLICT).
    ...(onVersion ? { expectedVersion: row.record.version } : {}),
    pipeline: 'knowledge.sharing',
    ownerScoped: true,
  });
  return out.ok ? null : { status: out.status, code: out.code, message: out.message };
}

/**
 * An approved publish request writes on the versions it checked (apply-knowledge.ts): the manifest on
 * the version of `row`, and an entry's record on `entryVersion`. A write that landed after the check
 * refuses the change with VERSION_CONFLICT, so content nobody was asked about is never made public.
 * Left out, as the routes call these, the writes take what stands, as they did.
 */
export interface KnowledgeWriteBinding { entryVersion?: number }

/** The refusal an approval answers when a record it checked was written meanwhile. */
const changedSince = (what: string): KnowledgeManifestRefusal => ({ status: 409, code: 'VERSION_CONFLICT', message: `${what} changed after it was checked` });

/** Change the package's sharing: its audience, its catalogue listing, whether it may be cloned. */
export async function setKnowledgeSharing(
  deps: Deps, row: KnowledgeManifestRow, packageId: string, change: KnowledgeSharingChange, bound?: KnowledgeWriteBinding,
): Promise<{ manifest: KnowledgeManifest; refused?: KnowledgeManifestRefusal }> {
  const { storage, config } = deps;
  const { audience, catalog_listed, allow_clone } = change;
  const manifest = manifestOf(row.record);
  manifest.sharing = manifest.sharing ? { ...manifest.sharing } : { catalog_listed: false, allow_clone: false, toll_morsels: 0 };

  if (audience !== undefined) {
    manifest.sharing.catalog_listed = audience === 'public';
    manifest.sharing.audience = audience as NonNullable<KnowledgeManifest['sharing']['audience']>;
  } else if (catalog_listed !== undefined) {
    manifest.sharing.catalog_listed = !!catalog_listed;
    // Listing makes it public; unlisting a public package leaves it with its author.
    if (catalog_listed) manifest.sharing.audience = 'public';
    else if (manifest.sharing.audience === 'public') manifest.sharing.audience = 'owner';
  }
  if (allow_clone !== undefined) manifest.sharing.allow_clone = !!allow_clone;
  // If catalog_listed enabled, ensure allow_clone is also enabled
  if (manifest.sharing.catalog_listed && !manifest.sharing.allow_clone && allow_clone === undefined) {
    manifest.sharing.allow_clone = true;
  }
  manifest.updated = new Date().toISOString();
  const refused = await writeManifest(deps, row, packageId, manifest, !!bound);
  if (refused) return { manifest, refused };

  emitChange('knowledge');
  // Public landing feed — only on the private→public catalogue edge (don't re-announce).
  if (manifest.sharing.catalog_listed && row.record.visibility !== 'public') {
    void recordPublicActivity(storage, config, {
      category: 'agents',
      actor: (manifest.author as string) || row.ownerGaii,
      summary: `Knowledge package "${manifest.name}" published`,
      detail: manifest.synthesis?.description || '',
      link: `/v1/knowledge/${packageId}`,
    }).catch(err => { logger.warn('actor: feed is best-effort', { error: String(err) }); });
  }
  return { manifest };
}

/** The entry of a manifest by its full key or its short name, or undefined. */
export function findKnowledgeEntry(manifest: KnowledgeManifest, entryKey: string) {
  return manifestLines(manifest).find((e) => e.key === entryKey || e.key.endsWith('/' + entryKey));
}

/** The memory key an entry's record is stored under. */
export function knowledgeEntryKey(packageId: string, key: string): string {
  return key.startsWith('packages/') ? key : `packages/${packageId}/${key}`;
}

/**
 * Change one entry's visibility: its line in the manifest and its own record. Answers false when the
 * manifest has no such entry, and the writer's refusal when the manifest was not written; nothing is
 * written then.
 */
export async function setKnowledgeEntryVisibility(
  deps: Deps, row: KnowledgeManifestRow, packageId: string, entryKey: string, visibility: string, groupId?: string,
  bound?: KnowledgeWriteBinding,
): Promise<boolean | KnowledgeManifestRefusal> {
  const { storage } = deps;
  const manifest = manifestOf(row.record);
  const entry = findKnowledgeEntry(manifest, entryKey);
  if (!entry) return false;

  const before = entry.visibility;
  entry.visibility = visibility as typeof entry.visibility;
  manifest.updated = new Date().toISOString();
  const refused = await writeManifest(deps, row, packageId, manifest, !!bound);
  if (refused) return refused;

  // Also update the individual entry's memory record visibility, on the record's version
  // (record-cas.ts), so an edit of the entry that lands meanwhile keeps its text. Bound to the version
  // an approval checked, an entry written since is left as it is (security review 2026-12-14).
  const recordKey = knowledgeEntryKey(packageId, entry.key);
  let moved = false as boolean;
  await updateMemoryRecord(storage, row.ownerGaii, recordKey, (entryRecord) => {
    moved = bound?.entryVersion !== undefined && (entryRecord?.version ?? 0) !== bound.entryVersion;
    return entryRecord && !moved
      ? { visibility: entryRecordVisibility(visibility), groupId: visibility === 'group' ? groupId : undefined }
      : UNCHANGED;
  });
  if (moved) {
    // The entry's line goes back to what it said, on the manifest just written, so the package does
    // not name a level its record does not have. Best effort: the record itself was never changed.
    const written = await storage.getMemory(row.ownerGaii, `packages/${packageId}/manifest`);
    const back = written ? manifestOf(written) : null;
    const line = back ? findKnowledgeEntry(back, entryKey) : undefined;
    if (written && back && line) {
      line.visibility = before;
      const undo = await writeManifest(deps, { record: written, ownerGaii: row.ownerGaii }, packageId, back, true);
      if (undo) logger.warn('Knowledge: the entry line was not set back after its record moved', { packageId, entry: entry.key, code: undo.code });
    }
    emitChange('knowledge');
    return changedSince(`the entry ${entry.key}`);
  }
  emitChange('knowledge');
  return true;
}

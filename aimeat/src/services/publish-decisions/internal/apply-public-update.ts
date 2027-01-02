/**
 * @file src/services/publish-decisions/internal/apply-public-update.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The approved grouped request for new content of public items (kind `public-update`,
 *   public-update.ts): one press applies every item.
 *
 *   THE OWNER APPROVED WHAT THEY SAW, ITEM BY ITEM. Each item names the public version its change was
 *   made against (a record's version and digest, a file's row version or creation time). An item whose
 *   public version moved since (the owner or someone else wrote it, deleted it or made it less open) is
 *   left as it is and named in the answer as `skipped`; the others are applied. A memory record is
 *   written as the owner, on that version (a compare-and-swap), keeping the provenance statement the
 *   new value was held with. A file's held bytes replace the public file's content in one write that
 *   lands only on the row version that was checked (replaceStorageFileContent), so a write of the
 *   public file made while the approval runs is never overwritten by the older held change.
 *   When no item could be applied, the request is settled outdated (decide.ts).
 *
 *   The held content is removed by store.ts settlePublishRequest once the request is settled.
 * @structure applyPublicUpdate(ctx, ownerGhii, request)
 * @usage PUBLISH_APPLIERS['public-update'] (appliers.ts)
 * @version-history
 *   2027-01-02 — An approved file names the app that wrote its bytes, or none.
 *   v1.0.3 — 2026-12-26 — A limit on new values made after the change was held does not stop its approval.
 *   v1.0.2 — 2026-12-14 — An applied memory item is marked with the app that wrote the held change
 *     (or with none), not with the mark of the value it replaces (F-e3bb6cd709).
 *   v1.0.1 — 2026-12-13 — A held file is written on the row version that was checked, and answers
 *     outdated when the public file changed in between (was an unconditional upsert).
 *   v1.0.0 — 2026-12-13 — Initial (finding f-portionm2-public-bytes-replace).
 */
import { memoryValueDigest, type PublishApplyResult, type PublishRequest, type PublishStoreCtx } from '../../publish-requests/store.js';
import { namespaceOfOwner } from './apply-memory.js';
import { writeMemoryRecord } from '../../memory/write.js';
import { fileStored } from '../../stored-files/hooks.js';
import { replaceStorageFileContent } from '../../../storage/blob/file-store-wrap.js';
import { emitRecordChange } from '../../event-bus.js';
import { logger } from '../../../utils/logger.js';
import { HELD_OWNER_TAG } from '../../publish-requests/public-update-content.js';
import { heldKeyOf, systemNamespace, type PublicUpdateItem } from '../../publish-requests/public-update-types.js';

type Applied = 'applied' | 'outdated';

/** A held memory value, as public-update.ts stores it. `written_by_app` is absent on a value held before 2026-12-14. */
interface HeldValue { value: unknown; tags?: string[]; ttl_hours?: number | null; provenance_id?: string; written_by_app?: string | null }

async function applyMemoryItem(ctx: PublishStoreCtx, ownerGhii: string, requestId: string, item: PublicUpdateItem): Promise<Applied> {
  const held = (await ctx.storage.getMemory(systemNamespace(ctx.config.nodeId), heldKeyOf(requestId, item)))?.value as HeldValue | undefined;
  if (!held || typeof held !== 'object') return 'outdated';
  const record = await ctx.storage.getMemory(item.namespace, item.key);
  if (!record || record.visibility !== 'public' || record.version !== item.base.version) return 'outdated';
  if (item.base.digest && memoryValueDigest(record.value) !== item.base.digest) return 'outdated';
  const written = await writeMemoryRecord({ storage: ctx.storage, config: ctx.config }, {
    // The owner in person: they approved it.
    principal: ownerGhii, targetGaii: item.namespace, scopes: [], roles: ['owner'],
  }, {
    key: item.key, value: held.value, visibility: 'public',
    tags: Array.isArray(held.tags) ? held.tags : record.tags, ttlHours: held.ttl_hours ?? null,
    expectedVersion: record.version,
    // Its limits were asked when it was written and held.
    restoring: true,
    // The statement made about these bytes when they were written and held stays theirs: the owner's
    // approval makes no new claim about who made them.
    valueUnchanged: true,
    ...(held.provenance_id ? { keptProvenanceId: held.provenance_id } : {}),
    // The same for the app mark: the app that wrote the held bytes, or none when no app wrote them,
    // never the mark of the value they replace (F-e3bb6cd709). A value held before the mark was
    // recorded keeps the record's mark, as it did.
    ...(held.written_by_app !== undefined ? { writtenByApp: held.written_by_app } : {}),
    pipeline: 'rest.publish_request',
  });
  if (!written.ok) {
    if (written.code !== 'VERSION_CONFLICT') logger.warn('Public update: a held record was not applied', { key: item.key, code: written.code });
    return 'outdated';
  }
  return 'applied';
}

async function applyFileItem(ctx: PublishStoreCtx, requestId: string, item: PublicUpdateItem): Promise<Applied> {
  const system = systemNamespace(ctx.config.nodeId);
  const heldKey = heldKeyOf(requestId, item);
  const current = await ctx.storage.getStorageFileMeta(item.namespace, item.key);
  if (!current || current.visibility !== 'public') return 'outdated';
  const moved = item.base.row_version
    ? current.rowVersion !== item.base.row_version
    : current.createdAt !== item.base.created_at;
  if (moved) return 'outdated';
  const held = await ctx.storage.getStorageFile(system, heldKey);
  if (!held) return 'outdated';
  const tags = (held.tags ?? []).filter(t => !t.startsWith(HELD_OWNER_TAG));
  // Written only on the row version checked above: a write of the public file that lands while the
  // held bytes are read is newer than this change, so the item is outdated, never overwritten. The
  // public file keeps its key, level and binding and gets the held bytes, their type, tags and provenance.
  const landed = await replaceStorageFileContent(ctx.storage, item.namespace, item.key,
    { rowVersion: current.rowVersion, blobRef: current.blobRef },
    {
      data: held.data, mimeType: held.mimeType, tags, createdAt: new Date().toISOString(),
      ...(held.aiProvenanceId ? { aiProvenanceId: held.aiProvenanceId } : {}),
      ...(held.writtenByApp ? { writtenByApp: held.writtenByApp } : {}),
    });
  if (!landed) return 'outdated';
  emitRecordChange('files', item.namespace, 'public', 'public');
  emitRecordChange('memory', item.namespace, 'public', 'public');
  fileStored({ storage: ctx.storage, config: ctx.config }, item.namespace, item.key);
  return 'applied';
}

export async function applyPublicUpdate(ctx: PublishStoreCtx, ownerGhii: string, request: PublishRequest): Promise<PublishApplyResult> {
  const items = request.updates ?? [];
  const skipped: string[] = [];
  let applied = 0;
  for (const item of items) {
    if (!namespaceOfOwner(item.namespace, ownerGhii)) { skipped.push(item.key); continue; }
    try {
      const out = item.kind === 'memory'
        ? await applyMemoryItem(ctx, ownerGhii, request.id, item)
        : await applyFileItem(ctx, request.id, item);
      if (out === 'applied') applied++; else skipped.push(item.key);
    } catch (err) {
      logger.warn('Public update: an item could not be applied', { key: item.key, kind: item.kind, error: String(err) });
      skipped.push(item.key);
    }
  }
  if (!applied) return { ok: false, reason: 'every item changed after the request was made' };
  return { ok: true, ...(skipped.length ? { skipped } : {}) };
}

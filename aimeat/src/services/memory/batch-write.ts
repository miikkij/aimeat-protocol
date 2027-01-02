/**
 * @file src/services/memory/batch-write.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Commit accepted batch rows with their provenance; restores retain source attribution.
 * @structure writeMemoryBatch · BatchPublishRequest
 * @version-history
 *   2027-01-02 — Each row an app writes names the app (writtenByApp), as a single write does.
 *   2027-01-02 — A row shared with a workspace the account cannot read is named in `warnings` with
 *     NOT_IN_WORKSPACE, as the single write answers it (services/place/workspace-share-warning.ts).
 *   2026-12-27 A restored row stored without all of its tags is named in `warnings` with TAGS_LEFT_OUT
 *     (utils/memory-tags.ts; security review portion 72/73, 72-4).
 *   2026-12-27 With quota.per_account a batch meets the key limit and the quota of the whole account
 *     (services/quota-record/account-scope.ts; consumer accounts phase 5).
 *   2026-12-26 A row that waits for the owner frees no room for the rows after it: the batch measures with the
 *     same question (`waitsForOwner`) the rows are held by (security review portion 73, F-9eb24b659e).
 *   1.8.0 2026-12-26 A batch that writes a key of a kept skill version is measured with those versions
 *     counted, since the kept total leaves them out (Jouni, 2026-12-26; security review portion 81).
 *   1.7.0 2026-12-22 The batch holds the namespace's write lock, and past two quotas the oldest of the bin
 *     goes (services/quota/room.ts; security review portion 34).
 *   1.6.0 2026-12-22 What is in the bin takes no room from the memory quota (Jouni, 2026-12-22).
 *   1.5.0 2026-12-13 A row with new content for a record that is public already, by a caller the publish
 *     gate asks the owner about, is not stored: it is held in the writer's grouped request, reported
 *     `skipped` and listed in `publishRequests` (publish-requests/public-update.ts; finding
 *     f-portionm2-public-bytes-replace).
 *   1.4.0 2026-10-18 On a node that shows its content to signed-in accounts only, a row raising a
 *     record to public is stored at 'members', before the publish gate, and `warnings` names its key
 *     with PUBLIC_IS_SIGNED_IN_HERE (services/closed-node-level.ts, plan V1.6).
 *   1.3.0 2026-10-18 `publishRequester`: a row that raises a record to public, written by a caller the
 *     node asks the owner about, is stored at the level the record had (a new one: private), and a
 *     request of kind 'memory' is filed for it after the commit (services/memory-publish-gate.ts; plan
 *     doc-mvcn6c7e4e5q, V4). The result lists the requests per key, and the warnings of a request that
 *     could not be filed.
 *   1.2.1 2026-10-08 A row's provenance record states its medium (text or data).
 *   1.2.0 2026-10-08 The import check accepts a source record whose hash matches the value in its
 *     canonical form or in the form it was written in (utils/memory-content.ts), so a backup taken on
 *     Postgres, where JSONB reorders object keys, keeps its provenance on restore (aiprov E4).
 *   1.1.0 2026-09-29 Rows that landed are scheduled for write-time classification
 *     (services/classification/classify-on-write.ts, TARGET-082 V3).
 *   1.0.0 2026-09-27 Share the existing batch storage and provenance services.
 */
import type { Storage, AiProvenanceRecordRow, MemoryRecord } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import type { MemoryDbService, BulkWriteItem, BulkWriteOptions } from '../db/memory-db-service.js';
import { heldBytesFor } from '../quota/quota.js';
import { countsTogether, memoryTotalsOf } from '../quota-record/account-scope.js';
import { batchInMemoryRoom, type RoomWriter } from '../quota/room.js';
import { provenanceForWrite, storeHeldProvenance } from '../ai-provenance/provenance.js';
import { memoryContentBytes, memoryContentHashes } from '../../utils/memory-content.js';
import { mediaKindOfValue } from '../../models/ai-provenance-schemas.js';
import { tagsLeftOutWarning } from '../../utils/memory-tags.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import { appOfWrite } from '../app-record/app-space-identity.js';
import { classifyAfterWrite } from '../classification/classify-on-write.js';
import { isRaiseToPublic } from '../publishing/publish-gate.js';
import type { PublishRequester } from '../publish-requests/store.js';
import { keptMemoryLevel, fileMemoryPublishRequest, type MemoryPublishFiled } from '../memory-gate/publish-gate.js';
import { closedNodeLevel, type ClosedNodeWarning } from '../closed-node-level.js';
import { workspaceShareWarning } from '../place/workspace-share-warning.js';
import { holdMemoryUpdate, memoryContentChanges } from '../publish-requests/public-update.js';

/** One request the batch filed: the key it is about, and the body a door answers for it. */
export type BatchPublishRequest = { key: string } & Extract<MemoryPublishFiled, { ok: true }>['publishRequest'];

export async function writeMemoryBatch(
  deps: { storage: Storage; config: AimeatConfig; memoryDb: MemoryDbService },
  caller: {
    principal: string; targetGaii: string;
    /** The session, which says whether the batch may push deleted records out (quota/room.ts mayEndBinned). Left out: it may not. */
    session?: RoomWriter;
    /**
     * Set when the publish gate asks the owner about this caller (memoryWriterAsk answered 'ask'). A
     * row that raises a record to public then lands at the level the record had and gets a request.
     */
    publishRequester?: PublishRequester;
  },
  items: BulkWriteItem[],
  opts: BulkWriteOptions,
  kind: 'bulk' | 'import',
) {
  const { storage, config, memoryDb } = deps;
  // The app whose grant made the batch: every row it writes, or asks the owner about, carries it.
  const writtenByApp = await appOfWrite(storage, config.nodeId);
  const held: AiProvenanceRecordRow[] = [];
  // The rows the publish gate kept below public, as staged (the same objects the batch stores).
  const keptBelowPublic: MemoryRecord[] = [];
  // The rows whose record is public already and whose new content waits for the owner (not stored).
  const heldBack: Array<{ before: MemoryRecord; record: MemoryRecord }> = [];
  // Whether a row is such a one: new content for a record that is public and stays public, by a caller
  // the publish gate asks the owner about.
  const waitsForOwner = (before: MemoryRecord | undefined, row: Pick<MemoryRecord, 'value' | 'visibility' | 'tags'>): before is MemoryRecord =>
    !!caller.publishRequester && before?.visibility === 'public' && row.visibility === 'public' && memoryContentChanges(before, row.value, row.tags);
  // The rows a closed node stored at 'members' instead of public (closed-node-level.ts).
  const lowered: Array<{ key: string } & ClosedNodeWarning> = [];
  // The rows this batch shares with a workspace anew, by their workspaces: one lookup per share, not per row.
  const sharedAnew = new Map<string, string[]>();
  // The principal is constant for the request. Do not repeat its model lookup for each row.
  let agent: ReturnType<Storage['getAgent']> | undefined;
  const provenanceStorage = new Proxy(storage, {
    get(target, prop) {
      if (prop === 'getAgent') return (principal: string) =>
        principal === caller.principal ? agent ??= target.getAgent(principal) : target.getAgent(principal);
      const value = Reflect.get(target, prop);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const supplied = new Map(items.map(item => [item.key, item.aiProvenanceId]));
  // The whole batch is measured and stored under the namespace's write lock (services/quota/room.ts).
  const atMost = items.reduce((sum, item) => sum + Buffer.byteLength(JSON.stringify(item.value ?? null), 'utf8'), 0);
  const result = await batchInMemoryRoom({ storage, config }, caller.targetGaii, atMost, caller.session ?? null, async (totalAtMost) => {
    // The kept total leaves the versions of published skills out, so a batch that writes such a key
    // answers for them here (services/quota/quota.ts heldBytesFor): an account's own backup may hold some.
    const versions = await heldBytesFor(config, storage, caller.targetGaii, items.map(item => item.key), 0);
    // writeMany measures the one namespace it writes, so what the rest of an account counted together holds
    // is taken from its limits here.
    const rest = countsTogether(config, caller.targetGaii)
      ? await memoryTotalsOf({ storage, config }, caller.targetGaii, caller.targetGaii) : { keys: 0, bytes: 0 };
    const result = await memoryDb.writeMany(caller.targetGaii, items, {
      ...opts,
      // The batch measures against the kept total, which counts the bin; a deleted record makes room at
      // once, as for a single write (services/quota/quota.ts). What other writes are adding now takes room.
      quota: { ...opts.quota, totalQuotaBytes: totalAtMost - versions - rest.bytes, maxKeysPerOwner: opts.quota.maxKeysPerOwner - rest.keys },
      // Asked with the level and the tags writeMany gives the row when the item names none.
      waits: (item, before) => waitsForOwner(before, { value: item.value, visibility: item.visibility ?? 'private', tags: Array.isArray(item.tags) ? item.tags : [] }),
      prepare: async (records, existing) => {
        // The closed node first (plan V1.6): a row raising a record to public on a node that shows its
        // content to signed-in accounts only is stored at 'members', so the gate below sees no raise.
        for (const record of records) {
          const closed = closedNodeLevel(config, record.visibility, 'members' as const, { from: existing.get(record.key)?.visibility });
          if (!closed.warning) continue;
          record.visibility = closed.level;
          delete record.groupId;
          delete record.workspaceRef;
          lowered.push({ key: record.key, ...closed.warning });
        }
        for (const record of records) {
          const before = existing.get(record.key);
          if (record.visibility !== 'workspace' || !record.workspaceRef) continue;
          if (before?.visibility === 'workspace' && before.workspaceRef === record.workspaceRef) continue;
          sharedAnew.set(record.workspaceRef, [...(sharedAnew.get(record.workspaceRef) ?? []), record.key]);
        }
        // The publish gate next, so the provenance surface below describes the level that is stored.
        if (caller.publishRequester) {
          for (const record of records) {
            const before = existing.get(record.key);
            if (!isRaiseToPublic(before?.visibility, record.visibility)) continue;
            const kept = keptMemoryLevel(before);
            record.visibility = kept.visibility;
            if (kept.groupId) record.groupId = kept.groupId; else delete record.groupId;
            if (kept.workspaceRef) record.workspaceRef = kept.workspaceRef; else delete record.workspaceRef;
            keptBelowPublic.push(record);
          }
          // New content for a record that is public already: taken out of the batch and held in the
          // writer's grouped request after the commit (publish-requests/public-update.ts).
          for (const record of [...records]) {
            const before = existing.get(record.key);
            if (!waitsForOwner(before, record)) continue;
            heldBack.push({ before, record });
            records.splice(records.indexOf(record), 1);
          }
        }
        if (opts.prepare) await opts.prepare(records, existing);
        if (writtenByApp) for (const record of records) record.writtenByApp = writtenByApp;
        if (kind === 'import') {
          // Importing is transport, not authorship. A same-node, same-account handle must also
          // describe these bytes. An absent/unverifiable source remains unstated.
          const ids = [...new Set(records.map(row => supplied.get(row.key) ?? existing.get(row.key)?.aiProvenanceId)
            .filter((id): id is string => !!id))];
          const sources = new Map((ids.length ? await storage.getAiProvenanceMany(ids) : []).map(row => [row.id, row]));
          for (const record of records) {
            const id = supplied.get(record.key) ?? existing.get(record.key)?.aiProvenanceId;
            const source = id ? sources.get(id) : undefined;
            // Either hash form matches: the canonical one new records carry, or the as-written one
            // a record minted before 2026-10-08 carries (utils/memory-content.ts).
            if (source?.ownerGhii === ownerGhiiOf(caller.principal)
              && !!source.contentHash && memoryContentHashes(record.value).includes(source.contentHash)) {
              record.aiProvenanceId = source.id;
            }
          }
          return;
        }
        for (const record of records) {
          record.aiProvenanceId = await provenanceForWrite(provenanceStorage, {
            principal: caller.principal, content: memoryContentBytes(record.value),
            mediaKind: mediaKindOfValue(record.value),
            pipeline: 'memory.bulk', surface: { visibility: record.visibility, humanAudience: true },
            labelPolicy: config.aiLabelPublic, nodeId: config.nodeId, baseUrl: config.baseUrl,
            enabled: config.aiProvenance, held,
          });
        }
      },
    });
    await storeHeldProvenance(storage, held);
    return result;
  });
  // A held row stored nothing: it is reported skipped, and its request is in `publishRequests` below.
  const heldKeys = new Set(heldBack.map(h => h.record.key));
  if (heldKeys.size) {
    result.items = result.items.map(r => heldKeys.has(r.key) && r.status === 'updated'
      ? { key: r.key, status: 'skipped' as const, reason: 'public already: the new content waits for the owner (publish_requests)' } : r);
    result.updated = result.items.filter(r => r.status === 'updated').length;
    result.skipped = result.items.filter(r => r.status === 'skipped').length;
  }
  // Write-time classification of every row that landed (TARGET-082 V3): scheduled after the
  // transaction committed, never awaited, and nothing while classification is off.
  if (config.classificationMode !== 'off') {
    const values = new Map(items.map(item => [item.key, item.value]));
    for (const row of result.items) {
      if (row.status === 'created' || row.status === 'updated') {
        classifyAfterWrite({ storage, config }, caller.targetGaii, row.key, values.get(row.key));
      }
    }
  }
  // The requests the publish gate asked for, now that the records they name are committed.
  const publishRequests: BatchPublishRequest[] = [];
  const warnings: Array<{ key: string; code: 'PUBLISH_NOT_ASKED' | 'PUBLIC_IS_SIGNED_IN_HERE' | 'TAGS_LEFT_OUT' | 'NOT_IN_WORKSPACE'; message: string }> = [];
  // Only the rows that landed: a row the batch skipped or refused stored nothing at any level.
  const landed = new Set(result.items.filter(r => r.status === 'created' || r.status === 'updated').map(r => r.key));
  warnings.push(...lowered.filter(w => landed.has(w.key)));
  // Rows landed without all of their tags, and rows held for the owner alike: neither loses a tag in silence.
  const { tagsLeftOut, ...summary } = result;
  warnings.push(...tagsLeftOut.map(t => tagsLeftOutWarning(t.key, t.leftOut, t.sent)));
  for (const [workspaceRef, keys] of sharedAnew) {
    const outside = await workspaceShareWarning({ storage, config }, caller.targetGaii, { visibility: 'workspace', workspaceRef }, null);
    if (outside) warnings.push(...keys.filter(key => landed.has(key)).map(key => ({ key, ...outside })));
  }
  if (caller.publishRequester) {
    for (const record of keptBelowPublic) {
      const filed = await fileMemoryPublishRequest({ storage, config }, caller.publishRequester, record);
      if (filed.ok) publishRequests.push({ key: record.key, ...filed.publishRequest });
      else warnings.push({ key: record.key, ...filed.warning });
    }
    for (const { before, record } of heldBack) {
      const heldProvenance: AiProvenanceRecordRow[] = [];
      // An import is transport, not authorship: its held row carries no new statement.
      const aiProvenanceId = kind === 'import' ? undefined : await provenanceForWrite(provenanceStorage, {
        principal: caller.principal, content: memoryContentBytes(record.value), mediaKind: mediaKindOfValue(record.value),
        pipeline: 'memory.bulk', surface: { visibility: 'public', humanAudience: true },
        labelPolicy: config.aiLabelPublic, nodeId: config.nodeId, baseUrl: config.baseUrl,
        enabled: config.aiProvenance, held: heldProvenance,
      });
      await storeHeldProvenance(storage, heldProvenance);
      const out = await holdMemoryUpdate({ storage, config }, caller.publishRequester, before, {
        value: record.value, tags: record.tags, ttlHours: record.ttlHours ?? null, ...(aiProvenanceId ? { aiProvenanceId } : {}),
        writtenByApp: writtenByApp ?? null,
      });
      if (out.ok) publishRequests.push({ key: record.key, ...out.publishRequest });
      else warnings.push({ key: record.key, code: 'PUBLISH_NOT_ASKED', message: `Not changed, the public version stays: ${out.message}` });
    }
  }
  return { ...summary, publishRequests, warnings };
}

/**
 * @file src/services/publish-requests/public-update.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description New content for a record or a file that is public already, by a caller the node's
 *   publish gate asks the owner about (finding f-portionm2-public-bytes-replace). Every write path
 *   asked the gate only when something became public, so an agent without publish:public could change
 *   the content of anything already public with no request at all.
 *
 *   THE RULE (the developer's choice, 2026-12-13). When the gate asks this caller, the write does not
 *   change the public item: the new content is held, and the caller gets 202 with ONE grouped request
 *   per (owner, asking agent or app). Each further change joins that request; the same key again
 *   replaces its item, the latest wins. A merge patch is a change TO the held value, so it merges onto
 *   the writer's held change of that key (heldMemoryChangeFor) rather than onto the public value, and
 *   a full write replaces it. The owner approves or declines all of them with one press
 *   (decide.ts, apply-public-update.ts). Until then the public version stays as it was. When the gate
 *   allows the caller (the gate off, the owner in person, publish:public, "Allow always"), nothing
 *   changes: the write goes through as before. A write that makes the item less open never waits.
 *
 *   WHERE THE CONTENT WAITS. Under the node's own identity (public-update-types.ts): a memory value as
 *   a record, a file's bytes as a stored file. The owner's lists and key budget see neither. The write
 *   path runs every check the write would have run (schema, label cap, size and quota, provenance)
 *   before it holds anything.
 * @structure publicUpdateAsker · memoryContentChanges · holdMemoryUpdate · holdMemoryMerge ·
 *   heldMemoryChangeFor · holdFileUpdate · pendingPublishRequestFor · sweepPublicUpdates · PublicUpdateHeld ·
 *   PublicMergeHeld · PublicUpdateBody · HeldMemoryChange
 * @usage
 *   const asker = publicUpdateAsker(ctx, caller, app);
 *   if (asker && existing?.visibility === 'public' && visibility === 'public' && memoryContentChanges(existing, value, tags)) {
 *     const held = await holdMemoryUpdate(ctx, asker, { ... });   // 202 with held.publishRequest
 *   }
 * @version-history
 *   2027-01-02 — A held file change keeps the app that wrote it (writtenByApp).
 *   v1.3.2 — 2026-12-26 — A held direct upload over the per-file ceiling stays in its store, as a stored one does.
 *   2026-12-26 — A patch merges onto a held change of the same app, never of another publisher's app of
 *     the same file name (sameRequester, security review portion 76).
 *   v1.3.1 — 2026-12-22 — The sweep reads the request records itself (records.ts); no change here.
 *   v1.3.0 — 2026-12-14 — A held memory change records the app that wrote it (`written_by_app`, null
 *     for a write no app made), so the approval marks the record with the writer's app and not with
 *     the earlier writer's (F-e3bb6cd709).
 *   v1.2.0 — 2026-12-13 — A held item records its preview (the start of the new value, a text file's
 *     start) and a file's media type, for the owner's view.
 *   v1.1.0 — 2026-12-13 — A merge patch merges onto the writer's held change of the key
 *     (heldMemoryChangeFor), and holds only while that held item is unchanged (holdMemoryMerge, the item's
 *     `rev`): two patches in a row lost the first one's fields.
 *   v1.0.0 — 2026-12-13 — Initial (finding f-portionm2-public-bytes-replace).
 */
import { randomUUID } from 'node:crypto';
import type { MemoryRecord, StorageFileRecord } from '../../storage/interface.js';
import type { CallerContext } from '../caller-context.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import { stableStringify } from '../../utils/stable-json.js';
import { updateMemoryRecord } from '../record-cas.js';
import { adoptStorageObject } from '../../storage/blob/file-store-wrap.js';
import { publishAskOf } from './ask.js';
import {
  filePublishRequest, readPublishRequest, putRequest, approveUrl, listPublishRequests,
  memoryValueDigest, requesterName, sameRequester, effectiveState, settlePublishRequest,
  type PublishRequest, type PublishRequester, type PublishStoreCtx,
} from './store.js';
import { inPublishQueue } from './queue.js';
import { refreshPublicUpdateNotice } from './public-update-notice.js';
import { HELD_OWNER_TAG, sweepHeldPublicUpdates } from './public-update-content.js';
import {
  PUBLIC_UPDATE_MAX_ITEMS, heldFileKey, heldMemoryKey, previewOf, publicUpdateItemId, publicUpdateName, publicUpdateTitle,
  systemNamespace, type PublicUpdateItem,
} from './public-update-types.js';

/** How long a held memory value lives at most: the request record's own lifetime (store.ts). */
const HELD_HOURS = 30 * 24;

/** The agent or app the gate asks the owner about, or null when the gate allows this caller (or nobody is there to ask). */
export function publicUpdateAsker(ctx: PublishStoreCtx, caller: CallerContext, app?: string): PublishRequester | null {
  const ask = publishAskOf(ctx, caller, app, { quiet: true });
  return ask.kind === 'ask' ? ask.requester : null;
}

/** Does this write change what a public record says: its value, or its tags when the write names tags? */
export function memoryContentChanges(existing: Pick<MemoryRecord, 'value' | 'tags'>, value: unknown, tags: string[] | undefined): boolean {
  if (stableStringify(existing.value ?? null) !== stableStringify(value ?? null)) return true;
  return Array.isArray(tags) && stableStringify(tags) !== stableStringify(existing.tags ?? []);
}

/** What a write path answers for held content: the same shape as a publish request, with the item count. */
export type PublicUpdateBody = ReturnType<typeof publicUpdateBody>;
export type PublicUpdateHeld =
  | { ok: true; publishRequest: PublicUpdateBody }
  | { ok: false; status: 409; code: 'TOO_MANY_REQUESTS' | 'TOO_MANY_ITEMS'; message: string };
/** What a merge patch's hold answers (holdMemoryMerge): also HELD_CHANGED, when the held change it
 *  merged onto was replaced meanwhile. The patch reads again and merges again. */
export type PublicMergeHeld = PublicUpdateHeld | { ok: false; status: 409; code: 'HELD_CHANGED'; message: string };

/** The revision of a held item, as heldMemoryChangeFor() answers it and holdMemoryUpdate() compares it. */
const revOf = (item: PublicUpdateItem): string => item.rev ?? item.at;

function publicUpdateBody(ctx: PublishStoreCtx, r: PublishRequest, alreadyWaiting: boolean, key: string) {
  const n = r.updates?.length ?? 0;
  const url = approveUrl(ctx.config.baseUrl);
  return {
    request_id: r.id,
    status: 'awaiting_owner' as const,
    kind: r.kind,
    title: r.title,
    expires_at: r.expires_at,
    already_waiting: alreadyWaiting,
    approve_url: url,
    item_count: n,
    next_step: `${key} is public, and its public version stays as it is for now: changing something public takes your owner's approval or the "publish:public" permission. `
      + `Your change waits with ${n === 1 ? 'no other changes' : `${n - 1} other change${n === 2 ? '' : 's'}`} in one request until ${r.expires_at.slice(0, 10)}; your owner approves or declines them all with one press. `
      + `Tell them in one sentence that you want to update ${publicUpdateName(n)} and give them this address: ${url}. `
      + 'Reading the key gives you the public version and `pending_publish_request` until then. You hear the answer as a message with this request id; aimeat_publish_requests reads it at any time.',
  };
}

/**
 * File (or join) the grouped request for one item, and store its content once the request id is known.
 * `put` stores the content at the held key it is given. With `expectRev` (a merge patch), the item is
 * held only while what waits for its key is still the held item of that revision (null: none).
 */
type HeldItemInput = Omit<PublicUpdateItem, 'id' | 'at' | 'rev'>;
function holdItem(ctx: PublishStoreCtx, ownerGhii: string, requester: PublishRequester,
  item: HeldItemInput, put: (heldKey: string) => Promise<void>): Promise<PublicUpdateHeld>;
function holdItem(ctx: PublishStoreCtx, ownerGhii: string, requester: PublishRequester,
  item: HeldItemInput, put: (heldKey: string) => Promise<void>, expectRev: string | null): Promise<PublicMergeHeld>;
async function holdItem(
  ctx: PublishStoreCtx, ownerGhii: string, requester: PublishRequester,
  item: HeldItemInput, put: (heldKey: string) => Promise<void>,
  expectRev?: string | null,
): Promise<PublicMergeHeld> {
  const full: PublicUpdateItem = {
    ...item, id: publicUpdateItemId(item.kind, item.namespace, item.key), at: new Date().toISOString(), rev: randomUUID(),
  };
  const filed = await filePublishRequest(ctx, ownerGhii, {
    kind: 'public-update',
    // The same target for every change by this asker, so the next one finds this request (store.ts fingerprint).
    target: { group: 'public-updates' },
    title: publicUpdateTitle(1),
    name: publicUpdateName(1),
    change: { field: 'content', from: 'public', to: 'public' },
    requested_by: requester,
    updates: [full],
  });
  if (!filed.ok) return { ok: false, status: 409, code: 'TOO_MANY_REQUESTS', message: `${filed.message} The public version stays as it is.` };
  const joined = await inPublishQueue(ctx, ownerGhii, async () => {
    const r = await readPublishRequest(ctx.storage, ownerGhii, filed.request.id);
    if (!r || effectiveState(r) !== 'awaiting_owner') return null;
    const others = (r.updates ?? []).filter(u => u.id !== full.id);
    if (expectRev !== undefined) {
      // A merge onto the held change (or onto the public value, with null) lands only while that is
      // still what waits for this key. `full` itself is in a request the filing above has just made.
      const cur = (r.updates ?? []).find(u => u.id === full.id && u.rev !== full.rev);
      if ((cur ? revOf(cur) : null) !== expectRev) return 'moved' as const;
    }
    if (others.length >= PUBLIC_UPDATE_MAX_ITEMS) return 'full' as const;
    await put(full.kind === 'memory' ? heldMemoryKey(r.id, full.id) : heldFileKey(r.id, full.id));
    const updates = [...others, full];
    const next: PublishRequest = { ...r, updates, title: publicUpdateTitle(updates.length), name: publicUpdateName(updates.length) };
    await putRequest(ctx.storage, ownerGhii, next);
    return next;
  });
  if (joined === 'moved') {
    return { ok: false, status: 409, code: 'HELD_CHANGED', message: 'Your held change to this key was replaced while this one was merged. Read the key and write again.' };
  }
  if (joined === 'full') {
    return { ok: false, status: 409, code: 'TOO_MANY_ITEMS', message: `${PUBLIC_UPDATE_MAX_ITEMS} changes to public items already wait for your owner in one request. The public version stays as it is; write it again once they have answered.` };
  }
  // Decided or expired between the filing and the join: the next filing opens a new request.
  if (!joined) return expectRev === undefined ? holdItem(ctx, ownerGhii, requester, item, put) : holdItem(ctx, ownerGhii, requester, item, put, expectRev);
  if (filed.alreadyWaiting) await refreshPublicUpdateNotice(ctx.storage, ownerGhii, joined, requesterName(requester));
  return { ok: true, publishRequest: publicUpdateBody(ctx, joined, filed.alreadyWaiting, item.key) };
}

/**
 * Hold new content for a public memory record. Called by the write path after every check the write
 * would have run, in place of the write. `existing` is the public record as the change was made against.
 */
export async function holdMemoryUpdate(
  ctx: PublishStoreCtx, requester: PublishRequester, existing: MemoryRecord, change: MemoryChange,
): Promise<PublicUpdateHeld> {
  const [item, put] = memoryItem(ctx, existing, change);
  return holdItem(ctx, ownerGhiiOf(existing.ownerGaii), requester, item, put);
}

/**
 * Hold a merge patch's result for a public memory record: as holdMemoryUpdate, and only while the held
 * change the merge was made onto is still the one waiting (`heldRev`, from heldMemoryChangeFor).
 */
export async function holdMemoryMerge(
  ctx: PublishStoreCtx, requester: PublishRequester, existing: MemoryRecord, change: MemoryChange, heldRev: string | null,
): Promise<PublicMergeHeld> {
  const [item, put] = memoryItem(ctx, existing, change);
  return holdItem(ctx, ownerGhiiOf(existing.ownerGaii), requester, item, put, heldRev);
}

/**
 * The new content of a public memory record, as the write path checked it. `writtenByApp` is the
 * stable id of the app whose grant wrote it, null for a write no app made (MemoryRecord.writtenByApp).
 */
interface MemoryChange { value: unknown; tags: string[]; ttlHours: number | null; aiProvenanceId?: string; writtenByApp?: string | null }

function memoryItem(ctx: PublishStoreCtx, existing: MemoryRecord, change: MemoryChange): [HeldItemInput, (heldKey: string) => Promise<void>] {
  const system = systemNamespace(ctx.config.nodeId);
  const size = Buffer.byteLength(JSON.stringify(change.value ?? null), 'utf8');
  return [{
    kind: 'memory', namespace: existing.ownerGaii, key: existing.key, size,
    preview: previewOf(change.value),
    base: { version: existing.version, digest: memoryValueDigest(existing.value) },
  }, async heldKey => {
    await updateMemoryRecord(ctx.storage, system, heldKey, () => ({
      value: {
        namespace: existing.ownerGaii, key: existing.key, value: change.value, tags: change.tags,
        ttl_hours: change.ttlHours, ...(change.aiProvenanceId ? { provenance_id: change.aiProvenanceId } : {}),
        // The app that wrote these bytes, or null: the approval marks the record with it (apply-public-update.ts).
        written_by_app: change.writtenByApp ?? null,
      },
      visibility: 'private', tags: ['publish-pending'], ttlHours: HELD_HOURS,
    }));
  }];
}

/** A held memory change as a merge patch reads it: the value, tags and lifetime the writer asked for. */
export interface HeldMemoryChange { value: unknown; tags?: string[]; ttl_hours?: number | null }

/**
 * What a merge patch by `requester` merges onto when the public record `existing` already has a change
 * of theirs waiting: the held value, so two patches in a row (`{a:2}`, then `{b:2}`) wait as `{a:2,b:2}`
 * and neither is lost. `rev` names the held item the answer was read from (null: none), and the patch
 * passes it to holdMemoryMerge as `heldRev`, which holds only while that item is still the one waiting.
 * `held` is null when there is no held change, or when the public record moved after it was made (the
 * held change would be skipped as outdated, so the patch merges onto the public value).
 */
export async function heldMemoryChangeFor(
  ctx: PublishStoreCtx, requester: PublishRequester, existing: Pick<MemoryRecord, 'ownerGaii' | 'key' | 'version' | 'value'>,
): Promise<{ rev: string | null; held: HeldMemoryChange | null }> {
  const now = Date.now();
  for (const r of await listPublishRequests(ctx.storage, ownerGhiiOf(existing.ownerGaii))) {
    if (r.kind !== 'public-update' || !sameRequester(r.requested_by, requester) || effectiveState(r, now) !== 'awaiting_owner') continue;
    const item = r.updates?.find(u => u.kind === 'memory' && u.namespace === existing.ownerGaii && u.key === existing.key);
    if (!item) continue;
    const rev = revOf(item);
    if (item.base.version !== existing.version || (item.base.digest && item.base.digest !== memoryValueDigest(existing.value))) {
      return { rev, held: null };
    }
    const held = (await ctx.storage.getMemory(systemNamespace(ctx.config.nodeId), heldMemoryKey(r.id, item.id)))?.value as HeldMemoryChange | undefined;
    return { rev, held: held && typeof held === 'object' && 'value' in held ? held : null };
  }
  return { rev: null, held: null };
}

/**
 * Hold new bytes for a public stored file. `object` names bytes a client already put in a store
 * (a direct upload): the held row adopts that object instead of copying it.
 */
export async function holdFileUpdate(
  ctx: PublishStoreCtx, requester: PublishRequester, existing: StorageFileRecord,
  file: { data?: Buffer; object?: { blobRef: string; size: number }; mimeType: string; tags?: string[]; aiProvenanceId?: string; writtenByApp?: string },
): Promise<PublicUpdateHeld> {
  const ownerGhii = ownerGhiiOf(existing.ownerGaii);
  const size = file.object ? file.object.size : file.data?.length ?? 0;
  return holdItem(ctx, ownerGhii, requester, {
    kind: 'file', namespace: existing.ownerGaii, key: existing.key, size, mime_type: file.mimeType,
    // A text file's start reads like a record's; other bytes are named by their type and size.
    ...(file.data && /^text\/|json|xml|csv|markdown/.test(file.mimeType) ? { preview: previewOf(file.data.toString('utf8')) } : {}),
    base: { created_at: existing.createdAt, ...(existing.rowVersion ? { row_version: existing.rowVersion } : {}) },
  }, async heldKey => {
    const row: StorageFileRecord = {
      key: heldKey, ownerGaii: systemNamespace(ctx.config.nodeId), visibility: 'private',
      mimeType: file.mimeType, size, data: file.data ?? Buffer.alloc(0),
      // The account it belongs to (for the sweep and the erasure) and the tags the write named.
      tags: [`${HELD_OWNER_TAG}${ownerGhii}`, ...(file.tags ?? [])],
      createdAt: new Date().toISOString(),
      ...(file.aiProvenanceId ? { aiProvenanceId: file.aiProvenanceId } : {}),
      // The app that wrote these bytes: the approval marks the public file with it (apply-public-update.ts).
      ...(file.writtenByApp ? { writtenByApp: file.writtenByApp } : {}),
    };
    // Over the per-file ceiling the bytes stay in the store, as for a file that is stored at once (stored-files/write.ts).
    if (file.object) await adoptStorageObject(ctx.storage, row, file.object.blobRef, { maxDatabaseBytes: ctx.config.storageMaxFileSizeMb * 1024 * 1024 });
    else await ctx.storage.createStorageFile(row);
  });
}

/**
 * The scheduled sweep (the gate-expiry job, services/core-jobs/core-jobs.ts): a grouped request past its expiry
 * is settled expired, which removes its held content and tells the one who asked, and a held file
 * whose request is gone or decided is removed (public-update-content.ts).
 */
export async function sweepPublicUpdates(ctx: PublishStoreCtx): Promise<number> {
  return sweepHeldPublicUpdates(ctx, async (ownerGhii, requestId) => {
    await inPublishQueue(ctx, ownerGhii, async () => {
      const r = await readPublishRequest(ctx.storage, ownerGhii, requestId);
      if (r && r.state === 'awaiting_owner' && effectiveState(r) === 'expired') {
        await settlePublishRequest(ctx, ownerGhii, r, 'expired', { by: null });
      }
    });
  });
}

/**
 * The request a reader's own held change of this public record waits in, so an agent reading its key
 * after a 202 knows its write was not lost. Null for anything else; asked only of a public record read
 * by an agent or an app, so the owner's own reads cost nothing.
 */
export async function pendingPublishRequestFor(
  ctx: PublishStoreCtx, readerPrincipal: string, record: Pick<MemoryRecord, 'ownerGaii' | 'key' | 'visibility'>,
  kind: PublicUpdateItem['kind'] = 'memory',
): Promise<string | null> {
  if (record.visibility !== 'public' || !readerPrincipal.includes('#')) return null;
  const now = Date.now();
  for (const r of await listPublishRequests(ctx.storage, ownerGhiiOf(record.ownerGaii))) {
    if (r.kind !== 'public-update' || r.requested_by.principal !== readerPrincipal || effectiveState(r, now) !== 'awaiting_owner') continue;
    if (r.updates?.some(u => u.kind === kind && u.namespace === record.ownerGaii && u.key === record.key)) return r.id;
  }
  return null;
}

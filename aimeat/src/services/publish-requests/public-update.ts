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
 *   replaces its item, the latest wins. The owner approves or declines all of them with one press
 *   (decide.ts, apply-public-update.ts). Until then the public version stays as it was. When the gate
 *   allows the caller (the gate off, the owner in person, publish:public, "Allow always"), nothing
 *   changes: the write goes through as before. A write that makes the item less open never waits.
 *
 *   WHERE THE CONTENT WAITS. Under the node's own identity (public-update-types.ts): a memory value as
 *   a record, a file's bytes as a stored file. The owner's lists and key budget see neither. The write
 *   path runs every check the write would have run (schema, label cap, size and quota, provenance)
 *   before it holds anything.
 * @structure publicUpdateAsker · memoryContentChanges · holdMemoryUpdate · holdFileUpdate ·
 *   pendingPublishRequestFor · sweepPublicUpdates · PublicUpdateHeld · PublicUpdateBody
 * @usage
 *   const asker = publicUpdateAsker(ctx, caller, app);
 *   if (asker && existing?.visibility === 'public' && visibility === 'public' && memoryContentChanges(existing, value, tags)) {
 *     const held = await holdMemoryUpdate(ctx, asker, { ... });   // 202 with held.publishRequest
 *   }
 * @version-history
 *   v1.0.0 — 2026-12-13 — Initial (finding f-portionm2-public-bytes-replace).
 */
import type { MemoryRecord, StorageFileRecord } from '../../storage/interface.js';
import type { CallerContext } from '../caller-context.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import { stableStringify } from '../../utils/stable-json.js';
import { updateMemoryRecord } from '../record-cas.js';
import { adoptStorageObject } from '../../storage/blob/file-store-wrap.js';
import { publishAskOf } from './ask.js';
import {
  filePublishRequest, readPublishRequest, putRequest, inPublishQueue, approveUrl, listPublishRequests,
  memoryValueDigest, requesterName, effectiveState, settlePublishRequest, publishRequestKey,
  type PublishRequest, type PublishRequester, type PublishStoreCtx,
} from './store.js';
import { refreshPublicUpdateNotice } from './public-update-notice.js';
import { HELD_OWNER_TAG, sweepHeldPublicUpdates } from './public-update-content.js';
import {
  PUBLIC_UPDATE_MAX_ITEMS, heldFileKey, heldMemoryKey, publicUpdateItemId, publicUpdateName, publicUpdateTitle,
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
 * `put` stores the content at the held key it is given.
 */
async function holdItem(
  ctx: PublishStoreCtx, ownerGhii: string, requester: PublishRequester,
  item: Omit<PublicUpdateItem, 'id' | 'at'>, put: (heldKey: string) => Promise<void>,
): Promise<PublicUpdateHeld> {
  const full: PublicUpdateItem = { ...item, id: publicUpdateItemId(item.kind, item.namespace, item.key), at: new Date().toISOString() };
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
  const joined = await inPublishQueue(ownerGhii, async () => {
    const r = await readPublishRequest(ctx.storage, ownerGhii, filed.request.id);
    if (!r || effectiveState(r) !== 'awaiting_owner') return null;
    const others = (r.updates ?? []).filter(u => u.id !== full.id);
    if (others.length >= PUBLIC_UPDATE_MAX_ITEMS) return 'full' as const;
    await put(full.kind === 'memory' ? heldMemoryKey(r.id, full.id) : heldFileKey(r.id, full.id));
    const updates = [...others, full];
    const next: PublishRequest = { ...r, updates, title: publicUpdateTitle(updates.length), name: publicUpdateName(updates.length) };
    await putRequest(ctx.storage, ownerGhii, next);
    return next;
  });
  if (joined === 'full') {
    return { ok: false, status: 409, code: 'TOO_MANY_ITEMS', message: `${PUBLIC_UPDATE_MAX_ITEMS} changes to public items already wait for your owner in one request. The public version stays as it is; write it again once they have answered.` };
  }
  // Decided or expired between the filing and the join: the next filing opens a new request.
  if (!joined) return holdItem(ctx, ownerGhii, requester, item, put);
  if (filed.alreadyWaiting) await refreshPublicUpdateNotice(ctx.storage, ownerGhii, joined, requesterName(requester));
  return { ok: true, publishRequest: publicUpdateBody(ctx, joined, filed.alreadyWaiting, item.key) };
}

/**
 * Hold new content for a public memory record. Called by the write path after every check the write
 * would have run, in place of the write. `existing` is the public record as the change was made against.
 */
export async function holdMemoryUpdate(
  ctx: PublishStoreCtx, requester: PublishRequester, existing: MemoryRecord,
  change: { value: unknown; tags: string[]; ttlHours: number | null; aiProvenanceId?: string },
): Promise<PublicUpdateHeld> {
  const system = systemNamespace(ctx.config.nodeId);
  const size = Buffer.byteLength(JSON.stringify(change.value ?? null), 'utf8');
  return holdItem(ctx, ownerGhiiOf(existing.ownerGaii), requester, {
    kind: 'memory', namespace: existing.ownerGaii, key: existing.key, size,
    base: { version: existing.version, digest: memoryValueDigest(existing.value) },
  }, async heldKey => {
    await updateMemoryRecord(ctx.storage, system, heldKey, () => ({
      value: {
        namespace: existing.ownerGaii, key: existing.key, value: change.value, tags: change.tags,
        ttl_hours: change.ttlHours, ...(change.aiProvenanceId ? { provenance_id: change.aiProvenanceId } : {}),
      },
      visibility: 'private', tags: ['publish-pending'], ttlHours: HELD_HOURS,
    }));
  });
}

/**
 * Hold new bytes for a public stored file. `object` names bytes a client already put in a store
 * (a direct upload): the held row adopts that object instead of copying it.
 */
export async function holdFileUpdate(
  ctx: PublishStoreCtx, requester: PublishRequester, existing: StorageFileRecord,
  file: { data?: Buffer; object?: { blobRef: string; size: number }; mimeType: string; tags?: string[]; aiProvenanceId?: string },
): Promise<PublicUpdateHeld> {
  const ownerGhii = ownerGhiiOf(existing.ownerGaii);
  const size = file.object ? file.object.size : file.data?.length ?? 0;
  return holdItem(ctx, ownerGhii, requester, {
    kind: 'file', namespace: existing.ownerGaii, key: existing.key, size,
    base: { created_at: existing.createdAt, ...(existing.rowVersion ? { row_version: existing.rowVersion } : {}) },
  }, async heldKey => {
    const row: StorageFileRecord = {
      key: heldKey, ownerGaii: systemNamespace(ctx.config.nodeId), visibility: 'private',
      mimeType: file.mimeType, size, data: file.data ?? Buffer.alloc(0),
      // The account it belongs to (for the sweep and the erasure) and the tags the write named.
      tags: [`${HELD_OWNER_TAG}${ownerGhii}`, ...(file.tags ?? [])],
      createdAt: new Date().toISOString(),
      ...(file.aiProvenanceId ? { aiProvenanceId: file.aiProvenanceId } : {}),
    };
    if (file.object) await adoptStorageObject(ctx.storage, row, file.object.blobRef);
    else await ctx.storage.createStorageFile(row);
  });
}

/**
 * The scheduled sweep (the gate-expiry job, services/core-jobs.ts): a grouped request past its expiry
 * is settled expired, which removes its held content and tells the one who asked, and a held file
 * whose request is gone or decided is removed (public-update-content.ts).
 */
export async function sweepPublicUpdates(ctx: PublishStoreCtx): Promise<number> {
  return sweepHeldPublicUpdates(ctx, publishRequestKey, async (ownerGhii, requestId) => {
    await inPublishQueue(ownerGhii, async () => {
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

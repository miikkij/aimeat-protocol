/**
 * @file src/services/publish-requests/public-update-content.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The held content of a grouped request for new content of public items (kind
 *   `public-update`, public-update.ts): removing it when the request ends, when the owner's account is
 *   erased, and in the scheduled sweep that catches a request nobody opened again.
 *
 *   HOW IT GOES STALE. A held memory value carries the request record's own lifetime (30 days), so the
 *   memory TTL removes it even when nothing else does. A held file has no lifetime of its own: the
 *   decision, the expiry and the erasure remove it, and sweepHeldPublicUpdates() (the gate-expiry job,
 *   services/core-jobs/core-jobs.ts) removes every held file whose request no longer waits.
 *
 *   A leaf module: it reads a request record through records.ts and does not import store.ts, which
 *   imports it.
 * @structure dropHeldContent · dropHeldItem · heldContentOfOwner · dropHeldContentOfOwner ·
 *   sweepHeldPublicUpdates · HELD_OWNER_TAG
 * @usage await dropHeldContent(ctx, request.id);
 * @version-history
 *   2026-12-22 — The requests are read through records.ts: a record an account wrote in its own memory
 *     could name another account's request, whose held content its export then showed and its erasure
 *     removed (security review portion 31, LEAD-publish-request-record).
 *   2026-12-13 — heldContentOfOwner: what dropHeldContentOfOwner removes, for the account's data export.
 *   v1.0.0 — 2026-12-13 — Initial (finding f-portionm2-public-bytes-replace).
 */
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { logger } from '../../utils/logger.js';
import { listRequestRecords, readRequestRecord } from './records.js';
import {
  HELD_FILE_ROOT, heldFilePrefix, heldKeyOf, heldMemoryPrefix, systemNamespace, type PublicUpdateItem,
} from './internal/public-update-types.js';

type Ctx = { storage: Storage; config: Pick<AimeatConfig, 'nodeId'> };

/** The tag a held file carries with its owner's GHII, so the sweep finds the request it belongs to. */
export const HELD_OWNER_TAG = 'publish-pending-owner:';

/** Remove one item's held content (a memory value or a file). Best-effort: a failure is logged. */
export async function dropHeldItem(ctx: Ctx, requestId: string, item: Pick<PublicUpdateItem, 'kind' | 'id'>): Promise<void> {
  const ns = systemNamespace(ctx.config.nodeId);
  const held = heldKeyOf(requestId, item);
  try {
    if (item.kind === 'memory') await ctx.storage.deleteMemory(ns, held);
    else await ctx.storage.deleteStorageFile(ns, held);
  } catch (err) {
    logger.warn('Public update: a held item could not be removed', { held, error: String(err) });
  }
}

/** Remove every held value and file of one request, found by the request's key prefix. */
export async function dropHeldContent(ctx: Ctx, requestId: string): Promise<number> {
  const ns = systemNamespace(ctx.config.nodeId);
  let n = 0;
  try {
    for (const row of await ctx.storage.listMemory(ns, { prefix: heldMemoryPrefix(requestId) })) {
      if (await ctx.storage.deleteMemory(ns, row.key)) n++;
    }
    for (;;) {
      const files = await ctx.storage.listStorageFilesPage(ns, { prefix: heldFilePrefix(requestId), limit: 200 });
      if (!files.length) break;
      for (const f of files) if (await ctx.storage.deleteStorageFile(ns, f.key)) n++;
      if (files.length < 200) break;
    }
  } catch (err) {
    logger.warn('Public update: the held content of a request could not be removed', { request: requestId, error: String(err) });
  }
  return n;
}

/** A request record of the grouped kind, read from its stored value. */
function groupedRequestOf(value: unknown): { id: string; state: string; expires_at: string } | null {
  const v = value as { kind?: unknown; id?: unknown; state?: unknown; expires_at?: unknown } | null;
  return v && v.kind === 'public-update' && typeof v.id === 'string'
    ? { id: v.id, state: String(v.state ?? ''), expires_at: String(v.expires_at ?? '') } : null;
}

/** One held item of the person's waiting requests, as their data export gives it. */
export interface HeldItemOfOwner {
  request: string;
  kind: 'memory' | 'file';
  key: string;
  /** A held memory value; a file is named with its size, as the export names every file. */
  value?: unknown;
  size?: number;
  mime_type?: string;
  created_at: string;
}

/**
 * The held content of every grouped request the account's records name: what dropHeldContentOfOwner
 * removes, read by the same keys, for the account's data export. The new content is the person's (their
 * agents and apps wrote it); it waits under the node's identity only until the person decides.
 */
export async function heldContentOfOwner(ctx: Ctx, ownerGhii: string): Promise<HeldItemOfOwner[]> {
  const ns = systemNamespace(ctx.config.nodeId);
  const out: HeldItemOfOwner[] = [];
  for (const value of await listRequestRecords(ctx.storage, ownerGhii)) {
    const r = groupedRequestOf(value);
    if (!r) continue;
    for (const held of await ctx.storage.listMemory(ns, { prefix: heldMemoryPrefix(r.id) })) {
      out.push({ request: r.id, kind: 'memory', key: held.key, value: held.value, created_at: held.createdAt });
    }
    for (let after: string | undefined; ;) {
      const files = await ctx.storage.listStorageFilesPage(ns, { prefix: heldFilePrefix(r.id), limit: 200, ...(after ? { after } : {}) });
      for (const f of files) out.push({ request: r.id, kind: 'file', key: f.key, size: f.size, mime_type: f.mimeType, created_at: f.createdAt });
      if (files.length < 200) break;
      after = files[files.length - 1].key;
    }
  }
  return out;
}

/**
 * The erasure of an account (services/owner/erasure.ts): the held content of every grouped request the
 * account's records name, whatever its state, and every held file tagged with the account.
 */
export async function dropHeldContentOfOwner(ctx: Ctx, ownerGhii: string): Promise<number> {
  let n = 0;
  for (const value of await listRequestRecords(ctx.storage, ownerGhii)) {
    const r = groupedRequestOf(value);
    if (r) n += await dropHeldContent(ctx, r.id);
  }
  // A held file whose request record is already gone still names its account in a tag.
  const ns = systemNamespace(ctx.config.nodeId);
  let after: string | undefined;
  for (;;) {
    const files = await ctx.storage.listStorageFilesPage(ns, { prefix: HELD_FILE_ROOT, limit: 200, ...(after ? { after } : {}) });
    for (const f of files) {
      if (f.tags?.includes(`${HELD_OWNER_TAG}${ownerGhii}`) && await ctx.storage.deleteStorageFile(ns, f.key)) n++;
    }
    if (files.length < 200) break;
    after = files[files.length - 1].key;
  }
  return n;
}

/**
 * The scheduled sweep: a held file whose request is gone, decided or past its expiry is removed (an
 * expired request is settled by `settleExpired`, which removes its content and tells the one who
 * asked). Answers how many held files it removed.
 */
export async function sweepHeldPublicUpdates(
  ctx: Ctx, settleExpired: (ownerGhii: string, requestId: string) => Promise<void>,
): Promise<number> {
  const ns = systemNamespace(ctx.config.nodeId);
  const now = Date.now();
  const seen = new Map<string, boolean>();
  let removed = 0;
  let after: string | undefined;
  for (;;) {
    const files = await ctx.storage.listStorageFilesPage(ns, { prefix: HELD_FILE_ROOT, limit: 200, ...(after ? { after } : {}) });
    for (const f of files) {
      const requestId = f.key.slice(HELD_FILE_ROOT.length).split('/')[0] ?? '';
      const owner = f.tags?.find(t => t.startsWith(HELD_OWNER_TAG))?.slice(HELD_OWNER_TAG.length) ?? '';
      let waiting = seen.get(requestId);
      if (waiting === undefined) {
        const r = owner ? groupedRequestOf(await readRequestRecord(ctx.storage, owner, requestId)) : null;
        waiting = !!r && r.state === 'awaiting_owner' && Date.parse(r.expires_at) > now;
        if (r && r.state === 'awaiting_owner' && !waiting) await settleExpired(owner, requestId);
        seen.set(requestId, waiting);
      }
      if (!waiting) {
        try {
          if (await ctx.storage.deleteStorageFile(ns, f.key)) removed++;
        } catch (err) {
          logger.warn('Public update: the sweep could not remove a held file; it tries again next time', { key: f.key, error: String(err) });
        }
      }
    }
    if (files.length < 200) break;
    after = files[files.length - 1].key;
  }
  return removed;
}

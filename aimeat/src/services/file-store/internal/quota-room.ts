/**
 * @file src/services/file-store/internal/quota-room.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How many more bytes the storage quota lets each account keep on the node, while one run brings
 *   files there from the people's own stores. A file in a person's own store is outside that quota
 *   (quota-record/account-scope.ts countedFileBytes), so it is asked when the file comes to the node: the
 *   account's own number when the operator gave it one, and the whole account's with quota.per_account, as at
 *   an upload. The numbers are read once per run and the bytes in use grow with each file that moved.
 * @structure QuotaRoom · mbSetting · quotaRooms
 * @usage const room = await rooms.of(file.ownerGaii); … rooms.took(file.ownerGaii, file.size);
 * @version-history
 *   v1.0.0 — 2026-12-28 — Out of file-store-return.ts, with the account's own number (security review portion 87).
 */
import { fileBytesOf, quotaKeyOf } from '../../quota-record/account-scope.js';
import { limitsFor } from '../../quota-record/own-limits.js';
import type { FileStoreCtx } from '../owner-file-store.js';

const MB = 1024 * 1024;

/** A setting in megabytes as bytes; Infinity when the config has no such number. */
export const mbSetting = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v * MB : Infinity);

export interface QuotaRoom {
  /** The bytes the quota of this principal still has room for; Infinity without a quota. */
  of(ownerGaii: string): Promise<number>;
  /** A file of this principal moved to the node. */
  took(ownerGaii: string, bytes: number): void;
}

export function quotaRooms(ctx: FileStoreCtx): QuotaRoom {
  const quotas = new Map<string, number>();
  const used = new Map<string, number>();
  const keyOf = (ownerGaii: string): string => (ctx.config ? quotaKeyOf(ctx.config, ownerGaii) : ownerGaii);
  return {
    async of(ownerGaii) {
      const key = keyOf(ownerGaii);
      let quota = quotas.get(key);
      if (quota === undefined) quotas.set(key, quota = ctx.config ? mbSetting((await limitsFor(ctx, ownerGaii)).storageQuotaMb) : Infinity);
      if (quota === Infinity) return Infinity;
      let inUse = used.get(key);
      if (inUse === undefined) used.set(key, inUse = await fileBytesOf(ctx, ownerGaii));
      return quota - inUse;
    },
    took(ownerGaii, bytes) {
      const key = keyOf(ownerGaii);
      const inUse = used.get(key);
      if (inUse !== undefined) used.set(key, inUse + bytes);
    },
  };
}

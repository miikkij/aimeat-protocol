/**
 * @file src/services/workspace/holder-write.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Write a record of a workspace that is there, under the identity that holds it now. An admin
 *   or a member may change a workspace at the moment its creator's account is erased. The erasure moves the
 *   workspace to the organism (services/workspace/place-held.ts) and releases the creator's name for reuse.
 *   A write with the holder read at the start of the request would give the record to the next account of
 *   that name, and the organism would keep the old one.
 *
 *   So the holder is read again in the write itself, with the account behind it held against its erasure
 *   (storage/account-hold.ts). The change is not refused: whoever makes it is still there, and the organism
 *   holds the record, as it holds the workspace's other ones.
 *
 *   A NEW workspace is written for its maker and has no registration yet: provision.ts and import.ts store
 *   nothing when the maker's account is gone (services/account/late-write.ts accountsNow).
 * @structure writeAsHolder(storage, at, holderOf, write)
 * @usage
 *   const out = await writeAsHolder(storage, { orgId, ws }, reg => reg.record.ownerGaii, holder => storage.setSchema({ …, lockedBy: holder }));
 *   if (!out) throw new WorkspaceMetaError('WS_NOT_FOUND', 'Workspace not found');
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 59).
 */
import type { Storage } from '../../storage/interface.js';
import { holdOn } from '../account/late-write.js';
import { findWorkspaceRegistration, type WorkspaceRegistration } from '../place/meta-read.js';

/** How often the holder may change under one call. An erasure or a departure changes it once, to the organism. */
const HOLDER_ATTEMPTS = 4;

/**
 * Run `write` for the holder that `holderOf` names, while that is who holds the record. `holderOf` reads the
 * holder from the workspace's registration or from the stored record; it is asked before the hold and again
 * inside it. `write` makes storage calls only and may run twice (storage/account-hold.ts). Null: the
 * workspace was removed meanwhile, and nothing was written.
 */
export async function writeAsHolder<T>(
  storage: Storage, at: { orgId: string; ws: string },
  holderOf: (registration: WorkspaceRegistration) => string | Promise<string>, write: (holder: string) => Promise<T>,
): Promise<{ value: T } | null> {
  for (let attempt = 0; attempt < HOLDER_ATTEMPTS; attempt++) {
    const seen = await findWorkspaceRegistration(storage, at.orgId, at.ws);
    if (!seen) return null;
    const holder = await holderOf(seen);
    const { accounts } = holdOn([holder], async () => null);
    const out = await storage.withAccounts(accounts, async () => {
      const now = await findWorkspaceRegistration(storage, at.orgId, at.ws);
      if (!now || await holderOf(now) !== holder) return null;
      return { value: await write(holder) };
    });
    if (out) return out;
  }
  throw new Error(`The holder of workspace ${at.ws} changed under every attempt to write its record; try again`);
}

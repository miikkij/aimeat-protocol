/**
 * @file src/services/cortex/internal/create-placed.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The insert of a new cortex record, for the two paths that make one (installCortex and
 *   upsertCortex). The record was given its name before (services/component-address/address.ts
 *   placeCortexInstall), and another install can take that name in between. The insert is the check that
 *   cannot be raced: a cortex it refuses is placed once more by the same rule, so two accounts that
 *   install one free name at the same moment both get one, as writeExtensionRecord does for extensions.
 *
 *   The insert holds the installing account (services/account/late-write.ts): one erased meanwhile stores
 *   nothing, and AccountGoneError is thrown to the caller, which frees the reserved name `ext.name`.
 * @structure createPlacedCortex(deps, installer, ext, accounts, mark?) → the record and its notice, or the refusal
 * @usage const made = await createPlacedCortex(deps, { owner, operator }, ext, accounts);
 * @version-history
 *   v1.2.0 — 2026-12-26 — `mark`: a cortex restored from an app backup keeps the backup's own (security
 *     review portion 63).
 *   v1.1.0 — 2026-12-26 — The insert holds the installing account (security review portion 60).
 *   v1.0.0 — 2026-12-26 — Initial (consumer accounts phase 1, row 3).
 */
import type { AimeatConfig } from '../../../config.js';
import type { CortexExtensionRecord, Storage } from '../../../storage/interface.js';
import type { AccountsNow } from '../../account/late-write.js';
import { placeCortexInstall, type Installer } from '../../component-address/address.js';
import { cortexInstallRefusal, releaseInstallReservation } from '../../quota/install-quotas.js';
import { newCortexMark } from '../parts.js';

/** A third collision means the installer's own account is installing it at the same moment too. */
const PLACE_ATTEMPTS = 3;

export type CreatedCortex =
  | { ok: true; record: CortexExtensionRecord; /** Set when it was placed again: where it is now. */ notice: string | null }
  | { ok: false; status: number; code: string; message: string };

/**
 * Insert `ext` under the name it has. Sets `ext.name` when it was placed again. `mark`: whether its parts
 * take its visibility, which the node's setting decides for a new cortex and a backup for a restored one.
 */
export async function createPlacedCortex(
  deps: { storage: Storage; config: AimeatConfig }, installer: Installer, ext: CortexExtensionRecord, accounts: AccountsNow,
  mark: { partsFollowVisibility?: boolean } = newCortexMark(deps.config),
): Promise<CreatedCortex> {
  const { storage } = deps;
  let notice: string | null = null;
  for (let attempt = 0; attempt < PLACE_ATTEMPTS; attempt++) {
    try {
      return { ok: true, record: await accounts.write(() => storage.createCortexExtension({ ...ext, ...mark })), notice };
    } catch (err) {
      if (!(err as Error).message?.includes('already exists')) throw err;
    }
    const taken = ext.name;
    await releaseInstallReservation(storage, 'cortex', taken);
    const place = await placeCortexInstall(storage, installer, ext);
    if (place.existing || place.name === taken) break;
    notice = place.notice;
    const overQuota = await cortexInstallRefusal(deps, true, { owner: installer.owner, isOperator: installer.operator === true }, { reserve: place.name });
    if (overQuota) return { ok: false, ...overQuota };
  }
  return { ok: false, status: 409, code: 'CONFLICT', message: `Extension "${ext.name}" is already installed` };
}

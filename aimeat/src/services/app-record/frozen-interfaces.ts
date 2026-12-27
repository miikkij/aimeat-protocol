/**
 * @file src/services/app-record/frozen-interfaces.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The copy of a pinned interface version that a contract is held to.
 *
 *   An interface version (./tool-interfaces.ts) is a public record in the seller's own memory, so that a
 *   buyer can read the schema they integrate against. The seller in person can write that key, so the
 *   record a contract names could be written again after the sale: a data package contract then covered
 *   other versions than the ones that were bought (or none), and an app tool contract ran another
 *   capability. The first copy of every version is therefore kept in the account's service namespace
 *   (services/service-records.ts), where only the node writes, and every read of a version answers from
 *   there. The public record stays as it was, for reading.
 *
 *   WHAT EXISTED BEFORE. freezeInterfaceVersionsOnce copies every stored version once, before the node
 *   serves, so a contract signed earlier is held to the version as it stood at the update.
 * @structure frozenInterface · freezeInterface · freezeInterfaceVersionsOnce
 * @usage const v = (await frozenInterface(storage, providerGhii, key)) ?? await freezeInterface(storage, providerGhii, key, stored);
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 36, lead on apptool.iface).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { listAllMemoryPages } from '../../storage/memory-pages.js';
import { isValidGHII, ownerGhiiOf } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { claimOnceOnlyStep } from '../once-only-step.js';
import { serviceRecords } from '../service-records.js';
import type { AppToolInterface } from './tool-interfaces.js';

/** The key prefix of the public records, and of the copies in the service namespace. */
const PUBLIC_PREFIX = 'apptool.iface.';
const records = (storage: Storage) => serviceRecords<AppToolInterface>(storage, 'apptool-iface.');
const FREEZE_STEP = 'migrations.apptool-iface-frozen';

/** The account whose service namespace keeps a provider's versions; null for an identity that has none. */
function holderOf(providerGhii: string): string | null {
  const owner = ownerGhiiOf(providerGhii);
  return isValidGHII(owner) ? owner : null;
}

/** The kept copy of the version stored under `key` (`apptool.iface.<hash>.v<n>`), or null when there is none yet. */
export async function frozenInterface(storage: Storage, providerGhii: string, key: string): Promise<AppToolInterface | null> {
  const holder = holderOf(providerGhii);
  return holder ? records(storage).get(holder, key.slice(PUBLIC_PREFIX.length)) : null;
}

/** Keep `value` as the version under `key` and answer what is kept: the first copy stays, whoever asks again. */
export async function freezeInterface(storage: Storage, providerGhii: string, key: string, value: AppToolInterface): Promise<AppToolInterface> {
  const holder = holderOf(providerGhii);
  if (!holder) return value;
  if (await records(storage).create(holder, key.slice(PUBLIC_PREFIX.length), value)) return value;
  return (await frozenInterface(storage, providerGhii, key)) ?? value;
}

/** Copy every interface version stored before this rule, once per node. */
export async function freezeInterfaceVersionsOnce(storage: Storage, config: Pick<AimeatConfig, 'nodeId'>): Promise<number | null> {
  const claim = await claimOnceOnlyStep(storage, `system@${config.nodeId}`, FREEZE_STEP);
  if (!claim) return null;
  try {
    let kept = 0;
    for (const row of (await listAllMemoryPages(storage, { prefix: PUBLIC_PREFIX })).items) {
      const v = row.value as AppToolInterface | null;
      if (!/\.v\d+$/.test(row.key) || !v || typeof v.ifaceVersion !== 'number') continue;
      await freezeInterface(storage, row.ownerGaii, row.key, v);
      kept++;
    }
    await claim.finish({ at: new Date().toISOString(), kept });
    if (kept) logger.info(`[exchange] ${kept} pinned interface versions are kept for the contracts that name them`);
    return kept;
  } catch (err) {
    await claim.release();
    throw err;
  }
}

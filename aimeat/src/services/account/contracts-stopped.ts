/**
 * @file src/services/account/contracts-stopped.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Did the operator stop the paid contracts of a closed account? (Jouni, 2026-12-22)
 *
 *   A PAID CONTRACT RUNS TO ITS END although the seller's account is closed: the buyer has paid, and the
 *   data and the extension are on this node. An account is closed by the operator, by an organisation's
 *   directory, by the end of an outsider's term or by the person's home node, and three of the four have
 *   nothing to do with what was sold. What takes new money for the closed seller is a new sale and is
 *   refused (deactivatedSince in ./deactivated.ts; commerce/seller-open.ts).
 *
 *   THE STOP IS A SEPARATE CHOICE of the operator, for an account closed for abuse: with it on, every
 *   call by a contract that costs its buyer something is refused with ACCOUNT_DISABLED, nothing counted
 *   or charged. It is off unless the operator sets it, at the closing or later while the account is
 *   closed (services/owner/lifecycle.ts), and no other closing sets it. The buyers are told once per
 *   closing (./contracts-stopped-notice.ts).
 *
 *   IT BELONGS TO ONE CLOSING. The record names the closing it was made for (the account's disabledAt), so
 *   an account opened again by anyone has no stop, and the next closing starts without one. It is kept in
 *   the account's service namespace (services/service-records.ts), which the account cannot write and
 *   which its erasure removes.
 * @structure paidContractsStopped(storage, sellerGhii) · stoppedClosings(storage) ·
 *   setPaidContractsStopped(storage, name, nodeId, on, by)
 * @usage
 *   const since = await paidContractsStopped(storage, contract.providerGhii);
 *   if (since) refuse(403, 'ACCOUNT_DISABLED');   // before anything is counted or charged
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import type { Storage } from '../../storage/interface.js';
import { listAllMemoryPages } from '../../storage/memory-pages.js';
import { currentNodeId, localAccountOf } from '../../utils/gaii.js';
import { ownerOfServiceNamespace, serviceRecords, SERVICE_NAMESPACE_PREFIX } from '../service-records.js';

/** `closing`: the disabledAt of the closing this is about. `told`: its buyers were told in this closing. */
interface ContractsStop { closing: string; on: boolean; told: boolean; at: string; by: string }

const PREFIX = 'account-closing.';
const KEY = 'contracts-stopped';
const stops = (storage: Storage) => serviceRecords<ContractsStop>(storage, PREFIX);

/** The account's GHII on this node, or null for an identity of another node. */
function sellerOf(identity: string): string | null {
  const name = localAccountOf(identity);
  const node = identity.includes('@') ? identity.slice(identity.lastIndexOf('@') + 1) : currentNodeId();
  return name && node ? `${name}@${node}` : null;
}

/**
 * The day (YYYY-MM-DD) the seller's account was closed when the operator stopped its paid contracts too,
 * else null: the account is open, was closed without the stop, or is not an account of this node.
 */
export async function paidContractsStopped(storage: Storage, sellerGhii: string | null | undefined): Promise<string | null> {
  const ghii = sellerGhii ? sellerOf(sellerGhii) : null;
  const owner = ghii ? await storage.getOwner(localAccountOf(ghii)!) : null;
  if (!ghii || !owner?.disabledAt) return null;
  const stop = await stops(storage).get(ghii, KEY);
  return stop?.on && stop.closing === owner.disabledAt ? owner.disabledAt.slice(0, 10) : null;
}

/**
 * Every account with a stop, and the closing the stop belongs to (it holds only while the account's own
 * disabledAt is the same): one read, for the operator's list of accounts.
 */
export async function stoppedClosings(storage: Storage): Promise<Map<string, string>> {
  const { items } = await listAllMemoryPages(storage, { prefix: `${PREFIX}${KEY}`, ownerPrefix: SERVICE_NAMESPACE_PREFIX });
  const out = new Map<string, string>();
  for (const r of items) {
    const name = localAccountOf(ownerOfServiceNamespace(r.ownerGaii) ?? '');
    const stop = r.value as unknown as ContractsStop | null;
    if (name && stop?.on) out.set(name, stop.closing);
  }
  return out;
}

/**
 * Set or lift the stop for the closing the account is in now. `closed` is false for an account that is
 * open, which has no contracts to stop. `changed` is false when it was so already. `tellBuyers` is true
 * for the first stop of a closing only.
 */
export async function setPaidContractsStopped(
  storage: Storage, name: string, nodeId: string, on: boolean, by: string,
): Promise<{ closed: boolean; changed: boolean; tellBuyers: boolean }> {
  const ghii = `${name}@${nodeId}`;
  const closing = (await storage.getOwner(name))?.disabledAt;
  if (!closing) return { closed: false, changed: false, tellBuyers: false };
  // Nothing to lift: no record is written for an account that never had a stop.
  if (!on && !(await paidContractsStopped(storage, ghii))) return { closed: true, changed: false, tellBuyers: false };
  let changed = false;
  let tellBuyers = false;
  const at = new Date().toISOString();
  await stops(storage).update(ghii, KEY, live => {
    const mine = live?.closing === closing ? live : null;
    changed = on !== (mine?.on ?? false);
    tellBuyers = on && !mine?.told;
    return mine && !changed ? mine : { closing, on, told: on || !!mine?.told, at, by };
  });
  return { closed: true, changed, tellBuyers };
}

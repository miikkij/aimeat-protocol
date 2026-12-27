/**
 * @file src/services/component/internal/memory-part-removal.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Removes the records a package's memory component brought, by the list the component's
 *   registration stored beside them (`_pkg:<registered name>`), and then the list itself.
 *
 *   WHAT THE LIST DOES NOT REACH. A record the node trusts, a credential and a customer due diligence
 *   record. No package writes one of them (services/component-memory/package-memory-component.ts), and the
 *   memory routes keep a rule of their own for the deletion of each. A list written before the memory
 *   routes refused it, or by the account holder in person, may name one: it stays where it is.
 *
 *   WHAT THE CALLER MAY NOT REMOVE. `mayRemove` is asked about every other record: a removal in a caller's
 *   name leaves the ones the memory routes would not let that caller delete
 *   (services/packages/install/package-remove.ts). The rollback of an install asks nothing.
 * @structure MayRemove · deleteMemoryPart(storage, ownerGaii, registeredAs, mayRemove?)
 * @usage await deleteMemoryPart(storage, ownerGaii, registeredAs);
 * @version-history
 *   v1.1.0 — 2026-12-27 — `mayRemove`: a company's public facts stay for a caller without the company
 *     permission (change prover).
 *   v1.0.0 — 2026-12-26 — Moved from services/component/registrar.ts deleteComponent, with the three
 *     kinds of record the list does not reach (security review portion 72).
 */
import type { Storage } from '../../../storage/interface.js';
import { isReservedServerKey } from '../../../utils/reserved-keys.js';
import { isSecretRecordKey } from '../../secret/records.js';
import { isKycKey } from '../../kyc/store.js';

/** Whether the one who removes the component may delete the record at `key`. */
export type MayRemove = (key: string) => Promise<boolean>;

export async function deleteMemoryPart(storage: Storage, ownerGaii: string, registeredAs: string, mayRemove?: MayRemove): Promise<void> {
  const list = `_pkg:${registeredAs}`;
  const named: unknown = (await storage.getMemory(ownerGaii, list))?.value;
  for (const key of (Array.isArray(named) ? named : []) as unknown[]) {
    if (typeof key !== 'string' || isReservedServerKey(key) || isSecretRecordKey(key) || isKycKey(key)) continue;
    if (mayRemove && !await mayRemove(key)) continue;
    await storage.deleteMemory(ownerGaii, key);
  }
  await storage.deleteMemory(ownerGaii, list);
}

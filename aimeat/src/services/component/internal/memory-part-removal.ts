/**
 * @file src/services/component/internal/memory-part-removal.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Removes the records a package's memory component brought, by the list the component's
 *   registration stored beside them (`_pkg:<registered name>`), and then the list itself.
 *
 *   WHAT THE LIST DOES NOT REACH. A record the node trusts, a credential and a customer due diligence
 *   record. No package writes one of them (services/packages/install/package-memory-component.ts), and the
 *   memory routes keep a rule of their own for the deletion of each. A list written before the memory
 *   routes refused it, or by the account holder in person, may name one: it stays where it is.
 * @structure deleteMemoryPart(storage, ownerGaii, registeredAs)
 * @usage await deleteMemoryPart(storage, ownerGaii, registeredAs);
 * @version-history
 *   v1.0.0 — 2026-12-26 — Moved from services/component/registrar.ts deleteComponent, with the three
 *     kinds of record the list does not reach (security review portion 72).
 */
import type { Storage } from '../../../storage/interface.js';
import { isReservedServerKey } from '../../../utils/reserved-keys.js';
import { isSecretRecordKey } from '../../secret/records.js';
import { isKycKey } from '../../kyc/store.js';

export async function deleteMemoryPart(storage: Storage, ownerGaii: string, registeredAs: string): Promise<void> {
  const list = `_pkg:${registeredAs}`;
  const named: unknown = (await storage.getMemory(ownerGaii, list))?.value;
  for (const key of (Array.isArray(named) ? named : []) as unknown[]) {
    if (typeof key !== 'string' || isReservedServerKey(key) || isSecretRecordKey(key) || isKycKey(key)) continue;
    await storage.deleteMemory(ownerGaii, key);
  }
  await storage.deleteMemory(ownerGaii, list);
}

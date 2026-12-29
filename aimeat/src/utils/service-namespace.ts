/**
 * @file src/utils/service-namespace.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The name of an account's service namespace, `svc:<owner>@<node>`: where the services
 *   of this node keep records for that account (services/service-records.ts). No principal resolves
 *   to it, because an owner name and an agent name are lowercase letters, digits and hyphens
 *   (utils/gaii.ts), so the `svc:` form can never be a caller's own identity, and localAccountName
 *   reads it as no account (`svc:alice`). The memory routes that take a namespace from the caller ask
 *   isServiceNamespace and refuse it (utils/own-door-keys.ts, services/memory-bin/bin.ts).
 *
 *   A NODE WHOSE ID IS ONE WORD (`localhost`; validateNodeId refuses it for a new node) serves its own
 *   accounts too, so they have a service namespace on it. An account of another node with such an id has
 *   none here. Code that skips an account without one asks hasServiceNamespace, not isValidGHII.
 * @structure SERVICE_NAMESPACE_PREFIX · hasServiceNamespace(ghii) · serviceNamespaceOf(ownerGhii) ·
 *   isServiceNamespace(id) · ownerOfServiceNamespace(id)
 * @usage import { isServiceNamespace } from '../utils/service-namespace.js';
 * @version-history
 *   v1.1.0 -- 2026-12-29 -- The accounts of a node whose id is one word have a service namespace on that
 *     node: every service record threw for them, and removing a home computer or erasing its account
 *     stopped halfway (security review portion 90).
 *   v1.0.0 -- 2026-11-04 -- Initial (codebase analysis 2026-11-03, item B6).
 */
import { currentNodeId, isValidGHII, validateNodeId } from './gaii.js';

/** What every service namespace starts with. No principal's identity can start with it. */
export const SERVICE_NAMESPACE_PREFIX = 'svc:';

/** Has the account identity `ghii` a service namespace on this node? */
export function hasServiceNamespace(ghii: unknown): ghii is string {
  if (typeof ghii !== 'string') return false;
  if (isValidGHII(ghii)) return true;
  const node = currentNodeId();
  if (!node || validateNodeId(node) === null || !ghii.endsWith(`@${node}`)) return false;
  // The account part by the rule of every identity: the same name on a node with an ordinary id.
  return isValidGHII(`${ghii.slice(0, -node.length)}any-node`);
}

/** The service namespace of the account `ownerGhii` (`alice@node`). Throws for anything else. */
export function serviceNamespaceOf(ownerGhii: string): string {
  if (!hasServiceNamespace(ownerGhii)) {
    throw new Error(`A service namespace belongs to an account identity (name@node), not to "${String(ownerGhii)}"`);
  }
  return `${SERVICE_NAMESPACE_PREFIX}${ownerGhii}`;
}

/** True iff `id` names a service namespace. */
export function isServiceNamespace(id: unknown): boolean {
  return typeof id === 'string' && id.startsWith(SERVICE_NAMESPACE_PREFIX);
}

/** The account identity whose service namespace `id` is, or null when `id` is none. */
export function ownerOfServiceNamespace(id: unknown): string | null {
  if (!isServiceNamespace(id)) return null;
  const ghii = (id as string).slice(SERVICE_NAMESPACE_PREFIX.length);
  return hasServiceNamespace(ghii) ? ghii : null;
}

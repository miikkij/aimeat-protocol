/**
 * @file memberships.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Reads on which other node each of a person's organisms is.
 * @structure MEMBERSHIPS_KEY · MemberOrganism · MembershipMap · parseMap · readMemberships
 * @usage import { MEMBERSHIPS_KEY } from '../member-account/memberships.js';
 * @version-history
 *   v1.0.0 — 2026-12-27 — Moved from federation/member-act/memberships.ts unchanged (folder boundaries, phase 4).
 */
import type { Storage } from '../../storage/interface.js';

/** The person's own record on their home node. */
export const MEMBERSHIPS_KEY = 'federation.memberships';

export interface MemberOrganism { id: string; name: string; role: string }

/** Per node: the organisms it holds, and in `claims` the ones it says it holds while another node on the map does. */
export interface MembershipMap { nodes: Record<string, { organisms: MemberOrganism[]; claims?: MemberOrganism[]; updated_at: string }> }

export function parseMap(v: unknown): MembershipMap {
  const nodes = (v && typeof v === 'object' && (v as { nodes?: unknown }).nodes) || {};
  return { nodes: typeof nodes === 'object' && !Array.isArray(nodes) ? nodes as MembershipMap['nodes'] : {} };
}

export async function readMemberships(storage: Pick<Storage, 'getMemory'>, ownerGhii: string): Promise<MembershipMap> {
  const rec = await storage.getMemory(ownerGhii, MEMBERSHIPS_KEY);
  return parseMap(rec?.value);
}

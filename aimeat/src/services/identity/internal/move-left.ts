/**
 * @file src/services/identity/internal/move-left.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a home move leaves at the old home, for the person to read at both homes: how many
 *   connected accounts and scheduled posts did not move (services/connections/left-at-home.ts), and the
 *   home computers whose permission to act in the account the move ended (home-link/account-access.ts).
 *
 *   The old home counts (leftAtHome). It answers the person at the confirmation and in the status, and
 *   the new home in the answers of `move-done` and `person-moved`. The new home reads that answer
 *   with leftFrom: the numbers and names only, within bounds, and the sentence is this node's own.
 * @structure LeftAtHome · leftAtHome(storage, move) · leftFrom(raw, node) · leftNote(left, node)
 * @usage const left = await leftAtHome(storage, move);
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review, decisions of portions 53 and 54).
 */
import type { Storage } from '../../../storage/interface.js';
import { countLeftServices, type LeftServices } from '../../connections/left-at-home.js';

export interface LeftAtHome extends LeftServices {
  /** The node where they are: the old home. */
  node_id: string;
  /** The names of the home computers that can no longer act in the account there. The person may allow each again. */
  home_computers_ended: string[];
  /** The same in one text, for an AI that reads the answer. */
  note: string;
}

const NAMES_MAX = 50;

/** What the numbers mean, or '' when nothing was left. */
export function leftNote(l: Omit<LeftAtHome, 'note'>): string {
  const says: string[] = [];
  if (l.connected_accounts || l.scheduled_posts) {
    says.push(`Connected accounts: ${l.connected_accounts}, scheduled posts: ${l.scheduled_posts}. They do not move. They still work at ${l.node_id}, and the person can remove them there.`);
  }
  if (l.agent_connected_accounts || l.agent_scheduled_posts) {
    says.push(`Of the person's agents: connected accounts ${l.agent_connected_accounts}, scheduled posts ${l.agent_scheduled_posts}. They do not move either, and they end when ${l.node_id} removes its copy of the agents.`);
  }
  if (l.home_computers_ended.length) {
    says.push(`The move ends the permission of these home computers to act in the account at ${l.node_id}: ${l.home_computers_ended.join(', ')}. The person can allow each one again there.`);
  }
  return says.join(' ');
}

const withNote = (l: Omit<LeftAtHome, 'note'>): LeftAtHome => ({ ...l, note: leftNote(l) });

/** The old home: what this move leaves, or would leave, here. */
export async function leftAtHome(storage: Storage, move: { ghii: string; by_key?: boolean; home_computers_ended?: string[] }): Promise<LeftAtHome> {
  return withNote({
    node_id: move.ghii.slice(move.ghii.lastIndexOf('@') + 1),
    ...(await countLeftServices(storage, move.ghii, !!move.by_key)),
    home_computers_ended: (move.home_computers_ended ?? []).slice(0, NAMES_MAX),
  });
}

/** The new home: what the old home `node` answered. Undefined when it said nothing, as an older one does. */
export function leftFrom(raw: unknown, node: string): LeftAtHome | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const count = (v: unknown): number => (typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : 0);
  return withNote({
    node_id: node,
    connected_accounts: count(r.connected_accounts),
    scheduled_posts: count(r.scheduled_posts),
    agent_connected_accounts: count(r.agent_connected_accounts),
    agent_scheduled_posts: count(r.agent_scheduled_posts),
    home_computers_ended: (Array.isArray(r.home_computers_ended) ? r.home_computers_ended : [])
      .filter((n): n is string => typeof n === 'string').slice(0, NAMES_MAX).map(n => n.slice(0, 100)),
  });
}

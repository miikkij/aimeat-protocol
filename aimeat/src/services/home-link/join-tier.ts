/**
 * @file src/services/home-link/join-tier.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Joining another node at any tier, for the route POST /v1/admin/federation/join and the MCP
 *   tool aimeat_admin_federation_join: tier `home` joins it as a person's home computer
 *   (./join.ts), every other tier asks its operator (services/federation/join.ts).
 * @structure joinAnyTier(deps, input)
 * @usage const out = await joinAnyTier({ config, storage, peers }, { url, tier: 'home', name });
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (a home computer joins an AIMEAT on the internet).
 */
import { joinNode, type JoinOut } from '../federation/join.js';
import { startHomeLink, type HomeLinkDeps } from './join.js';

/** Tier `home`: the person allows this computer at `approve_url`. */
export interface HomeJoinOut {
  ok: true;
  body: { target_node_id: string; target_url: string; status: string; tier: 'home'; approve_url: string; expires_at: string; next: string };
}

export async function joinAnyTier(
  deps: HomeLinkDeps, input: { url: unknown; role?: unknown; tier?: unknown; name?: unknown },
): Promise<JoinOut | HomeJoinOut> {
  if (input.tier !== 'home') return joinNode(deps, input);
  if (typeof input.url !== 'string' || (input.name !== undefined && typeof input.name !== 'string')) {
    return { ok: false, status: 400, code: 'INVALID_INPUT', message: 'url is required: the other AIMEAT\'s address, such as https://aimeat.io. name is text.' };
  }
  const out = await startHomeLink(deps, { url: input.url, name: input.name });
  if (!out.ok) return out;
  const link = out.data.link as { node_id: string; url: string; approve_url: string; expires_at: string };
  return { ok: true, body: {
    target_node_id: link.node_id, target_url: link.url, status: 'waiting_for_the_person', tier: 'home',
    approve_url: link.approve_url, expires_at: link.expires_at,
    next: `The person opens approve_url, signs in to their account on ${link.url} and allows this computer. The connection then opens by itself, and aimeat_admin_federation shows it as home_link.`,
  } };
}

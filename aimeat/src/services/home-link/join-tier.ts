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
 *   2026-12-24 — Tier home_account: the operator's own account is connected to their account at the joined AIMEAT.
 *   v1.0.0 — 2026-12-24 — Initial (a home computer joins an AIMEAT on the internet).
 */
import { joinNode, type JoinOut } from '../federation/join.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import { endAccountLink, startAccountLink } from './home-account.js';
import { startHomeLink } from './join.js';
import { readLink, type HomeLinkDeps } from '../home-link-record/link-store.js';

/** Tier `home`: the person allows this computer at `approve_url`. */
export interface HomeJoinOut {
  ok: true;
  body: { target_node_id: string; target_url: string; status: string; tier: 'home'; approve_url: string; expires_at: string; next: string };
}

/** Tier `home_account`: the caller's own account here is connected to the account that joined this computer, or that ends. */
export interface HomeAccountOut {
  ok: true;
  body: { target_node_id: string; target_url: string; status: string; tier: 'home_account'; account: unknown; approve_url?: string; expires_at?: string; next: string };
}

async function accountTier(deps: HomeLinkDeps, principal: string, end: boolean): Promise<JoinOut | HomeAccountOut> {
  const link = await readLink(deps);
  const out = end ? await endAccountLink(deps) : await startAccountLink(deps, ownerGhiiOf(principal));
  if (!out.ok) return out;
  const account = out.data.account as { state: string; approve_url?: string; expires_at?: string };
  const waits = account.state === 'waiting';
  return { ok: true, body: {
    target_node_id: link?.node_id ?? '', target_url: link?.url ?? '', tier: 'home_account', account,
    status: waits ? 'waiting_for_the_person' : account.state,
    ...(waits ? { approve_url: account.approve_url, expires_at: account.expires_at } : {}),
    next: end ? String(out.data.note ?? 'The connection has ended at both ends.')
      : waits ? 'The person opens approve_url within 15 minutes, signs in with the account that joined this computer and chooses what it may do there. aimeat_admin_federation then shows it as home_link.account_link with state linked, and tools with `node` set to target_node_id run in that account.'
        : 'The account is connected: tools with `node` set to target_node_id run in the person\'s account there, within the rights in `account`.',
  } };
}

export async function joinAnyTier(
  deps: HomeLinkDeps, input: { url?: unknown; role?: unknown; tier?: unknown; name?: unknown; end?: unknown }, principal: string,
): Promise<JoinOut | HomeJoinOut | HomeAccountOut> {
  if (input.tier === 'home_account') return accountTier(deps, principal, input.end === true);
  if (input.tier !== 'home') return joinNode(deps, { ...input, url: input.url });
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

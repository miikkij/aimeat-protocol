/**
 * @file src/config/support-upstream.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node that answers this node's support (AIMEAT_SUPPORT_UPSTREAM_URL, _NODE_ID,
 *   _PUBLIC_KEY and _INVITE). A node the provider makes for a buyer makes the buyer its operator, so
 *   `support@operators` reaches the buyer themself. With these settings the node links to the
 *   provider's node at start as a contact-tier peer with support_upstream on, and the support address
 *   reaches the provider (services/federation/support-upstream.ts).
 *
 *   The same three names as the package repository's settings (config/types-packages.ts): an address,
 *   the node id its card must name and the key it must carry. Unlike the repository there is no
 *   default: a node without these settings has no support upstream and behaves as before.
 *
 *   The invite is the one-time code the upstream minted for this node (POST /v1/federation/link-invites
 *   on the upstream, with this node's id). Without one, or with one already used, the introduction
 *   waits on the upstream until its operator allows it. It is a secret, shown on the Config page as
 *   set or not set only.
 * @structure SupportUpstreamConfig · supportUpstreamDefaults() · supportUpstreamNamed(config)
 * @usage import { supportUpstreamDefaults } from './config/support-upstream.js';
 * @version-history
 *   v1.0.0 — 2026-12-11 — Initial (wish-myyty-paikka-k-ynnistyy-tukiyhteys-valmiina-ja-yl-palkissa-o).
 */

export interface SupportUpstreamConfig {
  /** The address of the node that answers this node's support; empty for none. */
  supportUpstreamUrl: string;
  /** The node id the card at that address must name. */
  supportUpstreamNodeId: string;
  /** The Ed25519 key (base64) the card at that address must carry. */
  supportUpstreamPublicKey: string;
  /** The one-time code the upstream minted for this node; empty when it has none. */
  supportUpstreamInvite: string;
}

/** The settings as the environment gives them, trimmed. */
export function supportUpstreamDefaults(): SupportUpstreamConfig {
  return {
    supportUpstreamUrl: (process.env.AIMEAT_SUPPORT_UPSTREAM_URL ?? '').trim().replace(/\/+$/, ''),
    supportUpstreamNodeId: (process.env.AIMEAT_SUPPORT_UPSTREAM_NODE_ID ?? '').trim(),
    supportUpstreamPublicKey: (process.env.AIMEAT_SUPPORT_UPSTREAM_PUBLIC_KEY ?? '').trim(),
    supportUpstreamInvite: (process.env.AIMEAT_SUPPORT_UPSTREAM_INVITE ?? '').trim(),
  };
}

/** The upstream the settings name, or null when one of the three is missing. */
export function supportUpstreamNamed(config: SupportUpstreamConfig): { url: string; nodeId: string; publicKey: string } | null {
  const url = (config.supportUpstreamUrl ?? '').trim().replace(/\/+$/, '');
  const nodeId = (config.supportUpstreamNodeId ?? '').trim();
  const publicKey = (config.supportUpstreamPublicKey ?? '').trim();
  return url && nodeId && publicKey ? { url, nodeId, publicKey } : null;
}

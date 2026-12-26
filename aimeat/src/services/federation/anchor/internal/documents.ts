/**
 * @file src/services/federation/anchor/internal/documents.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an anchor signs (federation phase 5.5, decisions V12 to V14 of 2026-12-14, plan
 *   doc-mxnpsvws3tao section 6). An anchor is a node that vouches for networks: a NETWORK VOUCH names a
 *   network, its hub and the hub's key, the highest tier this anchor gives the network's relations, and
 *   how long it holds. An ANCHOR VOUCH names another node as an anchor; a node takes a new anchor into
 *   the set it trusts when two anchors it already trusts vouch for it. Each anchor publishes the
 *   serials it took back in a signed REVOCATIONS document. Every document is signed with the anchor's
 *   Ed25519 key and its ML-DSA-65 key, as a hub signs a network's documents (network/documents.ts).
 * @structure NETWORK_VOUCH_KIND · ANCHOR_VOUCH_KIND · ANCHOR_REVOCATIONS_KIND · VouchTier · NetworkVouch ·
 *   AnchorVouch · AnchorRevocations · AnchorPublication · vouchTierOf() · liveAt()
 * @version-history
 *   v1.0.0 — 2026-12-15 — Initial (federation phase 5.5).
 */
import type { SignedDocument } from '../../network/documents.js';

export const NETWORK_VOUCH_KIND = 'aimeat.network-vouch/v1';
export const ANCHOR_VOUCH_KIND = 'aimeat.anchor-vouch/v1';
export const ANCHOR_REVOCATIONS_KIND = 'aimeat.anchor-revocations/v1';

/** The tiers a vouch may give: the network roles' tiers. `genesis` stays an operator's own tag. */
export type VouchTier = 'member' | 'visiting' | 'contact';
export const VOUCH_TIERS: readonly VouchTier[] = ['member', 'visiting', 'contact'];
export const vouchTierOf = (v: unknown): VouchTier | null => (VOUCH_TIERS.includes(v as VouchTier) ? v as VouchTier : null);

/** An anchor's statement that a network's relations may reach `tier` while it holds. */
export interface NetworkVouch {
  kind: typeof NETWORK_VOUCH_KIND;
  serial: string;
  /** The anchor that signed it. */
  anchor: string;
  network: string;
  /** The hub's node id and Ed25519 key: a hub that answers with another key is not the one vouched for. */
  hub: string;
  hub_key: string;
  tier: VouchTier;
  issued_at: string;
  valid_until: string;
}

/** An anchor's statement that another node is an anchor. */
export interface AnchorVouch {
  kind: typeof ANCHOR_VOUCH_KIND;
  serial: string;
  anchor: string;
  subject: { node_id: string; url: string; public_key: string; pq_public_key?: string | null };
  issued_at: string;
  valid_until: string;
}

/** The serials an anchor took back. */
export interface AnchorRevocations {
  kind: typeof ANCHOR_REVOCATIONS_KIND;
  anchor: string;
  serials: string[];
  issued_at: string;
}

/** What an anchor publishes at GET /v1/federation/anchor: its live vouches and its revocations. */
export interface AnchorPublication {
  node_id: string;
  vouches: SignedDocument[];
  revocations: SignedDocument | null;
}

/** Whether a vouch holds at `now`: issued before it and not past its end. */
export const liveAt = (v: { issued_at: string; valid_until: string }, now = Date.now()): boolean =>
  Date.parse(v.issued_at) <= now + 300_000 && Date.parse(v.valid_until) > now;

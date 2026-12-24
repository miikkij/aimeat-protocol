/**
 * @file src/services/federation/relay-route.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a relayed request says about itself, read before anything is sent on: how many more
 *   nodes it may go through, and the manifest of the hops it made (routes/federation-sync/routing.ts).
 *
 *   THIS NODE'S OWN MAXIMUM ALWAYS HOLDS. `max_hops` and `X-Relay-Hops` are the caller's words, so they
 *   can only shorten the walk. Text that is no number is read as no word at all, because a node of an
 *   older version whose setting did not read as a number sends `NaN`.
 *
 *   THE MANIFEST IS THE CALLER'S. It is passed on in the answer, so its shape is checked before the
 *   routing fee and the request, and adding this node's own hop can never undo a request that was made.
 * @structure relayHopsLeft · readRouteManifest · addOwnHop
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial, buildLocalHop moved from the route (security review portion 48).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { sign } from '../../auth/keypair.js';
import { buildHopSigningMessage, type RouteHop, type RouteManifest } from '../../types/route-manifest.js';
import { logger } from '../../utils/logger.js';

/** The most hops a manifest may arrive with, and the longest text of one field. */
const MANIFEST_MAX_HOPS = 32;
const FIELD_MAX = 512;

const wholeFrom = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? Math.floor(n) : null;
};

/**
 * How many nodes this request may still go through, counted here: the header a relaying node sent, else
 * the caller's `max_hops`, never more than `own`, this node's federation.max_relay_hops. 0 or less is the
 * end of the walk.
 */
export function relayHopsLeft(header: unknown, asked: unknown, own: number): number {
  return Math.min(wholeFrom(header) ?? wholeFrom(asked) ?? own, own);
}

/** The manifest the body carries, an empty one when it carries none, or null when it is no manifest. */
export function readRouteManifest(raw: unknown, origin: string): RouteManifest | null {
  if (raw === undefined || raw === null) return { origin, hops: [] };
  const text = (v: unknown): v is string => typeof v === 'string' && v.length <= FIELD_MAX;
  const m = raw as Partial<RouteManifest>;
  if (typeof raw !== 'object' || !Array.isArray(m.hops) || m.hops.length > MANIFEST_MAX_HOPS) return null;
  if (m.origin !== undefined && !text(m.origin)) return null;
  const hops: RouteHop[] = [];
  for (const h of m.hops as unknown[]) {
    const hop = (h ?? {}) as Partial<RouteHop>;
    if (!text(hop.node_id) || !text(hop.received_at) || !text(hop.signature) || !(hop.forwarded_to === null || text(hop.forwarded_to))) return null;
    hops.push({ node_id: hop.node_id, received_at: hop.received_at, forwarded_to: hop.forwarded_to, signature: hop.signature });
  }
  return { origin: m.origin ?? origin, hops, ...(text(m.tracking_code) ? { tracking_code: m.tracking_code } : {}) };
}

/**
 * The manifest with this node's signed hop to `forwardedTo` at its end. The request it describes was
 * already made, so a hop that cannot be signed is logged and left out: a failure here once read as "the
 * peer was not reached", gave the fee back and sent the same request to the next relay.
 */
export async function addOwnHop(
  deps: { config: Pick<AimeatConfig, 'nodeId'>; storage: Pick<Storage, 'getNodeKey'> }, manifest: RouteManifest, forwardedTo: string,
): Promise<RouteManifest> {
  try {
    const receivedAt = new Date().toISOString();
    const nodeKey = await deps.storage.getNodeKey();
    const message = buildHopSigningMessage(deps.config.nodeId, receivedAt, forwardedTo, manifest.hops.at(-1)?.signature ?? '');
    const signature = nodeKey?.privateKey ? await sign(nodeKey.privateKey, message) : '';
    return { ...manifest, hops: [...manifest.hops, { node_id: deps.config.nodeId, received_at: receivedAt, forwarded_to: forwardedTo, signature }] };
  } catch (err) {
    logger.warn('POST /v1/federation/route: the hop of a completed route could not be signed', { target: forwardedTo, error: String(err) });
    return manifest;
  }
}

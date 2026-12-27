/**
 * @file src/services/usage-watch/internal/steps-target.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a step of the usage watch holds, written the way the checks compare it
 *   (steps-enforce.ts): a network cut to its own prefix in the short lower-case form, an account and
 *   an agent with this node's id. A step on `alice`, on `198.51.100.7/24` or on an IPv6 network in
 *   capitals was saved and answered as holding, and held nobody (F-acdeebf3c2, security review
 *   portion 49). A target the node cannot read, or that names nobody here, is refused, so an
 *   operator never sees a step as active that holds nothing.
 *
 *   A MARK holds nobody, so a mark keeps what its finding says as it is.
 * @structure normalNetwork(raw) · normalTarget(storage, nodeId, kind, target)
 * @usage const t = await normalTarget(storage, nodeId, 'suspend', { account: 'alice' }); // { account: 'alice@node' }
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 49).
 */
import { isIPv4, isIPv6 } from 'node:net';
import type { Storage } from '../../../storage/interface.js';
import { localAccountOf } from '../../../utils/gaii.js';
import { truncateIp } from '../../../utils/ip-precision.js';
import { inNetwork } from '../../usage-watch-record/steps-enforce.js';
import type { StepKind, WatchStep } from '../../usage-watch-record/types.js';

type Target = WatchStep['target'];

/** A network or an address in the form truncateIp writes it, or null when it is neither. */
export function normalNetwork(raw: string): string | null {
  const m = /^([^/\s]+)(?:\/(\d{1,3}))?$/.exec(raw.trim());
  if (!m) return null;
  // An IPv4 address written into IPv6 is that IPv4 address, as truncateIp reads it.
  let ip = m[1].replace(/^::ffff:(?=\d{1,3}\.)/i, '');
  if (isIPv6(ip)) {
    // The URL parser writes an IPv6 address in its one short lower-case form; a zone id is no network.
    const url = `http://[${ip}]/`;
    if (!URL.canParse(url)) return null;
    ip = new URL(url).hostname.slice(1, -1);
  } else if (!isIPv4(ip)) return null;
  const whole = isIPv4(ip) ? 32 : 128;
  const bits = m[2] === undefined ? whole : Number(m[2]);
  return bits > whole ? null : truncateIp(ip, { v4: bits, v6: bits });
}

/** The target as the checks compare it, or what is wrong with it. */
export async function normalTarget(storage: Storage, nodeId: string, kind: StepKind, target: Target): Promise<Target | string> {
  if (kind === 'mark') return target;
  const out: Target = { ...target };
  if (out.source) {
    const net = normalNetwork(out.source);
    if (!net) return 'target.source is an address or a network, such as 198.51.100.7, 198.51.100.0/24 or 2001:db8:1::/48';
    if (inNetwork('127.0.0.1', net) || inNetwork('::1', net)) {
      return 'the network is the node\'s own loopback, or holds it: behind a proxy the node does not trust, every caller comes from it. Set AIMEAT_TRUST_PROXY so the watch sees the real address';
    }
    out.source = net;
  }
  if (out.account) {
    if (!out.account.includes('@')) out.account = `${out.account}@${nodeId}`;
    const name = localAccountOf(out.account);
    if (out.account.includes('#')) return 'target.account is a person, such as alice@this-node; name an agent in target.actor';
    if (name && !(await storage.getOwner(name))) return `no account on this node has the name in target.account: ${out.account}`;
  }
  if (out.actor?.includes('#') && !out.actor.includes('@')) out.actor = `${out.actor}@${nodeId}`;
  if (kind === 'stop_agent' && out.actor && !(await storage.getAgent(out.actor))) return `no agent on this node has the name in target.actor: ${out.actor}`;
  return out;
}

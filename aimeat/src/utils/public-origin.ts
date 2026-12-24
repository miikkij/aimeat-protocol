/**
 * @file src/utils/public-origin.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The peer addresses this node has reached on the public internet. From then on a request to
 *   one of them never connects to a private address: peerFetch (utils/peer-fetch.ts) opens it through
 *   the connect-time guard also when the name answers a private address by now. Until 2026-12-23 such an
 *   answer was read as "a peer the operator placed on a private network", so a peer that changed its own DNS
 *   answer made this node send its heartbeat to a host of the internal network (security review portion
 *   46, F-e9993a9110).
 *
 *   A PEER ON A PRIVATE NETWORK KEEPS WORKING. Its name never answered a public address here, so it is
 *   never in the list. The operator who moves a peer to a private network saves its address again, which
 *   takes it off the list (routes/federation-peer/peers.ts).
 *
 *   The list is kept with the peer rows (`reachedPublicAt`; services/federation/peer-address.ts), so a
 *   restart keeps it.
 * @structure reachedPublic() · isPublicOrigin() · knownPublic() · forgetPublic() · onReachedPublic()
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 46, F-e9993a9110).
 */
import { isIP } from 'node:net';
import { loopbackEgressAllowed } from './blocked-ip.js';

/** The most origins kept; the oldest goes first. A node has far fewer peers. */
const MAX_ORIGINS = 10_000;
// process-local: nothing breaks; the peer rows hold it (reachedPublicAt), read at start and at every reload of them.
const origins = new Set<string>();
// process-local: nothing breaks; each process registers its own writer of the peer rows at start.
const listeners = new Set<(origin: string) => void>();

/** The origin of `url`, or null when its host cannot change its address (a literal IP) or is this machine. */
function originOf(url: string): string | null {
  if (!URL.canParse(url)) return null;
  const { origin, hostname } = new URL(url);
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return isIP(host) || host === 'localhost' || host.endsWith('.localhost') ? null : origin;
}

/** Is `url` at an origin this node reached at a public address before? */
export function isPublicOrigin(url: string): boolean {
  const origin = originOf(url);
  return !!origin && origins.has(origin);
}

/** Note an origin the stored rows say was reached at a public address. */
export function knownPublic(url: string): void {
  const origin = originOf(url);
  if (!origin || origins.has(origin)) return;
  if (origins.size >= MAX_ORIGINS) origins.delete(origins.values().next().value as string);
  origins.add(origin);
}

/** A peer answered at `url` through the connect-time guard. On a node that may reach its own machine the guard
 *  passes loopback too, so there it proves nothing and nothing is noted. */
export function reachedPublic(url: string): void {
  const origin = originOf(url);
  if (!origin || loopbackEgressAllowed()) return;
  knownPublic(url);
  for (const tell of listeners) tell(origin);
}

/** The operator gave this address again: where it answers now is their word. */
export function forgetPublic(url: string): void {
  const origin = originOf(url);
  if (origin) origins.delete(origin);
}

/** Call `tell` with the origin of every such answer, so a peer row made later is noted too; answers how to stop. */
export function onReachedPublic(tell: (origin: string) => void): () => void {
  listeners.add(tell);
  return () => { listeners.delete(tell); };
}

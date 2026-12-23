/**
 * @file src/config/private-host.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whether the node's base URL names a private host, which decides the default security
 *   profile in config.ts. Moved out of config.ts unchanged when that file reached the line limit.
 * @structure isPrivateHost(baseUrl) → boolean · listensBeyondLoopback(bindHost) · defaultSecurityProfile(baseUrl, nodeType, bindHost)
 * @usage const profile = defaultSecurityProfile(baseUrl, nodeType, process.env.AIMEAT_BIND_HOST);
 * @version-history
 *   v1.2.0 — 2026-12-23 — The host is judged by hostScope (utils/blocked-ip.ts): a DNS name is never
 *     read as a private address, and an address without its scheme is judged by the host it names
 *     (security review portion 50, F-b6f09e1f2b).
 *   v1.1.0 -- 2026-10-27 -- defaultSecurityProfile: a node whose AIMEAT_BIND_HOST is beyond this
 *     computer does not take the local profile by default; an empty bind address changes nothing
 *     (secaudit2026oct26, local-profile-from-default-baseurl-on-network-reachable-listener).
 *   v1.0.1 — 2026-10-16 — An IPv6 literal is compared without its brackets: `new URL().hostname` keeps
 *     them, so `http://[::1]` and a unique-local address read as public (QA audit F20-02,
 *     test/unit/security-profile.test.ts).
 *   v1.0.0 — 2026-10-06 — Pure extraction from config.ts (max-file-lines), no change in behaviour.
 */

import { hostOfBaseUrl, hostScope } from '../utils/blocked-ip.js';

/**
 * True if `baseUrl` points at localhost / loopback / RFC1918 / link-local / IPv6-ULA — i.e. NOT a
 * public host (hostScope). Drives the default security profile (private host → `local`, public host →
 * `public`). A text that names no host is not a public host, so it answers true here; what such an
 * address means for the profile is decided in defaultSecurityProfile.
 */
export function isPrivateHost(baseUrl: string): boolean {
  const host = hostOfBaseUrl(baseUrl);
  return host === null || hostScope(host) !== 'public';
}

/**
 * True when AIMEAT_BIND_HOST names an address beyond this computer (0.0.0.0, ::, a network address).
 * Empty is false: a node with no bind address listens on every address as it always has, and keeps
 * the profile its base URL gives it, so no existing install changes.
 */
export function listensBeyondLoopback(bindHost: string | undefined): boolean {
  const h = (bindHost ?? '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return false;
  return !(h === 'localhost' || h === '::1' || /^127\./.test(h));
}

/**
 * The security profile when AIMEAT_SECURITY_PROFILE does not name one: `local` for a private base URL
 * or a personal node, `public` otherwise, and never `local` for a node set to listen beyond this
 * computer, since every network that reaches it would get the local profile's loopback reach. An
 * address that is set and names no host is no evidence of a private node, so it is `public` too
 * (config/posture.ts warns about it); an empty one is the same as none.
 */
export function defaultSecurityProfile(baseUrl: string, nodeType: string, bindHost: string | undefined): 'local' | 'public' {
  if (listensBeyondLoopback(bindHost)) return 'public';
  if (nodeType === 'personal') return 'local';
  if (baseUrl && hostOfBaseUrl(baseUrl) === null) return 'public';
  return isPrivateHost(baseUrl) ? 'local' : 'public';
}

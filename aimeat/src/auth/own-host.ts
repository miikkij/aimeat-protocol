/**
 * @file src/auth/own-host.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Is a Host header one of this node's own names? A request signature that covers the
 *   target host proves only that the signer meant the host the request names. The receiver compared
 *   that host with the request's own Host header, which the sender writes, so a request signed for
 *   another node verified here when it was sent with that node's Host. The signed host is now also
 *   compared with the names this node answers to: the host of its base URL (port included) and the
 *   other names it serves (the app, portfolio, company and page hosts, and the app-domain target).
 *
 *   Used by the post-quantum request signature (./pq-request.ts) and the UCP platform signature
 *   (./credential-strategies.ts ucpPlatform). The deployment guide already requires the reverse proxy
 *   to pass Host through unchanged (docs/operations/production-deployment.md).
 * @structure isOwnHost(host, config)
 * @usage if (config && !isOwnHost(req.get('host'), config)) refuse();
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial (F-93f1a2fa79, F-0fbbd776e5).
 */
import type { AimeatConfig } from '../config.js';
import { nodeOwnHosts } from '../services/app-domains/names.js';

type HostConfig = Pick<AimeatConfig, 'baseUrl' | 'appHost' | 'portfolioHost' | 'coHost' | 'pageHost' | 'appDomainsCnameTarget'>;

/**
 * True when `host` (a Host header value, `name` or `name:port`) is this node's own: equal to the host
 * of its base URL with the port, or, without a port, one of the names the node serves.
 */
export function isOwnHost(host: string | null | undefined, config: HostConfig): boolean {
  const h = String(host ?? '').trim().toLowerCase();
  if (!h) return false;
  const base = URL.canParse(config.baseUrl) ? new URL(config.baseUrl).host.toLowerCase() : '';
  if (base && h === base) return true;
  if (/:\d+$/.test(h)) return false;
  return nodeOwnHosts(config).includes(h);
}

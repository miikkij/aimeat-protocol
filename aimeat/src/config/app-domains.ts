/**
 * @file src/config/app-domains.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's settings for an app on its own domain (services/app-domains/): who may
 *   attach a domain to an app, how many, the addresses the owner's DNS records point at, the token
 *   the server's certificate task signs in with, and the test-only DNS stand-in.
 *
 *   Its own file because config.ts is at the line ceiling.
 * @structure AppDomainsConfig · AppDomainsPolicy · APP_DOMAINS_POLICY_VALUES · appDomainsDefaults()
 * @usage const config = { ...appDomainsDefaults(), ... };
 * @version-history
 *   2026-12-23 — A list setting is read by textList: comma-separated, or a JSON array (security review
 *     portion 50, C1).
 *   v1.0.0 — 2026-12-01 — Initial (wish-appille-oma-domain-fqdn).
 */
import { textList } from './list-text.js';

/**
 * Who may attach a domain to an app. `auto`: `self` on a node that shows its content to everyone,
 * `operator` on one that shows it only to signed-in accounts. `self`: the owner attaches it and the
 * operators are told. `operator`: the owner asks with a reason and an end date and an operator
 * approves; an owner the operators trust to open apps to the internet attaches it directly. `off`:
 * nobody attaches one, and the domains already live keep working until they are removed.
 */
export type AppDomainsPolicy = 'auto' | 'self' | 'operator' | 'off';
export const APP_DOMAINS_POLICY_VALUES: readonly AppDomainsPolicy[] = ['auto', 'self', 'operator', 'off'];

/** Declared here, not picked from AimeatConfig, so this file imports no config type. */
export interface AppDomainsConfig {
  /** Who may attach a domain (see AppDomainsPolicy). `auto` by default. */
  appDomainsPolicy: AppDomainsPolicy;
  /** The most domains one app may have. 5 by default. */
  appDomainsMaxPerApp: number;
  /** The most domains one owner may have over all their apps. 20 by default. */
  appDomainsMaxPerOwner: number;
  /** The IPv4 addresses of the server that serves custom domains: what an owner's A record names. */
  appDomainsIpv4: string[];
  /** The IPv6 addresses of that server: what an owner's AAAA record names. Empty: no AAAA is shown. */
  appDomainsIpv6: string[];
  /** The name an owner's CNAME record points at, for a subdomain such as `kalenteri.yritys.fi`. Empty: no CNAME is shown. */
  appDomainsCnameTarget: string;
  /**
   * The token the server's certificate task sends (Authorization: Bearer) when it asks for work and
   * reports what it did. Empty: the task endpoints answer 404, and no certificate is fetched.
   */
  appDomainsTaskToken: string;
  /**
   * TEST NODES ONLY. A JSON file the DNS check reads instead of asking DNS, so the E2E suite and the
   * sandbox can play the owner's DNS records. Empty everywhere else (utils/test-switches.ts warns).
   */
  appDomainsDnsFake: string;
}

function list(raw: string | undefined): string[] {
  return textList(raw).map(s => s.toLowerCase());
}

function wholeIn(raw: string | undefined, fallback: number, min: number, max: number): number {
  const n = Number(raw);
  return raw !== undefined && raw.trim() !== '' && Number.isInteger(n) && n >= min && n <= max ? n : fallback;
}

export function appDomainsDefaults(): AppDomainsConfig {
  const policy = (process.env.AIMEAT_APP_DOMAINS ?? '').trim().toLowerCase();
  return {
    appDomainsPolicy: (APP_DOMAINS_POLICY_VALUES as readonly string[]).includes(policy) ? policy as AppDomainsPolicy : 'auto',
    appDomainsMaxPerApp: wholeIn(process.env.AIMEAT_APP_DOMAINS_MAX_PER_APP, 5, 1, 50),
    appDomainsMaxPerOwner: wholeIn(process.env.AIMEAT_APP_DOMAINS_MAX_PER_OWNER, 20, 1, 1000),
    appDomainsIpv4: list(process.env.AIMEAT_APP_DOMAINS_IPV4),
    appDomainsIpv6: list(process.env.AIMEAT_APP_DOMAINS_IPV6),
    appDomainsCnameTarget: (process.env.AIMEAT_APP_DOMAINS_CNAME_TARGET ?? '').trim().toLowerCase().replace(/\.$/, ''),
    appDomainsTaskToken: (process.env.AIMEAT_APP_DOMAINS_TASK_TOKEN ?? '').trim(),
    appDomainsDnsFake: (process.env.AIMEAT_APP_DOMAINS_DNS_FAKE ?? '').trim(),
  };
}

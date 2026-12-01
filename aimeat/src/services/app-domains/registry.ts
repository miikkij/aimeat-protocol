/**
 * @file src/services/app-domains/registry.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The served addresses, held in this process, so the request path answers "which app runs
 *   at this Host" without a storage read (middleware/subdomain.ts reads it on every request). Built from
 *   the table at start, after every change the service makes, by the sweep, and when another process
 *   announces the `app-domains` bus domain (server-bootstrap/bus-relay-start.ts).
 *
 *   An address is in it only while it is served (contract.ts isServed) and its app has a label of its
 *   own on the app host (services/subdomain/names.ts): the label is how every part of the node already
 *   finds the app at an app origin, so a request on the address is handled as a request on that origin.
 * @structure ServedDomain · refreshAppDomains · servedDomain · isUnservedDomain · primaryDomainOf ·
 *   servedDomainsOf · anyServedDomains · setServedDomainsForTest
 * @usage const served = servedDomain('calendar.example.com'); // { owner, filename, label, primary, ... } | null
 * @version-history
 *   v1.0.0 — 2026-12-01 — Initial.
 */
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { logger } from '../../utils/logger.js';
import { parseRecord, stateOf, isServed } from './contract.js';
import { readRetired } from './store.js';

/** One address the node answers. */
export interface ServedDomain {
  domain: string;
  owner: string;
  filename: string;
  /** The app's label on the app host: the app origin this address stands in for. */
  label: string;
  primary: boolean;
  /** The app's primary served address, when it has one. */
  primaryDomain: string | null;
  others: 'redirect' | 'site';
}

let byHost = new Map<string, ServedDomain>();
let byApp = new Map<string, ServedDomain[]>();
/**
 * Every own domain the node knows and does not serve: waiting, suspended, declined, ended, or removed
 * with its certificate maybe still on the server. A request there must not reach the node's own pages
 * and sign-in, which would then stand on somebody's domain (middleware/subdomain.ts answers 404).
 */
let unserved = new Set<string>();

function index(list: ServedDomain[]): void {
  const hosts = new Map<string, ServedDomain>();
  const apps = new Map<string, ServedDomain[]>();
  for (const d of list) {
    hosts.set(d.domain, d);
    const key = `${d.owner}/${d.filename}`;
    apps.set(key, [...(apps.get(key) ?? []), d]);
  }
  // Each app's primary is the one marked primary among its served addresses, else none: a
  // redirect to an address that is not served would send the visitor nowhere.
  for (const [, ds] of apps) {
    const primary = ds.find(d => d.primary)?.domain ?? null;
    for (const d of ds) d.primaryDomain = primary;
  }
  byHost = hosts;
  byApp = apps;
}

/** Read the table again. Never throws: on a failure the previous map stays. */
export async function refreshAppDomains(ctx: { storage: Storage; config: AimeatConfig }): Promise<void> {
  try {
    const rows = await ctx.storage.listAppDomains({ limit: 5000 });
    const now = new Date().toISOString();
    const served = rows.map(r => parseRecord(r.record)).filter(r => r !== null && isServed(stateOf(r, now)));
    const servedNames = new Set(served.map(r => r?.domain));
    unserved = new Set([...rows.map(r => r.domain), ...(await readRetired(ctx))].filter(d => !servedNames.has(d)));
    if (served.length === 0) { index([]); return; }
    const sites = await ctx.storage.listSubdomainSites();
    const labelOf = new Map(sites.filter(s => s.enabled && s.kind === 'app').map(s => [s.target, s.subdomain]));
    const list: ServedDomain[] = [];
    for (const r of served) {
      if (!r) continue;
      const label = labelOf.get(`${r.owner}/${r.filename}`);
      if (!label) {
        logger.warn('app-domains: a served address has no app label, so it is not answered', { domain: r.domain, app: `${r.owner}/${r.filename}` });
        continue;
      }
      list.push({ domain: r.domain, owner: r.owner, filename: r.filename, label, primary: r.primary, primaryDomain: null, others: r.others });
    }
    index(list);
  } catch (err) {
    logger.warn('app-domains: the served addresses were not read again', { error: String(err) });
  }
}

/** The app served at this host (lower case, no port), or null. */
export function servedDomain(host: string): ServedDomain | null {
  return byHost.size === 0 ? null : byHost.get(host) ?? null;
}

/** The app's primary served address, or null. */
export function primaryDomainOf(owner: string, filename: string): string | null {
  return byApp.get(`${owner}/${filename}`)?.[0]?.primaryDomain ?? null;
}

/** Every served address of the app. */
export function servedDomainsOf(owner: string, filename: string): ServedDomain[] {
  return byApp.get(`${owner}/${filename}`) ?? [];
}

/** True for an own domain the node knows and does not serve now. */
export function isUnservedDomain(host: string): boolean {
  return unserved.size > 0 && unserved.has(host);
}

export function anyServedDomains(): boolean {
  return byHost.size > 0;
}

/** Unit tests only: set the map directly. */
export function setServedDomainsForTest(list: Array<Omit<ServedDomain, 'primaryDomain'>>): void {
  index(list.map(d => ({ ...d, primaryDomain: null })));
}

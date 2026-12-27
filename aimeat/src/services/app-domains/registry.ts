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
 *   2026-12-23 — refreshAppDomains answers whether the read worked (services/process/bus-relay.ts; F-177500586e).
 *   v1.1.0 — 2026-12-22 — The label is the app's label now; an unproven name is not answered 404, wherever
 *     it leads (Jouni, 2026-12-22); overlapping reads end in the order they started; every page of the
 *     table is read (security review portion 30, F-c2f9235fd1, F-c6a89c8cb3, F-6ed2af6168, F-2067368c8b).
 *   v1.0.0 — 2026-12-01 — Initial.
 */
import type { Storage, SubdomainSiteRecord } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { localAccountName } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { stateOf, isServed, hasCertificate, type AppDomainRecord } from './internal/contract.js';
import { listAllDomains, readRetired } from './store.js';

/** Subdomain mappings read at a time. */
const SITES_PAGE = 500;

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

// process-local: a copy of the stored domains, read again when another process changes one (the `app-domains` event)
let byHost = new Map<string, ServedDomain>();
// process-local: the same copy, by app
let byApp = new Map<string, ServedDomain[]>();
/**
 * Own domains the node knows and does not serve: suspended, declined, ended or waiting, or removed with
 * their certificate maybe still on the server. A request there must not reach the node's own pages
 * and sign-in, which would then stand on somebody's domain (middleware/subdomain.ts answers 404).
 *
 * A name nobody proved is a claim, and it takes nothing from the node: the node may be answering there
 * already under a name its configuration does not hold (an alias, an internal name, an old domain, a
 * name only a hosts file knows), so it is not on the list, wherever it leads (security review portion
 * 30, F-c6a89c8cb3; Jouni, 2026-12-22). It has no certificate, so the claim brings nobody to the node
 * there over TLS.
 */
// process-local: the same copy, the names not served
let unserved = new Set<string>();

// process-local: the order of this process's own reads of the table
let started = 0;
// process-local: the latest read whose answer is in the copies above
let applied = 0;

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

/** The mapping's target names this app: the owner part an account name, or a full identity of this node. */
function targetIs(site: SubdomainSiteRecord, r: AppDomainRecord): boolean {
  const slash = site.target.indexOf('/');
  return site.kind === 'app' && slash > 0 && site.target.slice(slash + 1) === r.filename && localAccountName(site.target.slice(0, slash)) === r.owner;
}

/**
 * The app's label now: the one the address was added with while it is still this app's (a label an
 * operator turned off serves nothing here either), else the one the app has instead, else none. A
 * label that names another app serves that app, on this owner's domain (F-c2f9235fd1). The mappings are
 * read by label, and in pages only for the apps whose label changed.
 */
async function labelsNow(storage: Storage, served: AppDomainRecord[]): Promise<Map<string, string>> {
  const labels = new Map<string, string>();
  const moved: AppDomainRecord[] = [];
  for (const r of served) {
    const site = await storage.getSubdomainSite(r.label);
    if (site && targetIs(site, r)) labels.set(r.domain, site.subdomain);
    else moved.push(r);
  }
  for (let after: string | undefined; moved.length > 0;) {
    const page = await storage.listSubdomainSitesPage({ ...(after ? { after } : {}), limit: SITES_PAGE });
    for (const s of page) {
      if (!s.enabled) continue;
      for (const r of moved) if (!labels.has(r.domain) && targetIs(s, r)) labels.set(r.domain, s.subdomain);
    }
    if (page.length < SITES_PAGE) break;
    after = page[page.length - 1].subdomain;
  }
  return labels;
}

/**
 * Read the table again. Never throws: on a failure the previous map stays. Reads may overlap, and one
 * that started earlier and ends later is dropped: every change is followed by a read that starts after
 * it, so the latest started read is the one that has seen every change (F-6ed2af6168). Answers false
 * when the read failed, so the bus reads again (services/process/bus-relay.ts, F-177500586e).
 */
export async function refreshAppDomains(ctx: { storage: Storage; config: AimeatConfig }): Promise<boolean> {
  const turn = ++started;
  try {
    const all = await listAllDomains(ctx);
    const retired = await readRetired(ctx);
    const now = new Date().toISOString();
    const served = all.filter(r => isServed(stateOf(r, now)));
    const labels = await labelsNow(ctx.storage, served);
    const list: ServedDomain[] = [];
    for (const r of served) {
      const label = labels.get(r.domain);
      if (!label) {
        logger.warn('app-domains: the app of a served address has no label now, so the address is not answered', { domain: r.domain, app: `${r.owner}/${r.filename}`, label: r.label });
        continue;
      }
      list.push({ domain: r.domain, owner: r.owner, filename: r.filename, label, primary: r.primary, primaryDomain: null, others: r.others });
    }
    if (turn < applied) return true;   // a read that started later is in force
    applied = turn;
    const answered = new Set(list.map(d => d.domain));
    const silent = all.filter(r => !!r.verifiedAt || hasCertificate(r)).map(r => r.domain);
    unserved = new Set([...silent, ...retired].filter(d => !answered.has(d)));
    index(list);
    return true;
  } catch (err) {
    logger.warn('app-domains: the served addresses were not read again', { error: String(err) });
    return false;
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

/** True for an own domain the node knows and does not serve now (see `unserved` for an unproven one). */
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

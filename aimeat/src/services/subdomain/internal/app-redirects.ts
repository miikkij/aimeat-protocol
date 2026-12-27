/**
 * @file src/services/subdomain/internal/app-redirects.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A redirect on the Subdomains page that leads to an app of this node, when that app is
 *   deleted (Jouni, 2026-12-22):
 *
 *   - AN OPERATOR'S REDIRECT STAYS as the operator set it. It leads to nothing until the app is
 *     published again or the operator changes it, so the row takes the time the app went (`heldSince`),
 *     which the Subdomains page shows, and the operators get one notice for the redirect
 *     (./redirect-empty-notice.ts).
 *   - THE APP'S LABEL IS NOT RELEASED while such a redirect leads to it (services/subdomain/held-app-labels.ts
 *     asks labelsKeptByRedirects), so no other owner's app ever receives the redirect's visitors.
 *   - A forward an owner made by moving an app to another of their own (services/app/move-ops.ts) is not
 *     the operator's: it goes with the app it leads to, as that app's own labels do.
 *
 *   Nothing here changes a row's kind or target, so no app starts running on the node's own domain. This
 *   file imports no service: ./names.ts reads it, which the app publishing services import.
 * @structure addressedLabel · isOwnersForward · redirectsTo · labelsKeptByRedirects · clearRedirectMarks
 * @usage
 *   const kept = labelsKeptByRedirects(sites, config); if (kept.has(site.subdomain)) keep the label;
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 30, coherence C2).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage, SubdomainSiteRecord } from '../../../storage/interface.js';
import { localAccountName } from '../../../utils/gaii.js';

type HostConfig = Pick<AimeatConfig, 'appHost' | 'baseUrl'>;

/** The label a URL addresses on the app host (`<label>.<appHost>`) or on the node's own domain (`<label>.<apex>`), else null. */
export function addressedLabel(url: string, config: HostConfig): string | null {
  if (!URL.canParse(url)) return null;
  const host = new URL(url).hostname.toLowerCase();
  const apex = URL.canParse(config.baseUrl) ? new URL(config.baseUrl).hostname.toLowerCase() : '';
  for (const parent of [config.appHost?.toLowerCase(), apex]) {
    if (!parent || !host.endsWith(`.${parent}`)) continue;
    const label = host.slice(0, -(parent.length + 1));
    return label && !label.includes('.') ? label : null;
  }
  return null;
}

/**
 * Whether a redirect row is a forward `appOwner` made by moving an app of their own
 * (services/app/move-ops.ts): it keeps the label a publish gave that account. Every other redirect is
 * the operator's, one the operator made of a publisher's label included.
 */
export function isOwnersForward(site: SubdomainSiteRecord, appOwner: string): boolean {
  return site.kind === 'redirect' && site.origin === 'publisher' && localAccountName(site.createdBy) === localAccountName(appOwner);
}

/** The redirects among `sites` that lead to one of `labels`. */
export function redirectsTo(sites: SubdomainSiteRecord[], labels: ReadonlySet<string>, config: HostConfig): SubdomainSiteRecord[] {
  return sites.filter(s => s.kind === 'redirect' && labels.has(addressedLabel(s.target, config) ?? ''));
}

/** The app labels an operator's redirect leads to, each with its redirects: none of them is released. */
export function labelsKeptByRedirects(sites: SubdomainSiteRecord[], config: HostConfig): Map<string, SubdomainSiteRecord[]> {
  const apps = new Map(sites.filter(s => s.kind === 'app').map(s => [s.subdomain, s]));
  const kept = new Map<string, SubdomainSiteRecord[]>();
  for (const s of sites) {
    const label = s.kind === 'redirect' ? addressedLabel(s.target, config) : null;
    const app = label ? apps.get(label) : undefined;
    if (!label || !app || isOwnersForward(s, app.target.slice(0, app.target.indexOf('/')))) continue;
    kept.set(label, [...(kept.get(label) ?? []), s]);
  }
  return kept;
}

/** The app these redirects lead to is there again: the mark goes, and a later delete gives a new notice. */
export async function clearRedirectMarks(storage: Storage, redirects: SubdomainSiteRecord[]): Promise<void> {
  for (const s of redirects) {
    if (s.heldSince) await storage.updateSubdomainSite(s.subdomain, { heldSince: null, updatedAt: s.updatedAt });
  }
}

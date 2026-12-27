/**
 * @file src/services/subdomain/origin-site.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The mapping behind a request's origin: the row of the label the subdomain middleware read
 *   off the Host (middleware/subdomain.ts).
 *
 *   AN APP'S OWN DOMAIN stands in for the app's label, and which label that is comes from a copy the
 *   process holds (services/app-domains-record/registry.ts), read again after a change and by the sweep. When an
 *   operator points the label at another app, that copy may still name it, and the domain of one owner
 *   would run another app. So on an own domain the row counts only while it serves that domain's app.
 *   Every reader of a request's mapping asks here.
 * @structure OriginRequest · siteOfOrigin(storage, req, label?)
 * @usage const site = await siteOfOrigin(storage, req); if (!site || !site.enabled) return notFound();
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 30, F-c2f9235fd1, the part FY1 left).
 */
import type { Storage, SubdomainSiteRecord } from '../../storage/interface.js';
import { localAccountName } from '../../utils/gaii.js';

/** The facts of a request this reads; an Express request fits. */
export interface OriginRequest {
  subdomain?: string | null;
  /** The own domain the request arrived on, and the app it belongs to. */
  appDomain?: { owner: string; filename: string } | null;
}

/** Whether a target ("owner/filename", the owner a name or a full identity) names this app. */
function targetNames(target: string, app: { owner: string; filename: string }): boolean {
  const slash = target.indexOf('/');
  return slash > 0 && target.slice(slash + 1) === app.filename && localAccountName(target.slice(0, slash)) === app.owner;
}

/** The mapping of the request's label (or of `label`, for the label a draft label belongs to), or null. */
export async function siteOfOrigin(
  storage: Pick<Storage, 'getSubdomainSite'>, req: OriginRequest, label: string | null | undefined = req.subdomain,
): Promise<SubdomainSiteRecord | null> {
  if (!label) return null;
  const site = await storage.getSubdomainSite(label);
  if (!site) return null;
  if (req.appDomain && !(site.kind === 'app' && targetNames(site.target, req.appDomain))) return null;
  return site;
}

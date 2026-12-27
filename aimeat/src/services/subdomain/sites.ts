/**
 * @file src/services/subdomain/sites.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Managing which subdomain label points where: list, create, update and delete a
 *   mapping, with the validation and the refusals the operator's doors have always given. One
 *   implementation for /v1/admin/subdomains and for any tool that manages the same list, so the
 *   rules (reserved names, label shape, a restricted app kept off its own address) cannot differ by
 *   door. Serving a request on a label is not here: that is routes/subdomains.ts, on the hot path.
 *
 *   Who may call these is the caller's decision, not this file's: the routes put them behind
 *   requireOperatorPrincipal with operator:admin. `createdBy` is the caller's resolved identity.
 * @structure
 *   - SubdomainRefusal: { ok: false, status, code, message }, the refusal each door renders
 *   - SubdomainSiteInput: the body fields (subdomain, kind, target, enabled), unvalidated
 *   - listSubdomainSites(storage)
 *   - createSubdomainSite(storage, config, input, createdBy)
 *   - updateSubdomainSite(storage, config, subdomain, input)
 *   - deleteSubdomainSite(storage, config, subdomain)
 * @usage
 *   import { createSubdomainSite } from './sites.js';
 *   const out = await createSubdomainSite(storage, config, req.body ?? {}, resolveIdentity(req.auth!, config.nodeId));
 *   if (!out.ok) return res.status(out.status).json(error(config.nodeId, out.code, out.message));
 * @version-history
 *   v1.6.0 — 2026-12-22 — A redirect the operator sets on a publisher's label is the operator's, and a
 *     changed target takes the mark of its deleted app off (./app-redirects.ts; Jouni, 2026-12-22).
 *   v1.5.0 — 2026-12-22 — A changed or removed mapping is followed by the apps' own domains at once
 *     (security review portion 30, F-c2f9235fd1).
 *   2026-11-20 — An app target named without `.html` is stored as the app's file (services/app-record/app-ref.ts).
 *   2026-11-13 — resolveAppTarget comes from services/app-access.ts, not from a route file (structure
 *     programme 2026-11, unit 4).
 *   v1.4.0 — 2026-10-25 — A mapping created here has origin 'operator' (served on the apex namespace
 *     too), and an update takes `origin` ('operator' | 'publisher', else 400 INVALID_ORIGIN): the
 *     operator's decision on a row the start step could not classify (secaudit2026oct22).
 *   v1.3.0 — 2026-10-24 — A node name (services/subdomain-node-labels.ts: login, account, pay...) is
 *     refused as kind app on create, and a change of kind to app on one is refused; a redirect there
 *     is accepted, and an existing app row on one is kept (secaudit2026oct22).
 *   v1.2.0 — 2026-10-17 — An app that needs a sign-in may be mapped to an address: only a code or a
 *     payment refuses (appNeedsCodeOrPayment), because the address serves it against a grant.
 *   v1.1.0 — 2026-10-06 — A name ending in `--draft` is refused: it is the address of an app's draft
 *     (secaudit 2026-10 follow-up, A2).
 *   v1.0.0 — 2026-09-27 — Extracted from routes/subdomain-admin.ts v1.0.0, same validation, codes,
 *     messages and writes, when an agent holding operator:admin was allowed to manage the list.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, SubdomainSiteRecord } from '../../storage/interface.js';
import { resolveAppTarget } from '../app-record/access-facts.js';
import { RESERVED_SUBDOMAINS, SUBDOMAIN_RE, draftBaseLabel, DRAFT_LABEL_SUFFIX } from './names.js';
import { appNeedsCodeOrPayment } from '../app-record/access-facts.js';
import { isNodeApexLabel } from './node-labels.js';
import { resolveOwnerAppRef } from '../app-record/app-ref.js';
import { refreshAppDomains } from '../app-domains-record/registry.js';
import { emitChange } from '../event-bus.js';
import { localAccountOf } from '../../utils/gaii.js';
import { isOperatorAccount } from '../../utils/operator-account.js';

/** A refusal, in the shape each door renders as its own error envelope. */
export interface SubdomainRefusal {
  ok: false;
  status: 400 | 404 | 409;
  code: 'INVALID_SUBDOMAIN' | 'RESERVED_SUBDOMAIN' | 'INVALID_KIND' | 'INVALID_TARGET' | 'INVALID_ORIGIN'
    | 'APP_NOT_FOUND' | 'APP_RESTRICTED' | 'ALREADY_EXISTS' | 'NOT_FOUND';
  message: string;
}

/** The fields a caller sends, as received. Every one is validated here. */
export interface SubdomainSiteInput {
  subdomain?: unknown;
  kind?: unknown;
  target?: unknown;
  enabled?: unknown;
  /** Update only: 'operator' or 'publisher'. A create is always 'operator'. */
  origin?: unknown;
}

function refuse(status: SubdomainRefusal['status'], code: SubdomainRefusal['code'], message: string): SubdomainRefusal {
  return { ok: false, status, code, message };
}

/** A node name (services/subdomain/node-labels.ts) takes a redirect, never an app. */
function nodeLabelRefusal(subdomain: string): SubdomainRefusal {
  return refuse(400, 'RESERVED_SUBDOMAIN',
    `People read "${subdomain}" as this node's own page, so it can only be a redirect. Choose a different name for an app.`);
}

/** Validates a kind+target pair. Null when it holds. */
async function checkTarget(storage: Storage, config: AimeatConfig, kind: string, target: string): Promise<SubdomainRefusal | null> {
  if (kind === 'redirect') {
    if (!/^https?:\/\/\S+$/.test(target)) {
      return refuse(400, 'INVALID_TARGET', 'Redirect target must be an absolute http(s) URL');
    }
    return null;
  }
  // kind === 'app'
  const app = await resolveAppTarget(storage, target);
  if (!app) {
    return refuse(404, 'APP_NOT_FOUND', `No published app matches target "${target}" (expected "owner/filename")`);
  }
  // A code or a payment only: an app that needs a sign-in is served at its own address against a grant.
  if (appNeedsCodeOrPayment(config, app)) {
    return refuse(400, 'APP_RESTRICTED', 'An app that needs a code or a payment cannot be served at its own web address. Serve it from the main site instead.');
  }
  return null;
}

/** Every mapping on the node. */
export async function listSubdomainSites(storage: Storage): Promise<{ sites: SubdomainSiteRecord[]; total: number }> {
  const sites = await storage.listSubdomainSites();
  return { sites, total: sites.length };
}

/**
 * Create a mapping. `kind` defaults to 'app' and `enabled` to true. Refuses a malformed or reserved
 * label, an unknown kind, a missing or invalid target, and a label that is already mapped.
 */
export async function createSubdomainSite(
  storage: Storage,
  config: AimeatConfig,
  input: SubdomainSiteInput,
  createdBy: string,
): Promise<{ ok: true; site: SubdomainSiteRecord } | SubdomainRefusal> {
  const subdomain = String(input.subdomain ?? '').trim().toLowerCase();
  const kind = String(input.kind ?? 'app');
  // `alice/shop` names `alice/shop.html` (services/app-record/app-ref.ts); the stored target names the file,
  // which is what the app-grant redirect and the publish compare it with.
  const rawTarget = String(input.target ?? '').trim();
  const target = kind === 'app' ? await resolveOwnerAppRef(storage, rawTarget) : rawTarget;
  const enabled = input.enabled === undefined ? true : Boolean(input.enabled);

  if (!SUBDOMAIN_RE.test(subdomain)) {
    return refuse(400, 'INVALID_SUBDOMAIN',
      'Subdomain must be 2-63 chars of lowercase a-z, 0-9 and hyphens, not starting or ending with a hyphen');
  }
  if (RESERVED_SUBDOMAINS.has(subdomain)) {
    return refuse(400, 'RESERVED_SUBDOMAIN', `The name "${subdomain}" is kept for the node itself. Choose a different one.`);
  }
  // `<sub>--draft` is the address of an app's draft (routes/subdomains.ts DRAFT_LABEL_SUFFIX).
  if (draftBaseLabel(subdomain) !== null) {
    return refuse(400, 'RESERVED_SUBDOMAIN', `A name ending in "${DRAFT_LABEL_SUFFIX}" is kept for an app's draft. Choose a different one.`);
  }
  if (kind !== 'app' && kind !== 'redirect') {
    return refuse(400, 'INVALID_KIND', 'kind must be "app" or "redirect"');
  }
  if (kind === 'app' && isNodeApexLabel(subdomain, config)) return nodeLabelRefusal(subdomain);
  if (!target) {
    return refuse(400, 'INVALID_TARGET', 'target is required');
  }
  const bad = await checkTarget(storage, config, kind, target);
  if (bad) return bad;

  if (await storage.getSubdomainSite(subdomain)) {
    return refuse(409, 'ALREADY_EXISTS', `Subdomain "${subdomain}" is already mapped`);
  }

  const now = new Date().toISOString();
  // A mapping made here is the operator's own site, served on the apex namespace too
  // (services/subdomain/site-origin.ts).
  const site: SubdomainSiteRecord = {
    subdomain, kind, target, enabled,
    createdBy,
    createdAt: now, updatedAt: now,
    origin: 'operator',
  };
  await storage.createSubdomainSite(site);
  return { ok: true, site };
}

/**
 * Update kind, target or enabled on an existing mapping. The effective kind+target pair is validated
 * again whenever either changes. `site` is what storage answers after the write.
 */
export async function updateSubdomainSite(
  storage: Storage,
  config: AimeatConfig,
  subdomainRaw: string,
  input: SubdomainSiteInput,
): Promise<{ ok: true; site: SubdomainSiteRecord | null } | SubdomainRefusal> {
  const subdomain = subdomainRaw.trim().toLowerCase();
  const existing = await storage.getSubdomainSite(subdomain);
  if (!existing) {
    return refuse(404, 'NOT_FOUND', `Subdomain "${subdomain}" is not mapped`);
  }

  const updates: Partial<Pick<SubdomainSiteRecord, 'kind' | 'target' | 'enabled' | 'origin' | 'heldSince'>> = {};
  // The operator's decision on who the label belongs to: 'operator' serves the app on the apex
  // namespace too, 'publisher' only on its app origin (services/subdomain/site-origin.ts).
  if (input.origin !== undefined) {
    if (input.origin !== 'operator' && input.origin !== 'publisher') {
      return refuse(400, 'INVALID_ORIGIN', 'origin must be "operator" (served at <label>.<apex> too) or "publisher" (served only at its app address)');
    }
    updates.origin = input.origin;
  }
  if (input.kind !== undefined) {
    if (input.kind !== 'app' && input.kind !== 'redirect') {
      return refuse(400, 'INVALID_KIND', 'kind must be "app" or "redirect"');
    }
    updates.kind = input.kind;
    // An existing app row on a node name keeps working; it only cannot be made into one.
    if (input.kind === 'app' && existing.kind !== 'app' && isNodeApexLabel(subdomain, config)) return nodeLabelRefusal(subdomain);
  }
  if (input.target !== undefined) {
    const raw = String(input.target).trim();
    updates.target = (updates.kind ?? existing.kind) === 'app' ? await resolveOwnerAppRef(storage, raw) : raw;
  }
  if (input.enabled !== undefined) updates.enabled = Boolean(input.enabled);

  // Cross-validate the effective kind/target pair when either changes
  if (updates.kind !== undefined || updates.target !== undefined) {
    const kind = updates.kind ?? existing.kind;
    const target = updates.target ?? existing.target;
    if (!target) {
      return refuse(400, 'INVALID_TARGET', 'target is required');
    }
    const bad = await checkTarget(storage, config, kind, target);
    if (bad) return bad;
    // The mark says when the app of the earlier target went (./held-app-labels.ts, ./app-redirects.ts).
    if (target !== existing.target || kind !== existing.kind) updates.heldSince = null;
    if (updates.origin === undefined) {
      const origin = await originAfter(storage, existing, kind);
      if (origin) updates.origin = origin;
    }
  }

  const site = await storage.updateSubdomainSite(subdomain, updates);
  await domainsFollow(storage, config);
  return { ok: true, site };
}

/**
 * Whose the row is after the operator changed its kind or target and named no `origin`, or null to keep
 * it. A redirect the operator sets is the operator's, also on a label a publish gave an app: it stays
 * when the app it leads to is deleted (./app-redirects.ts). Such a label made into an app again is a
 * publisher's, as before the redirect: an app runs on the node's own domain only on a label an
 * operator made, or where the operator names origin 'operator'.
 */
async function originAfter(storage: Storage, existing: SubdomainSiteRecord, kind: string): Promise<SubdomainSiteRecord['origin']> {
  if (kind === 'redirect') return 'operator';
  if (existing.kind !== 'redirect') return null;
  const creator = localAccountOf(existing.createdBy);
  return creator && isOperatorAccount(await storage.getOwner(creator)) ? null : 'publisher';
}

/**
 * An app's own domains follow its label (services/app-domains-record/registry.ts), which every process keeps a
 * copy of: read it again now, here and in the other processes, not at the next sweep. Until a process has
 * read it, a request on the domain answers not found when the label serves another app (./origin-site.ts).
 */
async function domainsFollow(storage: Storage, config: AimeatConfig): Promise<void> {
  await refreshAppDomains({ storage, config });
  emitChange('app-domains');
}

/** Remove a mapping. NOT_FOUND when the label was not mapped. */
export async function deleteSubdomainSite(
  storage: Storage,
  config: AimeatConfig,
  subdomainRaw: string,
): Promise<{ ok: true; deleted: true; subdomain: string } | SubdomainRefusal> {
  const subdomain = subdomainRaw.trim().toLowerCase();
  const deleted = await storage.deleteSubdomainSite(subdomain);
  if (!deleted) {
    return refuse(404, 'NOT_FOUND', `Subdomain "${subdomain}" is not mapped`);
  }
  await domainsFollow(storage, config);
  return { ok: true, deleted: true, subdomain };
}

/**
 * @file src/services/app-address/origin-target.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Origin → grant target: which published thing is running at `<sub>.apps.<apex>`,
 *   `<username>.portfolio.<apex>` or `<slug>.co.<apex>`, and who owns it.
 *
 *   This is the binding that ties a token to exactly ONE app origin, and it is the reason apps
 *   cannot impersonate each other. It lived inline in the silent SSO bridge until a second caller
 *   needed it (the contact picker, TARGET-063). Two callers deriving the same binding separately is
 *   how one of them ends up with a slightly different idea of which app is asking — so it is one
 *   function, and both doors ask it rather than reading a hostname themselves.
 *
 *   The single-label rule is load-bearing in both families: `a.b.apps.example` must NOT resolve, or
 *   a nested subdomain could stand in for the app one level up.
 * @structure PORTFOLIO_TARGET_PREFIX · isPortfolioTarget · appOriginHostFamily · appOfRequestOrigin ·
 *   resolveAppOriginTarget · appAtRedirect · resolveFrameAppTarget · namedByFileOnly · appRecordForAuthorize
 * @usage const resolved = await resolveAppOriginTarget(config, storage, req.query.origin);
 * @version-history
 *   2026-12-28 — An app of a closed account that an organism's members keep is a target they can sign in to
 *     (security review portion 85, C-4).
 *   2026-12-27 — appRecordForAuthorize answers null for a hidden app with moderation.hide_closed_content on
 *     (consumer accounts phase 5).
 *   2026-12-26 — The company of an erased account is no principal (utils/company-served.ts, security
 *     review portion 79, lead 1).
 *   2026-12-26 — The frame's target says when only its owner opens the app (`ownerOnly`).
 *   2026-12-22 — An own domain binds to its own app only, whatever its label serves now (security review
 *     portion 30, F-c2f9235fd1).
 *   2026-12-01 — appOriginHostFamily: an app's own address the node verified (services/app-domains/) is
 *     the app family, with the app's own label, so the grant redirect check, the silent bridge and the
 *     contact picker bind it to its app like the app's address on the app host.
 *   2026-11-13 — resolvePublishedPortfolio is imported from services/portfolio-record/published.ts, where it
 *     lives, and not through the re-export in routes/portfolio.ts (structure programme 2026-11, unit 4).
 *   v1.8.0 — 2026-11-02 — appRecordForAuthorize: authorize from an app's draft origin reads the draft
 *     when the app was never published; it answered 404 APP_NOT_FOUND.
 *   v1.7.0 — 2026-10-06 — appOfRequestOrigin: the app a request's per-app origin serves, and whether
 *     it is the draft origin, for a route that runs app code there (audit of the secaudit last items).
 *   v1.6.0 — 2026-10-06 — An app's draft origin (`<sub>--draft.<appHost>`) resolves to its app with
 *     `unpublished: true` and the app's own origin, so a caller grants the draft's code nothing
 *     silently (secaudit 2026-10 follow-up, A2).
 *   v1.5.0 — 2026-10-05 — appOriginHostFamily: the one test of which address family a host belongs
 *     to, used here and by the grant redirect check in routes/app-grants.ts (secaudit 2026-10, C8).
 *   v1.4.0 — 2026-10-04 — The isolated frame's answer names the app by its own name, which the record
 *     it already reads carries; it named the file, and the grant kept that label ("ansapolku.html").
 *   v1.3.0 — 2026-09-26 — resolveFrameAppTarget answers on every node: the App Catalog's preview
 *     asks by name too, and it handed the owner's session to the code it previewed instead.
 *   v1.2.0 — 2026-09-25 — resolveFrameAppTarget: the app the isolated frame's page asks for, by its
 *     `owner/filename`, on a node several people share with no app origin (audit A7-1). There an app
 *     has no address of its own to be bound by, and the page asking is the node's own.
 *   v1.1.0 — 2026-08-23 — The company origin resolves. `deriveCoHost` makes `co.<apex>` a SIBLING of
 *     `apps.<apex>` rather than a child, so `host.endsWith('.' + appHost)` never matched it: an app
 *     served as a company's front page was anonymous and had no way to sign anyone in. It resolves
 *     through the company registry the serving path uses, with that path's own refusals, and only a
 *     front page of kind 'app' is a principal — a redirect, a company document or an unclaimed
 *     address is not something a token can be bound to.
 *   v1.0.0 — 2026-08-17 — Extracted verbatim from routes/app-grants.ts (behaviour unchanged) so the
 *     contact picker binds to an app the same way the silent bridge does.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { AppManifest } from '../../storage/types/apps.js';
import { resolvePublishedPortfolio } from '../portfolio-record/published.js';
import { companyAtAddress } from '../../utils/company-served.js';
import { RESERVED_SUBDOMAINS, SUBDOMAIN_RE, draftBaseLabel, DRAFT_LABEL_SUFFIX } from '../subdomain/names.js';
import { servedDomain } from '../app-domains-record/registry.js';
import { siteOfOrigin, type OriginRequest } from '../subdomain/origin-site.js';
import { appIsOwnerOnly } from '../app-access/access.js';
import { closedContentHidden } from '../../storage/withheld-state.js';
import { localAccountName } from '../../utils/gaii.js';
import { appClosureOf } from '../app-access/access.js';
import { keptByOrganism } from '../app-record/access-facts.js';

/**
 * A grant target for a portfolio origin reads `portfolio:<username>`. An app target reads
 * `owner/filename` and an owner name carries no colon, so the prefix tells the two families apart
 * with no ambiguity. It is minted in exactly one place — resolveAppOriginTarget, below.
 */
export const PORTFOLIO_TARGET_PREFIX = 'portfolio:';

export function isPortfolioTarget(target: string): boolean {
  return target.startsWith(PORTFOLIO_TARGET_PREFIX);
}

/**
 * Which family of this node's published addresses a host belongs to, by its name alone: a per-app
 * subdomain of the app host, a portfolio subdomain, or a company subdomain, each one label deep and
 * never the family's bare host. Null for anything else. The one copy of the host test the grant
 * redirect check (routes/app-grants.ts) and resolveAppOriginTarget below both ask (secaudit
 * 2026-10, C8); the label is returned for the caller that looks it up.
 */
export function appOriginHostFamily(
  config: Pick<AimeatConfig, 'appHost' | 'portfolioOriginEnabled' | 'portfolioHost' | 'coOriginEnabled' | 'coHost'>,
  host: string,
): { family: 'app' | 'portfolio' | 'co'; label: string } | null {
  const h = host.toLowerCase();
  // An app's own address the node verified (services/app-domains/) is that app's origin: the label
  // returned is the app's own label on the app host, so every caller binds to the same app.
  const own = servedDomain(h);
  if (own) return { family: 'app', label: own.label };
  const families: Array<['app' | 'portfolio' | 'co', string]> = [
    ['app', (config.appHost || '').toLowerCase()],
    ['portfolio', (config.portfolioOriginEnabled ? (config.portfolioHost || '') : '').toLowerCase()],
    ['co', (config.coOriginEnabled ? (config.coHost || '') : '').toLowerCase()],
  ];
  for (const [family, base] of families) {
    if (!base || h === base || !h.endsWith('.' + base)) continue;
    const label = h.slice(0, -(base.length + 1));
    return label && !label.includes('.') ? { family, label } : null;
  }
  return null;
}

export { draftBaseLabel, DRAFT_LABEL_SUFFIX };

/** The app's own origin for its draft origin: the same scheme and port, the app's label. */
function appOriginOfDraft(draftOrigin: string, appLabel: string): string {
  const u = new URL(draftOrigin);
  u.hostname = `${appLabel}${u.hostname.slice(u.hostname.indexOf('.'))}`;
  return u.origin;
}

export type AppOriginTarget =
  | {
    ok: true; family: 'app' | 'portfolio'; target: string; name: string; owner: string;
    /** The origin is the app's DRAFT origin (`<sub>--draft.<appHost>`): code the owner has not
     *  published, which may be somebody else's. A caller grants it nothing silently. */
    unpublished?: true;
    /** For a draft origin, the app's own origin, which a grant row names. */
    appOrigin?: string;
    /** Only its owner opens the app: an answer given before the person is known names the file, not `name`. */
    ownerOnly?: true;
  }
  | { ok: false; error: 'app_origin_disabled' | 'bad_origin' | 'unknown_app' };

/**
 * The app a request's per-app origin serves, by the label the subdomain middleware read off the Host:
 * `owner/filename` (null when the label names no enabled app), and whether it is that app's draft
 * origin. Null on any host that is not a per-app origin: the apex, the bare app host, the portfolio
 * and company families. A route that runs app code on an app origin asks this before it serves, so
 * only the origin's own app runs where that app's silent sign-in answers (audit of the secaudit last
 * items, findings 1 and 2).
 */
export async function appOfRequestOrigin(
  storage: Storage, req: { appOrigin?: boolean } & OriginRequest,
): Promise<{ target: string | null; draft: boolean } | null> {
  if (!req.appOrigin || !req.subdomain) return null;
  const draftOf = draftBaseLabel(req.subdomain);
  const site = await siteOfOrigin(storage, req, draftOf ?? req.subdomain);
  const target = site && site.enabled && site.kind === 'app' ? site.target : null;
  return { target, draft: draftOf !== null };
}

/**
 * Resolve a caller-supplied origin to the app (or portfolio) it serves.
 *
 * The origin is a value the CALLER writes, so nothing here trusts it beyond matching it against
 * what this node actually publishes: an app origin resolves only through the subdomain_sites
 * binding, and a portfolio origin only through a published portfolio. Anything else is refused by
 * name rather than defaulted to something.
 */
export async function resolveAppOriginTarget(
  config: AimeatConfig, storage: Storage, origin: string,
): Promise<AppOriginTarget> {
  const appHost = (config.appHost || '').toLowerCase();
  const portfolioHost = (config.portfolioOriginEnabled ? (config.portfolioHost || '') : '').toLowerCase();
  const coHost = (config.coOriginEnabled ? (config.coHost || '') : '').toLowerCase();
  if (!appHost && !portfolioHost && !coHost) return { ok: false, error: 'app_origin_disabled' };

  let host: string;
  try { host = new URL(String(origin ?? '')).hostname.toLowerCase(); } catch { return { ok: false, error: 'bad_origin' }; }

  const family = appOriginHostFamily(config, host);

  if (family?.family === 'app') {
    // A draft origin names the app it belongs to; the code running there is unpublished.
    const draftOf = draftBaseLabel(family.label);
    const sub = draftOf ?? family.label; // single-label per-app subdomain only (appOriginHostFamily)

    // Subdomain → the app it serves. This binding is what ties a token to one app's origin. An own
    // domain binds to its own app only, whatever its label serves now (services/subdomain/origin-site.ts).
    const site = await siteOfOrigin(storage, { appDomain: servedDomain(host) }, sub);
    if (!site || !site.enabled || site.kind !== 'app') return { ok: false, error: 'unknown_app' };
    const slash = site.target.indexOf('/');
    if (slash <= 0) return { ok: false, error: 'unknown_app' };
    return {
      ok: true, family: 'app',
      target: site.target,
      name: site.target.slice(slash + 1),
      owner: site.target.slice(0, slash),
      ...(draftOf !== null ? { unpublished: true as const, appOrigin: appOriginOfDraft(String(origin), sub) } : {}),
    };
  }

  if (family?.family === 'portfolio') {
    const sub = family.label;
    const resolved = await resolvePublishedPortfolio(storage, sub);
    if (!resolved.ok || !resolved.html) return { ok: false, error: 'unknown_app' };
    return {
      ok: true, family: 'portfolio',
      target: `${PORTFOLIO_TARGET_PREFIX}${sub}`,
      name: `${sub}'s portfolio`,
      owner: sub,
    };
  }

  // The company origin. The label is a company SLUG resolved from the company registry, not from
  // the subdomain_sites table the apps family uses, so a company and an app may carry the same word
  // and mean different things. Every refusal here matches the serving path in routes/subdomains.ts:
  // an inactive company, a reserved or malformed label, and a front page that is not an app all
  // answer the same way, so this door is no better an enumeration oracle than that one.
  if (family?.family === 'co') {
    const slug = family.label;
    if (RESERVED_SUBDOMAINS.has(slug) || !SUBDOMAIN_RE.test(slug)) return { ok: false, error: 'unknown_app' };

    const company = await storage.getCompanyBySlug(slug);
    if (!companyAtAddress(company)) return { ok: false, error: 'unknown_app' };

    // Only an app front page is a principal a token can be bound to. A redirect sends the visitor
    // elsewhere, a company document is static HTML with no session, and 'none' means the address is
    // reserved and nothing is published there — none of the three is something to sign in to.
    const target = company.frontPage.kind === 'app' ? (company.frontPage.target || '') : '';
    const slash = target.indexOf('/');
    if (slash <= 0) return { ok: false, error: 'unknown_app' };

    // The target is the app's own `owner/filename`, the same string the apps origin resolves to, so
    // one app carries one grant however the visitor reached it.
    return {
      ok: true, family: 'app',
      target,
      name: target.slice(slash + 1),
      owner: target.slice(0, slash),
    };
  }

  return { ok: false, error: 'bad_origin' };
}

/** The app served at the address of a grant redirect, `owner/filename`, or '' when it is no app's own address. */
export async function appAtRedirect(config: AimeatConfig, storage: Storage, redirectUri: string): Promise<string> {
  const at = await resolveAppOriginTarget(config, storage, redirectUri);
  return at.ok && at.family === 'app' ? at.target : '';
}

/**
 * Resolve the app a page of the node asks for by name, `owner/filename`, to its grant target.
 *
 * Two pages hold app code in an opaque-origin frame of their own and ask for it this way: the
 * isolated frame's page on a node several people share with no app origin, and the App Catalog's
 * preview of code not yet published, on every node. Neither frame has an address a token could be
 * bound by, so the page names the app. The page is the node's own: routes/app-grants.ts lets only a
 * same-origin caller in, and on every node the only code on the node's own origin is the node's pages
 * or, on a node one person uses, that person's own apps, which already hold that person's session.
 *
 * The target is the same `owner/filename` the app origin resolves to, so one app carries one grant
 * however it is reached. An app its operator hid resolves to nothing, as its address answers nothing. One that
 * an organism's members keep while its owner's account is closed resolves with `ownerOnly`, so an answer names
 * its file alone before the person is known; who may sign in is closedToGrantee's (../app/grant-standing.ts).
 * `config` is unused and kept for the shape resolveAppOriginTarget has, which callers pass alike.
 */
export async function resolveFrameAppTarget(
  _config: AimeatConfig, storage: Storage, app: string,
): Promise<AppOriginTarget> {
  const slash = app.indexOf('/');
  if (slash <= 0 || slash === app.length - 1 || app.indexOf('/', slash + 1) >= 0) return { ok: false, error: 'unknown_app' };
  const record = await storage.getAppByOwnerName(app.slice(0, slash), app.slice(slash + 1));
  if (!record || (record.operatorHidden && !keptByOrganism(record))) return { ok: false, error: 'unknown_app' };
  return {
    ok: true, family: 'app',
    target: `${record.ownerName}/${record.filename}`,
    name: record.manifest?.name?.trim() || record.filename,
    owner: record.ownerName,
    ...(namedByFileOnly(record) ? { ownerOnly: true as const } : {}),
  };
}

/** Is this app named by its file alone to somebody the node does not know yet: only its owner opens it, or
 *  only the members of an organism do because its owner's account is closed? */
export function namedByFileOnly(app: { ownerName?: string; filename?: string; access?: string; withheld?: true }): boolean {
  return appIsOwnerOnly(app) || (!!app.ownerName && !!app.filename && keptByOrganism({ ...app, ownerName: app.ownerName, filename: app.filename }));
}

/**
 * The record GET /v1/app-grants/authorize shows on the consent page for `app` ("owner/filename"):
 * the published app, or null when there is none, or when it is hidden and
 * moderation.hide_closed_content is on: nobody signs in to an app that its address does not serve, and the answer is the one a missing app gets.
 * An app that an organism's members keep while its owner's account is closed is served to them, so it answers.
 * Without a published version the draft answers, but only when `redirectUri` is on the app's draft origin and that origin's label is bound to `app`.
 *
 * An app with a draft and no published version runs only at its draft origin. Its sign-in reached
 * authorize there and got 404 APP_NOT_FOUND, because only the published record was read, so the owner
 * could not sign in to their own draft (Jouni, 2026-11-02). The route still checks the binding and
 * keeps the request unbound, so the consent screen shows even to the owner (secaudit 2026-10
 * follow-up, A2). `redirectUri` is an absolute URL the route has already validated.
 */
export async function appRecordForAuthorize(
  config: AimeatConfig, storage: Storage, app: string, redirectUri: string,
): Promise<{ manifest?: AppManifest; access?: string; ownerName?: string; filename?: string; withheld?: true } | null> {
  const slash = app.indexOf('/');
  const owner = app.slice(0, slash);
  const filename = app.slice(slash + 1);
  const published = await storage.getAppByOwnerName(owner, filename);
  if (published) return published.operatorHidden && closedContentHidden() && !keptByOrganism(published) ? null : published;
  // An app decided against, or of a closed account, answers the same way before it was ever published.
  if ((await appClosureOf(storage, { ownerName: localAccountName(owner), filename }))?.operatorHidden) return null;
  const family = appOriginHostFamily(config, new URL(redirectUri).hostname);
  const draftOf = family?.family === 'app' ? draftBaseLabel(family.label) : null;
  if (draftOf === null) return null;
  const site = await storage.getSubdomainSite(draftOf);
  if (!site || !site.enabled || site.kind !== 'app' || site.target !== app) return null;
  return storage.getAppDraft(`${owner}@${config.nodeId}`, filename);
}

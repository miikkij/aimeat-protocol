/**
 * @file src/services/internet-opening/opening-registry.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The openings in force, kept in memory, so the content-access gate and the app gate
 *   answer "is this app or form open to the internet" without a storage read on every request. It
 *   holds one entry per app that is open now, which is a handful, not a number that grows with the
 *   person's data. It is reloaded at start, after every change an opening service makes, and by the
 *   hourly sweep; an entry whose end date has passed stops counting at once, before the sweep closes
 *   its record.
 * @structure refreshOpenings · isAppOpenToInternet · openingOfApp · isFormOpenToInternet · isTargetOpenToInternet ·
 *   anyOpenings · INTAKE_ROUTE · isOpenedIntakeRoute
 * @usage if (isAppOpenToInternet(app.ownerName, app.filename)) ...
 * @version-history
 *   2026-12-30 — refreshOpenings takes the node id alone of the config (opening-store.ts OpeningReads).
 *   v1.0.0 — 2026-10-25 — Initial (wish-corp-moodissa-julkaistu-app-ulosp-in-vahdittuna-ja-listattun).
 *   v1.1.0 — 2026-12-01 — An app served at an address of its own (services/app-domains/) is open to the
 *     internet too: isAppOpenToInternet, isTargetOpenToInternet and anyOpenings say so.
 *   2026-12-23 — refreshOpenings answers whether the read worked, so the bus reads again after a failed
 *     one (services/process/bus-relay.ts; security review portion 46, F-177500586e).
 *   2026-12-24 — isOpenedIntakeRoute reads the path in one pass (stripTrailingSlashes).
 */
import { logger } from '../../utils/logger.js';
import { stripTrailingSlashes } from '../../utils/url-validator.js';
import { servedDomainsOf, anyServedDomains } from '../app-domains-record/registry.js';
import { listOpenings, type OpeningReads } from './opening-store.js';
import type { InternetOpening, IntakeFormRef } from './opening-types.js';

/** The same key as app-intake-forms.ts intakeFormKey, written here so app-access.ts, which reads this
 *  module, pulls in nothing of the publish path. */
const intakeFormKey = (f: IntakeFormRef) => `${f.org}/${f.ws}/${f.formId}`;

let openApps = new Map<string, InternetOpening>();
let openForms = new Map<string, string>();   // form key → the app id that opened it

function live(o: InternetOpening | undefined, now: string): o is InternetOpening {
  return !!o && o.state === 'open' && (!o.until || o.until > now);
}

/** Reload the openings in force from storage. Never throws: a failed read keeps the last list and answers false. */
export async function refreshOpenings(ctx: OpeningReads): Promise<boolean> {
  try {
    const now = new Date().toISOString();
    const apps = new Map<string, InternetOpening>();
    const forms = new Map<string, string>();
    for (const o of await listOpenings(ctx)) {
      if (!live(o, now)) continue;
      apps.set(o.id, o);
      for (const f of o.forms) forms.set(intakeFormKey(f), o.id);
    }
    openApps = apps;
    openForms = forms;
    return true;
  } catch (err) {
    logger.warn('refreshOpenings: the openings were not reloaded; the last list stays in force', { error: String(err) });
    return false;
  }
}

export function openingOfApp(owner: string, filename: string): InternetOpening | undefined {
  const o = openApps.get(`${owner}/${filename}`);
  return live(o, new Date().toISOString()) ? o : undefined;
}

/**
 * True when the app is open to the internet: an opening is live, or the app is served at an address of
 * its own (services/app-domains/). An address of its own opens the app to everyone who types it, which
 * is why a node that shows content to signed-in accounts asks an operator first (app_domains.policy).
 */
export function isAppOpenToInternet(owner: string, filename: string): boolean {
  return openingOfApp(owner, filename) !== undefined || servedDomainsOf(owner, filename).length > 0;
}

export function isFormOpenToInternet(org: string, ws: string, formId: string): boolean {
  const app = openForms.get(intakeFormKey({ org, ws, formId }));
  return !!app && live(openApps.get(app), new Date().toISOString());
}

/** True when the app `owner/filename` (a subdomain site's target) is open to the internet. */
export function isTargetOpenToInternet(target: string | null | undefined): boolean {
  if (!target) return false;
  if (live(openApps.get(target), new Date().toISOString())) return true;
  const slash = target.indexOf('/');
  return slash > 0 && servedDomainsOf(target.slice(0, slash), target.slice(slash + 1)).length > 0;
}

/** True when any app is open: the gate skips its lookups on a node with none. */
export function anyOpenings(): boolean {
  return openApps.size > 0 || anyServedDomains();
}

/**
 * The public intake routes (routes/organisms/intake.ts, intake-thread.ts): the descriptor and the
 * submit at the form's own address, and the conversation steps under it.
 */
export const INTAKE_ROUTE = /^\/v1\/intake\/([A-Za-z0-9_-]+)\/([A-Za-z0-9_-]+)\/([A-Za-z0-9_-]+)(\/thread(?:\/read|\/forget)?)?$/;

/**
 * True when this request is a public intake route of a form that is open to the internet. The ids
 * are matched as written: an organism, workspace and form id hold no character a URL escapes
 * (services/internet-opening/intake-forms.ts), so an escaped segment names no opened form.
 */
export function isOpenedIntakeRoute(method: string, rawPath: string): boolean {
  if (openForms.size === 0) return false;
  const path = rawPath.length > 1 ? stripTrailingSlashes(rawPath) : rawPath;
  const m = INTAKE_ROUTE.exec(path);
  if (!m || m[1] === 'forms') return false;
  const verb = method === 'HEAD' ? 'GET' : method;
  if (m[4] ? verb !== 'POST' : verb !== 'GET' && verb !== 'POST') return false;
  return isFormOpenToInternet(m[1], m[2], m[3]);
}

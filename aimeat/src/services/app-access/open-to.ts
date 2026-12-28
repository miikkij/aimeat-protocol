/**
 * @file src/services/app-access/open-to.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The published apps a list names, read without their bytes, and which of them one reader
 *   may open; and the app an address or a reference names. For the lists that show apps of several
 *   owners to one reader (services/team/tools.ts, services/app/similar.ts).
 * @structure appSummaries · opensFor · appFromAddress
 * @usage const [apps, may] = [await appSummaries(storage, rows), await opensFor(storage, config, caller, app)];
 * @version-history
 *   2026-12-28 — An app of a closed account stays open to its organism's members (security review portion 85, C-4).
 *   v1.0.0 — 2026-12-24 — Initial (wish-yhden-tekem-st-ty-kalusta-tulee-kaikkien-ty-kalu).
 */
import type { AimeatConfig } from '../../config.js';
import type { AppSummaryRecord, Storage } from '../../storage/interface.js';
import type { CallerContext } from '../caller-context.js';
import { isSameAccount } from '../../utils/same-account.js';
import { decodeUriSegment } from '../../utils/uri-decode.js';
import { mayOpenApp } from './access.js';
import { keptByOrganism } from '../app-record/access-facts.js';
import { appOwnerName, resolveOwnerAppRef } from '../app-record/app-ref.js';

const PER_OWNER = 1000;

/** The latest version of each named app, by `<owner GHII> <filename>`. An app that is gone is missing. */
export async function appSummaries(storage: Storage, apps: readonly { ownerGhii: string; filename: string }[]): Promise<Map<string, AppSummaryRecord>> {
  const wanted = new Set(apps.map(a => `${a.ownerGhii} ${a.filename}`));
  const out = new Map<string, AppSummaryRecord>();
  await Promise.all([...new Set(apps.map(a => a.ownerGhii))].map(async ownerGaii => {
    const { apps: rows } = await storage.listApps({ ownerGaii, viewerGhii: ownerGaii, limit: PER_OWNER });
    for (const a of rows) if (wanted.has(`${a.ownerGaii} ${a.filename}`)) out.set(`${a.ownerGaii} ${a.filename}`, a);
  }));
  return out;
}

/** Whether this caller may open the app: its owner, or somebody its access admits while nothing hides it. An app
 *  that only its owner's closed account hides stays open to the members of the organism it is opened to. */
export async function opensFor(storage: Storage, config: AimeatConfig, caller: CallerContext, app: AppSummaryRecord): Promise<boolean> {
  if (caller.anonymous || caller.visitor || !caller.owner) return false;
  if (isSameAccount(caller.owner, app.ownerName)) return true;
  return (!app.operatorHidden || keptByOrganism(app)) && mayOpenApp(storage, config, app, caller.auth);
}

/**
 * The app a person named: `owner/name`, with or without `.html`, or the address they opened it at.
 * Null when it names no published app of this node.
 */
export async function appFromAddress(storage: Storage, config: AimeatConfig, raw: unknown): Promise<{ ownerName: string; filename: string } | null> {
  const text = typeof raw === 'string' ? raw.trim().slice(0, 2000) : '';
  let ref = text;
  if (/^https?:\/\//i.test(text)) {
    const url = URL.parse(text);
    if (!url) return null;
    const host = url.hostname.toLowerCase();
    const apps = (config.appHost || '').toLowerCase().replace(/:\d+$/, '');
    if (apps && host.endsWith(`.${apps}`)) {
      const site = await storage.getSubdomainSite(host.slice(0, -apps.length - 1));
      ref = site?.kind === 'app' && site.enabled ? site.target : '';
    } else {
      const own = host === apps || host === new URL(config.baseUrl).hostname.toLowerCase();
      const path = url.pathname.split('/').filter(Boolean).map(decodeUriSegment);
      const at = path[0] === 'v1' && path[1] === 'apps' ? path.slice(2) : host === apps ? path : [];
      ref = own && at.length >= 2 ? `${at[0]}/${at[1]}` : '';
    }
  }
  const full = await resolveOwnerAppRef(storage, ref);
  const slash = full.indexOf('/');
  if (slash <= 0 || slash === full.length - 1) return null;
  return { ownerName: appOwnerName(full.slice(0, slash)), filename: full.slice(slash + 1) };
}

/**
 * @file src/services/app/catalogue-page.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One page of the app catalogue for one viewer: who may ask "my apps" (own) and "the apps
 *   I help build" (building), the read that answers each, and the per-app download and fork counts.
 *   GET /v1/apps and the MCP tool aimeat_app_list each did all of it. The route refused own and
 *   building to a caller with no account of its own (no session, or the anonymous credential the node
 *   mints in anonymous mode) with 401, because "nobody anonymous has an own, and answering with an
 *   empty list looks like an answer and is not one"; the tool answered that credential an empty list
 *   (structure programme 2026-11, unit 2b, B7).
 *
 *   WHAT STAYS WITH EACH SURFACE. The list options (sort and filters) and the presentation of a row. The
 *   page's bounds are one rule for both (cataloguePageBounds). The building answer is filtered by the
 *   same options and paged by the same bounds.
 *
 *   WHO SEES AN APP WITH AN AUDIENCE. An app opened to signed-in people or to one organism is listed
 *   only to the readers that audience admits (listingAudienceOf); its owner and an operator see it as
 *   before. An app only its owner opens is in no other reader's page: the storage listing leaves it out
 *   by itself, and includeOwnerOnly keeps it for an operator. The building answer lists the apps the
 *   viewer holds a development right on, so it is not filtered.
 * @structure CatalogueViewer · CataloguePage · listingAudienceOf(storage, auth, ownerGhii) ·
 *   cataloguePageBounds(limit, offset) · catalogueAppPage(storage, config, viewer, ask)
 * @usage
 *   const page = await catalogueAppPage(storage, config, viewer, { own, building, list: opts });
 *   if ('refusal' in page) return unauthorized(page.refusal);
 * @version-history
 *   2026-12-26 — An operator's page keeps the apps only their owner opens (includeOwnerOnly).
 *   2026-12-25 — cataloguePageBounds: GET /v1/apps takes the tool's bounds, 1 to 200. The building answer's
 *     tag filter passes an app without a tags list over instead of failing (security review portion 60,
 *     F-f9c1576189, F-0bf231ced5).
 *   2026-12-16 — The page follows each app's audience: an app opened to signed-in people or to one
 *     organism is listed to the readers it admits, its owner and an operator (listingAudienceOf;
 *     decision 2026-12-17). The viewer carries its credential and the operator answer.
 *   v1.0.0 — 2026-11-14 — Initial (structure programme 2026-11, unit 2b part 2, phase B, B7).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { AppListAudience, AppListOptions, AppSummaryRecord } from '../../storage/types/apps.js';
import { manifestHasTag } from '../../storage/types/apps.js';
import { listAppsBuiltFor } from '../app-rights/dev-grant.js';
import { appToll } from '../app-record/pacing.js';
import { isNodeAccount, type AudienceAuth } from '../audience.js';
import { barredAgentFor } from '../place/agent-access.js';

/** Who reads the catalogue. `ownerGhii` is absent for a request with no credential. */
export interface CatalogueViewer {
    /** The identity rights are held under (resolveIdentity, or the session's GAII). */
    principal: string;
    ownerGhii: string | undefined;
    /** The node's shared anonymous principal (isAnonymousPrincipal). */
    anonymous: boolean;
    /** The credential, for the apps opened to signed-in people or to one organism (`req.auth`, the session's `auth`). */
    auth: AudienceAuth | null | undefined;
    /** An operator sees every listed app, whatever its audience. */
    operator: boolean;
}

/**
 * Who reads a public app listing, for the apps whose own setting names an audience
 * (AppListOptions.audience): signed in on this node, and the organisms that admit the caller, as
 * audienceAllows decides one app (services/audience.ts: an active membership of the caller's account,
 * and an agent the organism does not bar). The caller's own apps are always listed.
 */
export async function listingAudienceOf(
    storage: Storage, auth: AudienceAuth | null | undefined, ownerGhii?: string,
): Promise<AppListAudience> {
    const own = ownerGhii ? { ownerGhii } : {};
    if (!isNodeAccount(auth)) return { signedIn: false, organismIds: [], ...own };
    const active = (await storage.listMembershipsByGhii(auth!.owner!)).filter(m => m.status === 'active');
    const organismIds: string[] = [];
    for (const m of active) {
        if (await barredAgentFor(storage, m.organismId, auth!.sub)) continue;
        organismIds.push(m.organismId);
    }
    return { signedIn: true, organismIds, ...own };
}

/**
 * The page a caller asked for, as both surfaces answer it: 1 to 200 rows (50 when no limit is named),
 * from row 0 on. A limit below 1 read a page counted from the end of the list on PostgreSQL and the
 * whole catalogue on SQLite.
 */
export function cataloguePageBounds(limit: number | undefined, offset: number | undefined): { limit: number; offset: number } {
    return {
        limit: limit === undefined || Number.isNaN(limit) ? 50 : Math.min(Math.max(Math.floor(limit), 1), 200),
        offset: offset === undefined || Number.isNaN(offset) ? 0 : Math.max(Math.floor(offset), 0),
    };
}

export type CataloguePage =
    | { refusal: 'own' | 'building' }
    | { apps: AppSummaryRecord[]; total: number; downloadsByApp: Record<string, number>; forksByApp: Record<string, number> };

/**
 * The page `ask.list` names. With `own`, the list is narrowed to the viewer's own apps; with
 * `building`, it is the apps somebody else asked the viewer to help build. Both are refused to a
 * viewer with no account of its own.
 */
export async function catalogueAppPage(
    storage: Storage, config: AimeatConfig, viewer: CatalogueViewer,
    ask: { own: boolean; building: boolean; list: AppListOptions },
): Promise<CataloguePage> {
    const signedIn = !!viewer.ownerGhii && !viewer.anonymous;
    if (ask.own && !signedIn) return { refusal: 'own' };
    if (ask.building && !signedIn) return { refusal: 'building' };

    // An app opened to signed-in people or to one organism is listed only to the readers its audience
    // admits; the owner and an operator see every app as before (decision 2026-12-17,
    // decision-the-app-listing-follows-the-app-s-audience). Its manifest, the crew definitions it
    // bundles included, travels on the row, so the filter keeps those too.
    const audience = ask.own || viewer.operator ? undefined : await listingAudienceOf(storage, viewer.auth, viewer.ownerGhii);
    const list: AppListOptions = {
        ...ask.list, ...cataloguePageBounds(ask.list.limit, ask.list.offset), viewerGhii: viewer.ownerGhii, ...(ask.own ? { ownerGaii: viewer.ownerGhii } : {}), ...(audience ? { audience } : {}),
        ...(viewer.operator ? { includeOwnerOnly: true } : {}),
    };
    let apps: AppSummaryRecord[];
    let total: number;
    if (ask.building) {
        const q = (list.q ?? '').toLowerCase();
        const built = (await listAppsBuiltFor(storage, config, { principal: viewer.principal, viewerGhii: viewer.ownerGhii }))
            .filter(app => (!list.category || app.manifest.category === list.category)
                && (!list.tag || manifestHasTag(app.manifest, list.tag))
                && (!list.freeOnly || !appToll(app.manifest))
                && (!q || `${app.manifest.name} ${app.manifest.description}`.toLowerCase().includes(q)));
        total = built.length;
        apps = built.slice(list.offset!, list.offset! + list.limit!);
    } else {
        ({ apps, total } = await storage.listApps(list));
    }

    // Per-app metrics in two batch queries for the whole page.
    const refs = apps.map(a => ({ ownerGaii: a.ownerGaii, filename: a.filename }));
    const [downloadsByApp, forksByApp] = await Promise.all([
        storage.getAppDownloadsForApps(refs),
        storage.countAppForksForApps(refs),
    ]);
    return { apps, total, downloadsByApp, forksByApp };
}

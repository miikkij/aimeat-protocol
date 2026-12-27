/**
 * @file src/routes/apps/catalogue-admin.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description App-catalog listing + operator moderation routes: GET /v1/apps, GET /v1/admin/apps,
 *   /v1/admin/apps/similar, /v1/admin/apps/watermark/decode, /v1/admin/apps/:owner/:filename/moderate,
 *   DELETE /v1/admin/apps/:owner/:filename. Extracted from src/routes/apps.ts to satisfy max-file-lines.
 * @version-history
 *   2026-12-27 — Hiding an app makes its page layout's record private too (security review U4, decision 8).
 *   2026-12-27 — GET /v1/apps gives an AI the content risk marks of the words another account wrote about its app.
 *   2026-12-26 — Hiding an app makes its data map record private too (security review portion 72, F-3785c13f85).
 *   2026-12-25 — The step that added the 3.x `priceMorsels` mirror to a listed manifest is gone; the answers are unchanged.
 *   2026-12-25 — A negative limit or offset of GET /v1/apps and GET /v1/admin/apps is held to the page
 *     (security review portion 60, F-f9c1576189).
 *   2026-12-24 — A home computer is not asked for its apps.
 *   2026-12-24 — GET /v1/apps answers a repeated `category`, `q` or `tag` with 400 and names it; it answered
 *     500 (Jouni, 2026-12-24).
 *   2026-12-16 — GET /v1/apps lists an app opened to signed-in people or to one organism only to the
 *     readers that audience admits; the owner and an operator see every app as before
 *     (services/app/catalogue-page.ts; decision 2026-12-17).
 *   2026-12-16 — `access_code` of the viewer's own app goes to a caller read-gate.ts mayPassAppCode
 *     passes, the test the app read asks; the same callers as before (security review portion 22, C5).
 *   2026-12-16 — DELETE /v1/admin/apps/:owner/:filename runs services/app/lifecycle.ts operatorDeleteApp, which
 *     aimeat_app_delete with `owner` calls too.
 *   2026-12-08 — A GET /v1/apps row carries `stable_id`, the `organism` the app belongs to (with whether
 *     the viewer manages it) and, for those who may see it, its `custody`; GET /v1/admin/apps adds each
 *     app's space figures (app space phase 4).
 *   2026-11-19 — DELETE /v1/admin/apps/:owner/:filename removes what the app leaves, through the same
 *     removeAppLeftovers the owner's delete runs (services/app/delete-sweep.ts), and its dependency edges.
 *   2026-11-22 — An owner's row carries `tour_invite`, the switch for the guided tour's invitation.
 *   2026-11-14 — GET /v1/apps reads its page, the counts and the own/building refusal through
 *     catalogueAppPage (services/app/catalogue-page.ts), which aimeat_app_list now asks too
 *     (structure programme 2026-11, unit 2b, B7).
 *   2026-10-31 — `screenshot_url` comes from listedScreenshotUrl: where an app's screenshot follows who
 *     may open it, a caller who may open it gets the address with a screenshot grant and anybody else
 *     null; an owner's row carries `screenshot_public` (secaudit2026oct31w2 round 10, W2-12).
 *   2026-10-25 — GET /v1/admin/apps carries open_to and open_to_internet, and GET /v1/apps open_to_internet (services/internet-opening/).
 *   2026-10-23 — The operator's app delete deletes the app's compliance documents (plan doc-mvlftkh9zmc9).
 *   2026-10-21 — GET /v1/apps asks isAnonymousPrincipal for own=true, building=true, the member listing
 *     and the access codes: the minted anonymous token carries no anonymous claim and counted as a
 *     signed-in member (secaudit 2026-10, anonymous-claim-not-signed).
 *   v1.17.0 — 2026-10-18 — GET /v1/apps carries `open_to`, who may open the app: the owner's own value
 *     (anyone, signed-in, organism:<id>), and for everyone else the level only (organism without its
 *     id), so the catalogue can say who opens an app (plan doc-mvcn6c7e4e5q, V2.5).
 *   v1.16.0 — 2026-10-12 — GET /v1/apps carries `listing` (listed, community, unlisted), and a member
 *     of this node (signed in, not anonymous, not a visitor from another node) also gets the apps
 *     other owners listed to the community. GET /v1/admin/apps carries `listing` too.
 *   v1.15.1 — 2026-10-11 — `free_only` means no pacing amount (`tollMorsels`), and every listed manifest
 *     carries the deprecated `priceMorsels` mirror until 4.0.0 (services/app-pacing.ts).
 *   v1.15.0 — 2026-10-09 — The access code of a protected app goes to a caller who could set it: the
 *     owner in person, or a principal of the owner holding app:write. It went to every token acting in
 *     the owner's name, an agent with no scopes and another person's app the owner signed into among
 *     them (secrets audit 2026-10-09, finding 1.5).
 *   v1.14.0 — 2026-10-05 — Requests to peer nodes go through peerFetch (utils/peer-fetch.ts): no redirect, a time limit, and the answer read under a ceiling (secaudit 2026-10, C6).
 *   v1.13.0 — 2026-10-05 — Operator checks ask isOperatorCaller/operatorOverride: the operator's agent holding operator:admin passes as on MCP, and a pass in another person's account writes the operator trail. The operator routes ask requireOperator (askOperator with operator:admin) (secaudit 2026-10, C2).
 *   v1.12.1 — 2026-09-26 — The app owner in the moderate and delete doors comes from localAccountName
 *     (utils/gaii.ts), which keeps an identity of another node whole, so it never names the local
 *     namesake (secaudit 2026-09, F-1).
 *   v1.12.0 — 2026-09-26 — GET /v1/apps strips the owner's own notes through publicAppManifest
 *     (services/app-public-manifest.ts), the one place the MCP read and the purchase receipt use as
 *     well; what the listing shows is unchanged (secaudit 2026-09, A6-10).
 *   v1.11.0 — 2026-09-12 — GET /v1/admin/apps carries `screenshot_url`, the way the public listing
 *     already did. The operator's moderation page could not show the app it was about to take
 *     down, and the copy scan could not put a suspected copy beside the original it matched.
 *   v1.10.0 — 2026-09-05 — GET /v1/apps reads `own`. aimeat_app_list published the parameter on all
 *     three surfaces and this route never read it, so "list my apps" answered with the whole
 *     catalogue and reported success. Refused without a session rather than ignored.
 *   v1.9.0 — 2026-09-03 — GET /v1/apps carries `requires` per app (the dependency map).
 *   v1.8.0 — 2026-08-29 — The listing carries the legal pages as their state; the text is stripped.
 *   v1.7.0 — 2026-08-29 — The public listing strips `authorshipLog`; the reviewer's name stays public.
 *   v1.6.0 — 2026-08-24 — The catalogue carries `data_map`, on exactly the terms the AI posture
 *     travels on: the rows are public, because where an app puts data is the promise it makes to
 *     whoever installs it and an agent needs that before it touches anything; the publish check's
 *     `gap` is the owner's own business and is stripped for everyone else.
 *   v1.0.0 — 2026-07-13 — Extracted from src/routes/apps.ts (max-file-lines)
 *   v1.1.0 — 2026-07-16 — catalogue listing metrics via 3 batch queries (downloads/forks/screenshots), was 3N
 *   v1.2.0 — 2026-07-16 — GET /v1/apps carries has_draft for the viewer's OWN apps (one
 *     batch listAppDraftFilenames query) so the catalogue can badge a pending staging draft
 *   v1.3.0 — 2026-07-16 — GET /v1/admin/apps moderation metrics via 2 batch queries
 *     (getAppDownloadsForApps + countAppForksForApps), was getAppDownloads + countAppForks PER app (2N)
 *   v1.4.0 — 2026-08-01 — TARGET-058 Phase 5: GET /v1/apps carries `ai_posture` so a catalogue card
 *     can show a generative marker. The publish check's GAP is owner-only and is stripped for
 *     everyone else — including inside `manifest`, which is where it would otherwise have travelled
 *     to the whole public listing unnoticed.
 *   v1.5.0 — 2026-08-19 — the copy-scan reads listAppsWithContent; the plain listing no longer carries bytes.
 */
import type { Router } from 'express';
import { levelName } from '../../services/app-rights/dev-grant.js';
import { catalogueAppPage, cataloguePageBounds } from '../../services/app/catalogue-page.js';
import { resolveIdentity, localAccountName, isForeignPrincipal } from '../../utils/gaii.js';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { appListingOf } from '../../storage/interface.js';
import type { PeerInfo } from '../../services/federation.js';
import { isHomePeer } from '../../services/federation-record/tiers.js';
import { requireAuth, optionalAuth, requireOperator } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import { singleQuery } from '../../middleware/single-query.js';
import { isAnonymousPrincipal } from '../../auth/anonymous-principal.js';
import { emitChange } from '../../services/event-bus.js';
import { validateOutboundUrl } from '../../utils/url-validator.js';
import { peerFetch } from '../../utils/peer-fetch.js';
import { decodeWatermark } from '../../utils/app-protect.js';
import { scanCatalogForCopies } from '../../services/app/similarity.js';
import { publicAppManifest } from '../../services/app/public-manifest.js';
import { appAccessLevelOf } from '../../services/app-access/access.js';
import { appAccessOf } from '../../services/app-record/access-facts.js';
import { isAppOpenToInternet } from '../../services/internet-opening/opening-registry.js';
import type { CanonicalOwner } from './helpers.js';
import { appSeoState } from '../../services/app/seo.js';
import { stripLegalContent } from '../../services/app/legal.js';
import { appDataMapId } from '../../services/app-record/app-ref.js';
import { closeLayoutWithApp } from '../../services/app-ui/closed-record.js';
import { closeMapWithApp } from '../../services/data-map/data-map-store.js';
import { logger } from '../../utils/logger.js';
import { dependencyIndex, appRef as depAppRef } from '../../services/dependency-map.js';
import { isOperatorCaller } from '../../services/operator/override.js';
import { callerOf } from '../../middleware/caller.js';
import { operatorDeleteApp } from '../../services/app/lifecycle.js';
import { listedScreenshotUrl } from './open.js';
import { mayPassAppCode } from '../../services/app-access/read-gate.js';
import { appRowsForReader, appWordsOf } from '../../services/app/listing-risk.js';
import type { AppManifest } from '../../storage/types/apps.js';
import { listingFactsOf } from '../../services/app/organism-binding/listing.js';

export function registerCatalogueAdminRoutes(
    router: Router,
    config: AimeatConfig,
    storage: Storage,
    peers: Map<string, PeerInfo>,
    canonicalOwner: CanonicalOwner,
): void {
    // GET /v1/apps — Catalogue listing with search/filter/pagination
    router.get('/v1/apps', optionalAuth(), singleQuery(config.nodeId, 'category', 'q', 'tag'), async (req, res) => {
        // Parked + operator-hidden apps are hidden from the public listing but must
        // still show to their OWNER. Resolve the authenticated caller's owner GHII
        // (if any) and hand it to listApps as viewerGhii — visibility is decided
        // purely from who is authenticated: the owner sees their own (hidden ones
        // carry operator_hidden=true so the client badges them), everyone else does
        // not. No client flag needed.
        let viewerGhii: string | undefined;
        if (req.auth) {
            const { ownerGhii } = await canonicalOwner(req);
            viewerGhii = ownerGhii;
        }
        // An operator sees the reason behind their own per-app search block on every row, which is
        // what makes the moderation list in the admin dashboard readable. It grants nothing else.
        const isOperator = await isOperatorCaller(storage, req.auth);
        // `own=true` narrows the list to the caller's own apps. It was a published parameter on
        // aimeat_app_list that this route never read, so "list my apps" answered with the whole
        // catalogue and reported success. Refused rather than ignored without a session: nobody
        // anonymous has an "own", and answering with everyone else's apps is the defect itself.
        // The anonymous credential this node injects in anonymous mode is not a person who owns
        // apps, so it is refused here exactly as requireAuth() refuses it. Reading only `req.auth`
        // would have filtered to the anonymous identity and answered an empty list, which looks like
        // an answer and is not one.
        const ownOnly = req.query.own === 'true';
        // `building=true` answers a different question from `own=true`: not the apps you have, the
        // apps somebody else asked you to help build. Deliberately opt-in and never mixed into the
        // default answer — an agent that iterates "my apps" and starts editing another person's
        // would be a listing change with consequences nobody asked for.
        const buildingOnly = req.query.building === 'true';
        // A member of this node (signed in, not the anonymous credential, not a visitor from another
        // node) also sees the apps their owners listed to the community.
        const isMember = !!viewerGhii && !isAnonymousPrincipal(req.auth) && !isForeignPrincipal(req.auth);
        const opts = {
            category: req.query.category as string | undefined,
            q: req.query.q as string | undefined,
            tag: req.query.tag as string | undefined,
            sort: (req.query.sort as 'newest' | 'popular' | undefined) || 'newest',
            // limit=0 reads as no limit named, as it always has; below that the page holds one app.
            ...cataloguePageBounds(parseInt(req.query.limit as string) || undefined, parseInt(req.query.offset as string)),
            freeOnly: req.query.free_only === 'true',
            includeCommunity: isMember,
        };

        // The page, its download and fork counts, and who may ask own or building: the apps this
        // caller may build for somebody else are read by asking what rights they hold, rather than
        // by filtering the whole catalogue. aimeat_app_list asks the same function.
        const page = await catalogueAppPage(storage, config, {
            principal: req.auth ? resolveIdentity(req.auth, config.nodeId) : '',
            ownerGhii: viewerGhii,
            anonymous: isAnonymousPrincipal(req.auth),
            // An app opened to signed-in people or to one organism is listed to the readers it admits.
            auth: req.auth, operator: isOperator,
        }, { own: ownOnly, building: buildingOnly, list: opts });
        if ('refusal' in page) {
            res.status(401).json(error(config.nodeId, 'UNAUTHORIZED', `${page.refusal}=true needs a signed-in caller`));
            return;
        }
        const { apps, total, downloadsByApp, forksByApp } = page;

        // The third batch query beside the page's two (was getStorageFile PER app).
        const filesByOwner = await storage.listStorageFilesForOwners([...new Set(apps.map(a => a.ownerGaii))]);
        // Whether this caller may read the access code of one of the viewer's own protected apps:
        // whoever could set one (publishing with access_code asks app:write), the test the app read
        // asks (read-gate.ts mayPassAppCode). No token app is passed, so an app's own token keeps the
        // boolean here, as before (security review portion 22, C5).
        const codeCaller = req.auth && !isAnonymousPrincipal(req.auth) ? callerOf(req, config.nodeId, storage) : null;
        const mayReadCodes = (app: { ownerName: string; filename: string }): boolean =>
            !!codeCaller && !!viewerGhii && mayPassAppCode(codeCaller, localAccountName(viewerGhii), app);
        // Which of the VIEWER's own apps have a pending staging draft — one query, owner-only.
        // Others' apps never expose draft state (a draft is owner-private).
        const viewerDraftFilenames = viewerGhii
            ? new Set(await storage.listAppDraftFilenames(viewerGhii))
            : new Set<string>();
        const sharedDrafts = new Map<string, Set<string>>();
        if (buildingOnly) {
            for (const ownerGhii of new Set(apps.map(app => app.ownerGaii))) {
                sharedDrafts.set(ownerGhii, new Set(await storage.listAppDraftFilenames(ownerGhii)));
            }
        }
        const screenshotKeys = new Set<string>();
        for (const [gaii, files] of Object.entries(filesByOwner)) {
            for (const f of files) if (f.key.startsWith('apps/screenshots/')) screenshotKeys.add(`${gaii} ${f.key}`);
        }
        // What each app needs (cortexes it loads, extensions it calls), from the dependency map.
        const deps = await dependencyIndex(storage);
        // Each app's stable id, its organism and its custody, for the whole page in one read
        // (services/app/organism-binding/listing.ts).
        const facts = await listingFactsOf(storage, config.nodeId, apps, {
            principal: req.auth && !isAnonymousPrincipal(req.auth) && !isForeignPrincipal(req.auth) ? resolveIdentity(req.auth, config.nodeId) : '',
            owner: viewerGhii ? (localAccountName(viewerGhii) ?? '') : '', operator: isOperator,
        });
        // The screenshot address per app: public as before, or, where the screenshot follows who may
        // open the app, with a screenshot grant for a caller who may open it and none for anybody
        // else (routes/apps/open.ts, W2-12).
        const shotUrls = new Map<string, string | null>();
        for (const app of apps) {
            if (!screenshotKeys.has(`${app.ownerGaii} apps/screenshots/${app.filename}`)) continue;
            shotUrls.set(`${app.ownerGaii} ${app.filename}`, await listedScreenshotUrl(config, storage, app, req.auth,
                { isOwn: !!viewerGhii && app.ownerGaii === viewerGhii, isOperator }));
        }

        const result = apps.map((app) => {
            const metricKey = `${app.ownerGaii} ${app.filename}`;
            const downloads = downloadsByApp[metricKey] ?? 0;
            const forks = forksByApp[metricKey] ?? 0;
            const hasScreenshot = screenshotKeys.has(`${app.ownerGaii} apps/screenshots/${app.filename}`);
            // TARGET-058: the transparency posture is public — it is what the catalogue card's
            // generative marker is drawn from, and an app being AI-generative is not a secret — and
            // the data map travels on the same terms: where an app puts what is the promise it makes
            // to whoever installs it. The publish checks' findings, the build-spec state and the
            // reviewer log are the OWNER's own, and come off for everyone else, here AND inside the
            // manifest the card renders from (services/app/public-manifest.ts, one place for every
            // door that shows a manifest to somebody else).
            const isOwn = !!viewerGhii && app.ownerGaii === viewerGhii;
            const shownManifest = isOwn ? app.manifest : {
                ...publicAppManifest(app.manifest),
                // The legal pages travel as their STATE (kind, format, when); the text is read at
                // /legal/:kind, not carried on every row of every listing.
                ...(app.manifest.legal ? { legal: stripLegalContent(app.manifest).legal } : {}),
            };
            const shownPosture = shownManifest.aiPosture;
            const shownDataMap = shownManifest.dataMap;
            return {
                owner: app.ownerName,
                // Only on the `building=true` answer, and it is what stops a co-built app from
                // reading like one of your own: whose it is, and at which rung you hold it.
                ...((app as { devLevel?: number }).devLevel !== undefined
                    ? { dev_level: (app as { devLevel?: number }).devLevel,
                        dev_level_name: levelName((app as { devLevel?: number }).devLevel as number),
                        building_for: app.ownerName }
                    : {}),
                filename: app.filename,
                version_number: app.versionNumber,
                manifest: shownManifest,
                ai_posture: shownPosture ?? null,
                data_map: shownDataMap ?? null,
                ...(isOwn && app.manifest.specCheck ? { spec_check: app.manifest.specCheck } : {}),
                size: app.size,
                mime_type: app.mimeType,
                protected: !!app.accessCode,
                // The code itself goes ONLY to a caller who could set it (mayReadCodes: the owner in
                // person, or the owner's principal holding app:write), so the owner's surfaces
                // (catalog Open/Details, profile Launch) can append ?code= instead of dead-ending
                // the owner on their own protected app. Everyone else, the owner's other agents and
                // apps included, keeps the boolean only.
                ...(isOwn && app.accessCode && mayReadCodes(app) ? { access_code: app.accessCode } : {}),
                // listed | community | unlisted. `parked` stays for older clients: true for both
                // community and unlisted, since neither is on a public surface.
                listing: appListingOf(app),
                // Who may open it (PATCH /v1/apps/:filename `open_to`): the owner reads the value they
                // set, everyone else the level, without the organism's id.
                open_to: isOwn ? appAccessOf(app) : appAccessLevelOf(app),
                // The owner's "show the screenshot to everyone" (PATCH `screenshot_public`), the owner's to read.
                ...(isOwn ? { screenshot_public: app.manifest?.screenshotPublic === true } : {}),
                // The owner's switch for the guided tour's invitation (PATCH `tour_invite`); the tour
                // itself is in the manifest (manifest.tour), as public as the app's HTML that declares it.
                ...(isOwn ? { tour_invite: app.manifest?.tourInviteOff !== true } : {}),
                // Opened to everyone on a closed node (services/internet-opening/).
                open_to_internet: isAppOpenToInternet(app.ownerName, app.filename),
                parked: !!app.parked,
                forkable: !!app.forkable,
                has_draft: buildingOnly ? !!sharedDrafts.get(app.ownerGaii)?.has(app.filename)
                    : viewerGhii ? (app.ownerGaii === viewerGhii && viewerDraftFilenames.has(app.filename)) : false,
                operator_hidden: !!app.operatorHidden,
                operator_hide_reason: app.operatorHideReason ?? null,
                // Search visibility, as the STATE rather than the switch: 'off' | 'on' | 'pending'
                // | 'blocked' | 'hidden' | 'gated'. Public, because whether an app is findable in a
                // search engine is observable from outside anyway — its own robots.txt says so.
                seo_state: appSeoState(app, config),
                // The reason for an operator's block goes to the OWNER as well as the operator: a
                // block whose reason the owner cannot read is one they cannot fix. Everyone else
                // sees only that it is blocked, which the state above already says.
                ...(isOwn || isOperator
                  ? { operator_seo_block_reason: app.operatorSeoBlockReason ?? null }
                  : {}),
                // The owner's own wording, and only theirs to read: it is a draft of what the app
                // will say about itself, and it is not interesting to anybody else.
                ...(isOwn ? { seo: app.manifest?.seo ?? null } : {}),
                has_screenshot: hasScreenshot,
                downloads,
                forks,
                download_url: `/v1/apps/${encodeURIComponent(app.ownerName)}/${encodeURIComponent(app.filename)}`,
                screenshot_url: hasScreenshot ? shotUrls.get(metricKey) ?? null : null,
                requires: deps.byApp.get(depAppRef(app.ownerName, app.filename)) ?? { cortex: [], extensions: [] },
                created_at: app.createdAt,
                // The stable id, the organism the app belongs to and its custody (app space phase 4).
                ...(facts.get(metricKey) ?? {}),
            };
        });

        // Federated peer apps (H1 + H2)
        const peerApps: Record<string, unknown>[] = [];
        if (req.query.include_peers === 'true' && peers.size > 0) {
            const activePeers = Array.from(peers.values()).filter(p => p.status === 'active' && !isHomePeer(p));
            const queryParams = new URLSearchParams();
            if (opts.category) queryParams.set('category', opts.category);
            if (opts.q) queryParams.set('q', opts.q);
            if (opts.tag) queryParams.set('tag', opts.tag);
            if (opts.sort) queryParams.set('sort', opts.sort);
            if (opts.freeOnly) queryParams.set('free_only', 'true');
            queryParams.set('limit', String(opts.limit));
            queryParams.set('offset', '0');
            const qs = queryParams.toString();

            const peerResults = await Promise.allSettled(
                activePeers.map(async (peer) => {
                    const ssrfCheck = await validateOutboundUrl(peer.url);
                    if (!ssrfCheck.valid) return [];
                    const resp = await peerFetch(`${peer.url}/v1/apps?${qs}`, {}, { timeoutMs: 5_000 });
                    if (!resp.ok || resp.status < 200 || resp.status >= 300) return [];
                    const json = resp.json as { data?: { apps?: Record<string, unknown>[] } } | undefined;
                    const apps = json?.data?.apps ?? [];
                    return apps.map(a => ({ ...a, _peer_node: peer.nodeId, _peer_url: peer.url }));
                })
            );

            for (const r of peerResults) {
                if (r.status === 'fulfilled') peerApps.push(...r.value);
            }
        }

        // What another account wrote about its app comes to an AI with its content risk marks
        // (services/app/listing-risk.ts); a person in the browser and a reader with no sign-in get none.
        const marked = await appRowsForReader<Record<string, unknown>>({ storage, config }, codeCaller, [...result, ...peerApps], row => ({
            owner: row._peer_node ? `${String(row.owner)}@${String(row._peer_node)}` : String(row.owner),
            filename: String(row.filename), words: appWordsOf(row.manifest as Partial<AppManifest> | undefined),
        }));

        res.json(success(config.nodeId, {
            ...marked.warning,
            apps: marked.rows.slice(0, result.length),
            total,
            offset: opts.offset,
            limit: opts.limit,
            ...(peerApps.length > 0 ? { peer_apps: marked.rows.slice(result.length) } : {}),
        }));
    });

    // ── Operator moderation ──────────────────────────────────────────────
    // GET /v1/admin/apps — operator-only: list EVERY app on the node (all owners,
    // including parked + operator-hidden) for the admin moderation surface. Static
    // path, registered before the parameterized download route below.
    router.get('/v1/admin/apps', requireAuth(), requireOperator(storage), async (req, res) => {
        const limit = Math.min(Math.max(parseInt(req.query.limit as string) || 500, 1), 1000);
        const offset = Math.max(parseInt(req.query.offset as string) || 0, 0);
        const { apps, total } = await storage.listApps({ adminView: true, limit, offset, sort: 'newest' });

        // Per-app metrics in TWO batch queries (was getAppDownloads + countAppForks PER app = 2N, up to
        // ~1000 for a full admin page).
        const refs = apps.map(a => ({ ownerGaii: a.ownerGaii, filename: a.filename }));
        const downloadsByApp = await storage.getAppDownloadsForApps(refs);
        const forksByApp = await storage.countAppForksForApps(refs);
        // The picture, in one query for every owner at once, the way the public catalogue reads it.
        // An operator deciding whether to take an app down was choosing by filename: this page had
        // no way to look at the thing it moderates, and the copy scan could not put a suspected
        // copy beside the original.
        const screenshotKeys = new Set<string>();
        for (const [gaii, files] of Object.entries(await storage.listStorageFilesForOwners([...new Set(apps.map(a => a.ownerGaii))]))) {
            for (const f of files) if (f.key.startsWith('apps/screenshots/')) screenshotKeys.add(`${gaii} ${f.key}`);
        }

        // The operator may open every app, so an access-limited app's screenshot carries a grant (W2-12).
        const shotUrls = new Map<string, string | null>();
        for (const app of apps) {
            if (!screenshotKeys.has(`${app.ownerGaii} apps/screenshots/${app.filename}`)) continue;
            shotUrls.set(`${app.ownerGaii} ${app.filename}`, await listedScreenshotUrl(config, storage, app, req.auth, { isOwn: false, isOperator: true }));
        }

        // Each app's stable id, organism, custody and own space in figures, for the page in one read each.
        const facts = await listingFactsOf(storage, config.nodeId, apps,
            { principal: resolveIdentity(req.auth!, config.nodeId), owner: '', operator: true }, { withSpace: true });

        const result = apps.map((app) => {
            const metricKey = `${app.ownerGaii} ${app.filename}`;
            const downloads = downloadsByApp[metricKey] ?? 0;
            const forks = forksByApp[metricKey] ?? 0;
            return {
                owner: app.ownerName,
                filename: app.filename,
                version_number: app.versionNumber,
                ...(facts.get(metricKey) ?? {}),
                manifest: app.manifest,
                size: app.size,
                mime_type: app.mimeType,
                protected: !!app.accessCode,
                listing: appListingOf(app),
                // Who may open it: its own setting, and whether a closed node opened it to the
                // internet (services/internet-opening/), which the Apps tab marks.
                open_to: appAccessLevelOf(app),
                open_to_internet: isAppOpenToInternet(app.ownerName, app.filename),
                parked: !!app.parked,
                forkable: !!app.forkable,
                operator_hidden: !!app.operatorHidden,
                operator_hidden_by: app.operatorHiddenBy ?? null,
                operator_hidden_at: app.operatorHiddenAt ?? null,
                operator_hide_reason: app.operatorHideReason ?? null,
                // Search visibility, on the operator's own listing as well as the public one. The
                // Discovery tab reads this list because it is the one that carries EVERY app
                // including the parked and hidden ones — an operator's tally that quietly omitted
                // them would disagree with the counts beside it.
                seo_state: appSeoState(app, config),
                operator_seo_blocked: !!app.operatorSeoBlocked,
                operator_seo_blocked_by: app.operatorSeoBlockedBy ?? null,
                operator_seo_blocked_at: app.operatorSeoBlockedAt ?? null,
                operator_seo_block_reason: app.operatorSeoBlockReason ?? null,
                downloads,
                forks,
                download_url: `/v1/apps/${encodeURIComponent(app.ownerName)}/${encodeURIComponent(app.filename)}`,
                screenshot_url: shotUrls.get(metricKey) ?? null,
                created_at: app.createdAt,
            };
        });

        // One app's byte limit, so the page says which spaces are past it (services/app-space/quota.ts).
        res.json(success(config.nodeId, { apps: result, total, offset, limit, space_limits: { app_bytes: config.appSpaceQuotaMb * 1024 * 1024 } }));
    });

    // GET /v1/admin/apps/similar — operator-only: catalog-wide unattributed-copy scan. Flags
    // apps whose content closely matches another they are NOT fork-linked to (copied without
    // forking), plus any watermark evidence (a stored app that embeds another app's per-serve
    // fingerprint). A moderation SIGNAL to review, not proof. ?threshold=0..1 (default 0.7).
    router.get('/v1/admin/apps/similar', requireAuth(), requireOperator(storage), async (req, res) => {
        const thresholdRaw = parseFloat(req.query.threshold as string);
        const threshold = Number.isFinite(thresholdRaw) ? Math.min(1, Math.max(0.1, thresholdRaw)) : 0.7;
        // listAppsWithContent, not listApps: this scan COMPARES the apps' bytes, and the plain
        // listing deliberately no longer carries them.
        const { apps } = await storage.listAppsWithContent({ adminView: true, limit: 1000, sort: 'newest' });
        const result = scanCatalogForCopies(apps, config, { threshold });
        res.json(success(config.nodeId, {
            ...result,
            note: result.suspiciousPairs.length || result.watermarkHits.length
                ? 'Review these — high similarity or a watermark hit suggests a copy made without forking. This is a signal, not proof.'
                : 'No unattributed copies detected above the threshold.',
        }));
    });

    // POST /v1/admin/apps/watermark/decode — operator-only: trace a leaked copy. Given a
    // watermark token (the `iv:tag:ct` string or the full `<!--aimeat-wm:...-->` comment
    // pulled from a suspiciously-copied app), decode it back to which viewer was served
    // it, for which app/version, and when. Only decodable with the node key. Static path,
    // registered before the parameterized moderate route below.
    router.post('/v1/admin/apps/watermark/decode', requireAuth(), requireOperator(storage), async (req, res) => {
        const token = typeof req.body?.token === 'string' ? req.body.token : '';
        if (!token) {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'token is required (the watermark string or the aimeat-wm comment from a leaked copy)'));
            return;
        }
        const decoded = decodeWatermark(token, config);
        if (!decoded) {
            res.status(422).json(error(config.nodeId, 'UNDECODABLE', 'This mark could not be read. It may have been altered, or it may come from another node. Try the original file.'));
            return;
        }
        res.json(success(config.nodeId, {
            viewer: decoded.viewer,
            app: decoded.app,
            version: decoded.version,
            served_at: decoded.servedAt,
            note: `This copy was served to "${decoded.viewer}" for app "${decoded.app}" (v${decoded.version}) at ${decoded.servedAt}.`,
        }));
    });

    // POST /v1/admin/apps/:owner/:filename/moderate — operator-only: hide or
    // un-hide an app from every public surface. Body: { hidden: boolean, reason?: string }.
    // Unlike the owner's `parked` toggle, only an operator can lift this.
    router.post('/v1/admin/apps/:owner/:filename/moderate', requireAuth(), requireOperator(storage), async (req, res) => {
        const ownerParam = req.params.owner as string;
        const filename = req.params.filename as string;
        const owner = localAccountName(ownerParam);

        const body = req.body ?? {};
        if (typeof body.hidden !== 'boolean') {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'hidden must be a boolean'));
            return;
        }
        const reason = typeof body.reason === 'string' ? body.reason.slice(0, 500) : undefined;

        // Resolve the app's canonical bucket from the owner name, then flag every
        // version row in that bucket.
        const app = await storage.getAppByOwnerName(owner, filename);
        if (!app) {
            res.status(404).json(error(config.nodeId, 'NOT_FOUND', `App "${filename}" not found for owner "${owner}"`));
            return;
        }

        const { owner: operatorName } = await canonicalOwner(req);
        const ok = await storage.setAppOperatorHidden(app.ownerGaii, filename, body.hidden, {
            by: operatorName,
            at: new Date().toISOString(),
            reason,
        });
        if (!ok) {
            res.status(404).json(error(config.nodeId, 'NOT_FOUND', `App "${filename}" not found for owner "${owner}"`));
            return;
        }

        // The app's data map and its page layout are public memory records beside the app, so they are closed
        // with the hide. The hide stands when that fails, and the operator is told by the log; every later
        // write of them is private.
        if (body.hidden) {
            const hidden = { ...app, operatorHidden: true };
            await closeMapWithApp(storage, hidden, appDataMapId(filename))
                .catch(err => logger.error('The data map of an app the operator hid is still public', { owner, filename, error: String(err) }));
            await closeLayoutWithApp(storage, hidden)
                .catch(err => logger.error('The page layout of an app the operator hid is still public', { owner, filename, error: String(err) }));
        }

        emitChange('apps');
        res.json(success(config.nodeId, {
            owner,
            filename,
            operator_hidden: body.hidden,
            operator_hide_reason: body.hidden ? (reason ?? null) : null,
            note: body.hidden
                ? 'App hidden by operator. It is removed from every public surface; the owner sees a "moderated by operator: hidden" badge but cannot unhide it.'
                : 'App restored. It is visible in the public catalogue again.',
        }));
    });

    // DELETE /v1/admin/apps/:owner/:filename — operator-only HARD delete. Removes
    // the app entirely from the node (every version row across every bucket for
    // that owner+filename, the download counter, and the screenshot). Unlike the
    // owner DELETE this targets ANY owner. Irreversible — the moderation hide is
    // the soft alternative.
    router.delete('/v1/admin/apps/:owner/:filename', requireAuth(), requireOperator(storage), async (req, res) => {
        const filename = req.params.filename as string;
        const owner = localAccountName(req.params.owner as string);
        // Every bucket, every version, the screenshot and everything the app alone used, with the
        // operator's log line (services/app/lifecycle.ts operatorDeleteApp, which aimeat_app_delete
        // with `owner` calls too). Its address is held for its owner.
        const { owner: operatorName } = await canonicalOwner(req);
        if (!(await operatorDeleteApp(storage, config, { owner, filename, operatorName }))) {
            res.status(404).json(error(config.nodeId, 'NOT_FOUND', `App "${filename}" not found for owner "${owner}"`));
            return;
        }
        res.json(success(config.nodeId, {
            owner,
            filename,
            deleted: true,
            note: 'App permanently deleted from the node (all versions + screenshot).',
        }));
    });
}

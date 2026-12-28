/**
 * @file src/routes/apps/read.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description App-catalog read routes: version list, fork list, lineage, screenshot GET/POST/DELETE,
 *   and the app download (GET /v1/apps/:owner/:filename incl. draft preview + H-2 app-origin redirect +
 *   copy-protection). Extracted from src/routes/apps.ts to satisfy max-file-lines.
 * @structure
 *   - registerReadRoutes() — versions, forks, lineage, screenshot GET/POST/DELETE, app download
 * @usage registerReadRoutes(router, config, storage, canonicalOwner); // from appsRouter
 * @version-history
 *   2026-12-28 — screenshotFollowsAccess comes from services/app-access/access.ts (security review portion 87).
 *   2026-12-28 — The members of the organism an app is opened to open it while its owner's account is closed
 *     (security review portion 85, C-4).
 *   2026-12-28 — The redirect to the app's address carries a grant for the app of a closed account whatever its
 *     pacing amount, because that address serves it by the grant only (security review portion 85, B-8).
 *   2026-12-27 — The forks list and the lineage carry the content risk marks of other accounts' apps for an AI.
 *   2026-12-27 — The page of an app that is not open to anyone carries its layout (security review U4, decision 8).
 *   2026-12-27 — With moderation.hide_closed_content the draft of a hidden app opens from no preview link; the app of a closed account opens for the
 *     people who hold a licence of it (consumer accounts phase 5).
 *   2026-12-26 — GET /v1/apps/:owner/:filename with a version that is no number answers 400 with the
 *     parameter's name (security review, decision U3-9).
 *   2026-12-26 — Whether an app is a page, and the type of the page, come from utils/app-content-type.ts,
 *     as on the app's own address; XHTML opens as `text/html`, and a raw download keeps its type.
 *   2026-12-26 — An app only its owner opens answers another account as a missing app (services/app-access/read-gate.ts).
 *   2026-12-26 — Copy protection is awaited: an app's scripts are obfuscated outside this thread.
 *   2026-12-25 — The JSON answer for an unlisted app behind a code is the missing app's 404 for a caller
 *     with no relation to it, and so is the refusal of its screenshot's writes; a browser at the address
 *     still gets the code page (row 7).
 *   2026-12-25 — ?format=md names the reader's address, whose share of the extension run slots its run takes.
 *   2026-12-25 — An app and a draft run inline load the owner's own cortex library where a plain name
 *     means it (services/component/page-libraries.ts). The raw download stays as uploaded.
 *   2026-12-25 — A visit passes `utm_campaign` on, for the sources per app.
 *   2026-12-24 — A wrong code sent through invoke counts to the caller's account (security review portion 53, F-b5e77c3180).
 *   2026-12-22 — A page view of a visitor who asked not to be followed counts in the total only (security
 *     review portion 37, C9).
 *   2026-12-22 — A draft link on the shared app host goes to the draft's own address, as on the node's
 *     address (security review portion 30).
 *   2026-12-16 — The grant the redirect mints names the app's access code, and a grant is checked
 *     against the code the app has now, so a changed or removed code ends it at once (security review
 *     portion 23, F-a87dd6fd14).
 *   2026-12-16 — Security review portion 22, F-b23b94a075 and remark 7: the app's audience is asked
 *     before its access code, so a caller the audience refuses learns nothing about the code; a wrong
 *     code is counted per caller and per app (services/app-access/access-code.ts), and past ten in fifteen
 *     minutes the caller gets 429 TOO_MANY_TRIES (a browser: the code page saying so); an opening
 *     grant (?access=) passes the code, as it does on the config read.
 *   2026-12-16 — Security review portion 22: the forks list and the lineage ask the app read's gates
 *     (services/app/lineage.ts; a hidden app 404, a sign-in-gated app 401 or 403) and the forks list
 *     is bounded (F-8436852617, F-858d178ddc); the screenshot of an app the operator hid answers as a
 *     missing app's except with a listing's grant, to its owner or to an operator (C1); the owner's
 *     pass past the access code and the raw-download protection is read-gate.ts mayPassAppCode, so
 *     another author's app in the owner's name no longer downloads protected source (C5,
 *     F-b0e022052a); the filename test is utils/unsafe-app-filename.ts, and a name that does not
 *     decode answers 400 instead of 500 (remark 1).
 *   2026-12-14 — An app whose tool listing answers 404 to everyone is served without the WebMCP bridge.
 *   2026-12-12 — The inline version carries the feedback mark when the owner set feedback `on`.
 *   2026-12-08 — A licence is read under the app's former names too, when it moved to another owner.
 *   2026-12-08 — The served app's #aimeat-app-ref carries `stable_id` (utils/app-id.ts).
 *   2026-12-06 — An app's download is named through attachmentDisposition: a file name with a letter
 *     outside Latin-1 answered 500.
 *   2026-11-28 — The served app and its draft pass `badgeSite` (this AIMEAT's address and the page's
 *     language), so the attribution badge names and links this AIMEAT instead of aimeat.io, and the
 *     draft's badge is no longer English on a Finnish page.
 *   2026-11-22 — The served app's #aimeat-app-ref carries `tour_invite: false` when the owner switched
 *     the guided tour's invitation off.
 *   2026-11-20 — The app name comes from services/app-record/app-ref.ts (appDisplayName) instead of a regex of
 *     this file's own; no change in behaviour.
 *   2026-11-15 — The app, its draft and its screenshot answer a browser's navigation to a missing or
 *     hidden one with the not-found page (middleware/not-found-page.ts); every other caller gets the
 *     same JSON 404 as before. A person who opened /v1/apps/<owner>/<missing> saw the JSON envelope.
 *   2026-11-04 — The version list reads the caller and answers what the app read answers for them: a
 *     hidden app 404, an app that needs a sign-in 401 or 403 (services/app-read-gate.ts, whose
 *     hiddenFromReader() the app read asks too, unchanged); it reads no content (codebase analysis
 *     2026-11-03, item A1).
 *   2026-10-31 — The screenshot of an app that needs a sign-in answers as the app does (screenshotGateRefused)
 *     and is cached `private`, unless its owner shows it to everyone (secaudit2026oct31w2 round 10, W2-12).
 *   2026-10-31 — The served marks (the AI label, the AI-use and info marks) take their language from
 *     servedPageLocale: the node's own language before the browser's, as the pill does (crew36 check).
 *   2026-10-31 — A browser's own navigation to the bare app address is redirected to `?mode=inline`;
 *     `?download=1` and API clients keep the raw file (v28 #12, K41).
 *   2026-10-25 — A runnable request on the bare app host is redirected to the app's own origin like one on the apex (secaudit2026oct22, read.ts:bare-app-host-runs-any-app).
 *   2026-10-25 — `?format=md&lang=<tag>` passes the reader's language to the app's own format-md action (formatMdLang).
 *   2026-10-25 — accessCodeUnlockPage moved unchanged to routes/apps/access-code-page.ts (max-file-lines).
 *   2026-10-25 — An app a closed node opened to the internet carries the line that says so (internetOpenMarkFor, services/internet-opening/).
 *   2026-10-24 — A draft preview token serves only on the URL of its own owner, else 403 TOKEN_INVALID (secaudit2026oct22).
 *   2026-10-21 — The access-code exemption and the paced-app 401 ask isAnonymousPrincipal (secaudit 2026-10, anonymous-claim-not-signed).
 *   2026-10-20 — An app open is recorded, and a watermark names, the resolved caller (resolveIdentity):
 *     an owner session's `sub` is the bare account name, which filed the owner's own opens outside
 *     their per-owner usage rows.
 *   2026-10-19 — The inline redirect to the app origin keeps the request's query, minus mode and the apex's
 *     own credentials (helpers.ts withForwardedQuery; wish-the-apex-app-redirect-keeps-the-query-string).
 *   2026-10-18 — The inline live version carries the app-info mark (services/app-news.ts appInfoMarkFor).
 *   2026-10-17 — The app's access setting (anyone, signed-in, an organism) and the node's signed-in
 *     content access gate the apex read beside the code: a stranger's browser goes to /v1/app-open,
 *     an API caller gets 401 or 403, and the inline redirect carries a grant (plan doc-mvcn6c7e4e5q V2.3).
 *   2026-10-16 — The access code, the operator hide and the pacing amount are read from the latest
 *     version (currentAppRow) when an older version is asked for (QA audit F10a-01).
 *   2026-10-15 — A served version takes the app's current copy protection (servedProtection), not
 *     its own manifest's: updateAppMeta writes protection on the latest version only, and
 *     ?version=<older> served the source unprotected (feature-list audit #103).
 *   2026-10-15 — the paced-app download asks the licence for the version it serves, so a single licence opens only the version bought (feature-list audit #110).
 *   v1.21.2 — 2026-10-11 — The licence gate reads the app's pacing amount (`tollMorsels`, services/app-pacing.ts);
 *     a morsel is pacing, not a price, and the 401 / 402 texts say so.
 *   v1.21.1 — 2026-10-10 — The paid-app gate answers the anonymous identity 401, as it answers no
 *     identity, instead of 402 (secaudit 2026-10-10 C1).
 *   v1.21.0 — 2026-10-09 — A protected app's code is waived for a caller who could set it (the owner in
 *     person, or the owner's principal holding app:write), not for every token in the owner's name
 *     (secrets audit 2026-10-09, finding 1.5).
 *   v1.20.0 — 2026-10-09 — The inline serve carries the "Use with your AI" mark when the app has public app tools or skills.
 *   v1.19.0 — 2026-10-08 — A runnable HTML app carries the on-page behaviour script unless its owner switched it off (layer D).
 *   v1.18.0 — 2026-10-08 — The app download counts the visit for AI visibility (services/visibility/),
 *     and a runnable HTML app carries its owner's own analytics tags (layer B).
 *   v1.17.0 — 2026-10-06 — SECURITY: on a per-app origin GET /v1/apps/:owner/:filename runs only that
 *     origin's own app. A draft preview through it is refused there (the draft origin serves it at
 *     `/`), and a runnable request for another app, or on a draft origin, is redirected to the app's
 *     own origin; both had served code where another app's silent sign-in answers (audit of the
 *     secaudit last items, findings 1 and 2).
 *   v1.16.2 — 2026-10-05 — HTML is escaped with escapeHtml (utils/html-escape.ts), which escapes all five characters (secaudit 2026-10, C8).
 *   v1.16.1 — 2026-10-05 — The owner test is isSameAccount (utils/same-account.ts; secaudit 2026-10, C8).
 *   v1.16.0 — 2026-10-05 — Operator checks ask isOperatorCaller/operatorOverride: the operator's agent holding operator:admin passes as on MCP, and a pass in another person's account writes the operator trail (secaudit 2026-10, C2).
 *   v1.15.0 — 2026-10-04 — The frame decision names the app, so an app a package installed takes the
 *     isolated frame on a node one person uses too (inline-frame.ts v1.1.0).
 *   v1.14.0 — 2026-09-29 — The badge reads the node's AIMEAT_APP_BADGE switch too (servedBadgeOn).
 *   v1.13.0 — 2026-09-27 — Pure extraction: the version list moved to services/app-versions.ts and
 *     the screenshot POST and DELETE work to services/app-screenshot-store.ts, so the MCP tool calls
 *     the same code. The routes keep the scope check, the `presentation` authorisation (asked after
 *     the lookup, as before) and the envelope; their answers are unchanged.
 *   v1.12.1 — 2026-09-26 — Every owner segment is read with localAccountName (utils/gaii.ts), which
 *     keeps an identity of another node whole, so it never names the local namesake
 *     (secaudit 2026-09, F-1).
 *   v1.12.0 — 2026-09-26 — The isolated frame (audit A7-1). On a node several people share with no
 *     app origin, a browser opening an app gets the page that holds it in an opaque-origin frame, and
 *     the app's bytes (the draft preview's too) go out only under the CSP `sandbox` directive
 *     (inline-frame.ts). `?mode=frame` is the frame's own request, sandboxed on every node and
 *     redirected like `inline` where an app origin exists. They ran in the node's own origin, beside
 *     the session of whoever opened them.
 *   v1.11.0 — 2026-09-26 — The unlock page types the code hidden, with an eye inside the field that
 *     shows it (a nonce'd script, left out when there is no nonce); its Finnish says "sovellus".
 *     The body box includes its padding, so the page no longer scrolls 32 px up and down.
 *   v1.10.2 — 2026-09-26 — The visible AI label's reviewer re-decision is told whether the app is
 *     public (no access code, not parked), instead of assuming it.
 *   v1.10.1 — 2026-09-24 — GIF and AVIF screenshots are pictures too, stored and served as such.
 *   v1.10.0 — 2026-09-24 — The screenshot GET serves only a PNG, JPEG or WebP image, typed by its
 *     bytes, and answers 404 otherwise; the screenshot POST refuses anything else and stores the
 *     type the bytes are (A7-2). Both used the caller's label as it was.
 *   v1.9.0 — 2026-09-18 — The page-view count carries the place the proxy reported for the request
 *     (utils/geo-headers.ts), kept only when the page's owner chose a precision.
 *   v1.8.0 — 2026-08-29 — The apex inline serve reads the owner's badge switch and the named
 *     reviewer from the manifest (services/app-marks.ts).
 *   v1.7.0 — 2026-08-27 — The apex inline serve injects the SAME agent-discovery block the app
 *     origin does (#aimeat-app-ref included): on a node without a provisioned app origin this is
 *     where runnable HTML is served, and the mosaic renderer reads its identity from that block
 *     (TARGET-074). One spec, one snippet, both doors.
 *   v1.6.0 — 2026-08-15 — The gated-app redirect carries ?unlock=1 back to the app origin when the
 *     request arrived with it. The app origin now bounces a browser here for the code form, and the
 *     mark is what keeps that bounce single: a grant this node minted and the origin still refuses
 *     stops at the origin's 404 rather than ping-ponging between the two.
 *   v1.5.0 — 2026-08-11 — Audit H-19: an inline request for a GATED app is redirected to the app
 *     origin like any other, carrying a short-lived app-access grant, rather than being served on
 *     the apex. The gate moves from the app HTML to the unlock.
 *   v1.3.0 — 2026-08-01 — TARGET-058 Phase 4 step 0a: the published app and the draft preview are
 *     served through appContentType(), so their `text/html` finally carries `charset=utf-8`. Without
 *     it the browser fell back to windows-1252 and every UTF-8 byte in the document arrived as
 *     mojibake — shipping since v1.3.0 in July, found when a Finnish compliance string rendered as
 *     `TekoÃ¤lyn tuottama`. Preceded by a scan of all 110 published apps for the double-encoding
 *     signature (0 found), because an HTTP charset overrides an app's own `<meta charset>`.
 *   v1.2.0 — 2026-07-30 — The inline + draft CSP now comes from utils/app-csp.ts (shared with the
 *     app origin) and permits WebAssembly compilation ('wasm-unsafe-eval'); wasm apps could not
 *     compile at all before, self-hosted bytes included. No 'unsafe-eval', no COOP/COEP.
 *   v1.1.0 — 2026-07-14 — Agent Face: the download route negotiates text/markdown (Accept or
 *     ?format=md) — serves the public apps.{filename}.agentface record (else converted HTML)
 *     with the agent-affordances footer, after the hidden/access-code/paid gates.
 *   v1.4.0 — 2026-08-07 — Protected app + browser navigation: a human unlock page with a code
 *     field (params preserved, bilingual) replaces the raw ACCESS_DENIED JSON that dead-ended
 *     even the owner's own Open button (UX-remake v3, P6). API callers keep the JSON.
 *   v1.0.0 — 2026-07-13 — Extracted from src/routes/apps.ts (max-file-lines)
 */
import type { Request, Router } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth, optionalAuth, requireScope } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import { numberQuery, wholeQuery } from '../../middleware/single-query.js';
import { isAnonymousPrincipal } from '../../auth/anonymous-principal.js';
import { captureAppScreenshot } from '../../services/headless/screenshot-capture.js';
import { storeAppScreenshot, clearAppScreenshot, type AppScreenshotGate } from '../../services/app/screenshot-store.js';
import { listAppVersionsView } from '../../services/app/versions.js';
import { verifyDraftToken, DraftTokenError } from '../../services/app/draft-token.js';
import { generateAppAccessToken, appAccessGranted } from '../../services/app/access-token.js';
import { appCodeMatches, APP_CODE_TOO_MANY } from '../../services/app-access/access-code.js';
import { mayReadBoughtApp } from '../../services/app/bought-app.js';
import { hiddenByClosureOnly } from '../../services/app-record/access-facts.js';
import { draftClosedToLinks } from '../../services/app/draft-preview.js';
import { setStoredImageHeaders, attachmentDisposition } from '../../utils/file-download-headers.js';
import { ownerCoordinate, localAccountName, resolveIdentity } from '../../utils/gaii.js';
import { isSameAccount } from '../../utils/same-account.js';
import { applyServeMarks } from '../../services/app/serve-marks.js';
import { withOwnLibraries } from '../../services/component/page-libraries.js';
import { servedBadgeOn, appReviewedBy } from '../../services/app/marks.js';
import { appToolNames } from '../../services/app/tool-names.js';
import { appAiUse, appHiddenFromPublicSurfaces } from '../../services/app/ai-use.js';
import { appInfoMarkFor } from '../../services/app/news.js';
import { feedbackMarkFor } from '../../services/app/feedback-notice.js';
import { internetOpenMarkFor } from '../../services/internet-opening/opening-mark.js';
import { wantsWebmcpBridge } from '../../utils/app-agent-discovery.js';
import { appOfRequestOrigin } from '../../services/app-address/origin-target.js';
import { appCsp } from '../../utils/app-csp.js';
import { appContentType, appPageContentType, isHtmlApp } from '../../utils/app-content-type.js';
import { servedPageLocale } from '../../i18n.js';
import { appForksView, appLineageView } from '../../services/app/lineage.js';
import { unsafeAppFilename } from '../../utils/unsafe-app-filename.js';
import { applyAppProtection, hasAnyProtection } from '../../utils/app-protect.js';
import { currentAppRow } from '../../services/app/served-protection.js';
import { prefersMarkdown } from '../../services/node-docs/markdown-negotiation.js';
import { sendNotFound } from '../../middleware/not-found-page.js';
import { serveAppAgentFace } from '../../services/app/agent-face.js';
import { formatMdLang } from '../../services/app/format-md.js';
import { appOriginUrl, withForwardedQuery, type AppTargetFor, type CanonicalOwner } from './helpers.js';
import { runnableAnswer, sendFrameHost, sandboxedCsp, withFrameShim, type RunnableAnswer } from './inline-frame.js';
import { logger } from '../../utils/logger.js';
import { recordAppOpen } from '../../services/usage/record-app-open.js';
import { countPageView } from '../../services/signals/page-views.js';
import { geoFromHeaders } from '../../utils/geo-headers.js';
import { countVisit } from '../../services/visibility/visibility-counter.js';
import { optedOut, visitSignals } from '../../utils/visit-signals.js';
import { ownerTagsFor, withOwnerTags } from '../../services/visibility/analytics-tags.js';
import { isOperatorCaller, operatorOverride } from '../../services/operator/override.js';
import { callerOf } from '../../middleware/caller.js';
import { limitCallerOf } from '../../middleware/rate-limit.js';
import { appIsPaced, appToll } from '../../services/app-record/pacing.js';
import { appIsOwnerOnly, appNeedsSignIn, screenshotFollowsAccess } from '../../services/app-access/access.js';
import { signInGateRefused, screenshotGateRefused, appReaderOf } from './open.js';
import { hiddenFromMember, mayPassAppCode } from '../../services/app-access/read-gate.js';
import { keptFromStranger } from '../../services/app-rights/stranger-gate.js';
import { accessCodeUnlockPage } from './access-code-page.js';
import { appDisplayName } from '../../services/app-record/app-ref.js';
import { stableIdOfApp } from '../../services/app-record/app-space-identity.js';
import { pageLayoutOf } from '../../services/app/closed-layout.js';
import {
    loadServedProvenance, envelopeMeta, setProvenanceHeaders,
} from '../../services/ai/provenance-marks.js';
import { hasLicenseUnderAnyName } from '../../services/app-rights/former-names.js';

export function registerReadRoutes(
    router: Router,
    config: AimeatConfig,
    storage: Storage,
    canonicalOwner: CanonicalOwner,
    appTarget: AppTargetFor,
): void {
    // Who may set or clear a screenshot: a node operator (the screenshot worker runs as operator), the
    // app's own owner, or somebody they gave a rung that carries `presentation`. The resolver reads
    // the SAME `:owner` segment the service used to find the app. Asked after the lookup, as before, so
    // an unlisted app behind a code answers a stranger as a missing one here too (read-gate.ts).
    const screenshotGate = (req: Request): AppScreenshotGate => async (app) => {
        if (await isOperatorCaller(storage, req.auth)) return null;
        const t = await appTarget(req, 'presentation');
        if (t.ok) return null;
        return await keptFromStranger(storage, app, app, sideReader(req)(app.ownerName))
            ? { ok: false, status: 404, code: 'NOT_FOUND', message: `App "${app.filename}" not found for owner "${localAccountName(req.params.owner as string)}"` } : t;
    };

    // GET /v1/apps/:owner/:filename/versions — List all versions
    // The owner segment, the lookup, the gates and the list are services/app/versions.ts, shared with
    // MCP. The caller is read (optionalAuth) so the app's owner, an account the app opens for and an
    // operator pass the gates the app read asks (services/app-access/read-gate.ts).
    router.get('/v1/apps/:owner/:filename/versions', optionalAuth(), async (req, res) => {
        const filename = req.params.filename as string;
        let operatorRead: boolean | undefined;
        const reader = (ownerOf: string) => appReaderOf(req, canonicalOwner, async () => (operatorRead ??= await operatorOverride(
            storage, config, req.auth, { ownerOf, area: 'app', action: 'read', subject: filename })), { ownerName: ownerOf, filename });
        const out = await listAppVersionsView(storage, config, req.params.owner as string, filename, reader);
        if (!out.ok) {
            res.status(out.status).json(error(config.nodeId, out.code, out.message));
            return;
        }
        setProvenanceHeaders(res, out.provenance);
        res.json(success(config.nodeId, out.data, undefined, envelopeMeta(out.provenance)));
    });

    // The caller of the forks list and the lineage, for the app read's gates (services/app/lineage.ts).
    const sideReader = (req: Request) => (ownerOf: string) => {
        const filename = req.params.filename as string;
        let operatorRead: boolean | undefined;
        return appReaderOf(req, canonicalOwner, async () => (operatorRead ??= await operatorOverride(
            storage, config, req.auth, { ownerOf, area: 'app', action: 'read', subject: filename })), { ownerName: ownerOf, filename });
    };

    // The signed-in caller, for the content risk marks an AI gets (services/app/listing-risk.ts).
    const riskReader = (req: Request) => (req.auth && !isAnonymousPrincipal(req.auth) ? callerOf(req, config.nodeId, storage) : null);

    // GET /v1/apps/:owner/:filename/forks — the direct forks of this app, each with
    // its CURRENT live status (public / parked / hidden / deleted), for whoever may read
    // the app itself: a hidden app answers as a missing one, an app that needs a sign-in
    // 401 or 403. Answers "who forked this, when, and is it still around?". Rows come
    // from the append-only app_forks log, so a fork that was later deleted still shows
    // (as status: deleted); at most FORKS_MAX are listed, newest first.
    router.get('/v1/apps/:owner/:filename/forks', optionalAuth(), async (req, res) => {
        const out = await appForksView(storage, config, req.params.owner as string, req.params.filename as string, sideReader(req), riskReader(req));
        if (!out.ok) {
            res.status(out.status).json(error(config.nodeId, out.code, out.message));
            return;
        }
        res.json(success(config.nodeId, out.data));
    });

    // GET /v1/apps/:owner/:filename/lineage — the full cross-owner fork tree: ancestry
    // (walking manifest.forkedFrom up) + descendants (walking app_forks down, which
    // survives deletions), every node carrying its live status. The same gates as the
    // forks list. Feeds the catalog's lineage view — "the chain of how different versions
    // evolved from this".
    router.get('/v1/apps/:owner/:filename/lineage', optionalAuth(), async (req, res) => {
        const out = await appLineageView(storage, config, req.params.owner as string, req.params.filename as string, sideReader(req), riskReader(req));
        if (!out.ok) {
            res.status(out.status).json(error(config.nodeId, out.code, out.message));
            return;
        }
        res.json(success(config.nodeId, out.data));
    });

    // GET /v1/apps/:owner/:filename/screenshot — Serve app screenshot (no auth)
    router.get('/v1/apps/:owner/:filename/screenshot', async (req, res) => {
        const ownerParam = req.params.owner as string;
        const filename = req.params.filename as string;
        // Tolerate the legacy full-GHII owner segment (owner@node) in old links.
        const owner = localAccountName(ownerParam);

        // SECURITY: Defense-in-depth path traversal protection
        if (unsafeAppFilename(filename)) {
            res.status(400).json(error(config.nodeId, 'INVALID_FILENAME', 'Filename contains invalid characters'));
            return;
        }

        // Screenshots are stored alongside the app under its ownerGaii bucket
        // (see POST /v1/apps), not under any agent GAII. Resolve the app first.
        const app = await storage.getAppByOwnerName(owner, filename);
        if (!app) {
            sendNotFound(req, res, config, error(config.nodeId, 'NOT_FOUND', `App "${filename}" not found for owner "${owner}"`));
            return;
        }

        // The screenshot of an app that needs a sign-in follows who may open the app, unless its
        // owner shows it to everyone (routes/apps/open.ts, W2-12); the screenshot of an app the
        // operator hid answers as a missing app's, except with a listing's grant or to its owner
        // and an operator (security review portion 22, C1).
        if (await screenshotGateRefused(req, res, config, storage, app, canonicalOwner,
            `App "${filename}" not found for owner "${owner}"`)) return;
        const followsAccess = screenshotFollowsAccess(config, app);

        const screenshotKey = `apps/screenshots/${filename}`;
        const file = await storage.getStorageFile(app.ownerGaii, screenshotKey);
        if (file) {
            // A picture, typed by its bytes, or nothing: the stored label is not believed. This door
            // sent it as it was, so a page stored under this key came back as a page (A7-2).
            const shown = setStoredImageHeaders(res, {
                key: file.key, data: file.data, name: `${appDisplayName(filename) || 'app'}-screenshot`,
            });
            if (!shown) {
                sendNotFound(req, res, config, error(config.nodeId, 'NOT_FOUND',
                    `The file stored as the screenshot of "${filename}" is not a PNG, JPEG, WebP, GIF or AVIF image, so it is not served.`));
                return;
            }
            res.setHeader('Content-Length', file.size.toString());
            res.setHeader('Cache-Control', followsAccess ? 'private, max-age=3600' : 'public, max-age=3600');
            res.send(file.data);
            return;
        }

        sendNotFound(req, res, config, error(config.nodeId, 'NOT_FOUND', `Screenshot not found for app "${filename}"`));
    });

    // POST /v1/apps/:owner/:filename/screenshot — set/replace an app's screenshot WITHOUT
    // re-publishing it. The app's owner can set their own; a node operator can set any app's,
    // so the screenshot worker can backfill defaults for apps that have none. createStorageFile
    // upserts, so this overwrites an existing screenshot.
    // POST /v1/apps/:owner/:filename/screenshot/capture — render the app NOW and store the result.
    // The sibling POST above takes a picture the caller already has; this one takes it. The node has
    // never had a request path that renders, deliberately, because rendering is the most expensive
    // thing it does and an open one is a denial-of-service shape. It exists now because an agent has
    // no other way to see what it published: it has no browser and, hosted, no shell either, so
    // without this it ships blind and reports success on the strength of a 200.
    // Throttled per owner in services/headless/screenshot-capture.ts.
    router.post('/v1/apps/:owner/:filename/screenshot/capture', requireAuth(), requireScope('app:write'), async (req, res) => {
        const ownerParam = req.params.owner as string;
        const filename = req.params.filename as string;
        const owner = localAccountName(ownerParam);

        const app = await storage.getAppByOwnerName(owner, filename);
        if (!app) {
            res.status(404).json(error(config.nodeId, 'NOT_FOUND', `App "${filename}" not found for owner "${owner}"`));
            return;
        }

        // The operator renders any app; a render of another person's app writes the operator trail
        // (an app of the operator's own account writes nothing).
        const isOperator = await operatorOverride(storage, config, req.auth, {
            ownerOf: app.ownerName, area: 'app', action: 'screenshot', subject: filename,
        });
        // The app's own owner, or somebody they gave a rung that carries `presentation`. The
        // resolver reads the SAME `:owner` segment this handler already used to find the app, so
        // there is no second spelling of "whose app is this" to keep in step.
        const refused = isOperator ? null : await screenshotGate(req)(app);
        if (refused) {
            res.status(refused.status).json(error(config.nodeId, refused.code, refused.message));
            return;
        }

        const out = await captureAppScreenshot(config, storage, { ownerName: app.ownerName, filename });
        if (!out.ok) {
            res.status(out.status).json(error(config.nodeId, out.code, out.message, out.status));
            return;
        }
        res.json(success(config.nodeId, {
            filename,
            captured: true,
            size: out.sizeBytes,
            screenshot_url: `/v1/apps/${encodeURIComponent(owner)}/${encodeURIComponent(filename)}/screenshot`,
        }, [
            { description: 'View the screenshot', method: 'GET', url: `/v1/apps/${encodeURIComponent(owner)}/${encodeURIComponent(filename)}/screenshot` },
        ]));
    });

    // Validation, storage and the change event are services/app/screenshot-store.ts, shared with MCP.
    router.post('/v1/apps/:owner/:filename/screenshot', requireAuth(), requireScope('app:write'), async (req, res) => {
        const body = req.body ?? {};
        const out = await storeAppScreenshot(storage, {
            owner: req.params.owner as string, filename: req.params.filename as string,
            screenshot: body.screenshot, screenshot_mime_type: body.screenshot_mime_type,
        }, screenshotGate(req));
        if (!out.ok) {
            res.status(out.status).json(error(config.nodeId, out.code, out.message));
            return;
        }
        res.json(success(config.nodeId, out.data));
    });

    // DELETE /v1/apps/:owner/:filename/screenshot — clear an app's screenshot WITHOUT rendering a new
    // one. The node's scheduled auto-capture job regenerates it on its next scan. This is the
    // "refresh thumbnail" action: clearing is cheap and queues a batch recapture, so there is no
    // on-demand server render to hammer (DoS-safe). The app's owner, or a node operator, may clear.
    router.delete('/v1/apps/:owner/:filename/screenshot', requireAuth(), requireScope('app:write'), async (req, res) => {
        const out = await clearAppScreenshot(storage, config, {
            owner: req.params.owner as string, filename: req.params.filename as string,
        }, screenshotGate(req));
        if (!out.ok) {
            res.status(out.status).json(error(config.nodeId, out.code, out.message));
            return;
        }
        res.json(success(config.nodeId, out.data));
    });

    // GET /v1/apps/:owner/:filename — Download app (supports ?version=N)
    router.get('/v1/apps/:owner/:filename', optionalAuth(), numberQuery(config.nodeId, 'version'), async (req, res) => {
        const owner = req.params.owner as string;
        const filename = req.params.filename as string;
        const code = (req.query.code as string) || req.headers['x-access-code'] as string | undefined;
        const versionParam = req.query.version as string | undefined;
        const version = versionParam ? wholeQuery(versionParam, 0) : undefined;

        // SECURITY: Defense-in-depth path traversal protection
        if (unsafeAppFilename(filename)) {
            res.status(400).json(error(config.nodeId, 'INVALID_FILENAME', 'Filename contains invalid characters'));
            return;
        }

        // ── Draft preview (staging) ──────────────────────────────────────────
        // A short-lived, signed draft-preview token serves the app's UNPUBLISHED
        // draft instead of the live version — so the owner can test the next
        // version end-to-end (real origin, real permissions: mic/camera work) on
        // the isolated app origin, while the LIVE app stays untouched for users.
        // The token is minted from the authenticated apex (POST .../draft/preview-token);
        // this origin needs no session — the token IS the authorization.
        const previewToken = req.query.preview as string | undefined;
        if (previewToken) {
            let claim;
            try {
                claim = await verifyDraftToken(previewToken);
            } catch (err) {
                const code = err instanceof DraftTokenError ? err.code : 'TOKEN_INVALID';
                sendNotFound(req, res, config, error(config.nodeId, code, err instanceof Error ? err.message : 'Invalid draft preview token'), 403);
                return;
            }
            // The token is scoped to one filename and one owner; the URL must name both. Without per-app
            // origins the URL decides the app address the draft runs at, and every preview_url names the
            // draft owner (services/app/draft-preview.ts; secaudit2026oct22).
            if (claim.filename !== filename || !isSameAccount(claim.sub, owner)) {
                sendNotFound(req, res, config, error(config.nodeId, 'TOKEN_INVALID', 'Draft preview token does not match this app'), 403);
                return;
            }
            const draftOwnerGhii = claim.sub;
            // On a per-app origin a draft never runs through this route: on the app's own origin its
            // code reached the silent sign-in the published app gets. A draft link names the draft
            // origin, which serves it at `/` (routes/subdomains.ts; audit of the secaudit last items).
            if (await appOfRequestOrigin(storage, req)) {
                sendNotFound(req, res, config, error(config.nodeId, 'NOT_FOUND', 'A draft runs only at its own draft address.'));
                return;
            }
            // H-2: never execute runnable draft HTML on the authenticated apex origin.
            // When the app origin is provisioned and this request is on the apex, 301 to
            // the isolated origin, preserving the preview token so the draft is served there. The shared
            // app host (no label) is sent on too, as a runnable request is below: it served the draft
            // with that host's own origin, where the page around other apps keeps their sign-in.
            if (config.appOriginEnabled && config.appHost && (!req.appOrigin || !req.subdomain)) {
                const base = await appOriginUrl(config, storage, draftOwnerGhii, filename);
                const sep = base.includes('?') ? '&' : '?';
                res.redirect(301, `${base}${sep}preview=${encodeURIComponent(previewToken)}`);
                return;
            }
            const draft = await storage.getAppDraft(draftOwnerGhii, filename);
            if (!draft || await draftClosedToLinks(storage, draftOwnerGhii, filename)) {
                sendNotFound(req, res, config, error(config.nodeId, 'NOT_FOUND', `No draft exists for "${filename}"`));
                return;
            }
            // A draft is runnable whatever `mode` says, so it takes the same isolated frame as the live
            // app on a node several people share: a draft can be another person's work (a fork, or a
            // builder holding a development right), opened by the app's owner.
            let draftAnswer: RunnableAnswer = 'plain';
            if (!req.appOrigin) {
                draftAnswer = await runnableAnswer(config, storage, req, req.query.mode === 'frame' ? 'frame' : 'inline',
                    { owner: localAccountName(draftOwnerGhii), filename });
                if (draftAnswer === 'host') { sendFrameHost(res); return; }
            }
            res.setHeader('Content-Type', appPageContentType(draft.mimeType));
            const draftIsHtml = isHtmlApp(draft.mimeType);
            // The badge names and links this AIMEAT, in the page's language (services/app/serve-marks.ts).
            let draftBody = draftIsHtml ? applyServeMarks(await withOwnLibraries({ storage, config }, draft, draft.data), {
                badge: servedBadgeOn(config),
                badgeSite: { baseUrl: config.baseUrl, locale: servedPageLocale(req, config.siteLinks?.defaultLocale) },
            }) : draft.data;
            if (draftAnswer === 'sandboxed' && draftIsHtml) draftBody = withFrameShim(draftBody);
            res.setHeader('Content-Length', draftBody.length.toString());
            // Same inline CSP a published app gets, so the draft behaves identically to
            // what it will once published. A draft is never cached (no-store).
            res.setHeader('Content-Security-Policy', draftAnswer === 'sandboxed' ? sandboxedCsp(config) : appCsp());
            res.setHeader('Cache-Control', 'no-store');
            res.setHeader('X-Content-Type-Options', 'nosniff');
            res.status(200).send(draftBody);
            return;
        }

        let app = await storage.getAppByOwnerName(owner, filename, version);
        // Backward-compat: older links carry the full GHII (`owner@node`) as the
        // owner segment. ownerName is now normalized to the bare name, so retry
        // with the bare prefix when the literal lookup misses.
        const bare = localAccountName(owner);
        if (!app && bare !== owner) {
            app = await storage.getAppByOwnerName(bare, filename, version);
        }
        if (!app) {
            sendNotFound(req, res, config, error(config.nodeId, 'NOT_FOUND', `App "${filename}" not found for owner "${owner}"${version ? ` (version ${version})` : ''}`));
            return;
        }
        // The row whose settings decide the gates below: the latest version's, also when an older
        // version is served. A publish writes an access code and a pacing amount on its new row only,
        // so ?version=<older> answered without them (QA audit F10a-01).
        const current = await currentAppRow(storage, app, version);

        // Operator-hidden apps are removed from public view entirely: only the
        // owner (who still manages it, badged) and operators may fetch it. Anyone
        // else gets the same 404 as a non-existent app — the moderated app must
        // not be reachable by direct link either. Mirror the not-found message so
        // moderation status isn't leaked.
        // The operator's pass to another person's hidden, access-coded or download-protected app.
        // Asked only after the ownership test failed, and at most once per request, so one read
        // writes one line of operator trail however many of the three gates it passes.
        const appOwnerName = app.ownerName;
        let operatorRead: boolean | undefined;
        const operatorReads = async (): Promise<boolean> => (operatorRead ??= await operatorOverride(
            storage, config, req.auth, { ownerOf: appOwnerName, area: 'app', action: 'read', subject: filename }));

        // The app of a closed account stays with the people who took it before (services/app/bought-app.ts) and
        // with the members of the organism it is opened to (hiddenFromMember; the sign-in gate below asks nobody's).
        if (await hiddenFromMember(storage, current, app.ownerName, appReaderOf(req, canonicalOwner, operatorReads))
            && !(await mayReadBoughtApp(storage, config.nodeId, current, req.auth, app.versionNumber))) {
            sendNotFound(req, res, config, error(config.nodeId, 'NOT_FOUND', `App "${filename}" not found for owner "${owner}"${version ? ` (version ${version})` : ''}`));
            return;
        }

        // Who may open it: the app's open_to setting, or the node's signed-in content access
        // (routes/apps/open.ts). The owner, an operator and a grant from POST .../open pass. Asked
        // BEFORE the code, as the opening route, the fork and the purchase ask it: a caller the
        // audience refuses learns nothing about the code here (security review portion 22, remark 7).
        if (await signInGateRefused(req, res, config, storage, app, current, canonicalOwner, operatorReads,
            `App "${filename}" not found for owner "${owner}"${version ? ` (version ${version})` : ''}`)) return;

        if (current.accessCode) {
            // The code gates OTHER people, never the app's own owner or an operator: an
            // authenticated owner request (the catalog's Details/version/fork fetches carry a
            // Bearer) used to 403 here silently, dead-ending the owner on their own app
            // (UX-remake v3, P6, measured).
            // The owner's exemption belongs to a caller who could set the code (app:write, or the
            // owner in person): a token that merely acts in the owner's name, such as another
            // person's app the owner signed into, read protected apps here (secrets audit 2026-10-09, 1.5).
            // The test is services/app-access/read-gate.ts mayPassAppCode, shared with the raw download, the
            // catalogue's code column and the config read (security review portion 22, C5).
            // The anonymous identity is nobody's owner, and callerOf refuses to build it.
            const ownerPass = !!req.auth && !isAnonymousPrincipal(req.auth)
                && mayPassAppCode(callerOf(req, config.nodeId, storage), (await canonicalOwner(req)).owner, app, req.auth.app);
            // A grant from POST .../open or from this route's own redirect was minted after the code
            // was given, as the config read takes it (services/app/config.ts).
            const granted = ownerPass || await appAccessGranted(req.query.access, app.ownerName, app.filename, current);
            // Counted per caller and per app (services/app-access/access-code.ts), after the owner's pass.
            const answer = granted ? 'match' : await appCodeMatches(current, code, limitCallerOf(req));
            if (answer !== 'match' && !(req.auth && await operatorReads())) {
                const tooMany = answer === 'too-many';
                // A browser NAVIGATION gets a human page with a code field instead of raw JSON
                // (the other half of the same measured dead end). API callers keep the JSON.
                if ((req.headers.accept ?? '').includes('text/html')) {
                    res.status(tooMany ? 429 : 403).type('html').send(accessCodeUnlockPage(req, tooMany ? 'too-many' : !!code, res.locals.cspNonce as string | undefined));
                    return;
                }
                // An app its owner keeps out of every listing is not named to a stranger here: the
                // missing app's answer, with and without a wrong code (services/app-access/read-gate.ts).
                if (await keptFromStranger(storage, app, current, appReaderOf(req, canonicalOwner, operatorReads))) {
                    sendNotFound(req, res, config, error(config.nodeId, 'NOT_FOUND', `App "${filename}" not found for owner "${owner}"${version ? ` (version ${version})` : ''}`));
                    return;
                }
                if (tooMany) { res.status(429).json(error(config.nodeId, 'TOO_MANY_TRIES', APP_CODE_TOO_MANY)); return; }
                res.status(403).json(error(config.nodeId, 'ACCESS_DENIED',
                    'This app is protected. Provide the access code via ?code= query parameter or X-Access-Code header.'));
                return;
            }
        }

        // Paced app check: if the app store is on and the app has a pacing amount, require a valid
        // licence (the app taken once through POST /v1/app-store/purchase).
        if (appIsPaced(config, current.manifest)) {
            // The anonymous identity (AIMEAT_ANONYMOUS_MODE) carries a req.auth, and it can hold no
            // licence, so it gets the 401 that tells a caller to sign in (secaudit 2026-10-10 C1).
            if (!req.auth || isAnonymousPrincipal(req.auth)) {
                res.status(401).json(error(config.nodeId, 'AUTH_REQUIRED',
                    'This app has a pacing amount. Sign in and take it first via POST /v1/app-store/purchase'));
                return;
            }
            // A right belongs to the PERSON, so both questions here are asked of the owner coordinate
            // rather than of the exact caller. `req.auth.sub` is the bare account name on an owner
            // session and the agent GAII on an agent one, while every receipt is keyed on `owner@node`
            // — so this door answered 402 PURCHASE_REQUIRED to the buyer, to the buyer's agent, and to
            // the seller on their own app. app-store.ts keyed on the coordinate from 2026-08-23; this
            // one was missed, and utils/gaii.ts holds the function now so a third door cannot be.
            const caller = ownerCoordinate(req.auth, config.nodeId);
            // The seller always gets their own app.
            if (caller !== app.ownerGaii) {
                // The version served: a single licence opens the version bought, not every later one
                // (feature-list audit #110; a lifetime licence opens all of them).
                const hasLicense = await hasLicenseUnderAnyName(storage, caller, app.ownerGaii, filename, undefined, app.versionNumber);
                if (!hasLicense) {
                    res.status(402).json(error(config.nodeId, 'PURCHASE_REQUIRED',
                        `This app has ${appToll(current.manifest)} morsels of pacing. Take it first via POST /v1/app-store/purchase`));
                    return;
                }
            }
        }

        // Agent Face: a request that prefers text/markdown (Accept negotiation, or an explicit
        // ?format=md) gets the app's markdown read-surface — the public apps.{filename}.agentface
        // record when declared, else the app HTML converted — with the node-generated affordances
        // footer. Runs AFTER the hidden/access-code/paid gates so a restricted app stays exactly
        // as restricted in markdown as in HTML. Browsers (Accept: text/html) are unaffected.
        if (req.query.format === 'md' || (req.query.format === undefined && prefersMarkdown(req))) {
            if (await serveAppAgentFace(res, config, storage, app, { lang: formatMdLang(req.query.lang), readerIp: req.ip })) return;
        }

        const mode = req.query.mode as string | undefined;
        // `frame` is the isolated frame's own request for the bytes (inline-frame.ts). It is as
        // runnable as `inline`, so every rule below that is about a runnable app applies to it.
        const runnable = mode === 'inline' || mode === 'frame';

        // A person who opens the bare address in a browser gets the app, not a file to save. The node
        // chat handed a buyer this address and the app downloaded (v28 #12, K41). A browser's own
        // navigation says so in Sec-Fetch-Mode and Sec-Fetch-Dest; an API client, a fetch() and a
        // download link send neither pair, and `?download=1` asks for the raw file outright.
        if (mode === undefined && req.query.download === undefined
            && req.get('sec-fetch-mode') === 'navigate' && req.get('sec-fetch-dest') === 'document') {
            const here = new URL(req.originalUrl, 'http://node.invalid');
            here.searchParams.set('mode', 'inline');
            res.redirect(302, here.pathname + here.search);
            return;
        }

        // H-2: never serve RUNNABLE app HTML from the apex (authenticated SPA) origin. When the app
        // origin is provisioned (flag on) and this request arrived on the apex, an inline (runnable)
        // request goes to the isolated origin. The raw download form is an attachment and is never
        // executed, so it stays here; a request already on the app origin serves normally.
        //
        // EVERY inline request is redirected, a gated app's included. Reaching this line means the
        // gates above already said yes: the access code matched (or the caller is the owner or an
        // operator), and a priced app's licence was checked. So the redirect carries a short-lived
        // grant that says exactly that, and the session-less app origin verifies the grant instead
        // of re-deciding why the app was gated.
        //
        // Until 2026-08-11 an access-coded or priced app was excluded here and ran on the apex.
        // The price half of that exclusion was never a security problem and its removal changes
        // nothing about who may read a paid app: a priced app refuses any request without
        // `Authorization: Bearer` well above this line, and a Bearer is the one credential a browser
        // navigation cannot carry, so only an API client ever arrived here, and an API client does
        // not execute the HTML it fetched. The access-code half WAS a problem: the unlock page is
        // served as HTML to an unauthenticated browser, so after the right code the app ran on the
        // apex, which is the one origin an author asking for protection least wants it on.
        //
        // The same redirect moves a runnable request on ANOTHER app's origin, or on a draft origin, to
        // this app's own: there the code would run where that other app's silent sign-in answers
        // (audit of the secaudit last items, finding 2).
        const here = runnable ? await appOfRequestOrigin(storage, req) : null;
        const foreignOrigin = !!here && (here.draft || here.target !== `${app.ownerName}/${app.filename}`);
        // The bare app host (apps.<apex>, no label) is shared by every app that has no label of its
        // own, which it serves in the path form, with a restricted app's grant cookie separated only
        // by its path. Any app run there through this route would sit beside them, so a runnable
        // request on it moves to the app's own address too: its label, or the path form when it has
        // none (secaudit2026oct22, read.ts:bare-app-host-runs-any-app).
        const bareAppHost = runnable && !!req.appOrigin && !req.subdomain;
        if (runnable && config.appOriginEnabled && config.appHost && (!req.appOrigin || foreignOrigin || bareAppHost)) {
            // The app's own parameters travel; the apex's (mode, code, grants) do not (helpers.ts).
            const target = withForwardedQuery(await appOriginUrl(config, storage, owner, filename), req.originalUrl);
            const gated = !!current.accessCode
                || appIsPaced(config, current.manifest)
                || appNeedsSignIn(config, current)
                || hiddenByClosureOnly(current);
            if (!gated) {
                res.redirect(301, target);
                return;
            }
            // The grant names the code it was minted under, so a changed code ends it (access-token.ts).
            const grant = await generateAppAccessToken({ sub: app.ownerGaii, filename: app.filename, accessCode: current.accessCode ?? null, access: current.access, operatorHidden: current.operatorHidden });
            const sep = target.includes('?') ? '&' : '?';
            // The app origin sends a browser here when it holds no usable grant, marking the hop
            // with ?unlock=1 (subdomains.ts unlockRedirect). Carrying the mark back onto the grant
            // is what makes that a single bounce: a grant this node just minted and the origin
            // still rejects — a rotated key, a clock apart — stops there instead of ping-ponging.
            const unlockMark = req.query.unlock === '1' ? '&unlock=1' : '';
            // 302 and no-store, never the 301 an open app gets: a permanent redirect to an address
            // carrying an expiring grant is one the browser keeps reusing after the grant is dead,
            // and the user then meets a 404 with no way back to the code field.
            res.setHeader('Cache-Control', 'no-store');
            res.redirect(302, `${target}${sep}access=${encodeURIComponent(grant)}${unlockMark}`);
            return;
        }

        // Audit A7-1: with no app origin, a node several people share runs the app in an isolated frame.
        // A browser opening it gets the page that holds the frame and none of the app's bytes; the
        // bytes themselves go out sandboxed below. A node one person uses answers 'plain' for that
        // person's own apps and the frame for an app a package installed (inline-frame.ts).
        let answer: RunnableAnswer = 'plain';
        if (runnable && !req.appOrigin) {
            answer = await runnableAnswer(config, storage, req, mode === 'frame' ? 'frame' : 'inline', { owner: app.ownerName, filename: app.filename });
            if (answer === 'host') { sendFrameHost(res); return; }
        }

        // The app's current protection, also for an older version (feature-list audit #103).
        const protection = current.manifest.protection;

        // Copy-protection `noRawDownload`: the owner can block the raw (attachment)
        // source download so the app is only delivered in runnable inline form. The
        // owner + operators may still download their own source (backup/management). The owner is a
        // caller who could set the protection (mayPassAppCode), not any token in the owner's name:
        // another author's app the owner signed into downloaded the source (security review portion
        // 22, F-b0e022052a).
        if (!runnable && protection?.noRawDownload) {
            let isOwner = false;
            if (req.auth && !isAnonymousPrincipal(req.auth)) {
                const { owner: viewerOwner } = await canonicalOwner(req);
                isOwner = mayPassAppCode(callerOf(req, config.nodeId, storage), viewerOwner, app, req.auth.app);
            }
            if (!isOwner && !(await operatorReads())) {
                res.status(403).json(error(config.nodeId, 'FORBIDDEN', 'This app is not available as a raw download. Open it inline (runnable) instead.'));
                return;
            }
        }

        // charset=utf-8, via appContentType(): a bare `text/html` falls back to windows-1252 and
        // turns every UTF-8 byte in the document into mojibake. See utils/app-content-type.ts for
        // the corpus scan that had to happen before this could be declared.
        res.setHeader('Content-Type', runnable ? appPageContentType(app.mimeType) : appContentType(app.mimeType));

        // Inline (runnable) HTML gets the viral "back to {node} · publish your own
        // app" badge appended; the raw download (attachment) is served byte-for-byte.
        // Opt-in copy-protection (obfuscate / domainLock / watermark) is layered onto
        // the inline body only — a no-op unless the owner enabled a flag.
        const isHtml = isHtmlApp(app.mimeType);
        // TARGET-058, SERVE TIME ONLY. The AI-disclosure marks (the `ai-disclosure` attribute, the
        // meta tag, the schema.org JSON-LD, the link to the record) are added to the bytes on their
        // way OUT and are never written back — `app.data` is what the author uploaded and stays
        // that way, which is what keeps the content hash in the provenance record meaningful. This
        // codebase has published from a served copy before; that is why this lives here and not in
        // the publish path. The raw (attachment) download stays byte-for-byte, so anyone verifying
        // the hash downloads the source rather than the rendered page.
        const prov = await loadServedProvenance(storage, config, app.aiProvenanceId);
        setProvenanceHeaders(res, prov);
        const locale = servedPageLocale(req, config.siteLinks?.defaultLocale);
        // The "Use with your AI" mark rides with the visible chrome (services/app/ai-use.ts).
        const aiUse = (runnable && isHtml) ? await appAiUse(storage, config, app) : null;
        // The app-info mark rides on the live version only: a page pinned to ?version= is not
        // reloaded onto a newer one (services/app/news.ts, public/js/app-news.js).
        const info = (runnable && isHtml && !version) ? await appInfoMarkFor(storage, config, app, locale) : undefined;
        let body = (runnable && isHtml)
            // The visible label rides ONLY on the inline (runnable) form. A raw download stays
            // byte-for-byte, which is what keeps the content hash in the record verifiable.
            ? applyServeMarks(await withOwnLibraries({ storage, config }, app, app.data), {
                // `isHtml` is already true on this branch, so the marks pass does not have to
                // infer it from a closing tag a single-file app is under no obligation to write.
                isDocument: true,
                // The node's switch, then the owner's (services/app/marks.ts); on unless one is off.
                badge: servedBadgeOn(config, app.manifest),
                // The badge names and links this AIMEAT, not aimeat.io.
                badgeSite: { baseUrl: config.baseUrl, locale },
                provenance: prov,
                aiUse: aiUse ? { use: aiUse, locale } : undefined,
                info,
                // The feedback mark, when the owner set the channel to `on` (services/app/feedback.ts).
                feedback: (runnable && isHtml) ? feedbackMarkFor(config, app, locale) : undefined,
                internetOpen: internetOpenMarkFor(config, app, locale),
                visibleLabel: {
                    config, locale,
                    // As the publish decides it: a code, a park or an app only its owner opens is private.
                    publiclyReadable: !current.accessCode && !current.parked && !appIsOwnerOnly(current),
                },
                // The named reviewer, when the account holder declared one: served in the head,
                // and the visible content label is decided again with that declaration.
                reviewedBy: appReviewedBy(app.manifest),
                // The SAME discovery block the app origin injects — on a node without a
                // provisioned app origin this apex path is where runnable HTML is served, and
                // the mosaic renderer reads its app identity from #aimeat-app-ref (TARGET-074).
                discovery: {
                    owner: app.ownerName, filename: app.filename,
                    // The app's stable id, what its app space is keyed on (utils/app-id.ts).
                    stableId: await stableIdOfApp(storage, app.ownerGaii, app.filename),
                    appName: app.manifest?.name ?? null, description: app.manifest?.description ?? null,
                    baseUrl: config.baseUrl,
                    toolNames: await appToolNames(storage, app.ownerGaii, app.filename, config),
                    webmcp: wantsWebmcpBridge(app.data) && !appHiddenFromPublicSurfaces(config, app),
                    // The owner's switch for the guided tour's invitation (atelier/tour.js reads it).
                    tourInvite: app.manifest?.tourInviteOff ? false : undefined,
                    // The page layout of an app that is not open to anyone (services/app/closed-layout.ts).
                    ...(await pageLayoutOf(storage, config, current)),
                },
            })
            : app.data;
        if (runnable && isHtml && protection && hasAnyProtection(protection)) {
            body = await applyAppProtection(body, {
                protection,
                config,
                viewer: req.auth ? resolveIdentity(req.auth, config.nodeId) : 'anon',
                appOwner: app.ownerName,
                appFilename: filename,
                version: app.versionNumber,
                servedAt: new Date().toISOString(),
            });
        }
        // The owner's own Clarity or GA4, waiting for consent when the banner is on (layer B), and the
        // on-page behaviour script unless the owner switched it off for this app (layer D).
        if (runnable && isHtml) body = withOwnerTags(body, await ownerTagsFor(storage, config, app.ownerGaii, filename, app.manifest));
        // Last, so it is in front of everything the passes above added as well as the app's own lines.
        if (answer === 'sandboxed' && isHtml) body = withFrameShim(body);
        res.setHeader('Content-Length', body.length.toString());

        if (runnable) {
            // No apex argument: this response comes FROM the apex, so 'self' already covers it. The
            // isolated frame's bytes carry the `sandbox` directive, which is what makes their origin opaque.
            res.setHeader('Content-Security-Policy', answer === 'sandboxed' ? sandboxedCsp(config) : appCsp());
            // Force browsers to always validate with the server (ETag round-trip).
            // Without this, heuristic caching can keep users on a stale app
            // version for hours after a republish. We still respond 304 when
            // the ETag matches, so the bandwidth cost is just a HEAD-sized hit.
            res.setHeader('Cache-Control', 'no-cache, must-revalidate');
        } else {
            res.setHeader('Content-Disposition', attachmentDisposition(filename));
        }
        res.setHeader('X-Content-Type-Options', 'nosniff');

        storage.incrementAppDownloads(app.ownerGaii, filename).catch(err => { logger.warn('body: continuing after a suppressed failure', { error: String(err) }); });
        // The lifetime counter above answers "how many"; this answers when, and by whom.
        recordAppOpen({ appOwnerGaii: app.ownerGaii, filename, viewer: req.auth ? resolveIdentity(req.auth, config.nodeId) : undefined, anonymous: !!req.auth?.anonymous });
        // And this answers WHAT KIND of visitor, which the other two cannot: an AI crawler runs no
        // script and loads no image, so a page fetch is the only place it is visible. No-op unless
        // the owner opted this page in by creating its stream. Never awaited.
        countPageView(storage, {
            ownerGaii: app.ownerGaii, name: filename, userAgent: req.get('user-agent'),
            geo: geoFromHeaders(config.geoHeaders, (name) => req.get(name)),
            optedOut: optedOut((name) => req.get(name)),
        });
        // Where the visitor came from, counted for every owner by default (services/visibility/).
        countVisit(storage, config, { ownerGaii: app.ownerGaii, target: filename, app: true, ...visitSignals((n) => req.get(n), req.query.utm_source, req.hostname, config.baseUrl, req.query.utm_campaign) });

        res.send(body);
    });
}
